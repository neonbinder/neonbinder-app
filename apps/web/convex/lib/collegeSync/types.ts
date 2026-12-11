/**
 * NEO-772 (C3) — the plain shapes the pure college rules read: the slim
 * blob's rows (P2), after the adapter has joined each roster `team` string to
 * the same season's `/teams` `school` (D8). Type-only, the twin of
 * `lib/footballSync/apiTypes.ts`: a rule never sees a raw CFBD record.
 *
 * Personal fields (hometown, height, weight, recruit ids) are dropped at the
 * adapter and are not here.
 */

/**
 * CFBD's `classification` as the `/teams` response writes it: `fbs`, `fcs`,
 * `ii`, `ii/iii`, `iii`. Never guessed or normalised here: only the exact
 * words `fbs` and `fcs` create people (D8 step 4).
 */
export type CfbdClassification = string;

/** One `/roster` row after the join: this man was on this team in the season. */
export type CollegeRosterRow = {
  /** CFBD's athlete id as canonical decimal text (the `cfbdAthleteId` key). */
  cfbdId: string;
  /** `firstName lastName`, as the adapter joined them. */
  name: string;
  /** The joined `/teams` id (`teams.externalIds.cfbdTeamId`). */
  cfbdTeamId: number;
  classification: CfbdClassification;
};

/** One `/coaches` season row for the season asked for (D19). */
export type CollegeCoachRow = {
  /** CFBD's coach id (a number at the source; stored as its decimal text). */
  coachId: number;
  /** `firstName lastName`. */
  name: string;
  /** `seasons[].teamId`: the `/teams` id, so no school-string join. */
  teamId: number;
  /** Games the season row says he coached. */
  games: number;
};
