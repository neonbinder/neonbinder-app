/**
 * NEO-772 (C2): CollegeFootballData.com (CFBD) as the college sync's input
 * (NEO-767 plan D8, D13, D19; NEO-772 build plan P2-P4). A keyed JSON API with
 * a monthly call allowance. CFBD is an input and a link, never NB's truth:
 * nothing here writes anything, and a parsed answer is only ever offered to the
 * pure rules in `lib/collegeSync/`.
 *
 * The posture is `nflverse.ts`'s and `mlbStatsApi.ts`'s, call for call:
 *  - an injectable `fetch`, so a test never reaches CFBD;
 *  - a per-attempt timeout, and ONE retry on a 429 or a 5xx (a thrown fetch or
 *    any other status is not retried);
 *  - a 16 MB cap, checked by the declared length first and then by a running
 *    byte count (the all-teams roster is 6.7 MB), so a runaway host cannot fill
 *    the action's memory;
 *  - `{ ok: true, data } | { ok: false, error }`, never a throw. A failed read
 *    is something the caller reports and skips its scope for, never "CFBD has
 *    nothing": an empty answer and a failed one differ.
 *
 * The key (`Authorization: Bearer`) comes in through the options, read from
 * the environment by the action. A missing key is a failed read before any
 * request. The key is never logged, returned or put in an error message: every
 * error text is scrubbed of it as a last line of defence.
 *
 * The call budget (P3) is a hook: `reserve` is awaited before EVERY attempt of
 * a counted call (the one retry included) and a `false` refuses the call before
 * it is made. `/info` is free and takes no reserve.
 *
 * Roster rows name their team by CFBD's `school` string, not an id, so
 * `fetchCollegeSeason` joins that string to the SAME run's `/teams?year=S`
 * (exact match on `school`; no alias, no case folding, no guess). A string with
 * no match, or with two matches, skips that row and is reported. A roster row's
 * `year` is a class year (sometimes polluted with the season) and is never read.
 * Only the fields the sync needs are kept; hometown, height, weight and recruit
 * ids never leave this file.
 *
 * Shapes measured 2026-12-10 (V7-V9): `/roster` ids are strings, `/teams` and
 * `/coaches` ids are numbers; `/coaches` carries `seasons[{teamId, year,
 * games}]`; `/info` carries `remainingCalls`.
 */

import {
  isCfbdAthleteId,
  isCfbdCoachId,
  isCfbdTeamId,
} from "../lib/sourceSlots";
import { COLLEGE_HISTORY_LISTED_MAX } from "../lib/footballSync/state";
import { cutCodePoints } from "../lib/redactMarketplaceText";

export const CFBD_BASE = "https://api.collegefootballdata.com";

/** A response or an error; never a throw. */
export type CfbdResult<T> = { ok: true; data: T } | { ok: false; error: string };

export type CfbdOptions = {
  /** The bearer key (`CFBD_API_KEY`). Absent or blank = a failed read, before any request. */
  apiKey: string | undefined;
  /**
   * Awaited before every attempt of a counted call, the single retry included
   * (P3). `false` refuses the call; a throw is a refusal too. Absent = the
   * counted calls are refused: a caller that forgot the budget cannot spend.
   */
  reserve?: () => Promise<boolean>;
  /** Injected in tests. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Per-attempt timeout. Defaults per call. */
  timeoutMs?: number;
  /** Wait before the single retry. Defaults to `RETRY_DELAY_MS`. */
  retryDelayMs?: number;
  /** Injected in tests so the retry does not wait. */
  sleep?: (ms: number) => Promise<void>;
  /** The most response bytes a call accepts. Defaults to `MAX_RESPONSE_BYTES`. */
  maxBytes?: number;
};

const MB = 1024 * 1024;
/** D13: the all-teams roster is 6.7 MB today; 16 MB leaves room and still stops a wrong body. */
export const MAX_RESPONSE_BYTES = 16 * MB;

const DEFAULT_TIMEOUT_MS = 15_000;
/** The all-teams roster is the big read. */
const ROSTER_TIMEOUT_MS = 60_000;
const RETRY_DELAY_MS = 1_000;

/** The calls a nightly can make: the calendar year's roster, last year's, `/teams`, `/coaches` (P4). */
export const NIGHTLY_CALLS = 4;
/** A season of history, or one run with the season given: `/roster`, `/teams`, `/coaches`. */
export const SEASON_CALLS = 3;
/** The link script's one `/teams` read. */
export const TEAMS_ONLY_CALLS = 1;
/**
 * P3: the `/info` preflight refuses when `remainingCalls` is below the calls a
 * run needs plus this margin. The per-deployment counter cannot see the other
 * deployments and products that share one pool.
 */
