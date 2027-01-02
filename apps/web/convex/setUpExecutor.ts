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
 *             fails with a fixed sentence and the actor is cleared, no reschedule; stranded -> a lap;
 *             only the redacted server error -> a lap (NEO-1013).
 *   confirmTail (internal action, `{jobId, attempt, batchId, actions}`) Match Cards' Confirm on a parked
 *             row, answered over the MCP (`matchCards.confirm`): replay the actions as the actor, commit.
 *   sweep     the hourly cron (`executorSessions.sweepSessions`) ends actor sessions past 24 h or whose
 *             user is no longer an admin.
 *
 * ## Scheduler args and session handling (B1, S1, S2)
 *
 * Scheduled functions carry `{jobId, attempt}` or `{runId}` and nothing else: no user, no session, no
 * token (a scheduled function's args outlive the run in `_scheduled_functions`). The actor's Clerk
 * session (one per admin, `executorSessions.ts`) is reached only by `runMutation` from `serverActor.ts`
 * and is never a scheduler or workpool target (pinned by `setUpRunState.test.ts`).
 *
 * Nothing here decides a rule: what a job parks, commits or holds is `leafBuild.ts`'s, and what a claim
 * refuses is `setUp.ts`'s. Nothing stores an answer (invariant 9): the actor's session is a handle, not data.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx } from "./_generated/server";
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
  schedulePump,
  takeUpChosenSources,
} from "./setUp";
import { touchRunActivity } from "./marketplaceFetchCache";
import { clerkWaitDelayMs, recordClerkWait } from "./lib/clerkWait";
import { actorRefusedByClerk, observeRunActor, withActorSession } from "./lib/serverActor";
import { httpLeafBuildDeps } from "./lib/setUp/httpDeps";
import {
  buildChecklistLeaf,
  buildParallelLeaf,
  commitConfirmedCards,
  type JobOutcome,
} from "./lib/setUp/leafBuild";
import { checklistPairAnswers, checklistPairsArgs } from "./lib/matchCards/checklistPairs";
import {
  CONFIRM_ACTION_LIMIT_MS,
  CONFIRM_TAIL_MARGIN_MS,
  replayToResult,
  serverActionValidator,
  type ServerAction,
} from "./lib/matchCards/serverMatch";
import {
  ACTOR_REFUSED_FAILURE,
  HELD_RETRY_MS,
  MAX_STRANDED_LAPS,
  RENEW_MS,
  SERVER_ERROR_FAILURE,
  STRANDED_FAILURE,
  STRANDED_RETRY_MS,
  clearActor,
  effectiveActorOf,
  executorPaused,
} from "./lib/setUpRunState";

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
  /** The lap never reached the build (Clerk 5xx, a dead worker): counted, the third fails the job. */
  v.object({ kind: v.literal("stranded") }),
  /**
   * NEO-1013 — the lap ended in nothing but Convex's redacted server error: counted as a stranded lap,
   * so the row is tried twice more by itself. `requestId` is for the server log only.
   */
  v.object({ kind: v.literal("serverError"), requestId: v.string() }),
  /**
   * Clerk said wait (a 429, the sign-in bucket, another worker making the actor's session): the job goes
   * back to the queue and is claimed again no sooner than `retryAfterMs` and the back-off. Not a stranded
   * lap, inside the 10-minute wait budget from the first (`lib/clerkWait.ts`); past it, the counted lap.
   */
  v.object({ kind: v.literal("waiting"), retryAfterMs: v.number() }),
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
    // NEO-1138: a parallel picked as the source after its job was made is turned into a checklist
    // job, or its siblings wait on it for ever (a Retry is the pick's only other step on screen).
    await takeUpChosenSources(ctx, run, now);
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
    let waitUntil = Number.POSITIVE_INFINITY;

    for (const { job, row } of ordered) {
      if (row.status !== "queued") continue;
      if (job.kind === "parallel" && row.sourceLeafId) {
        const source = rowOfLeaf.get(row.sourceLeafId);
        if (source !== undefined && source.status !== "built") continue;
      }
      if (live >= MAX_BUILDING_JOBS) break;
      if (job.kind === "checklist" && liveChecklist >= MAX_BUILDING_CHECKLIST_JOBS) continue;
      // Clerk said wait: not before its time (the pump wakes for it below).
      if (job.status === "queued" && job.clerkWait !== undefined && job.clerkWait.until > now) {
        waitUntil = Math.min(waitUntil, job.clerkWait.until);
        continue;
      }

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
    if (Number.isFinite(waitUntil)) {
      const untilWait = Math.max(0, waitUntil - now) + 1_000;
      wake = wake === null ? untilWait : Math.min(wake, untilWait);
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
 * NEO-1013: the whole failure is the redacted text a production deployment puts in place of an error
 * that is not a `ConvexError` (`[Request ID: ...] Server Error`), behind at most the job's own line
 * prefix. Anchored: a sentence NB wrote, or one that only quotes those words, fails at once.
 */
const REDACTED_SERVER_ERROR_RE =
  /^(?:Error: )?(?:Commit failed: |Failed — )?\[Request ID: ([^\]]+)\] Server Error(?:\s+Called by client)?\s*$/;

/** The request id of a failure that is only the redacted server error, else null. */
export function redactedServerErrorId(failure: string): string | null {
  return REDACTED_SERVER_ERROR_RE.exec(failure)?.[1] ?? null;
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
        // The kill switch is a pause, not a failure: the job goes back to the queue, uncounted. Clerk
        // saying wait is a wait, not a lap.
        if (result.reason === "paused") return { kind: "aborted" };
        return result.retryAfterMs !== undefined
          ? { kind: "waiting", retryAfterMs: result.retryAfterMs }
          : { kind: "stranded" };
      case "ok": {
        const value: JobOutcome = result.value;
        if (value.kind === "failed") {
          const refused = await actorRefusedFailure(ctx, begin.runId, value.failure);
          if (refused) return { kind: "actorRefused", observedActor: refused.actor };
          return serverErrorOr(value);
        }
        return value;
      }
    }
  } catch (error) {
    const failure = `Error: ${error instanceof Error ? error.message : "Unknown error"}`;
    const refused = await actorRefusedFailure(ctx, begin.runId, failure);
    return refused ? { kind: "actorRefused", observedActor: refused.actor } : serverErrorOr({ kind: "failed", failure });
  }
}

