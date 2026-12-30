/**
 * NEO-1098 — price guidance (`priceGuide.ts`) and the listing drain's save,
 * against a fake BSC seller sheet: what is queued, how the price read shares
 * the drain's lease (two sheet reads for one seller never overlap; a Sync press
 * during a read is never lost), what a save writes, that a price can never
 * fail a listing, and the clean-up paths. No test reaches a live server.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { skipBscGateWaits } from "../lib/testing/bsc-gate-stub";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addedWithPrice } from "../lib/testing/common-prices";
import { drainOwnerImpl, type DrainCtx } from "./listingDrain";
import { DRAIN_SCHEDULE_STALE_MS, kickListingDrain, stopListingForSite } from "./listingOutbox";
import { DRAIN_CONTINUE_MS } from "./listingDrain";
import { bscGateClock } from "./bscCallGate";
import { MAX_PRICE_CARDS_READ, MAX_PRICE_CHECKLISTS_READ } from "./lib/priceGuide";
import {
  COOLDOWN_STREAK_RESET_MS,
  FAILURE_RUN_IDLE_RESET_MS,
  FAILURE_RUN_OPENS_AT,
} from "./lib/bscCallGatePolicy";
import {
  PRICE_QUEUED_STALE_MS,
  PRICE_READ_BACKOFF_MS,
  PRICE_READ_GATE_FAILURE_LIMIT,
  PRICE_READ_EXTEND_UNDER_MS,
  PRICE_READ_LEASE_MS,
  PRICE_READ_REPEAT_HOLD_MS,
  PRICE_SAVE_CARDS,
  PRICE_SYNC_RESTAMP_MS,
  PRICE_TRIED_RECENT_MS,
} from "./priceGuide";
import { PRICE_GUIDE_CLEAR_ROWS } from "./lib/priceGuideWrites";

vi.mock("posthog-node", () => ({
  PostHog: class {
    capture() {}
    async shutdown() {}
  },
}));

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const creds = vi.hoisted(() => ({
  token: "tok-1" as string | null,
  refreshed: true,
  tokenCalls: 0,
  onRefresh: undefined as (() => void) | undefined,
}));

vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  return {
    ...actual,
    getSiteTokenForUser: internalAction({
      args: { site: v.string(), userId: v.string() },
      returns: v.any(),
      handler: async () => {
        creds.tokenCalls += 1;
        return creds.token === null ? null : { token: creds.token };
      },
    }),
    refreshSiteTokenForUser: internalAction({
      args: { site: v.string(), userId: v.string() },
      returns: v.any(),
      handler: async () => {
        creds.onRefresh?.();
        return { refreshed: creds.refreshed };
      },
    }),
  };
});

// Cache the mocked module before anything can race its first import.
await import("./credentials");

/** convex-test ids fail the real SKU codec's checksum (see `listingDrain.test.ts`). */
vi.mock("./lib/listingSku", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/listingSku")>();
  return {
    ...actual,
    buildListingSku: (p: { cardId: string; bscCondition: string; boxId: string }) =>
      `NB1-${p.cardId}-${p.bscCondition}-${p.boxId}`,
  };
});

const OWNER = "collector_prices_001";
const OTHER = "collector_prices_002";
const ME = { subject: OWNER };
const NOW = Date.now();

// ── A fake BSC seller sheet ──────────────────────────────────────────────────

type SheetRow = Record<string, unknown> & {
  cardId: string;
  condition: string;
  availableQuantity: number;
  card: { id: string; cardNo: string };
};

class FakeBsc {
  rows: SheetRow[] = [];
  sheetReads: Array<{ condition: string; filters: Record<string, string[]> }> = [];
  puts: Array<{ listings: SheetRow[] }> = [];
  inFlight = 0;
  mostInFlight = 0;
  /** Status every sheet read answers instead of rows. */
  sheetStatus?: number;
  /** Statuses the next sheet reads answer, in order; 200 = the rows. */
  statuses: number[] = [];
  /** What every sheet read does instead of answering with rows. */
  sheetFailure?: () => Response;
  onSheetRead?: () => Promise<void>;

  /** A row per card and condition, unlisted, priced as `prices` says. */
  add(ref: string, condition: string, extra: Record<string, unknown> = {}) {
    this.rows.push({
      productId: `p-${ref}-${condition}`,
      productType: "raw",
      cardId: ref,
      price: "0",
      condition,
      availableQuantity: 0,
      card: { id: ref, cardNo: ref },
      ...extra,
    });
  }

  fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).replace("https://api-prod.buysportscards.com/", "");
    if (path === "seller/bulk-upload/results" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { condition: string; filters: Record<string, string[]> };
      this.sheetReads.push({ condition: body.condition, filters: body.filters });
      this.inFlight += 1;
      this.mostInFlight = Math.max(this.mostInFlight, this.inFlight);
      try {
        await this.onSheetRead?.();
      } finally {
        this.inFlight -= 1;
      }
      if (this.sheetFailure) return this.sheetFailure();
      const status = this.statuses.shift() ?? this.sheetStatus;
      if (status !== undefined && status !== 200) return new Response("", { status });
      return Response.json(this.rows.filter((r) => r.condition === body.condition));
    }
    if (path === "seller/bulk-upload" && init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as { listings: SheetRow[] };
      this.puts.push(body);
      for (const l of body.listings) {
        const row = this.rows.find((r) => r.cardId === l.cardId && r.condition === l.condition);
        if (row) Object.assign(row, { availableQuantity: l.availableQuantity, price: l.price, sellerSku: l.sellerSku });
      }
      return Response.json([]);
    }
    throw new Error(`unexpected BSC path ${path}`);
  }) as typeof fetch;
}

// ── Seeding ──────────────────────────────────────────────────────────────────

type T = ReturnType<typeof convexTest>;

async function seedChecklist(
  t: T,
  /** `sheets: 2`: two BSC sources on the checklist, so one read is two sheet calls. */
  opts: { refs: string[]; name?: string; year?: string; bsc?: boolean; sheets?: 2 },
) {
  return t.run(async (ctx) => {
    const linked = opts.bsc !== false;
    const row = async (
      level: "sport" | "year" | "setName" | "variantType",
      value: string,
      parentId?: Id<"selectorOptions">,
      facets?: Record<string, string>,
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        platformData: linked ? { bsc: { b0: `slug-${level}-${value}` } } : {},
        ...(linked && facets ? { platformFacets: { bsc: facets } } : {}),
        isCustom: false,
        children: [],
        ...(parentId ? { parentId } : {}),
        lastUpdated: NOW,
      } as never);
    const sport = await row("sport", "Baseball");
    const year = await row("year", opts.year ?? "2021", sport);
    const set = await row("setName", opts.name ?? "Topps", year);
    const variant = await row("variantType", "Base", set, { b0: "variant" });
    if (opts.sheets === 2) {
      await ctx.db.patch(variant, {
        platformData: { bsc: { b0: "slug-variantType-Base", b1: "slug-second-source" } },
        platformFacets: { bsc: { b0: "variant", b1: "variant" } },
      } as never);
    }
    const cardIds: Array<Id<"cardChecklist">> = [];
    for (const [i, ref] of opts.refs.entries()) {
      cardIds.push(
        await ctx.db.insert("cardChecklist", {
          selectorOptionId: variant,
          cardNumber: String(i + 1),
          cardName: `Player ${i + 1}`,
          listingTitle: `Card ${i + 1}`,
          sportId: sport,
          platformData: ref ? { bsc: { ref, src: "b0" } } : {},
          isCustom: false,
          sortOrder: i,
          lastUpdated: NOW,
        } as never),
      );
    }
    return { variantId: variant, setId: set, cardIds };
  });
}

async function setup(opts: { listing?: Record<string, unknown> | null; needsReauth?: boolean } = {}) {
  const t = convexTest(schema, modules);
  const me = t.withIdentity(ME);
  await me.mutation(api.collectionContainers.ensureSystem, {});
  const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box A" })).containerId;
  await t.run(async (ctx) => {
    await ctx.db.insert("userProfiles", {
      userId: OWNER,
      marketplaceAccountIds: { bscSellerId: "seller-1" },
      siteCredentials: [
        { site: "buysportscards", hasCredentials: true, ...(opts.needsReauth ? { needsReauth: true } : {}) },
      ],
    } as never);
    if (opts.listing !== null) {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: OWNER,
        platform: "bsc",
        listingStartedAt: NOW,
        lastUpdated: NOW,
        ...(opts.listing ?? {}),
      });
    }
  });
  const bsc = new FakeBsc();
  vi.stubGlobal("fetch", bsc.fetch);
  return { t, me, box, bsc };
}
type S = Awaited<ReturnType<typeof setup>>;

const state = (s: S) =>
  s.t.run(async (ctx) =>
    ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", OWNER).eq("platform", "bsc"))
      .unique(),
  );
const checklists = (s: S) => s.t.run(async (ctx) => await ctx.db.query("priceGuideChecklists").collect());
const values = (s: S) => s.t.run(async (ctx) => await ctx.db.query("priceGuideValues").collect());
const copies = (s: S) => s.t.run(async (ctx) => await ctx.db.query("collectionCopies").collect());
const commonPrices = (s: S) => s.t.run(async (ctx) => await ctx.db.query("variantCommonPrices").collect());
const scheduled = (s: S, name: string) =>
  s.t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (f) => f.name.includes(name) && f.state.kind === "pending",
    ),
  );

/** A queued row, written as `queueRead` writes it, with no reader scheduled. */
const enqueue = (
  s: S,
  checklistId: Id<"selectorOptions">,
  over: Record<string, unknown> = {},
  conditionKey = "near_mint",
) =>
  s.t.run(async (ctx) =>
    ctx.db.insert("priceGuideChecklists", {
      ownerId: OWNER,
      source: "bsc",
      checklistId,
      conditionKey,
      queuedAt: Date.now(),
      ...over,
    }),
  );

const readQueued = (s: S) => s.t.action(internal.priceGuide.readQueued, { ownerId: OWNER });
/** Runs what is scheduled, under the faked timers. */
const runScheduled = (s: S) => s.t.finishAllScheduledFunctions(vi.runAllTimers);

/**
 * A clock the test moves, in place of the gate stub's own (which spies
 * `Date.now` itself); gate waits move it too. The `afterEach` undoes it.
 */
function movableClock() {
  undoGate();
  const realNow = Date.now.bind(Date);
  const clock = { skew: 0 };
  vi.spyOn(Date, "now").mockImplementation(() => realNow() + clock.skew);
  const sleep = bscGateClock.sleep;
  bscGateClock.sleep = async (ms: number) => {
    clock.skew += ms;
  };
  undoGate = () => {
    bscGateClock.sleep = sleep;
  };
  return clock;
}

/** `ms` pass: both clocks move, and what falls due runs. */
async function pass(s: S, clock: { skew: number }, ms: number) {
  clock.skew += ms;
  vi.advanceTimersByTime(ms);
  await s.t.finishInProgressScheduledFunctions();
}

/** A hold as a failed read leaves it. */
const hold = (over: Record<string, unknown> = {}) => ({
  priceHold: { failedAt: Date.now(), again: false, readDue: false, ...over },
});

/** Five checklists, all queued. */
async function fiveQueued(s: S) {
  const ids: Array<Id<"selectorOptions">> = [];
  for (const name of ["One", "Two", "Three", "Four", "Five"]) {
    const { variantId } = await seedChecklist(s.t, { refs: ["a"], name });
    await enqueue(s, variantId);
    ids.push(variantId);
  }
  return ids;
}

