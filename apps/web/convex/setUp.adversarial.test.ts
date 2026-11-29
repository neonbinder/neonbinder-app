/**
 * NEO-681 — adversarial pass on the Set Up build queue (`convex/setUp.ts`):
 * racing claims, stale reports after a re-claim, a throttle read that must not
 * lose a live job among dead ones, and the ledger after the last purge.
 *
 * Same tree and helpers as `setUp.test.ts` (copied: a test file owns its
 * fixture). Scheduled functions stay pending (fake setTimeout).
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import {
  BAD_PARKED_REPORT,
  enqueueLeaves,
  LEASE_MS,
  MAX_BATCH_ID_CHARS,
  MAX_BUILDING_JOBS,
  MAX_JOB_ROWS,
  MAX_JOBS_PER_RUN,
  MAX_PARKED_SOURCES,
  TOO_MANY_JOBS,
} from "./setUp";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo681_setup_adv", role: "admin" };
const SENTINEL = 1_700_000_000_000;

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

async function seedWorld(t: T) {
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
        lastUpdated: SENTINEL,
        ...extra,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2024", sport);
    const set = await row("setName", "Chrome", year, { subtreeCardCount: 0 });
    const base = await row("variantType", "Base", set);
    const inserts = await row("variantType", "Inserts", set);
    const parallels = await row("variantType", "Parallels", set);
    const aces = await row("insert", "Aces", inserts);
    const zeds = await row("insert", "Zeds", inserts);
    const gold = await row("parallel", "Gold", aces);
    const silver = await row("insert", "Silver Wave", parallels);
    const bronze = await row("insert", "Bronze Wave", parallels);
    await ctx.db.patch(set, { children: [base, inserts, parallels] });
    await ctx.db.patch(inserts, { children: [aces, zeds] });
    await ctx.db.patch(aces, { children: [gold] });
    await ctx.db.patch(parallels, { children: [silver, bronze] });
    return { sport, year, set, base, inserts, parallels, aces, zeds, gold, silver, bronze };
  });
}

const asAdmin = (t: T) => t.withIdentity(ADMIN);
const jobsOf = (t: T, setId: SO) => asAdmin(t).query(api.setUp.jobs, { setId });
const idOf = (rows: Awaited<ReturnType<typeof jobsOf>>, name: string) => {
  const row = rows.find((r) => r.name === name);
  if (!row) throw new Error(`no job named ${name}`);
  return row.jobId;
};
const claim = (t: T, jobId: Id<"setUpJobs">) => asAdmin(t).mutation(api.setUp.claim, { jobId });
const get = (t: T, id: Id<"setUpJobs">) => t.run(async (ctx) => ctx.db.get(id));

async function started(t: T) {
  const w = await seedWorld(t);
  const { runId } = await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
  return { w, runId, rows: await jobsOf(t, w.set) };
}

describe("claim under a race", () => {
  test("four claims fired at once on four checklist jobs take one job, never more than the throttle", async () => {
    const t = convexTest(schema, modules);
    const { rows } = await started(t);
    const ids = ["Base", "Aces", "Zeds", "Silver Wave"].map((n) => idOf(rows, n));
    const results = await Promise.all(ids.map((id) => claim(t, id)));
    // Base, Aces and Zeds are checklist jobs; Silver Wave is a parallel that
    // waits on its source (the Base), so it never takes a slot.
    expect(results.filter((r) => r.claimed)).toHaveLength(1);
    const building = await t.run(async (ctx) =>
      (await ctx.db.query("setUpJobs").collect()).filter((j) => j.status === "building"),
    );
    expect(building).toHaveLength(1);
  });

  test("two claims of the same job at once: one wins, one reads notQueued, and the attempt is 1", async () => {
    const t = convexTest(schema, modules);
    const { rows } = await started(t);
    const id = idOf(rows, "Base");
    const [a, b] = await Promise.all([claim(t, id), claim(t, id)]);
    expect([a, b].filter((r) => r.claimed)).toHaveLength(1);
    expect([a, b].filter((r) => !r.claimed)).toEqual([{ claimed: false, reason: "notQueued" }]);
    expect((await get(t, id))?.attempts).toBe(1);
  });
});

describe("the throttle read among dead claims", () => {
  // `claim` reads the whole `building` range of the run: 10+ expired-but-never-
  // re-claimed rows ahead of the live claims must not hide them.
  test("two live claims still throttle a third when many expired claims sit before them in the index", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // A crashed runner left building rows whose leases ran out and that nobody
    // re-claimed. They are OLDER than every job made by Go, so they come first
    // in the run's `building` index range.
    const runId = await t.run(async (ctx) => {
      const run = await ctx.db.insert("setUpRuns", {
        setId: w.set,
        startedByUserId: ADMIN.subject,
        startedAt: Date.now(),
        lastActivityAt: Date.now(),
      });
      for (let i = 0; i < MAX_BUILDING_JOBS + 12; i++) {
        await ctx.db.insert("setUpJobs", {
          runId: run,
          setId: w.set,
          leafId: w.sport, // any row: Go skips only leaves that have a job
          kind: "parallel",
          status: "building",
          leaseExpiresAt: Date.now() - 1,
          attempts: 1,
          updatedAt: Date.now(),
        });
      }
      return run;
    });
    void runId;
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const rows = await jobsOf(t, w.set);
    // Two live claims: a checklist job and a parallel (its source built).
    expect(await claim(t, idOf(rows, "Base"))).toMatchObject({ claimed: true });
    await t.run(async (ctx) => ctx.db.patch(idOf(rows, "Base"), { status: "built" }));
    expect(await claim(t, idOf(rows, "Aces"))).toMatchObject({ claimed: true });
    expect(await claim(t, idOf(rows, "Silver Wave"))).toMatchObject({ claimed: true });
    // Aces (checklist) and Silver Wave (parallel) are live: a third waits.
    expect(await claim(t, idOf(rows, "Zeds"))).toEqual({ claimed: false, reason: "throttled" });
  });
});

describe("a stale attempt's report", () => {
  // `report` checks the attempt for a `parked` job too, so a dead runner's late
  // report cannot overwrite the park of the claim that replaced it.
  test("a dead runner's late report on a job someone else has since parked is stale, and the park stands", async () => {
    const t = convexTest(schema, modules);
    const { rows } = await started(t);
    const id = idOf(rows, "Base");
    const first = await claim(t, id);
    if (!first.claimed) throw new Error("not claimed");
    // The first runner dies; its lease runs out and a second runner takes over.
    await t.run(async (ctx) => ctx.db.patch(id, { leaseExpiresAt: Date.now() - 1 }));
    const second = await claim(t, id);
    if (!second.claimed) throw new Error("not claimed");
    expect(second.attempt).toBe(2);
    await t.mutation(internal.checklistCandidates.startCandidateBatch, {
      selectorOptionId: rows.find((r) => r.jobId === id)!.leafId,
      batchId: "b2",
      userId: ADMIN.subject,
      candidates: [{ cardNumber: "1", cardName: "Card 1", platformData: { bsc: { ref: "b2-0" } }, bucket: "matched" as const }],
      readyImmediately: true,
    });
    await asAdmin(t).mutation(api.setUp.report, {
      jobId: id,
      attempt: second.attempt,
      outcome: { kind: "parked", batchId: "b2", sources: ["bsc"] },
    });

    // The dead runner wakes up and reports its own (old) attempt.
    const late = await asAdmin(t).mutation(api.setUp.report, {
      jobId: id,
      attempt: first.attempt,
      outcome: { kind: "built" },
    });
    expect(late).toEqual({ ok: false, reason: "stale" });
    expect(await get(t, id)).toMatchObject({ status: "parked", candidateBatchId: "b2" });
  });

  test("a dead runner's late renew after a re-claim is stale and leaves the new lease alone", async () => {
    const t = convexTest(schema, modules);
    const { rows } = await started(t);
    const id = idOf(rows, "Base");
    const first = await claim(t, id);
    if (!first.claimed) throw new Error("not claimed");
    await t.run(async (ctx) => ctx.db.patch(id, { leaseExpiresAt: Date.now() - 1 }));
    await claim(t, id);
    const lease = (await get(t, id))!.leaseExpiresAt;
    expect(
      await asAdmin(t).mutation(api.setUp.renew, { jobId: id, attempt: first.attempt }),
    ).toEqual({ ok: false, reason: "stale" });
    expect((await get(t, id))!.leaseExpiresAt).toBe(lease);
    expect(lease!).toBeGreaterThan(Date.now() + LEASE_MS - 60_000);
  });

  test("a stale failed report cannot fail a job a newer attempt is building", async () => {
    const t = convexTest(schema, modules);
    const { rows } = await started(t);
    const id = idOf(rows, "Base");
    const first = await claim(t, id);
    if (!first.claimed) throw new Error("not claimed");
    await t.run(async (ctx) => ctx.db.patch(id, { leaseExpiresAt: Date.now() - 1 }));
    await claim(t, id);
    expect(
      await asAdmin(t).mutation(api.setUp.report, {
        jobId: id,
        attempt: first.attempt,
        outcome: { kind: "failed", failure: "late" },
      }),
    ).toEqual({ ok: false, reason: "stale" });
    expect((await get(t, id))?.status).toBe("building");
  });
});

describe("a parallel claimed while its source is held", () => {
  test("a held claim takes no throttle slot and leaves the job queued with attempts unchanged", async () => {
    const t = convexTest(schema, modules);
    const { w, rows } = await started(t);
    await t.run(async (ctx) => ctx.db.patch(idOf(rows, "Base"), { status: "built" }));
    await t.run(async (ctx) => {
      const { insertTestCard } = await import("../lib/testing/card-row");
      await insertTestCard(ctx, {
        selectorOptionId: w.base,
        cardNumber: "1",
        cardName: "Someone",
        platformData: {},
        pendingPlayerNames: ["S. Ohtani"],
        sortOrder: 0,
        lastUpdated: SENTINEL,
      });
    });
    const silver = idOf(rows, "Silver Wave");
    for (let i = 0; i < 3; i++) {
      expect(await claim(t, silver)).toEqual({ claimed: false, reason: "tidyUpFirst" });
    }
    expect(await get(t, silver)).toMatchObject({ status: "queued", attempts: 0 });
    // Both slots are still free for checklist-or-parallel work.
    expect(await claim(t, idOf(rows, "Aces"))).toMatchObject({ claimed: true });
  });
});

describe("the ledger after the last job is built", () => {
  test("the purge keeps every job and the run readable, and a purge that runs again changes nothing", async () => {
    const t = convexTest(schema, modules);
    const { w, runId, rows } = await started(t);
    // A kept answer to purge.
    await t.run(async (ctx) => {
      const cacheId = await ctx.db.insert("marketplaceFetchCache", {
        setId: w.set,
        side: "bsc",
        kind: "checklist",
        requestKey: "k",
        domain: "deployment",
        status: "ok",
        generation: 1,
        chunkCount: 1,
        createdByUserId: ADMIN.subject,
      });
      await ctx.db.insert("marketplaceFetchCacheChunks", { cacheId, generation: 1, seq: 0, json: "[]" });
    });
    for (const row of rows) {
      await t.run(async (ctx) => ctx.db.patch(row.jobId, { status: "built" }));
    }
    // Reporting the last build is what schedules the purge; claim one, report it.
    await t.run(async (ctx) => ctx.db.patch(rows[0].jobId, { status: "queued" }));
    const c = await claim(t, rows[0].jobId);
    if (!c.claimed) throw new Error("not claimed");
    await asAdmin(t).mutation(api.setUp.report, {
      jobId: rows[0].jobId,
      attempt: c.attempt,
      outcome: { kind: "built" },
    });
    for (let i = 0; i < 2; i++) {
      await t.mutation(internal.marketplaceFetchCache.purgeSet, { setId: w.set, cacheOnly: true });
    }
    expect(await t.run(async (ctx) => (await ctx.db.query("marketplaceFetchCache").collect()).length)).toBe(0);
    expect(await t.run(async (ctx) => (await ctx.db.query("marketplaceFetchCacheChunks").collect()).length)).toBe(0);
    expect(await t.run(async (ctx) => ctx.db.get(runId))).not.toBeNull();
    const after = await jobsOf(t, w.set);
    expect(after).toHaveLength(rows.length);
    expect(after.every((r) => r.status === "built")).toBe(true);
    expect(
      (await asAdmin(t).query(api.marketplaceFetchCache.statusForSet, { setId: w.set })).lines,
    ).toEqual([]);
  });
});


// ---------------------------------------------------------------------------
// The job total is bounded, and "has a job" is asked per leaf
// ---------------------------------------------------------------------------

describe("go and the run's job cap", () => {
  const jobRows = (t: T) => t.run(async (ctx) => ctx.db.query("setUpJobs").collect());
  const scheduled = (t: T) =>
    t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).length);

  /** The set's run, as `go` makes it, with no jobs yet. */
  async function bareRun(t: T) {
    const w = await seedWorld(t);
    const runId = await t.run(async (ctx) =>
      ctx.db.insert("setUpRuns", {
        setId: w.set,
        startedByUserId: ADMIN.subject,
        startedAt: Date.now(),
        lastActivityAt: Date.now(),
      }),
    );
    return { w, runId };
  }
  const enqueue = (t: T, runId: Id<"setUpRuns">, cap: number) =>
    t.run(async (ctx) => {
      const run = (await ctx.db.get(runId))!;
      const { created, hasMore, capped } = await enqueueLeaves(ctx, run, Date.now(), cap);
      return { created, hasMore, capped };
    });

  test("a leaf with a job is found by its own index, however many jobs the run holds: a lowered cap makes no duplicates", async () => {
    const t = convexTest(schema, modules);
    const { rows } = await started(t); // six leaves, six jobs
    expect(rows).toHaveLength(6);
    const runId = (await jobRows(t))[0].runId;

    // Under the old read (the run's first `cap` jobs) three of the six looked
    // missing and every page made them again.
    const again = await enqueue(t, runId, 3);

    expect(again).toEqual({ created: 0, hasMore: false, capped: false });
    const leaves = (await jobRows(t)).map((j) => j.leafId);
    expect(leaves).toHaveLength(6);
    expect(new Set(leaves).size).toBe(6);
  });

  test("a run stops at the cap: the walk ends, nothing is scheduled, no leaf has two jobs", async () => {
    const t = convexTest(schema, modules);
    const { runId } = await bareRun(t);

    const first = await enqueue(t, runId, 4);
    expect(first).toEqual({ created: 4, hasMore: false, capped: true });
    // The continuation of a capped run is the same call: it ends where it began.
    const next = await enqueue(t, runId, 4);
    expect(next).toEqual({ created: 0, hasMore: false, capped: true });

    const leaves = (await jobRows(t)).map((j) => j.leafId);
    expect(leaves).toHaveLength(4);
    expect(new Set(leaves).size).toBe(4);
    expect(await scheduled(t)).toBe(0);
  });

  test("a job in another run does not hide a leaf from this run", async () => {
    const t = convexTest(schema, modules);
    const { w, runId } = await bareRun(t);
    const otherRun = await t.run(async (ctx) =>
      ctx.db.insert("setUpRuns", {
        setId: w.aces,
        startedByUserId: ADMIN.subject,
        startedAt: 1,
        lastActivityAt: 1,
      }),
    );
    await t.run(async (ctx) =>
      ctx.db.insert("setUpJobs", {
        runId: otherRun,
        setId: w.aces,
        leafId: w.base,
        kind: "checklist",
        status: "queued",
        attempts: 0,
        updatedAt: 1,
      }),
    );
    expect(await enqueue(t, runId, 100)).toEqual({ created: 6, hasMore: false, capped: false });
  });

  test("a run already holding the most jobs is refused by go with an operator sentence, and continueGo ends", async () => {
    const t = convexTest(schema, modules);
    const { w, runId } = await bareRun(t);
    // The run holds the cap, all on one leaf (a filler): five leaves have none.
    await t.run(async (ctx) => {
      for (let i = 0; i < MAX_JOBS_PER_RUN; i++) {
        await ctx.db.insert("setUpJobs", {
          runId,
          setId: w.set,
          leafId: w.base,
          kind: "checklist",
          status: "built",
          attempts: 1,
          updatedAt: 1,
        });
      }
    });

    await expect(asAdmin(t).mutation(api.setUp.go, { setId: w.set })).rejects.toThrow(TOO_MANY_JOBS);
    await t.mutation(internal.setUp.continueGo, { runId });

    expect(await jobRows(t)).toHaveLength(MAX_JOBS_PER_RUN);
    expect(await scheduled(t)).toBe(0);
  }, 60_000);
});

