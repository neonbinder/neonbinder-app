/**
 * NEO-907 (H1): the NHL's own data, for the three things the open roster files
 * (`nhlGameRosters.ts`) do not carry: a player's birth date, a year's draft
 * picks, and head coaches. The NHL is an input and a link, never NB's truth:
 * nothing here writes anything, and a parsed answer is only ever offered to
 * the pure rules.
 *
 * Two fixed hosts, no others:
 *  - `api-web.nhle.com`: one player's own page (`/v1/player/{id}/landing`),
 *    read for the birth date of a player NB has no date for.
 *  - `records.nhl.com`: the draft, the coach list, a coach's record with each
 *    franchise, each franchise's coaching history (dated tenures, an HTML
 *    list) and which team id a franchise played under by season.
 *
 * Posture as `espnCoaches.ts`, through the shared `releaseFiles.ts` transport:
 * an injectable `fetch`, a timeout, ONE retry on a 429 or a 5xx, byte-bounded
 * reads, an answer from any other host refused, `{ ok }` results and never a
 * throw, a generic User-Agent. Facts only: ids, names, birth dates, seasons and
 * counts; headshots, biographies, hall-of-fame flags and the like are never
 * returned. Names pass through `cleanseExternalName`; ids are checked against
 * their shape (never cleansed) before they are put in a URL or returned.
 *
 * The records host caps a list at 1,000 rows and says how many there are
 * (`total`). A list is read page by page with `start=` until `total` rows have
 * arrived; a list that ends early, runs over, or changes its total between
 * pages is a failed read, never a partial answer. An empty list (`total: 0`)
 * is a valid answer (a draft that has not happened yet).
 *
 * A season here is its START year (2026 is 2026-27, as everywhere in NB); the
 * source writes it as an eight-digit id (`20262027`), converted by
 * `seasonOfId`. A source id that does not fit its shape is skipped and counted
 * in `skipped`, never carried on.
 *
 * Sizes measured 2026-12-18: a player's page 60-100 KB, the draft 125 KB, the
 * coach list 780 KB (576 coaches), the regular-season coach records 605 KB
 * (690 rows), the franchise detail 155 KB (40 franchises), team totals 40 KB.
 */

import { cleanseExternalName } from "../../lib/entities/cleanse-name";
import type {
  NhlCoach,
  NhlCoachFranchiseRecord,
  NhlDraftPick,
  NhlFranchiseCoachingHistory,
  NhlFranchiseTeam,
  NhlPlayerFacts,
} from "../lib/hockeySync/types";
import { getResponse, MB, streamBoundedText, type ReleaseOptions } from "./releaseFiles";
import { birthDateOf } from "./sportsdataverse";

const SOURCE = "nhl";
export const NHL_WEB_HOST = "https://api-web.nhle.com";
export const NHL_RECORDS_HOST = "https://records.nhl.com";
const RECORDS_API = `${NHL_RECORDS_HOST}/site/api`;

/** A response or an error; never a throw. `status` is the HTTP status of a refusal. */
export type NhlResult<T> = { ok: true; data: T } | { ok: false; error: string; status?: number };

export type NhlOptions = ReleaseOptions;

const FETCH_TIMEOUT_MS = 15_000;

/** The most bytes each read accepts (one page, for a paged list). */
export const MAX_BYTES = {
  landing: 1 * MB,
  draft: 2 * MB,
  coaches: 3 * MB,
  coachFranchiseRecords: 4 * MB,
  franchiseDetail: 2 * MB,
  franchiseTeams: 1 * MB,
} as const;

/** A list is never read past this many pages or rows, whatever `total` claims. */
const MAX_PAGES = 20;
const MAX_ROWS = 20_000;

// ---------------------------------------------------------------------------
// Id shapes.

