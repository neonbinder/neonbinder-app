/**
 * NEO-370 Revision 4 — the Sync status tab's reads (`convex/listingSync.ts`):
 * `syncStatus`, `syncSetProblems`, and the admin's read-only view of them
 * (`adminSyncOwners`, `adminSyncStatus`, `adminSyncSetProblems`).
 *
 * The rules pinned here:
 *   - every label comes from NB's own rows (the set's season and name, the
 *     variant, the card's number and players), never a marketplace value;
 *   - the queue reads oldest first and the sets most recent run first, each
 *     capped (`STATUS_CAPS`) with the first few problems per set, so the
 *     subscription stays a few hundred reads;
 *   - "running" is the owner's drain lease, plus the set whose run holds its
 *     lease now; a run whose lease lapsed reads as its last result;
 *   - a lease token, a marketplace card id and a seller account id never
 *     reach a client;
 *   - the admin functions refuse anyone who is not an admin, and the
 *     all-collectors view is capped by owners and by per-owner lists;
 *   - the admin names a collector by public profile, else a plain unnamed
 *     label (`named: false`, for the page to ask Clerk), never the raw id.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { ADMIN_ALL_CAPS, ADMIN_STATUS_OWNERS, STATUS_CAPS, UNNAMED_COLLECTOR } from "./listingSync";
import { DRAIN_LEASE_MS } from "./listingDrain";
import { MISSING_SET_LABEL } from "./lib/listingLabels";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_370s" };
const THEM = { subject: "collector_them_370s" };
const ADMIN = { subject: "admin", role: "admin" };

const BASE_LABEL = "2024 Topps Chrome";
const GOLD_LABEL = "2024 Topps Chrome Gold Refractor";

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  return { t, fx, me: t.withIdentity(ME), them: t.withIdentity(THEM), admin: t.withIdentity(ADMIN) };
}
type S = Awaited<ReturnType<typeof setup>>;

const listOn = (s: S, owner = ME.subject, extra: Record<string, unknown> = {}) =>
  s.t.run((ctx) =>
    ctx.db.insert("marketplaceListingStates", {
      ownerId: owner,
      platform: "bsc",
      listingStartedAt: 1,
      platformAccountId: "seller-secret-acct",
      lastUpdated: 0,
      ...extra,
    }),
  );

/** A saved BSC sign-in: with a listing state row, that is listing (Revision 5). */
const connect = (s: S, owner = ME.subject) =>
  s.t.run((ctx) =>
    ctx.db.insert("userProfiles", { userId: owner, siteCredentials: [{ site: "buysportscards", hasCredentials: true }] }),
  );

const queue = (s: S, cardId: Id<"cardChecklist">, variantId: Id<"selectorOptions">, changedAt: number, owner = ME.subject) =>
  s.t.run((ctx) =>
    ctx.db.insert("listingOutbox", { ownerId: owner, platform: "bsc", cardId, variantId, seq: 1, changedAt }),
  );

const record = (s: S, variantId: Id<"selectorOptions">, extra: Record<string, unknown> = {}, owner = ME.subject) =>
  s.t.run((ctx) =>
    ctx.db.insert("marketplaceListingSyncs", {
      ownerId: owner,
      variantId,
      platform: "bsc",
      status: "idle",
      problems: [],
      conditionsPushed: [],
      lastUpdated: 1,
      ...extra,
    }),
  );

const bsc = async (s: S, who: "me" | "them" = "me") => {
  const status = await s[who].query(api.listingSync.syncStatus, {});
  // NEO-415: every listing platform answers, BSC first.
  expect(status.platforms.map((p) => p.platform)).toEqual(["bsc", "ebay"]);
  return status.platforms[0];
};

