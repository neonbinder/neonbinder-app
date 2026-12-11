/**
 * NEO-771 — the football sync's own ops state (`footballSyncState`): one row
 * per pass, each with its own lease, kept apart from `mlbSyncState` so the MLB
 * pass union, its lease and its history row stay untouched (D11).
 *
 * Internal only, never shown to a collector, never drained by the set-builder
 * reset, and holding no NB-catalogue id. NEO-772 added the college passes (their
 * own lease on `collegeRosters`), the CFBD month counter, the staged-blob id and
 * the college history record.
 *
 * Pure: imported by `schema.ts`, so it may not import `_generated/server`.
 */
import { v, type Infer } from "convex/values";
import { mlbSyncLastRunValidator } from "../mlbSyncSuggestion";

/** What `footballSyncState.pass` may hold. */
export const footballSyncPassValidator = v.union(
  v.literal("nflRosters"), // carries the run lease (LEASE_PASS)
  v.literal("nflCoaches"),
  v.literal("nflCoachHistory"), // the one-time armed history (D18)
  // NEO-772 (P1): college is its own run with its own lease. `collegeRosters`
  // carries the college lease, the CFBD month counter and the staged blob.
  v.literal("collegeRosters"),
  v.literal("collegeCoaches"),
  v.literal("collegeHistory"), // the one-time armed college history (P11)
);

export type FootballSyncPass = Infer<typeof footballSyncPassValidator>;

/** The most skipped (season, team, coach) entries the history record lists (= MLB_HISTORY_SKIPPED_MAX). */
export const FOOTBALL_HISTORY_SKIPPED_MAX = 300;
/** The most failure messages the history record keeps per season (= MLB_HISTORY_SEASON_FAILURES_MAX). */
export const FOOTBALL_HISTORY_SEASON_FAILURES_MAX = 3;

/**
 * The source-neutral record of one pass's last run: `mlbSyncState.lastRun`'s
 * fields, spread from its validator (never retyped), plus the season the night
 * read. F3: the take-off undoes the season the night last read, not the
 * calendar's (`mlbSyncSuggestions.footballUndoSeason`). MLB's row is untouched.
 */
export const syncLastRunValidator = v.object({
  ...mlbSyncLastRunValidator.fields,
  /** The season S the night read; absent when its season read failed. */
  season: v.optional(v.number()),
});

/**
 * D18 — the one-time coach history run's record, on the `nflCoachHistory`
 * row. `cursor` is the last season finished; a stopped run resumes at
 * `cursor + 1` (the `mlbSyncHistoryValidator` shape). `skipped` is capped at
 * `FOOTBALL_HISTORY_SKIPPED_MAX`; `skippedTotal` is the uncapped count.
 */
export const footballCoachHistoryValidator = v.object({
  runId: v.string(),
  fromSeason: v.number(),
  toSeason: v.number(),
  dryRun: v.boolean(),
  loadStartedAt: v.number(),
  cursor: v.optional(v.number()),
  done: v.boolean(),
  seasons: v.array(
    v.object({
      season: v.number(),
      outcome: v.union(v.literal("ok"), v.literal("partial"), v.literal("failed")),
      /** Played games counted. */
      gamesRead: v.number(),
      /** (coach, team) pairs written or planned. */
      coachTeamSeasons: v.number(),
      counts: v.record(v.string(), v.number()),
      /** Each cut by `truncateSyncError`, at most FOOTBALL_HISTORY_SEASON_FAILURES_MAX. */
      failures: v.array(v.string()),
    }),
  ),
  skipped: v.array(
    v.object({
      season: v.number(),
      /** The nflverse code with no NB era row. */
      teamCode: v.string(),
      /** The games.csv string (server-only ops state). */
      coach: v.string(),
      reason: v.string(),
    }),
  ),
  skippedTotal: v.number(),
});

export type FootballCoachHistory = Infer<typeof footballCoachHistoryValidator>;

// ---------------------------------------------------------------------------
// NEO-772 — the college run (CFBD)
// ---------------------------------------------------------------------------

