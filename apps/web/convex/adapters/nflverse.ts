/**
 * NEO-771 (S3): nflverse as the football sync's NFL input (NEO-767 plan D1,
 * D13). Public CSV files on GitHub, CC BY 4.0, no key. nflverse is an input
 * and a link, never NB's truth: nothing here writes anything, and a parsed
 * answer is only ever offered to the pure rules in `lib/footballSync/`.
 *
 * The posture is `mlbStatsApi.ts`'s, call for call:
 *  - an injectable `fetch`, so a test never reaches GitHub;
 *  - a per-attempt timeout, and ONE retry on a 429 or a 5xx (a thrown fetch
 *    or any other status is not retried);
 *  - a size cap per file, checked by the declared length first and then by a
 *    running byte count, so a runaway host cannot fill the action's memory;
 *  - `{ ok: true, data } | { ok: false, error }`, never a throw. A failed read
 *    is something the caller reports and skips its scope for, never "nflverse
 *    has nothing": an empty answer and a failed one differ.
 *
 * Each CSV body is parsed as it streams (`lib/footballSync/csv.ts`) and only
 * the columns the sync reads are kept (D13). Columns are read by header name;
 * a missing column, a ragged row or a broken quote fails the whole file. A row
 * whose key field is unusable (no gsis id, no team code) is skipped and
 * counted in `skipped`, the way the MLB adapter drops a row with no id.
 *
 * Sizes measured 2026-12-09: a season roster ~1.0 MB, games.csv 2.2 MB,
 * players.csv 7.7 MB, the teams file 19 KB, the rosters release listing
 * 641 KB (433 assets).
 */

import {
  createCsvParser,
  csvDate,
  csvInt,
  csvMatch,
  csvText,
  type CsvRecord,
} from "../lib/footballSync/csv";

const RELEASES = "https://github.com/nflverse/nflverse-data/releases/download";
export const NFLVERSE_URLS = {
  roster: (season: number) => `${RELEASES}/rosters/roster_${season}.csv`,
  players: `${RELEASES}/players/players.csv`,
  teams: `${RELEASES}/teams/teams_colors_logos.csv`,
  games: "https://raw.githubusercontent.com/nflverse/nfldata/master/data/games.csv",
  /** The `rosters` release: its asset list says which seasons exist. */
  rosterRelease: "https://api.github.com/repos/nflverse/nflverse-data/releases/tags/rosters",
} as const;

/** A response or an error; never a throw. */
export type NflverseResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** A parsed file: the rows kept and how many rows were dropped for an unusable key field. */
export type NflverseFile<T> = { rows: T[]; skipped: number };

export type NflverseOptions = {
  /** Injected in tests. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Per-attempt timeout. Defaults per file. */
  timeoutMs?: number;
  /** Wait before the single retry. Defaults to `RETRY_DELAY_MS`. */
  retryDelayMs?: number;
  /** Injected in tests so the retry does not wait. */
  sleep?: (ms: number) => Promise<void>;
  /** The most response bytes a call accepts. Defaults to that file's cap in `MAX_BYTES`. */
  maxBytes?: number;
};

const MB = 1024 * 1024;
/**
 * The most bytes each read accepts (D13: 4 MB a season roster, 6 MB games.csv,
 * 12 MB players.csv). The teams file and the release listing are small; their
 * caps leave room to grow without letting a wrong body through.
 */
export const MAX_BYTES = {
  roster: 4 * MB,
  games: 6 * MB,
  players: 12 * MB,
  teams: 1 * MB,
  rosterRelease: 4 * MB,
} as const;

const DEFAULT_TIMEOUT_MS = 15_000;
/** players.csv and games.csv are the big reads. */
const LARGE_FILE_TIMEOUT_MS = 45_000;
const RETRY_DELAY_MS = 1_000;

/** NFL GSIS ids are `NN-NNNNNNN` (`00-0039918`). players.csv puts an ESB id in the column for some pre-2000 players; those are not gsis ids. */
const GSIS_ID = /^\d{2}-\d{7}$/;
/** ESPN athlete ids are plain digits. */
const ESPN_ID = /^\d{1,12}$/;
/** nflverse team codes: `CHI`, `LA`, `LV`. */
const TEAM_CODE = /^[A-Z]{2,4}$/;

