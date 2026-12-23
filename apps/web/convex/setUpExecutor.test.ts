/**
 * NEO-940 — the Set Up server executor's pump, settle and session bookkeeping (`setUpExecutor.ts`,
 * the helpers factored out of `setUp.ts`, `lib/setUpRunState.ts`).
 *
 * Tree under test (as `setUp.test.ts`): Base; Inserts (Aces > Gold, Zeds); Parallels (Silver Wave,
 * Bronze Wave). Scheduled functions stay pending (fake setTimeout), so a test reads what a mutation
 * scheduled instead of running it.
 *
 * The pump's cases are the browser picker's, ported with it (the picker is gone): same picks, same throttle,
 * the held parallel, the lost claim. The Clerk end of the session lives in `lib/serverActor.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { teamRowFields } from "./lib/teamRow";
import { LEASE_MS, runHasOpenWork } from "./setUp";
import { isActorRefusalText } from "./setUpExecutor";
import {
  ACTOR_REFUSED_FAILURE,
  EXECUTOR_SESSION_MAX_AGE_MS,
  HELD_RETRY_MS,
  HELD_WINDOW_MS,
  STRANDED_FAILURE,
  effectiveActorOf,
} from "./lib/setUpRunState";
import { IDLE_PURGE_MS } from "./lib/fetchCacheKey";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo940_exec", role: "admin" };
const OTHER_ADMIN = { subject: "admin_neo940_other", role: "admin" };
const SENTINEL = 1_700_000_000_000;

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.SET_UP_EXECUTOR_PAUSED;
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
    const team = await ctx.db.insert("teams", {
      ...teamRowFields({ location: "Neutral", name: "Neutrals" }),
      sportId: sport,
      lastUpdated: SENTINEL,
    });
    return { sport, year, set, base, inserts, parallels, aces, zeds, gold, silver, bronze, team };
  });
}
type World = Awaited<ReturnType<typeof seedWorld>>;

const asAdmin = (t: T) => t.withIdentity(ADMIN);

async function scheduled(t: T) {
  return t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).map((j) => ({
      name: j.name,
      args: j.args,
      scheduledTime: j.scheduledTime,
      state: j.state.kind,
    })),
  );
}
const scheduledNamed = async (t: T, name: string) =>
  (await scheduled(t)).filter((j) => j.name === name);

async function runOf(t: T, w: World): Promise<Doc<"setUpRuns">> {
  const run = await t.run(async (ctx) =>
    ctx.db.query("setUpRuns").withIndex("by_set", (q) => q.eq("setId", w.set)).first(),
  );
  if (!run) throw new Error("no run");
  return run;
}
const jobsOf = (t: T, w: World) => asAdmin(t).query(api.setUp.jobs, { setId: w.set });
const jobDoc = (t: T, jobId: Id<"setUpJobs">) => t.run(async (ctx) => ctx.db.get(jobId));
const patchJob = (t: T, jobId: Id<"setUpJobs">, patch: Partial<Doc<"setUpJobs">>) =>
  t.run(async (ctx) => ctx.db.patch(jobId, patch));
const patchRun = (t: T, runId: Id<"setUpRuns">, patch: Partial<Doc<"setUpRuns">>) =>
  t.run(async (ctx) => ctx.db.patch(runId, patch));
const nameToJob = async (t: T, w: World) =>
  Object.fromEntries((await jobsOf(t, w)).map((r) => [r.name, r.jobId]));
const statusOf = async (t: T, w: World) =>
  Object.fromEntries((await jobsOf(t, w)).map((r) => [r.name, r.status]));

/** A started run: `go` by ADMIN (stamps the actor, schedules the pump). */
async function started(t: T) {
  const w = await seedWorld(t);
  await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
  return { w, run: await runOf(t, w) };
}
/** Cancels every pending scheduled function: the pump `go` asked for would hide a later pump's own delay. */
async function dropPending(t: T) {
  await t.run(async (ctx) => {
    for (const j of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (j.state.kind === "pending") await ctx.scheduler.cancel(j._id);
    }
  });
}
const pump = (t: T, runId: Id<"setUpRuns">) => t.mutation(internal.setUpExecutor.pump, { runId });
const SESSION = { sessionId: "sess_executor1", userId: ADMIN.subject, createdAt: Date.now() };

describe("who the run acts as", () => {
  test("Go stamps the caller as the actor and a pump is scheduled once", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    expect(run.actorUserId).toBe(ADMIN.subject);
    expect(run.actorCleared).toBeUndefined();
    expect(effectiveActorOf(run)).toBe(ADMIN.subject);
    expect(await scheduledNamed(t, "setUpExecutor:pump")).toHaveLength(1);
    expect(run.pumpId).toBeDefined();
  });

  test("a new run is inserted with the tombstone: no actor until Go, Retry or the fetch stamps one", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const runId = await t.run(async (ctx) => {
      const { ensureRun } = await import("./setUp");
      const set = (await ctx.db.get(w.set))!;
      return (await ensureRun(ctx, set, ADMIN.subject, Date.now()))._id;
    });
    const run = (await t.run(async (ctx) => ctx.db.get(runId)))!;
    expect(run.actorUserId).toBeUndefined();
    expect(run.actorCleared).toBe(true);
    expect(effectiveActorOf(run)).toBeNull();
  });

  test("a second admin's Go (a re-arm) and Retry switch the actor; kick and a job's report do not", async () => {
    const t = convexTest(schema, modules);
    const { w } = await started(t);
    const jobs = await nameToJob(t, w);
    const other = t.withIdentity(OTHER_ADMIN);

    await other.mutation(api.setUp.kick, { setId: w.set });
    expect((await runOf(t, w)).actorUserId).toBe(ADMIN.subject);

    await patchJob(t, jobs.Base, { status: "failed", failure: "x", attempts: 1 });
    await other.mutation(api.setUp.retry, { jobId: jobs.Base });
    expect((await runOf(t, w)).actorUserId).toBe(OTHER_ADMIN.subject);

    // Go by the first admin takes it back, and unsets nothing it should not.
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    expect((await runOf(t, w)).actorUserId).toBe(ADMIN.subject);
  });

  test("Retry unsets the tombstone in the same patch and resets the stranded count", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    const jobs = await nameToJob(t, w);
    await t.run(async (ctx) => {
      await ctx.db.patch(run._id, { actorUserId: undefined, actorCleared: true });
      await ctx.db.patch(jobs.Base, { status: "failed", failure: "x", attempts: 1, strandedLaps: 2 });
    });
    await asAdmin(t).mutation(api.setUp.retry, { jobId: jobs.Base });
    const after = await runOf(t, w);
    expect(after.actorUserId).toBe(ADMIN.subject);
    expect(after.actorCleared).toBeUndefined();
    expect((await jobDoc(t, jobs.Base))!.strandedLaps).toBeUndefined();
  });

  test("legacy: a run with neither field acts as the user who started it, read only", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    await t.run(async (ctx) => ctx.db.replace(run._id, {
      setId: run.setId,
      startedByUserId: ADMIN.subject,
      startedAt: run.startedAt,
      lastActivityAt: run.lastActivityAt,
    }));
    const legacy = await runOf(t, w);
    expect(legacy.actorUserId).toBeUndefined();
    expect(legacy.actorCleared).toBeUndefined();
    expect(effectiveActorOf(legacy)).toBe(ADMIN.subject);
    await pump(t, legacy._id);
    expect(await scheduledNamed(t, "setUpExecutor:work")).toHaveLength(1);
    // The pump never writes the actor back.
    expect((await runOf(t, w)).actorUserId).toBeUndefined();
  });
});

