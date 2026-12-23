/**
 * NEO-940 — the Set Up build queue's server executor.
 *
 * `setUp.ts` owns the queue (claim, renew, report, the throttle, the holds). Until NEO-940 the executor
 * was the admin's open wizard; this module is the server one: a PUMP claims queued jobs through the very
 * same helpers (`claimJob`, in build order, with the browser runner's own picking rule) and a WORKER
 * action per claimed job runs it as the run's actor (`withActorSession`) and settles the outcome. A
 * closed tab no longer strands a build.
 *
 * ## The calls
 *
 *   pump      (internal mutation, `{runId}`) the runner engine's candidate rule and pump loop, against
 *             the factored helpers: one `work` scheduled per claimed job. Re-schedules itself for a held
 *             parallel's re-check (`HELD_RETRY_MS`, inside the 10-minute window) and for the earliest
 *             lease (a worker that died is found when its lease runs out, and counted).
 *   work      (internal action, `{jobId, attempt}`) one job: begin, act as the actor, run the leaf build
 *             (`buildChecklistLeaf` / `buildParallelLeaf`, the web's own, over `httpDeps`), renew the
 *             lease every `RENEW_MS`, settle.
 *   settle    (internal mutation) the outcome, which never goes over loopback: an actor who lost admin
 *             still settles. aborted -> held (production's `useSetUpRunner`); actor refused -> the job
 *             fails with a fixed sentence and the actor is cleared, no reschedule; stranded -> a lap.
 *   sweep     (internal action, hourly cron) ends the Clerk session of every run with no open work.
 *
 * ## Scheduler args and session handling (B1, S1, S2)
 *
 * Scheduled functions carry `{jobId, attempt}` or `{runId}` and nothing else: no user, no session, no
 * token (a scheduled function's args outlive the run in `_scheduled_functions`). The session helpers at
 * the bottom take a session id but are called only by `runMutation` from `serverActor.ts`, and are never
 * a scheduler or workpool target (both are pinned by `setUpExecutor.test.ts`).
 *
 * Nothing here decides a rule: what a job parks, commits or holds is `leafBuild.ts`'s, and what a claim
 * refuses is `setUp.ts`'s. Nothing stores an answer (invariant 9): the run's session is a handle, not data.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import {
  LEASE_MS,
  MAX_BUILDING_CHECKLIST_JOBS,
  MAX_BUILDING_JOBS,
  claimJob,
  heldWindowLive,
  orderedJobsOf,
  renewJob,
  reportJob,
  reportOutcomeValidator,
  reportRefusalValidator,
  runHasOpenWork,
  schedulePump,
} from "./setUp";
import { touchRunActivity } from "./marketplaceFetchCache";
import { IDLE_PURGE_MS } from "./lib/fetchCacheKey";
import { actorRefusedByClerk, observeRunActor, releaseSessionIfIdle, withActorSession } from "./lib/serverActor";
import { httpLeafBuildDeps } from "./lib/setUp/httpDeps";
import {
  buildChecklistLeaf,
  buildParallelLeaf,
  type JobOutcome,
} from "./lib/setUp/leafBuild";
import {
  ACTOR_REFUSED_FAILURE,
  EXECUTOR_SESSION_MAX_AGE_MS,
  HELD_RETRY_MS,
  MAX_STRANDED_LAPS,
  RENEW_MS,
  STRANDED_FAILURE,
  STRANDED_RETRY_MS,
  clearActor,
  effectiveActorOf,
  executorPaused,
} from "./lib/setUpRunState";

const sessionValidator = v.object({
  sessionId: v.string(),
  userId: v.string(),
  createdAt: v.number(),
});

/** Runs the hourly sweep reads per page; it pages until the index range is exhausted. */
const SWEEP_PAGE = 100;

/** The sweep stops starting runs after this long (an action lives 10 minutes); the next hour takes the rest. */
const SWEEP_BUDGET_MS = 8 * 60 * 1000;

