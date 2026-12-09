/**
 * NEO-759 — the stored listed total (`marketplaceListedTotals`), kept equal to
 * Σ `counts.listed` over an owner's `marketplaceListingSyncs` records on one
 * platform: the `finishVariant` hook, the recount (inline and paged, with
 * finishes landing mid-walk), the Sync status read, the eBay purge, the test
 * reset and the armed backfill.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { STATUS_CAPS } from "./listingSync";
import { RECOUNT_PAGE, RECOUNT_STALE_MS, startListedRecount } from "./listedTotals";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const OWNER = "collector_totals_759";
const OTHER = "collector_other_759";
const LEASE = "lease-759";

type Platform = "bsc" | "ebay" | "myslabs";

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  return { t, fx, me: t.withIdentity({ subject: OWNER }) };
}
type S = Awaited<ReturnType<typeof setup>>;

/** Distinct selector rows to hang records on, in the index's (id string) order. */
async function variants(s: S, n: number): Promise<Id<"selectorOptions">[]> {
  const ids = await s.t.run(async (ctx) => {
    const out: Id<"selectorOptions">[] = [];
    for (let i = 0; i < n; i += 1) {
      out.push(
        await ctx.db.insert("selectorOptions", {
          level: "setName",
          value: `Set ${i}`,
          platformData: {},
          children: [],
          lastUpdated: 0,
        }),
      );
    }
    return out;
  });
  return ids.sort();
}

const record = (
  s: S,
  variantId: Id<"selectorOptions">,
  listed: number | undefined,
  opts: { ownerId?: string; platform?: Platform } = {},
) =>
  s.t.run((ctx) =>
    ctx.db.insert("marketplaceListingSyncs", {
      ownerId: opts.ownerId ?? OWNER,
      variantId,
      platform: opts.platform ?? "bsc",
      status: "running",
      leaseToken: LEASE,
      leaseExpiresAt: Date.now() + 60_000,
      lastRunAt: 1,
      ...(listed !== undefined ? { counts: { listed, pushed: 0, zeroed: 0, skipped: 0 } } : {}),
      problems: [],
      conditionsPushed: [],
      lastUpdated: 1,
    }),
  );

/** One run finishing a set: re-takes the lease, then calls `finishVariant`. */
async function finish(
  s: S,
  variantId: Id<"selectorOptions">,
  outcome: { kind: "ok"; listed: number } | { kind: "error" },
  opts: { platform?: Platform; token?: string } = {},
) {
  const platform = opts.platform ?? "bsc";
  await s.t.run(async (ctx) => {
    const row = await ctx.db
      .query("marketplaceListingSyncs")
      .withIndex("by_owner_variant_platform", (q) => q.eq("ownerId", OWNER).eq("variantId", variantId).eq("platform", platform))
      .unique();
    await ctx.db.patch(row!._id, { status: "running", leaseToken: LEASE, leaseExpiresAt: Date.now() + 60_000 });
  });
  return await s.t.mutation(internal.listingDrain.finishVariant, {
    ownerId: OWNER,
    platform,
    variantId,
    leaseToken: opts.token ?? LEASE,
    outcome:
      outcome.kind === "ok"
        ? {
            kind: "ok",
            counts: { listed: outcome.listed, pushed: 0, zeroed: 0, skipped: 0 },
            problems: [],
            problemsTotal: 0,
            conditionsPushed: [],
          }
        : { kind: "error", error: "It stopped." },
    clear: [],
    repoint: [],
  });
}

const totalRow = (s: S, platform: Platform = "bsc", ownerId = OWNER) =>
  s.t.run((ctx) =>
    ctx.db
      .query("marketplaceListedTotals")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", ownerId).eq("platform", platform))
      .unique(),
  );