// ---------------------------------------------------------------------------
// Row types. Optional fields are absent when the file leaves them blank or
// writes something that does not narrow; nothing is guessed.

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

// ---------------------------------------------------------------------------
// Transport.

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const retryable = (status: number): boolean => status === 429 || status >= 500;

const failure = (label: string, detail: string): { ok: false; error: string } => ({
  ok: false,
  error: `nflverse request failed (${label}): ${detail}`,
});

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** One GET with a timeout and a single retry on 429 / 5xx. Never throws. */
async function getResponse(
  url: string,
  label: string,
  accept: string,
  defaultTimeoutMs: number,
  opts: NflverseOptions,
): Promise<{ ok: true; response: Response } | { ok: false; error: string }> {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs;
  const sleep = opts.sleep ?? defaultSleep;
  for (let attempt = 0; attempt < 2; attempt++) {
    let response: Response;
    try {
      response = await doFetch(url, {
        headers: {
          Accept: accept,
          // Generic on purpose: no personal details in a third party's logs.
          "User-Agent": "NeonBinder/1.0 (https://neonbinder.io)",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      return failure(label, message(error));
    }
    if (!response.ok) {
      if (attempt === 0 && retryable(response.status)) {
        await response.body?.cancel().catch(() => undefined);
        await sleep(opts.retryDelayMs ?? RETRY_DELAY_MS);
        continue;
      }
      await response.body?.cancel().catch(() => undefined);
      return failure(label, `HTTP ${response.status}`);
    }
    return { ok: true, response };
  }
  /* c8 ignore next: the loop returns on both attempts. */
  return failure(label, "no answer");
}

/**
 * Reads the body as text, handing each decoded piece to `onText` as it
 * arrives. `"over"` when it passes `maxBytes` (the read stops there), `"stopped"`
 * when `onText` returned false (the read stops there too).
 */
async function streamBoundedText(
  response: Response,
  maxBytes: number,
  onText: (text: string) => boolean,
): Promise<"done" | "over" | "stopped"> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return "over";
  }
  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) return "over";
    return onText(text) ? "done" : "stopped";
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return "over";
    }
    if (!onText(decoder.decode(value, { stream: true }))) {
      await reader.cancel().catch(() => undefined);
      return "stopped";
    }
  }
  return onText(decoder.decode()) ? "done" : "stopped";
}

/**
 * GETs one CSV file and narrows it row by row. `narrow` returns the typed row,
 * or `null` for a row whose key field is unusable (counted in `skipped`).
 */
async function getCsv<C extends string, T>(
  url: string,
  label: string,
  columns: readonly C[],
  narrow: (record: CsvRecord<C>) => T | null,
  defaults: { timeoutMs: number; maxBytes: number },
  opts: NflverseOptions,
): Promise<NflverseResult<NflverseFile<T>>> {
  const got = await getResponse(url, label, "text/csv, */*", defaults.timeoutMs, opts);
  if (!got.ok) return got;
  const rows: T[] = [];
  let skipped = 0;
  const parser = createCsvParser(columns, (record) => {
    const row = narrow(record);
    if (row === null) skipped += 1;
    else rows.push(row);
  });
  let read: "done" | "over" | "stopped";
  try {
    read = await streamBoundedText(got.response, opts.maxBytes ?? defaults.maxBytes, (text) =>
      parser.push(text),
    );
  } catch (error) {
    return failure(label, message(error));
  }
  if (read === "over") return failure(label, "the response was over the size limit");
  const outcome = parser.end();
  if (!outcome.ok) return { ok: false, error: `nflverse file was not the expected shape (${label}): ${outcome.error}` };
  return { ok: true, data: { rows, skipped } };
}

// ---------------------------------------------------------------------------
// Files.

const ROSTER_COLUMNS = [
  "season",
  "team",
  "status",
  "full_name",
  "birth_date",
  "gsis_id",
  "espn_id",
] as const;

/**
 * `roster_{season}.csv`: one row per player per season, holding his latest
 * team (D3). A row with no gsis id, team code, status or name is skipped. A
 * row of another season is skipped too: the file is the season's by name.
 */