/** One copy in the listed box, with its outbox row, so a drain has work. */
async function forSale(s: S, variantId: Id<"selectorOptions">, cardId: Id<"cardChecklist">) {
  await addedWithPrice(s.t, OWNER, [cardId], () =>
    s.me.mutation(api.collection.addLineItem, {
      cardId,
      details: { quantity: 1, condition: "Near Mint", homeId: s.box, minPriceCents: 500 } as never,
    }),
  );
  await s.t.run(async (ctx) => {
    const existing = await ctx.db
      .query("listingOutbox")
      .withIndex("by_owner_platform_card", (q) => q.eq("ownerId", OWNER).eq("platform", "bsc").eq("cardId", cardId))
      .unique();
    if (!existing) {
      await ctx.db.insert("listingOutbox", { ownerId: OWNER, platform: "bsc", cardId, variantId, seq: 1, changedAt: NOW });
    }
  });
}

function stubCtx(t: T, extra: Partial<DrainCtx> = {}): DrainCtx {
  return {
    runQuery: ((ref: never, args: never) => (t.query as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as DrainCtx["runQuery"],
    runMutation: ((ref: never, args: never) => (t.mutation as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as DrainCtx["runMutation"],
    runAction: ((ref: never, args: never) => (t.action as (r: unknown, a: unknown) => Promise<unknown>)(ref, args)) as DrainCtx["runAction"],
    ...extra,
  };
}

const logged: string[] = [];
let undoGate: () => void;

beforeEach(() => {
  // Scheduled functions wait until a test runs or cancels them.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  creds.token = "tok-1";
  creds.refreshed = true;
  creds.tokenCalls = 0;
  creds.onRefresh = undefined;
  logged.length = 0;
  vi.spyOn(console, "log").mockImplementation((line: string) => void logged.push(String(line)));
  vi.spyOn(console, "warn").mockImplementation((line: string) => void logged.push(String(line)));
  undoGate = skipBscGateWaits();
});
afterEach(() => {
  undoGate();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const sheetLines = () =>
  logged.filter((l) => l.includes('"price_guide_sheet"')).map((l) => JSON.parse(l) as Record<string, unknown>);

// ── Queueing ─────────────────────────────────────────────────────────────────

describe("queueRead", () => {
  const queue = (s: S, checklistId: Id<"selectorOptions">, extra: Record<string, unknown> = {}) =>
    s.t.mutation(internal.priceGuide.queueRead, { ownerId: OWNER, checklistId, since: Date.now(), ...extra });

  test("queues the checklist under the run's condition in the set's era, and starts the reader", async () => {
    const s = await setup();
    const modern = await seedChecklist(s.t, { refs: ["a"] });
    const vintage = await seedChecklist(s.t, { refs: ["a"], name: "Old", year: "1975" });
    await queue(s, modern.variantId, { condition: "Good" });
    await queue(s, vintage.variantId, { condition: "Good" });
    expect((await checklists(s)).map((r) => [r.checklistId, r.conditionKey, r.source])).toEqual([
      [modern.variantId, "very_good", "bsc"],
      [vintage.variantId, "good", "bsc"],
    ]);
    expect((await scheduled(s, "readQueued")).map((f) => f.args[0])).toEqual([{ ownerId: OWNER }, { ownerId: OWNER }]);
    await cancelScheduled(s.t as never);
  });

  test("with no run condition, takes the owner's default", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      const profile = (await ctx.db.query("userProfiles").collect())[0];
      await ctx.db.patch(profile._id, { preferences: { defaultCondition: "Very Good" } } as never);
    });
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    await queue(s, variantId);
    expect((await checklists(s))[0].conditionKey).toBe("very_good");
    await cancelScheduled(s.t as never);
  });

  test.each([
    ["has no listing state", { listing: null }],
    ["is held off by the test marker", { listing: { testListingOff: true } }],
    ["is dormant", { listing: { dormant: "sellerConflict" } }],
    ["never started listing", { listing: { listingStartedAt: undefined } }],
  ])("writes and schedules nothing when the owner %s", async (_name, opts) => {
    const s = await setup(opts);
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    await queue(s, variantId, { condition: "Near Mint" });
    expect(await checklists(s)).toEqual([]);
    expect(await scheduled(s, "readQueued")).toEqual([]);
  });

  test("one read per checklist and condition: queued, in flight, or read since the run started", async () => {
    const s = await setup();
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    const now = Date.now();
    const cases: Array<[Record<string, unknown>, number, boolean]> = [
      [{ queuedAt: now - 1000 }, now, false],
      [{ queuedAt: now - PRICE_QUEUED_STALE_MS - 1000 }, now, true],
      [{ triedAt: now - 1000 }, now, false],
      [{ triedAt: now - PRICE_TRIED_RECENT_MS - 1000 }, now, true],
      [{ triedAt: now - PRICE_TRIED_RECENT_MS - 1000 }, now - PRICE_TRIED_RECENT_MS - 5000, false],
      [{ readAt: now - 1000 }, now - 2000, false],
      [{ readAt: now - 2000 }, now - 1000, true],
    ];
    for (const [row, since, queued] of cases) {
      const id = await enqueue(s, variantId, { queuedAt: undefined, ...row });
      await queue(s, variantId, { condition: "Near Mint", since });
      const after = await s.t.run(async (ctx) => await ctx.db.get(id));
      expect([row, after?.queuedAt !== (row.queuedAt as number | undefined)]).toEqual([row, queued]);
      await s.t.run(async (ctx) => await ctx.db.delete(id));
      await cancelScheduled(s.t as never);
    }
  });

  test("queueRunReads queues each checklist a run's cards are on, and nothing for a graded run", async () => {
    const s = await setup();
    const one = await seedChecklist(s.t, { refs: ["a"] });
    const two = await seedChecklist(s.t, { refs: ["b"], name: "Two" });
    const runFor = (defaults: Record<string, unknown>) =>
      s.t.run(async (ctx) => {
        const runId = await ctx.db.insert("intakeRuns", {
          userId: OWNER,
          jobId: `job-${JSON.stringify(defaults)}`,
          homeId: s.box,
          scope: { kind: "any" },
          defaults,
          createdAt: Date.now(),
          lastActivityAt: Date.now(),
        } as never);
        const pairId = await ctx.db.insert("placeholderPairs", {
          jobId: "j",
          userId: OWNER,
          frontIndex: 0,
          backIndex: 1,
          confidence: "exact",
          mechanism: "manual",
          score: 1,
        } as never);
        for (const cardId of [one.cardIds[0], two.cardIds[0], two.cardIds[0], undefined]) {
          await ctx.db.insert("intakeMatches", {
            runId,
            userId: OWNER,
            pairId,
            frontIndex: 0,
            backIndex: 1,
            readKey: "",
            cardId,
            confidence: 0,
            band: "none",
            reason: "noMatch",
            candidates: [],
            variations: [],
          } as never);
        }
        return runId;
      });
    await s.t.mutation(internal.priceGuide.queueRunReads, { runId: await runFor({ grading: { grader: "PSA", grade: "10" } }) });
    expect(await checklists(s)).toEqual([]);
    await s.t.mutation(internal.priceGuide.queueRunReads, { runId: await runFor({ condition: "Poor" }) });
    expect((await checklists(s)).map((r) => [r.checklistId, r.conditionKey])).toEqual([
      [one.variantId, "poor"],
      [two.variantId, "poor"],
    ]);
    expect(await scheduled(s, "readQueued")).toHaveLength(1);
    await cancelScheduled(s.t as never);
  });
});

// ── The lease ────────────────────────────────────────────────────────────────

describe("claimPriceRead and the drain's lease", () => {
  const claim = (s: S, leaseToken = "price-1", extend?: boolean) =>
    s.t.mutation(internal.priceGuide.claimPriceRead, { ownerId: OWNER, leaseToken, ...(extend ? { extend } : {}) });

  test("takes the lease, marked, and leaves a kick and a request as they are", async () => {
    const s = await setup({ listing: { drainScheduledAt: 5, drainKickToken: "kick", drainRequested: true, lastDrainAt: 7 } });
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    await enqueue(s, variantId);
    const before = Date.now();
    expect(await claim(s)).toEqual({ claimed: true });
    const after = await state(s);
    expect(after).toMatchObject({
      drainLeaseToken: "price-1",
      drainLeaseFor: "prices",
      drainScheduledAt: 5,
      drainKickToken: "kick",
      drainRequested: true,
      lastDrainAt: 7,
    });
    expect(after!.drainLeaseExpiresAt! - before).toBeGreaterThanOrEqual(PRICE_READ_LEASE_MS);
    expect(after!.drainLeaseExpiresAt! - before).toBeLessThan(PRICE_READ_LEASE_MS + 5000);
  });

  test("refuses quietly and changes nothing: not listing, a stale sign-in, a held lease, nothing queued", async () => {
    for (const [opts, queued, reason] of [
      [{ listing: { testListingOff: true } }, true, "off"],
      [{ needsReauth: true }, true, "off"],
      [{ listing: { drainLeaseToken: "drain", drainLeaseExpiresAt: Date.now() + 60_000 } }, true, "busy"],
      // NEO-1098: a kicked or continuing drain that has not run yet goes first.
      [{ listing: { drainScheduledAt: Date.now() - 1000 } }, true, "busy"],
      [{}, false, "empty"],
      [{ listing: hold() }, true, "held"],
    ] as const) {
      const s = await setup(opts);
      const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
      if (queued) await enqueue(s, variantId);
      const before = await state(s);
      expect(await claim(s)).toEqual({ claimed: false, reason });
      expect(await state(s)).toEqual(before);
    }
  });

  test("a drain scheduled too long ago to still be coming does not hold a read off", async () => {
    const s = await setup({ listing: { drainScheduledAt: Date.now() - DRAIN_SCHEDULE_STALE_MS - 1000 } });
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    await enqueue(s, variantId);
    expect(await claim(s)).toEqual({ claimed: true });
  });

  test("with a drain scheduled, the read asks again after its usual wait and calls nothing", async () => {
    const s = await setup({ listing: { drainScheduledAt: Date.now() } });
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    await enqueue(s, variantId);
    await readQueued(s);
    expect((await scheduled(s, "readQueued")).map((f) => f.args[0])).toEqual([{ ownerId: OWNER, retried: true }]);
    expect(s.bsc.sheetReads).toEqual([]);
    await cancelScheduled(s.t as never);
  });

  test("never makes the row dormant when the sign-in is gone", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      const profile = (await ctx.db.query("userProfiles").collect())[0];
      await ctx.db.patch(profile._id, { siteCredentials: [] });
    });
    expect(await claim(s)).toEqual({ claimed: false, reason: "off" });
    expect((await state(s))?.dormant).toBeUndefined();
  });

  test("extends only when not enough is left for one more call, and only the run that holds it", async () => {
    // The worst single call: two gate waits and reads (15 s + 90 s), a 270 s sign-in, a 15 s token read.
    expect(PRICE_READ_EXTEND_UNDER_MS).toBeGreaterThan(2 * (15_000 + 90_000) + 270_000 + 15_000);
    expect(PRICE_READ_LEASE_MS).toBeGreaterThan(PRICE_READ_EXTEND_UNDER_MS);
    const soon = Date.now() + PRICE_READ_EXTEND_UNDER_MS - 5000;
    const later = Date.now() + PRICE_READ_EXTEND_UNDER_MS + 30_000;
    const s = await setup({ listing: { drainLeaseToken: "price-1", drainLeaseFor: "prices", drainLeaseExpiresAt: later } });
    expect(await claim(s, "price-1", true)).toEqual({ claimed: true });
    expect((await state(s))?.drainLeaseExpiresAt).toBe(later);
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("marketplaceListingStates").collect())[0];
      await ctx.db.patch(row._id, { drainLeaseExpiresAt: soon });
    });
    expect(await claim(s, "price-1", true)).toEqual({ claimed: true });
    expect((await state(s))!.drainLeaseExpiresAt!).toBeGreaterThan(Date.now() + PRICE_READ_LEASE_MS - 5000);
    expect(await claim(s, "someone-else", true)).toEqual({ claimed: false, reason: "lost" });
  });

  test("the extend says a drain is wanted, and then lengthens nothing", async () => {
    const soon = Date.now() + 30_000;
    const s = await setup({
      listing: { drainLeaseToken: "price-1", drainLeaseFor: "prices", drainLeaseExpiresAt: soon, drainRequested: true },
    });
    expect(await claim(s, "price-1", true)).toEqual({ claimed: true, drainWanted: true });
    expect((await state(s))?.drainLeaseExpiresAt).toBe(soon);
  });

  test("a price lease's release stamps no lastDrainAt; a drain's still does", async () => {
    for (const [leaseFor, stamped] of [
      ["prices", false],
      [undefined, true],
    ] as const) {
      const s = await setup({
        listing: { drainLeaseToken: "t", drainLeaseFor: leaseFor, drainLeaseExpiresAt: Date.now() + 1000, lastDrainAt: 7 },
      });
      await s.t.mutation(internal.listingDrain.releaseDrain, {
        ownerId: OWNER,
        platform: "bsc",
        leaseToken: "t",
        next: "done",
      });
      const after = await state(s);
      expect(after?.lastDrainAt === 7).toBe(!stamped);
      expect(after?.drainLeaseToken).toBeUndefined();
      expect(after?.drainLeaseFor).toBeUndefined();
    }
  });

  test("a drain claiming over a dead price read's lease takes the mark off", async () => {
    const s = await setup({
      listing: { drainLeaseToken: "dead", drainLeaseFor: "prices", drainLeaseExpiresAt: Date.now() - 1 },
    });
    expect(
      await s.t.mutation(internal.listingDrain.claimDrain, { ownerId: OWNER, platform: "bsc", leaseToken: "drain-1" }),
    ).toEqual({ claimed: true });
    expect((await state(s))?.drainLeaseFor).toBeUndefined();
    await cancelScheduled(s.t as never);
  });

  /** A listed box with one card to push, nothing scheduled, and a checklist queued. */
  async function waitingToList() {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a"] });
    s.bsc.add("a", "near_mint");
    await forSale(s, variantId, cardIds[0]);
    await cancelScheduled(s.t as never);
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("marketplaceListingStates").collect())[0];
      await ctx.db.patch(row._id, { drainScheduledAt: undefined });
    });
    await enqueue(s, variantId);
    return s;
  }
  const kick = (s: S) => s.t.run(async (ctx) => await kickListingDrain(ctx, OWNER, "bsc"));

  test("a killed read is let go when its lease runs out, and the listing kicked meanwhile goes out", async () => {
    const s = await waitingToList();
    const clock = movableClock();
    // The claim, and then nothing: the run died.
    expect(await claim(s)).toEqual({ claimed: true });
    expect(await kick(s)).toBe("requested");

    await pass(s, clock, PRICE_READ_LEASE_MS - 1000);
    expect((await state(s))?.drainLeaseToken).toBe("price-1");
    expect(await scheduled(s, "drainOwner")).toEqual([]);

    await pass(s, clock, 2000);
    expect((await state(s))?.drainLeaseToken).toBeUndefined();
    expect((await state(s))?.lastDrainAt).toBeUndefined();
    expect(await scheduled(s, "drainOwner")).toHaveLength(1);
    await pass(s, clock, DRAIN_CONTINUE_MS);
    expect(s.bsc.puts).toHaveLength(1);
    await cancelScheduled(s.t as never);
  });

  test("the watcher follows an extended lease, and does nothing once the read has let it go", async () => {
    const s = await waitingToList();
    const clock = movableClock();
    await claim(s);
    await pass(s, clock, 100_000);
    await claim(s, "price-1", true);
    const expiresAt = (await state(s))!.drainLeaseExpiresAt!;

    await pass(s, clock, PRICE_READ_LEASE_MS - 100_000 + 1000);
    expect((await state(s))?.drainLeaseToken).toBe("price-1");
    const [next] = await scheduled(s, "watchPriceRead");
    expect(next.scheduledTime).toBeGreaterThanOrEqual(expiresAt);

    await s.t.mutation(internal.listingDrain.releaseDrain, {
      ownerId: OWNER,
      platform: "bsc",
      leaseToken: "price-1",
      next: "done",
    });
    const released = await state(s);
    await pass(s, clock, PRICE_READ_LEASE_MS);
    expect(await state(s)).toEqual(released);
    expect(await scheduled(s, "watchPriceRead")).toEqual([]);
    expect(await scheduled(s, "drainOwner")).toEqual([]);
  });

  test("a watcher that fires after a drain has claimed leaves the drain's lease alone", async () => {
    const s = await waitingToList();
    const clock = movableClock();
    await claim(s);
    clock.skew += PRICE_READ_LEASE_MS + 500;
    expect(
      await s.t.mutation(internal.listingDrain.claimDrain, { ownerId: OWNER, platform: "bsc", leaseToken: "drain-1" }),
    ).toEqual({ claimed: true });
    const claimed = await state(s);
    await pass(s, clock, PRICE_READ_LEASE_MS + 1000);
    expect(await state(s)).toEqual(claimed);
    expect(await scheduled(s, "watchPriceRead")).toEqual([]);
    await cancelScheduled(s.t as never);
  });

  test("Sync status shows no sync running while a price read holds the lease", async () => {
    const s = await setup({
      listing: { drainLeaseToken: "p", drainLeaseFor: "prices", drainLeaseExpiresAt: Date.now() + 60_000 },
    });
    const running = async () =>
      (await s.me.query(api.listingSync.syncStatus, {})).platforms.find((p) => p.platform === "bsc")?.running;
    expect(await running()).toBeNull();
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("marketplaceListingStates").collect())[0];
      await ctx.db.patch(row._id, { drainLeaseFor: undefined });
    });
    expect(await running()).not.toBeNull();
  });
});