describe("syncStatus", () => {
  test("signed out: refused", async () => {
    const s = await setup();
    await expect(s.t.query(api.listingSync.syncStatus, {})).rejects.toThrow();
    await expect(
      s.t.query(api.listingSync.syncSetProblems, { variantId: s.fx.baseId, platform: "bsc" }),
    ).rejects.toThrow();
  });

  test("a collector who never listed: an empty BSC entry", async () => {
    const s = await setup();
    expect(await bsc(s)).toEqual({
      platform: "bsc",
      connected: false,
      listing: false,
      needsReauth: false,
      paused: false,
      sellerConflict: false,
      listedTotal: 0,
      running: null,
      queued: { cards: [], more: false },
      queuedSets: [],
      sets: [],
    });
  });

  test("a saved sign-in held off by the E2E test marker reads connected, not listing (no 'not started' state)", async () => {
    const s = await setup();
    await connect(s);
    await listOn(s, ME.subject, { listingStartedAt: undefined, testListingOff: true });
    expect(await bsc(s)).toMatchObject({ connected: true, listing: false, paused: false, sellerConflict: false });
  });

  test("names queued cards and sets from NB rows, oldest change first, and hides every secret", async () => {
    const s = await setup();
    await connect(s);
    await listOn(s, ME.subject, { drainScheduledAt: 4000, lastDrainAt: 3000 });
    await queue(s, s.fx.strawberry2, s.fx.baseId, 200);
    await queue(s, s.fx.gold1, s.fx.goldId, 100);
    await queue(s, s.fx.gooden1, s.fx.baseId, 50, THEM.subject);
    await record(s, s.fx.baseId, {
      lastRunAt: 900,
      lastSuccessAt: 900,
      counts: { listed: 3, pushed: 2, zeroed: 1, skipped: 1 },
      leaseToken: "lease-secret",
      problems: [
        { cardId: s.fx.gooden1, platformCardId: "bsc-secret-card", reason: "rejected", detail: "Price too low" },
        { reason: "notOnSheet", platformCardId: "bsc-secret-card-2" },
      ],
      problemsTotal: 2,
    });
    const p = await bsc(s);
    expect(p).toMatchObject({ connected: true, listing: true, running: null, scheduledAt: 4000, lastDrainAt: 3000 });
    expect(p.queued).toEqual({
      cards: [
        { cardId: s.fx.gold1, cardNo: "1", cardLabel: "Dwight Gooden", variantId: s.fx.goldId, setLabel: GOLD_LABEL, changedAt: 100 },
        {
          cardId: s.fx.strawberry2,
          cardNo: "2",
          cardLabel: "Darryl Strawberry",
          variantId: s.fx.baseId,
          setLabel: BASE_LABEL,
          changedAt: 200,
        },
      ],
      more: false,
    });
    // NEO-759: the same window by set, oldest set first; each under 5 cards names them.
    expect(p.queuedSets).toEqual([
      {
        variantId: s.fx.goldId,
        setLabel: GOLD_LABEL,
        count: 1,
        oldestAt: 100,
        cards: [
          { cardId: s.fx.gold1, cardNo: "1", cardLabel: "Dwight Gooden", variantId: s.fx.goldId, setLabel: GOLD_LABEL, changedAt: 100 },
        ],
      },
      {
        variantId: s.fx.baseId,
        setLabel: BASE_LABEL,
        count: 1,
        oldestAt: 200,
        cards: [
          {
            cardId: s.fx.strawberry2,
            cardNo: "2",
            cardLabel: "Darryl Strawberry",
            variantId: s.fx.baseId,
            setLabel: BASE_LABEL,
            changedAt: 200,
          },
        ],
      },
    ]);
    expect(p.listedTotal).toBe(3);
    expect(p.sets).toEqual([
      {
        variantId: s.fx.baseId,
        setLabel: BASE_LABEL,
        status: "idle",
        lastRunAt: 900,
        lastSuccessAt: 900,
        counts: { listed: 3, pushed: 2, zeroed: 1, skipped: 1 },
        problemsTotal: 2,
        problems: [
          // NB's card id rides along (the tab links the row to the card's panel); never the marketplace's.
          { cardId: s.fx.gooden1, cardNo: "1", cardLabel: "Dwight Gooden", reason: "rejected", detail: "Price too low" },
          { reason: "notOnSheet" },
        ],
        // NEO-759: both are reportable, so both are errors.
        errors: [
          { cardId: s.fx.gooden1, cardNo: "1", cardLabel: "Dwight Gooden", reason: "rejected", detail: "Price too low" },
          { reason: "notOnSheet" },
        ],
        errorsTotal: 2,
        // Both held-back cards are reportable errors: none is a hold the tab shows as held back.
        heldBack: 0,
        held: [],
        steps: [],
      },
    ]);
    const json = JSON.stringify(p);
    for (const secret of ["lease-secret", "bsc-secret-card", "seller-secret-acct", "bsc-ref-"]) {
      expect(json).not.toContain(secret);
    }
    // Each collector sees their own queue and sets only.
    const theirs = await bsc(s, "them");
    expect(theirs.queued.cards.map((c) => c.cardId)).toEqual([s.fx.gooden1]);
    expect(theirs.sets).toEqual([]);
  });


  // Jason, 2026-12-10: "The same rules as everything else. If it is an NB decision, ie missing price, price to low,
  // etc then it does not show up. However if it is an error of any sort, including May be on MySlabs then it does".
  test("counts and names only the held-back cards that are errors but no reportable one; an NB decision never counts", async () => {
    const s = await setup();
    await connect(s);
    await listOn(s, ME.subject, {});
    await record(s, s.fx.baseId, {
      lastRunAt: 900,
      lastSuccessAt: 900,
      counts: { listed: 1, pushed: 0, zeroed: 0, skipped: 7 },
      problems: [
        { cardId: s.fx.gooden1, reason: "graded" },
        { cardId: s.fx.strawberry2, reason: "noPrice" },
        { cardId: s.fx.gold1, reason: "priceTooHigh" },
        { cardId: s.fx.gooden1, reason: "noPhoto" },
        { cardId: s.fx.strawberry2, reason: "noCondition" },
        { cardId: s.fx.gold1, reason: "setupIncomplete" },
        { cardId: s.fx.gooden1, reason: "mayBeListed" },
        { cardId: s.fx.gold1, reason: "rejected", detail: "Price too low" },
        { reason: "noPrice" },
      ],
      problemsTotal: 9,
    });
    const set = (await bsc(s)).sets[0];
    // Only the may-be-listed hold counts and is named; the NB decisions, the rejection (a pink error) and the row with no card do not.
    expect(set.heldBack).toBe(1);
    expect(set.held).toEqual([{ cardId: s.fx.gooden1, cardNo: "1", cardLabel: "Dwight Gooden", reason: "mayBeListed" }]);
  });

  test("a set held back only by NB decisions reports no held-back cards", async () => {
    const s = await setup();
    await connect(s);
    await listOn(s, ME.subject, {});
    await record(s, s.fx.baseId, {
      lastRunAt: 900,
      lastSuccessAt: 900,
      counts: { listed: 1, pushed: 0, zeroed: 0, skipped: 2 },
      problems: [
        { cardId: s.fx.strawberry2, reason: "noPrice" },
        { cardId: s.fx.gooden1, reason: "graded" },
      ],
      problemsTotal: 2,
    });
    const set = (await bsc(s)).sets[0];
    expect(set.heldBack).toBe(0);
    expect(set.held).toEqual([]);
  });

  test("running: from the drain lease, and the set whose run holds its lease", async () => {
    const s = await setup();
    const expires = Date.now() + 5 * 60_000;
    await listOn(s, ME.subject, { drainLeaseToken: "drain-secret", drainLeaseExpiresAt: expires });
    expect((await bsc(s)).running).toEqual({ startedAt: expires - DRAIN_LEASE_MS, steps: [] });
    await record(s, s.fx.goldId, {
      status: "running",
      lastRunAt: 1000,
      leaseToken: "lease-secret",
      leaseExpiresAt: Date.now() + 60_000,
    });
    const p = await bsc(s);
    expect(p.running).toEqual({ startedAt: expires - DRAIN_LEASE_MS, variantId: s.fx.goldId, setLabel: GOLD_LABEL, steps: [] });
    expect(p.sets.map((x) => x.status)).toEqual(["running"]);
    expect(JSON.stringify(p)).not.toContain("drain-secret");
  });

  test("a lapsed drain lease is not running; a run whose lease lapsed reads as its last result", async () => {
    const s = await setup();
    await listOn(s, ME.subject, { drainLeaseToken: "drain", drainLeaseExpiresAt: Date.now() - 1 });
    await record(s, s.fx.baseId, { status: "running", lastRunAt: 20, leaseExpiresAt: Date.now() - 1 });
    await record(s, s.fx.goldId, {
      status: "running",
      lastRunAt: 10,
      leaseExpiresAt: Date.now() - 1,
      lastError: "It stopped.",
    });
    const p = await bsc(s);
    expect(p.running).toBeNull();
    expect(p.sets.map((x) => [x.variantId, x.status])).toEqual([
      [s.fx.baseId, "idle"],
      [s.fx.goldId, "error"],
    ]);
  });

  test("a running set record alone (no drain lease) still reads as running since its run began", async () => {
    const s = await setup();
    await listOn(s);
    await record(s, s.fx.baseId, { status: "running", lastRunAt: 1234, leaseExpiresAt: Date.now() + 60_000 });
    expect((await bsc(s)).running).toEqual({ startedAt: 1234, variantId: s.fx.baseId, setLabel: BASE_LABEL, steps: [] });
  });

  test("NEO-415: the running set's steps, and each set's last run, in run order (NB condition names only)", async () => {
    const s = await setup();
    await listOn(s);
    const steps = [
      { kind: "read", condition: "Mint", conditions: ["Mint", "Near Mint"], status: "done", finishedAt: 5 },
      { kind: "read", condition: "Excellent", conditions: ["Excellent"], status: "working" },
      { kind: "send", status: "waiting" },
    ];
    await record(s, s.fx.baseId, {
      status: "running",
      lastRunAt: 50,
      leaseToken: "lease-secret",
      leaseExpiresAt: Date.now() + 60_000,
      progress: { runStartedAt: 50, steps },
    });
    await record(s, s.fx.goldId, {
      status: "idle",
      lastRunAt: 10,
      progress: { runStartedAt: 10, steps: [{ kind: "read", status: "done", finishedAt: 11 }, { kind: "send", status: "done", finishedAt: 12 }] },
    });
    const live = [
      { kind: "read", condition: "Mint", conditions: ["Mint", "Near Mint"], status: "done" },
      { kind: "read", condition: "Excellent", conditions: ["Excellent"], status: "working" },
      { kind: "send", status: "waiting" },
    ];
    const p = await bsc(s);
    expect(p.running).toMatchObject({ variantId: s.fx.baseId, steps: live });
    expect(p.sets.map((x) => [x.variantId, x.steps])).toEqual([
      [s.fx.baseId, live],
      [s.fx.goldId, [{ kind: "read", status: "done" }, { kind: "send", status: "done" }]],
    ]);
  });

  test("NEO-415: a run that died holding its lease reads finished: its working step failed, nothing waiting", async () => {
    const s = await setup();
    await listOn(s);
    await record(s, s.fx.baseId, {
      status: "running",
      lastRunAt: 50,
      leaseExpiresAt: Date.now() - 1,
      progress: {
        runStartedAt: 50,
        steps: [
          { kind: "read", condition: "Poor", conditions: ["Poor"], status: "done", finishedAt: 5 },
          { kind: "send", status: "working" },
          { kind: "confirm", condition: "Poor", conditions: ["Poor"], status: "waiting" },
        ],
      },
    });
    const p = await bsc(s);
    expect(p.running).toBeNull();
    expect(p.sets[0].steps).toEqual([
      { kind: "read", condition: "Poor", conditions: ["Poor"], status: "done" },
      { kind: "send", status: "failed" },
    ]);
  });

  test("NEO-433: a run that only compared reads as one check step, done, on the set's row and no step is dropped", async () => {
    const s = await setup();
    await listOn(s);
    await record(s, s.fx.baseId, {
      status: "idle",
      lastRunAt: 10,
      progress: { runStartedAt: 10, steps: [{ kind: "check", status: "done", finishedAt: 11 }] },
    });
    const p = await bsc(s);
    expect(p.sets[0].steps).toEqual([{ kind: "check", status: "done" }]);
  });

  test("a set gone from NB reads as such; a queued card gone from the catalog keeps its id only", async () => {
    const s = await setup();
    await listOn(s);
    await record(s, s.fx.goldId, { lastRunAt: 5 });
    await queue(s, s.fx.strawberry2, s.fx.baseId, 1);
    await s.t.run(async (ctx) => {
      await ctx.db.delete(s.fx.goldId);
      await ctx.db.delete(s.fx.strawberry2);
    });
    const p = await bsc(s);
    expect(p.sets[0].setLabel).toBe(MISSING_SET_LABEL);
    expect(p.queued.cards).toEqual([
      { cardId: s.fx.strawberry2, variantId: s.fx.baseId, setLabel: BASE_LABEL, changedAt: 1 },
    ]);
  });

  test("caps: queued cards and sets at their limits with `more`, the latest run first, five problems a set", async () => {
    const s = await setup();
    await listOn(s);
    await s.t.run(async (ctx) => {
      for (let i = 0; i < STATUS_CAPS.queued + 1; i += 1) {
        await ctx.db.insert("listingOutbox", {
          ownerId: ME.subject,
          platform: "bsc",
          cardId: s.fx.gooden1,
          variantId: s.fx.baseId,
          seq: 1,
          changedAt: 10_000 - i,
        });
      }
      for (let i = 0; i < STATUS_CAPS.sets + 1; i += 1) {
        await ctx.db.insert("marketplaceListingSyncs", {
          ownerId: ME.subject,
          variantId: s.fx.baseId,
          platform: "bsc",
          status: "idle",
          lastRunAt: i,
          problems: Array.from({ length: 8 }, (_, n) => ({ cardId: s.fx.gooden1, reason: "noPrice" as const, detail: `hold ${n}` })),
          problemsTotal: 12,
          conditionsPushed: [],
          lastUpdated: 1,
        });
      }
    });
    const p = await bsc(s);
    expect(p.queued.cards).toHaveLength(STATUS_CAPS.queued);
    expect(p.queued.more).toBe(true);
    const changed = p.queued.cards.map((c) => c.changedAt);
    expect(changed).toEqual([...changed].sort((a, b) => a - b));
    expect(changed[0]).toBe(10_000 - STATUS_CAPS.queued);
    expect(p.sets).toHaveLength(STATUS_CAPS.sets);
    expect(p.sets[0].lastRunAt).toBe(STATUS_CAPS.sets);
    expect(p.sets.map((x) => x.lastRunAt)).not.toContain(0);
    expect(p.sets.every((x) => x.problems.length === STATUS_CAPS.problemsPerSet && x.problemsTotal === 12)).toBe(true);
    // Queued cards are named (card + players) for the first `queuedLabelled` only; the rest carry ids, set and time.
    expect(p.queued.cards.filter((c) => c.cardNo !== undefined)).toHaveLength(STATUS_CAPS.queuedLabelled);
    expect(p.queued.cards.slice(STATUS_CAPS.queuedLabelled).every((c) => c.cardNo === undefined && c.cardLabel === undefined)).toBe(
      true,
    );
    expect(p.queued.cards[STATUS_CAPS.queuedLabelled]).toEqual({
      cardId: s.fx.gooden1,
      variantId: s.fx.baseId,
      setLabel: BASE_LABEL,
      changedAt: 10_000 - STATUS_CAPS.queued + STATUS_CAPS.queuedLabelled,
    });
    // Card names are read for the first `problemCards` problems; the rest carry the reason alone.
    const named = p.sets.flatMap((x) => x.problems).filter((x) => x.cardNo !== undefined);
    expect(named).toHaveLength(STATUS_CAPS.problemCards);
  });
});

