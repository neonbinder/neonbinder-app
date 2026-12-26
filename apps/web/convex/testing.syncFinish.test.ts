/**
 * NEO-720 — `testing.seedMyTestSyncFinish`: finishes the caller's seeded sync
 * record as clean, held or failed, and a clean or held finish settles a
 * Mark-fixed request exactly as the drain's finish does
 * (`requests.settleAwaitingRequests`). Only the seed's own untouched records
 * are finished, and only the caller's.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { TEST_SYNC_MARK } from "./testing";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = "user_aaaabbbbcccc";
const THEM = "user_ddddeeeeffff";

beforeEach(() => {
  process.env.TESTING_RESET_SECRET = "test-enabled";
});
afterEach(() => {
  delete process.env.TESTING_RESET_SECRET;
});

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  return { t, fx, me: t.withIdentity({ subject: ME }), them: t.withIdentity({ subject: THEM }) };
}
type S = Awaited<ReturnType<typeof setup>>;

/** A seed-marked record (what `seedMyTestSync` writes), failed or holding `held`. */
function seeded(s: S, o: { ownerId?: string; platform?: "bsc" | "ebay"; marked?: boolean; held?: Id<"cardChecklist">[] } = {}) {
  return s.t.run((ctx) =>
    ctx.db.insert("marketplaceListingSyncs", {
      ownerId: o.ownerId ?? ME,
      variantId: s.fx.baseId,
      platform: o.platform ?? "bsc",
      status: "error",
      lastRunAt: 1,
      lastError: `${o.marked === false ? "" : TEST_SYNC_MARK}This set didn't sync.`,
      problems: (o.held ?? []).map((cardId) => ({ cardId, reason: "noLink" as const })),
      conditionsPushed: [],
      lastUpdated: 1,
    }),
  );
}
/** A Mark-fixed request fixed a minute ago, waiting on a sync. */
function markFixed(s: S, o: { ownerId?: string; platform?: "bsc" | "ebay"; cards?: Id<"cardChecklist">[] } = {}) {
  const at = Date.now() - 60_000;
  return s.t.run((ctx) =>
    ctx.db.insert("requests", {
      ownerId: o.ownerId ?? ME,
      kind: "sync",
      state: "closed",
      resolution: "fixed",
      closedBy: "crew",
      closedAt: at,
      awaitingSync: true,
      label: "x",
      openedAt: at - 1000,
      activityAt: at,
      messageCount: 1,
      collectorUnread: false,
      crewUnread: false,
      lastUpdated: at,
      subject: { variantId: s.fx.baseId, platform: o.platform ?? "bsc" },
      detail: { cards: (o.cards ?? []).map((cardId) => ({ cardId, reason: "noLink" as const })), heldBack: (o.cards ?? []).length },
    }),
  );
}
const awaiting = async (s: S, id: Id<"requests">) => (await s.t.run((ctx) => ctx.db.get(id)))?.awaitingSync;
const record = (s: S, id: Id<"marketplaceListingSyncs">) => s.t.run((ctx) => ctx.db.get(id));

