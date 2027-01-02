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
const RETIRING_SENTINEL = "sess_SENTINEL_retiring_4e71";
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
    });
    // The actor's session row (one per admin): nothing a public function returns may carry it.
    await ctx.db.insert("executorActorSessions", {
      userId: ACTOR_SENTINEL,
      sessionId: SESSION_SENTINEL,
      retiring: [{ sessionId: RETIRING_SENTINEL, since: 1 }],
      createdAt: NOW,
      lastUsedAt: NOW,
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

  test("checklistSourceKind: absent with no checklist, `upload` for an unstamped header, and the stamp otherwise (NEO-941)", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const header = (sourceKind?: "upload" | "link" | "agentText") =>
      t.run(async (ctx) =>
        ctx.db.insert("publishedChecklists", {
          setId: w.set,
          status: "ready",
          fileName: "checklist.csv",
          format: "csv",
          ...(sourceKind ? { sourceKind } : {}),
          createdByUserId: ADMIN.subject,
          startedAt: NOW,
          lastActivityAt: NOW,
          finishedAt: NOW,
          sectionCount: 0,
          rowCount: 0,
          byteSize: 1,
        }),
      );
    const none = await forSet(t, w.set);
    expect(none!.checklistStored).toBe(false);
    expect(none).not.toHaveProperty("checklistSourceKind");

    const first = await header();
    expect((await forSet(t, w.set))!).toMatchObject({ checklistStored: true, checklistSourceKind: "upload" });

    // Newest ready header wins, as `readyChecklistForSet` reads it.
    await t.run(async (ctx) => ctx.db.delete(first));
    await header("agentText");
    expect((await forSet(t, w.set))!.checklistSourceKind).toBe("agentText");
    await t.run(async (ctx) => {
      const row = await ctx.db.query("publishedChecklists").first();
      await ctx.db.patch(row!._id, { sourceKind: "link" });
    });
    expect((await forSet(t, w.set))!.checklistSourceKind).toBe("link");
  });

  test("checklist counts: the stored checklist's, and the caller's own open agent upload's (NEO-941)", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const header = (over: Record<string, unknown>) =>
      t.run(async (ctx) =>
        ctx.db.insert("publishedChecklists", {
          setId: w.set,
          status: "uploading",
          fileName: "checklist.csv",
          format: "paste",
          createdByUserId: ADMIN.subject,
          startedAt: NOW,
          lastActivityAt: NOW,
          sectionCount: 0,
          rowCount: 0,
          byteSize: 1,
          ...over,
        } as never),
      );
    const none = await forSet(t, w.set);
    for (const key of ["checklistSectionCount", "checklistCardCount", "checklistUpload"]) {
      expect(none).not.toHaveProperty(key);
    }

    // Another admin's open upload, and the caller's own browser upload, are not shown.
    await header({ sourceKind: "agentText", createdByUserId: "user_admin_b", sectionCount: 9, rowCount: 90 });
    await header({ sectionCount: 8, rowCount: 80 });
    expect(await forSet(t, w.set)).not.toHaveProperty("checklistUpload");

    // The caller's own agent upload: what has been received so far, and still no stored checklist.
    const mine = await header({ sourceKind: "agentText", sectionCount: 3, rowCount: 41 });
    expect(await forSet(t, w.set)).toMatchObject({
      checklistStored: false,
      checklistUpload: { sectionCount: 3, cardCount: 41 },
    });
    expect(await forSet(t, w.set)).not.toHaveProperty("checklistSectionCount");

    // Once stored, the totals of the stored checklist and no open upload.
    await t.run(async (ctx) => ctx.db.patch(mine, { status: "ready", finishedAt: NOW, sectionCount: 5, rowCount: 60 }));
    const stored = await forSet(t, w.set);
    expect(stored).toMatchObject({ checklistStored: true, checklistSectionCount: 5, checklistCardCount: 60 });
    expect(stored).not.toHaveProperty("checklistUpload");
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
    // The run was made by a build alone: no fetch was ever asked for, which the wizard's driver reads as 0 asks.
    expect(status!.fetch.driver).toEqual({ listsState: "running", asks: 0, settledAsk: -1, askAgain: false, retrying: false });
  });

  test("a set never opened reads the driver's own state (0 asks, nothing settled); one asked for reads running, then what it settled as", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    expect((await forSet(t, w.set))!.fetch.driver).toEqual({
      listsState: "running",
      asks: 0,
      settledAsk: -1,
      askAgain: false,
      retrying: false,
    });
    const runId = await t.run(async (ctx) =>
      ctx.db.insert("setUpRuns", {
        setId: w.set,
        startedByUserId: STARTER_SENTINEL,
        startedAt: 1,
        lastActivityAt: 1,
        fetchAsks: 0,
        fetchListsState: "running",
      }),
    );
    expect((await forSet(t, w.set))!.fetch.driver).toMatchObject({ listsState: "running", asks: 0 });
    await t.run(async (ctx) => ctx.db.patch(runId, { fetchListsState: "done", fetchSettledAsk: 0 }));
    expect((await forSet(t, w.set))!.fetch.driver).toMatchObject({ listsState: "done", settledAsk: 0 });
  });

  test("notes: `leftOff` waits until no row is queued or building, `check` does not (NEO-1107)", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { jobs: true });
    const jobOf = (leafId: typeof w.base) =>
      t.run(async (ctx) => (await ctx.db.query("setUpJobs").withIndex("by_leaf", (q) => q.eq("leafId", leafId)).first())!._id);
    const [built, other] = [await jobOf(w.base), await jobOf(w.aces)];
    await t.run(async (ctx) => {
      await ctx.db.patch(built, { note: { check: "1 to check.", leftOff: "1 left off." } });
      await ctx.db.patch(other, { status: "queued", failure: undefined });
    });
    expect((await forSet(t, w.set))!.jobs.notes).toEqual([{ jobId: built, name: "Base", check: "1 to check." }]);
    // A row with only `leftOff` says nothing yet, so it is not listed.
    await t.run(async (ctx) => ctx.db.patch(built, { note: { leftOff: "1 left off." } }));
    expect((await forSet(t, w.set))!.jobs.notes).toEqual([]);

    await t.run(async (ctx) => ctx.db.patch(other, { status: "skipped" }));
    expect((await forSet(t, w.set))!.jobs.notes).toEqual([{ jobId: built, name: "Base", leftOff: "1 left off." }]);
  });

  test("a failed row carries the sentence to check, when it has one (NEO-1107)", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { jobs: true });
    const check = "1 marketplace card couldn't be placed: #12 Bo Birch.";
    await t.run(async (ctx) => {
      const job = (await ctx.db.query("setUpJobs").withIndex("by_leaf", (q) => q.eq("leafId", w.aces)).first())!;
      await ctx.db.patch(job._id, { note: { check } });
    });
    const open = (await forSet(t, w.set))!.jobs.open;
    expect(open.map((j) => [j.name, j.check])).toEqual([
      ["Aces", check],
      ["Zeds", undefined],
    ]);
  });

  test("a failed row's `leftOff` waits until no row is queued or building (NEO-1107)", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { jobs: true });
    const jobOf = (leafId: typeof w.base) =>
      t.run(async (ctx) => (await ctx.db.query("setUpJobs").withIndex("by_leaf", (q) => q.eq("leafId", leafId)).first())!._id);
    const [failed, other] = [await jobOf(w.aces), await jobOf(w.base)];
    const note = { check: "1 to check.", leftOff: "1 left off." };
    await t.run(async (ctx) => {
      await ctx.db.patch(failed, { note });
      await ctx.db.patch(other, { status: "queued" });
    });
    const aces = async () => (await forSet(t, w.set))!.jobs.open.find((j) => j.name === "Aces")!;
    expect(await aces()).toMatchObject({ status: "failed", check: note.check });
    expect((await aces()).leftOff).toBeUndefined();

    await t.run(async (ctx) => ctx.db.patch(other, { status: "skipped" }));
    expect(await aces()).toMatchObject(note);
  });

  test("notes: the built rows that have something to say, by jobId and name (NEO-1107)", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { jobs: true });
    expect((await forSet(t, w.set))!.jobs).toMatchObject({ notes: [], notesTruncated: false });
    const baseJob = await t.run(async (ctx) => {
      const job = (await ctx.db.query("setUpJobs").withIndex("by_leaf", (q) => q.eq("leafId", w.base)).first())!;
      await ctx.db.patch(job._id, { note: { leftOff: "1 card was left off: #2 Bo Birch." } });
      // A note on a row that is not built is not listed.
      const other = (await ctx.db.query("setUpJobs").withIndex("by_leaf", (q) => q.eq("leafId", w.aces)).first())!;
      await ctx.db.patch(other._id, { note: { check: "stale" } });
      return job._id;
    });
    expect((await forSet(t, w.set))!.jobs.notes).toEqual([
      { jobId: baseJob, name: "Base", leftOff: "1 card was left off: #2 Bo Birch." },
    ]);
  });

  test("notes are capped at 100 and say there were more (NEO-1107)", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { jobs: true });
    await t.run(async (ctx) => {
      for (let i = 0; i < 101; i++) {
        await ctx.db.insert("setUpJobs", {
          runId: w.runId!,
          setId: w.set,
          leafId: w.aces,
          kind: "parallel",
          status: "built",
          note: { check: `check ${i}` },
          attempts: 1,
          updatedAt: 1,
        });
      }
    });
    const { jobs } = (await forSet(t, w.set))!;
    expect(jobs.notes).toHaveLength(100);
    expect(jobs.notes[0]).toMatchObject({ name: "Aces", check: "check 0" });
    expect(jobs.notesTruncated).toBe(true);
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
    for (const sentinel of [ACTOR_SENTINEL, SESSION_SENTINEL, RETIRING_SENTINEL, STARTER_SENTINEL, PLATFORM_SENTINEL, BATCH_SENTINEL]) {
      expect(text).not.toContain(sentinel);
    }
    for (const key of ["actorUserId", "executorActorSessions", "retiring", "executorSession", "startedByUserId", "platformValue", "candidateBatchId", "platformData"]) {
      expect(text).not.toContain(key);
    }
  });

  test("fillOfferedTotals' answer never carries them either", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { jobs: true });
    const text = JSON.stringify(await t.withIdentity(ADMIN).mutation(api.setUpTotals.fillOfferedTotals, { setId: w.set }));
    for (const sentinel of [ACTOR_SENTINEL, SESSION_SENTINEL, RETIRING_SENTINEL, STARTER_SENTINEL, PLATFORM_SENTINEL, BATCH_SENTINEL]) {
      expect(text).not.toContain(sentinel);
    }
  });
});

