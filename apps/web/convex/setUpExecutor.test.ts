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
import { LEASE_MS } from "./setUp";
import { RETIRING_CAP, SWEEP_BUDGET_MS } from "./executorSessions";
import { isActorRefusalText } from "./setUpExecutor";
import {
  ACTOR_REFUSED_FAILURE,
  EXECUTOR_SESSION_MAX_AGE_MS,
  HELD_RETRY_MS,
  HELD_WINDOW_MS,
  STRANDED_FAILURE,
  effectiveActorOf,
} from "./lib/setUpRunState";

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

  test("waiting (Clerk said wait): the row goes back uncounted at Retry-After or later, and the pump will not claim it sooner", async () => {
    const t = convexTest(schema, modules);
    const { run, jobId } = await claimedBase(t);
    await dropPending(t);
    const at = Date.now();
    expect(await settle(t, jobId, 1, { kind: "waiting", retryAfterMs: 20_000 })).toEqual({ ok: true });
    const job = (await jobDoc(t, jobId))!;
    expect(job).toMatchObject({ status: "queued", clerkWait: { count: 1 } });
    expect(job.strandedLaps).toBeUndefined();
    expect(job.clerkWait!.until - at).toBeGreaterThanOrEqual(20_000);
    const pending = (await scheduledNamed(t, "setUpExecutor:pump")).filter((p) => p.state === "pending");
    expect(Math.min(...pending.map((p) => p.scheduledTime)) - at).toBeGreaterThanOrEqual(19_000);

    // A pump before its time leaves it queued (no claim, no attempt bump), and keeps a wake for it.
    await pump(t, run._id);
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "queued", attempts: 1 });
    // At its time it is claimed again (the others the first pump claimed are put back, off the throttle).
    for (const other of (await t.run(async (ctx) => ctx.db.query("setUpJobs").collect())).filter((j) => j._id !== jobId)) {
      await patchJob(t, other._id, { status: "queued", leaseExpiresAt: undefined });
    }
    await patchJob(t, jobId, { clerkWait: { since: at, count: 1, until: Date.now() - 1 } });
    await pump(t, run._id);
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "building", attempts: 2 });
  });

  test("waits do not count toward the third lap inside the 10-minute budget; past it the existing give-up applies", async () => {
    const t = convexTest(schema, modules);
    const { jobId } = await claimedBase(t);
    for (let attempt = 1; attempt <= 6; attempt++) {
      await patchJob(t, jobId, { status: "building", leaseExpiresAt: Date.now() + LEASE_MS, attempts: attempt });
      await settle(t, jobId, attempt, { kind: "waiting", retryAfterMs: 0 });
      expect(await jobDoc(t, jobId)).toMatchObject({ status: "queued", clerkWait: { count: attempt } });
      expect((await jobDoc(t, jobId))!.strandedLaps).toBeUndefined();
    }
    // Ten minutes after the first wait: a wait now counts as a stranded lap, and the third fails the row.
    const aged = (await jobDoc(t, jobId))!.clerkWait!;
    for (let lap = 1; lap <= 3; lap++) {
      await patchJob(t, jobId, {
        status: "building",
        leaseExpiresAt: Date.now() + LEASE_MS,
        attempts: 10 + lap,
        clerkWait: { ...aged, since: Date.now() - 10 * 60 * 1000 - 1 },
      });
      await settle(t, jobId, 10 + lap, { kind: "waiting", retryAfterMs: 0 });
      if (lap < 3) expect(await jobDoc(t, jobId)).toMatchObject({ status: "queued", strandedLaps: lap });
    }
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "failed", failure: STRANDED_FAILURE });
    // A report clears the wait with the count.
    expect((await jobDoc(t, jobId))!.clerkWait).toBeUndefined();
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

