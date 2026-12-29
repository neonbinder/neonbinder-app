/**
 * NEO-1033: cfl.ca's player feed as the CFL nightly roster sync's input. An
 * input and a link, never NB's truth: nothing here writes anything, and a
 * parsed answer is only ever handed to the shared roster rules.
 *
 * Posture, the same as `npb.ts`:
 *  - an injectable `fetch`, `sleep` and `now`, so a test never reaches cfl.ca;
 *  - polite: a generic User-Agent, ONE request every 2 s (a client serialises
 *    its calls and a retry is a request too), a per-attempt timeout, a size cap
 *    on every body, and no redirects (a redirect is a failed read);
 *  - a 429 or 5xx is retried at most twice, with a growing wait (or the
 *    server's `Retry-After`, capped), then reported; a thrown fetch or any
 *    other status is not retried;
 *  - `{ ok: true, data } | { ok: false, error, status? }`, never a throw.
 *
 * A club is read whole or not at all. An error status or body, an answer for
 * another team, no players, or ONE row without a usable id or name fails that
 * club, and the other clubs are still read. The one row left out on its own is
 * a name over NB's player name limit (`rosterNameIsUsable`, as the other
 * nightlies drop it): its id is reported in `overLongIds`.
 *
 * Facts only: the id (as text), the name and the birth date. Headshots,
 * height, weight, draft fields and the rest are never returned. Names pass
 * through `cleanseExternalName`; ids are checked against their shape before
 * they are put in a URL or returned. No error text carries anything the feed
 * wrote.
 */

import { isBirthDate } from "../lib/birthDate";
import { CFL_CLUBS, type CflClub } from "../lib/cflSync/clubs";
import { cflPlayerName } from "../lib/cflSync/names";
import { isCflPlayerId, isCflTeamId } from "../lib/sourceSlots";
import { rosterNameIsUsable } from "../mlbSyncWrites";
import { streamBoundedText } from "./releaseFiles";

const ORIGIN = "https://cfl.ca";

export const CFL_URLS = {
  /** One club's active players. */
  roster: (teamId: string) => `${ORIGIN}/api/v1/content/data/players?limit=10000&team_id=${teamId}&active_only=true`,
} as const;

/** A response or an error; never a throw. `status` is the HTTP status of a refusal. */
export type CflResult<T> = { ok: true; data: T } | { ok: false; error: string; status?: number };

export type CflPlayer = {
  /** cfl.ca's player id, as text. */
  cflPlayerId: string;
  fullName: string;
  /** `YYYY-MM-DD`; absent when the feed states none or not a real one. */
  birthDate?: string;
};

export type CflRoster = {
  players: CflPlayer[];
  /**
   * The ids of rows left out because the name is over NB's limit. The feed
   * still gave them for this club, so they belong in the night's `fetchedIds`.
   */
  overLongIds: string[];
};

export type CflClubRoster = CflRoster & { club: CflClub };
export type CflClubFailure = { club: CflClub; error: string; status?: number };
/** Every club asked for is in exactly one of the two lists. */
export type CflRosters = { rosters: CflClubRoster[]; failed: CflClubFailure[] };

export type CflOptions = {
  /** Injected in tests. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Per-attempt timeout. */
  timeoutMs?: number;
  /** The least time between two requests. Defaults to `MIN_INTERVAL_MS`. */
  minIntervalMs?: number;
  /** Injected in tests so waits do not take real time. */
  sleep?: (ms: number) => Promise<void>;
  /** Injected in tests. Milliseconds, any epoch. */
  now?: () => number;
  /** The most response bytes a call accepts. */
  maxBytes?: number;
};

export type CflClient = {
  /** One club's active players, by cfl.ca team id. */
  getRoster(teamId: string): Promise<CflResult<CflRoster>>;
};

/** One request every 2 s. */
export const MIN_INTERVAL_MS = 2_000;
export const DEFAULT_TIMEOUT_MS = 20_000;
/** A club's answer was under 0.1 MB when the feed was sampled. */
export const MAX_BYTES = 2 * 1024 * 1024;
/** Waits before the first and second retry of a 429 / 5xx. */
export const RETRY_WAITS_MS = [5_000, 20_000] as const;
/** The longest a `Retry-After` is honoured. Longer means stop, not wait. */
const MAX_RETRY_AFTER_MS = 60_000;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const retryable = (status: number): boolean => status === 429 || status >= 500;

/** Seconds (`Retry-After: 30`) to milliseconds; null for anything else. */
function retryAfterMs(response: Response): number | null {
  const header = response.headers.get("retry-after");
  if (header === null || !/^\d{1,6}$/.test(header.trim())) return null;
  return Number(header.trim()) * 1000;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** An id as a digit string, whether the feed wrote it as a string or a number. */
function idText(value: unknown): string | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value : undefined;
}

/**
 * The players in one club's body, or why the club fails. The team asked for is
 * `team.team_id`; `team.ID` is the feed's own row number and is not read.
 */
