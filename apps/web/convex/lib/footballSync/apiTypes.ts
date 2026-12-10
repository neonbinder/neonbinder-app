/**
 * NEO-771 (S3, moved here in S4) — the parsed shapes the nflverse adapter
 * (`adapters/nflverse.ts`) hands the football sync, and that the pure rules in
 * this folder read. Type-only, the twin of `lib/mlbSync/apiTypes.ts`: a rule
 * never sees a raw CSV record.
 *
 * Optional fields are absent when the file leaves them blank or writes
 * something that does not narrow; nothing is guessed.
 */

/** One row of `roster_{season}.csv`: this player was on this team in this season (D3). */
export type NflverseRosterRow = {
  season: number;
  /** nflverse team code (`CHI`). */
  team: string;
  /** ACT, DEV, RES, CUT, INA, RET, TRD, ... as written. */
  status: string;
  fullName: string;
  gsisId: string;
  espnId?: string;
  /** `YYYY-MM-DD`. */
  birthDate?: string;
};

/** One row of games.csv, for head coaches (D18). A game with no scores has not been played. */
export type NflverseGame = {
  gameId: string;
  season: number;
  week: number;
  /** REG, WC, DIV, CON, SB as written. */
  gameType: string;
  awayTeam: string;
  homeTeam: string;
  awayScore?: number;
  homeScore?: number;
  /** The coach's name exactly as the file writes it (the `nflverseCoach` key, D2). */
  awayCoach?: string;
  homeCoach?: string;
};

/** One row of teams_colors_logos.csv, read only for an unknown code (D7). */
export type NflverseTeam = {
  abbr: string;
  name: string;
  nick?: string;
};

/** One row of players.csv, for the one-time link script (D9). */
export type NflversePlayer = {
  gsisId: string;
  displayName: string;
  firstName?: string;
  lastName?: string;
  espnId?: string;
  birthDate?: string;
  position?: string;
  rookieSeason?: number;
  lastSeason?: number;
  latestTeam?: string;
  status?: string;
};