/** What `settle` takes: a report's outcomes, plus the three exits a report cannot say. */
export const settleOutcomeValidator = v.union(
  ...reportOutcomeValidator.members,
  /** The run was abandoned before it wrote anything (production: reported as `held`). */
  v.object({ kind: v.literal("aborted") }),
  /**
   * The actor may no longer build (B2): the job fails with a fixed sentence and the actor is cleared, but
   * only if it is still `observedActor`, the one the refusal was read for (a Retry may have stamped a new
   * one since). Sent by `ctx.runMutation` only, never to the scheduler or the workpool.
   */
  v.object({ kind: v.literal("actorRefused"), observedActor: v.union(v.string(), v.null()) }),
  /** The lap never reached the build (Clerk 5xx, limiter, a dead worker): counted, the third fails the job. */
  v.object({ kind: v.literal("stranded") }),
);

// ---------------------------------------------------------------------------
// pump
// ---------------------------------------------------------------------------

/**
 * Claims what the run may start and schedules one `work` per claim.
 *
 * Ported from the browser runner (the `createRunnerEngine` picker, removed in NEO-940): candidates are the jobs
 * that read `queued`, in build order, skipping a parallel whose source's job is not built yet; stop at
 * the throttle (`MAX_BUILDING_JOBS`, counted over every live lease, not this pump's own), skip a
 * checklist job while a checklist job is building, and let the claim itself refuse what only it can see
 * (a held source, `throttled`). A refusal for a pink or still-looking-up source is re-checked after
 * `HELD_RETRY_MS`, while the run is inside its 10-minute window. `kick` restarts the window.
 */
export const pump = internalMutation({
  args: { runId: v.id("setUpRuns") },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (executorPaused()) return null;
    const run = await ctx.db.get(args.runId);
    if (!run) return null;
    // Nobody to act as (the actor was cleared): nothing is claimed. Go or Retry stamps one again.
    if (effectiveActorOf(run) === null) return null;
    const now = Date.now();
    const ordered = await orderedJobsOf(ctx, run, run.setId, now);
    const rowOfLeaf = new Map(ordered.map((entry) => [entry.row.leafId, entry.row]));

    let live = ordered.filter((e) => e.row.status === "building").length;
    let liveChecklist = ordered.filter(
      (e) => e.row.status === "building" && e.job.kind === "checklist",
    ).length;
    let earliestLease = ordered
      .filter((e) => e.row.status === "building")
      .reduce((min, e) => Math.min(min, e.job.leaseExpiresAt ?? Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
    let recheckHeld = false;

    for (const { job, row } of ordered) {
      if (row.status !== "queued") continue;
      if (job.kind === "parallel" && row.sourceLeafId) {
        const source = rowOfLeaf.get(row.sourceLeafId);
        if (source !== undefined && source.status !== "built") continue;
      }
      if (live >= MAX_BUILDING_JOBS) break;
      if (job.kind === "checklist" && liveChecklist >= MAX_BUILDING_CHECKLIST_JOBS) continue;

      // A job still stored `building` whose lease ran out is a lap whose worker never settled.
      let toClaim: Doc<"setUpJobs"> | null = job;
      if (job.status === "building") {
        const laps = (job.strandedLaps ?? 0) + 1;
        if (laps >= MAX_STRANDED_LAPS) {
          await reportJob(ctx, job, undefined, { kind: "failed", failure: STRANDED_FAILURE }, { pump: false });
          continue;
        }
        await ctx.db.patch(job._id, { strandedLaps: laps });
        toClaim = await ctx.db.get(job._id);
      }

      const claim = await claimJob(ctx, toClaim);
      if (!claim.claimed) {
        if (claim.reason === "throttled") break;
        if (claim.reason === "tidyUpFirst" || claim.reason === "lookingUpTeams") recheckHeld = true;
        continue;
      }
      live++;
      if (claim.kind === "checklist") liveChecklist++;
      earliestLease = Math.min(earliestLease, now + LEASE_MS);
      await ctx.scheduler.runAfter(0, internal.setUpExecutor.work, {
        jobId: job._id,
        attempt: claim.attempt,
      });
    }

    // The next look: a held parallel again soon (inside the window), and the earliest lease, so a
    // worker that died is found when its lease runs out. One pending pump per run (`schedulePump`).
    let wake: number | null = null;
    if (recheckHeld && heldWindowLive(run, now)) wake = HELD_RETRY_MS;
    if (Number.isFinite(earliestLease)) {
      const untilLease = Math.max(0, earliestLease - now) + 1_000;
      wake = wake === null ? untilLease : Math.min(wake, untilLease);
    }
    if (wake !== null) await schedulePump(ctx, run._id, wake);
    return null;
  },
});

// ---------------------------------------------------------------------------
// work
// ---------------------------------------------------------------------------

/**
 * The whole message is one of `requireAdmin`'s two texts (`auth.ts`), optionally behind the job's own
 * `Error: ` prefix, one of the build's own line prefixes (`Commit failed: `, `Failed — `) and the Convex
 * client's `[Request ID: ...] Server Error` / `Uncaught Error: ` wrapper, optionally followed by the stack.
 * Anchored on purpose: the words inside a longer sentence (an upstream marketplace error that says "Not
 * authenticated" in the middle of its own text) are not the actor's refusal.
 *
 * This is the fast path only. A production deployment redacts a plain `Error`'s message to
 * `[Request ID: ...] Server Error`, so the text can say nothing; a failed job is also checked against
 * Clerk (`actorRefusedByClerk`, the same read made before each job).
 */
const ACTOR_REFUSAL_RE =
  /^(?:Error: )?(?:Commit failed: |Failed — )?(?:\[Request ID: [^\]]+\] )?(?:Server Error\s+)?(?:Uncaught Error: )?(?:Not authenticated|Admin access required)(?:\s+at [\s\S]*|\s*)$/;

