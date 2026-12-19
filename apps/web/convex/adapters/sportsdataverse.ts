/**
 * NEO-834 (A3): sportsdataverse's ESPN-derived release files as the NBA and
 * WNBA sync's input (NEO-830 B1). Public CSV files on GitHub (hoopR for the
 * NBA, wehoop for the WNBA), CC BY 4.0, no key. An input and a link, never
 * NB's truth: nothing here writes anything, and a parsed answer is only ever
 * offered to the pure rules.
 *
 * Same posture as `nflverse.ts`, through the shared `releaseFiles.ts`: an
 * injectable `fetch`, a timeout, ONE retry on a 429 or a 5xx, byte-bounded
 * reads, `{ ok } | { ok: false }` and never a throw, columns read by header
 * name (a missing column or a ragged row fails the whole file). A row whose key
 * field is unusable is skipped and counted in `skipped`.
 *
 * Facts only (B1): an ESPN athlete id, a name, a birth date, a team id, and for
 * the rollout files a college id and a draft year. Headshots, height, weight,
 * birthplace, jersey and the like are never read, so they cannot be returned.
 * Names pass through `cleanseExternalName`; ids are checked against their
 * shape and never cleansed.
 *
 * A file's year is its LABEL, and the label is not NB's year:
 *  - the NBA files are labelled by the season's ENDING year (`rosters_2027` is
 *    2026-27), and NB's NBA stints use the start year;
 *  - the WNBA is one calendar year, so its label is NB's year.
 * `stintYear` is the only place that conversion exists (NEO-834 V1).
 *
 * Team ids are ESPN's, per league: 1 is the Hawks in the NBA and a different
 * club in the WNBA, so a team id is only ever read beside its league.
 *
 * Sizes measured 2026-12-14: an NBA roster file 230 KB, the WNBA's 94 KB, NBA
 * player_core 198 KB, WNBA game_rosters 0.9 MB (2003) to 1.5 MB (2024).
 *
 * NEO-835 adds the college files, at the end of this file, with their own league
 * type and functions: more fields (a birthplace, a height and a jersey are the
 * evidence that tells same-name players apart) and no did-not-play filter.
 */

import { cleanseExternalName } from "../../lib/entities/cleanse-name";
import { csvInt, csvMatch } from "../lib/footballSync/csv";
import { isEspnLeagueId, isEspnTeamId } from "../lib/sourceSlots";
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

export type BasketballLeague = "nba" | "wnba";

/** The one league table: the release tag stem, and how a file's label maps to NB's stint year. */
const LEAGUES: Record<BasketballLeague, { tag: string; stintYearOffset: number }> = {
  nba: { tag: "espn_nba", stintYearOffset: -1 },
  wnba: { tag: "espn_wnba", stintYearOffset: 0 },
};

export const SPORTSDATAVERSE_URLS = {
  roster: (league: BasketballLeague, label: number) =>
    `${RELEASES}/${LEAGUES[league].tag}_rosters/rosters_${label}.csv`,
  playerCore: (league: BasketballLeague, label: number) =>
    `${RELEASES}/${LEAGUES[league].tag}_player_core/player_core_${label}.csv`,
  wnbaGameRosters: (label: number) => `${RELEASES}/espn_wnba_game_rosters/game_rosters_${label}.csv`,
} as const;

/**
 * NB's stint year for a file's label: the NBA labels the ENDING year of its
 * season (`rosters_2027` is 2026-27, stint year 2026); the WNBA label is the
 * year (NEO-834 V1). The only place this conversion exists.
 */
export function stintYear(league: BasketballLeague, label: number): number {
  return label + LEAGUES[league].stintYearOffset;
}

/**
 * The inverse of `stintYear`: the label the sources use for NB's stint year
 * (stint year 2013 is the NBA's 2013-14 season, label 2014; the WNBA's is the
 * same). The one-time coach history is asked for NB years and reads ESPN by
 * label.
 */