describe("pump: the runner engine's picks, on the server", () => {
  test("claims the Base first and schedules one work with exactly {jobId, attempt}", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    await pump(t, run._id);
    const jobs = await nameToJob(t, w);
    const work = await scheduledNamed(t, "setUpExecutor:work");
    expect(work.map((j) => j.args)).toEqual([[{ jobId: jobs.Base, attempt: 1 }]]);
    const s = await statusOf(t, w);
    expect(s.Base).toBe("building");
    // One checklist job at a time (Q4): Aces and Zeds wait; the parallels wait on their sources.
    expect([s.Aces, s.Zeds, s.Gold, s["Silver Wave"], s["Bronze Wave"]]).toEqual(["queued", "queued", "queued", "queued", "queued"]);
  });

  test("two jobs at most, one checklist: with the Base built it takes Aces and a parallel off the Base, then the next as places free", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    const jobs = await nameToJob(t, w);
    await patchJob(t, jobs.Base, { status: "built" });
    await pump(t, run._id);
    // Build order, with two places: Aces (a checklist job), Zeds skipped (a second checklist job),
    // Gold waits for Aces, Silver Wave (a base parallel, its source the built Base) takes the second.
    expect(await statusOf(t, w)).toMatchObject({
      Aces: "building",
      Zeds: "queued",
      Gold: "queued",
      "Silver Wave": "building",
      "Bronze Wave": "queued",
    });
    await patchJob(t, jobs.Aces, { status: "built", leaseExpiresAt: undefined });
    await pump(t, run._id);
    // One place is free (Silver Wave still builds): Zeds takes it, which is the cap again.
    expect(await statusOf(t, w)).toMatchObject({ Zeds: "building", Gold: "queued" });
    await patchJob(t, jobs["Silver Wave"], { status: "built", leaseExpiresAt: undefined });
    await pump(t, run._id);
    expect(await statusOf(t, w)).toMatchObject({ Gold: "building", Zeds: "building", "Bronze Wave": "queued" });
    expect(await scheduledNamed(t, "setUpExecutor:work")).toHaveLength(4);
  });

  test("a running pair is never joined by a third: nothing more is claimed at the throttle", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    const jobs = await nameToJob(t, w);
    await patchJob(t, jobs.Base, { status: "built" });
    await patchJob(t, jobs.Aces, { status: "built" });
    await pump(t, run._id);
    const before = (await scheduledNamed(t, "setUpExecutor:work")).length;
    await pump(t, run._id);
    expect((await scheduledNamed(t, "setUpExecutor:work")).length).toBe(before);
  });

  test("a parallel whose source has a pink card is left queued and re-checked after HELD_RETRY_MS inside the window; tidying it lets it start", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    const jobs = await nameToJob(t, w);
    await patchJob(t, jobs.Base, { status: "built" });
    // A pink card on the Base (`parallelBuildHold` says fix first): Silver Wave copies the Base.
    const card = await t.run(async (ctx) => {
      const { insertTestCard } = await import("../lib/testing/card-row");
      return insertTestCard(ctx, {
        selectorOptionId: w.base,
        cardNumber: "1",
        cardName: "Someone",
        platformData: {},
        teamOnCardIds: [w.team],
        pendingPlayerNames: ["S. Ohtani"],
        sortOrder: 0,
        lastUpdated: SENTINEL,
      });
    });
    await dropPending(t);
    const before = Date.now();
    await pump(t, run._id);
    expect((await statusOf(t, w))["Silver Wave"]).toBe("queued");
    expect((await statusOf(t, w)).Aces).toBe("building");
    const pending = (await scheduledNamed(t, "setUpExecutor:pump")).filter((p) => p.state === "pending");
    expect(pending).toHaveLength(1);
    // The re-check (10 s) is nearer than the lease check (10 min): the one pending pump is the re-check.
    expect(pending[0].scheduledTime - before).toBeGreaterThanOrEqual(HELD_RETRY_MS - 1_000);
    expect(pending[0].scheduledTime - before).toBeLessThan(HELD_RETRY_MS + 5_000);

    await t.run(async (ctx) => ctx.db.patch(card, { pendingPlayerNames: undefined }));
    await pump(t, run._id);
    expect((await statusOf(t, w))["Silver Wave"]).toBe("building");
  });

  test("past the 10-minute window a held parallel is no longer re-checked (only the lease check remains); kick restarts the window", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    const jobs = await nameToJob(t, w);
    await patchJob(t, jobs.Base, { status: "built" });
    await t.run(async (ctx) => {
      const { insertTestCard } = await import("../lib/testing/card-row");
      await insertTestCard(ctx, {
        selectorOptionId: w.base,
        cardNumber: "1",
        cardName: "Someone",
        platformData: {},
        teamOnCardIds: [w.team],
        pendingPlayerNames: ["S. Ohtani"],
        sortOrder: 0,
        lastUpdated: SENTINEL,
      });
    });
    await patchRun(t, run._id, { lastMovedAt: Date.now() - HELD_WINDOW_MS - 1 });
    await dropPending(t);
    const before = Date.now();
    await pump(t, run._id);
    const pending = (await scheduledNamed(t, "setUpExecutor:pump")).filter((p) => p.state === "pending");
    expect(pending).toHaveLength(1);
    expect(pending[0].scheduledTime - before).toBeGreaterThanOrEqual(LEASE_MS);

    await asAdmin(t).mutation(api.setUp.kick, { setId: w.set });
    expect((await runOf(t, w)).lastMovedAt).toBeGreaterThan(Date.now() - 5_000);
    await dropPending(t);
    const again = Date.now();
    await pump(t, run._id);
    const nearer = (await scheduledNamed(t, "setUpExecutor:pump")).filter((p) => p.state === "pending");
    expect(nearer[0].scheduledTime - again).toBeLessThan(HELD_RETRY_MS + 5_000);
  });

  test("a dead worker is found when its lease runs out: the pump re-arms for the earliest lease", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    await dropPending(t);
    const before = Date.now();
    await pump(t, run._id);
    const pumps = (await scheduledNamed(t, "setUpExecutor:pump")).filter((p) => p.state === "pending");
    expect(pumps).toHaveLength(1);
    expect(pumps[0].scheduledTime).toBeGreaterThanOrEqual(before + LEASE_MS);
  });

  test("a burst of asks makes one pending pump: the earlier one replaces a later one", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    await pump(t, run._id); // arms the lease check ~10 min out
    expect((await scheduledNamed(t, "setUpExecutor:pump")).filter((p) => p.state === "pending")).toHaveLength(1);
    await asAdmin(t).mutation(api.setUp.kick, { setId: w.set });
    const pending = (await scheduledNamed(t, "setUpExecutor:pump")).filter((p) => p.state === "pending");
    expect(pending).toHaveLength(1);
    expect(pending[0].scheduledTime).toBeLessThan(Date.now() + 5_000);
    await asAdmin(t).mutation(api.setUp.kick, { setId: w.set });
    expect((await scheduledNamed(t, "setUpExecutor:pump")).filter((p) => p.state === "pending")).toHaveLength(1);
  });

  test("the kill switch: nothing is scheduled, nothing is claimed, the jobs stay queued", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    process.env.SET_UP_EXECUTOR_PAUSED = "1";
    await asAdmin(t).mutation(api.setUp.go, { setId: w.set });
    const run = await runOf(t, w);
    expect(await scheduledNamed(t, "setUpExecutor:pump")).toHaveLength(0);
    await pump(t, run._id);
    await asAdmin(t).mutation(api.setUp.kick, { setId: w.set });
    expect(await scheduledNamed(t, "setUpExecutor:pump")).toHaveLength(0);
    expect(await scheduledNamed(t, "setUpExecutor:work")).toHaveLength(0);
    expect(Object.values(await statusOf(t, w)).every((s) => s === "queued")).toBe(true);
  });

  test("a cleared actor claims nothing, and kick on that run does nothing", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    await patchRun(t, run._id, { actorUserId: undefined, actorCleared: true });
    const before = (await scheduledNamed(t, "setUpExecutor:pump")).length;
    await pump(t, run._id);
    await asAdmin(t).mutation(api.setUp.kick, { setId: w.set });
    expect(await scheduledNamed(t, "setUpExecutor:work")).toHaveLength(0);
    expect((await scheduledNamed(t, "setUpExecutor:pump")).length).toBe(before);
  });

  test("kick on a run with no jobs does nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const run = await t.run(async (ctx) => {
      const id = await ctx.db.insert("setUpRuns", {
        setId: w.set,
        startedByUserId: ADMIN.subject,
        startedAt: 1,
        lastActivityAt: Date.now(),
      });
      return (await ctx.db.get(id))!;
    });
    await asAdmin(t).mutation(api.setUp.kick, { setId: w.set });
    expect(await scheduledNamed(t, "setUpExecutor:pump")).toHaveLength(0);
    expect((await t.run(async (ctx) => ctx.db.get(run._id)))!.lastMovedAt).toBeUndefined();
  });

  test("an expired lease is a stranded lap; the third fails the row with the fixed sentence", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    const jobs = await nameToJob(t, w);
    for (let lap = 1; lap <= 2; lap++) {
      await patchJob(t, jobs.Base, { status: "building", leaseExpiresAt: Date.now() - 1, attempts: lap });
      await pump(t, run._id);
      const job = (await jobDoc(t, jobs.Base))!;
      expect(job.status).toBe("building");
      expect(job.strandedLaps).toBe(lap);
      expect(job.attempts).toBe(lap + 1);
    }
    await patchJob(t, jobs.Base, { status: "building", leaseExpiresAt: Date.now() - 1 });
    await pump(t, run._id);
    const failed = (await jobDoc(t, jobs.Base))!;
    expect(failed.status).toBe("failed");
    expect(failed.failure).toBe(STRANDED_FAILURE);
    expect(failed.strandedLaps).toBeUndefined();
  });
});