/** An error the loopback raises when the token's account may not do the call (`requireAdmin`'s own texts). */
export function isActorRefusalText(text: string): boolean {
  return ACTOR_REFUSAL_RE.test(text);
}

/**
 * The job's claim, re-checked at the start of the worker: it must still be the `building` claim this
 * pump made (a late worker for a lapsed lease does nothing). Null: do nothing.
 */
export const workBegin = internalMutation({
  args: { jobId: v.id("setUpJobs"), attempt: v.number() },
  returns: v.union(
    v.null(),
    v.object({
      runId: v.id("setUpRuns"),
      kind: v.union(v.literal("checklist"), v.literal("parallel")),
      leafId: v.id("selectorOptions"),
    }),
  ),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (!job || job.status !== "building" || job.attempts !== args.attempt) return null;
    if ((job.leaseExpiresAt ?? 0) <= Date.now()) return null;
    return { runId: job.runId, kind: job.kind, leafId: job.leafId };
  },
});

/** The worker's heartbeat: renews the lease (`renewJob`, no stamp of `lastMovedAt`). */
export const renewLease = internalMutation({
  args: { jobId: v.id("setUpJobs"), attempt: v.number() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    const result = await renewJob(ctx, await ctx.db.get(args.jobId), args.attempt);
    return { ok: result.ok };
  },
});

/**
 * One job, as the run's actor. Port of `useSetUpRunner`'s `run`: the lease heartbeat (a refused renew
 * means another claim holds the job, so this run stops writing where the build allows and never
 * reports), the outcome through `buildChecklistLeaf` / `buildParallelLeaf(..., { linking: true })` (the
 * wizard always says "this is a wizard call"; the server honours it only for a run it has latched
 * `linking`), and a throw becomes a `failed` outcome with production's `Error: <message>` line.
 */
