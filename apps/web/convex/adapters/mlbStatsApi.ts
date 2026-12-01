/**
 * NEO-677: the MLB Stats API (statsapi.mlb.com) as the nightly sync's input.
 * Unauthenticated, undocumented, read-only JSON, the same risk profile as
 * `adapters/espn.ts`. MLB is an input and a link, never NB's truth: nothing
 * here writes anything, and a parsed answer is only ever offered to the pure
 * rules in `lib/mlbSync/`.
 *
 * Every call:
 *  - narrows the response with `fields=` (licence: facts only, and it cuts a
 *    people list from 294 KB to 21 KB). A name in `fields=` keeps every key of
 *    that name at any depth, so `id` keeps the nested team and person ids too;
 *  - has a timeout, and ONE retry on a 429 or a 5xx;
 *  - returns `{ ok: true, data } | { ok: false, error }` and never throws: a
 *    failed read is something the caller reports and skips its scope for, never
 *    reads as "MLB has nothing" (an empty answer and a failed one differ).
 *
 * `fetch` is injectable so a test never reaches the real API. Shapes measured
 * in the NEO-677 probe: `seasonId` is a string; an empty roster has no
 * `roster` key; unknown person ids are silently omitted; a rehab assignment
 * has no transaction code of its own (see `lib/mlbSync/stints.ts`).
 */

import type {
  MlbApiTeam,
  MlbCareerTeams,
  MlbCoachEntry,
  MlbDraftPick,
  MlbPerson,
  MlbRosterEntry,
  MlbSeason,
  MlbTransaction,
} from "../lib/mlbSync/apiTypes";
import { isMlbamId } from "../lib/mlbamId";

export const MLB_STATS_API_BASE = "https://statsapi.mlb.com/api/v1";

/** A response or an error; never a throw. */
export type MlbResult<T> = { ok: true; data: T } | { ok: false; error: string };

export type MlbApiOptions = {
  /** Injected in tests. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Per-attempt timeout. Defaults per call (a day-range of transactions is the big one). */
  timeoutMs?: number;
  /** Wait before the single retry. Defaults to `RETRY_DELAY_MS`. */
  retryDelayMs?: number;
  /** Injected in tests so the retry does not wait. */
  sleep?: (ms: number) => Promise<void>;
  /** The most response bytes a call accepts. Defaults to `MAX_RESPONSE_BYTES`. */
  maxBytes?: number;
};

/**
 * The most bytes of one response a call reads (S2). The widest legitimate answer
 * is a month of transactions (a year was 28 MB); a body past this is refused,
 * by its declared length first and then by a running count, so a hostile or
 * runaway host cannot fill the action's memory.
 */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

const DEFAULT_TIMEOUT_MS = 15_000;
const TRANSACTIONS_TIMEOUT_MS = 45_000;
const RETRY_DELAY_MS = 1_000;

/** Ids per `/people?personIds=` call. 1000 ids worked and 2000 hit HTTP 414 (the limit is URL length). */
export const MAX_PEOPLE_IDS_PER_CALL = 500;
/** Page size for `/people/changes` (`limit`/`offset` are undocumented but work). */
export const PEOPLE_CHANGES_PAGE_SIZE = 500;
/**
 * A runaway guard on the people-changes paging loop: a response that ignored
 * `offset` would otherwise page for ever. 100 pages is 50,000 people, far past
 * a night's delta.
 */
export const MAX_PEOPLE_CHANGES_PAGES = 100;

const SEASON_FIELDS =
  "seasons,seasonId,seasonStartDate,regularSeasonStartDate,regularSeasonEndDate,seasonEndDate";
const TEAM_FIELDS =
  "teams,id,name,teamName,locationName,season,league,sport,parentOrgId,active";
const ROSTER_FIELDS = "roster,person,id,fullName,birthDate,status,code";
const COACH_ROSTER_FIELDS = "roster,person,id,fullName,birthDate,jobId";
const DRAFT_FIELDS = "drafts,draftYear,rounds,picks,person,id,fullName,birthDate";
const TRANSACTION_FIELDS =
  "transactions,id,person,fromTeam,toTeam,date,typeCode,description";
const PEOPLE_FIELDS = "people,id,fullName,birthDate";
const CAREER_TEAMS_FIELDS = "people,id,rosterEntries,team";
/** The most team ids kept for one person. A career is a few dozen clubs at most. */
export const MAX_CAREER_TEAM_IDS = 128;