describe("settle", () => {
  async function claimedBase(t: T) {
    const { w, run } = await started(t);
    await pump(t, run._id);
    const jobs = await nameToJob(t, w);
    return { w, run, jobId: jobs.Base };
  }
  const settle = (t: T, jobId: Id<"setUpJobs">, attempt: number, outcome: Record<string, unknown>) =>
    t.mutation(internal.setUpExecutor.settle, { jobId, attempt, outcome: outcome as never });

  test("built is a report: the job is built, the run moved, the pump asked", async () => {
    const t = convexTest(schema, modules);
    const { w, jobId } = await claimedBase(t);
    expect(await settle(t, jobId, 1, { kind: "built" })).toEqual({ ok: true });
    expect((await jobDoc(t, jobId))!.status).toBe("built");
    expect((await runOf(t, w)).lastMovedAt).toBeGreaterThan(Date.now() - 5_000);
    expect((await scheduledNamed(t, "setUpExecutor:pump")).some((p) => p.state === "pending")).toBe(true);
  });

  test("aborted goes back to queued at once (production's held), without counting a lap", async () => {
    const t = convexTest(schema, modules);
    const { jobId } = await claimedBase(t);
    expect(await settle(t, jobId, 1, { kind: "aborted" })).toEqual({ ok: true });
    const job = (await jobDoc(t, jobId))!;
    expect(job.status).toBe("queued");
    expect(job.leaseExpiresAt).toBeUndefined();
    expect(job.strandedLaps).toBeUndefined();
  });

  test("held does not stamp the window and asks for the re-check HELD_RETRY_MS out, only inside the window", async () => {
    const t = convexTest(schema, modules);
    const { w, run, jobId } = await claimedBase(t);
    const stamp = Date.now() - 60_000;
    await patchRun(t, run._id, { lastMovedAt: stamp });
    await dropPending(t);
    await settle(t, jobId, 1, { kind: "held" });
    expect((await runOf(t, w)).lastMovedAt).toBe(stamp);
    const pending = (await scheduledNamed(t, "setUpExecutor:pump")).filter((p) => p.state === "pending");
    expect(Math.min(...pending.map((p) => p.scheduledTime))).toBeGreaterThanOrEqual(Date.now() - 1_000 + HELD_RETRY_MS - 2_000);

    // Outside the window: no re-check is asked for (a kick restarts it).
    const t2 = convexTest(schema, modules);
    const second = await claimedBase(t2);
    await patchRun(t2, second.run._id, { lastMovedAt: Date.now() - HELD_WINDOW_MS - 1 });
    await dropPending(t2);
    const pumpsBefore = (await scheduledNamed(t2, "setUpExecutor:pump")).filter((p) => p.state === "pending");
    await settle(t2, second.jobId, 1, { kind: "held" });
    const pumpsAfter = (await scheduledNamed(t2, "setUpExecutor:pump")).filter((p) => p.state === "pending");
    expect(pumpsBefore).toHaveLength(0);
    expect(pumpsAfter).toHaveLength(0);
  });

  test("an actor refused fails the row with the fixed sentence, clears the actor and schedules nothing", async () => {
    const t = convexTest(schema, modules);
    const { w, run, jobId } = await claimedBase(t);
    // Drop the pending pump the claim left, so "no reschedule" is read off an empty queue.
    await t.run(async (ctx) => {
      for (const j of await ctx.db.system.query("_scheduled_functions").collect()) {
        if (j.state.kind === "pending") await ctx.scheduler.cancel(j._id);
      }
    });
    expect(await settle(t, jobId, 1, { kind: "actorRefused", observedActor: ADMIN.subject })).toEqual({ ok: true });
    const job = (await jobDoc(t, jobId))!;
    expect(job.status).toBe("failed");
    expect(job.failure).toBe(ACTOR_REFUSED_FAILURE);
    expect(ACTOR_REFUSED_FAILURE).toBe("The admin who started this build can no longer build. Press Retry.");
    const after = await runOf(t, w);
    expect(after.actorUserId).toBeUndefined();
    expect(after.actorCleared).toBe(true);
    expect(effectiveActorOf(after)).toBeNull();
    expect((await scheduledNamed(t, "setUpExecutor:pump")).filter((p) => p.state === "pending")).toHaveLength(0);
    // The pump does nothing for a run with no actor; Retry (a human) stamps one again.
    await pump(t, run._id);
    expect(await scheduledNamed(t, "setUpExecutor:work")).toHaveLength(1); // only the first claim's
  });

  test("a Retry that stamped another actor between the refusal and settle keeps that actor (compare-and-clear)", async () => {
    const t = convexTest(schema, modules);
    const { w, jobId } = await claimedBase(t);
    // The refusal was read for ADMIN; before settle ran, another admin pressed Retry and became the actor.
    await patchRun(t, (await runOf(t, w))._id, { actorUserId: OTHER_ADMIN.subject });
    expect(await settle(t, jobId, 1, { kind: "actorRefused", observedActor: ADMIN.subject })).toEqual({ ok: true });
    // The job still fails with the fixed sentence ...
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "failed", failure: ACTOR_REFUSED_FAILURE });
    // ... but the new actor is neither cleared nor tombstoned.
    const after = await runOf(t, w);
    expect(after.actorUserId).toBe(OTHER_ADMIN.subject);
    expect(after.actorCleared).toBeUndefined();
  });

  test("an observed actor of null (the run had none) clears nothing a Retry stamped since", async () => {
    const t = convexTest(schema, modules);
    const { w, jobId } = await claimedBase(t);
    await settle(t, jobId, 1, { kind: "actorRefused", observedActor: null });
    expect((await runOf(t, w)).actorUserId).toBe(ADMIN.subject);
  });

  test("stranded: laps 1 and 2 put the row back (pump asked later), the third fails it; a report resets the count", async () => {
    const t = convexTest(schema, modules);
    const { w, run, jobId } = await claimedBase(t);
    expect(await settle(t, jobId, 1, { kind: "stranded" })).toEqual({ ok: true });
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "queued", strandedLaps: 1 });
    await patchJob(t, jobId, { status: "building", leaseExpiresAt: Date.now() + LEASE_MS, attempts: 2 });
    await settle(t, jobId, 2, { kind: "stranded" });
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "queued", strandedLaps: 2 });
    await patchJob(t, jobId, { status: "building", leaseExpiresAt: Date.now() + LEASE_MS, attempts: 3 });
    await settle(t, jobId, 3, { kind: "stranded" });
    const job = (await jobDoc(t, jobId))!;
    expect(job.status).toBe("failed");
    expect(job.failure).toBe("This row stopped three times before it finished. Press Retry.");
    expect(job.strandedLaps).toBeUndefined();

    // A built report after one stranded lap clears the count.
    await patchJob(t, jobId, { status: "building", leaseExpiresAt: Date.now() + LEASE_MS, attempts: 4, strandedLaps: 1 });
    await settle(t, jobId, 4, { kind: "built" });
    expect((await jobDoc(t, jobId))!.strandedLaps).toBeUndefined();
    expect(w).toBeDefined();
    expect(run).toBeDefined();
  });

  test("a stale or missing claim changes nothing", async () => {
    const t = convexTest(schema, modules);
    const { jobId } = await claimedBase(t);
    expect(await settle(t, jobId, 9, { kind: "built" })).toEqual({ ok: false, reason: "stale" });
    expect(await settle(t, jobId, 9, { kind: "stranded" })).toEqual({ ok: false, reason: "stale" });
    await t.run(async (ctx) => ctx.db.delete(jobId));
    expect(await settle(t, jobId, 1, { kind: "actorRefused", observedActor: ADMIN.subject })).toEqual({ ok: false, reason: "gone" });
  });

  test("a renew never stamps the window", async () => {
    const t = convexTest(schema, modules);
    const { w, run, jobId } = await claimedBase(t);
    const stamp = Date.now() - 120_000;
    await patchRun(t, run._id, { lastMovedAt: stamp });
    expect(await t.mutation(internal.setUpExecutor.renewLease, { jobId, attempt: 1 })).toEqual({ ok: true });
    expect((await runOf(t, w)).lastMovedAt).toBe(stamp);
    expect(await t.mutation(internal.setUpExecutor.renewLease, { jobId, attempt: 7 })).toEqual({ ok: false });
  });
});