export const work = internalAction({
  args: { jobId: v.id("setUpJobs"), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const begin = await ctx.runMutation(internal.setUpExecutor.workBegin, args);
    if (!begin) return null;

    let lost = false;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const beat = () => {
      timer = setTimeout(() => {
        if (stopped) return;
        ctx.runMutation(internal.setUpExecutor.renewLease, args).then(
          (res) => {
            if (!res.ok) lost = true;
          },
          () => undefined, // a missed beat, not a loss
        ).finally(() => {
          if (!stopped && !lost) beat();
        });
      }, RENEW_MS);
    };
    beat();

    let outcome: WorkOutcome | null;
    try {
      outcome = await runAsActor(ctx, begin, () => lost);
    } finally {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    }
    if (outcome && !lost) {
      try {
        await ctx.runMutation(internal.setUpExecutor.settle, settleArgs(outcome, args));
      } catch {
        // A settle that never lands leaves the job to its lease, which reads as queued.
      }
    }
    try {
      await releaseSessionIfIdle(ctx, begin.runId);
    } catch {
      // The sweep ends it within the hour.
    }
    return null;
  },
});

type WorkOutcome = typeof settleOutcomeValidator.type;

const settleArgs = (outcome: WorkOutcome, args: { jobId: Id<"setUpJobs">; attempt: number }) => ({
  jobId: args.jobId,
  attempt: args.attempt,
  outcome,
});

async function runAsActor(
  ctx: Parameters<typeof withActorSession>[0],
  begin: { runId: Id<"setUpRuns">; kind: "checklist" | "parallel"; leafId: Id<"selectorOptions"> },
  lost: () => boolean,
): Promise<WorkOutcome | null> {
  try {
    const result = await withActorSession(ctx, begin.runId, async (client) => {
      const deps = httpLeafBuildDeps(client);
      return begin.kind === "checklist"
        ? await buildChecklistLeaf(deps, begin.leafId, { abandoned: lost })
        : await buildParallelLeaf(deps, begin.leafId, { linking: true });
    });
    switch (result.kind) {
      case "gone":
        return null;
      case "actorRefused":
        return { kind: "actorRefused", observedActor: result.actor };
      case "transient":
        // The kill switch is a pause, not a failure: the job goes back to the queue, uncounted.
        return result.reason === "paused" ? { kind: "aborted" } : { kind: "stranded" };
      case "ok": {
        const value: JobOutcome = result.value;
        if (value.kind === "failed") {
          const refused = await actorRefusedFailure(ctx, begin.runId, value.failure);
          if (refused) return { kind: "actorRefused", observedActor: refused.actor };
        }
        return value;
      }
    }
  } catch (error) {
    const failure = `Error: ${error instanceof Error ? error.message : "Unknown error"}`;
    const refused = await actorRefusedFailure(ctx, begin.runId, failure);
    return refused ? { kind: "actorRefused", observedActor: refused.actor } : { kind: "failed", failure };
  }
}

/**
 * Did this failed job fail because its actor can no longer build? The text says so (fast path), or the
 * text says nothing (a production deployment redacts it) and Clerk, asked the way it is before each
 * job, refuses the account. A Clerk that cannot answer leaves the failure an ordinary one. A refusal
 * carries the actor it was observed for.
 */
async function actorRefusedFailure(
  ctx: Parameters<typeof withActorSession>[0],
  runId: Id<"setUpRuns">,
  failure: string,
): Promise<{ actor: string | null } | null> {
  if (isActorRefusalText(failure)) return { actor: await observeRunActor(ctx, runId) };
  return await actorRefusedByClerk(ctx, runId);
}

// ---------------------------------------------------------------------------
// settle
// ---------------------------------------------------------------------------

/**
 * A worker's outcome, applied without going over loopback (so it lands even for an actor who lost admin).
 * The reports are `reportJob`'s; the three exits `report` cannot say are here.
 */
