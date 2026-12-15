/**
 * NEO-834 (A3): the shared transport for the sync's public release files
 * (nflverse's and sportsdataverse's CSVs on GitHub). Moved out of
 * `nflverse.ts` so a second source reads files the same way, call for call:
 *  - an injectable `fetch`, so a test never reaches GitHub;
 *  - a per-attempt timeout, and ONE retry on a 429 or a 5xx (a thrown fetch or
 *    any other status is not retried);
 *  - a size cap per file, checked by the declared length first and then by a
 *    running byte count, so a runaway host cannot fill the action's memory;
 *  - `{ ok: true, data } | { ok: false, error }`, never a throw.
 *
 * A source passes its own name, so its errors keep reading
 * "nflverse request failed (...)" or "sportsdataverse request failed (...)".
 * Nothing here knows a file's columns or what a row means.
 */

import { createCsvParser, type CsvRecord } from "../lib/footballSync/csv";

/** A response or an error; never a throw. */
export type ReleaseResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** A parsed file: the rows kept and how many rows were dropped for an unusable key field. */
export type ReleaseFile<T> = { rows: T[]; skipped: number };

export type ReleaseOptions = {
  /** Injected in tests. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Per-attempt timeout. Defaults per file. */
  timeoutMs?: number;
  /** Wait before the single retry. Defaults to `RETRY_DELAY_MS`. */
  retryDelayMs?: number;
  /** Injected in tests so the retry does not wait. */
  sleep?: (ms: number) => Promise<void>;
  /** The most response bytes a call accepts. Defaults to that file's cap. */
  maxBytes?: number;
};

export const MB = 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 15_000;
/** The big reads (nflverse players.csv and games.csv). */
export const LARGE_FILE_TIMEOUT_MS = 45_000;
const RETRY_DELAY_MS = 1_000;

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const retryable = (status: number): boolean => status === 429 || status >= 500;

const failure = (source: string, label: string, detail: string): { ok: false; error: string } => ({
  ok: false,
  error: `${source} request failed (${label}): ${detail}`,
});

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** True when the answer's final URL is on another host than the asked one. */
function leftTheHost(asked: string, response: Response): boolean {
  if (!response.url) return false;
  try {
    return new URL(response.url).host !== new URL(asked).host;
  } catch {
    return true;
  }
}

/**
 * One request (GET unless told otherwise) with a timeout and a single retry on
 * 429 / 5xx. Never throws. A refusal carries its HTTP status, for the one
 * caller that reads a 404 as an answer (the latest-file check).
 *
 * `sameHostOnly` (default off: GitHub's release downloads redirect to their
 * storage host and must be followed) refuses an answer whose final URL is on a
 * different host than the one asked. The Convex runtime's docs do not say that
 * `fetch`'s `redirect` option is supported, so the answer's own `response.url`
 * is checked instead; a response with no URL (a test double) counts as the
 * same host. The body of a refused answer is cancelled unread.
 */
export async function getResponse(
  source: string,
  url: string,
  label: string,
  accept: string,
  defaultTimeoutMs: number,
  opts: ReleaseOptions,
  method: "GET" | "HEAD" = "GET",
  sameHostOnly = false,
): Promise<{ ok: true; response: Response } | { ok: false; error: string; status?: number }> {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs;
  const sleep = opts.sleep ?? defaultSleep;
  for (let attempt = 0; attempt < 2; attempt++) {
    let response: Response;
    try {
      response = await doFetch(url, {
        method,
        headers: {
          Accept: accept,
          // Generic on purpose: no personal details in a third party's logs.
          "User-Agent": "NeonBinder/1.0 (https://neonbinder.io)",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      return failure(source, label, message(error));
    }
    if (sameHostOnly && leftTheHost(url, response)) {
      await response.body?.cancel().catch(() => undefined);
      return failure(source, label, "the request was redirected to another host");
    }
    if (!response.ok) {
      if (attempt === 0 && retryable(response.status)) {
        await response.body?.cancel().catch(() => undefined);
        await sleep(opts.retryDelayMs ?? RETRY_DELAY_MS);
        continue;
      }
      await response.body?.cancel().catch(() => undefined);
      return { ...failure(source, label, `HTTP ${response.status}`), status: response.status };
    }
    return { ok: true, response };
  }
  /* c8 ignore next: the loop returns on both attempts. */
  return failure(source, label, "no answer");
}

/**
 * Reads the body as text, handing each decoded piece to `onText` as it
 * arrives. `"over"` when it passes `maxBytes` (the read stops there), `"stopped"`
 * when `onText` returned false (the read stops there too).
 */
export async function streamBoundedText(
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
export async function getCsv<C extends string, T>(
  source: string,
  url: string,
  label: string,
  columns: readonly C[],
  narrow: (record: CsvRecord<C>) => T | null,
  defaults: { timeoutMs: number; maxBytes: number },
  opts: ReleaseOptions,
): Promise<ReleaseResult<ReleaseFile<T>>> {
  const got = await getResponse(source, url, label, "text/csv, */*", defaults.timeoutMs, opts);
  if (!got.ok) return { ok: false, error: got.error };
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
    return failure(source, label, message(error));
  }
  if (read === "over") return failure(source, label, "the response was over the size limit");
  const outcome = parser.end();
  if (!outcome.ok) {
    return { ok: false, error: `${source} file was not the expected shape (${label}): ${outcome.error}` };
  }
  return { ok: true, data: { rows, skipped } };
}

/**
 * The newest year whose file exists: one HEAD per candidate, newest first, on
 * the release download URL. A 404 moves on to the next candidate; any other
 * failure, or a 404 for every candidate, is a failed read (`notFound` is that
 * error). The release API is not used: it allows 60 unauthenticated calls an
 * hour per IP, and the action's IP is shared.
 */
export async function getLatestAssetYear(
  source: string,
  candidates: readonly number[],
  urlFor: (year: number) => string,
  labelFor: (year: number) => string,
  defaultTimeoutMs: number,
  opts: ReleaseOptions,
  notFound: string,
): Promise<ReleaseResult<number>> {
  for (const year of candidates) {
    const got = await getResponse(
      source,
      urlFor(year),
      labelFor(year),
      "text/csv, */*",
      defaultTimeoutMs,
      opts,
      "HEAD",
    );
    if (got.ok) {
      await got.response.body?.cancel().catch(() => undefined);
      return { ok: true, data: year };
    }
    if (got.status !== 404) return { ok: false, error: got.error };
  }
  return { ok: false, error: notFound };
}