// ── The read ─────────────────────────────────────────────────────────────────

describe("readQueued", () => {
  test("reads the queued checklist once, saves its values, and gives the lease back", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a", "b", ""] });
    s.bsc.add("a", "near_mint", { lastSoldPrice: 13.5, leastPriceForType: 0.46 });
    s.bsc.add("b", "near_mint");
    await enqueue(s, variantId);
    await readQueued(s);

    expect(s.bsc.sheetReads.map((r) => r.condition)).toEqual(["near_mint"]);
    expect((await values(s)).map((v) => [v.ownerId, v.cardId, v.conditionKey, v.lastSoldCents, v.lowestListedCents])).toEqual([
      [OWNER, cardIds[0], "near_mint", 1350, 46],
    ]);
    const [row] = await checklists(s);
    expect(row.queuedAt).toBeUndefined();
    expect(row.triedAt).toBeGreaterThan(0);
    expect(row.readAt).toBeGreaterThan(0);
    expect(row.suggestedCents).toBeUndefined();
    const after = await state(s);
    expect(after?.drainLeaseToken).toBeUndefined();
    expect(after?.drainLeaseFor).toBeUndefined();
    expect(after?.lastDrainAt).toBeUndefined();
    expect(sheetLines()).toEqual([
      {
        msg: "price_guide_sheet",
        platform: "bsc",
        operation: "saveSheetPrices",
        path: "priceRead",
        rows: 2,
        withLastSold: 1,
        withLowestListed: 1,
      },
    ]);
    expect(await scheduled(s, "readQueued")).toEqual([]);
  });

  test("works the whole queue under one claim", async () => {
    const s = await setup();
    const one = await seedChecklist(s.t, { refs: ["a"] });
    const two = await seedChecklist(s.t, { refs: ["b"], name: "Two" });
    await enqueue(s, one.variantId);
    await enqueue(s, two.variantId);
    await readQueued(s);
    expect(s.bsc.sheetReads).toHaveLength(2);
    expect(creds.tokenCalls).toBe(1);
    expect((await checklists(s)).every((r) => r.queuedAt === undefined && r.readAt !== undefined)).toBe(true);
  });

  test("a checklist with no BSC link is taken off the queue and nothing is read", async () => {
    const s = await setup();
    const { variantId } = await seedChecklist(s.t, { refs: ["a"], bsc: false });
    await enqueue(s, variantId);
    await readQueued(s);
    expect(s.bsc.sheetReads).toEqual([]);
    expect((await checklists(s))[0].queuedAt).toBeUndefined();
  });

  const stopsTheRead: Array<[string, (bsc: FakeBsc) => void]> = [
    ["a 429", (bsc) => (bsc.sheetStatus = 429)],
    ["a 500", (bsc) => (bsc.sheetStatus = 500)],
    ["a 502", (bsc) => (bsc.sheetStatus = 502)],
    [
      "a timeout",
      (bsc) =>
        (bsc.sheetFailure = () => {
          throw new DOMException("timed out", "TimeoutError");
        }),
    ],
    [
      "no connection",
      (bsc) =>
        (bsc.sheetFailure = () => {
          throw new TypeError("fetch failed");
        }),
    ],
    [
      "NB's own pacing",
      (bsc) => (bsc.sheetFailure = () => new Response("", { status: 429, headers: { "x-nb-bsc-breaker": "open" } })),
    ],
  ];

  test.each(stopsTheRead)(
    "%s ends the whole read: one call, one read due at the end of the hold, the unread not marked tried",
    async (name, fail) => {
      // NB's gate sends nothing, so that checklist is still unread and queued.
      const unsent = name === "NB's own pacing";
      const s = await setup();
      const ids = await fiveQueued(s);
      fail(s.bsc);
      const before = Date.now();
      await readQueued(s);
      expect(s.bsc.sheetReads).toHaveLength(1);
      const [due, ...more] = await scheduled(s, "readQueued");
      expect(more).toEqual([]);
      expect(due.args[0]).toEqual({ ownerId: OWNER });
      expect(due.scheduledTime - before).toBeGreaterThanOrEqual(PRICE_READ_BACKOFF_MS - 5);
      expect((await state(s))?.priceHold).toMatchObject({ again: false, readDue: true });
      const rows = await checklists(s);
      expect(rows.map((r) => [r.checklistId, r.queuedAt !== undefined, r.triedAt !== undefined])).toEqual(
        ids.map((id, i) => [id, unsent || i !== 0, !unsent && i === 0]),
      );
      expect(await values(s)).toEqual([]);
      const after = await state(s);
      expect(after?.drainLeaseToken).toBeUndefined();
      expect(after?.dormant).toBeUndefined();
      await cancelScheduled(s.t as never);
    },
  );

  test.each([
    ["an answer NeonBinder can't read", () => new Response("not json", { status: 200 })],
    ["a variant BSC no longer knows", () => new Response("", { status: 200 })],
    ["a 404", () => new Response("", { status: 404 })],
  ])("%s is that checklist's own: the next one is still read", async (_name, answer) => {
    const s = await setup();
    await fiveQueued(s);
    let first = true;
    s.bsc.sheetFailure = undefined;
    s.bsc.onSheetRead = async () => {
      s.bsc.sheetFailure = first ? answer : undefined;
      first = false;
    };
    await readQueued(s);
    expect(s.bsc.sheetReads).toHaveLength(5);
    expect((await checklists(s)).every((r) => r.queuedAt === undefined)).toBe(true);
    await cancelScheduled(s.t as never);
  });

  test("a cold 503 is read once more a minute later, with the lease let go between", async () => {
    const s = await setup();
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    s.bsc.add("a", "near_mint", { lastSoldPrice: 2 });
    s.bsc.statuses = [503];
    await enqueue(s, variantId);
    const clock = movableClock();
    const before = Date.now();
    await readQueued(s);

    expect(s.bsc.sheetReads).toHaveLength(1);
    expect(await values(s)).toEqual([]);
    expect((await state(s))?.drainLeaseToken).toBeUndefined();
    const [row] = await checklists(s);
    expect(row.queuedAt).toBeGreaterThan(0);
    expect(row.triedAt).toBeUndefined();
    const [retry, ...more] = await scheduled(s, "readQueued");
    expect(more).toEqual([]);
    expect(retry.scheduledTime - before).toBeGreaterThanOrEqual(PRICE_READ_BACKOFF_MS - 5);

    await pass(s, clock, PRICE_READ_BACKOFF_MS);
    expect(s.bsc.sheetReads).toHaveLength(2);
    expect((await values(s)).map((v) => v.lastSoldCents)).toEqual([200]);
    expect((await state(s))?.priceHold).toBeUndefined();
    expect(await scheduled(s, "readQueued")).toEqual([]);
  });

  test("a second 503 stops for good: two calls for five queued checklists, and nothing asks again", async () => {
    const s = await setup();
    const ids = await fiveQueued(s);
    s.bsc.sheetStatus = 503;
    const clock = movableClock();
    await readQueued(s);
    await pass(s, clock, PRICE_READ_BACKOFF_MS);
    await runScheduled(s);

    expect(s.bsc.sheetReads).toHaveLength(2);
    expect(await scheduled(s, "readQueued")).toEqual([]);
    // The first is back for its retry, the second was tried, the rest were never read.
    expect((await checklists(s)).map((r) => [r.checklistId, r.queuedAt !== undefined, r.triedAt !== undefined])).toEqual(
      ids.map((id, i) => [id, i !== 1, i === 1]),
    );
    expect((await state(s))?.drainLeaseToken).toBeUndefined();
    expect((await state(s))?.priceHold).toMatchObject({ again: true, readDue: false });

    // A reader left over from before, after the hold: nothing queued since, so nothing is called.
    clock.skew += PRICE_READ_REPEAT_HOLD_MS;
    await readQueued(s);
    expect(s.bsc.sheetReads).toHaveLength(2);
  });

  test.each([
    ["503", (bsc: FakeBsc) => (bsc.sheetStatus = 503), 2],
    ["500", (bsc: FakeBsc) => (bsc.sheetStatus = 500), 2],
    // A 429 opens the gate at once, so the next call waits out its half-open time.
    ["429", (bsc: FakeBsc) => (bsc.sheetStatus = 429), 1],
    [
      "timeout",
      (bsc: FakeBsc) =>
        (bsc.sheetFailure = () => {
          throw new DOMException("timed out", "TimeoutError");
        }),
      2,
    ],
  ])(
    "a wide run matching new checklists through a 16-minute outage (%s) never makes a third failed call in one breaker window",
    async (_name, fail, inARow) => {
      const s = await setup();
      fail(s.bsc);
      const clock = movableClock();
      const calledAt: number[] = [];
      s.bsc.onSheetRead = async () => {
        calledAt.push(Date.now());
      };
      const startedAt = Date.now();
      for (let i = 0; i < 48; i += 1) {
        const { variantId } = await seedChecklist(s.t, { refs: ["a"], name: `Set ${i}` });
        await s.t.mutation(internal.priceGuide.queueRead, { ownerId: OWNER, checklistId: variantId, since: Date.now() });
        await pass(s, clock, 1);
        await pass(s, clock, 20_000);
      }
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(15 * 60_000);

      // The gate counts failures as one run until one is its idle reset after the last.
      let run = 0;
      let longest = 0;
      calledAt.forEach((at, i) => {
        run = i > 0 && at - calledAt[i - 1] <= FAILURE_RUN_IDLE_RESET_MS ? run + 1 : 1;
        longest = Math.max(longest, run);
      });
      expect(longest).toBe(inARow);
      expect(longest).toBeLessThan(FAILURE_RUN_OPENS_AT);
      // It still asks again each time the longer hold ends.
      expect(calledAt.at(-1)! - calledAt[0]).toBeGreaterThan(2 * PRICE_READ_REPEAT_HOLD_MS);
      expect(logged.filter((l) => l.includes('"bsc_gate_opened"') && l.includes('"failures"'))).toEqual([]);
      const gates = await s.t.run(async (ctx) => await ctx.db.query("marketplaceCallGates").collect());
      expect(gates.filter((g) => g.openCause === "failures")).toEqual([]);
      expect(await values(s)).toEqual([]);
      await cancelScheduled(s.t as never);
    },
  );

  test("checklists queued during the hold get one read at its end, and an answer ends the hold", async () => {
    const s = await setup();
    const first = await seedChecklist(s.t, { refs: ["a"] });
    const two = await seedChecklist(s.t, { refs: ["a"], name: "Two" });
    const three = await seedChecklist(s.t, { refs: ["a"], name: "Three" });
    s.bsc.add("a", "near_mint", { lastSoldPrice: 2 });
    s.bsc.statuses = [500];
    await enqueue(s, first.variantId);
    const clock = movableClock();
    await readQueued(s);
    // Nothing is waiting, so nothing is scheduled.
    expect(await scheduled(s, "readQueued")).toEqual([]);

    for (const { variantId } of [two, three]) {
      await s.t.mutation(internal.priceGuide.queueRead, { ownerId: OWNER, checklistId: variantId, since: Date.now() });
    }
    expect(await scheduled(s, "readQueued")).toHaveLength(1);
    // Any other reader calls nothing until then.
    await readQueued(s);
    expect(s.bsc.sheetReads).toHaveLength(1);

    await pass(s, clock, PRICE_READ_BACKOFF_MS);
    expect(s.bsc.sheetReads).toHaveLength(3);
    expect((await state(s))?.priceHold).toBeUndefined();
  });

  test("a run started since asks again for a checklist a failed read left waiting; the same run does not", async () => {
    const s = await setup({ listing: hold({ again: true }) });
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    s.bsc.add("a", "near_mint", { lastSoldPrice: 2 });
    const rowId = await enqueue(s, variantId, { queuedAt: Date.now() - 1000 });
    const clock = movableClock();
    const queue = (since: number) =>
      s.t.mutation(internal.priceGuide.queueRead, { ownerId: OWNER, checklistId: variantId, since, condition: "Near Mint" });

    await queue(Date.now() - 60_000);
    expect(await scheduled(s, "readQueued")).toEqual([]);

    clock.skew += 1000;
    await queue(Date.now());
    await queue(Date.now() - 1);
    expect(await scheduled(s, "readQueued")).toHaveLength(1);
    expect((await s.t.run(async (ctx) => await ctx.db.get(rowId)))).toMatchObject({ queuedAt: expect.any(Number) });
    await pass(s, clock, PRICE_READ_BACKOFF_MS);
    expect(s.bsc.sheetReads).toEqual([]);
    await pass(s, clock, PRICE_READ_REPEAT_HOLD_MS - PRICE_READ_BACKOFF_MS);
    expect((await values(s)).map((v) => v.lastSoldCents)).toEqual([200]);
  });

  test("a failure long after the last one is a first again: a cold 503 gets its retry", async () => {
    const s = await setup({ listing: hold({ failedAt: Date.now() - FAILURE_RUN_IDLE_RESET_MS - 1000 }) });
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    s.bsc.sheetStatus = 503;
    await enqueue(s, variantId);
    await readQueued(s);
    expect((await state(s))?.priceHold).toMatchObject({ again: false, readDue: true });
    expect((await checklists(s))[0].queuedAt).toBeGreaterThan(0);
    await cancelScheduled(s.t as never);
  });

  test("the hold delays no drain and no Sync press", async () => {
    const s = await setup({ listing: hold({ again: true }) });
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a"] });
    s.bsc.add("a", "near_mint");
    await forSale(s, variantId, cardIds[0]);
    await cancelScheduled(s.t as never);
    expect(await s.me.mutation(api.listingSync.syncVariant, { variantId })).toEqual({ queued: true });
    await s.t.action(internal.listingDrain.drainOwner, { ownerId: OWNER, platform: "bsc" });
    expect(s.bsc.puts).toHaveLength(1);
    await cancelScheduled(s.t as never);
  });

  test("a listing kicked in the middle of a two-sheet checklist goes out after that sheet, once; then the prices", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a"], sheets: 2 });
    s.bsc.add("a", "near_mint", { lastSoldPrice: 2 });
    await forSale(s, variantId, cardIds[0]);
    await cancelScheduled(s.t as never);
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("marketplaceListingStates").collect())[0];
      await ctx.db.patch(row._id, { drainScheduledAt: undefined });
    });
    await enqueue(s, variantId);
    const clock = movableClock();
    s.bsc.onSheetRead = async () => {
      s.bsc.onSheetRead = undefined;
      expect(await s.t.run(async (ctx) => await kickListingDrain(ctx, OWNER, "bsc"))).toBe("requested");
    };
    await readQueued(s);

    // One sheet of two, nothing saved from it, the checklist back on the queue.
    expect(s.bsc.sheetReads).toHaveLength(1);
    expect(await values(s)).toEqual([]);
    const [row] = await checklists(s);
    expect(row.queuedAt).toBeGreaterThan(0);
    expect([row.triedAt, row.readAt]).toEqual([undefined, undefined]);
    expect((await state(s))?.drainLeaseToken).toBeUndefined();
    expect(await scheduled(s, "drainOwner")).toHaveLength(1);
    expect(await scheduled(s, "readQueued")).toHaveLength(1);

    await pass(s, clock, DRAIN_CONTINUE_MS);
    expect(s.bsc.puts).toHaveLength(1);
    expect(s.bsc.puts[0].listings.map((l) => [l.cardId, l.availableQuantity])).toEqual([["a", 1]]);
    const drainReads = s.bsc.sheetReads.length;

    await pass(s, clock, PRICE_READ_BACKOFF_MS);
    await runScheduled(s);
    expect(s.bsc.puts).toHaveLength(1);
    expect(s.bsc.sheetReads).toHaveLength(drainReads + 2);
    expect(s.bsc.mostInFlight).toBe(1);
    expect((await values(s)).map((v) => [v.cardId, v.lastSoldCents])).toEqual([[cardIds[0], 200]]);
    const [done] = await checklists(s);
    expect(done.queuedAt).toBeUndefined();
    expect(done.readAt).toBeGreaterThan(0);
  });

  test("a sheet call that meets a 401, a slow sign-in and a slow second try ends inside the lease", async () => {
    const s = await setup();
    const { variantId } = await seedChecklist(s.t, { refs: ["a"], sheets: 2 });
    s.bsc.add("a", "near_mint", { lastSoldPrice: 2 });
    await enqueue(s, variantId);
    const clock = movableClock();
    // The first sheet is slow but answers; the second is refused, then answered.
    s.bsc.statuses = [200, 401, 200];
    creds.onRefresh = () => {
      clock.skew += 270_000 + 15_000;
    };
    const slow: number[] = [];
    let atTheEnd: { left: number; drain: unknown } | undefined;
    s.bsc.onSheetRead = async () => {
      clock.skew += 105_000;
      slow.push(1);
      if (slow.length < 3) return;
      const left = (await state(s))!.drainLeaseExpiresAt! - Date.now();
      atTheEnd = {
        left,
        drain: await s.t.mutation(internal.listingDrain.claimDrain, {
          ownerId: OWNER,
          platform: "bsc",
          leaseToken: "drain-1",
        }),
      };
    };
    await readQueued(s);

    expect(atTheEnd!.left).toBeGreaterThan(0);
    expect(atTheEnd!.drain).toEqual({ claimed: false, reason: "busy" });
    // The sheet was the last: read whole, so it is saved.
    expect((await values(s)).map((v) => v.lastSoldCents)).toEqual([200]);
    await cancelScheduled(s.t as never);
  });

  test("stops at a refused sign-in, leaving the rest queued", async () => {
    const s = await setup();
    const one = await seedChecklist(s.t, { refs: ["a"] });
    const two = await seedChecklist(s.t, { refs: ["b"], name: "Two" });
    s.bsc.sheetStatus = 401;
    creds.refreshed = false;
    await enqueue(s, one.variantId);
    await enqueue(s, two.variantId);
    await readQueued(s);
    expect(s.bsc.sheetReads).toHaveLength(1);
    expect((await checklists(s)).map((r) => r.queuedAt !== undefined)).toEqual([false, true]);
    expect((await state(s))?.drainLeaseToken).toBeUndefined();
    expect((await state(s))?.priceHold).toMatchObject({ again: false, readDue: true });
    expect(await scheduled(s, "readQueued")).toHaveLength(1);
    await cancelScheduled(s.t as never);
  });

  test("a lease held elsewhere is retried once after a wait, then left", async () => {
    const s = await setup({ listing: { drainLeaseToken: "drain", drainLeaseExpiresAt: Date.now() + 600_000 } });
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    await enqueue(s, variantId);
    const before = Date.now();
    await readQueued(s);
    const retries = await scheduled(s, "readQueued");
    expect(retries.map((f) => f.args[0])).toEqual([{ ownerId: OWNER, retried: true }]);
    expect(retries[0].scheduledTime - before).toBeGreaterThanOrEqual(PRICE_READ_BACKOFF_MS);
    await cancelScheduled(s.t as never);
    await s.t.action(internal.priceGuide.readQueued, { ownerId: OWNER, retried: true });
    expect(await scheduled(s, "readQueued")).toEqual([]);
    expect(s.bsc.sheetReads).toEqual([]);
  });

  test("a price read never overlaps a drain's sheet read, either way round", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a"] });
    s.bsc.add("a", "near_mint");
    await forSale(s, variantId, cardIds[0]);
    await enqueue(s, variantId);

    // A drain that starts while the price read is reading is turned away.
    let during: Awaited<ReturnType<typeof drainOwnerImpl>> | undefined;
    s.bsc.onSheetRead = async () => {
      s.bsc.onSheetRead = undefined;
      during = await drainOwnerImpl(stubCtx(s.t), { ownerId: OWNER, platform: "bsc" });
    };
    await readQueued(s);
    expect(during).toMatchObject({ claimed: false, stoppedFor: "notClaimed" });
    expect(s.bsc.puts).toEqual([]);
    // ...and is run as soon as the read gives the lease back.
    expect(await scheduled(s, "drainOwner")).toHaveLength(1);
    await cancelScheduled(s.t as never);

    // A price read that starts while the drain is reading is turned away too.
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("priceGuideChecklists").collect()) {
        await ctx.db.patch(row._id, { queuedAt: Date.now() });
      }
    });
    const reads = s.bsc.sheetReads.length;
    s.bsc.onSheetRead = async () => {
      s.bsc.onSheetRead = undefined;
      await readQueued(s);
    };
    await drainOwnerImpl(stubCtx(s.t), { ownerId: OWNER, platform: "bsc" });
    // The drain's own read and its confirm; no third from the price read.
    expect(s.bsc.sheetReads).toHaveLength(reads + 2);
    expect(s.bsc.mostInFlight).toBe(1);
    await cancelScheduled(s.t as never);
  });

  test("a Sync press during a price read is not lost: the read gives way, and the drain lists", async () => {
    const s = await setup();
    const one = await seedChecklist(s.t, { refs: ["a"] });
    const two = await seedChecklist(s.t, { refs: ["b"], name: "Two" });
    s.bsc.add("a", "near_mint");
    await forSale(s, one.variantId, one.cardIds[0]);
    await enqueue(s, one.variantId);
    await enqueue(s, two.variantId);
    s.bsc.onSheetRead = async () => {
      s.bsc.onSheetRead = undefined;
      expect(await s.me.mutation(api.listingSync.syncVariant, { variantId: one.variantId })).toEqual({ queued: true });
    };
    await readQueued(s);

    // It stopped before the second checklist and handed over.
    expect(s.bsc.sheetReads).toHaveLength(1);
    expect((await checklists(s)).map((r) => r.queuedAt !== undefined)).toEqual([false, true]);
    expect((await state(s))?.lastDrainAt).toBeUndefined();
    expect(await scheduled(s, "drainOwner")).toHaveLength(1);
    const [again] = await scheduled(s, "readQueued");
    expect(again.scheduledTime - Date.now()).toBeGreaterThan(PRICE_READ_BACKOFF_MS - 5000);
    await cancelScheduled(s.t as never);

    await s.t.action(internal.listingDrain.drainOwner, { ownerId: OWNER, platform: "bsc" });
    expect(s.bsc.puts).toHaveLength(1);
    expect(s.bsc.puts[0].listings.map((l) => [l.cardId, l.availableQuantity])).toEqual([["a", 1]]);
    await cancelScheduled(s.t as never);
  });

  test("starts no new sheet after a minute, and reschedules what is left", async () => {
    const s = await setup();
    const one = await seedChecklist(s.t, { refs: ["a"] });
    const two = await seedChecklist(s.t, { refs: ["b"], name: "Two" });
    await enqueue(s, one.variantId);
    await enqueue(s, two.variantId);
    undoGate(); // its own Date.now spy
    undoGate = () => {};
    const realNow = Date.now.bind(Date);
    let skew = 0;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + skew);
    s.bsc.onSheetRead = async () => {
      skew += 61_000;
    };
    await readQueued(s);
    expect(s.bsc.sheetReads).toHaveLength(1);
    expect(await scheduled(s, "readQueued")).toHaveLength(1);
    await cancelScheduled(s.t as never);
  });

  test("never writes a price into the owner's copies or common prices", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a"] });
    s.bsc.add("a", "near_mint", { lastSoldPrice: 99, leastPriceForType: 98 });
    await forSale(s, variantId, cardIds[0]);
    const before = [await copies(s), await commonPrices(s)];
    await enqueue(s, variantId);
    await readQueued(s);
    await drainOwnerImpl(stubCtx(s.t), { ownerId: OWNER, platform: "bsc" });
    expect([await copies(s), await commonPrices(s)]).toEqual(before);
    expect(s.bsc.puts[0].listings[0].price).toBe(5);
    await cancelScheduled(s.t as never);
  });
});