describe("queuedSets (NEO-759)", () => {
  const rows = (s: S, n: number, variantId: Id<"selectorOptions">, from: number, cardId?: Id<"cardChecklist">) =>
    s.t.run(async (ctx) => {
      for (let i = 0; i < n; i += 1) {
        await ctx.db.insert("listingOutbox", {
          ownerId: ME.subject,
          platform: "bsc",
          cardId: cardId ?? s.fx.gooden1,
          variantId,
          seq: 1,
          changedAt: from + i,
        });
      }
    });

  test("under 5 cards a set names each one; from 5 it is one line; sets read oldest first", async () => {
    const s = await setup();
    await listOn(s);
    // Base: 5 cards, oldest at 100. Gold: 4 cards, oldest at 50 (so it reads first).
    await rows(s, 5, s.fx.baseId, 100);
    await rows(s, 4, s.fx.goldId, 50, s.fx.gold1);
    const p = await bsc(s);
    expect(p.queuedSets.map((x) => [x.variantId, x.setLabel, x.count, x.oldestAt])).toEqual([
      [s.fx.goldId, GOLD_LABEL, 4, 50],
      [s.fx.baseId, BASE_LABEL, 5, 100],
    ]);
    expect(p.queuedSets[0].cards).toHaveLength(4);
    expect(p.queuedSets[0].cards![0]).toEqual({
      cardId: s.fx.gold1,
      cardNo: "1",
      cardLabel: "Dwight Gooden",
      variantId: s.fx.goldId,
      setLabel: GOLD_LABEL,
      changedAt: 50,
    });
    expect(p.queuedSets[1].cards).toBeUndefined();
    // The flat list the admin reads stays.
    expect(p.queued.cards).toHaveLength(9);
  });

  test("a set's cards are named only while the platform's label budget (queuedLabelled) lasts; the rest carry id, set and time", async () => {
    const s = await setup();
    await listOn(s);
    // Distinct cards, four to a set (so each set lists its cards), two more than the budget.
    const total = STATUS_CAPS.queuedLabelled + 2;
    await s.t.run(async (ctx) => {
      const { _id: _cardId, _creationTime: _cardTime, ...card } = (await ctx.db.get(s.fx.gooden1))!;
      const { _id: _variantId, _creationTime: _variantTime, ...variant } = (await ctx.db.get(s.fx.baseId))!;
      const variantIds: Id<"selectorOptions">[] = [];
      for (let i = 0; i < total; i += 1) {
        if (i % 4 === 0) variantIds.push(await ctx.db.insert("selectorOptions", variant));
        const cardId = await ctx.db.insert("cardChecklist", { ...card, cardNumber: `Q${i}` });
        await ctx.db.insert("listingOutbox", {
          ownerId: ME.subject,
          platform: "bsc",
          cardId,
          variantId: variantIds[variantIds.length - 1],
          seq: 1,
          changedAt: 1000 + i,
        });
      }
    });
    const p = await bsc(s);
    const inSets = p.queuedSets.flatMap((x) => x.cards ?? []);
    expect(inSets).toHaveLength(total);
    const named = inSets.filter((c) => c.cardNo !== undefined);
    expect(named).toHaveLength(STATUS_CAPS.queuedLabelled);
    // The ones past the budget are the newest, and carry id, set and time alone.
    const bare = inSets.filter((c) => c.cardNo === undefined);
    expect(bare).toHaveLength(2);
    expect(bare.every((c) => c.cardLabel === undefined && typeof c.setLabel === "string" && c.changedAt >= 1000)).toBe(true);
    expect(p.queued.cards.filter((c) => c.cardNo !== undefined)).toHaveLength(STATUS_CAPS.queuedLabelled);
  });

  test("a window cut at STATUS_CAPS.queued counts the window and says more", async () => {
    const s = await setup();
    await listOn(s);
    await rows(s, STATUS_CAPS.queued + 5, s.fx.baseId, 1);
    const p = await bsc(s);
    expect(p.queued.more).toBe(true);
    expect(p.queuedSets).toEqual([
      { variantId: s.fx.baseId, setLabel: BASE_LABEL, count: STATUS_CAPS.queued, oldestAt: 1 },
    ]);
  });

  test("another collector's queue is not grouped in", async () => {
    const s = await setup();
    await listOn(s);
    await queue(s, s.fx.gooden1, s.fx.baseId, 5, THEM.subject);
    expect((await bsc(s)).queuedSets).toEqual([]);
  });
});

