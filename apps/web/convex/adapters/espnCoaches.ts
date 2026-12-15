/**
 * NEO-834 (A3): ESPN's head coaches for the NBA and WNBA (NEO-830 B9). ESPN is
 * an input and a link, never NB's truth: nothing here writes anything.
 *
 * Two reads, on two fixed hosts:
 *  - NOW: `site.web.api.espn.com`, a team's site roster, whose `coach` field is
 *    a list of `{ id, firstName, lastName }`. (The plain `site.api` host rejects
 *    the service; see `espn.ts`.) An empty or missing list is "no coach", not an
 *    error. A failed call is an error for THAT team only: the caller asks the
 *    next team.
 *  - HISTORY, once: `sports.core.api.espn.com`, a team's coach list for a
 *    season (`{ count, items: [{ $ref }] }`), then one coach's detail for that
 *    season (id, names, birth date). A `$ref` is never followed: the coach id is
 *    parsed out of it, checked to be digits, and the URL is built here on the
 *    fixed host.
 *
 * Which teams to ask is the caller's: it reads the ESPN team ids off the linked
 * NB teams (as MLB's `managersOfTeam` does), so there is no team list here.
 *
 * ESPN labels NBA seasons by their ENDING year, as hoopR does (confirmed
 * 2026-12-14: Golden State's 2014 coach is Mark Jackson, 2013-14, and 2015 is
 * Steve Kerr, 2014-15), so a coach-season label converts to NB's year with
 * `stintYear` from `sportsdataverse.ts`, the one place that conversion exists.
 * ESPN's WNBA coach data starts in 2012; an earlier season answers `count: 0`.
 *
 * Which season a current coach belongs to is the caller's, read from the
 * regular season's dates (`getRegularSeasonWindow`).
 *
 * Posture as `nflverse.ts`, through the shared `releaseFiles.ts` transport: an
 * injectable `fetch`, a timeout, ONE retry on a 429 or a 5xx, byte-bounded
 * reads, `{ ok }` results and never a throw, a generic User-Agent. Facts only:
 * an id, a name and a birth date. Headshots, birthplace, records, college and
 * the like are never returned. Names pass through `cleanseExternalName`.
 */

import { cleanseExternalName } from "../../lib/entities/cleanse-name";
import { isEspnLeagueId, isEspnTeamId } from "../lib/sourceSlots";
import { birthDateOf, type BasketballLeague } from "./sportsdataverse";
import {
  getResponse,
  streamBoundedText,
  type ReleaseOptions,
} from "./releaseFiles";

const SOURCE = "espn";
export const ESPN_SITE_HOST = "https://site.web.api.espn.com";
export const ESPN_CORE_HOST = "https://sports.core.api.espn.com";

/** A response or an error; never a throw. `status` is the HTTP status of a refusal. */
export type EspnCoachResult<T> = { ok: true; data: T } | { ok: false; error: string; status?: number };

export type EspnCoachOptions = ReleaseOptions;

const FETCH_TIMEOUT_MS = 10_000;
/** A site team roster is the big read (every player, with images); the coach lists and details are tiny. */
export const MAX_BYTES = {
  siteRoster: 2 * 1024 * 1024,
  core: 256 * 1024,
} as const;

/**
 * The coach id at the end of a coach `$ref`, before an optional query. Any digits
 * are captured; `isEspnLeagueId` (the slot guard) then decides, so a "0" or a
 * leading-zero id is skipped and counted like any other unusable entry.
 */