export const settle = internalMutation({
  args: { jobId: v.id("setUpJobs"), attempt: v.number(), outcome: settleOutcomeValidator },
  returns: v.union(
    v.object({ ok: v.literal(true) }),
    v.object({ ok: v.literal(false), reason: reportRefusalValidator }),
  ),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    const { outcome } = args;
    switch (outcome.kind) {
      case "aborted":
        // `useSetUpRunner`: an abandoned job that wrote nothing goes back to the queue, no lease wait.
        return await reportJob(ctx, job, args.attempt, { kind: "held" });
      case "actorRefused": {
        // B2: fixed sentence, the actor cleared (tombstoned), nothing rescheduled: Retry stamps a new one.
        const res = await reportJob(ctx, job, args.attempt, { kind: "failed", failure: ACTOR_REFUSED_FAILURE }, { pump: false });
        if (res.ok && job) {
          const run = await ctx.db.get(job.runId);
          // Compare-and-clear: a Retry that stamped a new actor since the refusal was read keeps it.
          if (run && effectiveActorOf(run) === outcome.observedActor) await clearActor(ctx, run);
        }
        return res;
      }
      case "stranded": {
        if (!job) return { ok: false as const, reason: "gone" as const };
        if (job.status !== "building") return { ok: false as const, reason: "notBuilding" as const };
        if (job.attempts !== args.attempt) return { ok: false as const, reason: "stale" as const };
        const laps = (job.strandedLaps ?? 0) + 1;
        if (laps >= MAX_STRANDED_LAPS) {
          return await reportJob(ctx, job, args.attempt, { kind: "failed", failure: STRANDED_FAILURE }, { pump: false });
        }
        const now = Date.now();
        await ctx.db.patch(job._id, {
          status: "queued",
          leaseExpiresAt: undefined,
          strandedLaps: laps,
          updatedAt: now,
        });
        const run = await ctx.db.get(job.runId);
        if (run) {
          await touchRunActivity(ctx, run, now);
          await schedulePump(ctx, run._id, STRANDED_RETRY_MS);
        }
        return { ok: true as const };
      }
      default:
        return await reportJob(ctx, job, args.attempt, outcome);
    }
  },
});

// ---------------------------------------------------------------------------
// The run's Clerk session (S1, S2): store, clear, detach, sweep
// ---------------------------------------------------------------------------

/**
 * What a worker needs to start, read in ONE mutation: who the run acts as (`effectiveActorOf`) and the
 * run's stored session. What keeps a detach (`sessionDetachIfIdle`) from revoking the session this hands
 * out is the order, not this being a mutation: the worker's lease (a `building` claim, or a driver tick)
 * is committed by an EARLIER mutation, before this read, and `runHasOpenWork` counts it, so a detach
 * that runs after sees open work and keeps the session. Touching the run's activity here only keeps the
 * run from reading as idle.
 */
export const sessionBegin = internalMutation({
  args: { runId: v.id("setUpRuns") },
  returns: v.union(
    v.null(),
    v.object({ actor: v.union(v.string(), v.null()), session: v.union(sessionValidator, v.null()) }),
  ),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return null;
    await touchRunActivity(ctx, run, Date.now());
    return { actor: effectiveActorOf(run), session: run.executorSession ?? null };
  },
});

/**
 * Who the run acts as right now, read-only (the failure paths' look at the actor; it touches nothing,
 * unlike `sessionBegin`). Null: the run is gone.
 */
export const runActor = internalQuery({
  args: { runId: v.id("setUpRuns") },
  returns: v.union(v.null(), v.object({ actor: v.union(v.string(), v.null()) })),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    return run ? { actor: effectiveActorOf(run) } : null;
  },
});

/**
 * Store-if-absent: the run keeps ONE session. Refuses when the run is gone, when its effective actor is
 * not the session's owner (the caller revokes its own), or when one is already stored.
 */
export const sessionStore = internalMutation({
  args: { runId: v.id("setUpRuns"), sessionId: v.string(), userId: v.string(), createdAt: v.number() },
  returns: v.union(
    v.object({ stored: v.literal(true) }),
    v.object({ stored: v.literal(false), reason: v.union(v.literal("gone"), v.literal("actor"), v.literal("present")) }),
  ),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return { stored: false as const, reason: "gone" as const };
    if (effectiveActorOf(run) !== args.userId) return { stored: false as const, reason: "actor" as const };
    if (run.executorSession) return { stored: false as const, reason: "present" as const };
    await ctx.db.patch(run._id, {
      executorSession: { sessionId: args.sessionId, userId: args.userId, createdAt: args.createdAt },
    });
    return { stored: true as const };
  },
});