/** A set with no Base: a Parallel type with `names` parallels (each holds a marketplace id), no run. */
async function seedNoBase(t: T, names: string[], opts: { pickAt?: number } = {}) {
  return t.run(async (ctx) => {
    const row = (
      level: "sport" | "year" | "setName" | "variantType" | "insert",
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
    const set = await row("setName", "Pulse", year, { subtreeCardCount: 0 });
    const parallelType = await row("variantType", "Parallels", set);
    const ids: SO[] = [];
    for (const name of names) {
      ids.push(await row("insert", name, parallelType, { platformData: { bsc: { b1: PLATFORM_SENTINEL } } }));
    }
    // The type's own child order, which the picker lists in (the last row first, to prove it is read).
    await ctx.db.patch(parallelType, {
      children: [...ids].reverse(),
      ...(opts.pickAt !== undefined ? { parallelSourceId: ids[opts.pickAt] } : {}),
    });
    await ctx.db.patch(set, { children: [parallelType] });
    return { set, parallelType, ids };
  });
}

describe("setUpStatus.forSet: the Build step's parallel pick (NEO-940)", () => {
  test("a set with no Base owes a pick: the Parallel type and its parallels, in the picker's order, by id and name", async () => {
    const t = convexTest(schema, modules);
    const w = await seedNoBase(t, ["Silver", "Gold", "Red"]);
    const status = await forSet(t, w.set);
    expect(status!.parallelSource).toEqual({
      parallelTypeId: w.parallelType,
      pickOwed: true,
      source: null,
      options: [
        { id: w.ids[2], name: "Red" },
        { id: w.ids[1], name: "Gold" },
        { id: w.ids[0], name: "Silver" },
      ],
    });
    // The same list, in the same order, the Build step's own query gives the web.
    const plan = await t.withIdentity(ADMIN).query(api.parallelChecklistBuild.getParallelsForBuild, { sourceId: w.parallelType });
    expect(plan.sourcePickable).toBe(true);
    expect(status!.parallelSource!.options.map((o) => [o.id, o.name])).toEqual(plan.parallels.map((p) => [p._id, p.value]));
    expect(JSON.stringify(status)).not.toContain(PLATFORM_SENTINEL);
  });

  test("a pick that is made is no longer owed and names the choice; the list is left out", async () => {
    const t = convexTest(schema, modules);
    const w = await seedNoBase(t, ["Silver", "Gold"], { pickAt: 0 });
    const status = await forSet(t, w.set);
    expect(status!.parallelSource).toEqual({
      parallelTypeId: w.parallelType,
      pickOwed: false,
      source: { id: w.ids[0], name: "Silver" },
      options: [],
    });
  });

  test("a pick that sits elsewhere reads as no pick, as the build reads it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedNoBase(t, ["Silver"]);
    const other = await seedNoBase(t, ["Gold"]);
    await t.run((ctx) => ctx.db.patch(w.parallelType, { parallelSourceId: other.ids[0] }));
    expect((await forSet(t, w.set))!.parallelSource).toMatchObject({ pickOwed: true, source: null });
  });

  test("a Parallel type with no rows owes nothing; a set with a Base, or with no Parallel type, has no pick", async () => {
    const t = convexTest(schema, modules);
    const empty = await seedNoBase(t, []);
    expect((await forSet(t, empty.set))!.parallelSource).toBeNull();
    const withBase = await seed(t);
    expect((await forSet(t, withBase.set))!.parallelSource).toBeNull();
    await t.run(async (ctx) => {
      const type = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Parallels",
        parentId: withBase.set,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      await ctx.db.insert("selectorOptions", { level: "insert", value: "Gold", parentId: type, platformData: {}, children: [], lastUpdated: NOW });
    });
    expect((await forSet(t, withBase.set))!.parallelSource).toBeNull();
  });

  /**
   * A Parallel type at `MAX_PARALLELS_PER_INSERT` (500): the whole list is the read. Measured
   * (2026-12-22) at 509 documents against a ceiling of 520; a set with its pick made reads none of the
   * list, and the same status without a Parallel type read about ten rows before this field.
   */
  test("the answer for a full Parallel type reads the list once and stays inside Convex's limits", async () => {
    const t = convexTest({ schema, modules, transactionLimits: { documentsRead: 520 } });
    const names = Array.from({ length: 500 }, (_, i) => `Parallel ${i}`);
    const w = await seedNoBase(t, names);
    const status = await t.withIdentity(ADMIN).query(api.setUpStatus.forSet, { setId: w.set });
    expect(status!.parallelSource!.options).toHaveLength(500);
  });
});