/** NEO-1013: a failure that is only the redacted server error is another lap, not the row's end. */
function serverErrorOr(failed: Extract<JobOutcome, { kind: "failed" }>): WorkOutcome {
  const requestId = redactedServerErrorId(failed.failure);
  return requestId === null ? failed : { kind: "serverError", requestId };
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
 * A counted lap: the third fails the job with the fixed sentence, the others put it back in the queue
 * `STRANDED_RETRY_MS` out. A lap that never reached the build asks for no pump when it fails the job
 * (its lease already has one pending); one that did (NEO-1013) reports like any failed build.
 */
async function strandJob(
  ctx: MutationCtx,
  job: Doc<"setUpJobs">,
  now: number,
  end: { failure: string; pump: boolean } = { failure: STRANDED_FAILURE, pump: false },
) {
  const laps = (job.strandedLaps ?? 0) + 1;
  if (laps >= MAX_STRANDED_LAPS) {
    return await reportJob(ctx, job, job.attempts, { kind: "failed", failure: end.failure }, { pump: end.pump });
  }
  await ctx.db.patch(job._id, {
    status: "queued",
    leaseExpiresAt: undefined,
    note: undefined,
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

/**
 * A worker's outcome, applied without going over loopback (so it lands even for an actor who lost admin).
 * The reports are `reportJob`'s; the three exits `report` cannot say are here.
 */
export const settle = internalMutation({
  args: {
    jobId: v.id("setUpJobs"),
    attempt: v.number(),
    /**
     * NEO-942: the batch the settling worker acted on (the Match Cards tail). A parked job settles only
     * when it still sits on this batch: a re-park on a fresh batch keeps the attempt, so a stale tail
     * must not land `built` over it. Absent for a build worker (its job is `building`, bound by attempt).
     */
    batchId: v.optional(v.string()),
    outcome: settleOutcomeValidator,
  },
  returns: v.union(
    v.object({ ok: v.literal(true) }),
    v.object({ ok: v.literal(false), reason: reportRefusalValidator }),
  ),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    const { outcome } = args;
    const bound = args.batchId !== undefined ? { batchId: args.batchId } : {};
    switch (outcome.kind) {
      case "aborted":
        // `useSetUpRunner`: an abandoned job that wrote nothing goes back to the queue, no lease wait.
        return await reportJob(ctx, job, args.attempt, { kind: "held" }, bound);
      case "actorRefused": {
        // B2: fixed sentence, the actor cleared (tombstoned), nothing rescheduled: Retry stamps a new one.
        const res = await reportJob(ctx, job, args.attempt, { kind: "failed", failure: ACTOR_REFUSED_FAILURE }, { pump: false, ...bound });
        if (res.ok && job) {
          const run = await ctx.db.get(job.runId);
          // Compare-and-clear: a Retry that stamped a new actor since the refusal was read keeps it.
          if (run && effectiveActorOf(run) === outcome.observedActor) await clearActor(ctx, run);
        }
        return res;
      }
      case "waiting": {
        if (!job) return { ok: false as const, reason: "gone" as const };
        if (job.status !== "building") return { ok: false as const, reason: "notBuilding" as const };
        if (job.attempts !== args.attempt) return { ok: false as const, reason: "stale" as const };
        const now = Date.now();
        const { state, within, delayCount } = recordClerkWait(job.clerkWait, now);
        if (!within) return await strandJob(ctx, job, now);
        const delay = clerkWaitDelayMs(outcome.retryAfterMs, delayCount);
        await ctx.db.patch(job._id, {
          status: "queued",
          leaseExpiresAt: undefined,
          clerkWait: { ...state, until: now + delay },
          updatedAt: now,
        });
        const run = await ctx.db.get(job.runId);
        if (run) {
          await touchRunActivity(ctx, run, now);
          await schedulePump(ctx, run._id, delay);
        }
        return { ok: true as const };
      }
      case "stranded": {
        if (!job) return { ok: false as const, reason: "gone" as const };
        if (job.status !== "building") return { ok: false as const, reason: "notBuilding" as const };
        if (job.attempts !== args.attempt) return { ok: false as const, reason: "stale" as const };
        return await strandJob(ctx, job, Date.now());
      }
      case "serverError": {
        if (!job) return { ok: false as const, reason: "gone" as const };
        if (job.status !== "building") return { ok: false as const, reason: "notBuilding" as const };
        if (job.attempts !== args.attempt) return { ok: false as const, reason: "stale" as const };
        console.warn(
          JSON.stringify({
            msg: "set_up_server_error",
            requestId: outcome.requestId,
            jobId: job._id,
            lap: (job.strandedLaps ?? 0) + 1,
          }),
        );
        return await strandJob(ctx, job, Date.now(), { failure: SERVER_ERROR_FAILURE, pump: true });
      }
      default:
        return await reportJob(ctx, job, args.attempt, outcome, bound);
    }
  },
});

// ---------------------------------------------------------------------------
// The actor, for `withActorSession`
// ---------------------------------------------------------------------------

/**
 * What a worker needs to start: who the run acts as (`effectiveActorOf`). The actor's Clerk session is
 * not the run's (`executorSessions.ts`). Touching the run's activity here only keeps the run from
 * reading as idle.
 */
export const sessionBegin = internalMutation({
  args: { runId: v.id("setUpRuns") },
  returns: v.union(v.null(), v.object({ actor: v.union(v.string(), v.null()) })),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return null;
    await touchRunActivity(ctx, run, Date.now());
    return { actor: effectiveActorOf(run) };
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

// ---------------------------------------------------------------------------
// confirmTail: Match Cards' Confirm on a parked row (NEO-942)
// ---------------------------------------------------------------------------

/**
 * `matchCards.confirm`'s commit, as the run's actor (S8). Scheduled with `{jobId, attempt, batchId,
 * actions}` and nothing that names a user, a session or a token: the actions are the dialog's own choices
 * by handle (capped at 500 and 256 KB by the caller), and a scheduled function's args are not where an
 * answer lives (J4, Jason NEO-940: "We should not be keeping answers to anything"): they are gone once the
 * tail has run.
 *
 * The tail checks the row again (still parked, at this attempt and this batch), acts as the actor
 * (`withActorSession`: the role is read from Clerk before the session is used, as for a build job), re-reads
 * the actor's own batch, replays the actions through the dialog's reducer (`replayToResult`: the same
 * function the preview ran), builds the result as the dialog's Confirm does and commits it with
 * `commitConfirmedCards`, the web's own resume tail over the loopback. The outcome is settled internally
 * (never over loopback), so an actor who lost admin still ends the row's wait with the fixed sentence.
 *
 * Anything that is not a clear outcome leaves the row parked, which is where Match Cards waits: the row
 * moved on, the batch is gone, Clerk or the limiter said wait, or a choice no longer applies. The agent
 * (or the admin) asks again. Nothing is stored.
 *
 * ## One tail at a time (the confirm lease)
 *
 * A row that stays parked invites a second confirm, and two tails would insert the cards twice (the leaf's
 * commit has no lock of its own). So `matchCards.claimConfirm` stamps `confirmingUntil` on the row, a number
 * and nothing that names anyone, before it schedules this tail, and refuses a second confirm while it is
 * live. The tail commits only while the row still carries the lease value it was handed and that lease has
 * at least an action's limit (10 minutes) plus a minute's margin left (a tail started late commits nothing), and lets go of it
 * (`releaseConfirm`, compare-and-clear) on every way out; a settle clears it with the rest of the row's
 * fields. A tail that died leaves a lease that expires on its own, after which the row is confirmable again.
 */
export const confirmTail = internalAction({
  args: {
    jobId: v.id("setUpJobs"),
    attempt: v.number(),
    batchId: v.string(),
    /** The confirm lease `matchCards.claimConfirm` stamped on the row: a number, never an identity. */
    lease: v.number(),
    actions: v.array(serverActionValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    try {
      await runConfirmTail(ctx, args);
    } finally {
      // Every way out lets go of the lease (compare-and-clear on its value): a null or transient return, a
      // throw, and a settle that did not land. A settle that did land already cleared it; this is then a
      // no-op, and a newer lease (another confirm after this one expired) is never touched.
      try {
        await ctx.runMutation(internal.matchCards.releaseConfirm, { jobId: args.jobId, lease: args.lease });
      } catch {
        // A release that never lands leaves the lease to expire (`CONFIRM_LEASE_MS`).
      }
    }
    return null;
  },
});

async function runConfirmTail(
  ctx: ActionCtx,
  args: { jobId: Id<"setUpJobs">; attempt: number; batchId: string; lease: number; actions: ServerAction[] },
): Promise<null> {
  const job = await ctx.runQuery(internal.matchCards.parkedJob, { jobId: args.jobId });
  if (!job || job.status !== "parked") return null;
  if (job.attempts !== args.attempt || job.candidateBatchId !== args.batchId) return null;
  // Only the confirm that holds the row's lease commits: a second tail (a second confirm slipping in, a
  // lease that was released and re-taken) finds another value, or none, and does nothing.
  if (job.confirmingUntil !== args.lease) return null;
  // A tail the scheduler started late (the lease was stamped at claim time) could outlive its lease while a
  // re-confirm takes a new one, and both would commit. Too little lease left to finish: commit nothing, and
  // the caller lets go of the lease.
  if (args.lease - Date.now() < CONFIRM_ACTION_LIMIT_MS + CONFIRM_TAIL_MARGIN_MS) return null;

  let outcome: WorkOutcome | null;
  try {
    const result = await withActorSession(ctx, job.runId, async (client) => {
      const batch = await client.readyCandidates({ selectorOptionId: job.leafId });
      // The actor's own batch must still be this one: a refetch since the call replaced it.
      if (batch.batchId !== args.batchId || batch.total === 0) return null;
      const replayed = await replayToResult({
        leafId: job.leafId,
        batchId: args.batchId,
        batch,
        sources: job.sources,
        actions: args.actions,
        resolveChecklistPairs: async (pairs) =>
          checklistPairAnswers(pairs, await client.applyPairs(checklistPairsArgs(job.leafId, pairs))),
      });
      // A choice that no longer applies, or links that could not be checked: nothing is committed.
      if (!replayed.ok) return null;
      // The commit's own writes compare the lease this tail holds in their transactions (the row refuses a commit
      // that carries none while a lease is live): a lease that lapsed after the check above writes nothing.
      const deps = httpLeafBuildDeps(client);
      return await commitConfirmedCards(
        {
          ...deps,
          commit: (commitArgs) =>
            deps.commit({ ...commitArgs, confirmLease: { jobId: args.jobId, lease: args.lease } }),
        },
        job.leafId,
        replayed.result,
      );
    });
    switch (result.kind) {
      case "gone":
        return null;
      case "actorRefused":
        outcome = { kind: "actorRefused", observedActor: result.actor };
        break;
      case "transient":
        // Clerk, the limiter or the kill switch said wait: the row stays parked, uncounted.
        return null;
      case "ok": {
        const value: JobOutcome | null = result.value;
        if (value === null) return null;
        if (value.kind === "failed") {
          const refused = await actorRefusedFailure(ctx, job.runId, value.failure);
          outcome = refused ? { kind: "actorRefused", observedActor: refused.actor } : value;
        } else {
          outcome = value;
        }
        break;
      }
    }
  } catch (error) {
    const failure = `Error: ${error instanceof Error ? error.message : "Unknown error"}`;
    const refused = await actorRefusedFailure(ctx, job.runId, failure);
    outcome = refused ? { kind: "actorRefused", observedActor: refused.actor } : { kind: "failed", failure };
  }
  if (outcome.kind === "aborted" || outcome.kind === "held") return null;
  try {
    // Bound to the batch the tail acted on: a re-park on a fresh batch keeps the attempt, and a stale
    // tail must not settle over it.
    await ctx.runMutation(internal.setUpExecutor.settle, {
      ...settleArgs(outcome, args),
      batchId: args.batchId,
    });
  } catch {
    // A settle that never lands leaves the row parked: Match Cards can be answered again.
  }
  return null;
}