describe("the run's session: store, clear, detach, open work", () => {
  const store = (t: T, runId: Id<"setUpRuns">, s = SESSION) =>
    t.mutation(internal.setUpExecutor.sessionStore, { runId, ...s });

  test("store-if-absent: the first stores, a second is refused as present", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    expect(await store(t, run._id)).toEqual({ stored: true });
    expect(await store(t, run._id, { ...SESSION, sessionId: "sess_loser" })).toEqual({ stored: false, reason: "present" });
    expect((await t.run(async (ctx) => ctx.db.get(run._id)))!.executorSession).toEqual(SESSION);
  });

  test("store refuses a run that is gone and a session whose owner is not the effective actor", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    expect(await store(t, run._id, { ...SESSION, userId: OTHER_ADMIN.subject })).toEqual({ stored: false, reason: "actor" });
    await patchRun(t, run._id, { actorUserId: undefined, actorCleared: true });
    expect(await store(t, run._id)).toEqual({ stored: false, reason: "actor" });
    await t.run(async (ctx) => ctx.db.delete(run._id));
    expect(await store(t, run._id)).toEqual({ stored: false, reason: "gone" });
  });

  test("clear-if-equal: only the session it names", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    await store(t, run._id);
    expect(await t.mutation(internal.setUpExecutor.sessionClear, { runId: run._id, sessionId: "sess_other" })).toBe(false);
    expect((await t.run(async (ctx) => ctx.db.get(run._id)))!.executorSession).toBeDefined();
    expect(await t.mutation(internal.setUpExecutor.sessionClear, { runId: run._id, sessionId: SESSION.sessionId })).toBe(true);
    expect((await t.run(async (ctx) => ctx.db.get(run._id)))!.executorSession).toBeUndefined();
  });

  test("sessionBegin answers the effective actor and the stored session, and null for a missing run", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    await store(t, run._id);
    expect(await t.mutation(internal.setUpExecutor.sessionBegin, { runId: run._id })).toEqual({
      actor: ADMIN.subject,
      session: SESSION,
    });
    await t.run(async (ctx) => ctx.db.delete(run._id));
    expect(await t.mutation(internal.setUpExecutor.sessionBegin, { runId: run._id })).toBeNull();
  });

  describe("runHasOpenWork", () => {
    const openWork = (t: T, runId: Id<"setUpRuns">) =>
      t.run(async (ctx) => runHasOpenWork(ctx, (await ctx.db.get(runId))!, Date.now()));

    test("a building job with a live lease is open work; an expired one is not once the window is over", async () => {
      const t = convexTest(schema, modules);
      const { w, run } = await started(t);
      const jobs = await nameToJob(t, w);
      await patchRun(t, run._id, { lastMovedAt: Date.now() - HELD_WINDOW_MS - 1 });
      expect(await openWork(t, run._id)).toBe(false);
      await patchJob(t, jobs.Base, { status: "building", leaseExpiresAt: Date.now() + 1_000 });
      expect(await openWork(t, run._id)).toBe(true);
      await patchJob(t, jobs.Base, { status: "building", leaseExpiresAt: Date.now() - 1 });
      expect(await openWork(t, run._id)).toBe(false);
    });

    test("a queued job is open work inside the 10-minute window and idle past it", async () => {
      const t = convexTest(schema, modules);
      const { run } = await started(t);
      await patchRun(t, run._id, { lastMovedAt: Date.now() });
      expect(await openWork(t, run._id)).toBe(true);
      await patchRun(t, run._id, { lastMovedAt: Date.now() - HELD_WINDOW_MS - 1 });
      expect(await openWork(t, run._id)).toBe(false);
    });

    test("a live fetch driver lease is open work", async () => {
      const t = convexTest(schema, modules);
      const { run } = await started(t);
      await patchRun(t, run._id, { lastMovedAt: 0, fetchDriverLeaseUntil: Date.now() + 5_000 });
      expect(await openWork(t, run._id)).toBe(true);
      await patchRun(t, run._id, { fetchDriverLeaseUntil: Date.now() - 1 });
      expect(await openWork(t, run._id)).toBe(false);
    });
  });

  describe("detach", () => {
    const detach = (t: T, runId: Id<"setUpRuns">) =>
      t.mutation(internal.setUpExecutor.sessionDetachIfIdle, { runId });

    test("with open work nothing is detached; idle, it is cleared and handed back to be revoked", async () => {
      const t = convexTest(schema, modules);
      const { run } = await started(t);
      await store(t, run._id);
      expect(await detach(t, run._id)).toEqual({ session: null });
      expect((await t.run(async (ctx) => ctx.db.get(run._id)))!.executorSession).toEqual(SESSION);
      await patchRun(t, run._id, { lastMovedAt: Date.now() - HELD_WINDOW_MS - 1 });
      expect(await detach(t, run._id)).toEqual({ session: SESSION });
      expect((await t.run(async (ctx) => ctx.db.get(run._id)))!.executorSession).toBeUndefined();
      // Detaching again finds nothing to hand back.
      expect(await detach(t, run._id)).toEqual({ session: null });
    });

    test("a worker that resumes after the detach finds none stored and may store its own", async () => {
      const t = convexTest(schema, modules);
      const { run } = await started(t);
      await store(t, run._id);
      await patchRun(t, run._id, { lastMovedAt: 0 });
      await detach(t, run._id);
      expect((await t.mutation(internal.setUpExecutor.sessionBegin, { runId: run._id }))!.session).toBeNull();
      expect(await store(t, run._id, { ...SESSION, sessionId: "sess_resumed" })).toEqual({ stored: true });
    });

    test("a session older than Clerk's own 7 days is dropped outright, with nothing to revoke", async () => {
      const t = convexTest(schema, modules);
      const { run } = await started(t);
      await store(t, run._id, { ...SESSION, createdAt: Date.now() - EXECUTOR_SESSION_MAX_AGE_MS - 1 });
      // Open work does not keep a dead session.
      expect(await detach(t, run._id)).toEqual({ session: null });
      expect((await t.run(async (ctx) => ctx.db.get(run._id)))!.executorSession).toBeUndefined();
    });
  });
});