export const PREFLIGHT_MARGIN = 50;

// ---------------------------------------------------------------------------
// Types.

/** `/teams` narrowed: CFBD's team id, its `school` string and its `classification`. */
export type CfbdTeam = {
  cfbdTeamId: number;
  school: string;
  /** CFBD's own word, trimmed and lower-cased: `fbs`, `fcs`, `ii`, `ii/iii`, `iii`; "" when the row has none. Classifying it is the pure rules' call. */
  classification: string;
};

/** What the link script reads (P14): the slim team plus the names it matches NB teams by. */
export type CfbdLinkTeam = CfbdTeam & {
  mascot?: string;
  alternateNames?: string[];
};

/** One roster row, joined to its team. Hometown, height, weight, recruit ids and the class `year` are dropped. */
export type CfbdRosterRow = {
  /** CFBD's athlete id, canonical decimal text (an ESPN athlete id on modern years). */
  cfbdId: string;
  /** "First Last", as CFBD prints it. */
  name: string;
  cfbdTeamId: number;
  classification: string;
};

/** One coach's season row for the season read (`/coaches` `seasons[]` at that year). */
export type CfbdCoachSeason = {
  /** CFBD's coach id (its own id space; never an athlete id). */
  coachId: number;
  name: string;
  teamId: number;
  /** Games led. Whether a zero-game row counts is the pure rules' call (P8). */
  games: number;
};

/** One roster `team` string that matched no `/teams` school (or more than one) and how many rows it held. */
export type CfbdUnmatchedTeam = { team: string; rows: number };

/**
 * The slim blob a run stages in file storage (P2) and every later step reads.
 * Transient input: deleted at the run's end, never NB data.
 */
export type CfbdSeasonBlob = {
  version: 1;
  /** The season S (P4 for a nightly, the caller's for a history season). */
  season: number;
  teams: CfbdTeam[];
  roster: CfbdRosterRow[];
  /** null when the `/coaches` read failed; the coach pass fails alone then (D12). */
  coaches: CfbdCoachSeason[] | null;
  /** Why `coaches` is null. */
  coachesError?: string;
  /** Roster `team` strings with no unique `/teams` match, most rows first, at most `COLLEGE_HISTORY_LISTED_MAX`. Their rows are not in `roster`. */
  unmatchedTeams: CfbdUnmatchedTeam[];
  /** Every roster row skipped for an unmatched team string (the uncapped count). */
  unmatchedRows: number;
  /** Rows dropped for an unusable id, name or team field, by file. */
  skipped: { teams: number; roster: number; coaches: number };
};

/** `/info`, narrowed. */
export type CfbdInfo = { remainingCalls: number; monthlyLimit?: number };

/** What a `/roster?year=` read keeps before the team join. */
type RawRosterRow = { cfbdId: string; name: string; team: string };

// ---------------------------------------------------------------------------
// Transport.

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const retryable = (status: number): boolean => status === 429 || status >= 500;

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** `AbortSignal.timeout` aborts with a `TimeoutError` (its message is "The operation was aborted due to timeout"); a body read raises the same one. */
const isTimeout = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as { name?: unknown }).name === "TimeoutError";

/** Whatever happens, the key is not in the text. */
function scrub(text: string, key: string | undefined): string {
  const k = key?.trim();
  return k ? text.split(k).join("[redacted]") : text;
}

const failure = (
  label: string,
  detail: string,
  key: string | undefined,
): { ok: false; error: string } => ({
  ok: false,
  error: scrub(`CFBD request failed (${label}): ${detail}`, key),
});

/**
 * One counted-or-free GET with a timeout and a single retry on 429 / 5xx or a
 * timeout. Never throws. `counted` calls reserve before EVERY attempt.
 * `firstAttempt` is 1 when the caller already spent the retry (a body-read
 * timeout), so that call is the last. `attempt` says which one answered.
 */
