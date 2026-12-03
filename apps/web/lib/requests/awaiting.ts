/**
 * NEO-720 — where a Mark-fixed sync request stands, from the owner's own sync
 * record. Pure and env-free: the Convex readers and a test pass the two fields
 * it reads. Nothing is stored: the settle (`requests.settleAwaitingRequests`)
 * clears `awaitingSync` when the cards land, so a request still awaiting after
 * a finished sync means that sync still held one of them.
 */

import type { RequestAwaiting } from "./types";

/**
 * `stillHeld` when the owner's last run FINISHED cleanly (`idle`) after the
 * fix; otherwise `syncToSee` (no run since the fix, a run in flight, a failed
 * run, or no record: the row stays as it was).
 */
export function awaitingStateOf(
  record: { status: "idle" | "running" | "error"; lastRunAt?: number } | null,
  fixedAt: number,
): RequestAwaiting {
  if (record && record.status === "idle" && record.lastRunAt !== undefined && record.lastRunAt > fixedAt) {
    return "stillHeld";
  }
  return "syncToSee";
}