describe("the finishVariant hook", () => {
  test("an ok finish moves the total by its change (5, then 3, reads 3)", async () => {
    const s = await setup();
    const [v1] = await variants(s, 1);
    await record(s, v1, undefined);
    await finish(s, v1, { kind: "ok", listed: 5 });
    expect((await totalRow(s))?.listed).toBe(5);
    await finish(s, v1, { kind: "ok", listed: 3 });
    expect((await totalRow(s))?.listed).toBe(3);
    await finish(s, v1, { kind: "ok", listed: 3 });
    expect((await totalRow(s))?.listed).toBe(3);
  });

  test("an error finish and a lost lease leave it unchanged", async () => {
    const s = await setup();
    const [v1, v2] = await variants(s, 2);
    await record(s, v1, undefined);
    await record(s, v2, undefined);
    await finish(s, v1, { kind: "ok", listed: 4 });
    await finish(s, v2, { kind: "ok", listed: 2 });
    expect((await totalRow(s))?.listed).toBe(6);

    await finish(s, v1, { kind: "error" });
    expect((await totalRow(s))?.listed).toBe(6);

    const lost = await finish(s, v2, { kind: "ok", listed: 99 }, { token: "someone-elses-lease" });
    expect(lost.recorded).toBe(false);
    expect((await totalRow(s))?.listed).toBe(6);
  });

  test("platforms and owners keep their own totals", async () => {
    const s = await setup();
    const [v1] = await variants(s, 1);
    await record(s, v1, undefined);
    await record(s, v1, 7, { platform: "ebay" });
    await record(s, v1, 11, { ownerId: OTHER });
    await finish(s, v1, { kind: "ok", listed: 2 });
    expect((await totalRow(s))?.listed).toBe(2);
    expect(await totalRow(s, "ebay")).toBeNull();
    expect(await totalRow(s, "bsc", OTHER)).toBeNull();
  });

  test("no total row yet: the first finish makes it, inline, equal to the sum of the records", async () => {
    const s = await setup();
    const [v1, v2, v3] = await variants(s, 3);
    await record(s, v1, undefined);
    await record(s, v2, 2);
    await record(s, v3, 4);
    expect(await totalRow(s)).toBeNull();
    await finish(s, v1, { kind: "ok", listed: 6 });
    const row = await totalRow(s);
    expect(row?.listed).toBe(12);
    expect(row?.recount).toBeUndefined();
    expect(row?.countedAt).toBeTypeOf("number");
  });

  test("a change that would take the total below zero recounts it from the records", async () => {
    const s = await setup();
    const [v1, v2] = await variants(s, 2);
    await record(s, v1, 10);
    await record(s, v2, 4);
    // A drifted total: 1, where the records say 14.
    await s.t.run((ctx) =>
      ctx.db.insert("marketplaceListedTotals", { ownerId: OWNER, platform: "bsc", listed: 1, lastUpdated: 1 }),
    );
    await finish(s, v1, { kind: "ok", listed: 0 });
    expect((await totalRow(s))?.listed).toBe(4);
  });
});

