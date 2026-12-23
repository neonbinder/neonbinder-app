/**
 * NEO-940 — `setUpStatus.forSet`, the status read the MCP uses. A plain status: counts, the rows that
 * need someone, the fetch ledger, the executor's pause. Never a run or job document, never a
 * marketplace id, never the run's actor or Clerk session.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo940_status", role: "admin" };
const MEMBER = { subject: "member_neo940_status" };
const NOW = 1_700_000_000_000;

// Values that must never appear in a public answer.
const ACTOR_SENTINEL = "user_SENTINEL_actor_7d1f";
const SESSION_SENTINEL = "sess_SENTINEL_session_9a2c";
const STARTER_SENTINEL = "user_SENTINEL_starter_3b8e";
const PLATFORM_SENTINEL = "PLATFORM_SENTINEL_5e4d";
const BATCH_SENTINEL = "batch_SENTINEL_6c0a";

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

afterEach(() => vi.unstubAllEnvs());

async function seed(t: T, opts: { jobs?: boolean } = {}) {
  return t.run(async (ctx) => {
    const row = (
      level: "sport" | "year" | "setName" | "variantType" | "insert" | "parallel",
      value: string,
      parentId?: SO,
      extra: Record<string, unknown> = {},
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
        ...extra,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2024", sport);
    const set = await row("setName", "Chrome", year, { subtreeCardCount: 0 });
    const base = await row("variantType", "Base", set, { platformData: { bsc: { b1: PLATFORM_SENTINEL }, sportlots: { s1: PLATFORM_SENTINEL } } });
    const inserts = await row("variantType", "Inserts", set);
    const aces = await row("insert", "Aces", inserts);
    const zeds = await row("insert", "Zeds", inserts);
    const ids = { sport, year, set, base, inserts, aces, zeds };
    if (!opts.jobs) return { ...ids, runId: null as Id<"setUpRuns"> | null };
    const runId = await ctx.db.insert("setUpRuns", {
      setId: set,
      startedByUserId: STARTER_SENTINEL,
      startedAt: 1,
      lastActivityAt: 1,
      actorUserId: ACTOR_SENTINEL,
      executorSession: { sessionId: SESSION_SENTINEL, userId: ACTOR_SENTINEL, createdAt: NOW },
    });
    const job = (
      leafId: SO,
      status: Doc<"setUpJobs">["status"],
      extra: Partial<Doc<"setUpJobs">> = {},
    ) =>
      ctx.db.insert("setUpJobs", {
        runId,
        setId: set,
        leafId,
        kind: "checklist",
        status,
        attempts: 1,
        updatedAt: 1,
        ...extra,
      });
    await job(base, "built");
    await job(aces, "failed", { failure: "BSC would not answer." });
    await job(zeds, "parked", { candidateBatchId: BATCH_SENTINEL, sources: ["bsc", "checklist"] });
    await ctx.db.insert("marketplaceFetchCache", {
      setId: set,
      side: "bsc",
      kind: "checklist",
      requestKey: `{"v":"${PLATFORM_SENTINEL}"}`,
      domain: "deployment",
      platformValue: PLATFORM_SENTINEL,
      status: "ok",
      generation: 0,
      rowCount: 42,
      label: "2024 Chrome",
      createdByUserId: STARTER_SENTINEL,
    });
    return { ...ids, runId };
  });
}

const forSet = (t: T, setId: SO) => t.withIdentity(ADMIN).query(api.setUpStatus.forSet, { setId });

describe("setUpStatus.forSet", () => {
  test("a set with no run: its facts, nothing running", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const status = await forSet(t, w.set);
    expect(status).toMatchObject({
      hasRun: false,
      paused: false,
      title: "Set up 2024 Chrome",
      facts: { setName: "Chrome", year: "2024", hasBase: true, hasInsertType: true, hasParallelType: false, baseMapped: true },
      checklistStored: false,
      fetch: { lines: [], linesTruncated: false },
      jobs: { counts: { queued: 0, building: 0, parked: 0, failed: 0, built: 0, skipped: 0 }, open: [], openTruncated: false },
    });
  });

  test("counts by status and the rows that need someone, failed first", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { jobs: true });
    const status = await forSet(t, w.set);
    expect(status!.hasRun).toBe(true);
    expect(status!.jobs.counts).toEqual({ queued: 0, building: 0, parked: 1, failed: 1, built: 1, skipped: 0 });
    expect(status!.jobs.open.map((j) => [j.name, j.status, j.failure, j.sources])).toEqual([
      ["Aces", "failed", "BSC would not answer.", undefined],
      ["Zeds", "parked", undefined, ["bsc", "checklist"]],
    ]);
    expect(status!.fetch.lines).toEqual([{ side: "bsc", kind: "checklist", status: "ok", label: "2024 Chrome", rowCount: 42 }]);
    expect(status!.fetch.driver).toEqual({ listsState: "running", asks: 0, settledAsk: -1, askAgain: false, retrying: false });
  });

  test("an expired lease reads as queued, not building", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { jobs: true });
    await t.run(async (ctx) => {
      const job = await ctx.db.query("setUpJobs").withIndex("by_leaf", (q) => q.eq("leafId", w.aces)).first();
      await ctx.db.patch(job!._id, { status: "building", failure: undefined, leaseExpiresAt: 1 });
    });
    const status = await forSet(t, w.set);
    expect(status!.jobs.counts.queued).toBe(1);
    expect(status!.jobs.counts.building).toBe(0);
  });

  test("the kill switch says paused", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { jobs: true });
    vi.stubEnv("SET_UP_EXECUTOR_PAUSED", "1");
    expect((await forSet(t, w.set))!.paused).toBe(true);
  });

  test("a row that is not a set is null", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    expect(await forSet(t, w.base)).toBeNull();
  });

  test("never carries the actor, the session, the starter, a marketplace id or a candidate batch", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { jobs: true });
    const text = JSON.stringify(await forSet(t, w.set));
    for (const sentinel of [ACTOR_SENTINEL, SESSION_SENTINEL, STARTER_SENTINEL, PLATFORM_SENTINEL, BATCH_SENTINEL]) {
      expect(text).not.toContain(sentinel);
    }
    for (const key of ["actorUserId", "executorSession", "startedByUserId", "platformValue", "candidateBatchId", "platformData"]) {
      expect(text).not.toContain(key);
    }
  });

  test("fillOfferedTotals' answer never carries them either", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { jobs: true });
    const text = JSON.stringify(await t.withIdentity(ADMIN).mutation(api.setUpTotals.fillOfferedTotals, { setId: w.set }));
    for (const sentinel of [ACTOR_SENTINEL, SESSION_SENTINEL, STARTER_SENTINEL, PLATFORM_SENTINEL, BATCH_SENTINEL]) {
      expect(text).not.toContain(sentinel);
    }
  });
});

describe("who may read", () => {
  test("a signed-out caller and a member are refused", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { jobs: true });
    await expect(t.query(api.setUpStatus.forSet, { setId: w.set })).rejects.toThrow(/Not authenticated/);
    await expect(t.withIdentity(MEMBER).query(api.setUpStatus.forSet, { setId: w.set })).rejects.toThrow(/admin access required/i);
  });
});