const COACH_REF_ID = /\/coaches\/(\d{1,12})(?:\?[^#]*)?$/;

export const ESPN_COACH_URLS = {
  siteRoster: (league: BasketballLeague, teamId: string) =>
    `${ESPN_SITE_HOST}/apis/site/v2/sports/basketball/${league}/teams/${teamId}/roster`,
  teamSeasonCoaches: (league: BasketballLeague, label: number, teamId: string) =>
    `${ESPN_CORE_HOST}/v2/sports/basketball/leagues/${league}/seasons/${label}/teams/${teamId}/coaches`,
  coach: (league: BasketballLeague, label: number, coachId: string) =>
    `${ESPN_CORE_HOST}/v2/sports/basketball/leagues/${league}/seasons/${label}/coaches/${coachId}`,
  /** Season type 2 is the regular season (3 is the postseason). */
  regularSeason: (league: BasketballLeague, label: number) =>
    `${ESPN_CORE_HOST}/v2/sports/basketball/leagues/${league}/seasons/${label}/types/2`,
} as const;

/** A head coach as the site roster names one. */
export type EspnCurrentCoach = { id: string; fullName: string; firstName?: string; lastName?: string };

/** A coach's detail for one season. */
export type EspnCoachDetail = {
  id: string;
  fullName: string;
  firstName?: string;
  lastName?: string;
  /** `YYYY-MM-DD`, read as written (the part before the `T`). Absent when ESPN has none. */
  birthDate?: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** An id as a digit string, whether ESPN wrote it as a string or a number. */
function idOf(value: unknown): string | undefined {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  return isEspnLeagueId(text) ? text : undefined;
}

function cleanName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleansed = cleanseExternalName(value);
  return cleansed === "" ? undefined : cleansed;
}

const malformed = (label: string, what: string): { ok: false; error: string } => ({
  ok: false,
  error: `${SOURCE} response was not the expected shape (${label}): ${what}`,
});

/** GETs one JSON body, bounded. Never throws. */
async function getJson(
  url: string,
  label: string,
  maxBytes: number,
  opts: EspnCoachOptions,
): Promise<EspnCoachResult<unknown>> {
  // Both ESPN hosts answer in place: an answer from another host is refused.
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
    return {
      ok: false,
      error: `${SOURCE} request failed (${label}): ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (read === "over") {
    return { ok: false, error: `${SOURCE} request failed (${label}): the response was over the size limit` };
  }
  try {
    return { ok: true, data: JSON.parse(parts.join("")) as unknown };
  } catch {
    return { ok: false, error: `${SOURCE} request failed (${label}): the body was not JSON` };
  }
}

function checkId(
  value: string,
  what: string,
  guard: (x: unknown) => boolean,
): { ok: false; error: string } | null {
  return guard(value) ? null : { ok: false, error: `${SOURCE} ${what} is not an id` };
}

function checkLabel(label: number): { ok: false; error: string } | null {
  return Number.isInteger(label) && label >= 1900 && label <= 9999
    ? null
    : { ok: false, error: `${SOURCE} season is not a year (${label})` };
}

// ---------------------------------------------------------------------------
// Now.

/**
 * A team's head coach now: the `coach` list of its site roster. An empty or
 * missing list is `coaches: []` ("no coach"), never an error. An entry with no
 * usable id or name is dropped and counted in `skipped`. A failed call is an
 * error for this team only.
 */
export async function getCurrentCoaches(
  league: BasketballLeague,
  teamId: string,
  opts: EspnCoachOptions = {},
): Promise<EspnCoachResult<{ coaches: EspnCurrentCoach[]; skipped: number }>> {
  const badId = checkId(teamId, "team id", isEspnTeamId);
  if (badId) return badId;
  const label = `${league} team ${teamId} roster`;
  const res = await getJson(ESPN_COACH_URLS.siteRoster(league, teamId), label, MAX_BYTES.siteRoster, opts);
  if (!res.ok) return res;
  if (!isRecord(res.data)) return malformed(label, "not an object");
  const list = res.data.coach;
  if (list === undefined || list === null) return { ok: true, data: { coaches: [], skipped: 0 } };
  if (!Array.isArray(list)) return malformed(label, "coach is not a list");
  const coaches: EspnCurrentCoach[] = [];
  let skipped = 0;
  for (const entry of list) {
    const id = isRecord(entry) ? idOf(entry.id) : undefined;
    const firstName = isRecord(entry) ? cleanName(entry.firstName) : undefined;
    const lastName = isRecord(entry) ? cleanName(entry.lastName) : undefined;
    const fullName = cleanName([firstName, lastName].filter(Boolean).join(" "));
    if (!id || !fullName) {
      skipped += 1;
      continue;
    }
    coaches.push({
      id,
      fullName,
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
    });
  }
  return { ok: true, data: { coaches, skipped } };
}

// ---------------------------------------------------------------------------
// The regular season's dates (NEO-834 coach season attribution).

/** A league's regular season for a season label, as ESPN dates it. */
export type EspnRegularSeasonWindow = {
  /** As ESPN wrote it (`2026-10-20T07:00Z`). */
  startDate: string;
  endDate: string;
  /** The same instants, in epoch milliseconds. */
  startsAt: number;
  endsAt: number;
};

/** ESPN's date-times: `2026-10-20T07:00Z`, with optional seconds. */
const ESPN_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/;

function instantOf(value: unknown): number | undefined {
  if (typeof value !== "string" || !ESPN_DATE_TIME.test(value)) return undefined;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : at;
}

/**
 * The dates ESPN gives a league's regular season (core season type 2) for a
 * season label (the NBA's ending year, the WNBA's year). The nightly coach
 * pass runs only inside this window: ESPN's site roster `coach` is today's
 * coach, and outside the regular season it can name a coach hired for the next
 * one (football D18: only played games count). A missing or unreadable date,
 * or an end before its start, is a failed read, never a guess.
 */
export async function getRegularSeasonWindow(
  league: BasketballLeague,
  label: number,
  opts: EspnCoachOptions = {},
): Promise<EspnCoachResult<EspnRegularSeasonWindow>> {
  const bad = checkLabel(label);
  if (bad) return bad;
  const what = `${league} ${label} regular season`;
  const res = await getJson(ESPN_COACH_URLS.regularSeason(league, label), what, MAX_BYTES.core, opts);
  if (!res.ok) return res;
  if (!isRecord(res.data)) return malformed(what, "not an object");
  const startsAt = instantOf(res.data.startDate);
  const endsAt = instantOf(res.data.endDate);
  if (startsAt === undefined || endsAt === undefined) return malformed(what, "no usable start or end date");
  if (endsAt < startsAt) return malformed(what, "the season ends before it starts");
  return {
    ok: true,
    data: {
      startDate: res.data.startDate as string,
      endDate: res.data.endDate as string,
      startsAt,
      endsAt,
    },
  };
}

// ---------------------------------------------------------------------------
// History.

/**
 * The coach ids ESPN lists for a team in a season (`label` is ESPN's own label:
 * the ending year for the NBA). Each id is parsed out of the item's `$ref`,
 * never fetched from it. `count: 0` (a season ESPN has no coach for) is
 * `ids: []`. An item whose `$ref` carries no coach id is dropped and counted.
 * The same id twice in one list is listed once.
 */
export async function getTeamSeasonCoachIds(
  league: BasketballLeague,
  label: number,
  teamId: string,
  opts: EspnCoachOptions = {},
): Promise<EspnCoachResult<{ ids: string[]; skipped: number }>> {
  const bad = checkLabel(label) ?? checkId(teamId, "team id", isEspnTeamId);
  if (bad) return bad;
  const what = `${league} ${label} team ${teamId} coaches`;
  const res = await getJson(ESPN_COACH_URLS.teamSeasonCoaches(league, label, teamId), what, MAX_BYTES.core, opts);
  if (!res.ok) return res;
  if (!isRecord(res.data)) return malformed(what, "not an object");
  const items = res.data.items;
  if (items === undefined || items === null) return { ok: true, data: { ids: [], skipped: 0 } };
  if (!Array.isArray(items)) return malformed(what, "items is not a list");
  const ids: string[] = [];
  let skipped = 0;
  for (const item of items) {
    const ref = isRecord(item) ? item.$ref : undefined;
    const id = typeof ref === "string" ? COACH_REF_ID.exec(ref)?.[1] : undefined;
    if (!isEspnLeagueId(id)) {
      skipped += 1;
      continue;
    }
    if (!ids.includes(id)) ids.push(id);
  }
  return { ok: true, data: { ids, skipped } };
}

/**
 * One coach's detail for a season: id, names and birth date. The answer's own
 * id must be the one asked for. A coach with no name is a failed read.
 */
export async function getCoachDetail(
  league: BasketballLeague,
  label: number,
  coachId: string,
  opts: EspnCoachOptions = {},
): Promise<EspnCoachResult<EspnCoachDetail>> {
  const bad = checkLabel(label) ?? checkId(coachId, "coach id", isEspnLeagueId);
  if (bad) return bad;
  const what = `${league} ${label} coach ${coachId}`;
  const res = await getJson(ESPN_COACH_URLS.coach(league, label, coachId), what, MAX_BYTES.core, opts);
  if (!res.ok) return res;
  if (!isRecord(res.data)) return malformed(what, "not an object");
  if (idOf(res.data.id) !== coachId) return malformed(what, "id is not the coach asked for");
  const firstName = cleanName(res.data.firstName);
  const lastName = cleanName(res.data.lastName);
  const fullName = cleanName([firstName, lastName].filter(Boolean).join(" "));
  if (!fullName) return malformed(what, "no name");
  const birthDate = typeof res.data.dateOfBirth === "string" ? birthDateOf(res.data.dateOfBirth) : undefined;
  return {
    ok: true,
    data: {
      id: coachId,
      fullName,
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
      ...(birthDate ? { birthDate } : {}),
    },
  };
}
