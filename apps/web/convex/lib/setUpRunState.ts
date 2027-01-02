/**
 * NEO-940 — what a Set Up run row says about WHO its builds and fetch act as, and the numbers the
 * server executor (`setUpExecutor.ts`) keeps. Pure reads and the two writers of the actor field, so
 * `setUp.ts`, `setUpFetch.ts`, `marketplaceFetchCache.ts` and the executor share one definition and
 * none of them can import another's server graph.
 *
 * ## The actor
 *
 * The actor is whoever last pressed Go or Retry, or started the fetch: the userId `requireAdmin`
 * returned in `setUp.go`, `setUp.retry` or `setUpFetch.start`, written by `stampActor`. It is never
 * an argument, never taken from a scheduler arg, and read in one place, `effectiveActorOf`. Absence
 * has exactly one reading each:
 *
 *   actorUserId set         -> that user
 *   actorCleared            -> nobody (a refused actor is cleared; the tombstone stops the fallback)
 *   neither                 -> a run written before this deployed: `startedByUserId` (the user who
 *                              started the run, from `requireAdmin`)
 *
 * A run is inserted with the tombstone (`ensureRunState`), so "neither" is only ever a pre-deploy
 * row. DELETE THE LEGACY FALLBACK once `IDLE_PURGE_MS` (7 days) has passed since this deployed: every
 * such run is purged by then.
 *
 * `clearActor` is the only writer that unsets the actor, and it sets the tombstone in the same patch
 * (a test greps the source for any other write that unsets the field).
 */

import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

/** The sentence a job fails with when its actor can no longer build (B2). */
export const ACTOR_REFUSED_FAILURE =
  "The admin who started this build can no longer build. Press Retry.";

/** The sentence a job fails with after its third stranded lap (B2). */
export const STRANDED_FAILURE = "This row stopped three times before it finished. Press Retry.";

/** NEO-1013 — the sentence a job fails with when the third lap also ended in a redacted server error. */
export const SERVER_ERROR_FAILURE =
  "NeonBinder's server hit an error on this row three times. Press Retry to try again.";

/** Stranded laps a job may have before the next one fails it (the third lap fails). */
export const MAX_STRANDED_LAPS = 3;

/**
 * How long a held parallel keeps being re-checked after the run last moved (a job reported, was
 * retried, skipped or started; `kick` restarts it): 10 minutes. Past it the pump stops and only a
 * `kick` starts it again. An executor mechanic (the browser watched a subscription instead).
 */
export const HELD_WINDOW_MS = 10 * 60 * 1000;

/**
 * A held parallel's re-check delay: production's number (the browser picker's `HELD_RETRY_MS`, removed in
 * NEO-940), 10 seconds.
 */
export const HELD_RETRY_MS = 10_000;

/**
 * How often a running worker renews its job's lease: production's number (the browser picker's
 * `RENEW_MS`, removed in NEO-940): 3 minutes against the 10-minute lease.
 */
export const RENEW_MS = 3 * 60 * 1000;

/** Wait before a lap that never reached the build (Clerk down, limiter refusal) is tried again. */
export const STRANDED_RETRY_MS = 30_000;

/**
 * How long one actor's executor session is used before it is rotated (a new one created, the old one
 * revoked): 24 hours. Clerk's own session life is 7 days (`expire_at`); this keeps the stored session
 * well inside it.
 */
export const EXECUTOR_SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * How long a creator holds an actor's creation claim (`executorActorSessions.creatingUntil`): longer than
 * a sign-in takes, short enough that a creator that died is taken over within the minute.
 */
export const EXECUTOR_SESSION_CLAIM_MS = 60 * 1000;

/**
 * The executor's kill switch (S1): on, the pump schedules nothing and no session is created, so jobs
 * stay queued and `set_setup` says builds are paused. Env `SET_UP_EXECUTOR_PAUSED` = "1" or "true".
 */
export function executorPaused(): boolean {
  const flag = process.env.SET_UP_EXECUTOR_PAUSED?.trim().toLowerCase();
  return flag === "1" || flag === "true";
}

/** Who a run's builds and fetch act as: `null` = nobody (the actor was cleared). */
export function effectiveActorOf(
  run: Pick<Doc<"setUpRuns">, "actorUserId" | "actorCleared" | "startedByUserId">,
): string | null {
  if (run.actorUserId !== undefined) return run.actorUserId;
  if (run.actorCleared === true) return null;
  // Legacy (a run written before NEO-940 deployed): the starter, read only.
  return run.startedByUserId;
}

/**
 * Stamps the actor: `userId` MUST be what `requireAdmin` returned in the calling public mutation.
 * Unsets the tombstone in the same patch. Called only by `setUp.go`, `setUp.retry` and
 * `setUpFetch.start`; `kick`, the MCP's answer tools and every internal function never call it.
 */
export async function stampActor(
  ctx: Pick<MutationCtx, "db">,
  run: Pick<Doc<"setUpRuns">, "_id">,
  userId: string,
): Promise<void> {
  await ctx.db.patch(run._id, { actorUserId: userId, actorCleared: undefined });
}

/** Clears the actor and sets the tombstone in one patch: the only place `actorUserId` is unset. */
export async function clearActor(
  ctx: Pick<MutationCtx, "db">,
  run: Pick<Doc<"setUpRuns">, "_id">,
): Promise<void> {
  await ctx.db.patch(run._id, { actorUserId: undefined, actorCleared: true });
}

/** The fetch driver's state on the run, with the defaults an absent field means. */
export type FetchDriverState = {
  listsState: "running" | "done" | "failed";
  asks: number;
  settledAsk: number;
  askAgain: boolean;
  retrying: boolean;
};

export function fetchDriverStateOf(
  run: Pick<
    Doc<"setUpRuns">,
    "fetchListsState" | "fetchAsks" | "fetchSettledAsk" | "fetchAskAgain" | "fetchRetrying"
  >,
): FetchDriverState {
  return {
    listsState: run.fetchListsState ?? "running",
    asks: run.fetchAsks ?? 0,
    settledAsk: run.fetchSettledAsk ?? -1,
    askAgain: run.fetchAskAgain ?? false,
    retrying: run.fetchRetrying ?? false,
  };
}
