/**
 * NEO-907 — the NHL nightly's own ops state (`hockeySyncState`): one row per
 * pass, each with its own record, a sibling of `basketballSyncState`.
 *
 * Internal only, never shown to a collector, never drained by the set-builder
 * reset, and holding no NB-catalogue id.
 *
 * Year rule: every field named `season`, `fromSeason`, `toSeason`,
 * `firstSeason` or `lastSeason` is NB's stint year, the season's START year
 * (2026-27 is 2026). The roster file's own label, the ENDING year, is stored
 * only as `sourceSeason` (`season: 2026, sourceSeason: 2027`); the NHL's
 * eight-digit season id is never stored. The `nhlDraft` row is the one
 * exception: its `lastRun.season` is the draft's calendar year, and no stint
 * comes from it, so a take-off reads the `nhlRosters` row's season, never this.
 *
 * Every pass is the NHL's. Another hockey league adds passes (and a lease) of
 * its own, never a row here under an `nhl` name.
 *
 * Pure: imported by `schema.ts`, so it may not import `_generated/server`.
 */
import { v, type Infer } from "convex/values";
import { syncLastRunValidator } from "../footballSync/state";

/** What `hockeySyncState.pass` may hold. */
export const hockeySyncPassValidator = v.union(
  v.literal("nhlRosters"), // carries the run lease (HOCKEY_LEASE_PASS)
  v.literal("nhlDraft"),
  v.literal("nhlCoaches"),
  v.literal("nhlRosterHistory"), // one-time, armed
  v.literal("nhlCoachHistory"), // one-time, armed
);
export type HockeySyncPass = Infer<typeof hockeySyncPassValidator>;

/** The pass row holding the one lease the nightly and both histories take. */
export const HOCKEY_LEASE_PASS = "nhlRosters" satisfies HockeySyncPass;

/** `syncLastRunValidator` (`season` = the stint year) plus the roster file's own label. */
export const hockeyLastRunValidator = v.object({
  ...syncLastRunValidator.fields,
  sourceSeason: v.optional(v.number()),
});

/** The most entries each list of a history record keeps (= BASKETBALL_HISTORY_LISTED_MAX). */
export const HOCKEY_HISTORY_LISTED_MAX = 300;
/** The most failure messages a history record keeps per season or team (= BASKETBALL_HISTORY_SEASON_FAILURES_MAX). */
export const HOCKEY_HISTORY_FAILURES_MAX = 3;

const historyHead = {
  runId: v.string(),
  fromSeason: v.number(),
  toSeason: v.number(),
  dryRun: v.boolean(),
  /** A resumed run passes the first run's value, so its own new players still read as this run's. */
  loadStartedAt: v.number(),
  done: v.boolean(),
};
const outcome = v.union(v.literal("ok"), v.literal("partial"), v.literal("failed"));

/** An NHL team id no single NB row holds for the season: its rows waited. One entry per id over the run. */
const waiting = v.array(
  v.object({
    nhlTeamId: v.string(),
    /** The file's abbreviation; the coach records have none. */
    team: v.optional(v.string()),
    firstSeason: v.number(),
    lastSeason: v.number(),
    rows: v.number(),
  }),
);

/**
 * The one-time roster history's record, on the `nhlRosterHistory` row:
 * `wnbaRosterHistoryValidator`'s shape. It walks season by season, oldest first;
 * `cursor` is the last season finished and a stopped run resumes at `cursor + 1`.
 * The team offset inside a season, and that season's rows, travel in the step's
 * arguments: the file is read down to its player-team pairs (about 1,200 a
 * season), so nothing is staged in file storage.
 */
export const hockeyRosterHistoryValidator = v.object({
  ...historyHead,
  cursor: v.optional(v.number()),
  seasons: v.array(
    v.object({
      season: v.number(),
      sourceSeason: v.number(), // the file's label
      outcome,
      rosterRows: v.number(), // distinct (player, team) pairs read
      teams: v.number(),
      /** Counted-only skips (a player whose own page could not be read) live here. */
      counts: v.record(v.string(), v.number()),
      failures: v.array(v.string()),
    }),
  ),
  waiting,
  waitingTotal: v.number(),
});
export type HockeyRosterHistory = Infer<typeof hockeyRosterHistoryValidator>;

/**
 * The one-time head-coach history's record, on the `nhlCoachHistory` row. It
 * walks NHL TEAM by team, not season by season as basketball's does: a coach's
 * seasons are written as whole stints (`coachStints`), because a season-by-season
 * walk would split a stint at the lockout year. So `cursor` is the last NHL team
 * id finished, and a stopped run resumes at the next id in number order
 * (`coachStints`' own). All of the source is a handful of reads, so a resume
 * reads it again and plans afresh. `fromSeason` and `toSeason` are the seasons
 * the run covers, never a place in the walk.
 */
export const hockeyCoachHistoryValidator = v.object({
  ...historyHead,
  cursor: v.optional(v.string()),
  teams: v.array(
    v.object({
      nhlTeamId: v.string(),
      outcome,
      stints: v.number(),
      coachSeasons: v.number(),
      counts: v.record(v.string(), v.number()),
      failures: v.array(v.string()),
    }),
  ),
  /** Coach records whose seasons could not be settled (`planCoachSeasons`' `skipped`), for hand entry. */
  skipped: v.array(
    v.object({
      nhlCoachId: v.string(),
      coach: v.string(), // server-only ops state
      franchiseId: v.string(),
      firstSeason: v.number(),
      lastSeason: v.number(),
      seasons: v.number(), // how many the source says he coached
      reason: v.string(),
      detail: v.optional(v.string()),
    }),
  ),
  skippedTotal: v.number(),
  waiting,
  waitingTotal: v.number(),
});
export type HockeyCoachHistory = Infer<typeof hockeyCoachHistoryValidator>;