describe("the two delete doors keep a run that holds a session", () => {
  test("purgeSet (the idle purge's door) keeps the run and its jobs, asks again in an hour, and deletes once the session is gone", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    await t.mutation(internal.setUpExecutor.sessionStore, { runId: run._id, ...SESSION });

    await t.mutation(internal.marketplaceFetchCache.purgeSet, { setId: w.set });
    expect(await t.run(async (ctx) => ctx.db.get(run._id))).not.toBeNull();
    expect((await t.run(async (ctx) => ctx.db.query("setUpJobs").collect())).length).toBeGreaterThan(0);
    const again = (await scheduledNamed(t, "marketplaceFetchCache:purgeSet")).filter((p) => p.state === "pending");
    expect(again.length).toBeGreaterThanOrEqual(1);

    await t.mutation(internal.setUpExecutor.sessionClear, { runId: run._id, sessionId: SESSION.sessionId });
    await t.mutation(internal.marketplaceFetchCache.purgeSet, { setId: w.set });
    expect(await t.run(async (ctx) => ctx.db.get(run._id))).toBeNull();
  });

  test("the idle check reaches that door: an idle run holding a session survives it", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    await t.mutation(internal.setUpExecutor.sessionStore, { runId: run._id, ...SESSION });
    await patchRun(t, run._id, { lastActivityAt: Date.now() - IDLE_PURGE_MS - 1 });
    await t.mutation(internal.marketplaceFetchCache.idleCheck, { runId: run._id });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1_000));
    expect(await t.run(async (ctx) => ctx.db.get(run._id))).not.toBeNull();
    expect(w).toBeDefined();
  });

  test("a deleted set's sweep (sweepSetUpStateForDeletedRow) deletes the jobs and keeps a session-holding run", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    await t.mutation(internal.setUpExecutor.sessionStore, { runId: run._id, ...SESSION });
    const { sweepSetUpStateForDeletedRow } = await import("./setUp");
    await t.run(async (ctx) => {
      const set = (await ctx.db.get(w.set))!;
      await sweepSetUpStateForDeletedRow(ctx, set, 5_000);
    });
    expect((await t.run(async (ctx) => ctx.db.query("setUpJobs").collect())).length).toBe(0);
    expect(await t.run(async (ctx) => ctx.db.get(run._id))).not.toBeNull();

    // Without a session the same sweep deletes the run, as before.
    const t2 = convexTest(schema, modules);
    const second = await started(t2);
    await t2.run(async (ctx) => {
      const set = (await ctx.db.get(second.w.set))!;
      await sweepSetUpStateForDeletedRow(ctx, set, 5_000);
    });
    expect(await t2.run(async (ctx) => ctx.db.get(second.run._id))).toBeNull();
  });
});

