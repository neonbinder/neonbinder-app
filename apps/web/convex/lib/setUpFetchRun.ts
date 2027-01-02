/**
 * NEO-940 — what the server fetch driver keeps on a Set Up run, and the transitions on it.
 *
 * The Set Up wizard's fetch (`useSetUpFetchDriver`, NEO-691/NEO-754) held its state in the open tab:
 * which lists ask is out, which lines threw, the in-flight set. It now lives on the run row
 * (`fetchAsks`, `fetchSettledAsk`, `fetchListsState`, `fetchAskAgain`, `fetchRetrying`, plus the
 * driver's lease and generation), so a closed tab no longer stops the fetch. This module is the one
 * place those fields change: `setUpFetch.start` (the public door) and the driver's own mutations in
 * `setUpFetchDriver.ts` both call it.
 *
 * Jason (NEO-754, 2026-12-08): "the Fetch step fetches 2-3 lines at a time"; (NEO-691) the fetch starts
 * when the wizard opens. The numbers below are the hook's own, moved as they were.
 */

import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { effectiveStatus, MAX_STATUS_LINES } from "../marketplaceFetchCache";
import { fetchDriverStateOf } from "./setUpRunState";

/** How many checklist lines the driver starts at once (SportLots-side lines: one at a time). */
export const FETCH_LINES_IN_FLIGHT = 3;

/**
 * The driver's lease on the run (`fetchDriverLeaseUntil`): written when `start` schedules a driver and
 * renewed on every tick of the loop (a tick is at most `FETCH_POLL_MS` apart while anything is out).
 * Nothing else reads it: the actor's Clerk session is the admin's, not the run's (`executorSessions.ts`).
 */
export const FETCH_LEASE_MS = 2 * 60 * 1000;

/** How long a driver waits for a settle before it looks at the run again (a new ask is noticed this fast). */
export const FETCH_POLL_MS = 2_000;

/** How often a driver reads the lines again when nothing it started has settled (a retry from another tab). */
export const FETCH_REREAD_MS = 10_000;

/**
 * A lap stops starting new requests after 7 minutes and reschedules itself (`lap + 1`) once what is
 * out has settled, inside the 10-minute action limit (`FETCH_DRAIN_MS` bounds the wait for those).
 */
export const FETCH_LAP_MS = 7 * 60 * 1000;
export const FETCH_DRAIN_MS = 60 * 1000;

/** Laps in a row that never reached the fetch (Clerk down): the third gives up, as a job's third does. */
export const FETCH_STRANDED_LAPS = 3;

/** Wait before a lap that never reached the fetch is tried again. */
export const FETCH_STRANDED_RETRY_MS = 30_000;

type Run = Doc<"setUpRuns">;

/** Is a driver's lease live at `now`? */
export function fetchDriverLive(run: Pick<Run, "fetchDriverLeaseUntil">, now: number): boolean {
  return (run.fetchDriverLeaseUntil ?? 0) > now;
}

/**
 * The number of the next lists ask: the on-open ask is number 0 (an untouched run has none), each ask
 * after it the next number, as the hook counted them.
 */
export function nextAskNumber(run: Pick<Run, "fetchAsks">): number {
  return run.fetchAsks === undefined ? 0 : run.fetchAsks + 1;
}

/**
 * The hook's `arrive()` forgot which lines threw, so those are asked again: a line the driver stored
 * as `failed` with kind `unanswered` goes back to `waiting`. A line that failed with a real kind stays
 * failed (Retry is the operator's call).
 */
export async function resetUnansweredLines(
  ctx: Pick<MutationCtx, "db">,
  setId: Id<"selectorOptions">,
  now: number,
): Promise<void> {
  const headers = await ctx.db
    .query("marketplaceFetchCache")
    .withIndex("by_set_side_key", (q) => q.eq("setId", setId))
    .take(MAX_STATUS_LINES);
  for (const header of headers) {
    if (header.kind !== "checklist" || header.failureKind !== "unanswered") continue;
    if (effectiveStatus(header, now) !== "failed") continue;
    await ctx.db.patch(header._id, { status: "waiting", failureKind: undefined });
  }
}

/** Does the set have a checklist line that reads `failed` (the lines Retry all asks again)? */
export async function hasFailedChecklistLine(
  ctx: Pick<MutationCtx, "db">,
  setId: Id<"selectorOptions">,
  now: number,
): Promise<boolean> {
  const headers = await ctx.db
    .query("marketplaceFetchCache")
    .withIndex("by_set_side_key", (q) => q.eq("setId", setId))
    .take(MAX_STATUS_LINES);
  return headers.some((header) => header.kind === "checklist" && effectiveStatus(header, now) === "failed");
}

/** What the wizard asked of the fetch: `arrive` (open, or arriving at the Fetch step), `listsOnly` or `retryFailed`. */
export type FetchRequest = "arrive" | "listsOnly" | "retryFailed";

/**
 * Applies one request to the run, and says whether a driver must be scheduled (its lease is not live).
 * The hook's three entry points, on the run's own fields:
 *
 *   arrive       `enter()` (and the on-open ask). While the lists call is out it is remembered, once
 *                (`fetchAskAgain`, NEO-718) and runs when that call settles; otherwise it forgets which
 *                lines threw (they are asked again) and asks the lists again.
 *   listsOnly    `askAgain()` (Try again, Map Base's save, Link remaining cards): asks the lists again,
 *                and leaves the lines that threw as they are.
 *   retryFailed  `retryAll()`: asks the lists again when they failed, then every failed line again, one
 *                request at a time (the driver's retry lane). Nothing is marked when no line failed.
 */
export async function applyFetchRequest(
  ctx: Pick<MutationCtx, "db">,
  run: Run,
  request: FetchRequest,
  now: number,
): Promise<{ schedule: boolean; gen: number }> {
  const state = fetchDriverStateOf(run);
  const live = fetchDriverLive(run, now);
  const patch: Partial<Run> = {};
  const askLists = () => {
    patch.fetchAsks = nextAskNumber(run);
    patch.fetchListsState = "running";
    // NEO-1176: when the lists were last asked for, which `setUp.linkRemaining` is gated on.
    patch.lastActivityAt = now;
  };
  if (request === "arrive") {
    if (live && state.listsState === "running") {
      patch.fetchAskAgain = true;
    } else {
      await resetUnansweredLines(ctx, run.setId, now);
      askLists();
    }
  } else if (request === "listsOnly") {
    askLists();
  } else {
    if (state.listsState === "failed") askLists();
    if (await hasFailedChecklistLine(ctx, run.setId, now)) patch.fetchRetrying = true;
  }
  const gen = live ? (run.fetchDriverGen ?? 0) : (run.fetchDriverGen ?? 0) + 1;
  if (!live) {
    patch.fetchDriverLeaseUntil = now + FETCH_LEASE_MS;
    patch.fetchDriverGen = gen;
  }
  await ctx.db.patch(run._id, patch);
  return { schedule: !live, gen };
}
