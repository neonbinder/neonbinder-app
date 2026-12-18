/**
 * NEO-834 — the NBA / WNBA nightly's own ops state (`basketballSyncState`),
 * shared with the college nightly (NEO-835): one row per pass of one ESPN
 * league, each with its own record, a sibling of `footballSyncState` and
 * `npbSyncState` so neither's pass union is touched.
 *
 * Internal only, never shown to a collector, never drained by the set-builder
 * reset, and holding no NB-catalogue id.
 *
 * Year rule: every field named `season`, `fromSeason`, `toSeason`,
 * `firstSeason`, `lastSeason` or `cursor` is NB's stint year. The source's own
 * number is stored only as `sourceSeason` (an NBA `rosters_2027` file gives
 * `season: 2026, sourceSeason: 2027`; the two are equal on a WNBA row). So
 * `lastRun.season` is the year Remove Sync Links takes back.
 *
 * NEO-835, the college rows: every one of those fields is the file's label L,
 * the season's ENDING year (2026-27 is 2027), which is the stint's `toYear`; the
 * stint is `{L-1, L}`. L-1 is never stored, the span gives it
 * (`seasonSpanOfSource`). So a history's `fromSeason`/`toSeason` are labels,
 * never one stint's `fromYear`/`toYear`, and `lastRun.sourceSeason` is always
 * written and equals `season`. Never pass a college label through the pro
 * `stintYear()`, which subtracts one for the NBA.
 *
 * Pure: imported by `schema.ts`, so it may not import `_generated/server`.
 */
import { v, type Infer } from "convex/values";
import { syncLastRunValidator } from "../footballSync/state";

/** What `basketballSyncState.pass` may hold. One row is one pass of one league. */
export const basketballSyncPassValidator = v.union(
  v.literal("nbaRosters"), // carries the pro run lease (LEASE_PASS)
  v.literal("wnbaRosters"),
  v.literal("nbaCoaches"),
  v.literal("wnbaCoaches"),
  v.literal("nbaCoachHistory"), // one-time, armed
  v.literal("wnbaCoachHistory"), // one-time, armed
  v.literal("wnbaRosterHistory"), // one-time, armed
  // NEO-835: college. Every season field on these rows is the label L; the stint is {L-1, L}.
  v.literal("mcbbRosters"), // carries the college lease and the staged blob
  v.literal("wcbbRosters"),
  v.literal("mcbbCoaches"),
  v.literal("wcbbCoaches"),
  v.literal("mcbbRosterHistory"), // one-time, armed
  v.literal("wcbbRosterHistory"), // one-time, armed
);
export type BasketballSyncPass = Infer<typeof basketballSyncPassValidator>;

/** `syncLastRunValidator` (`season` = the stint year) plus the source's own label. */
export const basketballLastRunValidator = v.object({
  ...syncLastRunValidator.fields,
  sourceSeason: v.optional(v.number()),
});

/** The most skipped entries a history record lists (= FOOTBALL_HISTORY_SKIPPED_MAX / COLLEGE_HISTORY_LISTED_MAX). */
export const BASKETBALL_HISTORY_LISTED_MAX = 300;
/** The most failure messages a history record keeps per season (= FOOTBALL_HISTORY_SEASON_FAILURES_MAX). */
export const BASKETBALL_HISTORY_SEASON_FAILURES_MAX = 3;

const historyHead = {
  runId: v.string(),
  fromSeason: v.number(),
  toSeason: v.number(),
  dryRun: v.boolean(),
  loadStartedAt: v.number(),
  cursor: v.optional(v.number()), // last season finished; a resume starts at cursor + 1
  done: v.boolean(),
};
const outcome = v.union(v.literal("ok"), v.literal("partial"), v.literal("failed"));

/** Port of `footballCoachHistoryValidator`; only the two coach-history rows have it. */
export const basketballCoachHistoryValidator = v.object({
  ...historyHead,
  seasons: v.array(
    v.object({
      season: v.number(),
      sourceSeason: v.number(), // ESPN's season number
      outcome,
      teamsRead: v.number(),
      coachTeamSeasons: v.number(),
      counts: v.record(v.string(), v.number()),
      failures: v.array(v.string()),
    }),
  ),
  skipped: v.array(
    v.object({
      season: v.number(),
      espnTeamId: v.string(), // in the row's league
      coach: v.string(), // server-only ops state
      reason: v.string(),
    }),
  ),
  skippedTotal: v.number(),
});
export type BasketballCoachHistory = Infer<typeof basketballCoachHistoryValidator>;

/** Port of `collegeHistoryValidator` without coaches and `unmatched` (rows carry a team id, never a name). */
export const wnbaRosterHistoryValidator = v.object({
  ...historyHead,
  seasons: v.array(
    v.object({
      season: v.number(),
      outcome,
      rosterRows: v.number(), // distinct (athlete, team) after dropping did_not_play
      teams: v.number(),
      counts: v.record(v.string(), v.number()),
      failures: v.array(v.string()),
    }),
  ),
  waiting: v.array(
    v.object({
      espnTeamId: v.string(),
      team: v.string(),
      firstSeason: v.number(),
      lastSeason: v.number(),
      rows: v.number(),
    }),
  ),
  waitingTotal: v.number(),
});
export type WnbaRosterHistory = Infer<typeof wnbaRosterHistoryValidator>;

/** The pass row holding the college run's one lease and one staged blob. */
export const COLLEGE_BASKETBALL_LEASE_PASS = "mcbbRosters" satisfies BasketballSyncPass;

/** The one slim blob a college run has in file storage. Transient input, never NB data. */
export const basketballStagedBlobValidator = v.object({
  runId: v.string(),
  storageId: v.id("_storage"),
});
export type BasketballStagedBlob = Infer<typeof basketballStagedBlobValidator>;

/**
 * The WNBA record's shape, seasons as labels. `rosterRows` keeps did_not_play
 * rows; `loadStartedAt` is the run's start, not each season's (one person's
 * seasons are written together), and `cursor` is a label.
 */
export const collegeRosterHistoryValidator = wnbaRosterHistoryValidator;
export type CollegeRosterHistory = Infer<typeof collegeRosterHistoryValidator>;