describe("seedMyTestSyncFinish", () => {
  test("clean: the record finishes idle with nothing held, and a Mark-fixed request on it lands", async () => {
    const s = await setup();
    const rec = await seeded(s, { held: [s.fx.gooden1] });
    const req = await markFixed(s, { cards: [s.fx.gooden1] });
    const out = await s.me.mutation(api.testing.seedMyTestSyncFinish, { outcome: "clean", platform: "bsc" });
    expect(out.platforms).toEqual([{ platform: "bsc", finished: 1 }]);
    expect(await record(s, rec)).toMatchObject({ status: "idle", problems: [], problemsTotal: 0 });
    expect((await record(s, rec))?.lastRunAt).toBeGreaterThan(Date.now() - 10_000);
    expect(await awaiting(s, req)).toBeUndefined();
  });

  test("held: the record finishes idle still holding the card, and the request stays awaiting", async () => {
    const s = await setup();
    const rec = await seeded(s, { held: [s.fx.gooden1] });
    const req = await markFixed(s, { cards: [s.fx.gooden1] });
    await s.me.mutation(api.testing.seedMyTestSyncFinish, { outcome: "held", platform: "bsc" });
    expect(await record(s, rec)).toMatchObject({ status: "idle", problemsTotal: 1 });
    expect((await record(s, rec))?.problems.map((p) => p.cardId)).toEqual([s.fx.gooden1]);
    expect(await awaiting(s, req)).toBe(true);
  });

  test("failed: the record stays an error with a newer run time, and nothing settles", async () => {
    const s = await setup();
    const rec = await seeded(s, { held: [s.fx.gooden1] });
    const req = await markFixed(s);
    const out = await s.me.mutation(api.testing.seedMyTestSyncFinish, { outcome: "failed", platform: "bsc" });
    expect(out.platforms[0]).toMatchObject({ platform: "bsc", finished: 1 });
    expect(await record(s, rec)).toMatchObject({ status: "error" });
    expect(await awaiting(s, req)).toBe(true);
  });

  test("it finishes only the seed's untouched records, and only the caller's", async () => {
    const s = await setup();
    const real = await seeded(s, { marked: false });
    const theirs = await seeded(s, { ownerId: THEM });
    const mine = await seeded(s);
    const theirReq = await markFixed(s, { ownerId: THEM });
    const out = await s.me.mutation(api.testing.seedMyTestSyncFinish, { outcome: "clean", platform: "bsc" });
    expect(out.platforms).toEqual([{ platform: "bsc", finished: 1 }]);
    expect((await record(s, real))?.status).toBe("error");
    expect((await record(s, theirs))?.status).toBe("error");
    expect((await record(s, mine))?.status).toBe("idle");
    expect(await awaiting(s, theirReq)).toBe(true);
  });

  test("a platform argument limits it to that platform; none covers every listing platform", async () => {
    const s = await setup();
    const bsc = await seeded(s, { platform: "bsc" });
    const ebay = await seeded(s, { platform: "ebay" });
    await s.me.mutation(api.testing.seedMyTestSyncFinish, { outcome: "clean", platform: "ebay" });
    expect([(await record(s, bsc))?.status, (await record(s, ebay))?.status]).toEqual(["error", "idle"]);
    const all = await s.me.mutation(api.testing.seedMyTestSyncFinish, { outcome: "clean" });
    expect(all.platforms.map((p) => p.platform)).toEqual(expect.arrayContaining(["bsc", "ebay"]));
    expect((await record(s, bsc))?.status).toBe("idle");
  });

  test("it refuses when the deployment is not a testing one, and signed out", async () => {
    const s = await setup();
    await expect(s.t.mutation(api.testing.seedMyTestSyncFinish, { outcome: "clean" })).rejects.toThrow(/Not authenticated/);
    delete process.env.TESTING_RESET_SECRET;
    await expect(s.me.mutation(api.testing.seedMyTestSyncFinish, { outcome: "clean" })).rejects.toThrow(/not enabled/i);
  });
});

describe("seedMyTestSync, held: sharedTitle (NEO-979)", () => {
  test("holds the card on eBay; BuySportsCards gets a note and no record", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      const homeId = await ctx.db.insert("collectionContainers", { ownerId: ME, kind: "box", name: "Box", lastUpdated: 0 });
      await ctx.db.insert("collectionCopies", {
        ownerId: ME, cardId: s.fx.gooden1, variantId: s.fx.baseId, setId: s.fx.setId, homeId,
        quantity: 1, condition: "Near Mint", lastUpdated: 0,
      });
    });
    const out = await s.me.mutation(api.testing.seedMyTestSync, { pending: false, error: false, held: "sharedTitle" });
    const bsc = out.platforms.find((p) => p.platform === "bsc")!;
    expect(bsc).toMatchObject({ held: false, note: "no held set: BuySportsCards counts copies as one quantity" });
    expect(out.platforms.find((p) => p.platform === "ebay")).toEqual({ platform: "ebay", pending: false, error: false, held: true });
    const records = await s.t.run((ctx) => ctx.db.query("marketplaceListingSyncs").collect());
    expect(records.map((r) => r.platform)).not.toContain("bsc");
    expect(records.find((r) => r.platform === "ebay")?.problems).toEqual([{ cardId: s.fx.gooden1, reason: "sharedTitle" }]);
  });
});
