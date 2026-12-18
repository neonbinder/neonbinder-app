/**
 * NEO-907 — the shapes the NHL adapters return and the pure hockey rules read.
 *
 * Ids are strings, as the source sends them. A season is its START year: the
 * 2026-27 season is 2026. `null` means the source did not say; a reader never
 * fills a gap with a guess.
 */

/** One player who dressed for one team in one season (release file, deduped). */
export type NhlSeasonPlayer = {
  nhlPlayerId: string;
  fullName: string;
  firstName: string | null;
  lastName: string | null;
  nhlTeamId: string;
  teamAbbrev: string;
  season: number;
  /** ISO date of the player's latest game for this team in the file. */
  lastGameDate: string | null;
};

/** The facts read from one player's own page. */
export type NhlPlayerFacts = {
  nhlPlayerId: string;
  firstName: string;
  lastName: string;
  birthDate: string | null;
};

/** One draft pick. A pick with no id yet is returned with `null`. */
export type NhlDraftPick = {
  nhlPlayerId: string | null;
  fullName: string;
  birthDate: string | null;
  draftYear: number;
  overallPick: number | null;
};

/** One coach's identity. `nhlPlayerId` is set when he also has a player record. */
export type NhlCoach = {
  nhlCoachId: string;
  nhlPlayerId: string | null;
  fullName: string;
  birthDate: string | null;
};

/** One coach's regular-season record with one franchise. */
export type NhlCoachFranchiseRecord = {
  nhlCoachId: string;
  nhlPlayerId: string | null;
  coachName: string;
  franchiseId: string;
  startSeason: number;
  endSeason: number;
  /** How many seasons he coached in; fewer than the span means a gap. */
  seasons: number;
};

/** One franchise's dated coaching history, as the source's HTML. */
export type NhlFranchiseCoachingHistory = {
  franchiseId: string;
  html: string;
};

/** Which team id a franchise played under, by season. `lastSeason` null = current. */
export type NhlFranchiseTeam = {
  franchiseId: string;
  nhlTeamId: string;
  firstSeason: number;
  lastSeason: number | null;
};