/** An NHL player id: `8` and six digits (every id seen fits). */
export const isNhlPlayerId = (x: unknown): x is string => typeof x === "string" && /^8\d{6}$/.test(x);
/** An NHL coach id: plain digits, no leading zero. */
export const isNhlCoachId = (x: unknown): x is string => typeof x === "string" && /^[1-9]\d{0,5}$/.test(x);
/** An NHL franchise id: plain digits, no leading zero. */
export const isNhlFranchiseId = (x: unknown): x is string => typeof x === "string" && /^[1-9]\d{0,2}$/.test(x);
/** An NHL team id: plain digits, no leading zero. */
export const isNhlTeamId = (x: unknown): x is string => typeof x === "string" && /^[1-9]\d{0,2}$/.test(x);

/** An id as a digit string, whether the source wrote it as a string or a number. */
function idText(value: unknown): string | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value : undefined;
}
const playerIdOf = (value: unknown): string | undefined => {
  const text = idText(value);
  return isNhlPlayerId(text) ? text : undefined;
};
const coachIdOf = (value: unknown): string | undefined => {
  const text = idText(value);
  return isNhlCoachId(text) ? text : undefined;
};
const franchiseIdOf = (value: unknown): string | undefined => {
  const text = idText(value);
  return isNhlFranchiseId(text) ? text : undefined;
};
const teamIdOf = (value: unknown): string | undefined => {
  const text = idText(value);
  return isNhlTeamId(text) ? text : undefined;
};

/**
 * The START year of a season id (`20262027` is 2026). The id must be two
 * consecutive years, eight digits; anything else is not a season.
 */
export function seasonOfId(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 10_000_000 || value > 99_999_999) return undefined;
  const start = Math.floor(value / 10_000);
  const end = value % 10_000;
  return end === start + 1 && start >= 1900 ? start : undefined;
}

/** The source's eight-digit id for a start year (2026 is `20262027`). */
export const seasonId = (season: number): number => season * 10_000 + season + 1;

const isYear = (year: number): boolean => Number.isInteger(year) && year >= 1900 && year <= 9999;

// ---------------------------------------------------------------------------
// URLs. Ids and years are checked by the callers before they get here.

/** `start` is the first row of a page; the first page leaves it out of the question. */
const paged = (base: string, start: number): string =>
  `${base}${base.includes("?") ? "&" : "?"}start=${start}`;

export const NHL_URLS = {
  landing: (playerId: string) => `${NHL_WEB_HOST}/v1/player/${playerId}/landing`,
  draft: (year: number, start = 0) => paged(`${RECORDS_API}/draft?cayenneExp=draftYear=${year}`, start),
  coaches: (start = 0) => paged(`${RECORDS_API}/coach`, start),
  /** Regular season only (gameTypeId 2), with each coach's id and player id. `endSeason` is a start year. */
  coachFranchiseRecords: (filter: { endSeason?: number } = {}, start = 0) =>
    paged(
      `${RECORDS_API}/coach-franchise-records?cayenneExp=gameTypeId=2${
        filter.endSeason === undefined ? "" : `%20and%20endSeason=${seasonId(filter.endSeason)}`
      }&include=coach.id&include=coach.playerId`,
      start,
    ),
  franchiseDetail: (start = 0) => paged(`${RECORDS_API}/franchise-detail`, start),
  /** One row per team id a franchise played under, regular season only. */
  franchiseTeams: (start = 0) => paged(`${RECORDS_API}/franchise-team-totals?cayenneExp=gameTypeId=2`, start),
} as const;

// ---------------------------------------------------------------------------
// Transport and narrowing helpers.

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const requestFailed = (label: string, detail: string): { ok: false; error: string } => ({
  ok: false,
  error: `${SOURCE} request failed (${label}): ${detail}`,
});

const malformed = (label: string, what: string): { ok: false; error: string } => ({
  ok: false,
  error: `${SOURCE} response was not the expected shape (${label}): ${what}`,
});

/** A name, cleansed; absent when nothing is left. */
function cleanName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleansed = cleanseExternalName(value);
  return cleansed === "" ? undefined : cleansed;
}

/** `first last` from two parts, cleansed; absent when neither survives. */
const joinName = (first: unknown, last: unknown): string | undefined =>
  cleanName([cleanName(first), cleanName(last)].filter(Boolean).join(" "));

/** A birth date as `YYYY-MM-DD`, read as written; null when absent or unreal. */
const birthDateOrNull = (value: unknown): string | null =>
  (typeof value === "string" ? birthDateOf(value) : undefined) ?? null;