/** Clear-if-equal: forgets the run's session only if it is still `sessionId`. */
export const sessionClear = internalMutation({
  args: { runId: v.id("setUpRuns"), sessionId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || run.executorSession?.sessionId !== args.sessionId) return false;
    await ctx.db.patch(run._id, { executorSession: undefined });
    return true;
  },
});

/**
 * The detach half of "revoke when idle" (#5): in one mutation, if the run has no open work
 * (`runHasOpenWork`, evaluated with this transaction's `now`) its stored session is cleared and returned
 * for the caller to revoke. A session older than Clerk's own 7 days is dropped outright (it is dead).
 */
export const sessionDetachIfIdle = internalMutation({
  args: { runId: v.id("setUpRuns") },
  returns: v.object({ session: v.union(sessionValidator, v.null()) }),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    const session = run?.executorSession;
    if (!run || !session) return { session: null };
    const now = Date.now();
    if (now - session.createdAt >= EXECUTOR_SESSION_MAX_AGE_MS) {
      await ctx.db.patch(run._id, { executorSession: undefined });
      return { session: null };
    }
    if (await runHasOpenWork(ctx, run, now)) return { session: null };
    await ctx.db.patch(run._id, { executorSession: undefined });
    return { session };
  },
});

/**
 * Runs that hold an executor session (the sweep's input): one page of the small `by_executor_session`
 * range, in session-id order. `next` is the position to resume from (null on the last page); the sweep
 * pages with it IN MEMORY and never passes it to the scheduler, because it is a session id.
 */
export const runsHoldingSessions = internalQuery({
  args: { after: v.optional(v.string()), limit: v.optional(v.number()) },
  returns: v.object({ runIds: v.array(v.id("setUpRuns")), next: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const asked = args.limit;
    const limit = Math.max(1, Math.min(asked !== undefined && Number.isFinite(asked) ? asked : SWEEP_PAGE, SWEEP_PAGE));
    const runs = await ctx.db
      .query("setUpRuns")
      .withIndex("by_executor_session", (q) => q.gt("executorSession.sessionId", args.after ?? ""))
      .take(limit);
    const last = runs[runs.length - 1]?.executorSession?.sessionId;
    return { runIds: runs.map((run) => run._id), next: runs.length === limit && last ? last : null };
  },
});

/**
 * After a session is gone from a run: if the run is for a deleted set, or idle past `IDLE_PURGE_MS`,
 * hand it to `purgeSet`, which the two delete doors kept from deleting it while it held a session.
 */
export const sweepFinish = internalMutation({
  args: { runId: v.id("setUpRuns") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || run.executorSession) return false;
    const set = await ctx.db.get(run.setId);
    const idle = Date.now() - run.lastActivityAt >= IDLE_PURGE_MS;
    if (set && !idle) return false;
    await ctx.scheduler.runAfter(0, internal.marketplaceFetchCache.purgeSet, { setId: run.setId });
    return true;
  },
});

/**
 * Hourly (`crons.ts`): every run holding a session and with no open work gives it up (detach, then
 * revoke by exact owner-checked id, restoring it when Clerk could not answer), and a run for a deleted
 * or long-idle set is then purged. A session is otherwise a Clerk session living 7 days.
 */
export const sweepSessions = internalAction({
  args: { pageSize: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const startedAt = Date.now();
    // Page the whole range: rows with open work keep their session, so a single first page would
    // starve every row past it for as long as those stay busy. The cursor stays in this action.
    let after: string | undefined;
    for (;;) {
      const page = await ctx.runQuery(internal.setUpExecutor.runsHoldingSessions, {
        ...(after !== undefined ? { after } : {}),
        ...(args.pageSize !== undefined ? { limit: args.pageSize } : {}),
      });
      for (const runId of page.runIds) {
        if (Date.now() - startedAt >= SWEEP_BUDGET_MS) return null;
        try {
          await releaseSessionIfIdle(ctx, runId);
          await ctx.runMutation(internal.setUpExecutor.sweepFinish, { runId });
        } catch {
          // One run's failure never stops the rest; the next hour tries again.
        }
      }
      if (page.next === null) return null;
      after = page.next;
    }
  },
});
