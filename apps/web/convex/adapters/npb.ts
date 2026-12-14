/**
 * NEO-827: npb.jp as the NPB player load's input (the official league site).
 * An input and a link, never NB's truth: nothing here writes anything, and a
 * parsed answer is only ever handed to the loader's own rules.
 *
 * Posture, the same as `nflverse.ts` and `mlbStatsApi.ts`:
 *  - an injectable `fetch`, `sleep` and `now`, so a test never reaches npb.jp;
 *  - polite: a generic User-Agent, ONE request every 2 s (a client serialises
 *    its calls and a retry is a request too), a per-attempt timeout, and a
 *    size cap on every body, and no redirects (a redirect is a failed read);
 *  - a 429 or 5xx is retried at most twice, with a growing wait (or the
 *    server's `Retry-After`, capped), then reported; a thrown fetch or any
 *    other status is not retried;
 *  - `{ ok: true, data } | { ok: false, error, status? }`, never a throw. A
 *    failed read is something the caller reports and skips its scope for, never
 *    "npb.jp has nothing": an empty answer and a failed one differ, and so do a
 *    page that is not the expected shape and a missing page (`status` 404).
 *
 * Ids are checked before they are put in a URL, so a value that is not an
 * npb.jp id never reaches the host.
 */

import {
  NPB_PLAYER_ID,
  NPB_TEAM_CODE,
  parseAllIndex,
  parsePlayerEn,
  parsePlayerJa,
  parseRoster,
  parseYearTeamList,
  type NpbEnPlayer,
  type NpbIndexEntry,
  type NpbJaPlayer,
  type NpbRoster,
} from "../../lib/npb/parse";

export type {
  NpbEnPlayer,
  NpbEnglishName,
  NpbIndexEntry,
  NpbJaPlayer,
  NpbRoster,
  NpbRosterPlayer,
  NpbStint,
} from "../../lib/npb/parse";

const ORIGIN = "https://npb.jp";

export const NPB_URLS = {
  allIndex: `${ORIGIN}/bis/players/all/`,
  yearTeamList: (year: number, code: string) => `${ORIGIN}/bis/players/search/yearly/${year}/${code}/`,
  playerJa: (id: string) => `${ORIGIN}/bis/players/${id}.html`,
  playerEn: (id: string) => `${ORIGIN}/bis/eng/players/${id}.html`,
  roster: (letter: string) => `${ORIGIN}/bis/eng/teams/rst_${letter}.html`,
} as const;

/** A response or an error; never a throw. `status` is the HTTP status of a refusal. */
export type NpbResult<T> = { ok: true; data: T } | { ok: false; error: string; status?: number };

