/**
 * NEO-677 — the parsed shapes the MLB Stats API adapter hands the sync, and
 * that the pure rules in this folder read. Pure and type-only: the adapter
 * (`adapters/mlbStatsApi.ts`) parses the wire JSON into these, a rule never
 * sees raw JSON.
 *
 * Only facts the sync uses are kept (licence: facts only, nothing else is
 * requested, see the adapter's `fields=`).
 */

/** One sport's current season (`/seasons?sportId=`). `seasonId` is a number here (a string on the wire). */
export type MlbSeason = {
  seasonId: number;
  seasonStartDate?: string;
  regularSeasonStartDate?: string;
  regularSeasonEndDate?: string;
  seasonEndDate?: string;
};

/** One club or affiliate from `/teams`. */
export type MlbApiTeam = {
  id: number;
  name: string;
  /** The nickname ("Mud Hens"), the splitter's hint. */
  teamName?: string;
  /** Read for nothing; the Location comes from the splitter. Kept for the report. */
  locationName?: string;
  season?: number;
  leagueId?: number;
  leagueName?: string;
  sportId?: number;
  parentOrgId?: number;
  active?: boolean;
};

/** One row of a team's roster. */
export type MlbRosterEntry = {
  personId: number;
  fullName: string;
  birthDate?: string;
  /** `status.code`: A, TR, RL, FA, RA, ... Not used by a rule yet. */
  statusCode?: string;
};

/**
 * One row of a team's coach roster (`rosterType=coach`). `jobId` is MLB's job
 * code ("MNGR", "NTRM", "COAB", ...); only `managers.ts` reads it.
 */
export type MlbCoachEntry = {
  personId: number;
  fullName: string;
  birthDate?: string;
  jobId: string;
};

/** One pick of a draft (`/draft/{year}`): facts only, no school, bonus or scouting data. */
export type MlbDraftPick = {
  personId: number;
  fullName: string;
  birthDate?: string;
};

/** One transaction row that names a person. */
export type MlbTransaction = {
  id: number;
  personId?: number;
  fromTeamId?: number;
  toTeamId?: number;
  date?: string;
  typeCode?: string;
  description?: string;
};

/** A person from `/people` or `/people/changes`. */
export type MlbPerson = {
  id: number;
  fullName?: string;
  birthDate?: string;
};

/** A person's career team ids from `/people?hydrate=rosterEntries`: every MLBAM team id on a roster entry, deduped, at most 128. */
export type MlbCareerTeams = { id: number; teamIds: number[] };