describe("the actor's session (executorSessions.ts): one row per admin, single-flight creation", () => {
  const claim = (t: T, runId: Id<"setUpRuns">, userId = ADMIN.subject) =>
    t.mutation(internal.executorSessions.claim, { runId, userId });
  const rows = (t: T) => t.run(async (ctx) => ctx.db.query("executorActorSessions").collect());
  /** The claim token the row carries now (a creator's proof it holds the claim); 0 when none. */
  const tokenOf = async (t: T) => (await rows(t))[0]?.creatingUntil ?? 0;
  /** Stores under the claim the row carries now, unless the test names another. */
  const store = async (t: T, runId: Id<"setUpRuns">, over: Record<string, unknown> = {}) =>
    t.mutation(internal.executorSessions.store, {
      runId,
      ...SESSION,
      replacing: null,
      claim: await tokenOf(t),
      ...over,
    } as never);
  const tokenOfResult = (result: { kind: string; token?: number }) => {
    expect(result.kind).toBe("create");
    return result.token!;
  };
  const create = (replacing: string | null) => ({ kind: "create", replacing, token: expect.any(Number) });

  test("the first claim creates and holds the claim; a second waits; store keeps it; then it is `have`", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    expect(await claim(t, run._id)).toEqual(create(null));
    expect(await claim(t, run._id)).toMatchObject({ kind: "wait" });
    expect(await store(t, run._id)).toEqual({ stored: true, replaced: null });
    expect(await claim(t, run._id)).toEqual({ kind: "have", sessionId: SESSION.sessionId, createdAt: SESSION.createdAt });
    // One row, with the session and no claim left on it.
    expect(await rows(t)).toEqual([
      expect.objectContaining({ userId: ADMIN.subject, sessionId: SESSION.sessionId }),
    ]);
    expect((await rows(t))[0].creatingUntil).toBeUndefined();
  });

  test("the claim is the actor's: a run whose effective actor is someone else, or gone, gets nothing", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    expect(await claim(t, run._id, OTHER_ADMIN.subject)).toEqual({ kind: "actor" });
    await t.run(async (ctx) => ctx.db.delete(run._id));
    expect(await claim(t, run._id)).toEqual({ kind: "gone" });
    expect(await rows(t)).toEqual([]);
  });

  test("store-if-absent: a second store has no claim left (detached), a store against another session is present, and a store for a run that moved on is refused", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    await claim(t, run._id);
    const token = await tokenOf(t);
    expect(await store(t, run._id)).toEqual({ stored: true, replaced: null });
    expect(await store(t, run._id, { sessionId: "sess_loser", claim: token })).toEqual({ stored: false, reason: "detached" });
    // A caller whose claim is current but who replaces the wrong session is refused as present.
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("executorActorSessions").first())!;
      await ctx.db.patch(row._id, { creatingUntil: Date.now() + 30_000 });
    });
    expect(await store(t, run._id, { sessionId: "sess_loser" })).toEqual({ stored: false, reason: "present" });
    expect(await store(t, run._id, { userId: OTHER_ADMIN.subject })).toEqual({ stored: false, reason: "actor" });
    await t.run(async (ctx) => ctx.db.delete(run._id));
    expect(await store(t, run._id)).toEqual({ stored: false, reason: "gone" });
    expect((await rows(t))[0].sessionId).toBe(SESSION.sessionId);
  });

  test("a creator that died (its claim ran out) is taken over; a live claim is waited for", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    await claim(t, run._id);
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("executorActorSessions").first())!;
      await ctx.db.patch(row._id, { creatingUntil: Date.now() - 1 });
    });
    expect(await claim(t, run._id)).toEqual(create(null));
    expect(await rows(t)).toHaveLength(1);
  });

  test("release gives a claim back: a sessionless row goes, a session row keeps its session", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    const first = await claim(t, run._id);
    await t.mutation(internal.executorSessions.release, { userId: ADMIN.subject, replacing: null, claim: tokenOfResult(first) });
    expect(await rows(t)).toEqual([]);
    await claim(t, run._id);
    await store(t, run._id);
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("executorActorSessions").first())!;
      await ctx.db.patch(row._id, { createdAt: Date.now() - EXECUTOR_SESSION_MAX_AGE_MS - 1 });
    });
    const rotating = await claim(t, run._id);
    expect(rotating).toEqual(create(SESSION.sessionId));
    await t.mutation(internal.executorSessions.release, {
      userId: ADMIN.subject,
      replacing: SESSION.sessionId,
      claim: tokenOfResult(rotating),
    });
    expect(await rows(t)).toEqual([expect.objectContaining({ sessionId: SESSION.sessionId })]);
    expect((await rows(t))[0].creatingUntil).toBeUndefined();
  });

  test("ABA: a worker whose row was detached and re-claimed by another stores nothing and cannot end the other's claim", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    const realNow = Date.now.bind(Date);
    let skew = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + skew);
    try {
      const stale = await claim(t, run._id);
      const staleToken = tokenOfResult(stale);
      // A refusal or the sweep removes the row; a second worker claims it afresh a moment later.
      await t.mutation(internal.executorSessions.detach, { userId: ADMIN.subject });
      expect(await rows(t)).toEqual([]);
      skew += 5;
      const fresh = await claim(t, run._id);
      const freshToken = tokenOfResult(fresh);
      expect(freshToken).not.toBe(staleToken);
      // The first worker's create finishes late: nothing is stored under the second's claim ...
      expect(await store(t, run._id, { sessionId: "sess_stale", claim: staleToken })).toEqual({
        stored: false,
        reason: "detached",
      });
      // ... and its release does not end the second worker's claim.
      await t.mutation(internal.executorSessions.release, { userId: ADMIN.subject, replacing: null, claim: staleToken });
      expect(await rows(t)).toEqual([expect.objectContaining({ creatingUntil: freshToken })]);
      expect((await rows(t))[0].sessionId).toBeUndefined();
      // The second worker's own store and release are the ones that count.
      expect(await store(t, run._id, { claim: freshToken })).toEqual({ stored: true, replaced: null });
    } finally {
      clock.mockRestore();
    }
  });

  test("a full retiring list: claim waits (no create, nothing taken) until the sweep drains it, and a live session is still handed out", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    const entries = Array.from({ length: RETIRING_CAP }, (_, i) => ({ sessionId: `sess_ret${i}`, since: i + 1 }));
    await t.run(async (ctx) =>
      ctx.db.insert("executorActorSessions", {
        userId: ADMIN.subject,
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
        retiring: entries,
      }),
    );
    expect(await claim(t, run._id)).toEqual({ kind: "wait", retryAfterMs: 1000, retiringFull: true });
    // Nothing was claimed by that.
    expect((await rows(t))[0].creatingUntil).toBeUndefined();
    // Draining one lets the claim create again.
    await t.mutation(internal.executorSessions.retired, { userId: ADMIN.subject, sessionId: "sess_ret0" });
    expect(await claim(t, run._id)).toEqual(create(null));
    // A session already stored is handed out whatever the list holds: the cap only stops NEW sessions.
    await store(t, run._id);
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("executorActorSessions").first())!;
      await ctx.db.patch(row._id, { retiring: entries });
    });
    expect(await claim(t, run._id)).toMatchObject({ kind: "have", sessionId: SESSION.sessionId });
  });

  test("retired on a session the row does not list, or with no row, changes nothing; retire into a row with a session and no claim only adds to the list", async () => {
    const t = convexTest(schema, modules);
    expect(await t.mutation(internal.executorSessions.retired, { userId: ADMIN.subject, sessionId: "sess_unknown" })).toBeNull();
    expect(await rows(t)).toEqual([]);
    await t.run(async (ctx) =>
      ctx.db.insert("executorActorSessions", {
        userId: ADMIN.subject,
        sessionId: SESSION.sessionId,
        createdAt: SESSION.createdAt,
        lastUsedAt: SESSION.createdAt,
        retiring: [{ sessionId: "sess_ret0", since: 1 }],
      }),
    );
    const before = await rows(t);
    await t.mutation(internal.executorSessions.retired, { userId: ADMIN.subject, sessionId: "sess_unknown" });
    expect(await rows(t)).toEqual(before);
    await t.mutation(internal.executorSessions.retire, { userId: ADMIN.subject, sessionId: "sess_ret1" });
    const [row] = await rows(t);
    expect(row.sessionId).toBe(SESSION.sessionId);
    expect(row.creatingUntil).toBeUndefined();
    expect(row.retiring?.map((e) => e.sessionId)).toEqual(["sess_ret0", "sess_ret1"]);
  });

  test("after 24 hours the next claim rotates: it replaces the old session and hands it back to be revoked; others wait meanwhile", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    await claim(t, run._id);
    await store(t, run._id);
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("executorActorSessions").first())!;
      await ctx.db.patch(row._id, { createdAt: Date.now() - EXECUTOR_SESSION_MAX_AGE_MS - 1 });
    });
    expect(await claim(t, run._id)).toEqual(create(SESSION.sessionId));
    expect(await claim(t, run._id)).toMatchObject({ kind: "wait" });
    // A loser that stored against the wrong session is refused; the rotator's store goes through.
    expect(await store(t, run._id, { sessionId: "sess_loser", replacing: null })).toEqual({ stored: false, reason: "present" });
    expect(await store(t, run._id, { sessionId: "sess_rotated", replacing: SESSION.sessionId })).toEqual({
      stored: true,
      replaced: SESSION.sessionId,
    });
    expect(await claim(t, run._id)).toMatchObject({ kind: "have", sessionId: "sess_rotated" });
  });

  test("one session per actor across runs: a second run of the same admin uses the stored one; another admin has his own", async () => {
    const t = convexTest(schema, modules);
    const first = await started(t);
    const second = await started(t);
    await claim(t, first.run._id);
    await store(t, first.run._id);
    expect(await claim(t, second.run._id)).toMatchObject({ kind: "have", sessionId: SESSION.sessionId });
    await patchRun(t, second.run._id, { actorUserId: OTHER_ADMIN.subject });
    expect(await claim(t, second.run._id, OTHER_ADMIN.subject)).toEqual(create(null));
    expect(await rows(t)).toHaveLength(2);
  });

  test("detach is compare-and-delete when it names a session, and restore puts one back only if none is stored", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    await claim(t, run._id);
    await store(t, run._id);
    expect(await t.mutation(internal.executorSessions.detach, { userId: ADMIN.subject, sessionId: "sess_other" })).toEqual({
      session: null,
    });
    expect(await rows(t)).toHaveLength(1);
    expect(await t.mutation(internal.executorSessions.detach, { userId: ADMIN.subject, sessionId: SESSION.sessionId })).toEqual({
      session: { sessionId: SESSION.sessionId, createdAt: SESSION.createdAt },
    });
    expect(await rows(t)).toEqual([]);
    const back = { userId: ADMIN.subject, sessionId: SESSION.sessionId, createdAt: SESSION.createdAt };
    expect(await t.mutation(internal.executorSessions.restore, back)).toBe(true);
    expect(await t.mutation(internal.executorSessions.restore, { ...back, sessionId: "sess_late" })).toBe(false);
    expect((await rows(t))[0].sessionId).toBe(SESSION.sessionId);
  });

  test("sessionBegin answers the effective actor, and null for a missing run", async () => {
    const t = convexTest(schema, modules);
    const { run } = await started(t);
    expect(await t.mutation(internal.setUpExecutor.sessionBegin, { runId: run._id })).toEqual({ actor: ADMIN.subject });
    await t.run(async (ctx) => ctx.db.delete(run._id));
    expect(await t.mutation(internal.setUpExecutor.sessionBegin, { runId: run._id })).toBeNull();
  });
});