// ── The shared call gate ─────────────────────────────────────────────────────

const seedGate = (s: S, over: Record<string, unknown> = {}) =>
  s.t.run(async (ctx) =>
    ctx.db.insert("marketplaceCallGates", {
      platform: "bsc",
      scope: "deployment",
      tokens: 10,
      refilledAt: Date.now(),
      openUntil: 0,
      streak: 0,
      lastOpenedAt: 0,
      consecutiveFailures: 0,
      lastFailureAt: 0,
      updatedAt: Date.now(),
      ...over,
    }),
  );
const gates = (s: S) => s.t.run(async (ctx) => await ctx.db.query("marketplaceCallGates").collect());
const gateOpenings = () => logged.filter((l) => l.includes('"bsc_gate_opened"'));

const openGate = () => ({
  openUntil: Date.now() + 30_000,
  openCause: "failures",
  streak: 1,
  lastOpenedAt: Date.now(),
});
const halfOpenGate = () => ({
  openUntil: Date.now() - 1000,
  openCause: "429",
  streak: 1,
  lastOpenedAt: Date.now() - 16_000,
});
const failingGate = () => ({ consecutiveFailures: PRICE_READ_GATE_FAILURE_LIMIT, lastFailureAt: Date.now() });

/** Another collector who lists, with their own sign-in. */
async function addSeller(s: S, ownerId: string) {
  await s.t.run(async (ctx) => {
    await ctx.db.insert("userProfiles", {
      userId: ownerId,
      marketplaceAccountIds: { bscSellerId: `seller-${ownerId}` },
      siteCredentials: [{ site: "buysportscards", hasCredentials: true }],
    } as never);
    await ctx.db.insert("marketplaceListingStates", {
      ownerId,
      platform: "bsc",
      listingStartedAt: NOW,
      lastUpdated: NOW,
    });
  });
}

