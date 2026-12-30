/**
 * NEO-956: ESPN's soccer clubs, rosters and season dates, for the nightly
 * roster sync. ESPN is an input and a link, never NB's truth: nothing here
 * writes anything.
 *
 * Three reads, on two fixed hosts:
 *  - CLUBS: `site.web.api.espn.com`, a league's team list. (The plain
 *    `site.api` host rejects the service; see `espn.ts`.)
 *  - ROSTER: the same host, a club's site roster. An empty list is a valid
 *    answer (`empty: true`), not an error. A failed or malformed answer is an
 *    error for THAT club only.
 *  - SEASON DATES: `sports.core.api.espn.com`, a league's season for a label.
 *    The caller writes a league only while today is inside those dates
 *    (`isInsideRegularSeason` in `espnCoaches.ts` compares the window).
 *
 * The season label is always the one in the roster answer, never assumed:
 * leagues do not share a label on the same day. ESPN's `gender` field is never
 * read (it is often wrong); whether a league is men's or women's is stated in
 * `ESPN_SOCCER_LEAGUES`.
 *
 * Posture as `espnCoaches.ts`, through the shared `releaseFiles.ts` transport:
 * an injectable `fetch`, a timeout, ONE retry on a 5xx, byte-bounded reads,
 * `{ ok }` results and never a throw. Two differences, both held by the client:
 * at most `ESPN_SOCCER_MAX_IN_FLIGHT` requests are in flight, and the first 403
 * or 429 stops it (no retry, and nothing more is sent). Every request carries a
 * generic browser User-Agent. Facts only: an id, a name, a birth date and the
 * season. Names are entity-decoded and pass through `cleanseExternalName`. Two
 * things about an answer are passed on for the caller to act on: a roster that
 * says its squad is from another season than its label (`dataFromSeason`), and
 * a name an entity left with a capital inside a word (`miscased`).
 */

import { cleanseExternalName } from "../../lib/entities/cleanse-name";
import { isEspnLeagueId, isEspnTeamId } from "../lib/sourceSlots";
import { ESPN_CORE_HOST, ESPN_SITE_HOST, type EspnRegularSeasonWindow } from "./espnCoaches";
import { getResponse, streamBoundedText, type ReleaseOptions } from "./releaseFiles";
import { birthDateOf } from "./sportsdataverse";

const SOURCE = "espn";
const FETCH_TIMEOUT_MS = 10_000;
/** Generic on purpose: nothing that names the service or a person. */
const USER_AGENT = "Mozilla/5.0";
export const ESPN_SOCCER_MAX_IN_FLIGHT = 4;
/** A club with a longer name is skipped. */
export const ESPN_SOCCER_CLUB_NAME_MAX = 120;
export const ESPN_SOCCER_MAX_BYTES = {
  /** A site roster is the big read: every player, with links and statistics. */
  roster: 2 * 1024 * 1024,
  teams: 2 * 1024 * 1024,
  season: 256 * 1024,
} as const;

/**
 * The leagues the sync reads, in reading order: domestic leagues first, then
 * the continental competition that covers clubs no domestic list has. A
 * `continental` league's clubs are read only when no `domestic` league of the
 * same gender listed them. National-team feeds are not here.
 */
export const ESPN_SOCCER_LEAGUES = [
  { slug: "eng.1", gender: "men", kind: "domestic" },
  { slug: "eng.2", gender: "men", kind: "domestic" },
  { slug: "esp.1", gender: "men", kind: "domestic" },
  { slug: "ger.1", gender: "men", kind: "domestic" },
  { slug: "ita.1", gender: "men", kind: "domestic" },
  { slug: "fra.1", gender: "men", kind: "domestic" },
  { slug: "usa.1", gender: "men", kind: "domestic" },
  { slug: "mex.1", gender: "men", kind: "domestic" },
  { slug: "ned.1", gender: "men", kind: "domestic" },
  { slug: "por.1", gender: "men", kind: "domestic" },
  { slug: "bel.1", gender: "men", kind: "domestic" },
  { slug: "tur.1", gender: "men", kind: "domestic" },
  { slug: "ksa.1", gender: "men", kind: "domestic" },
  { slug: "arg.1", gender: "men", kind: "domestic" },
  { slug: "bra.1", gender: "men", kind: "domestic" },
  { slug: "aut.1", gender: "men", kind: "domestic" },
  { slug: "sco.1", gender: "men", kind: "domestic" },
  { slug: "sui.1", gender: "men", kind: "domestic" },
  { slug: "aus.1", gender: "men", kind: "domestic" },
  { slug: "chn.1", gender: "men", kind: "domestic" },
  { slug: "jpn.1", gender: "men", kind: "domestic" },
  { slug: "gre.1", gender: "men", kind: "domestic" },
  { slug: "rus.1", gender: "men", kind: "domestic" },
  { slug: "swe.1", gender: "men", kind: "domestic" },
  { slug: "den.1", gender: "men", kind: "domestic" },
  { slug: "nor.1", gender: "men", kind: "domestic" },
  { slug: "uefa.champions", gender: "men", kind: "continental" },
  { slug: "usa.nwsl", gender: "women", kind: "domestic" },
  { slug: "usa.w.usl.1", gender: "women", kind: "domestic" },
  { slug: "eng.w.1", gender: "women", kind: "domestic" },
  { slug: "esp.w.1", gender: "women", kind: "domestic" },
  { slug: "fra.w.1", gender: "women", kind: "domestic" },
  { slug: "mex.w.1", gender: "women", kind: "domestic" },
  { slug: "aus.w.1", gender: "women", kind: "domestic" },
  { slug: "uefa.wchampions", gender: "women", kind: "continental" },
] as const;

