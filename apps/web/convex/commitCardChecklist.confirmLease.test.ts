/**
 * NEO-942 — the browser's Match Cards Confirm hands the lease it holds to the commit, and the commit's own
 * writes compare it in their transactions (`requireBrowserConfirmLease`): a renew answers before the write starts,
 * so a lease that lapsed after it (an agent's confirm has claimed the row since) must write nothing.
 *
 * The server's tail commits with no lease and is unchecked.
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
    ["a tail's lease with the same value", () => ({ by: "tail" as const, until: Date.now() + 60_000, send: Date.now() + 60_000 })],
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

  test("a commit with no lease (the server's tail) is unchecked, whoever holds the row", async () => {
    const t = convexTest(schema, modules);
    const w = await parkedLeaf(t);
    await holdRow(t, w, "tail", Date.now() + 60_000);
    expect((await commit(t, w)).count).toBe(2);
    expect(await cardRows(t, w)).toHaveLength(2);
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