/** Three sellers with two checklists each, whose first sheet calls are all in flight together. */
async function threeFailingAtOnce() {
  const s = await setup();
  const sellers = [OWNER, OTHER, "collector_prices_003"];
  await addSeller(s, sellers[1]);
  await addSeller(s, sellers[2]);
  for (const ownerId of sellers) {
    for (const name of ["One", "Two"]) {
      const { variantId } = await seedChecklist(s.t, { refs: ["a"], name: `${ownerId} ${name}` });
      await enqueue(s, variantId, { ownerId });
    }
  }
  s.bsc.add("a", "near_mint", { lastSoldPrice: 2 });
  s.bsc.sheetStatus = 503;
  const clock = movableClock();
  let arrived = 0;
  let release: () => void = () => {};
  const all = new Promise<void>((resolve) => {
    release = resolve;
  });
  s.bsc.onSheetRead = async () => {
    arrived += 1;
    if (arrived >= sellers.length) release();
    await all;
  };
  await Promise.all(sellers.map((ownerId) => s.t.action(internal.priceGuide.readQueued, { ownerId })));
  expect(s.bsc.mostInFlight).toBe(3);
  return { s, clock, sellers };
}

describe("the shared call gate", () => {
  test.each([
    ["open", openGate, (at: number) => at + COOLDOWN_STREAK_RESET_MS],
    ["half-open", halfOpenGate, (at: number) => at - 16_000 + COOLDOWN_STREAK_RESET_MS],
    ["counting three failures", failingGate, (at: number) => at + FAILURE_RUN_IDLE_RESET_MS],
  ] as const)("%s: nothing is claimed or called, and one read is due when it should be clear", async (_name, gate, due) => {
    const s = await setup();
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    await enqueue(s, variantId);
    const at = Date.now();
    await seedGate(s, gate());
    const before = await gates(s);
    await readQueued(s);

    expect(s.bsc.sheetReads).toEqual([]);
    expect(creds.tokenCalls).toBe(0);
    expect((await state(s))?.drainLeaseToken).toBeUndefined();
    // No probe lease, and nothing else of the gate's row, was written.
    expect(await gates(s)).toEqual(before);
    expect((await checklists(s))[0].queuedAt).toBeGreaterThan(0);
    const [read, ...more] = await scheduled(s, "readQueued");
    expect(more).toEqual([]);
    expect(read.args[0]).toEqual({ ownerId: OWNER, afterGate: true });
    expect(read.scheduledTime - due(at)).toBeGreaterThanOrEqual(0);
    expect(read.scheduledTime - due(at)).toBeLessThan(5000);

    // Neither another reader nor a newly queued checklist adds a second.
    await readQueued(s);
    const two = await seedChecklist(s.t, { refs: ["a"], name: "Two" });
    await s.t.mutation(internal.priceGuide.queueRead, { ownerId: OWNER, checklistId: two.variantId, since: Date.now() });
    expect(await scheduled(s, "readQueued")).toHaveLength(1);
    await cancelScheduled(s.t as never);
  });

  test.each([
    ["two failures", () => ({ consecutiveFailures: PRICE_READ_GATE_FAILURE_LIMIT - 1, lastFailureAt: Date.now() })],
    ["failures the gate has forgotten", () => ({ ...failingGate(), lastFailureAt: Date.now() - FAILURE_RUN_IDLE_RESET_MS - 1000 })],
    ["an opening too old to probe for", () => ({ ...halfOpenGate(), lastOpenedAt: Date.now() - COOLDOWN_STREAK_RESET_MS - 1000 })],
  ])("%s does not hold a read", async (_name, gate) => {
    const s = await setup();
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    await enqueue(s, variantId);
    await seedGate(s, gate());
    await readQueued(s);
    expect(s.bsc.sheetReads).toHaveLength(1);
    await cancelScheduled(s.t as never);
  });

  test("the read it deferred schedules no other if the gate is still not clear; a later checklist does", async () => {
    const s = await setup();
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    await enqueue(s, variantId);
    const rowId = await seedGate(s, failingGate());
    const clock = movableClock();
    await readQueued(s);
    // Listing calls go on failing until the deferred read is due.
    clock.skew += FAILURE_RUN_IDLE_RESET_MS - 1000;
    await s.t.run(async (ctx) => ctx.db.patch(rowId, { lastFailureAt: Date.now() }));
    clock.skew -= FAILURE_RUN_IDLE_RESET_MS - 1000;
    await pass(s, clock, FAILURE_RUN_IDLE_RESET_MS + 10);
    expect(s.bsc.sheetReads).toEqual([]);
    expect(await scheduled(s, "readQueued")).toEqual([]);

    const two = await seedChecklist(s.t, { refs: ["a"], name: "Two" });
    await s.t.mutation(internal.priceGuide.queueRead, { ownerId: OWNER, checklistId: two.variantId, since: Date.now() });
    await pass(s, clock, 1);
    expect(await scheduled(s, "readQueued")).toHaveLength(1);
    await cancelScheduled(s.t as never);
  });

  test("a deferred read whose sheet call fails long after it was due still counts as a second failure", async () => {
    const s = await setup();
    for (const name of ["One", "Two"]) {
      const { variantId } = await seedChecklist(s.t, { refs: ["a"], name });
      await enqueue(s, variantId);
    }
    await seedGate(s, failingGate());
    const clock = movableClock();
    await readQueued(s);
    s.bsc.sheetStatus = 500;
    // A refused sign-in and a slow renewal can take a sheet call this long.
    s.bsc.onSheetRead = async () => {
      clock.skew += FAILURE_RUN_IDLE_RESET_MS;
    };
    await pass(s, clock, FAILURE_RUN_IDLE_RESET_MS + 10);

    expect(s.bsc.sheetReads).toHaveLength(1);
    expect((await state(s))?.priceHold).toMatchObject({ again: true, readDue: false });
    expect(await scheduled(s, "readQueued")).toEqual([]);
  });

  test("a deferred read that finds a drain first is still the deferred read on its retry", async () => {
    const s = await setup({ listing: { drainLeaseToken: "drain", drainLeaseExpiresAt: Date.now() + 600_000 } });
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    await enqueue(s, variantId);
    await s.t.action(internal.priceGuide.readQueued, { ownerId: OWNER, afterGate: true });
    expect((await scheduled(s, "readQueued")).map((f) => f.args[0])).toEqual([
      { ownerId: OWNER, retried: true, afterGate: true },
    ]);
    await cancelScheduled(s.t as never);
  });

  test("three sellers failing at once stay under the gate's limit, and read their queues once it is clear", async () => {
    const { s, clock } = await threeFailingAtOnce();
    expect(s.bsc.sheetReads).toHaveLength(3);
    expect((await gates(s))[0].consecutiveFailures).toBe(3);

    // Each one's retry is due a minute on, finds three counted and calls nothing.
    await pass(s, clock, PRICE_READ_BACKOFF_MS);
    expect(s.bsc.sheetReads).toHaveLength(3);
    expect((await scheduled(s, "readQueued")).map((f) => f.args[0].afterGate)).toEqual([true, true, true]);
    expect(gateOpenings()).toEqual([]);

    s.bsc.sheetStatus = undefined;
    await pass(s, clock, FAILURE_RUN_IDLE_RESET_MS);
    await runScheduled(s);
    expect(s.bsc.sheetReads).toHaveLength(9);
    const rows = await checklists(s);
    expect(rows.map((r) => [r.queuedAt === undefined, r.readAt !== undefined])).toEqual(rows.map(() => [true, true]));
    expect(await scheduled(s, "readQueued")).toEqual([]);
    expect((await state(s))?.priceHold).toBeUndefined();
  });

  test("in an outage that goes on, the deferred reads fail once each and nothing asks again", async () => {
    const { s, clock } = await threeFailingAtOnce();
    await pass(s, clock, PRICE_READ_BACKOFF_MS);
    await pass(s, clock, FAILURE_RUN_IDLE_RESET_MS);
    await runScheduled(s);

    expect(s.bsc.sheetReads).toHaveLength(6);
    expect(await scheduled(s, "readQueued")).toEqual([]);
    expect((await state(s))?.priceHold).toMatchObject({ again: true, readDue: false });
    expect(gateOpenings()).toEqual([]);
    expect((await gates(s))[0].openUntil).toBe(0);
  });

  // Gates that would still grant a call (an open one is refused by `acquire`).
  // `openUntil` is after the grant in flight, so its success leaves the row be.
  const probeDue = () => ({ openUntil: Date.now() + 1, openCause: "429", streak: 1, lastOpenedAt: Date.now() });
  const failingSince = () => ({ openUntil: Date.now() + 1, ...failingGate() });

  test.each([
    ["half-open between two checklists of one run", 1, probeDue],
    ["counting three failures between two checklists of one run", 1, failingSince],
    ["half-open between two sheets of one checklist", 2, probeDue],
  ] as const)("%s: no further sheet call, and the checklist goes back on the queue", async (_name, sheets, gate) => {
    const s = await setup();
    const one = await seedChecklist(s.t, { refs: ["a"] });
    const two = await seedChecklist(s.t, { refs: ["a"], name: "Two", ...(sheets === 2 ? { sheets } : {}) });
    s.bsc.add("a", "near_mint", { lastSoldPrice: 2 });
    await enqueue(s, one.variantId);
    await enqueue(s, two.variantId, { queuedAt: Date.now() + 1 });
    const clock = movableClock();
    // Another seller's calls change the gate while the last wanted sheet is read.
    let changed: unknown;
    s.bsc.onSheetRead = async () => {
      if (s.bsc.sheetReads.length < sheets) return;
      s.bsc.onSheetRead = undefined;
      const [row] = await gates(s);
      await s.t.run(async (ctx) => ctx.db.patch(row._id, gate()));
      changed = await gates(s);
      clock.skew += 10; // past `openUntil`: the gate is no longer open
    };
    await readQueued(s);

    expect(s.bsc.sheetReads).toHaveLength(sheets);
    expect((await values(s)).map((v) => v.checklistId)).toEqual([one.variantId]);
    const left = (await checklists(s)).find((r) => r.checklistId === two.variantId)!;
    expect(left.queuedAt).toBeGreaterThan(0);
    expect([left.triedAt, left.readAt]).toEqual([undefined, undefined]);
    // No probe lease, and nothing else of the gate's row, was written.
    expect(await gates(s)).toEqual(changed);
    expect((await state(s))?.drainLeaseToken).toBeUndefined();
    expect((await state(s))?.priceHold).toMatchObject({ again: false, readDue: true });
    expect(await scheduled(s, "readQueued")).toHaveLength(1);
    await cancelScheduled(s.t as never);
  });

  test("delays no drain and no Sync press", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a"] });
    s.bsc.add("a", "near_mint");
    await forSale(s, variantId, cardIds[0]);
    await cancelScheduled(s.t as never);
    await seedGate(s, failingGate());
    await enqueue(s, variantId);
    await readQueued(s);
    expect(s.bsc.sheetReads).toEqual([]);
    expect(await s.me.mutation(api.listingSync.syncVariant, { variantId })).toEqual({ queued: true });
    await s.t.action(internal.listingDrain.drainOwner, { ownerId: OWNER, platform: "bsc" });
    expect(s.bsc.puts).toHaveLength(1);
    await cancelScheduled(s.t as never);
  });
});