/**
 * P3 — the CFBD calls reserved in one UTC calendar month, on the
 * `collegeRosters` row. A reserve before every HTTP attempt (the retry
 * included) adds one and is never given back; a reserve in a new month starts
 * the count again. `month` is `cfbdMonthKey(now)`.
 */
export const cfbdCallsValidator = v.object({
  month: v.string(),
  calls: v.number(),
});

export type CfbdCalls = Infer<typeof cfbdCallsValidator>;

/** The UTC calendar month `now` falls in, as "YYYY-MM" (CFBD resets on the 1st, UTC). */
export function cfbdMonthKey(now: number): string {
  const d = new Date(now);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * P2 — the one slim CFBD blob a run has in file storage, on the `collegeRosters`
 * row (the lease row, so one run at a time holds it). Recorded when the fetch
 * stores it, cleared when the run deletes it; a run that finds another run's
 * entry here deletes that orphan first. Transient input, never NB data.
 */
export const cfbdStagedBlobValidator = v.object({
  runId: v.string(),
  storageId: v.id("_storage"),
});

export type CfbdStagedBlob = Infer<typeof cfbdStagedBlobValidator>;

/** The most waiting schools and unmatched team strings the college history record lists, each. */
export const COLLEGE_HISTORY_LISTED_MAX = 300;
/** The most failure messages the college history record keeps per season. */
export const COLLEGE_HISTORY_SEASON_FAILURES_MAX = FOOTBALL_HISTORY_SEASON_FAILURES_MAX;

/**
 * P11 — the one-time college history run's record, on the `collegeHistory`
 * row: `footballCoachHistoryValidator`'s shape with the college lists. `cursor`
 * is the last season finished; a stopped run resumes at `cursor + 1` (the
 * per-team phase and offset inside a season travel in the step's arguments,
 * as in `footballCoachHistory`).
 *
 * - `waiting`: P5, an FBS or FCS school with no NB team linked by
 *   `cfbdTeamId`; its rows waited. One entry per school over the whole run.
 * - `unmatched`: D8, a roster `team` string with no `/teams` match; its rows
 *   were skipped. One entry per string over the whole run.
 * - Each list is capped at `COLLEGE_HISTORY_LISTED_MAX`; its `...Total` is the
 *   uncapped count of distinct entries. Counted-only skips (a school of another
 *   classification, `skippedNotFbsFcs`) live in each season's `counts`.
 */
export const collegeHistoryValidator = v.object({
  runId: v.string(),
  fromSeason: v.number(),
  toSeason: v.number(),
  dryRun: v.boolean(),
  loadStartedAt: v.number(),
  cursor: v.optional(v.number()),
  done: v.boolean(),
  seasons: v.array(
    v.object({
      season: v.number(),
      outcome: v.union(v.literal("ok"), v.literal("partial"), v.literal("failed")),
      /** Roster rows read for the season (one per CFBD id, the first wins). */
      rosterRows: v.number(),
      /** Head-coach season rows read that count (`games > 0`, P8). */
      coachRows: v.number(),
      /** Linked NB teams the season's per-team phases walked. */
      teams: v.number(),
      counts: v.record(v.string(), v.number()),
      /** Each cut by `truncateSyncError`, at most COLLEGE_HISTORY_SEASON_FAILURES_MAX. */
      failures: v.array(v.string()),
    }),
  ),
  waiting: v.array(
    v.object({
      cfbdTeamId: v.number(),
      /** CFBD's `school` (server-only ops state). */
      school: v.string(),
      firstSeason: v.number(),
      lastSeason: v.number(),
      /** Roster and coach rows that waited on it. */
      rows: v.number(),
    }),
  ),
  waitingTotal: v.number(),
  unmatched: v.array(
    v.object({
      /** The roster row's `team` string, as CFBD wrote it (server-only ops state). */
      team: v.string(),
      firstSeason: v.number(),
      lastSeason: v.number(),
      rows: v.number(),
    }),
  ),
  unmatchedTotal: v.number(),
});

export type CollegeHistory = Infer<typeof collegeHistoryValidator>;