describe("the recount walk", () => {
  test("pages through more than RECOUNT_PAGE records; finishes between pages, before and after the cursor, leave it exact", async () => {
    vi.useFakeTimers();
    const s = await setup();
    const n = RECOUNT_PAGE * 2 + 50;
    const ids = await variants(s, n);
    for (const id of ids) await record(s, id, 1);

    // Page one runs inline; the next is scheduled (not run: fake timers).
    await s.t.run((ctx) => startListedRecount(ctx, OWNER, "bsc"));
    let row = await totalRow(s);
    expect(row?.listed).toBeUndefined();
    expect(row?.recount).toMatchObject({ afterVariantId: ids[RECOUNT_PAGE - 1], sum: RECOUNT_PAGE });

    // Before the cursor: the walk summed its old value, so the change joins the running sum.
    await finish(s, ids[5], { kind: "ok", listed: 4 });
    // After the cursor: the walk will read the new value itself.
    await finish(s, ids[RECOUNT_PAGE * 2], { kind: "ok", listed: 0 });
    row = await totalRow(s);
    expect(row?.listed).toBeUndefined();
    expect(row?.recount?.sum).toBe(RECOUNT_PAGE + 3);

    const page = async () => {
      const r = (await totalRow(s))!;
      await s.t.mutation(internal.listedTotals.recountListedPage, {
        ownerId: OWNER,
        platform: "bsc",
        token: r.recount!.token,
      });
    };
    await page();
    row = await totalRow(s);
    expect(row?.recount).toMatchObject({ afterVariantId: ids[RECOUNT_PAGE * 2 - 1] });

    await finish(s, ids[150], { kind: "ok", listed: 2 }); // before the cursor
    await finish(s, ids[n - 1], { kind: "ok", listed: 3 }); // after it

    await page();
    row = await totalRow(s);
    expect(row?.recount).toBeUndefined();
    // 250 records of 1, +3, -1, +1, +2.
    expect(row?.listed).toBe(n + 3 - 1 + 1 + 2);
    const truth = await s.t.run(async (ctx) =>
      (await ctx.db.query("marketplaceListingSyncs").collect()).reduce((sum, r) => sum + (r.counts?.listed ?? 0), 0),
    );
    expect(row?.listed).toBe(truth);
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  });

  test("a continuation from a recount a newer one replaced does nothing", async () => {
    vi.useFakeTimers();
    const s = await setup();
    const ids = await variants(s, RECOUNT_PAGE + 1);
    for (const id of ids) await record(s, id, 1);
    await s.t.run((ctx) => startListedRecount(ctx, OWNER, "bsc"));
    const first = (await totalRow(s))!.recount!;
    await s.t.run((ctx) => startListedRecount(ctx, OWNER, "bsc"));
    const second = (await totalRow(s))!.recount!;
    expect(second.token).not.toBe(first.token);
    await s.t.mutation(internal.listedTotals.recountListedPage, { ownerId: OWNER, platform: "bsc", token: first.token });
    expect((await totalRow(s))?.recount?.token).toBe(second.token);
    expect((await totalRow(s))?.listed).toBeUndefined();
    await s.t.mutation(internal.listedTotals.recountListedPage, { ownerId: OWNER, platform: "bsc", token: second.token });
    expect((await totalRow(s))?.listed).toBe(RECOUNT_PAGE + 1);
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  });
});

describe("seeds", () => {
  test("a claim that makes a record writes no counts and no total", async () => {
    const s = await setup();
    const [v1] = await variants(s, 1);
    await s.t.run((ctx) =>
      ctx.db.insert("marketplaceListingStates", {
        ownerId: OWNER,
        platform: "bsc",
        listingStartedAt: 1,
        drainLeaseToken: LEASE,
        drainLeaseExpiresAt: Date.now() + 60_000,
        lastUpdated: 1,
      }),
    );
    const claim = await s.t.mutation(internal.listingDrain.claimVariant, {
      ownerId: OWNER,
      platform: "bsc",
      variantId: v1,
      leaseToken: LEASE,
    });
    expect(claim.claimed).toBe(true);
    const rec = await s.t.run((ctx) => ctx.db.query("marketplaceListingSyncs").first());
    expect(rec?.counts).toBeUndefined();
    expect(await totalRow(s)).toBeNull();
  });
});

describe("syncStatus listedTotal", () => {
  const statusOf = async (s: S, platform: Platform = "bsc") => {
    const status = await s.me.query(api.listingSync.syncStatus, {});
    return status.platforms.find((p) => p.platform === platform)!;
  };

  test("reads the stored total, not the sets", async () => {
    const s = await setup();
    await record(s, s.fx.baseId, 3);
    await s.t.run((ctx) =>
      ctx.db.insert("marketplaceListedTotals", { ownerId: OWNER, platform: "bsc", listed: 42, lastUpdated: 1 }),
    );
    const p = await statusOf(s);
    expect(p.listedTotal).toBe(42);
  });

  test("a stored total never reads below zero", async () => {
    const s = await setup();
    await s.t.run((ctx) =>
      ctx.db.insert("marketplaceListedTotals", { ownerId: OWNER, platform: "bsc", listed: -2, lastUpdated: 1 }),
    );
    expect((await statusOf(s)).listedTotal).toBe(0);
  });

  test("no stored total: the sets' sum; a recount in progress has none yet", async () => {
    const s = await setup();
    await record(s, s.fx.baseId, 3);
    await record(s, s.fx.goldId, 4);
    expect(await statusOf(s)).toMatchObject({ listedTotal: 7 });
    await s.t.run((ctx) =>
      ctx.db.insert("marketplaceListedTotals", {
        ownerId: OWNER,
        platform: "bsc",
        recount: { token: "t", sum: 1, startedAt: 1 },
        lastUpdated: 1,
      }),
    );
    expect(await statusOf(s)).toMatchObject({ listedTotal: 7 });
  });
});