// ── A sign-in that fails ─────────────────────────────────────────────────────

describe("a price read whose sign-in fails", () => {
  let refreshes = 0;
  const failures = [
    ["no token", () => (creds.token = null), () => creds.tokenCalls],
    [
      "signed out, the renewal refused",
      (bsc: FakeBsc) => {
        refreshes = 0;
        bsc.sheetStatus = 401;
        creds.refreshed = false;
        creds.onRefresh = () => {
          refreshes += 1;
        };
      },
      () => refreshes,
    ],
  ] as const;

  test.each(failures)("%s: one attempt per hold, however many checklists are queued", async (_name, fail, attempts) => {
    const s = await setup();
    fail(s.bsc);
    const clock = movableClock();
    let sets = 0;
    const match = async (count: number) => {
      for (let i = 0; i < count; i += 1) {
        const { variantId } = await seedChecklist(s.t, { refs: ["a"], name: `Set ${(sets += 1)}` });
        await s.t.mutation(internal.priceGuide.queueRead, { ownerId: OWNER, checklistId: variantId, since: Date.now() });
        await pass(s, clock, 1);
        await pass(s, clock, 4000);
      }
    };

    await match(10);
    expect(attempts()).toBe(1);
    // The first hold's one retry, a second failure, then the longer hold.
    await pass(s, clock, PRICE_READ_BACKOFF_MS);
    expect(attempts()).toBe(2);
    await match(20);
    expect(attempts()).toBe(2);
    await pass(s, clock, PRICE_READ_REPEAT_HOLD_MS);
    expect(attempts()).toBe(3);
    await cancelScheduled(s.t as never);
  });

  test("a paused marketplace holds nothing", async () => {
    const s = await setup();
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    await enqueue(s, variantId);
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "buysportscards");
    await readQueued(s);
    expect((await state(s))?.priceHold).toBeUndefined();
    await cancelScheduled(s.t as never);
  });

  test("a checklist put back is queued at the failure's own time, so it does not count as queued since", async () => {
    const s = await setup({
      listing: { drainLeaseToken: "price-1", drainLeaseFor: "prices", drainLeaseExpiresAt: Date.now() + 60_000, ...hold() },
    });
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    await enqueue(s, variantId, { queuedAt: undefined, triedAt: Date.now() });
    undoGate(); // its own Date.now spy
    undoGate = () => {};
    let tick = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => (tick += 1));
    await s.t.mutation(internal.priceGuide.readFailed, {
      ownerId: OWNER,
      leaseToken: "price-1",
      checklistId: variantId,
      conditionKey: "near_mint",
      how: "unsent",
    });
    expect((await checklists(s))[0].queuedAt).toBe((await state(s))!.priceHold!.failedAt);
  });
});

// ── The drain's save ─────────────────────────────────────────────────────────

describe("the drain saves the sheets it reads", () => {
  async function listed() {
    const s = await setup();
    const seeded = await seedChecklist(s.t, { refs: ["a", "b"] });
    s.bsc.add("a", "near_mint", { lastSoldPrice: 2, leastPriceForType: 1 });
    // Not held by NB, and not listed: its price is still saved.
    s.bsc.add("b", "near_mint", { lastSoldPrice: 4 });
    await forSale(s, seeded.variantId, seeded.cardIds[0]);
    return { s, ...seeded };
  }
  const drain = (s: S) => s.t.action(internal.listingDrain.drainOwner, { ownerId: OWNER, platform: "bsc" });
  const listedOk = async (s: S) => {
    expect(s.bsc.puts).toHaveLength(1);
    expect(s.bsc.puts[0].listings.map((l) => [l.cardId, l.availableQuantity])).toEqual([["a", 1]]);
    expect(await s.t.run(async (ctx) => await ctx.db.query("listingOutbox").collect())).toEqual([]);
    const [record] = await s.t.run(async (ctx) => await ctx.db.query("marketplaceListingSyncs").collect());
    expect(record).toMatchObject({ status: "idle", counts: { listed: 1, pushed: 1 } });
    expect(record.lastError).toBeUndefined();
  };

  test("every card on the sheet, once per condition read, with the drain's log line", async () => {
    const { s, variantId, cardIds } = await listed();
    await drain(s);
    await listedOk(s);
    await runScheduled(s);
    expect((await values(s)).map((v) => [v.cardId, v.checklistId, v.lastSoldCents, v.lowestListedCents])).toEqual([
      [cardIds[0], variantId, 200, 100],
      [cardIds[1], variantId, 400, undefined],
    ]);
    expect((await checklists(s))[0]).toMatchObject({ conditionKey: "near_mint", checklistId: variantId });
    // One line for the sheet, not one more for the read-back.
    expect(sheetLines()).toEqual([
      {
        msg: "price_guide_sheet",
        platform: "bsc",
        operation: "saveSheetPrices",
        path: "drain",
        rows: 2,
        withLastSold: 2,
        withLowestListed: 1,
      },
    ]);
  });

  test("a save that cannot be scheduled changes nothing about the listing", async () => {
    const { s } = await listed();
    const runAfter = vi.fn(async () => {
      throw new Error("scheduler down");
    });
    const report = await drainOwnerImpl(stubCtx(s.t, { scheduler: { runAfter } as never }), {
      ownerId: OWNER,
      platform: "bsc",
    });
    expect(runAfter).toHaveBeenCalled();
    expect(report.stoppedFor).toBe("done");
    await listedOk(s);
    expect(logged.some((l) => l.includes("price_guide_save_failed"))).toBe(true);
    await cancelScheduled(s.t as never);
  });

  test("unreadable market prices leave the row listable", async () => {
    const { s } = await listed();
    for (const row of s.bsc.rows) Object.assign(row, { lastSoldPrice: "n/a", leastPriceForType: -3 });
    await drain(s);
    await listedOk(s);
    await runScheduled(s);
    expect(await values(s)).toEqual([]);
  });
});