export type EspnSoccerLeague = (typeof ESPN_SOCCER_LEAGUES)[number];
export type EspnSoccerLeagueSlug = EspnSoccerLeague["slug"];

const LEAGUE_SLUGS: ReadonlySet<string> = new Set(ESPN_SOCCER_LEAGUES.map((l) => l.slug));

export const ESPN_SOCCER_URLS = {
  /** `limit` is well over the largest list, so one page holds it. */
  teams: (league: EspnSoccerLeagueSlug) =>
    `${ESPN_SITE_HOST}/apis/site/v2/sports/soccer/${league}/teams?limit=200`,
  roster: (league: EspnSoccerLeagueSlug, teamId: string) =>
    `${ESPN_SITE_HOST}/apis/site/v2/sports/soccer/${league}/teams/${teamId}/roster`,
  season: (league: EspnSoccerLeagueSlug, year: number) =>
    `${ESPN_CORE_HOST}/v2/sports/soccer/leagues/${league}/seasons/${year}`,
} as const;

/** A response or an error; never a throw. `status` is the HTTP status of a refusal. */
export type EspnSoccerResult<T> = { ok: true; data: T } | { ok: false; error: string; status?: number };

export type EspnSoccerOptions = ReleaseOptions;

export type EspnSoccerClub = { teamId: string; name: string };

export type EspnSoccerPlayer = {
  athleteId: string;
  fullName: string;
  /** `YYYY-MM-DD`, read as written (the part before the `T`). Absent when ESPN has none. */
  birthDate?: string;
  /** The season label of the answer this row came from. */
  seasonYear: number;
  /**
   * The name has a capital straight after a lower-case letter ESPN wrote as an
   * entity ("Dem&#305;R"), so its capitals are wrong. Absent: it does not.
   */
  miscased?: true;
};

export type EspnSoccerRoster = {
  /**
   * The season ESPN says the squad is from, when it says one. It can differ from
   * the label (next season's squad under this season's).
   */
  dataFromSeason?: number;
} & (
  | { empty: true; seasonYear?: number; players: []; skipped: 0 }
  | { empty: false; seasonYear: number; players: EspnSoccerPlayer[]; skipped: number }
);

/** A league's whole season for a label, first day to last, as ESPN dates it. */
export type EspnSoccerSeasonDates = EspnRegularSeasonWindow;

/** The status that stops a client. */
export type EspnSoccerRefusal = 403 | 429;

export type EspnSoccerClient = {
  /** A league's clubs. A list that names no club is a failed read. */
  listClubs(
    league: EspnSoccerLeagueSlug,
  ): Promise<EspnSoccerResult<{ clubs: EspnSoccerClub[]; skipped: number }>>;
  /** One club's roster now. */
  getRoster(league: EspnSoccerLeagueSlug, teamId: string): Promise<EspnSoccerResult<EspnSoccerRoster>>;
  /**
   * The season's dates for the label a roster answered with. A missing or
   * unreadable date, or an end before its start, is a failed read.
   */
  getSeasonDates(
    league: EspnSoccerLeagueSlug,
    year: number,
  ): Promise<EspnSoccerResult<EspnSoccerSeasonDates>>;
  /** 403 or 429 once ESPN has answered either; the caller stops its run. */
  refusal(): EspnSoccerRefusal | undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** An id as a digit string, whether ESPN wrote it as a string or a number. */
function idOf(value: unknown): string | undefined {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  return isEspnLeagueId(text) ? text : undefined;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Numeric entities and the basic named ones, one pass; anything else stays as written. */
function decodeEntities(text: string, decoded: (char: string) => string = (char) => char): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,4});/gi, (whole, body: string) => {
    if (body[0] !== "#") return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
    const code =
      body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    const usable = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    return usable ? decoded(String.fromCodePoint(code)) : whole;
  });
}