describe("removal", () => {
  test("the eBay purge deletes the owner's eBay total and keeps the BSC one", async () => {
    const s = await setup();
    const [v1] = await variants(s, 1);
    await record(s, v1, 2, { platform: "ebay" });
    await s.t.run(async (ctx) => {
      for (const platform of ["ebay", "bsc"] as const) {
        await ctx.db.insert("marketplaceListedTotals", { ownerId: OWNER, platform, listed: 2, lastUpdated: 1 });
      }
      await ctx.db.insert("marketplaceListedTotals", { ownerId: OTHER, platform: "ebay", listed: 9, lastUpdated: 1 });
    });
    const more = await s.t.mutation(internal.ebayConnect.purgeEbayHistoryPage, { ownerId: OWNER });
    expect(more).toBe(false);
    expect(await totalRow(s, "ebay")).toBeNull();
    expect((await totalRow(s, "bsc"))?.listed).toBe(2);
    expect((await totalRow(s, "ebay", OTHER))?.listed).toBe(9);
  });

  test("the global listing reset clears every owner's totals", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListedTotals", { ownerId: OWNER, platform: "bsc", listed: 2, lastUpdated: 1 });
      await ctx.db.insert("marketplaceListedTotals", { ownerId: OTHER, platform: "ebay", listed: 5, lastUpdated: 1 });
    });
    const out = await s.t.mutation(internal.selectorOptions.resetMarketplaceListingBatch, {});
    expect(out.deleted).toBe(2);
    expect(await totalRow(s)).toBeNull();
    expect(await totalRow(s, "ebay", OTHER)).toBeNull();
  });
});

