/**
 * NEO-942 — a parked row's confirm lease is compared by the commit's own writes, in their transactions
 * (`requireConfirmLease`): a renew answers before the write starts, so a lease that lapsed after it (another
 * confirm has claimed the row since) must write nothing.
 *
 *  - A caller that presents a lease (the browser's Confirm, the server's tail) writes only while that exact lease
 *    is the row's, live, and the job is this leaf's.
 *  - A caller that presents none (the browser's refetch, the Set Builder screen) is refused while the leaf's job is
 *    parked with a live lease, whoever holds it; with none live it is unchecked, as it always was.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { CONFIRM_LEASE_LOST_REFUSAL } from "./lib/setUp/confirmLease";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    (async (url: string | URL) => {
      throw new Error(`NEO-942: this test file must not reach the network: ${String(url)}`);
    }) as unknown as typeof fetch,
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_confirmlease_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_confirmlease_001",
  name: "Admin User",
  role: "admin",
};

type T = ReturnType<typeof convexTest>;
type World = {
  sportId: Id<"selectorOptions">;
  leafId: Id<"selectorOptions">;
  jobId: Id<"setUpJobs">;
};

/** sport › setName › variantType › insert (the leaf), with a run and a job parked on the leaf. */
async function parkedLeaf(t: T): Promise<World> {
  return t.run(async (ctx) => {
    const row = (level: "sport" | "setName" | "variantType" | "insert", value: string, parentId?: Id<"selectorOptions">) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        platformData: {},
        children: [],
        lastUpdated: 1_000_000,
        ...(parentId ? { parentId } : {}),
        ...(level === "sport" ? { sportConfig: { skuCode: "BB", league: "MLB" } } : {}),
      });
    const sportId = await row("sport", "Baseball");
    const setId = await row("setName", "Chrome", sportId);
    const typeId = await row("variantType", "Inserts", setId);
    const leafId = await row("insert", "Hologram Heroes", typeId);
    const runId = await ctx.db.insert("setUpRuns", {
      setId,
      startedByUserId: ADMIN.subject,
      actorUserId: ADMIN.subject,
      startedAt: 1_000_000,
      lastActivityAt: Date.now(),
    });
    const jobId = await ctx.db.insert("setUpJobs", {
      runId,
      setId,
      leafId,
      kind: "checklist",
      status: "parked",
      attempts: 1,
      candidateBatchId: "batch_confirmlease",
      updatedAt: Date.now(),
    });
    return { sportId, leafId, jobId };
  });
}

const holdRow = (t: T, w: World, by: "browser" | "tail", until: number) =>
  t.run(async (ctx) => ctx.db.patch(w.jobId, { confirmingBy: by, confirmingUntil: until }));

const card = (cardNumber: string) => ({
  cardNumber,
  cardName: `Card #${cardNumber}`,
  teams: [],
  players: [],
  platformData: { sportlots: { ref: `SL-${cardNumber}` } },
});

const commit = (t: T, w: World, confirmLease?: { jobId: Id<"setUpJobs">; lease: number }) =>
  t.withIdentity(ADMIN).action(api.selectorOptions.commitCardChecklist, {
    selectorOptionId: w.leafId,
    sportId: w.sportId,
    cards: [card("1"), card("2")],
    ...(confirmLease ? { confirmLease } : {}),
  });