describe("isActorRefusalText: requireAdmin's own texts, anchored (N-2)", () => {
  test.each([
    "Not authenticated",
    "Admin access required",
    "Error: Not authenticated",
    "Error: Admin access required",
    "Uncaught Error: Admin access required",
    "[Request ID: 9f8e7d6c] Server Error\nUncaught Error: Not authenticated\n    at requireAdmin (../convex/auth.ts:49:12)",
    "Not authenticated\n    at requireAdmin (../convex/auth.ts:49:12)",
    // The build's own line prefixes (leafBuild's `commitFailedLine`, sentences.ts's `failedText`).
    "Commit failed: Admin access required",
    "Error: Commit failed: Not authenticated",
    "Failed — Admin access required",
    "Failed — [Request ID: x] Server Error\nUncaught Error: Not authenticated\n    at requireAdmin (../convex/auth.ts:49:12)",
  ])("is the actor's refusal: %j", (text) => {
    expect(isActorRefusalText(text)).toBe(true);
  });

  test.each([
    "BuySportsCards says Not authenticated with the marketplace",
    "Error: seller page said Admin access required to continue",
    "Not authenticated, retry later",
    "Error: fetch failed: Not authenticated (401)",
    "Admin access required for that page",
    "Commit failed: seller said Not authenticated",
    "Failed — Admin access required for that page",
    "[Request ID: x] Server Error",
    "Something else",
    "",
  ])("is not the actor's refusal: %j", (text) => {
    expect(isActorRefusalText(text)).toBe(false);
  });
});