// ── Saving ───────────────────────────────────────────────────────────────────

describe("saveSheetValues", () => {
  const save = (
    s: S,
    checklistId: Id<"selectorOptions">,
    cardIds: Array<Id<"cardChecklist">>,
    entries: Array<{ cardId: Id<"cardChecklist">; lastSoldCents?: number; lowestListedCents?: number }>,
    from: "priceRead" | "drain" = "priceRead",
  ) =>
    s.t.mutation(internal.priceGuide.saveSheetValues, {
      ownerId: OWNER,
      checklistId,
      conditionKey: "near_mint",
      from,
      values: entries,
      cardIds,
    });

  test("keeps a last sold BSC no longer sends, clears a lowest listed, and makes no empty row", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a", "b", "c"] });
    const [a, b, c] = cardIds;
    await save(s, variantId, cardIds, [
      { cardId: a, lastSoldCents: 100, lowestListedCents: 90 },
      { cardId: b, lastSoldCents: 200, lowestListedCents: 190 },
      { cardId: c },
    ]);
    expect((await values(s)).map((v) => v.cardId)).toEqual([a, b]);
    await save(s, variantId, cardIds, [{ cardId: a }, { cardId: b, lastSoldCents: 0, lowestListedCents: 50 }]);
    expect((await values(s)).map((v) => [v.lastSoldCents, v.lowestListedCents])).toEqual([
      [100, undefined],
      [200, 50],
    ]);
  });

  test("a lowest listed of 0 is nothing listed: it clears the stored one and starts no row", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a", "b"] });
    const [a, b] = cardIds;
    await save(s, variantId, cardIds, [{ cardId: a, lastSoldCents: 100, lowestListedCents: 90 }]);
    await save(s, variantId, cardIds, [
      { cardId: a, lowestListedCents: 0 },
      { cardId: b, lowestListedCents: 0 },
    ]);
    expect((await values(s)).map((v) => [v.cardId, v.lastSoldCents, v.lowestListedCents])).toEqual([[a, 100, undefined]]);
  });

  test("a card not on the sheet is untouched", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a", "b"] });
    await save(s, variantId, cardIds, [{ cardId: cardIds[0], lowestListedCents: 90 }]);
    await save(s, variantId, cardIds, [{ cardId: cardIds[1], lowestListedCents: 80 }]);
    expect((await values(s)).map((v) => v.lowestListedCents)).toEqual([90, 80]);
  });

  test("a price read always stamps readAt; a drain only on a change or after an hour", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a"] });
    const entry = [{ cardId: cardIds[0], lastSoldCents: 100 }];
    await save(s, variantId, cardIds, entry, "drain");
    const readAt = async () => (await checklists(s))[0].readAt!;
    const stamp = (at: number) =>
      s.t.run(async (ctx) => {
        const [row] = await ctx.db.query("priceGuideChecklists").collect();
        await ctx.db.patch(row._id, { readAt: at });
      });
    const recent = Date.now() - 1000;
    await stamp(recent);
    await save(s, variantId, cardIds, entry, "drain");
    expect(await readAt()).toBe(recent);
    await save(s, variantId, cardIds, entry, "priceRead");
    expect(await readAt()).toBeGreaterThan(recent);
    const old = Date.now() - PRICE_SYNC_RESTAMP_MS - 1000;
    await stamp(old);
    await save(s, variantId, cardIds, entry, "drain");
    expect(await readAt()).toBeGreaterThan(old);
    await stamp(recent);
    await save(s, variantId, cardIds, [{ cardId: cardIds[0], lastSoldCents: 300 }], "drain");
    expect(await readAt()).toBeGreaterThan(recent);
  });

  test("500 cards a transaction; the last drops cards gone from the checklist and takes the median", async () => {
    const s = await setup();
    const refs = Array.from({ length: PRICE_SAVE_CARDS + 3 }, (_, i) => `r${i}`);
    const { variantId, cardIds } = await seedChecklist(s.t, { refs });
    // Over the suggestion's floor, so the median itself shows.
    const entries = cardIds.map((cardId, i) => ({ cardId, lastSoldCents: 100 + i + 1 }));
    await save(s, variantId, cardIds, entries);
    expect(await values(s)).toHaveLength(PRICE_SAVE_CARDS);
    await runScheduled(s);
    expect(await values(s)).toHaveLength(cardIds.length);
    expect((await checklists(s))[0].suggestedCents).toBe(100 + Math.round((1 + cardIds.length) / 2));
    // A card gone from the checklist takes its row with it.
    await save(s, variantId, cardIds.slice(0, 10), entries.slice(0, 10));
    expect(await values(s)).toHaveLength(10);
    expect((await checklists(s))[0].suggestedCents).toBe(106);
  });

  test("a card counts once, at the lower of its newest row's two values, from either", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, {
      refs: Array.from({ length: 10 }, (_, i) => `r${i}`),
    });
    const stored = async () => (await checklists(s))[0].suggestedCents;
    // Nine with only a listing, one with neither: nine cards, no suggestion.
    await save(s, variantId, cardIds, cardIds.slice(0, 9).map((cardId) => ({ cardId, lowestListedCents: 60 })));
    expect(await stored()).toBeUndefined();
    await save(s, variantId, cardIds, [
      ...cardIds.slice(0, 9).map((cardId) => ({ cardId, lastSoldCents: 90, lowestListedCents: 40 })),
      { cardId: cardIds[9], lastSoldCents: 40 },
    ]);
    expect(await stored()).toBe(40);
    await save(s, variantId, cardIds, cardIds.map((cardId) => ({ cardId, lastSoldCents: 90, lowestListedCents: 28 })));
    expect(await stored()).toBe(18);
  });

  test("withdraws a stored suggestion once a later save leaves nine priced cards", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, {
      refs: Array.from({ length: 10 }, (_, i) => `r${i}`),
    });
    const entries = cardIds.map((cardId) => ({ cardId, lastSoldCents: 35 }));
    await save(s, variantId, cardIds, entries);
    expect((await checklists(s))[0].suggestedCents).toBe(35);
    expect(await s.me.query(api.priceGuide.forChecklists, { checklistIds: [variantId] })).toHaveLength(1);
    // One card leaves the checklist, and its value with it.
    await save(s, variantId, cardIds.slice(0, 9), entries.slice(0, 9));
    expect(await values(s)).toHaveLength(9);
    expect((await checklists(s))[0].suggestedCents).toBeUndefined();
    expect(await s.me.query(api.priceGuide.forChecklists, { checklistIds: [variantId] })).toEqual([]);
  });

  test("drops the save when the owner is no longer connected", async () => {
    const s = await setup({ listing: { listingStartedAt: undefined, dormant: "noCredentials" } });
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a"] });
    await save(s, variantId, cardIds, [{ cardId: cardIds[0], lastSoldCents: 100 }]);
    expect(await values(s)).toEqual([]);
    expect(await checklists(s)).toEqual([]);
  });
});

// ── The screens' reads ───────────────────────────────────────────────────────

/** One saved value row, and by default its checklist's read state. */
const seedValue = (
  s: S,
  row: {
    ownerId?: string;
    checklistId: Id<"selectorOptions">;
    cardId: Id<"cardChecklist">;
    conditionKey?: string;
    lastSoldCents?: number;
    lowestListedCents?: number;
  },
) =>
  s.t.run(async (ctx) =>
    ctx.db.insert("priceGuideValues", { ownerId: OWNER, source: "bsc", conditionKey: "near_mint", ...row }),
  );
const seedRead = (
  s: S,
  row: {
    ownerId?: string;
    checklistId: Id<"selectorOptions">;
    conditionKey?: string;
    readAt?: number;
    suggestedCents?: number;
  },
) =>
  s.t.run(async (ctx) =>
    ctx.db.insert("priceGuideChecklists", { ownerId: OWNER, source: "bsc", conditionKey: "near_mint", ...row }),
  );

/** `setup` saves no preference, so the default is "Excellent" until a test picks one. */
const preferCondition = (s: S, defaultCondition: string) =>
  s.t.run(async (ctx) => {
    const profile = (await ctx.db.query("userProfiles").collect())[0];
    await ctx.db.patch(profile._id, { preferences: { defaultCondition } } as never);
  });

describe("forCards", () => {
  const forCards = (
    s: S,
    cards: Array<{ cardId: string; condition?: "Near Mint" | "Good" | "Poor" | "Very Good"; graded?: boolean }>,
  ) => s.me.query(api.priceGuide.forCards, { cards });

  test("returns no row for a graded entry, and still answers the raw one of the same pair", async () => {
    const s = await setup();
    await preferCondition(s, "Near Mint");
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a"] });
    await seedValue(s, { checklistId: variantId, cardId: cardIds[0], lastSoldCents: 46 });
    const [cardId] = cardIds;
    expect(await forCards(s, [{ cardId, graded: true }, { cardId, condition: "Near Mint", graded: true }])).toEqual([]);
    expect(await forCards(s, [{ cardId, graded: true }, { cardId, graded: false }])).toStrictEqual([
      { cardId, lastSoldCents: 46 },
    ]);
  });

  test("answers in the condition asked, else the default, with when it was read and no source or key", async () => {
    const s = await setup();
    await preferCondition(s, "Near Mint");
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a", "b"] });
    const [a, b] = cardIds;
    await seedValue(s, { checklistId: variantId, cardId: a, lastSoldCents: 46, lowestListedCents: 25 });
    await seedValue(s, { checklistId: variantId, cardId: a, conditionKey: "very_good", lastSoldCents: 10 });
    await seedValue(s, { checklistId: variantId, cardId: b, lowestListedCents: 99 });
    await seedRead(s, { checklistId: variantId, readAt: 1000 });
    await seedRead(s, { checklistId: variantId, conditionKey: "very_good", readAt: 2000 });

    expect(await forCards(s, [{ cardId: a }, { cardId: b }])).toStrictEqual([
      { cardId: a, lastSoldCents: 46, lowestListedCents: 25, readAt: 1000 },
      { cardId: b, lowestListedCents: 99, readAt: 1000 },
    ]);
    // The same card in two conditions is two answers; the same pair is one.
    expect(
      await forCards(s, [
        { cardId: a, condition: "Good" },
        { cardId: a, condition: "Near Mint" },
        { cardId: a, condition: "Good" },
      ]),
    ).toStrictEqual([
      { cardId: a, condition: "Good", lastSoldCents: 10, readAt: 2000 },
      { cardId: a, condition: "Near Mint", lastSoldCents: 46, lowestListedCents: 25, readAt: 1000 },
    ]);
    await preferCondition(s, "Very Good");
    expect(await forCards(s, [{ cardId: a }])).toStrictEqual([{ cardId: a, lastSoldCents: 10, readAt: 2000 }]);
  });

  test("with no preference saved, the default is Excellent's", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a"] });
    await seedValue(s, { checklistId: variantId, cardId: cardIds[0], conditionKey: "excellent", lastSoldCents: 7 });
    await seedValue(s, { checklistId: variantId, cardId: cardIds[0], lastSoldCents: 46 });
    expect(await forCards(s, [{ cardId: cardIds[0] }])).toStrictEqual([{ cardId: cardIds[0], lastSoldCents: 7 }]);
  });

  test("a vintage key answers the same NB condition", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a"], year: "1975" });
    await seedValue(s, { checklistId: variantId, cardId: cardIds[0], conditionKey: "nm", lastSoldCents: 300 });
    expect(await forCards(s, [{ cardId: cardIds[0], condition: "Near Mint" }])).toStrictEqual([
      { cardId: cardIds[0], condition: "Near Mint", lastSoldCents: 300 },
    ]);
  });

  test("leaves out another condition, a card with no value, a row with none, and an id that is not one", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a", "b", "c"] });
    const [a, b, c] = cardIds;
    await seedValue(s, { checklistId: variantId, cardId: a, lastSoldCents: 46 });
    await seedValue(s, { checklistId: variantId, cardId: b });
    expect(
      await forCards(s, [{ cardId: a, condition: "Poor" }, { cardId: b }, { cardId: c }, { cardId: "nonsense" }, { cardId: variantId }]),
    ).toEqual([]);
    expect(await forCards(s, [])).toEqual([]);
  });

  test("a card's newest row in the condition is the one read", async () => {
    const s = await setup();
    await preferCondition(s, "Near Mint");
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a"] });
    await seedValue(s, { checklistId: variantId, cardId: cardIds[0], lastSoldCents: 100 });
    await seedValue(s, { checklistId: variantId, cardId: cardIds[0], lastSoldCents: 200 });
    expect(await forCards(s, [{ cardId: cardIds[0] }])).toMatchObject([{ lastSoldCents: 200 }]);
  });

  test("never another seller's rows, and takes no owner", async () => {
    const s = await setup();
    await preferCondition(s, "Near Mint");
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a", "b"] });
    const [a, b] = cardIds;
    await seedValue(s, { ownerId: OTHER, checklistId: variantId, cardId: a, lastSoldCents: 1 });
    await seedRead(s, { ownerId: OTHER, checklistId: variantId, readAt: 1000 });
    await seedValue(s, { checklistId: variantId, cardId: b, lastSoldCents: 2 });
    // Mine is newer than theirs on the same card, and theirs newer than mine.
    await seedValue(s, { ownerId: OTHER, checklistId: variantId, cardId: b, lastSoldCents: 3 });
    expect(await forCards(s, [{ cardId: a }, { cardId: b }])).toStrictEqual([{ cardId: b, lastSoldCents: 2 }]);
    await expect(
      s.me.query(api.priceGuide.forCards, { cards: [{ cardId: a }], ownerId: OTHER } as never),
    ).rejects.toThrow();
  });

  test("at most 100, and only signed in", async () => {
    const s = await setup();
    const many = Array.from({ length: MAX_PRICE_CARDS_READ + 1 }, () => ({ cardId: "x" }));
    await expect(forCards(s, many)).rejects.toThrow(/at most 100 cards/);
    expect(await forCards(s, many.slice(1))).toEqual([]);
    await expect(s.t.query(api.priceGuide.forCards, { cards: [] })).rejects.toThrow(/Not authenticated/);
  });
});

