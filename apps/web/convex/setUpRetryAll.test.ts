/**
 * NEO-1115 — `setUp.retryAll`, the Build step's "Retry all": every failed job of the set's run goes
 * back in the queue with exactly what `setUp.retry` does for one, and no other job is touched.
 *
 * Scheduled functions stay pending (fake setTimeout), so a test reads what a mutation scheduled and
 * runs the next page itself.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { GO_JOBS_PER_PAGE } from "./setUp";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo1115_retry_all", role: "admin" };
const OTHER_ADMIN = { subject: "admin_neo1115_retry_all_2", role: "admin" };

type T = ReturnType<typeof convexTest>;
type Status = Doc<"setUpJobs">["status"];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

/** A set with a run and one job per status asked for, each failed one carrying its failure's traces. */
async function seed(t: T, statuses: Status[], { withRun = true } = {}) {
  return t.run(async (ctx) => {
    const setId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Chrome",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    if (!withRun) return { setId, runId: undefined, jobIds: [] as Id<"setUpJobs">[] };
    const runId = await ctx.db.insert("setUpRuns", {
      setId,
      startedByUserId: ADMIN.subject,
      startedAt: 1,
      lastActivityAt: 1,
      lastMovedAt: 1,
      actorCleared: true,
    });
    const jobIds: Id<"setUpJobs">[] = [];
    for (const status of statuses) {
      jobIds.push(
        await ctx.db.insert("setUpJobs", {
          runId,
          setId,
          leafId: setId,
          kind: "checklist",
          status,
          attempts: 1,
          updatedAt: 1,
          ...(status === "failed"
            ? {
                failure: "BSC would not answer.",
                note: { check: "Check card 1." },
                strandedLaps: 2,
                clerkWait: { since: 1, count: 1, until: 2 },
              }
            : {}),
          ...(status === "building" ? { leaseExpiresAt: Date.now() + 60_000 } : {}),
          ...(status === "parked" ? { candidateBatchId: "b1" } : {}),
        }),
      );
    }
    return { setId, runId, jobIds };
  });
}

const jobDocs = (t: T) => t.run((ctx) => ctx.db.query("setUpJobs").collect());
const runDoc = (t: T) => t.run(async (ctx) => (await ctx.db.query("setUpRuns").first())!);
const scheduled = async (t: T, name: string) =>
  (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((row) =>
    row.name.includes(name),
  );

describe("setUp.retryAll", () => {
  test("puts every failed job back as retry does, and touches no other job", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, ["failed", "queued", "building", "failed", "parked", "built", "skipped", "failed"]);
    const before = await jobDocs(t);

    expect(await t.withIdentity(OTHER_ADMIN).mutation(api.setUp.retryAll, { setId: s.setId })).toEqual({
      retried: 3,
      hasMore: false,
    });

    const after = await jobDocs(t);
    for (const [index, job] of after.entries()) {
      if (before[index].status !== "failed") {
        expect(job).toEqual(before[index]);
        continue;
      }
      expect(job.status).toBe("queued");
      expect(job.failure).toBeUndefined();
      expect(job.note).toBeUndefined();
      expect(job.strandedLaps).toBeUndefined();
      expect(job.clerkWait).toBeUndefined();
      expect(job.updatedAt).toBeGreaterThan(1);
    }

    // The caller is the run's actor, the run moved, and one pump is asked for.
    const run = await runDoc(t);
    expect(run.actorUserId).toBe(OTHER_ADMIN.subject);
    expect(run.actorCleared).toBeUndefined();
    expect(run.lastMovedAt).toBeGreaterThan(1);
    expect(run.lastActivityAt).toBeGreaterThan(1);
    expect(await scheduled(t, "pump")).toHaveLength(1);
    expect(await scheduled(t, "continueRetryAll")).toHaveLength(0);
  });

  test("leaves the same job and run behind as retry on each failed row", async () => {
    const shape = async (t: T) => ({
      jobs: (await jobDocs(t)).map((job) => ({
        status: job.status,
        keys: Object.keys(job).sort(),
      })),
      runKeys: Object.keys(await runDoc(t)).sort(),
      pumps: (await scheduled(t, "pump")).length,
    });
    const statuses: Status[] = ["failed", "built", "failed"];

    const one = convexTest(schema, modules);
    const a = await seed(one, statuses);
    await one.withIdentity(ADMIN).mutation(api.setUp.retry, { jobId: a.jobIds[0] });
    await one.withIdentity(ADMIN).mutation(api.setUp.retry, { jobId: a.jobIds[2] });

    const all = convexTest(schema, modules);
    const b = await seed(all, statuses);
    await all.withIdentity(ADMIN).mutation(api.setUp.retryAll, { setId: b.setId });

    expect(await shape(all)).toEqual(await shape(one));
  });

  test("with no failed job, writes and schedules nothing", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, ["queued", "built"]);
    const run = await runDoc(t);
    const jobs = await jobDocs(t);
    expect(await t.withIdentity(ADMIN).mutation(api.setUp.retryAll, { setId: s.setId })).toEqual({
      retried: 0,
      hasMore: false,
    });
    expect(await runDoc(t)).toEqual(run);
    expect(await jobDocs(t)).toEqual(jobs);
    expect(await scheduled(t, "")).toEqual([]);
  });

  test("a set with no run has nothing to retry", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, [], { withRun: false });
    expect(await t.withIdentity(ADMIN).mutation(api.setUp.retryAll, { setId: s.setId })).toEqual({
      retried: 0,
      hasMore: false,
    });
    expect(await scheduled(t, "")).toEqual([]);
  });

  test("a big run is put back a page at a time, and a job that fails again is not retried twice", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, Array<Status>(GO_JOBS_PER_PAGE + 3).fill("failed"));
    expect(await t.withIdentity(ADMIN).mutation(api.setUp.retryAll, { setId: s.setId })).toEqual({
      retried: GO_JOBS_PER_PAGE,
      hasMore: true,
    });
    const [page] = await scheduled(t, "continueRetryAll");
    const args = page.args[0] as { runId: Id<"setUpRuns">; askedAt: number };
    expect(args.runId).toBe(s.runId);

    // The first of them was built on and failed again before the next page ran.
    await t.run((ctx) =>
      ctx.db.patch(s.jobIds[0], { status: "failed", failure: "Again.", updatedAt: args.askedAt + 1 }),
    );
    await t.mutation(internal.setUp.continueRetryAll, args);

    const failed = (await jobDocs(t)).filter((job) => job.status !== "queued");
    expect(failed.map((job) => [job._id, job.failure])).toEqual([[s.jobIds[0], "Again."]]);
  });
});