describe("setUpStatus.forSet: what a Fetch left for the admin (NEO-1176)", () => {
  const ROW_SENTINEL = "NOTICE_SENTINEL_marketplace_id";

  test("no notice: empty lists", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    expect((await forSet(t, w.set))!.fetch.notices).toEqual({ removedLinks: [], removedLinksTotal: 0, sameNameLists: [] });
  });

  test("the removed links and the same-name lists, by name, with no marketplace id", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("selectorSyncStatus", {
        level: "variantType",
        parentId: w.set,
        status: "done",
        unlinked: [{ id: w.inserts, value: "Inserts", side: "bsc" }],
        unlinkedTotal: 2,
        updatedAt: NOW,
      });
      await ctx.db.insert("selectorSyncStatus", {
        level: "insert",
        parentId: w.inserts,
        status: "done",
        twinsLeft: [{ name: "Aces", bsc: [ROW_SENTINEL, `${ROW_SENTINEL}_2`], sportlots: [ROW_SENTINEL] }],
        twinsLeftTotal: 3,
        updatedAt: NOW,
      });
    });

    const status = await forSet(t, w.set);
    expect(status!.fetch.notices).toEqual({
      removedLinks: [{ type: "Inserts", side: "bsc" }],
      removedLinksTotal: 2,
      sameNameLists: [{ type: "Inserts", names: ["Aces"], total: 3 }],
    });
    expect(JSON.stringify(status)).not.toContain(ROW_SENTINEL);
    expect(JSON.stringify(status)).not.toContain(PLATFORM_SENTINEL);
  });

  test("a column still syncing, or in error, reports nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("selectorSyncStatus", {
        level: "variantType",
        parentId: w.set,
        status: "syncing",
        unlinked: [{ id: w.inserts, value: "Inserts", side: "bsc" }],
        updatedAt: NOW,
      });
      await ctx.db.insert("selectorSyncStatus", {
        level: "insert",
        parentId: w.inserts,
        status: "error",
        twinsLeft: [{ name: "Aces", bsc: [], sportlots: [] }],
        updatedAt: NOW,
      });
    });
    expect((await forSet(t, w.set))!.fetch.notices).toEqual({ removedLinks: [], removedLinksTotal: 0, sameNameLists: [] });
  });
});