export function sourceLabel(league: BasketballLeague, stint: number): number {
  return stint - LEAGUES[league].stintYearOffset;
}

export type SportsdataverseOptions = ReleaseOptions;

/** The most bytes each read accepts; every file is under 2 MB today. */
export const MAX_BYTES = {
  roster: 4 * MB,
  playerCore: 4 * MB,
  gameRosters: 4 * MB,
} as const;

/**
 * ESPN athlete and team ids are read with the slot guards (`isEspnLeagueId`,
 * `isEspnTeamId`): exactly what a slot accepts, so a "0" or a leading-zero id
 * is skipped here and counted, never carried to a write that would refuse it.
 */
const idIf = (guard: (x: unknown) => boolean, value: string): string | undefined =>
  guard(value) ? value : undefined;
/** A college id in player_core keeps its own rule: plain digits (not a slot). */
const COLLEGE_ID = /^\d{1,9}$/;

/** One row of a league's roster file: a player on a team in that label. */
export type SdvRosterRow = {
  label: number;
  athleteId: string;
  fullName: string;
  teamId: string;
  birthDate?: string;
};

/** One row of a league's player_core file (the rollout link pass). */
export type SdvPlayerCoreRow = {
  label: number;
  athleteId: string;
  fullName: string;
  birthDate?: string;
  collegeId?: string;
  draftYear?: number;
};

/** One distinct athlete + team pair of a WNBA season's game rosters. No birth date: the file has none. */
export type SdvGameRosterPair = {
  label: number;
  athleteId: string;
  teamId: string;
  fullName: string;
};

/** A parsed game-rosters file: the distinct pairs, rows dropped as unusable, and did-not-play rows dropped. */
export type SdvGameRosterFile = ReleaseFile<SdvGameRosterPair> & { didNotPlay: number };

/**
 * ESPN writes a birth date as `1998-09-02T07:00Z` (local midnight in UTC). The
 * calendar date is the part before the `T`, read as written, never shifted by a
 * time zone. An empty or unreal date is absent.
 */
export function birthDateOf(value: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T[\d:.]+Z?)?$/.exec(value.trim());
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d
    ? `${m[1]}-${m[2]}-${m[3]}`
    : undefined;
}

/** A name, cleansed; absent when nothing is left. */
function nameOf(value: string): string | undefined {
  const cleansed = cleanseExternalName(value);
  return cleansed === "" ? undefined : cleansed;
}

function checkLabel(label: number): { ok: false; error: string } | null {
  return Number.isInteger(label) && label >= 1900 && label <= 9999
    ? null
    : { ok: false, error: `${SOURCE} file label is not a year (${label})` };
}

// ---------------------------------------------------------------------------
// The label.

/**
 * The label of the newest `rosters_YYYY.csv` asset (B3), found by one HEAD per
 * candidate on the release download URL, newest first: next year, this year,
 * last year. The newest label is the rule, never the calendar year: on
 * 2026-12-14 the NBA's was 2027 (2026-27, the current season) and the WNBA's
 * 2026 (the finished season, no 2027 file yet). A 404 moves on; any other
 * failure, or a 404 for all three, is a failed read. Older assets are frozen
 * snapshots and are never read.
 */
export async function getLatestRosterLabel(
  league: BasketballLeague,
  opts: SportsdataverseOptions & { now?: () => number } = {},
): Promise<ReleaseResult<number>> {
  return latestRosterLabel(league, LEAGUES[league].tag, (year) => SPORTSDATAVERSE_URLS.roster(league, year), opts);
}