describe("report: a parked outcome is checked", () => {
  async function claimedBase(t: T) {
    const { w, rows } = await started(t);
    const id = idOf(rows, "Base");
    const c = await claim(t, id);
    if (!c.claimed) throw new Error("not claimed");
    return { w, id, attempt: c.attempt };
  }
  const stage = (t: T, selectorOptionId: SO, batchId: string) =>
    t.mutation(internal.checklistCandidates.startCandidateBatch, {
      selectorOptionId,
      batchId,
      userId: ADMIN.subject,
      candidates: [
        { cardNumber: "1", cardName: "Card 1", platformData: { bsc: { ref: `${batchId}-0` } }, bucket: "matched" as const },
      ],
      readyImmediately: true,
    });
  const parked = (
    t: T,
    id: Id<"setUpJobs">,
    attempt: number,
    batchId: string,
    sources: Array<"bsc" | "sportlots" | "checklist"> = ["bsc"],
  ) => asAdmin(t).mutation(api.setUp.report, { jobId: id, attempt, outcome: { kind: "parked", batchId, sources } });

  test("a batch id over the cap is refused, even when it names a staged batch", async () => {
    const t = convexTest(schema, modules);
    const { w, id, attempt } = await claimedBase(t);
    const long = "b".repeat(MAX_BATCH_ID_CHARS + 1);
    await stage(t, w.base, long);

    await expect(parked(t, id, attempt, long)).rejects.toThrow(BAD_PARKED_REPORT);
    expect(await get(t, id)).toMatchObject({ status: "building" });
  });

  test("more sources than there are sources is refused", async () => {
    const t = convexTest(schema, modules);
    const { w, id, attempt } = await claimedBase(t);
    await stage(t, w.base, "b1");
    const four: Array<"bsc" | "sportlots" | "checklist"> = ["bsc", "sportlots", "checklist", "bsc"];
    expect(four.length).toBeGreaterThan(MAX_PARKED_SOURCES);

    await expect(parked(t, id, attempt, "b1", four)).rejects.toThrow(BAD_PARKED_REPORT);
    expect(await get(t, id)).toMatchObject({ status: "building" });
  });

  test("a batch nobody staged is refused; the job stays building", async () => {
    const t = convexTest(schema, modules);
    const { id, attempt } = await claimedBase(t);

    await expect(parked(t, id, attempt, "invented")).rejects.toThrow(BAD_PARKED_REPORT);
    expect(await get(t, id)).toMatchObject({ status: "building", attempts: 1 });
  });

  test("a batch staged for another leaf is refused", async () => {
    const t = convexTest(schema, modules);
    const { w, id, attempt } = await claimedBase(t);
    await stage(t, w.aces, "b-aces");

    await expect(parked(t, id, attempt, "b-aces")).rejects.toThrow(BAD_PARKED_REPORT);
    expect(await get(t, id)).toMatchObject({ status: "building" });
  });

  test("the job's own staged batch parks it", async () => {
    const t = convexTest(schema, modules);
    const { w, id, attempt } = await claimedBase(t);
    await stage(t, w.base, "b-base");

    expect(await parked(t, id, attempt, "b-base")).toEqual({ ok: true });
    expect(await get(t, id)).toMatchObject({ status: "parked", candidateBatchId: "b-base" });
  });
});