function rosterOf(body: unknown, teamId: string): CflResult<CflRoster> {
  const fail = (what: string): { ok: false; error: string } => ({
    ok: false,
    error: `cfl.ca response was not usable (roster ${teamId}): ${what}`,
  });
  if (!isRecord(body)) return fail("not an object");
  if (body.error !== undefined || body.statusCode !== undefined) {
    const code = typeof body.statusCode === "number" ? ` (statusCode ${body.statusCode})` : "";
    return fail(`the body was an error${code}`);
  }
  if (!isRecord(body.team) || idText(body.team.team_id) !== teamId) return fail("the answer was not for this team");
  if (!Array.isArray(body.players)) return fail("players is not a list");
  if (body.players.length === 0) return fail("players is empty");

  const players: CflPlayer[] = [];
  const overLongIds: string[] = [];
  for (const [index, row] of (body.players as unknown[]).entries()) {
    const at = `row ${index + 1} of ${body.players.length}`;
    if (!isRecord(row)) return fail(`${at} is not an object`);
    const cflPlayerId = idText(row.ID);
    if (!isCflPlayerId(cflPlayerId)) return fail(`${at} has no valid player id`);
    const fullName = cflPlayerName(row.firstname, row.lastname);
    if (fullName === null) return fail(`${at} has no valid name`);
    if (!rosterNameIsUsable(fullName)) {
      overLongIds.push(cflPlayerId);
      continue;
    }
    players.push({ cflPlayerId, fullName, ...(isBirthDate(row.birthdate) ? { birthDate: row.birthdate } : {}) });
  }
  return { ok: true, data: { players, overLongIds } };
}

/**
 * A client holds the pacing for its own calls. Make one per run and share it:
 * two clients would each think they own the 2 s.
 */
export function createCflClient(opts: CflOptions = {}): CflClient {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const interval = opts.minIntervalMs ?? MIN_INTERVAL_MS;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? MAX_BYTES;

  let lastStart: number | null = null;
  let tail: Promise<unknown> = Promise.resolve();

  /** Waits out the gap since the last request began, then marks a new one. */
  async function pace(): Promise<void> {
    if (lastStart !== null) {
      const wait = lastStart + interval - now();
      if (wait > 0) await sleep(wait);
    }
    lastStart = now();
  }

  async function get(url: string, label: string): Promise<CflResult<unknown>> {
    const failed = (detail: string): { ok: false; error: string } => ({
      ok: false,
      error: `cfl.ca request failed (${label}): ${detail}`,
    });
    for (let attempt = 0; ; attempt++) {
      await pace();
      let response: Response;
      try {
        response = await doFetch(url, {
          method: "GET",
          headers: {
            Accept: "application/json",
            // Generic on purpose: no personal details in a third party's logs.
            "User-Agent": "NeonBinder/1.0 (https://neonbinder.io)",
          },
          // A redirect is never followed: it would be the only way off cfl.ca.
          // The runtime throws, which is reported as a failed read below.
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        return failed(message(error));
      }
      if (!response.ok) {
        const status = response.status;
        const asked = retryAfterMs(response);
        await response.body?.cancel().catch(() => undefined);
        if (retryable(status) && attempt < RETRY_WAITS_MS.length) {
          const wait = asked ?? RETRY_WAITS_MS[attempt];
          if (wait <= MAX_RETRY_AFTER_MS) {
            await sleep(wait);
            continue;
          }
        }
        return { ...failed(`HTTP ${status}`), status };
      }
      const parts: string[] = [];
      let read: "done" | "over" | "stopped";
      try {
        read = await streamBoundedText(response, maxBytes, (text) => {
          parts.push(text);
          return true;
        });
      } catch (error) {
        return failed(message(error));
      }
      if (read === "over") return failed("the response was over the size limit");
      try {
        return { ok: true, data: JSON.parse(parts.join("")) as unknown };
      } catch {
        return failed("the body was not JSON");
      }
    }
  }

  /** Calls run one at a time, in the order they were made. */
  function queued<T>(work: () => Promise<CflResult<T>>): Promise<CflResult<T>> {
    const run = tail.then(work, work);
    tail = run.catch(() => undefined);
    return run;
  }

  return {
    getRoster(teamId) {
      if (!isCflTeamId(teamId)) return Promise.resolve({ ok: false, error: "cfl.ca team id is not valid" });
      return queued(async () => {
        const got = await get(CFL_URLS.roster(teamId), `roster ${teamId}`);
        return got.ok ? rosterOf(got.data, teamId) : got;
      });
    },
  };
}

/**
 * Every club's roster, one call each in order, through one client. A failed
 * club is listed with why and the rest are still read.
 */
export async function readCflRosters(client: CflClient, clubs: ReadonlyArray<CflClub> = CFL_CLUBS): Promise<CflRosters> {
  const out: CflRosters = { rosters: [], failed: [] };
  for (const club of clubs) {
    const got = await client.getRoster(club.teamId);
    if (got.ok) out.rosters.push({ club, ...got.data });
    else out.failed.push({ club, error: got.error, ...(got.status === undefined ? {} : { status: got.status }) });
  }
  return out;
}
