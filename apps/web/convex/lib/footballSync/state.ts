/**
 * NEO-771 — the football sync's own ops state (`footballSyncState`): one row
 * per pass, each with its own lease, kept apart from `mlbSyncState` so the MLB
 * pass union, its lease and its history row stay untouched (D11).
 *
 * Internal only, never shown to a collector, never drained by the set-builder
 * reset, and holding no NB-catalogue id.
 *
 * Pure: imported by `schema.ts`, so it may not import `_generated/server`.
 */
import { v, type Infer } from "convex/values";
import { mlbSyncLastRunValidator } from "../mlbSyncSuggestion";

/** What `footballSyncState.pass` may hold. PR 2 adds the college passes. */
export const footballSyncPassValidator = v.union(
  v.literal("nflRosters"), // carries the run lease (LEASE_PASS)
  v.literal("nflCoaches"),
  v.literal("nflCoachHistory"), // the one-time armed history (D18)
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
