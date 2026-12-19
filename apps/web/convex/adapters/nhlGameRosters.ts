/**
 * NEO-907 (H1): sportsdataverse's NHL game rosters as the hockey sync's roster
 * input. Public CSV files on GitHub, CC BY 4.0, no key. An input and a link,
 * never NB's truth: nothing here writes anything, and a parsed answer is only
 * ever offered to the pure rules.
 *
 * Same posture as `sportsdataverse.ts`, through the shared `releaseFiles.ts`:
 * an injectable `fetch`, a timeout, ONE retry on a 429 or a 5xx, a byte-bounded
 * read, `{ ok } | { ok: false }` and never a throw, columns read by header
 * name (a missing column or a ragged row fails the whole file). A row whose key
 * field is unusable is skipped and counted in `skipped`.
 *
 * One row of the file is one player who dressed in one game, so a player who
 * played 70 games is 70 rows. The read returns ONE `NhlSeasonPlayer` per
 * player, team and season, in first-seen order, with the date of his latest
 * game for that team. A player traded mid-season is two entries. The file has
 * no birth date, and lists only games played, so a signing who has not dressed
 * yet is not in it.
 *
 * The file's label is the season's ENDING year (`game_rosters_2027.csv` is
 * 2026-27); NB's season is the START year (2026). `seasonLabel` and
 * `labelSeason` are the only place that conversion exists. The `season` column
 * is `20262027`; a row whose season is not the file's own is skipped.
 *
 * Only games that count are read: regular season (digits 5-6 of `game_id` are
 * `02`) and playoffs (`03`). Measured 2026-12-18 over the 2010-11 and 2018-19
 * to 2026-27 files: only those two appear, no preseason (`01`) and no all-star
 * game, so no healthy file loses a row to this. Should one ever appear, its
 * rows are skipped and counted in `skipped` like any other unusable row (the
 * count gates nothing), so a preseason game can never make a stint.
 *
 * Facts only: an NHL player id, a name, a team id and abbreviation, a season,
 * and the date of the latest game. Position, sweater number, handedness and
 * the like are never read, so they cannot be returned. Names pass through
 * `cleanseExternalName`; ids are checked against their shape and never
 * cleansed.
 *
 * Sizes measured 2026-12-18: a finished season 4.2 to 4.5 MB (about 55,000
 * rows), the current season 1.8 MB by December.
 */

import { cleanseExternalName } from "../../lib/entities/cleanse-name";
import { csvDate, csvInt } from "../lib/footballSync/csv";
import type { NhlSeasonPlayer } from "../lib/hockeySync/types";
import { isNhlPlayerId, isNhlTeamId } from "../lib/sourceSlots";
import {
  DEFAULT_TIMEOUT_MS,
  LARGE_FILE_TIMEOUT_MS,
  MB,
  getCsv,
  getLatestAssetYear,
  type ReleaseFile,
  type ReleaseOptions,
  type ReleaseResult,
} from "./releaseFiles";

const SOURCE = "sportsdataverse";
const RELEASES = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download";

export const NHL_GAME_ROSTER_URL = (label: number): string =>
  `${RELEASES}/nhl_game_rosters/game_rosters_${label}.csv`;

export type NhlGameRosterOptions = ReleaseOptions;

/** The most bytes the read accepts; a finished season is 4.5 MB today. */
export const MAX_BYTES = 8 * MB;

/** The label of the file for NB's season (2026 is 2026-27, label 2027). */
export const seasonLabel = (season: number): number => season + 1;
/** NB's season (start year) for a file's label (label 2027 is season 2026). */
export const labelSeason = (label: number): number => label - 1;

/** A game that counts: the regular season (`02`) or the playoffs (`03`), digits 5-6 of the game id. */
const COUNTING_GAME = /^\d{4}0[23]/;

/** A team abbreviation: two to four capital letters. */
const TEAM_ABBREV = /^[A-Z]{2,4}$/;

/** A name, cleansed; absent when nothing is left. */
function nameOf(value: string): string | undefined {
  const cleansed = cleanseExternalName(value);
  return cleansed === "" ? undefined : cleansed;
}

/** A name part for the optional first/last columns: cleansed, or null. */
const partOf = (value: string): string | null => nameOf(value) ?? null;