/** Stands after a lower-case letter that came from an entity; private use, so no name holds it. */
const FROM_ENTITY = "\uE000";

/** Whether an entity-written lower-case letter is followed by a capital ("Ba&#287;Li"). */
function hasStrayCapital(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const marked = decodeEntities(value, (char) => (/^\p{Ll}$/u.test(char) ? `${char}${FROM_ENTITY}` : char));
  return /\uE000\p{Lu}/u.test(marked);
}

function cleanName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleansed = cleanseExternalName(decodeEntities(value));
  return cleansed === "" ? undefined : cleansed;
}

const isYear = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1900 && value <= 9999;

/** ESPN's date-times: `2026-06-01T04:00Z`, with optional seconds. */
const ESPN_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/;

function instantOf(value: unknown): number | undefined {
  if (typeof value !== "string" || !ESPN_DATE_TIME.test(value)) return undefined;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : at;
}

const malformed = (label: string, what: string): { ok: false; error: string } => ({
  ok: false,
  error: `${SOURCE} response was not the expected shape (${label}): ${what}`,
});

const badLeague = (league: string): { ok: false; error: string } | null =>
  LEAGUE_SLUGS.has(league) ? null : { ok: false, error: `${SOURCE} league is not one the sync reads` };

/** The team list sits at `sports[0].leagues[0].teams`. */
function teamEntries(body: unknown): unknown {
  const first = (value: unknown, key: string): unknown => {
    const list = isRecord(value) ? value[key] : undefined;
    return Array.isArray(list) ? list[0] : undefined;
  };
  const league = first(first(body, "sports"), "leagues");
  return isRecord(league) ? league.teams : undefined;
}

function readClubs(
  body: unknown,
  label: string,
): EspnSoccerResult<{ clubs: EspnSoccerClub[]; skipped: number }> {
  const entries = teamEntries(body);
  if (!Array.isArray(entries)) return malformed(label, "no team list");
  const clubs = new Map<string, EspnSoccerClub>();
  let skipped = 0;
  for (const entry of entries) {
    const team = isRecord(entry) && isRecord(entry.team) ? entry.team : {};
    const teamId = idOf(team.id);
    const name = cleanName(team.displayName);
    if (!teamId || !name || name.length > ESPN_SOCCER_CLUB_NAME_MAX) {
      skipped += 1;
      continue;
    }
    if (!clubs.has(teamId)) clubs.set(teamId, { teamId, name });
  }
  if (clubs.size === 0) return malformed(label, "the list names no team");
  return { ok: true, data: { clubs: [...clubs.values()], skipped } };
}

function readRoster(body: unknown, label: string): EspnSoccerResult<EspnSoccerRoster> {
  if (!isRecord(body)) return malformed(label, "not an object");
  const athletes = body.athletes;
  if (!Array.isArray(athletes)) return malformed(label, "athletes is not a list");
  const year = isRecord(body.season) ? body.season.year : undefined;
  const seasonYear = isYear(year) ? year : undefined;
  const from = isYear(body.dataFromSeason) ? { dataFromSeason: body.dataFromSeason } : {};
  if (athletes.length === 0) {
    return {
      ok: true,
      data: { empty: true, ...(seasonYear ? { seasonYear } : {}), ...from, players: [], skipped: 0 },
    };
  }
  if (seasonYear === undefined) return malformed(label, "no season year");
  const players = new Map<string, EspnSoccerPlayer>();
  let skipped = 0;
  for (const entry of athletes) {
    const athlete = isRecord(entry) ? entry : {};
    const athleteId = idOf(athlete.id);
    const displayName = cleanName(athlete.displayName);
    const fullName = displayName ?? cleanName(athlete.fullName);
    if (!athleteId || !fullName) {
      skipped += 1;
      continue;
    }
    const birthDate =
      typeof athlete.dateOfBirth === "string" ? birthDateOf(athlete.dateOfBirth) : undefined;
    if (!players.has(athleteId)) {
      const miscased = hasStrayCapital(displayName ? athlete.displayName : athlete.fullName);
      players.set(athleteId, {
        athleteId,
        fullName,
        ...(birthDate ? { birthDate } : {}),
        seasonYear,
        ...(miscased ? { miscased: true as const } : {}),
      });
    }
  }
  // A list with nobody usable in it is a broken answer, never an empty squad.
  if (players.size === 0) return malformed(label, "no usable athlete");
  return { ok: true, data: { empty: false, seasonYear, ...from, players: [...players.values()], skipped } };
}