describe("errors (NEO-759)", () => {
  test("only the reportable held-back cards, labelled, capped at errorsPerSet, with every one counted", async () => {
    const s = await setup();
    const problems = [
      { cardId: s.fx.gooden1, reason: "noPrice" as const },
      ...Array.from({ length: STATUS_CAPS.errorsPerSet + 2 }, (_, i) => ({
        cardId: s.fx.strawberry2,
        reason: "rejected" as const,
        detail: `refused ${i}`,
      })),
      { cardId: s.fx.gooden1, reason: "graded" as const },
      { reason: "notOnSheet" as const },
    ];
    await record(s, s.fx.baseId, { lastRunAt: 5, problems, problemsTotal: problems.length });
    const [set] = (await bsc(s)).sets;
    expect(set.errors).toHaveLength(STATUS_CAPS.errorsPerSet);
    expect(set.errorsTotal).toBe(STATUS_CAPS.errorsPerSet + 3);
    expect(set.errors[0]).toEqual({
      cardId: s.fx.strawberry2,
      cardNo: "2",
      cardLabel: "Darryl Strawberry",
      reason: "rejected",
      detail: "refused 0",
    });
    expect(set.errors.every((e) => e.reason === "rejected")).toBe(true);
    // The held-back list itself is unchanged.
    expect(set.problemsTotal).toBe(problems.length);
  });

  test("a set with no reportable card has none", async () => {
    const s = await setup();
    await record(s, s.fx.baseId, { lastRunAt: 5, problems: [{ cardId: s.fx.gooden1, reason: "noPhoto" }] });
    const [set] = (await bsc(s)).sets;
    expect(set.errors).toEqual([]);
    expect(set.errorsTotal).toBe(0);
  });

  test("errors are labelled before the shared budget goes to other holds, in every set", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (let i = 0; i < 15; i += 1) {
        await ctx.db.insert("marketplaceListingSyncs", {
          ownerId: ME.subject,
          variantId: s.fx.baseId,
          platform: "bsc",
          status: "idle",
          lastRunAt: 100 - i,
          problems: [
            ...Array.from({ length: 5 }, (_, n) => ({ cardId: s.fx.gooden1, reason: "noPrice" as const, detail: `hold ${n}` })),
            { cardId: s.fx.strawberry2, reason: "rejected" as const },
          ],
          conditionsPushed: [],
          lastUpdated: 1,
        });
      }
    });
    const p = await bsc(s);
    expect(p.sets.flatMap((x) => x.errors).every((e) => e.cardNo !== undefined)).toBe(true);
    const named = p.sets.flatMap((x) => x.problems).filter((x) => x.cardNo !== undefined);
    expect(named).toHaveLength(STATUS_CAPS.problemCards - 15);
  });

  test("the admin view across collectors names ADMIN_ALL_CAPS.errorsPerSet at most", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: "collector_e1",
        platform: "bsc",
        listingStartedAt: 1,
        lastUpdated: 0,
      });
      await ctx.db.insert("marketplaceListingSyncs", {
        ownerId: "collector_e1",
        variantId: s.fx.baseId,
        platform: "bsc",
        status: "idle",
        lastRunAt: 1,
        problems: Array.from({ length: 5 }, (_, n) => ({ cardId: s.fx.gooden1, reason: "rejected" as const, detail: `refused ${n}` })),
        conditionsPushed: [],
        lastUpdated: 1,
      });
    });
    const got = await s.admin.query(api.listingSync.adminSyncStatus, {});
    const set = got.owners.find((o) => o.ownerId === "collector_e1")!.status.platforms[0].sets[0];
    expect(set.errors).toHaveLength(ADMIN_ALL_CAPS.errorsPerSet);
    expect(set.errorsTotal).toBe(5);
  });
});