/** GETs one JSON body, bounded, on the host asked. Never throws. */
async function getJson(url: string, label: string, maxBytes: number, opts: NhlOptions): Promise<NhlResult<unknown>> {
  const got = await getResponse(SOURCE, url, label, "application/json", FETCH_TIMEOUT_MS, opts, "GET", true);
  if (!got.ok) return got;
  const parts: string[] = [];
  let read: "done" | "over" | "stopped";
  try {
    read = await streamBoundedText(got.response, opts.maxBytes ?? maxBytes, (text) => {
      parts.push(text);
      return true;
    });
  } catch (error) {
    return requestFailed(label, error instanceof Error ? error.message : String(error));
  }
  if (read === "over") return requestFailed(label, "the response was over the size limit");
  try {
    return { ok: true, data: JSON.parse(parts.join("")) as unknown };
  } catch {
    return requestFailed(label, "the body was not JSON");
  }
}

/**
 * Every row of a records list: page by page until `total` rows have arrived.
 * Fails (never returns part of a list) when a page is not `{ data: [], total }`,
 * when the total changes between pages, when more rows arrive than `total`,
 * when a page comes back empty before `total` is reached, or when the list is
 * bigger than this reader will hold.
 */
async function getRecordRows(
  urlFor: (start: number) => string,
  label: string,
  maxBytes: number,
  opts: NhlOptions,
): Promise<NhlResult<unknown[]>> {
  const rows: unknown[] = [];
  let total: number | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await getJson(urlFor(rows.length), `${label} from row ${rows.length}`, maxBytes, opts);
    if (!res.ok) return res;
    if (!isRecord(res.data)) return malformed(label, "not an object");
    const { data, total: said } = res.data;
    if (!Array.isArray(data)) return malformed(label, "data is not a list");
    if (typeof said !== "number" || !Number.isSafeInteger(said) || said < 0) return malformed(label, "total is not a count");
    if (said > MAX_ROWS) return malformed(label, `total is over ${MAX_ROWS} rows`);
    if (total !== undefined && said !== total) return malformed(label, "total changed between pages");
    total = said;
    rows.push(...data);
    if (rows.length > total) return malformed(label, `read ${rows.length} rows, total says ${total}`);
    if (rows.length === total) return { ok: true, data: rows };
    if (data.length === 0) return malformed(label, `list ended at ${rows.length} rows, total says ${total}`);
  }
  return malformed(label, "too many pages");
}

// ---------------------------------------------------------------------------
// A player's own page.

/**
 * One player's facts from his own page: names and birth date. The answer's own
 * id must be the one asked for. A page with no usable name is a failed read;
 * a missing or unreal birth date is `null`. A failed call is an error for this
 * player only.
 */
export async function getPlayerFacts(
  nhlPlayerId: string,
  opts: NhlOptions = {},
): Promise<NhlResult<NhlPlayerFacts>> {
  if (!isNhlPlayerId(nhlPlayerId)) return { ok: false, error: `${SOURCE} player id is not an id` };
  const label = `player ${nhlPlayerId}`;
  const res = await getJson(NHL_URLS.landing(nhlPlayerId), label, MAX_BYTES.landing, opts);
  if (!res.ok) return res;
  if (!isRecord(res.data)) return malformed(label, "not an object");
  if (playerIdOf(res.data.playerId) !== nhlPlayerId) return malformed(label, "id is not the player asked for");
  const localized = (value: unknown): unknown => (isRecord(value) ? value.default : undefined);
  const firstName = cleanName(localized(res.data.firstName));
  const lastName = cleanName(localized(res.data.lastName));
  if (!firstName || !lastName) return malformed(label, "no name");
  return {
    ok: true,
    data: { nhlPlayerId, firstName, lastName, birthDate: birthDateOrNull(res.data.birthDate) },
  };
}

// ---------------------------------------------------------------------------
// The draft.

/**
 * A year's draft picks, in the source's order. An empty list is a valid answer
 * (a draft that has not happened). A pick with no usable player id is returned
 * with `nhlPlayerId: null` (it has no id yet); a pick with no name, or of
 * another year than the one asked for, is dropped and counted in `skipped`.
 */