/** The label check itself, for any league's roster files. */
async function latestRosterLabel(
  league: BasketballLeague | CollegeBasketballLeague,
  tag: string,
  urlFor: (year: number) => string,
  opts: SportsdataverseOptions & { now?: () => number },
): Promise<ReleaseResult<number>> {
  const calendarYear = new Date((opts.now ?? Date.now)()).getUTCFullYear();
  return getLatestAssetYear(
    SOURCE,
    [calendarYear + 1, calendarYear, calendarYear - 1],
    urlFor,
    (year) => `${tag}_rosters_${year}.csv`,
    DEFAULT_TIMEOUT_MS,
    opts,
    `${SOURCE} has no ${league} roster file for ${calendarYear + 1}, ${calendarYear} or ${calendarYear - 1}`,
  );
}

// ---------------------------------------------------------------------------
// Files.

const ROSTER_COLUMNS = ["season", "team_id", "athlete_id", "full_name", "date_of_birth"] as const;

/**
 * `rosters_{label}.csv`: one row per player on a team. A row with no athlete
 * id, team id or name is skipped; so is a row of another label (the file is
 * the label's by name).
 */
export async function getRoster(
  league: BasketballLeague,
  label: number,
  opts: SportsdataverseOptions = {},
): Promise<ReleaseResult<ReleaseFile<SdvRosterRow>>> {
  const bad = checkLabel(label);
  if (bad) return bad;
  return getCsv(
    SOURCE,
    SPORTSDATAVERSE_URLS.roster(league, label),
    `${LEAGUES[league].tag}_rosters_${label}.csv`,
    ROSTER_COLUMNS,
    (r) => {
      const athleteId = idIf(isEspnLeagueId, r.athlete_id);
      const teamId = idIf(isEspnTeamId, r.team_id);
      const fullName = nameOf(r.full_name);
      if (csvInt(r.season) !== label || !athleteId || !teamId || !fullName) return null;
      const birthDate = birthDateOf(r.date_of_birth);
      return { label, athleteId, fullName, teamId, ...(birthDate ? { birthDate } : {}) };
    },
    { timeoutMs: DEFAULT_TIMEOUT_MS, maxBytes: MAX_BYTES.roster },
    opts,
  );
}

const PLAYER_CORE_COLUMNS = [
  "season",
  "athlete_id",
  "full_name",
  "date_of_birth",
  "college_id",
  "draft_year",
] as const;

/**
 * `player_core_{label}.csv`, every player ESPN lists for the label, for the
 * rollout link scripts. A row with no athlete id or name, or of another label,
 * is skipped.
 */
export async function getPlayerCore(
  league: BasketballLeague,
  label: number,
  opts: SportsdataverseOptions = {},
): Promise<ReleaseResult<ReleaseFile<SdvPlayerCoreRow>>> {
  const bad = checkLabel(label);
  if (bad) return bad;
  return getCsv(
    SOURCE,
    SPORTSDATAVERSE_URLS.playerCore(league, label),
    `${LEAGUES[league].tag}_player_core_${label}.csv`,
    PLAYER_CORE_COLUMNS,
    (r) => {
      const athleteId = idIf(isEspnLeagueId, r.athlete_id);
      const fullName = nameOf(r.full_name);
      if (csvInt(r.season) !== label || !athleteId || !fullName) return null;
      const birthDate = birthDateOf(r.date_of_birth);
      const collegeId = csvMatch(r.college_id, COLLEGE_ID);
      const draftYear = csvInt(r.draft_year);
      return {
        label,
        athleteId,
        fullName,
        ...(birthDate ? { birthDate } : {}),
        ...(collegeId ? { collegeId } : {}),
        ...(draftYear !== undefined ? { draftYear } : {}),
      };
    },
    { timeoutMs: DEFAULT_TIMEOUT_MS, maxBytes: MAX_BYTES.playerCore },
    opts,
  );
}

const GAME_ROSTER_COLUMNS = [
  "season",
  "team_id",
  "athlete_id",
  "athlete_display_name",
  "did_not_play",
] as const;