describe("syncSetProblems", () => {
  afterEach(() => vi.unstubAllEnvs());

  test("every held-back card of one of my sets, named from NB, no marketplace id", async () => {
    const s = await setup();
    await record(s, s.fx.baseId, {
      problems: [
        ...Array.from({ length: 7 }, (_, i) => ({
          cardId: s.fx.strawberry2,
          platformCardId: "bsc-secret",
          reason: "missingAspect" as const,
          detail: `Field ${i}`,
        })),
        { reason: "sharedLink" as const, detail: "Two cards" },
      ],
      problemsTotal: 9,
    });
    const got = await s.me.query(api.listingSync.syncSetProblems, { variantId: s.fx.baseId, platform: "bsc" });
    expect(got.problemsTotal).toBe(9);
    expect(got.problems).toHaveLength(8);
    expect(got.problems[0]).toEqual({
      cardId: s.fx.strawberry2,
      cardNo: "2",
      cardLabel: "Darryl Strawberry",
      reason: "missingAspect",
      detail: "Field 0",
    });
    expect(got.problems[7]).toEqual({ reason: "sharedLink", detail: "Two cards" });
    expect(JSON.stringify(got)).not.toContain("bsc-secret");
  });

  test("NEO-973: a card held twice for one reason in the same words is listed and counted once", async () => {
    const s = await setup();
    await record(s, s.fx.baseId, {
      platform: "ebay",
      problems: [
        { cardId: s.fx.strawberry2, reason: "noPhoto" as const },
        { cardId: s.fx.strawberry2, reason: "noPhoto" as const },
        { cardId: s.fx.strawberry2, reason: "noPrice" as const },
      ],
      problemsTotal: 3,
    });
    const got = await s.me.query(api.listingSync.syncSetProblems, { variantId: s.fx.baseId, platform: "ebay" });
    expect(got.problems.map((p) => p.reason)).toEqual(["noPhoto", "noPrice"]);
    expect(got.problemsTotal).toBe(2);
  });

  test("NEO-973: the set row counts a card held twice once, as Show all does", async () => {
    vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
    const s = await setup();
    const twice = <R extends "rejected" | "mayBeListed">(reason: R) => [
      { cardId: s.fx.strawberry2, reason },
      { cardId: s.fx.strawberry2, reason },
    ];
    await record(s, s.fx.baseId, {
      platform: "myslabs",
      problems: [...twice("rejected"), ...twice("mayBeListed")],
      problemsTotal: 4,
    });
    const status = await s.me.query(api.listingSync.syncStatus, {});
    const set = status.platforms.find((p) => p.platform === "myslabs")!.sets[0];
    const all = await s.me.query(api.listingSync.syncSetProblems, { variantId: s.fx.baseId, platform: "myslabs" });
    expect(set.problemsTotal).toBe(all.problemsTotal);
    expect(set.problems.map((p) => p.reason)).toEqual(all.problems.map((p) => p.reason));
    expect(set.errors.map((p) => p.reason)).toEqual(["rejected"]);
    expect(set.errorsTotal).toBe(1);
    expect(set.held.map((p) => p.reason)).toEqual(["mayBeListed"]);
    expect(set.heldBack).toBe(1);
  });

  test.each(["in the catalog", "deleted from it"] as const)(
    "NEO-973: a card held twice, %s, is counted once on the set row and in every Show all",
    async (where) => {
      const s = await setup();
      await record(s, s.fx.baseId, {
        problems: [
          { cardId: s.fx.strawberry2, reason: "noLink" as const },
          { cardId: s.fx.strawberry2, reason: "noLink" as const },
        ],
        problemsTotal: 2,
      });
      if (where === "deleted from it") await s.t.run((ctx) => ctx.db.delete(s.fx.strawberry2));
      const args = { variantId: s.fx.baseId, platform: "bsc" as const };
      const set = (await bsc(s)).sets[0];
      const mine = await s.me.query(api.listingSync.syncSetProblems, args);
      const admins = await s.admin.query(api.listingSync.adminSyncSetProblems, { ownerId: ME.subject, ...args });
      expect(set.problemsTotal).toBe(1);
      expect(mine.problemsTotal).toBe(1);
      expect(admins.problemsTotal).toBe(1);
      expect(mine.problems).toEqual(set.problems);
      expect(admins.problems).toEqual(set.problems);
    },
  );

  test("NEO-803: a MySlabs noPrice stored by an older run is neither listed nor counted", async () => {
    const s = await setup();
    await record(s, s.fx.baseId, {
      platform: "myslabs",
      problems: [
        { cardId: s.fx.strawberry2, reason: "noPrice" as const },
        { reason: "sharedLink" as const, detail: "Two cards" },
      ],
      problemsTotal: 2,
    });
    const got = await s.me.query(api.listingSync.syncSetProblems, { variantId: s.fx.baseId, platform: "myslabs" });
    expect(got).toEqual({ problems: [{ reason: "sharedLink", detail: "Two cards" }], problemsTotal: 1 });
  });

  test("NEO-809: a priceTooHigh stored by an older run is neither listed nor counted, on BSC and eBay", async () => {
    const s = await setup();
    for (const platform of ["bsc", "ebay"] as const) {
      await record(s, s.fx.baseId, {
        platform,
        problems: [
          { cardId: s.fx.strawberry2, reason: "priceTooHigh" as const },
          { reason: "sharedLink" as const, detail: "Two cards" },
        ],
        problemsTotal: 2,
      });
      const got = await s.me.query(api.listingSync.syncSetProblems, { variantId: s.fx.baseId, platform });
      expect(got).toEqual({ problems: [{ reason: "sharedLink", detail: "Two cards" }], problemsTotal: 1 });
    }
  });

  test("NEO-803: an old MySlabs record cut at the store cap counts only what it kept", async () => {
    const s = await setup();
    await record(s, s.fx.baseId, {
      platform: "myslabs",
      problems: [
        ...Array.from({ length: 199 }, () => ({ cardId: s.fx.strawberry2, reason: "noPrice" as const })),
        { reason: "sharedLink" as const, detail: "Two cards" },
      ],
      problemsTotal: 305,
    });
    const got = await s.me.query(api.listingSync.syncSetProblems, { variantId: s.fx.baseId, platform: "myslabs" });
    expect(got).toEqual({ problems: [{ reason: "sharedLink", detail: "Two cards" }], problemsTotal: 1 });
  });

  test("NEO-803: the admin set row of an old MySlabs record agrees with Show all: noPrice dropped, total 1", async () => {
    vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
    const s = await setup();
    await record(s, s.fx.baseId, {
      platform: "myslabs",
      problems: [
        { cardId: s.fx.strawberry2, reason: "noPrice" as const },
        { cardId: s.fx.gooden1, reason: "noCondition" as const },
      ],
      problemsTotal: 2,
    });
    const got = await s.admin.query(api.listingSync.adminSyncStatus, { ownerId: ME.subject });
    const set = got.owners[0].status.platforms.find((p) => p.platform === "myslabs")!.sets[0];
    expect(set.problems.map((p) => p.reason)).toEqual(["noCondition"]);
    expect(set.problemsTotal).toBe(1);
  });

  test("no record, or another collector's: empty", async () => {
    const s = await setup();
    await record(s, s.fx.baseId, { problems: [{ reason: "noPrice" }], problemsTotal: 1 }, THEM.subject);
    expect(await s.me.query(api.listingSync.syncSetProblems, { variantId: s.fx.baseId, platform: "bsc" })).toEqual({
      problems: [],
      problemsTotal: 0,
    });
  });
});