describe("setUpStatus.forSet compact (NEO-1006)", () => {
  test("settled lines are counted, not listed; everything else is the same", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { jobs: true });
    await t.run(async (ctx) => {
      const line = (requestKey: string, status: "waiting" | "failed" | "ok") =>
        ctx.db.insert("marketplaceFetchCache", {
          setId: w.set,
          side: "bsc",
          kind: "checklist",
          requestKey,
          domain: "d",
          status,
          generation: 0,
          createdByUserId: ADMIN.subject,
        });
      // Newly written lines: a waiting line reads as waiting at the real clock.
      await line("b", "waiting");
      await line("c", "failed");
      await line("d", "ok");
    });

    const full = (await forSet(t, w.set))!;
    const compact = (await t.withIdentity(ADMIN).query(api.setUpStatus.forSet, { setId: w.set, compact: true }))!;

    expect(full.fetch).not.toHaveProperty("lineCounts");
    expect(compact.fetch.lines.map((l) => l.status).sort()).toEqual(full.fetch.lines.map((l) => l.status).filter((s) => s !== "ok").sort());
    expect(compact.fetch.lines.some((l) => l.status === "ok")).toBe(false);
    const counted = compact.fetch.lineCounts!;
    expect(counted.waiting + counted.fetching + counted.ok + counted.failed).toBe(full.fetch.lines.length);
    expect(counted.ok).toBe(full.fetch.lines.filter((l) => l.status === "ok").length);
    const { fetch: _a, ...restFull } = full;
    const { fetch: _b, ...restCompact } = compact;
    expect(restCompact).toEqual(restFull);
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
