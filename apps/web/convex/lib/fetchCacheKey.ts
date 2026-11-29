/**
 * NEO-681 — the Set Up wizard's marketplace fetch cache: its request key and
 * its limits, in one place so the schema comments, the cache module
 * (`marketplaceFetchCache.ts`), the fetch step and the purge all read the same
 * numbers.
 *
 * The cache keeps a marketplace's raw answer to one REQUEST for one set, as
 * `JSON.stringify` text cut into chunks (`marketplaceFetchCacheChunks`), so a
 * later step replays it byte-identical instead of asking again. It is
 * marketplace input only (product rule 2a): never NB data, never returned to a
 * client. Every limit below fails toward the production path: a request whose
 * key is too long, or an answer too big to keep, is fetched live and nothing
 * is written, so no limit can change what the operator gets.
 *
 * **Pure by contract** (client-safe): no `_generated/server`, no
 * `process.env`, no I/O beyond `console`.
 */

/** The marketplace a cache header belongs to (`fetchCacheSideValidator`). */
export type FetchCacheSide = "bsc" | "sportlots";
/** What the request fetched (`fetchCacheKindValidator`). */
export type FetchCacheKind = "checklist" | "options";

/**
 * Longest canonical request key kept, in UTF-16 units. Over it,
 * `fetchCacheKey` returns null: the request is never read from or written to
 * the cache (fetched live, as production does).
 */
export const MAX_REQUEST_KEY_CHARS = 4_096;

/**
 * One chunk's slice of the answer's JSON text, in UTF-16 units (256 Ki). At
 * most 3 UTF-8 bytes per unit, so at most 768 KiB, under Convex's 1 MiB
 * document cap. A slice is never cut between a high and a low surrogate.
 */
export const CHUNK_CHARS = 262_144;

/** The byte ceiling a chunk write asserts with `getConvexSize(json)` (800 KiB). */
export const MAX_CHUNK_BYTES = 800 * 1024;

/**
 * Most chunks one answer may take (64 x 256 Ki = 16 Mi units). Over it the
 * answer is not kept: the header is `failed` with `skippedOverCap`, and the
 * answer is used live.
 */
export const MAX_ENTRY_CHUNKS = 64;

/** Chunks one internal query reads (worst case ~6 MiB). */
export const READ_CHUNKS_PER_QUERY = 8;
/** Chunks one mutation writes. */
export const WRITE_CHUNKS_PER_MUTATION = 8;
/** Chunk deletes per purge mutation (a delete reads the document). */
export const PURGE_CHUNKS_PER_MUTATION = 8;
/** Cache headers deleted per purge run, once their chunks are gone. */
export const PURGE_HEADERS_PER_RUN = 100;
/** Build jobs deleted per purge run. The purge re-schedules itself (runAfter 0) while more remain; order chunks, headers, jobs, run. */
export const PURGE_JOBS_PER_RUN = 200;

/**
 * A `fetching` header older than this reads as failed and may be taken over
 * by a new attempt (10 minutes, the build job's lease).
 */
export const FETCHING_STALE_MS = 10 * 60 * 1000;

/** A run's `lastActivityAt` is touched only when older than this (1 hour). */
export const ACTIVITY_TOUCH_MS = 60 * 60 * 1000;

/** Everything of a run is purged this long after its last activity (7 days). */
export const IDLE_PURGE_MS = 7 * 24 * 60 * 60 * 1000;

/** A header's `label` is cut to this many characters (display only). */
export const MAX_LABEL_CHARS = 200;

/** A failed job's `failure` sentence is at most this many characters. */
export const MAX_JOB_FAILURE_CHARS = 300;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * `JSON.stringify` with every plain object's keys in sorted order, at every
 * depth; arrays keep their order. Throws what `JSON.stringify` throws (a
 * cycle, a bigint).
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (!isPlainObject(v)) return v;
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) sorted[k] = v[k];
    return sorted;
  });
}

/**
 * The cache key for one marketplace request: canonical (sorted-key) JSON of
 * the side, the kind, the call domain (`bscCallDomainFor(...).gateKey`, or
 * `"deployment"` for SportLots) and the request as sent (BSC: its
 * `callFilters`; options: the adapter's args). The domain is part of the key
 * because a fake marketplace answers per test user: one user's answer must
 * never be replayed to another.
 *
 * Returns null, meaning "do not cache this request", when the key is longer
 * than `MAX_REQUEST_KEY_CHARS` (one `console.warn`, naming no request
 * content) or the request cannot be serialised.
 */
export function fetchCacheKey(
  side: FetchCacheSide,
  kind: FetchCacheKind,
  domain: string,
  request: unknown,
): string | null {
  let key: string | undefined;
  try {
    key = canonicalJson({ domain, kind, request, side });
  } catch {
    return null;
  }
  if (key === undefined) return null;
  if (key.length > MAX_REQUEST_KEY_CHARS) {
    console.warn(
      JSON.stringify({
        event: "fetch_cache_key_over_cap",
        side,
        kind,
        length: key.length,
        cap: MAX_REQUEST_KEY_CHARS,
      }),
    );
    return null;
  }
  return key;
}