describe("admin Sync status", () => {
  test("refused signed out and for a signed-in collector who is not an admin", async () => {
    const s = await setup();
    for (const caller of [s.t, s.me]) {
      await expect(caller.query(api.listingSync.adminSyncOwners, {})).rejects.toThrow();
      await expect(caller.query(api.listingSync.adminSyncStatus, {})).rejects.toThrow();
      await expect(caller.query(api.listingSync.adminSyncStatus, { ownerId: ME.subject })).rejects.toThrow();
      await expect(
        caller.query(api.listingSync.adminSyncSetProblems, {
          ownerId: THEM.subject,
          variantId: s.fx.baseId,
          platform: "bsc",
        }),
      ).rejects.toThrow();
    }
  });

  test("the owner picker: every collector with a listing row, named by public profile, never the raw id", async () => {
    const s = await setup();
    const owners = [ME.subject, THEM.subject, "collector_noname_ab12cd", "collector_noname_ef34gh"];
    for (const owner of owners) await listOn(s, owner);
    await s.t.run(async (ctx) => {
      // A display name wins; a blank one falls through to the @username.
      await ctx.db.insert("publicProfiles", { userId: ME.subject, username: "mets86", displayName: "Doc's Cards", createdAt: 0, updatedAt: 0 } as never);
      await ctx.db.insert("publicProfiles", { userId: THEM.subject, username: "kidcards", displayName: "  ", createdAt: 0, updatedAt: 0 } as never);
    });
    const got = await s.admin.query(api.listingSync.adminSyncOwners, {});
    const byOwner = Object.fromEntries(got.map(({ ownerId, ...rest }) => [ownerId, rest]));
    expect(byOwner).toEqual({
      [ME.subject]: { label: "Doc's Cards", named: true },
      [THEM.subject]: { label: "@kidcards", named: true },
      // No profile: a plain label, told apart by the id's last six characters,
      // and `named: false` so the page asks Clerk for the name.
      collector_noname_ab12cd: { label: `${UNNAMED_COLLECTOR} (…ab12cd)`, named: false },
      collector_noname_ef34gh: { label: `${UNNAMED_COLLECTOR} (…ef34gh)`, named: false },
    });
    expect(got.map((o) => o.label).filter((label) => owners.includes(label))).toEqual([]);
  });

  test("one collector: their full status, read-only; their set's problems", async () => {
    const s = await setup();
    await listOn(s, THEM.subject);
    await queue(s, s.fx.gooden1, s.fx.baseId, 5, THEM.subject);
    await record(
      s,
      s.fx.baseId,
      { lastRunAt: 9, problems: [{ cardId: s.fx.gooden1, platformCardId: "bsc-secret", reason: "rejected" }], problemsTotal: 1 },
      THEM.subject,
    );
    const got = await s.admin.query(api.listingSync.adminSyncStatus, { ownerId: THEM.subject });
    expect(got.more).toBe(false);
    expect(got.owners).toHaveLength(1);
    expect(got.owners[0]).toMatchObject({
      ownerId: THEM.subject,
      label: `${UNNAMED_COLLECTOR} (…${THEM.subject.slice(-6)})`,
      named: false,
    });
    const p = got.owners[0].status.platforms[0];
    expect(p.queued.cards.map((c) => c.cardLabel)).toEqual(["Dwight Gooden"]);
    expect(p.sets[0].problems).toEqual([{ cardId: s.fx.gooden1, cardNo: "1", cardLabel: "Dwight Gooden", reason: "rejected" }]);
    expect(JSON.stringify(got)).not.toContain("seller-secret-acct");
    expect(JSON.stringify(got)).not.toContain("bsc-secret");
    expect(
      await s.admin.query(api.listingSync.adminSyncSetProblems, {
        ownerId: THEM.subject,
        variantId: s.fx.baseId,
        platform: "bsc",
      }),
    ).toEqual({
      problems: [{ cardId: s.fx.gooden1, cardNo: "1", cardLabel: "Dwight Gooden", reason: "rejected" }],
      problemsTotal: 1,
    });
    // Read-only: nothing written.
    expect((await s.t.run((ctx) => ctx.db.query("listingOutbox").collect())).map((r) => r.seq)).toEqual([1]);
  });

  test("every collector: capped by owners (`more`) and by the shorter per-owner lists", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (let i = 0; i < ADMIN_STATUS_OWNERS + 1; i += 1) {
        await ctx.db.insert("marketplaceListingStates", {
          ownerId: `collector_${String(i).padStart(2, "0")}`,
          platform: "bsc",
          listingStartedAt: 1,
          lastUpdated: 0,
        });
      }
      for (let i = 0; i < ADMIN_ALL_CAPS.queued + 2; i += 1) {
        await ctx.db.insert("listingOutbox", {
          ownerId: "collector_00",
          platform: "bsc",
          cardId: s.fx.gooden1,
          variantId: s.fx.baseId,
          seq: 1,
          changedAt: i,
        });
      }
      for (let i = 0; i < ADMIN_ALL_CAPS.sets + 2; i += 1) {
        await ctx.db.insert("marketplaceListingSyncs", {
          ownerId: "collector_00",
          variantId: s.fx.baseId,
          platform: "bsc",
          status: "idle",
          lastRunAt: i,
          problems: Array.from({ length: 4 }, (_, n) => ({ cardId: s.fx.gooden1, reason: "noPrice" as const, detail: `hold ${n}` })),
          conditionsPushed: [],
          lastUpdated: 1,
        });
      }
    });
    const got = await s.admin.query(api.listingSync.adminSyncStatus, {});
    expect(got.owners).toHaveLength(ADMIN_STATUS_OWNERS);
    expect(got.more).toBe(true);
    const first = got.owners.find((o) => o.ownerId === "collector_00");
    const p = first!.status.platforms[0];
    expect(p.queued.cards).toHaveLength(ADMIN_ALL_CAPS.queued);
    expect(p.queued.more).toBe(true);
    expect(p.sets).toHaveLength(ADMIN_ALL_CAPS.sets);
    expect(p.sets.every((x) => x.problems.length === ADMIN_ALL_CAPS.problemsPerSet && x.problemsTotal === 4)).toBe(true);
    // Filtering to that collector shows the full lists.
    const one = await s.admin.query(api.listingSync.adminSyncStatus, { ownerId: "collector_00" });
    expect(one.owners[0].status.platforms[0].sets).toHaveLength(ADMIN_ALL_CAPS.sets + 2);
  });
});