describe("sweepSessions: every end state", () => {
  type Call = { method: string; url: string };
  function clerk(handler: (c: Call) => Response) {
    const calls: Call[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const call = { method: init?.method ?? "GET", url: String(input) };
      calls.push(call);
      return handler(call);
    });
    return calls;
  }
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const active = (userId = ADMIN.subject) => json(200, { id: SESSION.sessionId, user_id: userId, status: "active" });
  const sweep = (t: T) => t.action(internal.setUpExecutor.sweepSessions, {});
  const stored = (t: T, runId: Id<"setUpRuns">) =>
    t.run(async (ctx) => (await ctx.db.get(runId))?.executorSession ?? null);

  beforeEach(() => {
    process.env.CLERK_SECRET_KEY = "sk_test_sweep_not_a_secret";
    process.env.CLERK_FRONTEND_API_URL = "https://clerk.neonbinder.test";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.CLERK_FRONTEND_API_URL;
  });

  /** An idle run (past the window, nothing building) that holds SESSION. */
  async function idleHolding(t: T, patch: Partial<Doc<"setUpRuns">> = {}) {
    const { w, run } = await started(t);
    await t.mutation(internal.setUpExecutor.sessionStore, { runId: run._id, ...SESSION });
    await patchRun(t, run._id, { lastMovedAt: Date.now() - HELD_WINDOW_MS - 1, ...patch });
    return { w, run };
  }
  const purges = async (t: T) =>
    (await scheduledNamed(t, "marketplaceFetchCache:purgeSet")).filter((p) => p.state === "pending");

  test("revoked: the session is detached first, revoked by its exact id, and a live set's run stays", async () => {
    const t = convexTest(schema, modules);
    const { run } = await idleHolding(t);
    const calls = clerk((c) => (c.method === "GET" ? active() : json(200, {})));
    await sweep(t);
    expect(calls.filter((c) => /revoke$/.test(c.url)).map((c) => c.url.replace(/^https:\/\/[^/]+/, ""))).toEqual([
      `/v1/sessions/${SESSION.sessionId}/revoke`,
    ]);
    expect(await stored(t, run._id)).toBeNull();
    expect(await t.run(async (ctx) => ctx.db.get(run._id))).not.toBeNull();
    expect(await purges(t)).toHaveLength(0);
  });

  test("Clerk 404 and someone-else's-session: forgotten, never revoked", async () => {
    for (const answer of [() => json(404, {}), () => active("user_2someoneelse")]) {
      const t = convexTest(schema, modules);
      const { run } = await idleHolding(t);
      const calls = clerk(answer);
      await sweep(t);
      expect(calls.some((c) => /revoke$/.test(c.url))).toBe(false);
      expect(await stored(t, run._id)).toBeNull();
    }
  });

  test("Clerk 5xx: the session is put back, so the next hour tries again", async () => {
    const t = convexTest(schema, modules);
    const { run } = await idleHolding(t);
    clerk((c) => (c.method === "GET" ? active() : json(503, {})));
    await sweep(t);
    expect(await stored(t, run._id)).toMatchObject({ sessionId: SESSION.sessionId });
    // The retry succeeds once Clerk answers.
    clerk((c) => (c.method === "GET" ? active() : json(200, {})));
    await sweep(t);
    expect(await stored(t, run._id)).toBeNull();
  });

  test("a session past Clerk's own 7 days is dropped with no Clerk call", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    await t.mutation(internal.setUpExecutor.sessionStore, {
      runId: run._id,
      ...SESSION,
      createdAt: Date.now() - EXECUTOR_SESSION_MAX_AGE_MS - 1,
    });
    const calls = clerk(() => json(500, {}));
    await sweep(t);
    expect(calls).toHaveLength(0);
    expect(await stored(t, run._id)).toBeNull();
  });

  test("a run with open work keeps its session and Clerk is never asked", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    await t.mutation(internal.setUpExecutor.sessionStore, { runId: run._id, ...SESSION });
    const calls = clerk(() => json(500, {}));
    await sweep(t);
    expect(calls).toHaveLength(0);
    expect(await stored(t, run._id)).not.toBeNull();
  });

  test("a deleted set's run is handed to purgeSet once its session is gone, and deleted by it", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await idleHolding(t);
    // The set row is deleted; the delete door kept the run because it holds a session.
    await t.run(async (ctx) => ctx.db.delete(w.set));
    clerk((c) => (c.method === "GET" ? active() : json(200, {})));
    await sweep(t);
    expect(await purges(t)).toEqual([expect.objectContaining({ args: [{ setId: w.set }] })]);
    await t.mutation(internal.marketplaceFetchCache.purgeSet, { setId: w.set });
    expect(await t.run(async (ctx) => ctx.db.get(run._id))).toBeNull();
  });

  test("a long-idle set's run is handed to purgeSet after the session is gone; a fresh one is not", async () => {
    const t = convexTest(schema, modules);
    await idleHolding(t, { lastActivityAt: Date.now() - IDLE_PURGE_MS - 1 });
    clerk((c) => (c.method === "GET" ? active() : json(200, {})));
    await sweep(t);
    expect(await purges(t)).toHaveLength(1);
  });

  test("the sweep's index finds exactly the runs that hold a session", async () => {
    const t = convexTest(schema, modules);
    const a = await idleHolding(t);
    const b = await started(t); // a second set's run, no session: another world
    const page = await t.query(internal.setUpExecutor.runsHoldingSessions, {});
    expect(page).toEqual({ runIds: [a.run._id], next: null });
    expect(page.runIds).not.toContain(b.run._id);
  });

  test("the sweep pages across every run holding a session, not the first page only (N-1)", async () => {
    const t = convexTest(schema, modules);
    // Three runs, each its own set and its own session id; a page of one never reaches the 2nd and 3rd.
    const runs = [];
    for (let i = 0; i < 3; i++) {
      const { run } = await started(t);
      await t.mutation(internal.setUpExecutor.sessionStore, {
        runId: run._id,
        sessionId: `sess_page${i}`,
        userId: ADMIN.subject,
        createdAt: Date.now(),
      });
      await patchRun(t, run._id, { lastMovedAt: Date.now() - HELD_WINDOW_MS - 1 });
      runs.push(run);
    }
    // The query walks the index in session order, one page at a time.
    const seen: string[] = [];
    let after: string | undefined;
    for (let guard = 0; guard < 5; guard++) {
      const page = await t.query(internal.setUpExecutor.runsHoldingSessions, { limit: 1, ...(after ? { after } : {}) });
      seen.push(...page.runIds);
      if (page.next === null) break;
      after = page.next;
    }
    expect(seen.sort()).toEqual(runs.map((r) => r._id).sort());
    // And the action releases all three with a page size of one.
    clerk((c) => (c.method === "GET" ? json(200, { id: "x", user_id: ADMIN.subject, status: "active" }) : json(200, {})));
    await t.action(internal.setUpExecutor.sweepSessions, { pageSize: 1 });
    for (const run of runs) expect(await stored(t, run._id)).toBeNull();
  });

  test("one run's failure does not stop the rest", async () => {
    const t = convexTest(schema, modules);
    const first = await idleHolding(t);
    const second = await idleHolding(t);
    let n = 0;
    clerk((c) => {
      if (c.method === "GET" && n++ === 0) throw new Error("boom");
      return c.method === "GET" ? active() : json(200, {});
    });
    await sweep(t);
    const left = [await stored(t, first.run._id), await stored(t, second.run._id)];
    expect(left.filter((x) => x === null).length).toBeGreaterThanOrEqual(1);
  });
});