describe("the stale-candidate sweep: a jumped parked batch spends the scan budget", () => {
  test("a run of parked batches ends one invocation before it reaches the batches behind them", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const runId = await t.run(async (ctx) =>
      ctx.db.insert("setUpRuns", { setId: w.set, startedByUserId: ADMIN.subject, startedAt: 1, lastActivityAt: 1 }),
    );
    const OLD = Date.now() - 2 * 60 * 60 * 1000;
    await t.run(async (ctx) => {
      const candidate = (batchId: string) =>
        ctx.db.insert("checklistCandidates", {
          selectorOptionId: w.base,
          batchId,
          createdByUserId: ADMIN.subject,
          cardNumber: "1",
          cardName: "Card",
          platformData: {},
          stem: "1",
          bucket: "matched",
          status: "ready",
          lastUpdated: OLD,
        } as never);
      for (let i = 0; i < 2001; i++) {
        const batchId = `p${String(i).padStart(5, "0")}`;
        await candidate(batchId);
        await ctx.db.insert("setUpJobs", {
          runId,
          setId: w.set,
          leafId: w.base,
          kind: "checklist",
          status: "parked",
          candidateBatchId: batchId,
          attempts: 1,
          updatedAt: 1,
        });
      }
      await candidate("z-abandoned");
    });

    const res = await t.mutation(internal.checklistCandidates.sweepStaleCandidates, {});

    // 2,000 jumps spend the whole budget; the stale batch sorted after them
    // waits for a later pass instead of costing this one another read.
    expect(res).toEqual({ deleted: 0, hasMore: false });
    // ~4,000 seeded rows: slow under a loaded machine, not a performance bound.
  }, 60_000);
});

describe("jobs is bounded", () => {
  test("past the row cap the open work is returned and the built rows are the ones left out", async () => {
    const t = convexTest(schema, modules);
    const { w, runId, rows } = await started(t);
    expect(rows).toHaveLength(6);
    const leafOf = rows.find((r) => r.name === "Base")!.leafId;
    // Fill the cap with built filler on one leaf: the six queued rows (the real
    // work) are still in the answer.
    await t.run(async (ctx) => {
      for (let i = 0; i < MAX_JOB_ROWS; i++) {
        await ctx.db.insert("setUpJobs", {
          runId,
          setId: w.set,
          leafId: leafOf,
          kind: "checklist",
          status: "built",
          attempts: 1,
          updatedAt: 1,
        });
      }
    });

    const out = await jobsOf(t, w.set);

    expect(out.length).toBeLessThanOrEqual(MAX_JOB_ROWS);
    expect(out.filter((r) => r.status === "queued")).toHaveLength(6);
  }, 60_000);
});