// NEO-483 — `awaitingSellerSince` and `sellerAccountStalled`: BuySportsCards
// only, listing, and no seller account stored, so the drain is holding its run
// until the background read lands one (`listingDrain.claimDrain`,
// `awaitingSeller`). The read's chain on the state row (`sellerIdFetch`)
// decides which: RUNNING (no `endedAt`) counts from its `startedAt`; ENDED
// says why it stopped; no chain says neither.
describe("awaitingSellerSince and sellerAccountStalled (NEO-483)", () => {
  const connectWith = (s: S, profile: Record<string, unknown> = {}, owner = ME.subject) =>
    s.t.run((ctx) =>
      ctx.db.insert("userProfiles", {
        userId: owner,
        siteCredentials: [{ site: "buysportscards", hasCredentials: true }],
        ...profile,
      } as never),
    );
  /** A chain under way, started at `startedAt`. */
  const running = (startedAt: number) => ({ sellerIdFetch: { token: "secret-chain-token", startedAt } });
  /** A chain that stopped at `endedAt` for `endReason`. */
  const ended = (endReason: "gaveUp" | "noSellerProfile" | "stopped" | undefined, startedAt = 4242, endedAt = 9999) => ({
    sellerIdFetch: {
      token: "secret-chain-token",
      startedAt,
      endedAt,
      ...(endReason !== undefined ? { endReason } : {}),
    },
  });

  test("a read under way: since that read started, not since the listing did", async () => {
    const s = await setup();
    await connectWith(s);
    await listOn(s, ME.subject, { listingStartedAt: 777, ...running(4242) });

    const got = await bsc(s);

    expect(got.awaitingSellerSince).toBe(4242);
    expect(got).not.toHaveProperty("sellerAccountStalled");
    expect(JSON.stringify(got)).not.toContain("secret-chain-token");
  });

  test("the count never restarts: the same chain reads the same start on every read of the status", async () => {
    const s = await setup();
    await connectWith(s);
    await listOn(s, ME.subject, { listingStartedAt: 777, ...running(4242) });

    const first = (await bsc(s)).awaitingSellerSince;
    // Something else on the row changes (a drain scheduled): the start stands.
    await s.t.run(async (ctx) => {
      const row = await ctx.db.query("marketplaceListingStates").first();
      await ctx.db.patch(row!._id, { drainScheduledAt: 123456, lastUpdated: 123456 });
    });

    expect(first).toBe(4242);
    expect((await bsc(s)).awaitingSellerSince).toBe(4242);
  });

  test("listing with no account stored and no chain at all: neither (nothing is asking, and listingSince would jump back when one starts)", async () => {
    const s = await setup();
    await connectWith(s);
    await listOn(s, ME.subject, { listingStartedAt: 777 });

    const got = await bsc(s);

    expect(got).not.toHaveProperty("awaitingSellerSince");
    expect(got).not.toHaveProperty("sellerAccountStalled");
  });

  test.each<["gaveUp" | "noSellerProfile"]>([["gaveUp"], ["noSellerProfile"]])(
    "a chain that ended (%s): says why, and carries no count",
    async (reason) => {
      const s = await setup();
      await connectWith(s);
      await listOn(s, ME.subject, { listingStartedAt: 777, ...ended(reason) });

      const got = await bsc(s);

      expect(got.sellerAccountStalled).toBe(reason);
      expect(got).not.toHaveProperty("awaitingSellerSince");
      expect(JSON.stringify(got)).not.toContain("secret-chain-token");
    },
  );

  test("a chain that ended stopped (a pause, a sign-out, no token): neither, it is no stall", async () => {
    const s = await setup();
    await connectWith(s);
    await listOn(s, ME.subject, { listingStartedAt: 777, ...ended("stopped") });

    const got = await bsc(s);

    expect(got).not.toHaveProperty("awaitingSellerSince");
    expect(got).not.toHaveProperty("sellerAccountStalled");
    expect(JSON.stringify(got)).not.toContain("secret-chain-token");
  });

  test("an ended chain with no reason on it reads as gaveUp", async () => {
    const s = await setup();
    await connectWith(s);
    await listOn(s, ME.subject, ended(undefined));

    expect((await bsc(s)).sellerAccountStalled).toBe("gaveUp");
  });

  test("an account stored: neither, whatever the chain says", async () => {
    const s = await setup();
    await connectWith(s, { marketplaceAccountIds: { bscSellerId: "seller-1" } });
    await listOn(s, ME.subject, ended("gaveUp"));

    const got = await bsc(s);
    expect(got).not.toHaveProperty("awaitingSellerSince");
    expect(got).not.toHaveProperty("sellerAccountStalled");
  });

  test("the wait clears the moment the seller id lands: pending read says waiting, the stored id says neither", async () => {
    const s = await setup();
    await connectWith(s);
    await listOn(s, ME.subject, { listingStartedAt: 777, ...running(4242) });
    expect((await bsc(s)).awaitingSellerSince).toBe(4242);

    // The background profile read lands the id; its chain is still on the row.
    await s.t.run(async (ctx) => {
      const profile = await ctx.db.query("userProfiles").first();
      await ctx.db.patch(profile!._id, { marketplaceAccountIds: { bscSellerId: "seller-1" } } as never);
    });

    const after = await bsc(s);
    expect(after).not.toHaveProperty("awaitingSellerSince");
    expect(after).not.toHaveProperty("sellerAccountStalled");
  });

  test("a stored value that is not a seller id a PUT can name still counts as no account (the drain's own rule)", async () => {
    const s = await setup();
    await connectWith(s, { marketplaceAccountIds: { bscSellerId: "has spaces" } });
    await listOn(s, ME.subject, { listingStartedAt: 55, ...running(56) });

    expect((await bsc(s)).awaitingSellerSince).toBe(56);
  });

  test.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ["not listing", { listingStartedAt: undefined }, {}],
    ["held off by the test marker", { listingStartedAt: undefined, testListingOff: true }, {}],
    ["a seller conflict", { dormant: "sellerConflict" }, {}],
    ["a sign-in that needs renewing", {}, { siteCredentials: [{ site: "buysportscards", hasCredentials: true, needsReauth: true }] }],
  ])("%s: neither (the status says why on its own)", async (_name, state, profile) => {
    for (const chain of [running(4242), ended("gaveUp")]) {
      const s = await setup();
      await connectWith(s, profile);
      await listOn(s, ME.subject, { ...chain, ...state });

      const got = await bsc(s);
      expect(got).not.toHaveProperty("awaitingSellerSince");
      expect(got).not.toHaveProperty("sellerAccountStalled");
    }
  });

  test("BSC paused for everyone: neither", async () => {
    const s = await setup();
    await connectWith(s);
    await listOn(s, ME.subject, running(4242));
    const before = process.env.NEONBINDER_PAUSED_PLATFORMS;
    process.env.NEONBINDER_PAUSED_PLATFORMS = "buysportscards";
    try {
      const got = await bsc(s);
      expect(got).not.toHaveProperty("awaitingSellerSince");
      expect(got).not.toHaveProperty("sellerAccountStalled");
    } finally {
      if (before === undefined) delete process.env.NEONBINDER_PAUSED_PLATFORMS;
      else process.env.NEONBINDER_PAUSED_PLATFORMS = before;
    }
  });

  test("eBay never carries either", async () => {
    const s = await setup();
    await connectWith(s);
    await listOn(s, ME.subject, ended("gaveUp"));
    const status = await s.me.query(api.listingSync.syncStatus, {});
    const ebay = status.platforms.find((p) => p.platform === "ebay");
    expect(ebay).not.toHaveProperty("awaitingSellerSince");
    expect(ebay).not.toHaveProperty("sellerAccountStalled");
  });

  test("another collector's account does not satisfy it", async () => {
    const s = await setup();
    await connectWith(s);
    await connectWith(s, { marketplaceAccountIds: { bscSellerId: "seller-theirs" } }, THEM.subject);
    await listOn(s, ME.subject, running(4242));

    expect(await bsc(s)).toHaveProperty("awaitingSellerSince");
    expect(await bsc(s, "them")).not.toHaveProperty("awaitingSellerSince");
  });

  test("the admin's read-only view carries both for the collector it names", async () => {
    const s = await setup();
    await connectWith(s, {}, THEM.subject);
    await listOn(s, THEM.subject, { listingStartedAt: 321, ...running(322) });

    const got = await s.admin.query(api.listingSync.adminSyncStatus, { ownerId: THEM.subject });
    expect(got.owners[0].status.platforms[0].awaitingSellerSince).toBe(322);

    await s.t.run(async (ctx) => {
      const row = await ctx.db.query("marketplaceListingStates").first();
      await ctx.db.patch(row!._id, ended("noSellerProfile", 322, 400) as never);
    });
    const after = await s.admin.query(api.listingSync.adminSyncStatus, { ownerId: THEM.subject });
    expect(after.owners[0].status.platforms[0].sellerAccountStalled).toBe("noSellerProfile");
    expect(after.owners[0].status.platforms[0]).not.toHaveProperty("awaitingSellerSince");
  });
});