async function getResponse(
  path: string,
  label: string,
  defaultTimeoutMs: number,
  counted: boolean,
  opts: CfbdOptions,
  firstAttempt = 0,
): Promise<{ ok: true; response: Response; attempt: number } | { ok: false; error: string }> {
  const key = opts.apiKey?.trim();
  if (!key) return { ok: false, error: "CFBD_API_KEY is not set" };
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs;
  const sleep = opts.sleep ?? defaultSleep;
  for (let attempt = firstAttempt; attempt < 2; attempt++) {
    if (counted) {
      let reserved = false;
      try {
        reserved = opts.reserve ? await opts.reserve() : false;
      } catch {
        reserved = false;
      }
      if (!reserved) {
        return failure(label, "the monthly call budget refused the call (not made)", key);
      }
    }
    let response: Response;
    try {
      response = await doFetch(`${CFBD_BASE}${path}`, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${key}`,
          // Generic on purpose: no personal details in a third party's logs.
          "User-Agent": "NeonBinder/1.0 (https://neonbinder.io)",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (attempt === 0 && isTimeout(error)) {
        await sleep(opts.retryDelayMs ?? RETRY_DELAY_MS);
        continue;
      }
      return failure(label, message(error), key);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (attempt === 0 && retryable(response.status)) {
        await sleep(opts.retryDelayMs ?? RETRY_DELAY_MS);
        continue;
      }
      return failure(label, `HTTP ${response.status}`, key);
    }
    return { ok: true, response, attempt };
  }
  /* c8 ignore next: the loop returns on both attempts. */
  return failure(label, "no answer", key);
}

/** The body as text, or `"over"` when it passes `maxBytes` (declared length first, then a running count). */
async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; over: true }> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, over: true };
  }
  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) return { ok: false, over: true };
    return { ok: true, text };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const parts: string[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return { ok: false, over: true };
    }
    parts.push(decoder.decode(value, { stream: true }));
  }
  parts.push(decoder.decode());
  return { ok: true, text: parts.join("") };
}

/** One GET, bounded and parsed as JSON. A truncated or malformed body is a failed read. */
async function getJson(
  path: string,
  label: string,
  defaultTimeoutMs: number,
  counted: boolean,
  opts: CfbdOptions,
): Promise<CfbdResult<unknown>> {
  const key = opts.apiKey?.trim();
  const maxBytes = opts.maxBytes ?? MAX_RESPONSE_BYTES;
  let got = await getResponse(path, label, defaultTimeoutMs, counted, opts);
  if (!got.ok) return got;
  let read: Awaited<ReturnType<typeof readBoundedText>>;
  try {
    read = await readBoundedText(got.response, maxBytes);
  } catch (error) {
    // The timeout covers the body too: one retry per request, so only when the request itself has not used it.
    if (!(got.attempt === 0 && isTimeout(error))) return failure(label, message(error), key);
    await (opts.sleep ?? defaultSleep)(opts.retryDelayMs ?? RETRY_DELAY_MS);
    got = await getResponse(path, label, defaultTimeoutMs, counted, opts, 1);
    if (!got.ok) return got;
    try {
      read = await readBoundedText(got.response, maxBytes);
    } catch (second) {
      return failure(label, message(second), key);
    }
  }
  if (!read.ok) return failure(label, "the response was over the size limit", key);
  try {
    return { ok: true, data: JSON.parse(read.text) as unknown };
  } catch {
    return failure(label, "the body was not JSON (truncated or the wrong body)", key);
  }
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

const text = (x: unknown): string | undefined => {
  if (typeof x !== "string") return undefined;
  const t = x.trim();
  return t === "" ? undefined : t;
};

/** A positive safe integer from a JSON number, or from the same number as plain digits. */
const wholeId = (x: unknown): number | undefined => {
  if (typeof x === "number") return Number.isSafeInteger(x) && x > 0 ? x : undefined;
  if (typeof x === "string" && /^[1-9]\d{0,15}$/.test(x)) {
    const n = Number(x);
    return Number.isSafeInteger(n) ? n : undefined;
  }
  return undefined;
};

const shapeFailure = (label: string, detail: string, key: string | undefined) => ({
  ok: false as const,
  error: scrub(`CFBD answer was not the expected shape (${label}): ${detail}`, key),
});

// ---------------------------------------------------------------------------
// Calls.

/**
 * `/info`: the key's allowance. Free: no reserve, not counted. The preflight
 * reads `remainingCalls` (the shared pool, which the per-deployment counter
 * cannot see).
 */
export async function getInfo(opts: CfbdOptions): Promise<CfbdResult<CfbdInfo>> {
  const got = await getJson("/info", "/info", DEFAULT_TIMEOUT_MS, false, opts);
  if (!got.ok) return got;
  const key = opts.apiKey?.trim();
  if (!isRecord(got.data) || typeof got.data.remainingCalls !== "number" || !Number.isFinite(got.data.remainingCalls)) {
    return shapeFailure("/info", "no remainingCalls", key);
  }
  const monthlyLimit =
    typeof got.data.monthlyLimit === "number" && Number.isFinite(got.data.monthlyLimit)
      ? got.data.monthlyLimit
      : undefined;
  return {
    ok: true,
    data: {
      remainingCalls: got.data.remainingCalls,
      ...(monthlyLimit !== undefined ? { monthlyLimit } : {}),
    },
  };
}

/** The `/info` preflight: ok only when the pool still holds `needed` calls plus the margin. */
export async function preflight(
  needed: number,
  opts: CfbdOptions,
): Promise<CfbdResult<CfbdInfo>> {
  const info = await getInfo(opts);
  if (!info.ok) return info;
  if (info.data.remainingCalls < needed + PREFLIGHT_MARGIN) {
    return {
      ok: false,
      error: `CFBD has ${info.data.remainingCalls} calls left this month, under the ${needed + PREFLIGHT_MARGIN} a run needs (${needed} and a ${PREFLIGHT_MARGIN} margin); not started`,
    };
  }
  return info;
}

const teamsPath = (year: number | undefined): string =>
  year === undefined ? "/teams" : `/teams?year=${year}`;

const validYear = (year: number): boolean => Number.isInteger(year) && year >= 1900 && year <= 9999;

/**
 * `/teams` (or `/teams?year=S`): each team's id, `school` and `classification`.
 * A row with no usable id or school is skipped and counted.
 */
export async function getTeams(
  year: number | undefined,
  opts: CfbdOptions,
): Promise<CfbdResult<{ teams: CfbdLinkTeam[]; skipped: number }>> {
  if (year !== undefined && !validYear(year)) {
    return { ok: false, error: `CFBD teams season is not a year (${year})` };
  }
  const label = teamsPath(year);
  const got = await getJson(label, label, DEFAULT_TIMEOUT_MS, true, opts);
  if (!got.ok) return got;
  if (!Array.isArray(got.data)) return shapeFailure(label, "not a list", opts.apiKey?.trim());
  const teams: CfbdLinkTeam[] = [];
  let skipped = 0;
  for (const row of got.data as unknown[]) {
    const cfbdTeamId = isRecord(row) ? row.id : undefined;
    const school = isRecord(row) ? text(row.school) : undefined;
    if (!isRecord(row) || !isCfbdTeamId(cfbdTeamId) || !school) {
      skipped += 1;
      continue;
    }
    const mascot = text(row.mascot);
    const alternateNames = Array.isArray(row.alternateNames)
      ? row.alternateNames.map(text).filter((n): n is string => n !== undefined)
      : [];
    teams.push({
      cfbdTeamId,
      school,
      classification: (text(row.classification) ?? "").toLowerCase(),
      ...(mascot ? { mascot } : {}),
      ...(alternateNames.length > 0 ? { alternateNames } : {}),
    });
  }
  return { ok: true, data: { teams, skipped } };
}

/**
 * `/roster?year=S` with no team: every team's roster, one row per athlete per
 * team. `rawRows` is the list length before narrowing: "has rows" (P4) reads
 * it, so a list of only unusable rows is still a season CFBD has. A row with
 * no usable id, name or team string is skipped and counted. The class `year`
 * is never read.
 */
export async function getRoster(
  season: number,
  opts: CfbdOptions,
): Promise<CfbdResult<{ rows: RawRosterRow[]; rawRows: number; skipped: number }>> {
  if (!validYear(season)) return { ok: false, error: `CFBD roster season is not a year (${season})` };
  const label = `/roster?year=${season}`;
  const got = await getJson(label, label, ROSTER_TIMEOUT_MS, true, opts);
  if (!got.ok) return got;
  if (!Array.isArray(got.data)) return shapeFailure(label, "not a list", opts.apiKey?.trim());
  const list = got.data as unknown[];
  const rows: RawRosterRow[] = [];
  let skipped = 0;
  for (const row of list) {
    if (!isRecord(row)) {
      skipped += 1;
      continue;
    }
    const id = typeof row.id === "number" ? String(row.id) : row.id;
    const first = text(row.firstName);
    const last = text(row.lastName);
    const team = text(row.team);
    const name = [first, last].filter((p): p is string => p !== undefined).join(" ");
    if (!isCfbdAthleteId(id) || name === "" || !team) {
      skipped += 1;
      continue;
    }
    rows.push({ cfbdId: id, name, team });
  }
  return { ok: true, data: { rows, rawRows: list.length, skipped } };
}

/**
 * `/coaches?year=S`: each head coach's season rows AT S (D19: the team is
 * `seasons[].teamId`, so no school-string join). One entry per (coach, season
 * row of that year); a row with no usable coach id, name, team id or year, or
 * of another year, is skipped and counted. A zero-game row is KEPT: whether it
 * counts is the pure rules' call (P8).
 */
export async function getCoachSeasons(
  season: number,
  opts: CfbdOptions,
): Promise<CfbdResult<{ coaches: CfbdCoachSeason[]; skipped: number }>> {
  if (!validYear(season)) return { ok: false, error: `CFBD coaches season is not a year (${season})` };
  const label = `/coaches?year=${season}`;
  const got = await getJson(label, label, DEFAULT_TIMEOUT_MS, true, opts);
  if (!got.ok) return got;
  if (!Array.isArray(got.data)) return shapeFailure(label, "not a list", opts.apiKey?.trim());
  const coaches: CfbdCoachSeason[] = [];
  let skipped = 0;
  for (const row of got.data as unknown[]) {
    const coachId = isRecord(row) ? wholeId(row.id) : undefined;
    const first = isRecord(row) ? text(row.firstName) : undefined;
    const last = isRecord(row) ? text(row.lastName) : undefined;
    const name = [first, last].filter((p): p is string => p !== undefined).join(" ");
    if (!isRecord(row) || coachId === undefined || !isCfbdCoachId(String(coachId)) || name === "" || !Array.isArray(row.seasons)) {
      skipped += 1;
      continue;
    }
    for (const s of row.seasons as unknown[]) {
      if (!isRecord(s) || s.year !== season) continue;
      const teamId = s.teamId;
      const games = s.games;
      if (!isCfbdTeamId(teamId) || typeof games !== "number" || !Number.isFinite(games) || games < 0) {
        skipped += 1;
        continue;
      }
      coaches.push({ coachId, name, teamId, games });
    }
  }
  return { ok: true, data: { coaches, skipped } };
}

// ---------------------------------------------------------------------------
// The season (P2, P4).

export type FetchSeasonOptions = CfbdOptions & {
  /** The season to read. Absent = the nightly's rule (P4: the calendar year when its roster has rows, else the year before). */
  season?: number;
  /** Injected in tests. Defaults to `Date.now`. */
  now?: () => number;
};

/** How many calls this read can make, for the preflight (P3). */
export const callsNeeded = (season: number | undefined): number =>
  season === undefined ? NIGHTLY_CALLS : SEASON_CALLS;

/** The longest roster `team` text kept in the unmatched list. */
export const UNMATCHED_TEAM_MAX = 80;

/**
 * Joins roster `team` strings to the same run's `/teams` schools, EXACT match.
 * A school string two teams share is ambiguous and matches nothing: it is
 * reported, never given to the first.
 */
export function joinRosterToTeams(
  rows: readonly RawRosterRow[],
  teams: readonly CfbdTeam[],
): { roster: CfbdRosterRow[]; unmatchedTeams: CfbdUnmatchedTeam[]; unmatchedRows: number } {
  const bySchool = new Map<string, CfbdTeam | null>();
  for (const t of teams) bySchool.set(t.school, bySchool.has(t.school) ? null : t);
  const roster: CfbdRosterRow[] = [];
  const unmatched = new Map<string, number>();
  let unmatchedRows = 0;
  for (const row of rows) {
    const team = bySchool.get(row.team);
    if (!team) {
      // CFBD's text is cut once here, so every reader of the list sees a bounded name.
      const listed = cutCodePoints(row.team, UNMATCHED_TEAM_MAX);
      unmatched.set(listed, (unmatched.get(listed) ?? 0) + 1);
      unmatchedRows += 1;
      continue;
    }
    roster.push({
      cfbdId: row.cfbdId,
      name: row.name,
      cfbdTeamId: team.cfbdTeamId,
      classification: team.classification,
    });
  }
  const unmatchedTeams = [...unmatched.entries()]
    .map(([team, n]) => ({ team, rows: n }))
    .sort((a, b) => b.rows - a.rows || (a.team < b.team ? -1 : a.team > b.team ? 1 : 0))
    .slice(0, COLLEGE_HISTORY_LISTED_MAX);
  return { roster, unmatchedTeams, unmatchedRows };
}

/**
 * The whole fetch for one run (P2): the `/info` preflight, the season (P4),
 * `/roster`, `/teams?year=S`, `/coaches?year=S`, the join and the slim blob.
 * No NB data is read or needed.
 *
 *  - The season: given, it is used as is (an empty roster is then an answer,
 *    not a failure). Absent, the calendar year when `/roster?year=Y` has rows,
 *    else Y-1; both empty is a failed read. That is 3 calls in season, 4 off it.
 *  - A failed `/info`, a refusal, a failed `/roster` or `/teams` fails the whole
 *    fetch and writes nothing. A failed `/coaches` leaves the blob with
 *    `coaches: null` and its reason, so only the coach pass fails (D12).
 */
export async function fetchCollegeSeason(
  opts: FetchSeasonOptions,
): Promise<CfbdResult<CfbdSeasonBlob>> {
  const key = opts.apiKey?.trim();
  if (!key) return { ok: false, error: "CFBD_API_KEY is not set" };
  if (opts.season !== undefined && !validYear(opts.season)) {
    return { ok: false, error: `CFBD season is not a year (${opts.season})` };
  }
  const info = await preflight(callsNeeded(opts.season), opts);
  if (!info.ok) return info;

  let season: number;
  let roster: Extract<Awaited<ReturnType<typeof getRoster>>, { ok: true }>["data"];
  if (opts.season !== undefined) {
    season = opts.season;
    const got = await getRoster(season, opts);
    if (!got.ok) return got;
    roster = got.data;
  } else {
    const calendarYear = new Date((opts.now ?? Date.now)()).getUTCFullYear();
    const first = await getRoster(calendarYear, opts);
    if (!first.ok) return first;
    if (first.data.rawRows > 0) {
      season = calendarYear;
      roster = first.data;
    } else {
      const second = await getRoster(calendarYear - 1, opts);
      if (!second.ok) return second;
      if (second.data.rawRows === 0) {
        return {
          ok: false,
          error: `CFBD has no roster for ${calendarYear} or ${calendarYear - 1}`,
        };
      }
      season = calendarYear - 1;
      roster = second.data;
    }
  }

  const teamsRead = await getTeams(season, opts);
  if (!teamsRead.ok) return teamsRead;
  const teams: CfbdTeam[] = teamsRead.data.teams.map((t) => ({
    cfbdTeamId: t.cfbdTeamId,
    school: t.school,
    classification: t.classification,
  }));

  const joined = joinRosterToTeams(roster.rows, teams);
  const coachesRead = await getCoachSeasons(season, opts);

  return {
    ok: true,
    data: {
      version: 1,
      season,
      teams,
      roster: joined.roster,
      coaches: coachesRead.ok ? coachesRead.data.coaches : null,
      ...(coachesRead.ok ? {} : { coachesError: coachesRead.error }),
      unmatchedTeams: joined.unmatchedTeams,
      unmatchedRows: joined.unmatchedRows,
      skipped: {
        teams: teamsRead.data.skipped,
        roster: roster.skipped,
        coaches: coachesRead.ok ? coachesRead.data.skipped : 0,
      },
    },
  };
}

/**
 * The link script's read (P14): the slim `/teams` list, for `year` or, with
 * none, CFBD's no-year list (which reaches programmes a season's list lacks).
 * Preflighted and counted like any run.
 */
export async function fetchTeamsForLink(
  year: number | undefined,
  opts: CfbdOptions,
): Promise<CfbdResult<CfbdLinkTeam[]>> {
  if (!opts.apiKey?.trim()) return { ok: false, error: "CFBD_API_KEY is not set" };
  const info = await preflight(TEAMS_ONLY_CALLS, opts);
  if (!info.ok) return info;
  const got = await getTeams(year, opts);
  if (!got.ok) return got;
  return { ok: true, data: got.data.teams };
}

// ---------------------------------------------------------------------------
// The staged blob, read back.

/**
 * Reads a staged blob's text back. A body that is not this version's shape is
 * `null`, so a step never reads an older deploy's blob as this one's.
 */
export function parseSeasonBlob(body: string): CfbdSeasonBlob | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (
    !isRecord(parsed) ||
    parsed.version !== 1 ||
    typeof parsed.season !== "number" ||
    !Array.isArray(parsed.teams) ||
    !Array.isArray(parsed.roster) ||
    !(parsed.coaches === null || Array.isArray(parsed.coaches)) ||
    !Array.isArray(parsed.unmatchedTeams) ||
    typeof parsed.unmatchedRows !== "number" ||
    !isRecord(parsed.skipped)
  ) {
    return null;
  }
  return parsed as unknown as CfbdSeasonBlob;
}