type Params = Record<string, string | number | undefined>;

/**
 * `path?k=v&...` with each value encoded, except that `, ( ) :` stay literal:
 * the API's own documented list and hydrate syntax (`sportIds=1,11`,
 * `person(birthDate,fullName)`) and the probe sent them literally.
 */
function buildUrl(path: string, params: Params): string {
  const query = Object.entries(params)
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
    .map(
      ([k, val]) =>
        `${k}=${encodeURIComponent(String(val))
          .replace(/%2C/g, ",")
          .replace(/%28/g, "(")
          .replace(/%29/g, ")")
          .replace(/%3A/g, ":")}`,
    )
    .join("&");
  return `${MLB_STATS_API_BASE}${path}?${query}`;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const retryable = (status: number): boolean => status === 429 || status >= 500;

/** The body as text, or `null` when it is over `maxBytes` (the read stops there). */
async function readBoundedText(response: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) {
    const text = await response.text();
    return new TextEncoder().encode(text).byteLength > maxBytes ? null : text;
  }
  // Decode as the chunks arrive and drop each one: no second full-size byte
  // copy is held, so peak memory is the text itself.
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let text = "";
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** One GET with a timeout and a single retry on 429 / 5xx. Never throws. */
async function getJson(
  path: string,
  params: Params,
  defaultTimeoutMs: number,
  opts: MlbApiOptions,
): Promise<MlbResult<unknown>> {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs;
  const sleep = opts.sleep ?? defaultSleep;
  const url = buildUrl(path, params);
  const label = path;

  for (let attempt = 0; attempt < 2; attempt++) {
    let response: Response;
    try {
      response = await doFetch(url, {
        headers: {
          Accept: "application/json",
          // Generic on purpose: no personal details in a third party's logs.
          "User-Agent": "NeonBinder/1.0 (https://neonbinder.io)",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      return {
        ok: false,
        error: `MLB request failed (${label}): ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (!response.ok) {
      if (attempt === 0 && retryable(response.status)) {
        await sleep(opts.retryDelayMs ?? RETRY_DELAY_MS);
        continue;
      }
      return { ok: false, error: `MLB request failed (${label}): HTTP ${response.status}` };
    }
    let text: string | null;
    try {
      text = await readBoundedText(response, opts.maxBytes ?? MAX_RESPONSE_BYTES);
    } catch (error) {
      return {
        ok: false,
        error: `MLB request failed (${label}): ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (text === null) {
      return { ok: false, error: `MLB request failed (${label}): the response was over the size limit` };
    }
    try {
      return { ok: true, data: JSON.parse(text) as unknown };
    } catch {
      return { ok: false, error: `MLB request failed (${label}): the body was not JSON` };
    }
  }
  /* c8 ignore next: the loop returns on both attempts. */
  return { ok: false, error: `MLB request failed (${label})` };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const asNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const asString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const asArray = (value: unknown): unknown[] | undefined =>
  Array.isArray(value) ? value : undefined;

const malformed = (what: string): { ok: false; error: string } => ({
  ok: false,
  error: `MLB response was not the expected shape (${what})`,
});

/**
 * The current season of one sport (`/seasons?sportId=`): the one element of
 * `seasons`. `seasonId` is a string on the wire ("2026"); a winter sport's
 * season spans the new year and keeps the year it started in.
 */
export async function getSeason(
  sportId: number,
  opts: MlbApiOptions = {},
): Promise<MlbResult<MlbSeason>> {
  const res = await getJson("/seasons", { sportId, fields: SEASON_FIELDS }, DEFAULT_TIMEOUT_MS, opts);
  if (!res.ok) return res;
  const first = isRecord(res.data) ? asArray(res.data.seasons)?.[0] : undefined;
  if (!isRecord(first)) return malformed("seasons");
  const seasonId = Number(first.seasonId);
  if (!Number.isInteger(seasonId) || seasonId <= 0) return malformed("seasons[0].seasonId");
  return {
    ok: true,
    data: {
      seasonId,
      ...(asString(first.seasonStartDate) ? { seasonStartDate: asString(first.seasonStartDate) } : {}),
      ...(asString(first.regularSeasonStartDate)
        ? { regularSeasonStartDate: asString(first.regularSeasonStartDate) }
        : {}),
      ...(asString(first.regularSeasonEndDate)
        ? { regularSeasonEndDate: asString(first.regularSeasonEndDate) }
        : {}),
      ...(asString(first.seasonEndDate) ? { seasonEndDate: asString(first.seasonEndDate) } : {}),
    },
  };
}

/**
 * Every team of the given sports in `season`, in ONE call (`sportIds`, plural,
 * for a list; ~350 teams, no paging). A record may carry no `league`.
 */
export async function getTeams(
  sportIds: readonly number[],
  season: number,
  opts: MlbApiOptions = {},
): Promise<MlbResult<MlbApiTeam[]>> {
  const res = await getJson(
    "/teams",
    { sportIds: sportIds.join(","), season, fields: TEAM_FIELDS },
    DEFAULT_TIMEOUT_MS,
    opts,
  );
  if (!res.ok) return res;
  const rows = isRecord(res.data) ? asArray(res.data.teams) : undefined;
  if (!rows) return malformed("teams");
  const teams: MlbApiTeam[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const id = asNumber(row.id);
    const name = asString(row.name);
    if (id === undefined || name === undefined) continue;
    const league = isRecord(row.league) ? row.league : undefined;
    const sport = isRecord(row.sport) ? row.sport : undefined;
    teams.push({
      id,
      name,
      ...(asString(row.teamName) !== undefined ? { teamName: asString(row.teamName) } : {}),
      ...(asString(row.locationName) !== undefined ? { locationName: asString(row.locationName) } : {}),
      ...(asNumber(row.season) !== undefined ? { season: asNumber(row.season) } : {}),
      ...(asNumber(league?.id) !== undefined ? { leagueId: asNumber(league?.id) } : {}),
      ...(asString(league?.name) !== undefined ? { leagueName: asString(league?.name) } : {}),
      ...(asNumber(sport?.id) !== undefined ? { sportId: asNumber(sport?.id) } : {}),
      ...(asNumber(row.parentOrgId) !== undefined ? { parentOrgId: asNumber(row.parentOrgId) } : {}),
      ...(typeof row.active === "boolean" ? { active: row.active } : {}),
    });
  }
  return { ok: true, data: teams };
}

/**
 * Everyone on this team's own roster at any point of `season` (`fullSeason`:
 * it keeps traded, released, free-agent and rehab rows, which is the point: he
 * was on the team that season). An empty roster has no `roster` key and is a
 * normal answer (most independent teams), returned as `[]`.
 */
export async function getRoster(
  teamId: number,
  season: number,
  opts: MlbApiOptions = {},
): Promise<MlbResult<MlbRosterEntry[]>> {
  const res = await getJson(
    `/teams/${teamId}/roster`,
    {
      rosterType: "fullSeason",
      season,
      hydrate: "person(birthDate,fullName)",
      fields: ROSTER_FIELDS,
    },
    DEFAULT_TIMEOUT_MS,
    opts,
  );
  if (!res.ok) return res;
  if (!isRecord(res.data)) return malformed("roster");
  const rows = asArray(res.data.roster) ?? [];
  const roster: MlbRosterEntry[] = [];
  for (const row of rows) {
    if (!isRecord(row) || !isRecord(row.person)) continue;
    const personId = asNumber(row.person.id);
    const fullName = asString(row.person.fullName);
    if (personId === undefined || fullName === undefined) continue;
    const birthDate = asString(row.person.birthDate);
    const statusCode = isRecord(row.status) ? asString(row.status.code) : undefined;
    roster.push({
      personId,
      fullName,
      ...(birthDate !== undefined ? { birthDate } : {}),
      ...(statusCode !== undefined ? { statusCode } : {}),
    });
  }
  return { ok: true, data: roster };
}

/**
 * A team's coach roster for `season` (`rosterType=coach`): the manager, interim
 * manager and every coach, one row per job. A row can repeat for one person (one
 * 1960 club listed its manager twice), so the caller dedupes. An empty roster
 * has no `roster` key (an independent club) and is `[]`, not a failure. A row
 * with no person id, name or job code is dropped.
 */
export async function getCoachRoster(
  teamId: number,
  season: number,
  opts: MlbApiOptions = {},
): Promise<MlbResult<MlbCoachEntry[]>> {
  const res = await getJson(
    `/teams/${teamId}/roster`,
    {
      rosterType: "coach",
      season,
      hydrate: "person(birthDate,fullName)",
      fields: COACH_ROSTER_FIELDS,
    },
    DEFAULT_TIMEOUT_MS,
    opts,
  );
  if (!res.ok) return res;
  if (!isRecord(res.data)) return malformed("coach roster");
  const rows = asArray(res.data.roster) ?? [];
  const coaches: MlbCoachEntry[] = [];
  for (const row of rows) {
    if (!isRecord(row) || !isRecord(row.person)) continue;
    const personId = asNumber(row.person.id);
    const fullName = asString(row.person.fullName);
    const jobId = asString(row.jobId);
    if (personId === undefined || fullName === undefined || jobId === undefined) continue;
    const birthDate = asString(row.person.birthDate);
    coaches.push({ personId, fullName, jobId, ...(birthDate !== undefined ? { birthDate } : {}) });
  }
  return { ok: true, data: coaches };
}

/**
 * Everyone MLB's draft of `year` has picked so far (`/draft/{year}`), in pick
 * order. Picks appear as they are made, so a year with no draft yet has
 * `rounds: []` and is `[]`, not a failure. Facts only: the unfiltered answer is
 * 1.36 MB of scouting blurbs and links, and `fields=` leaves 97 KB. A pick with
 * no person id or name (a pass) is dropped.
 */
export async function getDraft(
  year: number,
  opts: MlbApiOptions = {},
): Promise<MlbResult<MlbDraftPick[]>> {
  const res = await getJson(`/draft/${year}`, { fields: DRAFT_FIELDS }, DEFAULT_TIMEOUT_MS, opts);
  if (!res.ok) return res;
  const drafts = isRecord(res.data) ? res.data.drafts : undefined;
  if (!isRecord(drafts)) return malformed("drafts");
  const picks: MlbDraftPick[] = [];
  for (const round of asArray(drafts.rounds) ?? []) {
    if (!isRecord(round)) continue;
    for (const pick of asArray(round.picks) ?? []) {
      if (!isRecord(pick) || !isRecord(pick.person)) continue;
      const personId = asNumber(pick.person.id);
      const fullName = asString(pick.person.fullName);
      if (personId === undefined || fullName === undefined) continue;
      const birthDate = asString(pick.person.birthDate);
      picks.push({ personId, fullName, ...(birthDate !== undefined ? { birthDate } : {}) });
    }
  }
  return { ok: true, data: picks };
}

/**
 * Transactions dated `startDate..endDate` (`YYYY-MM-DD`, inclusive). No paging,
 * no cursor. Rows without a person (a trade's cash leg) are returned as they
 * come; the rules ignore them.
 */
export async function getTransactions(
  startDate: string,
  endDate: string,
  opts: MlbApiOptions & {
    /** Only this person's transactions (`playerId=`): the per-person rehab check (NEO-677 D3'). */
    playerId?: number;
  } = {},
): Promise<MlbResult<MlbTransaction[]>> {
  const res = await getJson(
    "/transactions",
    {
      startDate,
      endDate,
      ...(opts.playerId !== undefined ? { playerId: opts.playerId } : {}),
      fields: TRANSACTION_FIELDS,
    },
    TRANSACTIONS_TIMEOUT_MS,
    opts,
  );
  if (!res.ok) return res;
  const rows = isRecord(res.data) ? asArray(res.data.transactions) : undefined;
  if (!rows) return malformed("transactions");
  const out: MlbTransaction[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const id = asNumber(row.id);
    if (id === undefined) continue;
    const person = isRecord(row.person) ? asNumber(row.person.id) : undefined;
    const from = isRecord(row.fromTeam) ? asNumber(row.fromTeam.id) : undefined;
    const to = isRecord(row.toTeam) ? asNumber(row.toTeam.id) : undefined;
    out.push({
      id,
      ...(person !== undefined ? { personId: person } : {}),
      ...(from !== undefined ? { fromTeamId: from } : {}),
      ...(to !== undefined ? { toTeamId: to } : {}),
      ...(asString(row.date) !== undefined ? { date: asString(row.date) } : {}),
      ...(asString(row.typeCode) !== undefined ? { typeCode: asString(row.typeCode) } : {}),
      ...(asString(row.description) !== undefined ? { description: asString(row.description) } : {}),
    });
  }
  return { ok: true, data: out };
}

function parsePeople(rows: unknown[]): MlbPerson[] {
  const out: MlbPerson[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const id = asNumber(row.id);
    if (id === undefined) continue;
    const fullName = asString(row.fullName);
    const birthDate = asString(row.birthDate);
    out.push({
      id,
      ...(fullName !== undefined ? { fullName } : {}),
      ...(birthDate !== undefined ? { birthDate } : {}),
    });
  }
  return out;
}

/**
 * Every person changed since `updatedSince` (an ISO instant), paged with
 * `limit`/`offset` until a short page. One failed page fails the whole read:
 * a half list must never advance the caller's cursor.
 */
export async function getPeopleChanges(
  updatedSince: string,
  opts: MlbApiOptions = {},
): Promise<MlbResult<MlbPerson[]>> {
  const all: MlbPerson[] = [];
  for (let page = 0; page < MAX_PEOPLE_CHANGES_PAGES; page++) {
    const res = await getJson(
      "/people/changes",
      {
        updatedSince,
        limit: PEOPLE_CHANGES_PAGE_SIZE,
        offset: page * PEOPLE_CHANGES_PAGE_SIZE,
        fields: PEOPLE_FIELDS,
      },
      DEFAULT_TIMEOUT_MS,
      opts,
    );
    if (!res.ok) return res;
    const rows = isRecord(res.data) ? asArray(res.data.people) ?? [] : undefined;
    if (!rows) return malformed("people");
    all.push(...parsePeople(rows));
    if (rows.length < PEOPLE_CHANGES_PAGE_SIZE) return { ok: true, data: all };
  }
  return { ok: false, error: "MLB people-changes paging did not end" };
}

/**
 * These people by id, in chunks of at most `MAX_PEOPLE_IDS_PER_CALL`. An id MLB
 * does not know is silently omitted from the answer, so a caller compares
 * counts rather than trusting a row per id.
 */
export async function getPeople(
  ids: readonly number[],
  opts: MlbApiOptions = {},
): Promise<MlbResult<MlbPerson[]>> {
  const all: MlbPerson[] = [];
  for (let i = 0; i < ids.length; i += MAX_PEOPLE_IDS_PER_CALL) {
    const chunk = ids.slice(i, i + MAX_PEOPLE_IDS_PER_CALL);
    const res = await getJson(
      "/people",
      { personIds: chunk.join(","), fields: PEOPLE_FIELDS },
      DEFAULT_TIMEOUT_MS,
      opts,
    );
    if (!res.ok) return res;
    const rows = isRecord(res.data) ? asArray(res.data.people) ?? [] : undefined;
    if (!rows) return malformed("people");
    all.push(...parsePeople(rows));
  }
  return { ok: true, data: all };
}

function parseCareerTeams(rows: unknown[]): MlbCareerTeams[] {
  const out: MlbCareerTeams[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const id = asNumber(row.id);
    if (id === undefined) continue;
    const seen = new Set<number>();
    for (const entry of asArray(row.rosterEntries) ?? []) {
      if (seen.size >= MAX_CAREER_TEAM_IDS) break;
      if (!isRecord(entry) || !isRecord(entry.team)) continue;
      const teamId = entry.team.id;
      if (isMlbamId(teamId)) seen.add(teamId);
    }
    out.push({ id, teamIds: [...seen] });
  }
  return out;
}

/**
 * The clubs each of these people has a roster entry with
 * (`hydrate=rosterEntries`), in chunks of at most `MAX_PEOPLE_IDS_PER_CALL`.
 * Per person the ids are deduped, kept only when they are MLBAM ids, and capped
 * at `MAX_CAREER_TEAM_IDS`. An id MLB does not know is absent from the answer.
 */
export async function getCareerTeams(
  ids: readonly number[],
  opts: MlbApiOptions = {},
): Promise<MlbResult<MlbCareerTeams[]>> {
  const all: MlbCareerTeams[] = [];
  for (let i = 0; i < ids.length; i += MAX_PEOPLE_IDS_PER_CALL) {
    const chunk = ids.slice(i, i + MAX_PEOPLE_IDS_PER_CALL);
    const res = await getJson(
      "/people",
      { personIds: chunk.join(","), hydrate: "rosterEntries", fields: CAREER_TEAMS_FIELDS },
      DEFAULT_TIMEOUT_MS,
      opts,
    );
    if (!res.ok) return res;
    const rows = isRecord(res.data) ? asArray(res.data.people) ?? [] : undefined;
    if (!rows) return malformed("people");
    all.push(...parseCareerTeams(rows));
  }
  return { ok: true, data: all };
}