export async function getDraft(
  year: number,
  opts: NhlOptions = {},
): Promise<NhlResult<{ picks: NhlDraftPick[]; skipped: number }>> {
  if (!isYear(year)) return { ok: false, error: `${SOURCE} draft year is not a year (${year})` };
  const label = `draft ${year}`;
  const res = await getRecordRows((start) => NHL_URLS.draft(year, start), label, MAX_BYTES.draft, opts);
  if (!res.ok) return res;
  const picks: NhlDraftPick[] = [];
  let skipped = 0;
  for (const row of res.data) {
    const fullName = isRecord(row) ? (cleanName(row.playerName) ?? joinName(row.firstName, row.lastName)) : undefined;
    if (!isRecord(row) || !fullName || row.draftYear !== year) {
      skipped += 1;
      continue;
    }
    const overall = row.overallPickNumber;
    picks.push({
      nhlPlayerId: playerIdOf(row.playerId) ?? null,
      fullName,
      birthDate: birthDateOrNull(row.birthDate),
      draftYear: year,
      overallPick: typeof overall === "number" && Number.isSafeInteger(overall) && overall >= 1 ? overall : null,
    });
  }
  return { ok: true, data: { picks, skipped } };
}

// ---------------------------------------------------------------------------
// Coaches.

/**
 * Every coach the source lists: id, his player id when he also played, name
 * and birth date. An entry with no usable id or name is dropped and counted in
 * `skipped`. An unusable player id is `null`, never a guess.
 */
export async function getCoaches(
  opts: NhlOptions = {},
): Promise<NhlResult<{ coaches: NhlCoach[]; skipped: number }>> {
  const res = await getRecordRows((start) => NHL_URLS.coaches(start), "coaches", MAX_BYTES.coaches, opts);
  if (!res.ok) return res;
  const coaches: NhlCoach[] = [];
  let skipped = 0;
  for (const row of res.data) {
    const nhlCoachId = isRecord(row) ? coachIdOf(row.id) : undefined;
    const fullName = isRecord(row) ? (cleanName(row.fullName) ?? joinName(row.firstName, row.lastName)) : undefined;
    if (!isRecord(row) || !nhlCoachId || !fullName) {
      skipped += 1;
      continue;
    }
    coaches.push({
      nhlCoachId,
      nhlPlayerId: playerIdOf(row.playerId) ?? null,
      fullName,
      birthDate: birthDateOrNull(row.birthDate),
    });
  }
  return { ok: true, data: { coaches, skipped } };
}

/**
 * Each coach's REGULAR-SEASON record with each franchise (one row per coach
 * and franchise): the seasons he coached in, and how many of them. With
 * `endSeason` (a start year), only records that end in that season: the
 * nightly read, which lists every coach of the season so far. Without it, all
 * of history.
 *
 * Read page by page until `total` rows have arrived; a short or over-long list
 * is a failed read. A row that is not regular season, or has no usable coach
 * id, franchise id, season span, season count or name, is dropped and counted
 * in `skipped`. An unusable player id is `null`.
 */