export type NpbOptions = {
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

export type NpbClient = {
  /** `/bis/players/all/`: every year x franchise-era page. */
  getAllIndex(): Promise<NpbResult<NpbIndexEntry[]>>;
  /** One year x franchise-era list page: the player ids on it. */
  getYearTeamList(year: number, code: string): Promise<NpbResult<string[]>>;
  getPlayerJa(id: string): Promise<NpbResult<NpbJaPlayer>>;
  /** `status: 404` in the failure when the player has no English page. */
  getPlayerEn(id: string): Promise<NpbResult<NpbEnPlayer>>;
  /** `/bis/eng/teams/rst_<letter>.html`, the club's current roster. */
  getRoster(letter: string): Promise<NpbResult<NpbRoster>>;
};

/** One request every 2 s, the load's agreed rate. */
export const MIN_INTERVAL_MS = 2_000;
export const DEFAULT_TIMEOUT_MS = 20_000;
/** The biggest page is the all-index at ~0.25 MB. */
export const MAX_BYTES = 2 * 1024 * 1024;
/** Waits before the first and second retry of a 429 / 5xx. */
export const RETRY_WAITS_MS = [5_000, 20_000] as const;
/** The longest a `Retry-After` is honoured. Longer means stop, not wait. */
const MAX_RETRY_AFTER_MS = 60_000;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const retryable = (status: number): boolean => status === 429 || status >= 500;

/** Reads the body as UTF-8 text; null when it passes `maxBytes`. */
async function readBounded(response: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) {
    const text = await response.text();
    return new TextEncoder().encode(text).byteLength > maxBytes ? null : text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let total = 0;
  let text = "";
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

/** Seconds (`Retry-After: 30`) to milliseconds; null for anything else. */
function retryAfterMs(response: Response): number | null {
  const header = response.headers.get("retry-after");
  if (header === null || !/^\d{1,6}$/.test(header.trim())) return null;
  return Number(header.trim()) * 1000;
}

/**
 * A client holds the pacing for its own calls. Make one per run and share it:
 * two clients would each think they own the 2 s.
 */
export function createNpbClient(opts: NpbOptions = {}): NpbClient {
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

  async function get(url: string, label: string): Promise<NpbResult<string>> {
    for (let attempt = 0; ; attempt++) {
      await pace();
      let response: Response;
      try {
        response = await doFetch(url, {
          method: "GET",
          headers: {
            Accept: "text/html, */*",
            // Generic on purpose: no personal details in a third party's logs.
            "User-Agent": "NeonBinder/1.0 (https://neonbinder.io)",
          },
          // A redirect is never followed: it would be the only way off npb.jp.
          // The runtime throws, which is reported as a failed read below.
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        return { ok: false, error: `npb.jp request failed (${label}): ${message(error)}` };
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
        return { ok: false, error: `npb.jp request failed (${label}): HTTP ${status}`, status };
      }
      let text: string | null;
      try {
        text = await readBounded(response, maxBytes);
      } catch (error) {
        return { ok: false, error: `npb.jp request failed (${label}): ${message(error)}` };
      }
      if (text === null) return { ok: false, error: `npb.jp request failed (${label}): the response was over the size limit` };
      return { ok: true, data: text };
    }
  }

  /** Calls run one at a time, in the order they were made. */
  function queued<T>(work: () => Promise<NpbResult<T>>): Promise<NpbResult<T>> {
    const run = tail.then(work, work);
    tail = run.catch(() => undefined);
    return run;
  }

  async function read<T>(
    url: string,
    label: string,
    parse: (html: string) => T | null,
  ): Promise<NpbResult<T>> {
    const got = await get(url, label);
    if (!got.ok) return got;
    const data = parse(got.data);
    if (data === null) {
      return { ok: false, error: `npb.jp page was not the expected shape (${label})` };
    }
    return { ok: true, data };
  }

  const bad = (what: string): Promise<NpbResult<never>> =>
    Promise.resolve({ ok: false, error: `npb.jp ${what} is not valid` });

  return {
    getAllIndex: () => queued(() => read(NPB_URLS.allIndex, "all-index", parseAllIndex)),
    getYearTeamList(year, code) {
      if (!Number.isInteger(year) || year < 1900 || year > 2100) return bad("season");
      if (!NPB_TEAM_CODE.test(code)) return bad("team code");
      return queued(() => read(NPB_URLS.yearTeamList(year, code), `list ${year}/${code}`, parseYearTeamList));
    },
    getPlayerJa(id) {
      if (!NPB_PLAYER_ID.test(id)) return bad("player id");
      return queued(() => read(NPB_URLS.playerJa(id), `player ${id} ja`, parsePlayerJa));
    },
    getPlayerEn(id) {
      if (!NPB_PLAYER_ID.test(id)) return bad("player id");
      return queued(() => read(NPB_URLS.playerEn(id), `player ${id} en`, parsePlayerEn));
    },
    getRoster(letter) {
      if (!/^[a-z]{1,2}$/.test(letter)) return bad("club letter");
      return queued(() => read(NPB_URLS.roster(letter), `roster ${letter}`, parseRoster));
    },
  };
}
