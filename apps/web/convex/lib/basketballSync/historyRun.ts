/**
 * NEO-834 (A5) - what the three one-time basketball history runs share, pure:
 * the failure line a run keeps and the `lastRun` a record carries. Ports of the
 * private `pushFailure` and `lastRunOf` in `footballCoachHistory.ts` and
 * `collegeHistory.ts` (the two are identical bar the state type they name), over
 * the two fields they read.
 *
 * Pure and env-free.
 */
import { addCounts, emptyCounts, lastRunCounts } from "../mlbSync/runCounts";
import { MLB_SYNC_DETAIL_FAILURES_MAX, truncateSyncError } from "../mlbSyncSuggestion";

export type HistoryRunHead = { startedAt: number; dryRun: boolean };
export type HistoryTotals = { totals: Record<string, number>; failures: string[] };
export type HistoryOutcome = "ok" | "partial" | "failed";

export function pushHistoryFailure(state: { failures: string[] }, line: string): void {
  if (state.failures.length < MLB_SYNC_DETAIL_FAILURES_MAX) state.failures.push(truncateSyncError(line));
}

export function historyLastRun(
  run: HistoryRunHead,
  state: HistoryTotals,
  outcome: HistoryOutcome | undefined,
  finishedAt: number | undefined,
  error?: string,
) {
  const totals = addCounts(emptyCounts(), state.totals);
  return {
    startedAt: run.startedAt,
    ...(finishedAt !== undefined ? { finishedAt } : {}),
    ...(outcome ? { outcome } : {}),
    counts: lastRunCounts(totals),
    ...(error !== undefined ? { error: truncateSyncError(error) } : {}),
    detail: {
      counts: { ...state.totals },
      failures: state.failures.slice(0, 25).map(truncateSyncError),
      dryRun: run.dryRun,
    },
  };
}