const cardRows = (t: T, w: World) =>
  t.run(async (ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", w.leafId))
      .collect(),
  );

async function settle(t: T) {
  await drainScheduled(t);
  await cancelScheduled(t);
}

describe("commitCardChecklist compares the browser's confirm lease in its own transactions", () => {
  test("a live browser lease that is the row's own writes the cards", async () => {
    const t = convexTest(schema, modules);
    const w = await parkedLeaf(t);
    const lease = Date.now() + 60_000;
    await holdRow(t, w, "browser", lease);
    const out = await commit(t, w, { jobId: w.jobId, lease });
    expect(out.count).toBe(2);
    expect(await cardRows(t, w)).toHaveLength(2);
    await settle(t);
  });

  test("a write sent with a lapsed lease, after an agent has claimed the row, writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await parkedLeaf(t);
    const lapsed = Date.now() - 1_000;
    // The browser's lease ran out; an agent's confirm has the row now.
    const agentLease = Date.now() + 60_000;
    await holdRow(t, w, "tail", agentLease);
    await expect(commit(t, w, { jobId: w.jobId, lease: lapsed })).rejects.toThrow(CONFIRM_LEASE_LOST_REFUSAL);
    expect(await cardRows(t, w)).toHaveLength(0);
    // The agent's lease is untouched.
    expect(await t.run(async (ctx) => ctx.db.get(w.jobId))).toMatchObject({ confirmingBy: "tail", confirmingUntil: agentLease });
    await settle(t);
  });

  test.each([
    ["a lease that has lapsed, still on the row", () => ({ by: "browser" as const, until: Date.now() - 1, send: Date.now() - 1 })],
    ["another browser's newer lease", () => ({ by: "browser" as const, until: Date.now() + 90_000, send: Date.now() + 60_000 })],
  ])("%s writes nothing", async (_label, make) => {
    const t = convexTest(schema, modules);
    const w = await parkedLeaf(t);
    const { by, until, send } = make();
    await holdRow(t, w, by, until);
    await expect(commit(t, w, { jobId: w.jobId, lease: send })).rejects.toThrow(CONFIRM_LEASE_LOST_REFUSAL);
    expect(await cardRows(t, w)).toHaveLength(0);
    await settle(t);
  });

  test("a row that is no longer parked writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await parkedLeaf(t);
    const lease = Date.now() + 60_000;
    await holdRow(t, w, "browser", lease);
    await t.run(async (ctx) => ctx.db.patch(w.jobId, { status: "failed" }));
    await expect(commit(t, w, { jobId: w.jobId, lease })).rejects.toThrow(CONFIRM_LEASE_LOST_REFUSAL);
    expect(await cardRows(t, w)).toHaveLength(0);
    await settle(t);
  });

  test("the tail presents its own lease and its commit writes the cards", async () => {
    const t = convexTest(schema, modules);
    const w = await parkedLeaf(t);
    const lease = Date.now() + 60_000;
    await holdRow(t, w, "tail", lease);
    expect((await commit(t, w, { jobId: w.jobId, lease })).count).toBe(2);
    expect(await cardRows(t, w)).toHaveLength(2);
    await settle(t);
  });

  const refetchArgs = (w: World) => ({ batchId: "batch_refetch", operatorDeleteIds: [], selectorOptionId: w.leafId });
  const setBuilderArgs = (w: World) => ({ selectorOptionId: w.leafId });
  test.each([
    { shape: "the browser refetch", holder: "browser" as const, extra: refetchArgs },
    { shape: "the browser refetch", holder: "tail" as const, extra: refetchArgs },
    { shape: "the Set Builder screen", holder: "browser" as const, extra: setBuilderArgs },
    { shape: "the Set Builder screen", holder: "tail" as const, extra: setBuilderArgs },
  ])("$shape, with no lease, writes nothing while the $holder's lease is live", async ({ holder, extra }) => {
    const t = convexTest(schema, modules);
    const w = await parkedLeaf(t);
    await holdRow(t, w, holder, Date.now() + 60_000);
    await expect(
      t.withIdentity(ADMIN).action(api.selectorOptions.commitCardChecklist, {
        sportId: w.sportId,
        cards: [card("1"), card("2")],
        ...extra(w),
      }),
    ).rejects.toThrow(CONFIRM_LEASE_LOST_REFUSAL);
    expect(await cardRows(t, w)).toHaveLength(0);
    // The holder's lease is untouched.
    expect(await t.run(async (ctx) => ctx.db.get(w.jobId))).toMatchObject({ confirmingBy: holder });
    await settle(t);
  });

  test.each([
    ["no lease was ever taken", async (_t: T, _w: World) => undefined],
    [
      "the lease has lapsed",
      async (t: T, w: World) => holdRow(t, w, "browser", Date.now() - 1),
    ],
    [
      "the row is no longer parked",
      async (t: T, w: World) => {
        await holdRow(t, w, "browser", Date.now() + 60_000);
        await t.run(async (ctx) => ctx.db.patch(w.jobId, { status: "failed" }));
      },
    ],
  ])("a commit with no lease is unchanged when %s", async (_label, arrange) => {
    const t = convexTest(schema, modules);
    const w = await parkedLeaf(t);
    await arrange(t, w);
    expect((await commit(t, w)).count).toBe(2);
    expect(await cardRows(t, w)).toHaveLength(2);
    await settle(t);
  });

  test("a leaf with no job at all commits with no lease, as before", async () => {
    const t = convexTest(schema, modules);
    const w = await parkedLeaf(t);
    await t.run(async (ctx) => ctx.db.delete(w.jobId));
    expect((await commit(t, w)).count).toBe(2);
    await settle(t);
  });

  test("a live lease held on another leaf's job writes nothing here (the check is bound to the leaf)", async () => {
    const t = convexTest(schema, modules);
    const w = await parkedLeaf(t);
    // A second leaf with its own parked job holding a live lease.
    const other = await t.run(async (ctx) => {
      const job = (await ctx.db.get(w.jobId))!;
      const leafId = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Other Insert",
        platformData: {},
        children: [],
        lastUpdated: 1_000_000,
        parentId: (await ctx.db.get(w.leafId))!.parentId,
      });
      const jobId = await ctx.db.insert("setUpJobs", {
        runId: job.runId,
        setId: job.setId,
        leafId,
        kind: "checklist",
        status: "parked",
        attempts: 1,
        candidateBatchId: "batch_other",
        confirmingBy: "browser",
        confirmingUntil: Date.now() + 60_000,
        updatedAt: Date.now(),
      });
      return { jobId };
    });
    const lease = (await t.run(async (ctx) => ctx.db.get(other.jobId)))!.confirmingUntil!;
    // The other leaf's exact, live lease does not open this leaf.
    await expect(commit(t, w, { jobId: other.jobId, lease })).rejects.toThrow(CONFIRM_LEASE_LOST_REFUSAL);
    expect(await cardRows(t, w)).toHaveLength(0);
    // And each phase refuses it directly.
    await expect(
      t.mutation(internal.selectorOptions.commitCardChecklistLandCounts, {
        selectorOptionId: w.leafId,
        insertedCardCount: 0,
        insertedBaseCardCount: 0,
        confirmLease: { jobId: other.jobId, lease },
      }),
    ).rejects.toThrow(CONFIRM_LEASE_LOST_REFUSAL);
    await settle(t);
  });

  test("the card-count landing refuses a lapsed lease on its own", async () => {
    const t = convexTest(schema, modules);
    const w = await parkedLeaf(t);
    await holdRow(t, w, "tail", Date.now() + 60_000);
    await expect(
      t.mutation(internal.selectorOptions.commitCardChecklistLandCounts, {
        selectorOptionId: w.leafId,
        insertedCardCount: 0,
        insertedBaseCardCount: 0,
        confirmLease: { jobId: w.jobId, lease: Date.now() - 1 },
      }),
    ).rejects.toThrow(CONFIRM_LEASE_LOST_REFUSAL);
  });
});