export async function getSeasonRoster(
  season: number,
  opts: NflverseOptions = {},
): Promise<NflverseResult<NflverseFile<NflverseRosterRow>>> {
  if (!Number.isInteger(season) || season < 1920 || season > 9999) {
    return { ok: false, error: `nflverse roster season is not a year (${season})` };
  }
  return getCsv(
    NFLVERSE_URLS.roster(season),
    `roster_${season}.csv`,
    ROSTER_COLUMNS,
    (r) => {
      const gsisId = csvMatch(r.gsis_id, GSIS_ID);
      const team = csvMatch(r.team, TEAM_CODE);
      const status = csvText(r.status);
      const fullName = csvText(r.full_name);
      if (csvInt(r.season) !== season || !gsisId || !team || !status || !fullName) return null;
      const espnId = csvMatch(r.espn_id, ESPN_ID);
      const birthDate = csvDate(r.birth_date);
      return {
        season,
        team,
        status,
        fullName,
        gsisId,
        ...(espnId ? { espnId } : {}),
        ...(birthDate ? { birthDate } : {}),
      };
    },
    { timeoutMs: DEFAULT_TIMEOUT_MS, maxBytes: MAX_BYTES.roster },
    opts,
  );
}

const GAME_COLUMNS = [
  "game_id",
  "season",
  "game_type",
  "week",
  "away_team",
  "away_score",
  "home_team",
  "home_score",
  "away_coach",
  "home_coach",
] as const;

/**
 * games.csv, every game 1999 on, played and scheduled (D18). Whether a game
 * counts (a score present) is the pure rules' call, so unplayed rows are kept
 * with no scores. A row with no id, season, week, type or team codes is skipped.
 */
export async function getGames(
  opts: NflverseOptions = {},
): Promise<NflverseResult<NflverseFile<NflverseGame>>> {
  return getCsv(
    NFLVERSE_URLS.games,
    "games.csv",
    GAME_COLUMNS,
    (r) => {
      const gameId = csvText(r.game_id);
      const season = csvInt(r.season);
      const week = csvInt(r.week);
      const gameType = csvText(r.game_type);
      const awayTeam = csvMatch(r.away_team, TEAM_CODE);
      const homeTeam = csvMatch(r.home_team, TEAM_CODE);
      if (!gameId || season === undefined || week === undefined || !gameType || !awayTeam || !homeTeam) {
        return null;
      }
      const awayScore = csvInt(r.away_score);
      const homeScore = csvInt(r.home_score);
      const awayCoach = csvText(r.away_coach);
      const homeCoach = csvText(r.home_coach);
      return {
        gameId,
        season,
        week,
        gameType,
        awayTeam,
        homeTeam,
        ...(awayScore !== undefined ? { awayScore } : {}),
        ...(homeScore !== undefined ? { homeScore } : {}),
        ...(awayCoach ? { awayCoach } : {}),
        ...(homeCoach ? { homeCoach } : {}),
      };
    },
    { timeoutMs: LARGE_FILE_TIMEOUT_MS, maxBytes: MAX_BYTES.games },
    opts,
  );
}

const TEAM_COLUMNS = ["team_abbr", "team_name", "team_nick"] as const;

/** teams_colors_logos.csv: code, full name and nickname. A row with no code or name is skipped. */
export async function getTeams(
  opts: NflverseOptions = {},
): Promise<NflverseResult<NflverseFile<NflverseTeam>>> {
  return getCsv(
    NFLVERSE_URLS.teams,
    "teams_colors_logos.csv",
    TEAM_COLUMNS,
    (r) => {
      const abbr = csvMatch(r.team_abbr, TEAM_CODE);
      const name = csvText(r.team_name);
      if (!abbr || !name) return null;
      const nick = csvText(r.team_nick);
      return { abbr, name, ...(nick ? { nick } : {}) };
    },
    { timeoutMs: DEFAULT_TIMEOUT_MS, maxBytes: MAX_BYTES.teams },
    opts,
  );
}