describe("work: the action's exits that need no build", () => {
  const work = (t: T, jobId: Id<"setUpJobs">, attempt: number) =>
    t.action(internal.setUpExecutor.work, { jobId, attempt });
  async function claimedBase(t: T) {
    const { w, run } = await started(t);
    await pump(t, run._id);
    const jobs = await nameToJob(t, w);
    return { w, run, jobId: jobs.Base };
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.CLERK_FRONTEND_API_URL;
  });

  test("a stale claim does nothing (the job is not building at that attempt)", async () => {
    const t = convexTest(schema, modules);
    const { jobId, w } = await claimedBase(t);
    await work(t, jobId, 9);
    expect((await statusOf(t, w)).Base).toBe("building");
  });

  test("the kill switch mid-flight puts the job back, uncounted", async () => {
    const t = convexTest(schema, modules);
    const { jobId } = await claimedBase(t);
    process.env.SET_UP_EXECUTOR_PAUSED = "1";
    await work(t, jobId, 1);
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "queued" });
    expect((await jobDoc(t, jobId))!.strandedLaps).toBeUndefined();
  });

  test("no Clerk configured is a stranded lap, never a failure", async () => {
    const t = convexTest(schema, modules);
    const { jobId } = await claimedBase(t);
    await work(t, jobId, 1);
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "queued", strandedLaps: 1 });
  });

  test("an actor Clerk no longer lets build fails the row with the fixed sentence and clears the actor", async () => {
    const t = convexTest(schema, modules);
    const { w, run, jobId } = await claimedBase(t);
    // A Clerk-shaped subject, so the role read is what refuses (the test identities are not Clerk ids).
    await patchRun(t, run._id, { actorUserId: "user_2neo940exec" });
    process.env.CLERK_SECRET_KEY = "sk_test_work_not_a_secret";
    process.env.CLERK_FRONTEND_API_URL = "https://clerk.neonbinder.test";
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(input)}`);
      return new Response(JSON.stringify({ id: ADMIN.subject, public_metadata: { role: "user" } }), { status: 200 });
    });
    await work(t, jobId, 1);
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "failed", failure: ACTOR_REFUSED_FAILURE });
    const after = await runOf(t, w);
    expect(after.actorUserId).toBeUndefined();
    expect(after.actorCleared).toBe(true);
    // Only the role read: nothing was created or minted for the demoted account.
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/GET .*\/v1\/users\//);
  });

  test("a legacy run is read through the same Clerk check, not trusted", async () => {
    const t = convexTest(schema, modules);
    const { run, jobId } = await claimedBase(t);
    await t.run(async (ctx) =>
      ctx.db.replace(run._id, {
        setId: run.setId,
        startedByUserId: "user_2neo940legacy",
        startedAt: run.startedAt,
        lastActivityAt: Date.now(),
      }),
    );
    process.env.CLERK_SECRET_KEY = "sk_test_work_not_a_secret";
    process.env.CLERK_FRONTEND_API_URL = "https://clerk.neonbinder.test";
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      asked.push(String(input));
      return new Response("{}", { status: 404 });
    });
    await work(t, jobId, 1);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("/v1/users/user_2neo940legacy");
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "failed", failure: ACTOR_REFUSED_FAILURE });
  });
});

describe("the browser runner's remaining picks and reports, on the server (NEO-940 P1-D)", () => {
  test("a skipped job is never claimed, and a parallel whose source was skipped never starts", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    const jobs = await nameToJob(t, w);
    await patchJob(t, jobs.Base, { status: "built" });
    await patchJob(t, jobs.Aces, { status: "skipped" });
    await patchJob(t, jobs["Silver Wave"], { status: "skipped" });
    await pump(t, run._id);
    // Zeds (a checklist row) and Bronze Wave (off the built Base) start; Gold waits on the skipped Aces.
    expect(await statusOf(t, w)).toMatchObject({
      Aces: "skipped",
      "Silver Wave": "skipped",
      Zeds: "building",
      Gold: "queued",
    });
  });

  test("a failed outcome is stored as the leaf said it, unchanged", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    await pump(t, run._id);
    const jobs = await nameToJob(t, w);
    const settled = await t.mutation(internal.setUpExecutor.settle, {
      jobId: jobs.Base,
      attempt: 1,
      outcome: { kind: "failed", failure: "Blocked — this set has no Base yet" },
    });
    expect(settled).toEqual({ ok: true });
    expect(await jobDoc(t, jobs.Base)).toMatchObject({ status: "failed", failure: "Blocked — this set has no Base yet" });
  });
});

describe("no executor session leaves the server", () => {
  test("no public return carries executorSession, actorUserId or a session id", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    await t.mutation(internal.setUpExecutor.sessionStore, { runId: run._id, ...SESSION });
    const seen = JSON.stringify([
      await asAdmin(t).query(api.setUp.jobs, { setId: w.set }),
      await asAdmin(t).query(api.setUp.eligibility, { setId: w.set }),
      await asAdmin(t).mutation(api.setUp.kick, { setId: w.set }),
      await asAdmin(t).mutation(api.setUp.go, { setId: w.set }),
    ]);
    expect(seen).not.toContain(SESSION.sessionId);
    expect(seen).not.toContain("executorSession");
    expect(seen).not.toContain("actorUserId");
  });
});