/**
 * The WNBA's per-season history: `game_rosters_{label}.csv`, one row per player
 * per game. Returned as the distinct athlete + team pairs, in first-seen order,
 * each with the name it was first seen under; a player on two teams is two
 * pairs. A did-not-play row is dropped (counted in `didNotPlay`, not in
 * `skipped`; the flag is `true`/`false` in 2003 and `TRUE`/`FALSE` in 2024).
 * The file carries no birth date, so a pair has none. A row with no athlete id,
 * team id or name, or of another label, is skipped.
 */
export async function getWnbaGameRosterPairs(
  label: number,
  opts: SportsdataverseOptions = {},
): Promise<ReleaseResult<SdvGameRosterFile>> {
  const bad = checkLabel(label);
  if (bad) return bad;
  let didNotPlay = 0;
  const got = await getCsv(
    SOURCE,
    SPORTSDATAVERSE_URLS.wnbaGameRosters(label),
    `espn_wnba_game_rosters_${label}.csv`,
    GAME_ROSTER_COLUMNS,
    (r) => {
      const athleteId = idIf(isEspnLeagueId, r.athlete_id);
      const teamId = idIf(isEspnTeamId, r.team_id);
      const fullName = nameOf(r.athlete_display_name);
      if (csvInt(r.season) !== label || !athleteId || !teamId || !fullName) return null;
      if (r.did_not_play.trim().toLowerCase() === "true") {
        didNotPlay += 1;
        return null;
      }
      return { label, athleteId, teamId, fullName };
    },
    { timeoutMs: DEFAULT_TIMEOUT_MS, maxBytes: MAX_BYTES.gameRosters },
    opts,
  );
  if (!got.ok) return got;
  const seen = new Set<string>();
  const pairs: SdvGameRosterPair[] = [];
  for (const row of got.data.rows) {
    const key = `${row.athleteId}:${row.teamId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push(row);
  }
  return { ok: true, data: { rows: pairs, skipped: got.data.skipped - didNotPlay, didNotPlay } };
}

// ---------------------------------------------------------------------------
// College (NEO-835).

/**
 * The two college leagues, kept apart from `BasketballLeague` on purpose: the
 * college files have their own rules, and the pro tables are keyed by the pro
 * type. A college label is the season's ENDING year (`rosters_2027` is 2026-27);
 * the years it becomes in NB are `lib/collegeSync/seasonSpan.ts`'s, not this
 * file's. A school has one ESPN team id for both leagues; an athlete id is
 * scoped to its league.
 */
export type CollegeBasketballLeague = "mcbb" | "wcbb";

const COLLEGE_TAGS: Record<CollegeBasketballLeague, string> = {
  mcbb: "espn_mens_college_basketball",
  wcbb: "espn_womens_college_basketball",
};

export const COLLEGE_SPORTSDATAVERSE_URLS = {
  roster: (league: CollegeBasketballLeague, label: number) =>
    `${RELEASES}/${COLLEGE_TAGS[league]}_rosters/rosters_${label}.csv`,
  gameRosters: (league: CollegeBasketballLeague, label: number) =>
    `${RELEASES}/${COLLEGE_TAGS[league]}_game_rosters/game_rosters_${label}.csv`,
  playerCore: (league: CollegeBasketballLeague, label: number) =>
    `${RELEASES}/${COLLEGE_TAGS[league]}_player_core/player_core_${label}.csv`,
} as const;

/**
 * ESPN team ids a school no longer uses, each with the one it uses now. An NB
 * school holds one id, so the readers below return every row under the current
 * one, before rows are collapsed per athlete and team.
 *  - 2341: LIU, as "LIU Brooklyn Blackbirds" in the women's files of 2008 to
 *    2019. The men's files use 112358 throughout.
 */
export const RETIRED_COLLEGE_TEAM_IDS: ReadonlyMap<string, string> = new Map([["2341", "112358"]]);

function collegeTeamIdOf(value: string): string | undefined {
  const id = idIf(isEspnTeamId, value);
  return id === undefined ? undefined : (RETIRED_COLLEGE_TEAM_IDS.get(id) ?? id);
}

/** Measured 2026-12-18: rosters 5.0 MB, player_core 4.1 MB, game rosters 53.7 MB at the largest. */
export const COLLEGE_MAX_BYTES = {
  roster: 12 * MB,
  playerCore: 12 * MB,
  gameRosters: 64 * MB,
} as const;

/** What the files say about a person, for telling same-name players apart. Never stored in NB. */
export type CollegeBio = {
  birthDate?: string;
  birthCity?: string;
  birthState?: string;
  heightInches?: number;
};

/** One row of a college roster file: a player on a team in that label. */
export type CollegeRosterRow = CollegeBio & {
  label: number;
  athleteId: string;
  teamId: string;
  fullName: string;
  jersey?: string;
};

/** One athlete + team pair of a season's game rosters, and how many of the file's rows name it. */
export type CollegeGameRosterPair = {
  label: number;
  athleteId: string;
  teamId: string;
  fullName: string;
  jersey?: string;
  /** Rows (games) behind the pair, did-not-play rows included. */
  gameRows: number;
};

/** One row of a college player_core file. It names nobody: it is joined by athlete id. */
export type CollegePlayerCoreRow = CollegeBio & { label: number; athleteId: string };

/** The optional text of a field, cleansed; absent when blank or R's missing value. */
function textOf(value: string): string | undefined {
  const text = nameOf(value);
  return text === "NA" ? undefined : text;
}

/** Words that name nobody when a name holds nothing else. Several are also real surnames. */
const PLACEHOLDER_WORDS: ReadonlySet<string> = new Set([
  ...["team", "player", "null", "tbd", "name", "bench"],
  ...["practice", "mystery", "random", "no", "test", "x"],
]);

/** Number words that can close a placeholder: "Mystery Player Two". */
const NUMBER_WORDS: ReadonlySet<string> = new Set([
  ...["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"],
]);

/** What ESPN writes for a missing first name: a dash, or "N/A" as a word of its own. */
const MISSING_FIRST_NAME = /^(?:[-\s]|n\/a(?=\s|$))+/i;

/**
 * A college person's name, cleansed, with the files' broken apostrophe repaired
 * ("Oapos;Fenn" is "O'Fenn") and without the dash or "N/A" ESPN writes for a
 * missing first name ("- Smith" and "N/A Smith" are "Smith"). Absent when the
 * row names no person:
 *  - no letter is left ("-", "- 99", "3 3");
 *  - every word is a placeholder ("- Team", "No Name", "TBD"), with or without a
 *    closing number word ("Mystery Player Two");
 *  - every word is a single letter ("X", "A A");
 *  - the first word is "Test" ("Test Red");
 *  - a word is "Unknown" ("Unknown Team");
 *  - the last word is "Team": a team standing in as a player.
 * A number after a word is ignored ("Team2", "Test3 Gold").
 */
export function collegePersonName(value: string): string | undefined {
  const name = nameOf(value.replace(/&?apos;/gi, "'"))?.replace(MISSING_FIRST_NAME, "");
  if (!name || !/\p{L}/u.test(name)) return undefined;
  const words = name
    .toLowerCase()
    .split(" ")
    .map((word) => word.replace(/\d+$/, ""))
    .filter((word) => word !== "");
  const last = words[words.length - 1];
  const unnumbered = words.length > 1 && NUMBER_WORDS.has(last) ? words.slice(0, -1) : words;
  const namesNobody =
    unnumbered.every((word) => PLACEHOLDER_WORDS.has(word)) ||
    words.every((word) => /^\p{L}$/u.test(word)) ||
    words[0] === "test" ||
    words.includes("unknown") ||
    last === "team";
  return namesNobody ? undefined : name;
}

/** A uniform number as printed, one or two digits: "0" and "00" are two numbers. Anything else ("-1") is blank. */
export function collegeJerseyOf(value: string): string | undefined {
  const jersey = value.trim();
  return /^\d{1,2}$/.test(jersey) ? jersey : undefined;
}

/** Inches, from player_core's `79.0` or a roster file's `6' 7"`. */
export function heightInchesOf(value: string): number | undefined {
  const text = value.trim();
  const feet = /^(\d)' ?(\d{1,2})"$/.exec(text);
  const inches = feet
    ? Number(feet[1]) * 12 + Number(feet[2])
    : /^\d{1,3}(?:\.\d+)?$/.test(text)
      ? Number(text)
      : 0;
  return inches > 0 ? inches : undefined;
}

function bioOf(birthDate: string, city: string, state: string, height: string): CollegeBio {
  const bio = {
    birthDate: birthDateOf(birthDate),
    birthCity: textOf(city),
    birthState: textOf(state),
    heightInches: heightInchesOf(height),
  };
  return {
    ...(bio.birthDate ? { birthDate: bio.birthDate } : {}),
    ...(bio.birthCity ? { birthCity: bio.birthCity } : {}),
    ...(bio.birthState ? { birthState: bio.birthState } : {}),
    ...(bio.heightInches ? { heightInches: bio.heightInches } : {}),
  };
}

/** The label of a college league's newest roster file; the rule is `getLatestRosterLabel`'s. */
export async function getLatestCollegeRosterLabel(
  league: CollegeBasketballLeague,
  opts: SportsdataverseOptions & { now?: () => number } = {},
): Promise<ReleaseResult<number>> {
  return latestRosterLabel(
    league,
    COLLEGE_TAGS[league],
    (year) => COLLEGE_SPORTSDATAVERSE_URLS.roster(league, year),
    opts,
  );
}

const COLLEGE_ROSTER_COLUMNS = [
  "season",
  "team_id",
  "athlete_id",
  "full_name",
  "jersey",
  "date_of_birth",
  "birth_place_city",
  "birth_place_state",
  "height",
] as const;

/**
 * A college `rosters_{label}.csv`: one row per player on a team, every division.
 * A row with no athlete id, team id or name, or of another label, is skipped.
 */
export async function getCollegeRoster(
  league: CollegeBasketballLeague,
  label: number,
  opts: SportsdataverseOptions = {},
): Promise<ReleaseResult<ReleaseFile<CollegeRosterRow>>> {
  const bad = checkLabel(label);
  if (bad) return bad;
  return getCsv(
    SOURCE,
    COLLEGE_SPORTSDATAVERSE_URLS.roster(league, label),
    `${COLLEGE_TAGS[league]}_rosters_${label}.csv`,
    COLLEGE_ROSTER_COLUMNS,
    (r) => {
      const athleteId = idIf(isEspnLeagueId, r.athlete_id);
      const teamId = collegeTeamIdOf(r.team_id);
      const fullName = collegePersonName(r.full_name);
      if (csvInt(r.season) !== label || !athleteId || !teamId || !fullName) return null;
      const jersey = collegeJerseyOf(r.jersey);
      return {
        label,
        athleteId,
        teamId,
        fullName,
        ...(jersey ? { jersey } : {}),
        ...bioOf(r.date_of_birth, r.birth_place_city, r.birth_place_state, r.height),
      };
    },
    { timeoutMs: LARGE_FILE_TIMEOUT_MS, maxBytes: COLLEGE_MAX_BYTES.roster },
    opts,
  );
}

const COLLEGE_GAME_ROSTER_COLUMNS = [
  "season",
  "team_id",
  "athlete_id",
  "athlete_display_name",
  "athlete_jersey",
] as const;

/**
 * A college season's history: `game_rosters_{label}.csv`, one row per player per
 * game, returned as the distinct athlete + team pairs in first-seen order, each
 * with the name it was first seen under, the jersey on most of its rows and its
 * row count.
 *
 * Unlike the WNBA's history, did-not-play rows count: every rostered player
 * belongs, and the 2003 men's file flags nearly everyone.
 *
 * The file is collapsed while it streams: `narrow` keeps no row, so memory grows
 * with the pairs (9,403) and not the rows (167,412 in 2024).
 */
export async function getCollegeGameRosterPairs(
  league: CollegeBasketballLeague,
  label: number,
  opts: SportsdataverseOptions = {},
): Promise<ReleaseResult<ReleaseFile<CollegeGameRosterPair>>> {
  const bad = checkLabel(label);
  if (bad) return bad;
  type Held = { athleteId: string; teamId: string; fullName: string; jerseys: Map<string, number>; gameRows: number };
  const pairs = new Map<string, Held>();
  let counted = 0;
  const got = await getCsv(
    SOURCE,
    COLLEGE_SPORTSDATAVERSE_URLS.gameRosters(league, label),
    `${COLLEGE_TAGS[league]}_game_rosters_${label}.csv`,
    COLLEGE_GAME_ROSTER_COLUMNS,
    (r): null => {
      const athleteId = idIf(isEspnLeagueId, r.athlete_id);
      const teamId = collegeTeamIdOf(r.team_id);
      const fullName = collegePersonName(r.athlete_display_name);
      if (csvInt(r.season) !== label || !athleteId || !teamId || !fullName) return null;
      counted += 1;
      const key = `${athleteId}:${teamId}`;
      let pair = pairs.get(key);
      if (!pair) {
        pair = { athleteId, teamId, fullName, jerseys: new Map(), gameRows: 0 };
        pairs.set(key, pair);
      }
      pair.gameRows += 1;
      const jersey = collegeJerseyOf(r.athlete_jersey);
      if (jersey) pair.jerseys.set(jersey, (pair.jerseys.get(jersey) ?? 0) + 1);
      return null;
    },
    { timeoutMs: LARGE_FILE_TIMEOUT_MS, maxBytes: COLLEGE_MAX_BYTES.gameRosters },
    opts,
  );
  if (!got.ok) return got;
  const rows = [...pairs.values()].map(({ athleteId, teamId, fullName, jerseys, gameRows }) => {
    // A stable sort: the jersey seen first wins a tie.
    const jersey = [...jerseys].sort((a, b) => b[1] - a[1])[0]?.[0];
    return { label, athleteId, teamId, fullName, ...(jersey ? { jersey } : {}), gameRows };
  });
  // `narrow` returned null for every row, so the transport counted them all.
  return { ok: true, data: { rows, skipped: got.data.skipped - counted } };
}

const COLLEGE_PLAYER_CORE_COLUMNS = [
  "season",
  "athlete_id",
  "date_of_birth",
  "birth_city",
  "birth_state",
  "height",
] as const;

/**
 * A college `player_core_{label}.csv`: what ESPN holds on each person listed for
 * the label. A row with no athlete id, or of another label, is skipped; a row
 * with no evidence at all still reads, with only its id.
 */
export async function getCollegePlayerCore(
  league: CollegeBasketballLeague,
  label: number,
  opts: SportsdataverseOptions = {},
): Promise<ReleaseResult<ReleaseFile<CollegePlayerCoreRow>>> {
  const bad = checkLabel(label);
  if (bad) return bad;
  return getCsv(
    SOURCE,
    COLLEGE_SPORTSDATAVERSE_URLS.playerCore(league, label),
    `${COLLEGE_TAGS[league]}_player_core_${label}.csv`,
    COLLEGE_PLAYER_CORE_COLUMNS,
    (r) => {
      const athleteId = idIf(isEspnLeagueId, r.athlete_id);
      if (csvInt(r.season) !== label || !athleteId) return null;
      return { label, athleteId, ...bioOf(r.date_of_birth, r.birth_city, r.birth_state, r.height) };
    },
    { timeoutMs: LARGE_FILE_TIMEOUT_MS, maxBytes: COLLEGE_MAX_BYTES.playerCore },
    opts,
  );
}