describe("each phase refuses on its own (prelude, chunk, card counts, finalize)", () => {
  const phases = {
    prelude: (t: T, w: World, confirmLease?: { jobId: Id<"setUpJobs">; lease: number }) =>
      t.withIdentity(ADMIN).mutation(internal.selectorOptions.commitCardChecklistPrelude, {
        selectorOptionId: w.leafId,
        sportId: w.sportId,
        playerNames: [],
        teamNames: [],
        ...(confirmLease ? { confirmLease } : {}),
      }),
    landCounts: (t: T, w: World, confirmLease?: { jobId: Id<"setUpJobs">; lease: number }) =>
      t.mutation(internal.selectorOptions.commitCardChecklistLandCounts, {
        selectorOptionId: w.leafId,
        insertedCardCount: 0,
        insertedBaseCardCount: 0,
        ...(confirmLease ? { confirmLease } : {}),
      }),
    finalize: (t: T, w: World, confirmLease?: { jobId: Id<"setUpJobs">; lease: number }) =>
      t.withIdentity(ADMIN).mutation(internal.selectorOptions.commitCardChecklistFinalize, {
        selectorOptionId: w.leafId,
        committedIds: [],
        committedNumbers: [],
        operatorDeleteIds: [],
        variationLinks: [],
        variationClearIds: [],
        customSortOrders: [],
        resolvedPlayerNames: [],
        resolvedTeamNames: [],
        skippedPlayerNames: [],
        skippedTeamNames: [],
        bscTeamEnrichmentIds: [],
        cardCount: 0,
        ...(confirmLease ? { confirmLease } : {}),
      }),
  };

  test.each(["prelude", "landCounts", "finalize"] as const)(
    "%s with no lease is refused while another holder's lease is live",
    async (phase) => {
      const t = convexTest(schema, modules);
      const w = await parkedLeaf(t);
      await holdRow(t, w, "browser", Date.now() + 60_000);
      await expect(phases[phase](t, w)).rejects.toThrow(CONFIRM_LEASE_LOST_REFUSAL);
    },
  );

  test.each(["prelude", "landCounts", "finalize"] as const)(
    "%s with a lapsed lease is refused",
    async (phase) => {
      const t = convexTest(schema, modules);
      const w = await parkedLeaf(t);
      await holdRow(t, w, "tail", Date.now() + 60_000);
      await expect(phases[phase](t, w, { jobId: w.jobId, lease: Date.now() - 1 })).rejects.toThrow(
        CONFIRM_LEASE_LOST_REFUSAL,
      );
    },
  );

  test.each(["prelude", "landCounts", "finalize"] as const)(
    "%s with the live lease the row holds passes the check",
    async (phase) => {
      const t = convexTest(schema, modules);
      const w = await parkedLeaf(t);
      const lease = Date.now() + 60_000;
      await holdRow(t, w, "browser", lease);
      await expect(phases[phase](t, w, { jobId: w.jobId, lease })).resolves.toBeDefined();
    },
  );

  test.each(["prelude", "landCounts", "finalize"] as const)(
    "%s with no lease and none live is unchecked",
    async (phase) => {
      const t = convexTest(schema, modules);
      const w = await parkedLeaf(t);
      await expect(phases[phase](t, w)).resolves.toBeDefined();
    },
  );
});
