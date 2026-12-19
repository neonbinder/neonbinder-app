/**
 * NEO-677 — what a night counts, pure. Every number is a COUNT: no name, id or
 * row reaches the summary, the log line or the PostHog event (CLAUDE.md, the
 * observability rule). The same shape is added up across chunks, steps and the
 * two phases of a night (plan, then apply), so a counter has one meaning
 * everywhere.
 *
 * Pure and env-free.
 */
import type { MlbSyncPass } from "../mlbSyncSuggestion";
import type { SafetyCounts } from "./safetyStop";

export const COUNT_KEYS = [
  "fetched",
  "failedFetches",
  "playersCreated",
  "teamsCreated",
  "leaguesCreated",
  "teamsLinked",
  "teamsExtended",
  "stintsAdded",
  "stintsExtended",
  "stintsEnded",
  "birthDatesFilled",
  "parentClubsFilled",
  "rehabSkipped",
  "idsSwapped",
  "held",
  "teamsWaiting",
  "suggestionsRaised",
  "suggestionsCleared",
] as const;
export type CountKey = (typeof COUNT_KEYS)[number];
export type SyncCounts = Record<CountKey, number>;

export const SYNC_PASSES: readonly MlbSyncPass[] = [
  "teams",
  "rosters",
  "people",
];
export type RunCounts = Record<MlbSyncPass, SyncCounts>;

export function emptyCounts(): SyncCounts {
  const out = {} as SyncCounts;
  for (const key of COUNT_KEYS) out[key] = 0;
  return out;
}

export function emptyRunCounts(): RunCounts {
  return {
    teams: emptyCounts(),
    rosters: emptyCounts(),
    people: emptyCounts(),
  };
}

/** `a` plus `b` (a partial record: a key it lacks adds nothing). Returns a new object. */
export function addCounts(
  a: SyncCounts,
  b: Partial<Record<string, number>>,
): SyncCounts {
  const out = { ...a };
  for (const key of COUNT_KEYS) out[key] = a[key] + (b[key] ?? 0);
  return out;
}

export function addToPass(
  run: RunCounts,
  pass: MlbSyncPass,
  b: Partial<Record<string, number>>,
): RunCounts {
  return { ...run, [pass]: addCounts(run[pass], b) };
}

export function sumRun(run: RunCounts): SyncCounts {
  return SYNC_PASSES.reduce(
    (acc, pass) => addCounts(acc, run[pass]),
    emptyCounts(),
  );
}

/**
 * The four numbers the safety stop reads (BC1). NEO-817: a swapped id is a row
 * that used to raise a question every night, so the stop counts it with the
 * suggestions (`suggestionsRaised + idsSwapped`, against the same limit). Only
 * this comparison reads the sum; the stored and shown counts keep the two apart.
 */
export function safetyCountsOf(total: SyncCounts): SafetyCounts {
  return {
    playersCreated: total.playersCreated,
    teamsCreated: total.teamsCreated,
    leaguesCreated: total.leaguesCreated,
    suggestionsRaised: total.suggestionsRaised + total.idsSwapped,
  };
}

/** The shape `mlbSyncState.lastRun.counts` stores (it has fewer, coarser counters). */
export function lastRunCounts(c: SyncCounts) {
  return {
    fetched: c.fetched,
    created: c.playersCreated + c.teamsCreated + c.leaguesCreated,
    updated:
      c.teamsLinked +
      c.teamsExtended +
      c.stintsAdded +
      c.stintsExtended +
      c.stintsEnded +
      c.birthDatesFilled +
      c.parentClubsFilled,
    raised: c.suggestionsRaised,
    cleared: c.suggestionsCleared,
    failedFetches: c.failedFetches,
  };
}

/** One plain sentence of every non-zero counter, for a dry run's summary and the log. */
export function describeCounts(c: SyncCounts): string {
  const parts = COUNT_KEYS.filter((k) => c[k] > 0).map((k) => `${k} ${c[k]}`);
  return parts.length === 0 ? "nothing to do" : parts.join(", ");
}