function readSeasonDates(
  body: unknown,
  year: number,
  label: string,
): EspnSoccerResult<EspnSoccerSeasonDates> {
  if (!isRecord(body)) return malformed(label, "not an object");
  if (body.year !== year) return malformed(label, "year is not the season asked for");
  const startsAt = instantOf(body.startDate);
  const endsAt = instantOf(body.endDate);
  if (startsAt === undefined || endsAt === undefined) return malformed(label, "no usable start or end date");
  if (endsAt < startsAt) return malformed(label, "the season ends before it starts");
  return {
    ok: true,
    data: { startDate: body.startDate as string, endDate: body.endDate as string, startsAt, endsAt },
  };
}

/**
 * One client per run. The in-flight limit and the stop on 403 / 429 live on the
 * client, so two clients share neither: a caller that works in several actions
 * reads `refusal()` and carries the stop across them itself.
 */
export function createEspnSoccerClient(opts: EspnSoccerOptions = {}): EspnSoccerClient {
  let refused: EspnSoccerRefusal | undefined;
  let inFlight = 0;
  const waiting: (() => void)[] = [];

  async function inSlot<T>(run: () => Promise<T>): Promise<T> {
    if (inFlight < ESPN_SOCCER_MAX_IN_FLIGHT) inFlight += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await run();
    } finally {
      // The slot passes straight to the next in line, so the count holds.
      const next = waiting.shift();
      if (next) next();
      else inFlight -= 1;
    }
  }

  // The transport retries a 429; once refused, that retry is answered here and never sent.
  const send: typeof fetch = async (input, init) => {
    if (refused) return new Response(null, { status: refused });
    const headers = new Headers(init?.headers);
    headers.set("User-Agent", USER_AGENT);
    const response = await (opts.fetch ?? fetch)(input, { ...init, headers });
    if (response.status === 403 || response.status === 429) refused ??= response.status;
    return response;
  };

  /** GETs one JSON body, bounded. Never throws. */
  async function getJson(url: string, label: string, maxBytes: number): Promise<EspnSoccerResult<unknown>> {
    return inSlot<EspnSoccerResult<unknown>>(async () => {
      if (refused) {
        return {
          ok: false,
          error: `${SOURCE} request not sent (${label}): an earlier request was refused (HTTP ${refused})`,
          status: refused,
        };
      }
      // Both ESPN hosts answer in place: an answer from another host is refused.
      const got = await getResponse(
        SOURCE,
        url,
        label,
        "application/json",
        FETCH_TIMEOUT_MS,
        { ...opts, fetch: send },
        "GET",
        true,
      );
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
    });
  }

  return {
    async listClubs(league) {
      const bad = badLeague(league);
      if (bad) return bad;
      const label = `${league} team list`;
      const res = await getJson(ESPN_SOCCER_URLS.teams(league), label, ESPN_SOCCER_MAX_BYTES.teams);
      return res.ok ? readClubs(res.data, label) : res;
    },

    async getRoster(league, teamId) {
      const bad = badLeague(league);
      if (bad) return bad;
      if (!isEspnTeamId(teamId)) return { ok: false, error: `${SOURCE} team id is not an id` };
      const label = `${league} team ${teamId} roster`;
      const res = await getJson(ESPN_SOCCER_URLS.roster(league, teamId), label, ESPN_SOCCER_MAX_BYTES.roster);
      return res.ok ? readRoster(res.data, label) : res;
    },

    async getSeasonDates(league, year) {
      const bad = badLeague(league);
      if (bad) return bad;
      if (!isYear(year)) return { ok: false, error: `${SOURCE} season is not a year (${year})` };
      const label = `${league} ${year} season`;
      const res = await getJson(ESPN_SOCCER_URLS.season(league, year), label, ESPN_SOCCER_MAX_BYTES.season);
      return res.ok ? readSeasonDates(res.data, year, label) : res;
    },

    refusal: () => refused,
  };
}