describe("forChecklists", () => {
  const forChecklists = (s: S, checklistIds: string[]) => s.me.query(api.priceGuide.forChecklists, { checklistIds });

  test("the default condition's suggestion, else the most recently read one that has one", async () => {
    const s = await setup();
    await preferCondition(s, "Near Mint");
    const one = await seedChecklist(s.t, { refs: ["a"] });
    const two = await seedChecklist(s.t, { refs: ["a"], name: "Two" });
    const three = await seedChecklist(s.t, { refs: ["a"], name: "Three" });
    const none = await seedChecklist(s.t, { refs: ["a"], name: "None" });
    const vintage = await seedChecklist(s.t, { refs: ["a"], name: "Old", year: "1975" });
    await seedRead(s, { checklistId: one.variantId, readAt: 1000, suggestedCents: 25 });
    await seedRead(s, { checklistId: one.variantId, conditionKey: "poor", readAt: 9000, suggestedCents: 5 });
    // The default's row holds no suggestion: the newest that does.
    await seedRead(s, { checklistId: two.variantId, readAt: 9000 });
    await seedRead(s, { checklistId: two.variantId, conditionKey: "poor", readAt: 1000, suggestedCents: 5 });
    await seedRead(s, { checklistId: two.variantId, conditionKey: "excellent", readAt: 2000, suggestedCents: 18 });
    await seedRead(s, { checklistId: three.variantId, conditionKey: "very_good", readAt: 3000, suggestedCents: 12 });
    await seedRead(s, { checklistId: none.variantId, readAt: 1000 });
    await seedRead(s, { checklistId: vintage.variantId, conditionKey: "nm", readAt: 1000, suggestedCents: 99 });
    await seedRead(s, { checklistId: vintage.variantId, conditionKey: "vg", readAt: 2000, suggestedCents: 50 });

    const ids = [one, two, three, none, vintage].map((c) => c.variantId as string);
    expect(await forChecklists(s, [...ids, ids[0], "nonsense"])).toStrictEqual([
      { checklistId: one.variantId, suggestedCents: 25, offer: "line", readAt: 1000 },
      { checklistId: two.variantId, suggestedCents: 18, offer: "line", readAt: 2000 },
      { checklistId: three.variantId, suggestedCents: 12, offer: "button", readAt: 3000 },
      { checklistId: vintage.variantId, suggestedCents: 99, offer: "line", readAt: 1000 },
    ]);
    expect(await forChecklists(s, [])).toEqual([]);
  });

  test("offers against the caller's own common price for that checklist", async () => {
    const s = await setup();
    const one = await seedChecklist(s.t, { refs: ["a"] });
    const two = await seedChecklist(s.t, { refs: ["a"], name: "Two" });
    await seedRead(s, { checklistId: one.variantId, readAt: 1000, suggestedCents: 35 });
    await seedRead(s, { checklistId: two.variantId, readAt: 1000, suggestedCents: 25 });
    const offers = async () =>
      (await forChecklists(s, [one.variantId, two.variantId])).map((row) => row.offer);
    const price = (ownerId: string, variantId: Id<"selectorOptions">, priceCents: number) =>
      s.t.run(async (ctx) => ctx.db.insert("variantCommonPrices", { ownerId, variantId, priceCents, lastUpdated: NOW }));

    expect(await offers()).toEqual(["button", "line"]);
    // Another seller's price of the same checklist says nothing about mine.
    await price(OTHER, one.variantId, 35);
    expect(await offers()).toEqual(["button", "line"]);
    await price(OWNER, one.variantId, 35);
    await price(OWNER, two.variantId, 99);
    expect(await offers()).toEqual(["none", "line"]);
  });

  test("never another seller's", async () => {
    const s = await setup();
    const { variantId } = await seedChecklist(s.t, { refs: ["a"] });
    await seedRead(s, { ownerId: OTHER, checklistId: variantId, readAt: 9000, suggestedCents: 1 });
    expect(await forChecklists(s, [variantId])).toEqual([]);
    await seedRead(s, { checklistId: variantId, conditionKey: "poor", readAt: 1000, suggestedCents: 2 });
    expect(await forChecklists(s, [variantId])).toStrictEqual([
      { checklistId: variantId, suggestedCents: 2, offer: "button", readAt: 1000 },
    ]);
    await expect(
      s.me.query(api.priceGuide.forChecklists, { checklistIds: [variantId], ownerId: OTHER } as never),
    ).rejects.toThrow();
  });

  test("at most 200, only signed in, and it writes no common price", async () => {
    const s = await setup();
    const many = Array.from({ length: MAX_PRICE_CHECKLISTS_READ + 1 }, () => "x");
    await expect(forChecklists(s, many)).rejects.toThrow(/at most 200 checklists/);
    expect(await forChecklists(s, many.slice(1))).toEqual([]);
    await expect(s.t.query(api.priceGuide.forChecklists, { checklistIds: [] })).rejects.toThrow(/Not authenticated/);
    expect(await commonPrices(s)).toEqual([]);
  });
});

// ── Clean-up ─────────────────────────────────────────────────────────────────

describe("clean-up", () => {
  async function filled(s: S, rows = 3) {
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a"] });
    await s.t.run(async (ctx) => {
      for (const ownerId of [OWNER, OTHER]) {
        await ctx.db.insert("priceGuideChecklists", { ownerId, source: "bsc", checklistId: variantId, conditionKey: "near_mint" });
        for (let i = 0; i < (ownerId === OWNER ? rows : 1); i += 1) {
          await ctx.db.insert("priceGuideValues", {
            ownerId,
            source: "bsc",
            checklistId: variantId,
            conditionKey: "near_mint",
            cardId: cardIds[0],
            lastSoldCents: 100,
          });
        }
      }
    });
  }
  const owners = async (s: S) => ({
    values: [...new Set((await values(s)).map((v) => v.ownerId))],
    checklists: (await checklists(s)).map((c) => c.ownerId),
  });

  test("removing the sign-in deletes that seller's prices, a page at a time, and nobody else's", async () => {
    const s = await setup();
    await filled(s, PRICE_GUIDE_CLEAR_ROWS + 5);
    await s.t.run(async (ctx) => await stopListingForSite(ctx, OWNER, "buysportscards"));
    await runScheduled(s);
    expect(await owners(s)).toEqual({ values: [OTHER], checklists: [OTHER] });
  });

  test("another site's sign-in leaves them", async () => {
    const s = await setup();
    await filled(s);
    await s.t.run(async (ctx) => await stopListingForSite(ctx, OWNER, "ebay"));
    expect((await owners(s)).values).toEqual([OWNER, OTHER]);
    expect(await scheduled(s, "clearOwner")).toEqual([]);
  });

  test("connecting again before the clear ends still deletes what was there at the disconnect, and only that", async () => {
    const s = await setup();
    const { variantId, cardIds } = await seedChecklist(s.t, { refs: ["a"] });
    const value = (cardId: Id<"cardChecklist">, lastSoldCents: number) =>
      s.t.run(async (ctx) =>
        ctx.db.insert("priceGuideValues", {
          ownerId: OWNER,
          source: "bsc",
          checklistId: variantId,
          conditionKey: "near_mint",
          cardId,
          lastSoldCents,
        }),
      );
    await s.t.run(async (ctx) => {
      for (let i = 0; i < PRICE_GUIDE_CLEAR_ROWS + 1; i += 1) {
        await ctx.db.insert("priceGuideValues", {
          ownerId: OWNER,
          source: "bsc",
          checklistId: variantId,
          conditionKey: "near_mint",
          cardId: cardIds[0],
          lastSoldCents: 1,
        });
      }
    });
    await s.t.run(async (ctx) => await stopListingForSite(ctx, OWNER, "buysportscards"));
    // The first page went with the disconnect; one row waits for the next.
    const [waiting] = await values(s);
    expect(await values(s)).toHaveLength(1);

    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("marketplaceListingStates").collect())[0];
      await ctx.db.patch(row._id, { listingStartedAt: Date.now(), dormant: undefined });
      // Updated after the reconnect, but from before the disconnect: it goes too.
      await ctx.db.patch(waiting._id, { lastSoldCents: 7 });
    });
    await new Promise((resolve) => setImmediate(resolve));
    const before = Date.now();
    while (Date.now() < before + 2) await Promise.resolve();
    const since = await value(cardIds[0], 9);

    await runScheduled(s);
    expect((await values(s)).map((v) => [v._id, v.lastSoldCents])).toEqual([[since, 9]]);
  });

  test("the set-builder reset drains both tables", async () => {
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    const s = await setup();
    await filled(s);
    await s.t.mutation(internal.selectorOptions.resetMarketplaceListingBatch, {});
    expect(await owners(s)).toEqual({ values: [], checklists: [] });
  });

  test("a test user's reset deletes their own, past one batch, counted with their listing rows", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const s = await setup({ listing: null });
    await filled(s, PRICE_GUIDE_CLEAR_ROWS + 5);
    const counts = await s.me.action(api.testing.resetMyTestState, {});
    expect(counts.marketplaceListing).toBe(PRICE_GUIDE_CLEAR_ROWS + 6);
    expect(await owners(s)).toEqual({ values: [OTHER], checklists: [OTHER] });
  });
});