const COLUMNS = [
  "player_id",
  "full_name",
  "first_name",
  "last_name",
  "team_abbr",
  "team_id",
  "game_id",
  "season",
  "game_date",
] as const;

/**
 * A parsed season file: the distinct player-team pairs, rows dropped as
 * unusable, and rows folded into an earlier pair (`repeats`, the same player
 * and team seen in another game). `skipped` counts only the unusable rows.
 */
export type NhlGameRosterFile = ReleaseFile<NhlSeasonPlayer> & { repeats: number };

/**
 * `game_rosters_{label}.csv` for NB's season (a start year): one
 * `NhlSeasonPlayer` per player and team, first-seen order, each with the name
 * it was first seen under and the latest `game_date` for that team. A row with
 * no usable player id, name, team id, team abbreviation or season, of another
 * season than the file's, or of a game that is neither regular season nor
 * playoffs, is skipped.
 */
export async function getNhlSeasonPlayers(
  season: number,
  opts: NhlGameRosterOptions = {},
): Promise<ReleaseResult<NhlGameRosterFile>> {
  if (!Number.isInteger(season) || season < 1900 || season > 9998) {
    return { ok: false, error: `${SOURCE} season is not a year (${season})` };
  }
  const label = seasonLabel(season);
  const seasonColumn = season * 10_000 + label;
  const byPair = new Map<string, NhlSeasonPlayer>();
  let repeats = 0;
  const got = await getCsv(
    SOURCE,
    NHL_GAME_ROSTER_URL(label),
    `nhl_game_rosters_${label}.csv`,
    COLUMNS,
    (r) => {
      const nhlPlayerId = isNhlPlayerId(r.player_id) ? r.player_id : undefined;
      const nhlTeamId = isNhlTeamId(r.team_id) ? r.team_id : undefined;
      const teamAbbrev = TEAM_ABBREV.test(r.team_abbr) ? r.team_abbr : undefined;
      const fullName = nameOf(r.full_name);
      if (
        csvInt(r.season) !== seasonColumn ||
        !nhlPlayerId ||
        !nhlTeamId ||
        !teamAbbrev ||
        !fullName ||
        !COUNTING_GAME.test(r.game_id)
      ) {
        return null;
      }
      const gameDate = csvDate(r.game_date) ?? null;
      const key = `${nhlPlayerId}:${nhlTeamId}`;
      const seen = byPair.get(key);
      if (seen) {
        repeats += 1;
        if (gameDate !== null && (seen.lastGameDate === null || gameDate > seen.lastGameDate)) {
          seen.lastGameDate = gameDate;
        }
        // Folded into the entry already returned: not a new row, not skipped.
        return null;
      }
      const entry: NhlSeasonPlayer = {
        nhlPlayerId,
        fullName,
        firstName: partOf(r.first_name),
        lastName: partOf(r.last_name),
        nhlTeamId,
        teamAbbrev,
        season,
        lastGameDate: gameDate,
      };
      byPair.set(key, entry);
      return entry;
    },
    { timeoutMs: LARGE_FILE_TIMEOUT_MS, maxBytes: MAX_BYTES },
    opts,
  );
  if (!got.ok) return got;
  // getCsv counted every folded repeat as a skipped row; they are not.
  return { ok: true, data: { rows: got.data.rows, skipped: got.data.skipped - repeats, repeats } };
}

/**
 * The label of the newest `game_rosters_YYYY.csv` (the season's ENDING year),
 * found by one HEAD per candidate on the release download URL, newest first:
 * next year, this year, last year. A 404 for all three is a failed read, as it
 * is for every other release file: a missing file is never a quiet "nothing to
 * do". In the weeks before a new season's file exists, last season's file is
 * still found and read.
 */
export async function newestRosterLabel(
  nowMs: number,
): Promise<{ ok: true; label: number } | { ok: false; error: string }> {
  const year = new Date(nowMs).getUTCFullYear();
  const res = await getLatestAssetYear(
    "sportsdataverse",
    [year + 1, year, year - 1],
    NHL_GAME_ROSTER_URL,
    (label) => `nhl_game_rosters_${label}.csv`,
    DEFAULT_TIMEOUT_MS,
    {},
    "No NHL roster file for any candidate year",
  );
  return res.ok ? { ok: true, label: res.data } : { ok: false, error: res.error };
}