const PLAYER_COLUMNS = [
  "gsis_id",
  "display_name",
  "first_name",
  "last_name",
  "espn_id",
  "birth_date",
  "position",
  "rookie_season",
  "last_season",
  "latest_team",
  "status",
] as const;

/**
 * players.csv, every player nflverse knows (~26.5k rows), for the one-time
 * link script (D9). A row whose `gsis_id` is not a gsis id is skipped: on
 * 2026-12-09 6,078 rows (mostly 1970s-80s players) carry their ESB id there.
 */
export async function getPlayersFile(
  opts: NflverseOptions = {},
): Promise<NflverseResult<NflverseFile<NflversePlayer>>> {
  return getCsv(
    NFLVERSE_URLS.players,
    "players.csv",
    PLAYER_COLUMNS,
    (r) => {
      const gsisId = csvMatch(r.gsis_id, GSIS_ID);
      const displayName = csvText(r.display_name);
      if (!gsisId || !displayName) return null;
      const firstName = csvText(r.first_name);
      const lastName = csvText(r.last_name);
      const espnId = csvMatch(r.espn_id, ESPN_ID);
      const birthDate = csvDate(r.birth_date);
      const position = csvText(r.position);
      const rookieSeason = csvInt(r.rookie_season);
      const lastSeason = csvInt(r.last_season);
      const latestTeam = csvMatch(r.latest_team, TEAM_CODE);
      const status = csvText(r.status);
      return {
        gsisId,
        displayName,
        ...(firstName ? { firstName } : {}),
        ...(lastName ? { lastName } : {}),
        ...(espnId ? { espnId } : {}),
        ...(birthDate ? { birthDate } : {}),
        ...(position ? { position } : {}),
        ...(rookieSeason !== undefined ? { rookieSeason } : {}),
        ...(lastSeason !== undefined ? { lastSeason } : {}),
        ...(latestTeam ? { latestTeam } : {}),
        ...(status ? { status } : {}),
      };
    },
    { timeoutMs: LARGE_FILE_TIMEOUT_MS, maxBytes: MAX_BYTES.players },
    opts,
  );
}

// ---------------------------------------------------------------------------
// The season.

const ROSTER_ASSET = /^roster_(\d{4})\.csv$/;

/**
 * The season S the nightly reads: the latest `roster_YYYY.csv` asset of the
 * `rosters` release, no later than the calendar year (plan S3). There is no
 * season API, so the calendar year is taken, moving forward to it only once
 * that year's file exists: in early 2027 the 2027 file is not out yet and S is
 * 2026. One call, the release listing.
 */
export async function getLatestRosterSeason(
  opts: NflverseOptions & { now?: () => number } = {},
): Promise<NflverseResult<number>> {
  const label = "rosters release";
  const got = await getResponse(
    NFLVERSE_URLS.rosterRelease,
    label,
    "application/vnd.github+json",
    DEFAULT_TIMEOUT_MS,
    opts,
  );
  if (!got.ok) return got;
  let text = "";
  let read: "done" | "over" | "stopped";
  try {
    read = await streamBoundedText(got.response, opts.maxBytes ?? MAX_BYTES.rosterRelease, (piece) => {
      text += piece;
      return true;
    });
  } catch (error) {
    return failure(label, message(error));
  }
  if (read === "over") return failure(label, "the response was over the size limit");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return failure(label, "the body was not JSON");
  }
  const assets =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>).assets
      : undefined;
  if (!Array.isArray(assets)) {
    return { ok: false, error: `nflverse response was not the expected shape (${label}: assets)` };
  }
  const calendarYear = new Date((opts.now ?? Date.now)()).getUTCFullYear();
  let latest: number | undefined;
  for (const asset of assets) {
    if (typeof asset !== "object" || asset === null) continue;
    const name = (asset as Record<string, unknown>).name;
    if (typeof name !== "string") continue;
    const m = ROSTER_ASSET.exec(name);
    if (!m) continue;
    const year = Number(m[1]);
    if (year <= calendarYear && (latest === undefined || year > latest)) latest = year;
  }
  if (latest === undefined) {
    return { ok: false, error: `nflverse ${label} lists no roster file up to ${calendarYear}` };
  }
  return { ok: true, data: latest };
}