describe("the delete doors no longer wait on a session: the session is the admin's, not the run's", () => {
  test("a deleted set's sweep deletes the jobs and the run, and purgeSet deletes both", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    const made = await t.mutation(internal.executorSessions.claim, { runId: run._id, userId: ADMIN.subject });
    await t.mutation(internal.executorSessions.store, {
      runId: run._id,
      ...SESSION,
      replacing: null,
      claim: made.kind === "create" ? made.token : 0,
    });
    const { sweepSetUpStateForDeletedRow } = await import("./setUp");
    await t.run(async (ctx) => {
      const set = (await ctx.db.get(w.set))!;
      await sweepSetUpStateForDeletedRow(ctx, set, 5_000);
    });
    expect((await t.run(async (ctx) => ctx.db.query("setUpJobs").collect())).length).toBe(0);
    expect(await t.run(async (ctx) => ctx.db.get(run._id))).toBeNull();
    // The admin's session is not the run's: it stays for the admin's next run.
    expect(await t.run(async (ctx) => ctx.db.query("executorActorSessions").collect())).toHaveLength(1);

    const t2 = convexTest(schema, modules);
    const second = await started(t2);
    await t2.mutation(internal.marketplaceFetchCache.purgeSet, { setId: second.w.set });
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

describe("sweepSessions: aged sessions and sessions of users who are no longer admins", () => {
  type Call = { method: string; url: string };
  const USER = "user_2neo940sweep";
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
  const adminUser = () => json(200, { id: USER, public_metadata: { role: "admin" } });
  const plainUser = () => json(200, { id: USER, public_metadata: { role: "user" } });
  const active = (userId = USER) => json(200, { id: "sess_x", user_id: userId, status: "active" });
  /** A Clerk that answers the user read, the session read and the revoke. */
  const happy = (user: () => Response = adminUser) => (c: Call) =>
    /\/users\//.test(c.url) ? user() : c.method === "GET" ? active() : json(200, {});
  const sweep = (t: T) => t.action(internal.executorSessions.sweepSessions, {});
  const insertRow = (t: T, over: Record<string, unknown> = {}) =>
    t.run(async (ctx) =>
      ctx.db.insert("executorActorSessions", {
        userId: USER,
        sessionId: "sess_sweep1",
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
        ...over,
      } as never),
    );
  const rows = (t: T) => t.run(async (ctx) => ctx.db.query("executorActorSessions").collect());
  const revokes = (calls: Call[]) =>
    calls.filter((c) => /revoke$/.test(c.url)).map((c) => c.url.replace(/^https:\/\/[^/]+/, ""));

  beforeEach(() => {
    process.env.CLERK_SECRET_KEY = "sk_test_sweep_not_a_secret";
    process.env.CLERK_FRONTEND_API_URL = "https://clerk.neonbinder.test";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.CLERK_FRONTEND_API_URL;
  });

  test("a session past 24 hours is detached first, then revoked by its exact id", async () => {
    const t = convexTest(schema, modules);
    await insertRow(t, { createdAt: Date.now() - EXECUTOR_SESSION_MAX_AGE_MS - 1 });
    const calls = clerk(happy());
    await sweep(t);
    expect(revokes(calls)).toEqual(["/v1/sessions/sess_sweep1/revoke"]);
    expect(await rows(t)).toEqual([]);
  });

  test("a fresh session of a user who is no longer an admin is revoked and deleted; an admin's is left alone, with no revoke", async () => {
    const t = convexTest(schema, modules);
    await insertRow(t);
    const calls = clerk(happy(plainUser));
    await sweep(t);
    expect(revokes(calls)).toEqual(["/v1/sessions/sess_sweep1/revoke"]);
    expect(await rows(t)).toEqual([]);

    const t2 = convexTest(schema, modules);
    await insertRow(t2);
    const kept = clerk(happy(adminUser));
    await sweep(t2);
    expect(revokes(kept)).toEqual([]);
    expect(await rows(t2)).toHaveLength(1);
  });

  test("a Clerk that cannot answer the user read leaves the session; a missing user (404) is no longer an admin", async () => {
    const t = convexTest(schema, modules);
    await insertRow(t);
    clerk((c) => (/\/users\//.test(c.url) ? json(503, {}) : json(200, {})));
    await sweep(t);
    expect(await rows(t)).toHaveLength(1);
    clerk((c) => (/\/users\//.test(c.url) ? json(404, {}) : c.method === "GET" ? active() : json(200, {})));
    await sweep(t);
    expect(await rows(t)).toEqual([]);
  });

  test("Clerk 404 or someone else's session: forgotten, never revoked", async () => {
    for (const answer of [() => json(404, {}), () => active("user_2someoneelse")]) {
      const t = convexTest(schema, modules);
      await insertRow(t, { createdAt: Date.now() - EXECUTOR_SESSION_MAX_AGE_MS - 1 });
      const calls = clerk((c) => (/\/users\//.test(c.url) ? adminUser() : answer()));
      await sweep(t);
      expect(revokes(calls)).toEqual([]);
      expect(await rows(t)).toEqual([]);
    }
  });

  test("Clerk 5xx on the revoke: the session is put back, so the next hour tries again", async () => {
    const t = convexTest(schema, modules);
    await insertRow(t, { createdAt: Date.now() - EXECUTOR_SESSION_MAX_AGE_MS - 1 });
    clerk((c) => (/\/users\//.test(c.url) ? adminUser() : c.method === "GET" ? active() : json(503, {})));
    await sweep(t);
    expect(await rows(t)).toEqual([expect.objectContaining({ sessionId: "sess_sweep1" })]);
    clerk(happy());
    await sweep(t);
    expect(await rows(t)).toEqual([]);
  });

  test("a row with no session whose creator died is dropped; one whose claim is live is left", async () => {
    const t = convexTest(schema, modules);
    await insertRow(t, { sessionId: undefined, creatingUntil: Date.now() - 1 });
    clerk(() => json(500, {}));
    await sweep(t);
    expect(await rows(t)).toEqual([]);
    await insertRow(t, { sessionId: undefined, creatingUntil: Date.now() + 30_000 });
    await sweep(t);
    expect(await rows(t)).toHaveLength(1);
  });

  test("a session the executor could not revoke (retiring) is revoked by its exact id and forgotten; a Clerk that cannot answer keeps it for the next hour", async () => {
    const t = convexTest(schema, modules);
    await insertRow(t, {
      sessionId: "sess_live01",
      retiring: [
        { sessionId: "sess_old01", since: 1 },
        { sessionId: "sess_old02", since: 2 },
      ],
    });
    // The admin's own session is fine; Clerk will not answer the revoke yet.
    let down = true;
    const calls = clerk((c) => {
      if (/\/users\//.test(c.url)) return adminUser();
      if (c.method === "GET") return active();
      return down ? json(503, {}) : json(200, {});
    });
    await sweep(t);
    expect((await rows(t))[0].retiring?.map((e) => e.sessionId)).toEqual(["sess_old01", "sess_old02"]);
    down = false;
    calls.length = 0;
    await sweep(t);
    expect(revokes(calls)).toEqual(["/v1/sessions/sess_old01/revoke", "/v1/sessions/sess_old02/revoke"]);
    const [left] = await rows(t);
    expect(left.sessionId).toBe("sess_live01");
    expect(left.retiring).toBeUndefined();
  });

  test("a row holding only retiring sessions is dropped once they are revoked, and kept while any is not; a retiring session Clerk no longer has is forgotten, never revoked", async () => {
    const t = convexTest(schema, modules);
    await insertRow(t, { sessionId: undefined, retiring: [{ sessionId: "sess_old01", since: 1 }] });
    clerk((c) => (c.method === "GET" ? json(404, {}) : json(500, {})));
    await sweep(t);
    expect(await rows(t)).toEqual([]);
    await insertRow(t, { sessionId: undefined, retiring: [{ sessionId: "sess_old03", since: 1 }] });
    clerk(() => json(503, {}));
    await sweep(t);
    expect(await rows(t)).toHaveLength(1);
  });

  test("dropIfEmpty removes only a row that still holds nothing: not one with a session, a live claim, or retiring sessions", async () => {
    const drop = (t: T) => t.mutation(internal.executorSessions.dropIfEmpty, { userId: USER });
    for (const [over, kept] of [
      [{ sessionId: "sess_kept01" }, true],
      [{ sessionId: undefined, creatingUntil: Date.now() + 30_000 }, true],
      [{ sessionId: undefined, retiring: [{ sessionId: "sess_old01", since: 1 }] }, true],
      [{ sessionId: undefined, creatingUntil: Date.now() - 1 }, false],
      [{ sessionId: undefined }, false],
    ] as const) {
      const t = convexTest(schema, modules);
      await insertRow(t, over);
      await drop(t);
      expect(await rows(t), JSON.stringify(over)).toHaveLength(kept ? 1 : 0);
    }
  });

  test("the sweep stops starting rows after its time budget, and the next run begins with the rows it never looked at", async () => {
    const t = convexTest(schema, modules);
    const users = ["user_2sweepone1", "user_2sweeptwo2", "user_2sweepthree"];
    // Fresh sessions of admins, so each row costs one account read; oldest created first.
    for (const [i, userId] of users.entries()) {
      await insertRow(t, { userId, sessionId: `sess_budget${i}`, createdAt: Date.now() - 1000 + i });
    }
    const realNow = Date.now.bind(Date);
    let skew = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + skew);
    const readers: string[] = [];
    const roleOf = (c: Call) => c.url.match(/\/users\/(user_\w+)/)![1];
    clerk((c) => {
      if (/\/users\//.test(c.url)) {
        readers.push(roleOf(c));
        // The first read takes the whole budget.
        skew += SWEEP_BUDGET_MS;
        return json(200, { id: roleOf(c), public_metadata: { role: "admin" } });
      }
      return json(200, {});
    });
    try {
      await sweep(t);
      skew = 0;
      await sweep(t);
      skew = 0;
      await sweep(t);
      skew = 0;
      // Each hour reads one more row; none is read twice before every one has been read once.
      expect(readers).toEqual(users);
      // With time to spare, a sweep reads them all.
      readers.length = 0;
      clerk((c) => {
        if (/\/users\//.test(c.url)) readers.push(roleOf(c));
        return json(200, { id: roleOf(c), public_metadata: { role: "admin" } });
      });
      await sweep(t);
      expect([...readers].sort()).toEqual([...users].sort());
    } finally {
      clock.mockRestore();
    }
  });

  /** Runs `body` with a clock the test can push forward, restored after. */
  async function withSkewedClock(body: (skew: { by: (ms: number) => void; reset: () => void }) => Promise<void>) {
    const realNow = Date.now.bind(Date);
    let skew = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + skew);
    try {
      await body({ by: (ms) => void (skew += ms), reset: () => void (skew = 0) });
    } finally {
      clock.mockRestore();
    }
  }

  test("the budget runs out inside the retiring loop: the sweep stops before the next revoke, and what is left stays listed for the next run", async () => {
    const t = convexTest(schema, modules);
    await insertRow(t, {
      createdAt: Date.now() - EXECUTOR_SESSION_MAX_AGE_MS - 1,
      retiring: [
        { sessionId: "sess_old01", since: 1 },
        { sessionId: "sess_old02", since: 2 },
      ],
    });
    await withSkewedClock(async (clock) => {
      let spent = false;
      const calls = clerk((c) => {
        // The first revoke takes the whole budget; the next run's are quick.
        if (/revoke$/.test(c.url) && !spent) {
          spent = true;
          clock.by(SWEEP_BUDGET_MS);
        }
        return happy()(c);
      });
      await sweep(t);
      expect(revokes(calls)).toEqual(["/v1/sessions/sess_old01/revoke"]);
      // The row is as it was, less the one revoked: still has its aged session and the second entry.
      const [row] = await rows(t);
      expect(row.sessionId).toBe("sess_sweep1");
      expect(row.retiring?.map((e) => e.sessionId)).toEqual(["sess_old02"]);
      clock.reset();
      calls.length = 0;
      await sweep(t);
      expect(revokes(calls)).toEqual(["/v1/sessions/sess_old02/revoke", "/v1/sessions/sess_sweep1/revoke"]);
      expect(await rows(t)).toEqual([]);
    });
  });

  test("the budget runs out before a detach: the row is left untouched (never detached without its revoke), and the next run takes it", async () => {
    const t = convexTest(schema, modules);
    await insertRow(t);
    await withSkewedClock(async (clock) => {
      let spent = false;
      const calls = clerk((c) => {
        // The first account read (a user who is no longer an admin) takes the whole budget.
        if (/\/users\//.test(c.url) && !spent) {
          spent = true;
          clock.by(SWEEP_BUDGET_MS);
        }
        return happy(plainUser)(c);
      });
      await sweep(t);
      expect(revokes(calls)).toEqual([]);
      expect(await rows(t)).toEqual([expect.objectContaining({ sessionId: "sess_sweep1" })]);
      clock.reset();
      await sweep(t);
      expect(revokes(calls)).toEqual(["/v1/sessions/sess_sweep1/revoke"]);
      expect(await rows(t)).toEqual([]);
    });
  });

  test("one row's failure does not stop the rest", async () => {
    const t = convexTest(schema, modules);
    const old = Date.now() - EXECUTOR_SESSION_MAX_AGE_MS - 1;
    await insertRow(t, { userId: "user_2firstfirst", sessionId: "sess_first1", createdAt: old });
    await insertRow(t, { userId: "user_2secondsecond", sessionId: "sess_second1", createdAt: old + 1 });
    let n = 0;
    clerk((c) => {
      if (c.method === "GET" && n++ === 0) throw new Error("boom");
      return c.method === "GET" ? json(200, { id: "x", user_id: "user_2secondsecond", status: "active" }) : json(200, {});
    });
    await sweep(t);
    const left = await rows(t);
    expect(left.length).toBeLessThanOrEqual(1);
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

  test("the sweep revokes the actor's session mid-lap: the lap is stranded (counted, requeued), never a refusal or a failure, and the actor stays", async () => {
    const t = convexTest(schema, modules);
    const { w, run, jobId } = await claimedBase(t);
    const ACTOR_ID = "user_2neo940midlap";
    await patchRun(t, run._id, { actorUserId: ACTOR_ID });
    process.env.CLERK_SECRET_KEY = "sk_test_work_not_a_secret";
    process.env.CLERK_FRONTEND_API_URL = "https://clerk.neonbinder.test";
    // The actor already has a session, so the lap reuses it (no sign-in, no limiter).
    await t.run(async (ctx) =>
      ctx.db.insert("executorActorSessions", {
        userId: ACTOR_ID,
        sessionId: "sess_midlap1",
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
      }),
    );
    let revoked = false;
    let swept = false;
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (/\/v1\/users\//.test(url)) return json(200, { id: ACTOR_ID, public_metadata: { role: "admin" } });
      if (/\/revoke$/.test(url)) {
        revoked = true;
        return json(200, {});
      }
      if (/\/tokens\/convex$/.test(url)) {
        if (!swept) {
          // The session turns 24 hours old between the lap's reuse check and its mint; the hourly sweep
          // takes it (row first, then the revoke), so the mint finds it ended.
          swept = true;
          await t.run(async (ctx) => {
            const row = (await ctx.db.query("executorActorSessions").first())!;
            await ctx.db.patch(row._id, { createdAt: Date.now() - EXECUTOR_SESSION_MAX_AGE_MS - 1 });
          });
          await t.action(internal.executorSessions.sweepSessions, {});
        }
        return json(404, {});
      }
      if (/\/v1\/sessions\/sess_midlap1$/.test(url) && method === "GET") {
        return json(200, { id: "sess_midlap1", user_id: ACTOR_ID, status: revoked ? "revoked" : "active" });
      }
      throw new Error(`unexpected Clerk call ${method} ${url}`);
    });
    await work(t, jobId, 1);
    expect(revoked).toBe(true);
    // A stranded lap: back in the queue with the lap counted. Not failed, and the actor was not cleared.
    expect(await jobDoc(t, jobId)).toMatchObject({ status: "queued", strandedLaps: 1 });
    expect((await jobDoc(t, jobId))!.failure).toBeUndefined();
    const after = await runOf(t, w);
    expect(after.actorUserId).toBe(ACTOR_ID);
    expect(after.actorCleared).toBeUndefined();
    expect(await t.run(async (ctx) => ctx.db.query("executorActorSessions").collect())).toEqual([]);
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
  test("no public return carries a session id, the actor or the session table", async () => {
    const t = convexTest(schema, modules);
    const { w, run } = await started(t);
    const made = await t.mutation(internal.executorSessions.claim, { runId: run._id, userId: ADMIN.subject });
    await t.mutation(internal.executorSessions.store, {
      runId: run._id,
      ...SESSION,
      replacing: null,
      claim: made.kind === "create" ? made.token : 0,
    });
    const seen = JSON.stringify([
      await asAdmin(t).query(api.setUp.jobs, { setId: w.set }),
      await asAdmin(t).query(api.setUp.eligibility, { setId: w.set }),
      await asAdmin(t).mutation(api.setUp.kick, { setId: w.set }),
      await asAdmin(t).mutation(api.setUp.go, { setId: w.set }),
    ]);
    expect(seen).not.toContain(SESSION.sessionId);
    expect(seen).not.toContain("executorActorSessions");
    expect(seen).not.toContain("actorUserId");
  });
});