describe("recountListedTotals (backfill)", () => {
  async function owners(s: S) {
    await s.t.run(async (ctx) => {
      for (const [ownerId, platform] of [
        [OWNER, "bsc"],
        [OWNER, "ebay"],
        [OTHER, "bsc"],
      ] as const) {
        await ctx.db.insert("marketplaceListingStates", { ownerId, platform, listingStartedAt: 1, lastUpdated: 1 });
      }
    });
    const [v1] = await variants(s, 1);
    await record(s, v1, 5);
    await record(s, v1, 3, { ownerId: OTHER });
  }

  test("a dry run reports what it would start and writes nothing", async () => {
    vi.useFakeTimers();
    const s = await setup();
    await owners(s);
    const out = await s.t.action(internal.listedTotals.recountListedTotals, { confirm: undefined });
    expect(out).toMatchObject({ armed: false, scanned: 3, needed: 3, started: 0 });
    expect(await s.t.run((ctx) => ctx.db.query("marketplaceListedTotals").collect())).toEqual([]);
    expect(await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).toEqual([]);
  });

  test("confirm without the env flag is refused and writes nothing", async () => {
    vi.useFakeTimers();
    const s = await setup();
    await owners(s);
    const out = await s.t.action(internal.listedTotals.recountListedTotals, { confirm: "BACKFILL" });
    expect(out).toMatchObject({ armed: false, started: 0 });
    expect(out.message).toMatch(/not armed/);
    expect(await s.t.run((ctx) => ctx.db.query("marketplaceListedTotals").collect())).toEqual([]);
  });

  test("armed, it starts a recount for each pair that needs one, and the totals come out exact", async () => {
    vi.useFakeTimers();
    vi.stubEnv("ALLOW_LISTED_TOTAL_BACKFILL", "1");
    const s = await setup();
    await owners(s);
    const out = await s.t.action(internal.listedTotals.recountListedTotals, { confirm: "BACKFILL" });
    expect(out).toMatchObject({ armed: true, scanned: 3, needed: 3, started: 3 });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await totalRow(s, "bsc"))?.listed).toBe(5);
    expect((await totalRow(s, "ebay"))?.listed).toBe(0);
    expect((await totalRow(s, "bsc", OTHER))?.listed).toBe(3);
    // Steady state: nothing is left to start.
    const again = await s.t.action(internal.listedTotals.recountListedTotals, { confirm: undefined });
    expect(again).toMatchObject({ needed: 0 });
  });

  test("force also recounts a total that is already set; without it that total is left alone", async () => {
    vi.useFakeTimers();
    vi.stubEnv("ALLOW_LISTED_TOTAL_BACKFILL", "1");
    const s = await setup();
    await owners(s);
    // Every pair has a stored total; the bsc ones have drifted from the records (5 and 3).
    await s.t.run(async (ctx) => {
      for (const [ownerId, platform, listed] of [
        [OWNER, "bsc", 99],
        [OWNER, "ebay", 0],
        [OTHER, "bsc", 99],
      ] as const) {
        await ctx.db.insert("marketplaceListedTotals", { ownerId, platform, listed, countedAt: 1, lastUpdated: 1 });
      }
    });
    const plain = await s.t.action(internal.listedTotals.recountListedTotals, { confirm: "BACKFILL" });
    expect(plain).toMatchObject({ armed: true, scanned: 3, needed: 0, started: 0 });
    expect((await totalRow(s, "bsc"))?.listed).toBe(99);
    const forced = await s.t.action(internal.listedTotals.recountListedTotals, { confirm: "BACKFILL", force: true });
    expect(forced).toMatchObject({ armed: true, scanned: 3, needed: 3, started: 3 });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await totalRow(s, "bsc"))?.listed).toBe(5);
    expect((await totalRow(s, "ebay"))?.listed).toBe(0);
    expect((await totalRow(s, "bsc", OTHER))?.listed).toBe(3);
  });

  test("force is a dry run's count too, and leaves a young recount alone", async () => {
    vi.useFakeTimers();
    const s = await setup();
    await owners(s);
    const now = Date.now();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListedTotals", { ownerId: OWNER, platform: "bsc", listed: 99, lastUpdated: 1 });
      await ctx.db.insert("marketplaceListedTotals", {
        ownerId: OWNER,
        platform: "ebay",
        listed: 4,
        recount: { token: "young", sum: 0, startedAt: now - 1000 },
        lastUpdated: 1,
      });
    });
    const out = await s.t.action(internal.listedTotals.recountListedTotals, { confirm: undefined, force: true });
    // OWNER bsc (set, forced) and OTHER bsc (no total) need one; OWNER ebay's recount is young.
    expect(out).toMatchObject({ armed: false, scanned: 3, needed: 2, started: 0 });
    expect((await totalRow(s, "bsc"))?.listed).toBe(99);
  });

  test("it can be limited to one owner and platform", async () => {
    vi.useFakeTimers();
    vi.stubEnv("ALLOW_LISTED_TOTAL_BACKFILL", "1");
    const s = await setup();
    await owners(s);
    const out = await s.t.action(internal.listedTotals.recountListedTotals, {
      confirm: "BACKFILL",
      ownerId: OWNER,
      platform: "bsc",
    });
    expect(out).toMatchObject({ needed: 1, started: 1 });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await totalRow(s, "bsc"))?.listed).toBe(5);
    expect(await totalRow(s, "ebay")).toBeNull();
    expect(await totalRow(s, "bsc", OTHER)).toBeNull();
  });

  test("a recount that began over an hour ago is restarted; a young one is left", async () => {
    vi.useFakeTimers();
    const s = await setup();
    await owners(s);
    const now = Date.now();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListedTotals", {
        ownerId: OWNER,
        platform: "bsc",
        recount: { token: "old", sum: 0, startedAt: now - RECOUNT_STALE_MS - 1 },
        lastUpdated: 1,
      });
      await ctx.db.insert("marketplaceListedTotals", {
        ownerId: OWNER,
        platform: "ebay",
        recount: { token: "young", sum: 0, startedAt: now - 1000 },
        lastUpdated: 1,
      });
      await ctx.db.insert("marketplaceListedTotals", { ownerId: OTHER, platform: "bsc", listed: 3, lastUpdated: 1 });
    });
    const out = await s.t.action(internal.listedTotals.recountListedTotals, { confirm: undefined });
    expect(out).toMatchObject({ scanned: 3, needed: 1 });
  });
});
