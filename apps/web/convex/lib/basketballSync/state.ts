/**
 * NEO-834 — the NBA / WNBA nightly's own ops state (`basketballSyncState`): one
 * row per pass of one ESPN league, each with its own record, a sibling of
 * `footballSyncState` and `npbSyncState` so neither's pass union is touched.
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