export async function getCoachFranchiseRecords(
  filter: { endSeason?: number } = {},
  opts: NhlOptions = {},
): Promise<NhlResult<{ records: NhlCoachFranchiseRecord[]; skipped: number }>> {
  if (filter.endSeason !== undefined && !isYear(filter.endSeason)) {
    return { ok: false, error: `${SOURCE} season is not a year (${filter.endSeason})` };
  }
  const label = filter.endSeason === undefined ? "coach records" : `coach records ending ${filter.endSeason}`;
  const res = await getRecordRows(
    (start) => NHL_URLS.coachFranchiseRecords(filter, start),
    label,
    MAX_BYTES.coachFranchiseRecords,
    opts,
  );
  if (!res.ok) return res;
  const records: NhlCoachFranchiseRecord[] = [];
  let skipped = 0;
  for (const row of res.data) {
    const coach = isRecord(row) && isRecord(row.coach) ? row.coach : undefined;
    const nhlCoachId = coach ? coachIdOf(coach.id) : undefined;
    const franchiseId = isRecord(row) ? franchiseIdOf(row.franchiseId) : undefined;
    const startSeason = isRecord(row) ? seasonOfId(row.startSeason) : undefined;
    const endSeason = isRecord(row) ? seasonOfId(row.endSeason) : undefined;
    const coachName = isRecord(row)
      ? (cleanName(row.coachName) ?? joinName(row.firstName, row.lastName))
      : undefined;
    const seasons = isRecord(row) ? row.seasons : undefined;
    if (
      !isRecord(row) ||
      row.gameTypeId !== 2 ||
      !coach ||
      !nhlCoachId ||
      !franchiseId ||
      startSeason === undefined ||
      endSeason === undefined ||
      endSeason < startSeason ||
      !coachName ||
      typeof seasons !== "number" ||
      !Number.isSafeInteger(seasons) ||
      seasons < 1
    ) {
      skipped += 1;
      continue;
    }
    records.push({
      nhlCoachId,
      nhlPlayerId: playerIdOf(coach.playerId) ?? null,
      coachName,
      franchiseId,
      startSeason,
      endSeason,
      seasons,
    });
  }
  return { ok: true, data: { records, skipped } };
}

// ---------------------------------------------------------------------------
// Franchises.

/**
 * Every franchise's dated coaching history, as the source's HTML, RAW: an
 * untrusted string for the pure parser, never rendered. A franchise the source
 * has no history for is `html: ""`. An entry with no usable franchise id is
 * dropped and counted in `skipped`.
 */
export async function getFranchiseCoachingHistories(
  opts: NhlOptions = {},
): Promise<NhlResult<{ histories: NhlFranchiseCoachingHistory[]; skipped: number }>> {
  const res = await getRecordRows(
    (start) => NHL_URLS.franchiseDetail(start),
    "franchise detail",
    MAX_BYTES.franchiseDetail,
    opts,
  );
  if (!res.ok) return res;
  const histories: NhlFranchiseCoachingHistory[] = [];
  let skipped = 0;
  for (const row of res.data) {
    const franchiseId = isRecord(row) ? franchiseIdOf(row.id) : undefined;
    if (!isRecord(row) || !franchiseId) {
      skipped += 1;
      continue;
    }
    histories.push({ franchiseId, html: typeof row.coachingHistory === "string" ? row.coachingHistory : "" });
  }
  return { ok: true, data: { histories, skipped } };
}

/**
 * Which team id each franchise played under, by season (regular-season
 * totals: one row per franchise and team id). `lastSeason: null` is the
 * current team id. An entry with no usable franchise id, team id or first
 * season, or whose last season precedes its first, is dropped and counted in
 * `skipped`.
 */
export async function getFranchiseTeams(
  opts: NhlOptions = {},
): Promise<NhlResult<{ teams: NhlFranchiseTeam[]; skipped: number }>> {
  const res = await getRecordRows(
    (start) => NHL_URLS.franchiseTeams(start),
    "franchise teams",
    MAX_BYTES.franchiseTeams,
    opts,
  );
  if (!res.ok) return res;
  const teams: NhlFranchiseTeam[] = [];
  let skipped = 0;
  for (const row of res.data) {
    const franchiseId = isRecord(row) ? franchiseIdOf(row.franchiseId) : undefined;
    const nhlTeamId = isRecord(row) ? teamIdOf(row.teamId) : undefined;
    const firstSeason = isRecord(row) ? seasonOfId(row.firstSeasonId) : undefined;
    const lastSeason = isRecord(row) && row.lastSeasonId !== null ? seasonOfId(row.lastSeasonId) : null;
    if (
      !isRecord(row) ||
      row.gameTypeId !== 2 ||
      !franchiseId ||
      !nhlTeamId ||
      firstSeason === undefined ||
      lastSeason === undefined ||
      (lastSeason !== null && lastSeason < firstSeason)
    ) {
      skipped += 1;
      continue;
    }
    teams.push({ franchiseId, nhlTeamId, firstSeason, lastSeason });
  }
  return { ok: true, data: { teams, skipped } };
}
