/**
 * NEO-288: `runSparql`'s one-retry contract (convex/adapters/wikidata.ts).
 *
 * query.wikidata.org flaps: the same trivial query answers in 0.15 s, then
 * 12–30 s, then 0.15 s again. Before this, ONE transient failure — a 5xx, a
 * 429, a timeout abort, a thrown fetch — turned a real player into "No
 * Wikidata match found", a permanent answer to a transient question. These
 * tests pin the shape of the fix rather than the fact of it:
 *
 *  - a transport failure on the first attempt is retried exactly ONCE, after
 *    the fixed 1 500 ms backoff, and a recovered retry is a plain success —
 *    the `LookupTrace` marker (which the fixture capture reads as "do not
 *    record this") is NOT tripped;
 *  - two failures → `null`, trace tripped, exactly two fetches, never a third;
 *  - a 4xx other than 429 and 403 is a bad query, not a bad day: ONE fetch, no retry;
 *  - a 200 is never retried, including one whose body will not parse;
 *  - the retry log line is structured and carries a reason, never the query.
 *
 * NEO-301 narrowed the in-call retry to FAST failures and added the second
 * trace marker the pool work items read:
 *  - a failure that took `WIKIDATA_FAST_FAILURE_MS` or longer — every real
 *    timeout, and a slow 5xx — is NOT retried in-call; it is left to the
 *    pool's retry ladder (convex/wikidataPool.ts);
 *  - `trace.unavailable` trips only for the retryable set (timeout, network,
 *    5xx, 429, 403) on the last attempt; a 400, a 404 or an unreadable 200 trips
 *    `transportFailed` (the capture must not record it) but NOT `unavailable`
 *    (asking again later would get the same answer, so nothing retries it);
 *  - the per-attempt timeout is pinned against the measured latency.
 *
 * Pure function, no Convex runtime: a stubbed global `fetch` (this session's
 * `vi.stubGlobal("fetch", …)` convention, as in espn.test.ts beside it) and
 * fake timers so the backoff is asserted, not waited for. It lives in
 * convex/adapters/ for the same reason espn.test.ts does — no convex-test,
 * so the `import.meta.glob` constraint that keeps the action-harness tests
 * at convex/ root does not apply.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  lookupLeagueEnrichmentLive,
  lookupPlayerEnrichmentLive,
  newLookupTrace,
  runSparql,
  WIKIDATA_FAST_FAILURE_MS,
  WIKIDATA_FETCH_TIMEOUT_MS,
  sanitizeRefusalBody,
  type SportEnrichmentContext,
} from "./wikidata";

/** Mirrors `WIKIDATA_RETRY_BACKOFF_MS` in the adapter — the value under test. */
const BACKOFF_MS = 1_500;

const EMPTY_BODY = { results: { bindings: [] } };

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** What undici rejects a `fetch` with when its `AbortSignal.timeout` fires. */
const timeoutError = () => new DOMException("The operation was aborted due to timeout", "TimeoutError");

/**
 * NEO-301 — an outcome that arrives only after `elapsedMs` of wall clock. The
 * clock is MOVED (fake Date), not waited on: what the adapter reads is how
 * long the attempt took, and a real timeout always takes the full
 * `WIKIDATA_FETCH_TIMEOUT_MS`.
 */
type Slow = { elapsedMs: number; outcome: Response | Error };
const slow = (elapsedMs: number, outcome: Response | Error): Slow => ({ elapsedMs, outcome });

/**
 * A `fetch` that answers from a script of outcomes, one per call, and counts.
 * An outcome is a `Response` to resolve with or an `Error` to reject with,
 * optionally `slow(...)`. Running off the end of the script fails the test
 * loudly: a third attempt is exactly the bug the "never more than two" cases
 * exist to catch.
 */
function scriptedFetch(script: Array<Response | Error | Slow>) {
  let calls = 0;
  const urls: string[] = [];
  vi.stubGlobal("fetch", (async (input: unknown) => {
    urls.push(String(input));
    let next = script[calls++];
    if (next === undefined) throw new Error(`fetch called ${calls} times; script has ${script.length}`);
    if (!(next instanceof Response) && !(next instanceof Error)) {
      vi.setSystemTime(Date.now() + next.elapsedMs);
      next = next.outcome;
    }
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch);
  return { calls: () => calls, urls };
}

/** Drives `runSparql` through its backoff under fake timers. */
async function runWithBackoff(query: string, trace?: ReturnType<typeof newLookupTrace>) {
  const pending = runSparql(query, trace);
  await vi.advanceTimersByTimeAsync(BACKOFF_MS);
  return pending;
}

/** The structured retry lines `console.warn` received, parsed. */
function retryLines(warn: ReturnType<typeof vi.spyOn>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const call of warn.mock.calls) {
    const first = call[0];
    if (typeof first !== "string" || !first.startsWith("{")) continue;
    const parsed = JSON.parse(first) as Record<string, unknown>;
    if (parsed.msg === "wikidata_sparql_retry") out.push(parsed);
  }
  return out;
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const QUERY = "SELECT ?x WHERE { ?x wdt:P31 wd:Q5 } LIMIT 1";
const HIT = { results: { bindings: [{ x: { type: "uri", value: "http://www.wikidata.org/entity/Q1" } }] } };

describe("runSparql — one retry on a transport failure", () => {
  test("a 200 on the first attempt is one fetch, no retry, trace untouched", async () => {
    const stub = scriptedFetch([jsonResponse(HIT)]);
    const trace = newLookupTrace();

    const result = await runWithBackoff(QUERY, trace);

    expect(result).toEqual(HIT);
    expect(stub.calls()).toBe(1);
    expect(trace.transportFailed).toBe(false);
    expect(retryLines(warn)).toEqual([]);
  });

  test("5xx then 200 → the result, one retry line, trace NOT tripped", async () => {
    const stub = scriptedFetch([jsonResponse({}, 503), jsonResponse(HIT)]);
    const trace = newLookupTrace();

    const result = await runWithBackoff(QUERY, trace);

    expect(result).toEqual(HIT);
    expect(stub.calls()).toBe(2);
    // A recovered retry is a success: the fixture capture must record it.
    expect(trace.transportFailed).toBe(false);
    expect(retryLines(warn)).toEqual([{ msg: "wikidata_sparql_retry", reason: "http_503" }]);
  });

  test("a REAL timeout (the full ceiling elapsed) is NOT retried in-call → null, unavailable, one fetch", async () => {
    // NEO-301. The script's second entry is a success that must never be
    // reached: an in-call retry of a 30 s timeout would hold a pool slot for
    // another 30 s on a request the service already could not answer.
    const stub = scriptedFetch([slow(WIKIDATA_FETCH_TIMEOUT_MS, timeoutError()), jsonResponse(HIT)]);
    const trace = newLookupTrace();

    const pending = runSparql(QUERY, trace);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS * 3);
    const result = await pending;

    expect(result).toBeNull();
    expect(stub.calls()).toBe(1);
    expect(trace).toEqual({ transportFailed: true, unavailable: true, unavailableReason: "timeout" });
    expect(retryLines(warn)).toEqual([]);
  });

  test("a SLOW 5xx (at the fast-failure line) is not retried in-call either", async () => {
    const stub = scriptedFetch([slow(WIKIDATA_FAST_FAILURE_MS, jsonResponse({}, 502)), jsonResponse(HIT)]);
    const trace = newLookupTrace();

    const pending = runSparql(QUERY, trace);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS * 3);
    const result = await pending;

    expect(result).toBeNull();
    expect(stub.calls()).toBe(1);
    expect(trace).toEqual({ transportFailed: true, unavailable: true, unavailableReason: "http_502" });
  });

  test("a 5xx just under the fast-failure line IS retried in-call and recovers", async () => {
    const stub = scriptedFetch([slow(WIKIDATA_FAST_FAILURE_MS - 1, jsonResponse({}, 502)), jsonResponse(HIT)]);
    const trace = newLookupTrace();

    const result = await runWithBackoff(QUERY, trace);

    expect(result).toEqual(HIT);
    expect(stub.calls()).toBe(2);
    expect(trace).toEqual({ transportFailed: false, unavailable: false });
    expect(retryLines(warn)).toEqual([{ msg: "wikidata_sparql_retry", reason: "http_502" }]);
  });

  test("a thrown fetch (network) then 200 → the result, retry reason 'network'", async () => {
    const stub = scriptedFetch([new TypeError("fetch failed"), jsonResponse(HIT)]);
    const trace = newLookupTrace();

    const result = await runWithBackoff(QUERY, trace);

    expect(result).toEqual(HIT);
    expect(stub.calls()).toBe(2);
    expect(trace.transportFailed).toBe(false);
    expect(retryLines(warn)).toEqual([{ msg: "wikidata_sparql_retry", reason: "network" }]);
  });

  test("429 then 200 → the result, retry reason 'http_429', trace NOT tripped", async () => {
    const stub = scriptedFetch([jsonResponse({}, 429), jsonResponse(HIT)]);
    const trace = newLookupTrace();

    const result = await runWithBackoff(QUERY, trace);

    expect(result).toEqual(HIT);
    expect(stub.calls()).toBe(2);
    expect(trace.transportFailed).toBe(false);
    expect(retryLines(warn)).toEqual([{ msg: "wikidata_sparql_retry", reason: "http_429" }]);
  });

  test("two transport failures → null, trace tripped, EXACTLY two fetches", async () => {
    // The script has exactly two entries: a third attempt throws from the
    // stub itself, so "never more than two" is asserted by construction as
    // well as by the count.
    const stub = scriptedFetch([jsonResponse({}, 502), timeoutError()]);
    const trace = newLookupTrace();

    const pending = runSparql(QUERY, trace);
    // Generous: were a second backoff scheduled, this would fire it too and
    // the stub would throw on the third call.
    await vi.advanceTimersByTimeAsync(BACKOFF_MS * 3);
    const result = await pending;

    expect(result).toBeNull();
    expect(stub.calls()).toBe(2);
    expect(trace.transportFailed).toBe(true);
    // NEO-301: the LAST attempt's reason is what the work item reports.
    expect(trace.unavailable).toBe(true);
    expect(trace.unavailableReason).toBe("timeout");
    expect(retryLines(warn)).toEqual([{ msg: "wikidata_sparql_retry", reason: "http_502" }]);
  });

  test("the second attempt waits the full backoff, not less", async () => {
    const stub = scriptedFetch([jsonResponse({}, 500), jsonResponse(HIT)]);

    const pending = runSparql(QUERY);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS - 1);
    expect(stub.calls()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(stub.calls()).toBe(2);
    await expect(pending).resolves.toEqual(HIT);
  });

  test("404 → null with NO retry (one fetch), trace tripped", async () => {
    const stub = scriptedFetch([jsonResponse({}, 404)]);
    const trace = newLookupTrace();

    const pending = runSparql(QUERY, trace);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS * 3);
    const result = await pending;

    expect(result).toBeNull();
    expect(stub.calls()).toBe(1);
    // Still a round trip that did not complete: a capture must not write it
    // down as a no-match.
    expect(trace.transportFailed).toBe(true);
    // NEO-301: but not UNAVAILABLE — asking again later gets the same 404, so
    // no work item retries it.
    expect(trace.unavailable).toBe(false);
    expect(retryLines(warn)).toEqual([]);
  });

  test("400 (a bad query) → null with NO retry — asking again is the same bad query", async () => {
    const stub = scriptedFetch([jsonResponse({}, 400)]);
    const trace = newLookupTrace();

    const pending = runSparql(QUERY, trace);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS * 3);

    await expect(pending).resolves.toBeNull();
    expect(stub.calls()).toBe(1);
    expect(trace.unavailable).toBe(false);
    expect(retryLines(warn)).toEqual([]);
  });

  test("a 200 whose body will not parse → null, no retry, trace tripped", async () => {
    const stub = scriptedFetch([new Response("<html>not json</html>", { status: 200 })]);
    const trace = newLookupTrace();

    const pending = runSparql(QUERY, trace);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS * 3);

    await expect(pending).resolves.toBeNull();
    expect(stub.calls()).toBe(1);
    expect(trace.transportFailed).toBe(true);
    expect(trace.unavailable).toBe(false);
    expect(retryLines(warn)).toEqual([]);
  });

  test("the retry line never carries the query", async () => {
    const marker = "ZZ_QUERY_MARKER_ZZ";
    scriptedFetch([jsonResponse({}, 503), jsonResponse(EMPTY_BODY)]);

    await runWithBackoff(`SELECT ?x WHERE { ?x rdfs:label "${marker}" }`);

    for (const call of warn.mock.calls) {
      for (const arg of call) {
        if (typeof arg === "string") expect(arg).not.toContain(marker);
      }
    }
  });

  test("both attempts hit the same URL — the retry is the same call, not a new one", async () => {
    const stub = scriptedFetch([jsonResponse({}, 503), jsonResponse(HIT)]);

    await runWithBackoff(QUERY);

    expect(stub.urls).toHaveLength(2);
    expect(stub.urls[0]).toBe(stub.urls[1]);
    expect(stub.urls[0]).toContain("query.wikidata.org/sparql");
  });
});

// ---------------------------------------------------------------------------
// Through the real lookups — the retry is what the callers see
// ---------------------------------------------------------------------------

const SPORT: SportEnrichmentContext = {
  label: "Baseball",
  espn: { path: "baseball/mlb", leagueName: "Major League Baseball" },
  wikidata: { sportQid: "Q5369", hallOfFameQid: "Q809892" },
};

describe("runSparql retry as seen by the lookup callers", () => {
  test("league detail: 503 then 200 → the enrichment lands (a blip is not a no-match)", async () => {
    const detail = {
      results: {
        bindings: [{ shortName: { type: "literal", value: "MLB", "xml:lang": "en" } }],
      },
    };
    const stub = scriptedFetch([jsonResponse({}, 503), jsonResponse(detail)]);
    const trace = newLookupTrace();

    // A known QID skips the search: one logical call, two fetches.
    const pending = lookupLeagueEnrichmentLive("Major League Baseball", "Q5369", "Q1901", trace);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS);
    const result = await pending;

    expect(result).toEqual({ wikidataId: "Q1901", abbreviation: "MLB", yearsActive: undefined, country: undefined });
    expect(stub.calls()).toBe(2);
    expect(trace.transportFailed).toBe(false);
  });

  test("player search: two failures → null, trace tripped, the detail query is never sent", async () => {
    const stub = scriptedFetch([timeoutError(), jsonResponse({}, 500)]);
    const trace = newLookupTrace();

    const pending = lookupPlayerEnrichmentLive("Harmon Killebrew", SPORT, trace);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS * 3);
    const result = await pending;

    expect(result).toBeNull();
    expect(stub.calls()).toBe(2);
    expect(trace.transportFailed).toBe(true);
    expect(retryLines(warn)).toEqual([{ msg: "wikidata_sparql_retry", reason: "timeout" }]);
  });

  test("player: search 429 then hit, detail 200 → three fetches and a match", async () => {
    const search = { results: { bindings: [{ player: { type: "uri", value: "http://www.wikidata.org/entity/Q1585630" } }] } };
    const stub = scriptedFetch([jsonResponse({}, 429), jsonResponse(search), jsonResponse(EMPTY_BODY)]);
    const trace = newLookupTrace();

    const pending = lookupPlayerEnrichmentLive("Harmon Killebrew", SPORT, trace);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS);
    const result = await pending;

    expect(result?.wikidataId).toBe("Q1585630");
    expect(stub.calls()).toBe(3);
    expect(trace.transportFailed).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// NEO-301 — the per-attempt ceiling, pinned against what was measured
// ---------------------------------------------------------------------------

describe("WIKIDATA_FETCH_TIMEOUT_MS", () => {
  test("is 30 s: above every slow ANSWER measured, below WDQS's own 60 s query limit", () => {
    expect(WIKIDATA_FETCH_TIMEOUT_MS).toBe(30_000);
    // The slowest answers that did come back under load: 11.2, 14.3, 19.3 s.
    // The old 10 s ceiling threw all three away as "no match".
    expect(WIKIDATA_FETCH_TIMEOUT_MS).toBeGreaterThan(19_300);
    // Past WDQS's server-side limit nothing useful can come back; waiting
    // longer only holds one of the pool's five slots.
    expect(WIKIDATA_FETCH_TIMEOUT_MS).toBeLessThan(60_000);
  });

  test("the fast-failure line sits well below the timeout, so no timeout is ever retried in-call", () => {
    expect(WIKIDATA_FAST_FAILURE_MS).toBeLessThan(WIKIDATA_FETCH_TIMEOUT_MS);
    // Worst case per `runSparql` call, the figure the pool's ladder and the
    // stale-row cron are sized from (convex/wikidataPool.ts):
    const worstPerCall = Math.max(
      WIKIDATA_FETCH_TIMEOUT_MS,
      WIKIDATA_FAST_FAILURE_MS + BACKOFF_MS + WIKIDATA_FETCH_TIMEOUT_MS,
    );
    expect(worstPerCall).toBe(36_500);
  });
});

/**
 * NEO-926 — a 403 is Wikimedia's per-address limiter answering from one of the
 * many shared addresses Convex sends from, so it is "not right now" like a 429:
 * retried in-call, then handed to the pool's ladder as `unavailable`. And the
 * refusal's reason is logged, minus the caller's address.
 */
const WIKIMEDIA_REFUSAL_HTML =
  "<!DOCTYPE html><html><head><title>Wikimedia Error</title>" +
  "<style>body { color: #333; } .x { margin: 0 }</style>" +
  "<script>var ip = '203.0.113.9';</script></head><body>" +
  "<p>Our servers are currently under maintenance or experiencing a technical issue.</p>" +
  "<p>Error: 429, Too many requests (620f469) at Mon, 21 Dec 2026 10:00:00 GMT</p>" +
  "<p>Sensitive client information IP address: 203.0.113.9</p></body></html>";

const refusal = (status: number, headers: Record<string, string> = {}, body = WIKIMEDIA_REFUSAL_HTML) =>
  new Response(body, { status, headers: { "Content-Type": "text/html", ...headers } });

function refusalLogLines(warn: ReturnType<typeof vi.spyOn>): string[] {
  return warn.mock.calls
    .map((call) => call[0])
    .filter((first): first is string => typeof first === "string" && first.startsWith("[wikidata] SPARQL "));
}

describe("runSparql — a 403 is retried like a 429 (NEO-926)", () => {
  test("403 then 200 → the result via the in-call retry, trace NOT tripped", async () => {
    const stub = scriptedFetch([refusal(403), jsonResponse(HIT)]);
    const trace = newLookupTrace();

    const result = await runWithBackoff(QUERY, trace);

    expect(result).toEqual(HIT);
    expect(stub.calls()).toBe(2);
    expect(trace.transportFailed).toBe(false);
    expect(trace.unavailable).toBe(false);
    expect(retryLines(warn)).toEqual([{ msg: "wikidata_sparql_retry", reason: "http_403" }]);
    expect(refusalLogLines(warn)[0]).toMatch(/^\[wikidata\] SPARQL 403/);
  });

  test("a 403 that persists → null, EXACTLY two fetches, trace unavailable (the pool retries later)", async () => {
    const stub = scriptedFetch([refusal(403), refusal(403)]);
    const trace = newLookupTrace();

    const result = await runWithBackoff(QUERY, trace);

    expect(result).toBeNull();
    expect(stub.calls()).toBe(2);
    expect(trace.transportFailed).toBe(true);
    expect(trace.unavailable).toBe(true);
    expect(trace.unavailableReason).toBe("http_403");
  });

  test("a SLOW 403 is left to the pool's ladder, as a slow 429 is", async () => {
    const stub = scriptedFetch([slow(WIKIDATA_FAST_FAILURE_MS, refusal(403))]);
    const trace = newLookupTrace();

    const pending = runSparql(QUERY, trace);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS * 3);

    await expect(pending).resolves.toBeNull();
    expect(stub.calls()).toBe(1);
    expect(trace.unavailable).toBe(true);
  });

  test("a 400 is still not retryable: one fetch, trace transportFailed but not unavailable", async () => {
    const stub = scriptedFetch([refusal(400)]);
    const trace = newLookupTrace();

    const pending = runSparql(QUERY, trace);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS * 3);

    await expect(pending).resolves.toBeNull();
    expect(stub.calls()).toBe(1);
    expect(trace.transportFailed).toBe(true);
    expect(trace.unavailable).toBe(false);
    expect(retryLines(warn)).toEqual([]);
  });

  test("a player search refused with 403 twice trips unavailable, so the work item throws for the pool", async () => {
    scriptedFetch([refusal(403), refusal(403)]);
    const trace = newLookupTrace();

    const pending = lookupPlayerEnrichmentLive("Some Player", SPORT, trace);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS);
    await pending;

    expect(trace.unavailable).toBe(true);
  });
});

describe("the refusal log line (NEO-926)", () => {
  test("carries the status, Retry-After and Wikimedia's error line, and never the address", async () => {
    // A Retry-After of two minutes hands the work to the pool: one fetch, one line.
    scriptedFetch([refusal(429, { "Retry-After": "120" })]);

    await runWithBackoff(QUERY);

    const lines = refusalLogLines(warn);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe(
      "[wikidata] SPARQL 429 retry-after=120 :: Error: 429, Too many requests (620f469) at Mon, 21 Dec 2026 10:00:00 GMT",
    );
    for (const line of lines) {
      expect(line).not.toContain("203.0.113.9");
      expect(line).not.toMatch(/sensitive client information/i);
      expect(line).not.toMatch(/<|body \{|var ip/);
    }
  });

  test("no Retry-After header and no body → just the status", async () => {
    scriptedFetch([new Response("", { status: 403 }), jsonResponse(HIT)]);

    await runWithBackoff(QUERY);

    expect(refusalLogLines(warn)).toEqual(["[wikidata] SPARQL 403"]);
  });

  test("a body that will not read still logs the status and retries", async () => {
    const broken = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new Error("stream reset"));
        },
      }),
      { status: 403 },
    );
    scriptedFetch([broken, jsonResponse(HIT)]);

    await expect(runWithBackoff(QUERY)).resolves.toEqual(HIT);
    expect(refusalLogLines(warn)).toEqual(["[wikidata] SPARQL 403"]);
  });

  test("a body that never finishes does not hang the attempt, and its stream is cancelled", async () => {
    const cancel = vi.fn();
    const hung = new Response(
      new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => {}), cancel }),
      { status: 403 },
    );
    const stub = scriptedFetch([hung, jsonResponse(HIT)]);

    const pending = runSparql(QUERY);
    await vi.advanceTimersByTimeAsync(2_000 + BACKOFF_MS);

    await expect(pending).resolves.toEqual(HIT);
    expect(stub.calls()).toBe(2);
    expect(refusalLogLines(warn)).toEqual(["[wikidata] SPARQL 403"]);
    expect(cancel).toHaveBeenCalled();
  });

  test("a response with no readable body stream falls back to text(), still capped", async () => {
    const double = new Response("unused", { status: 403 });
    Object.defineProperty(double, "body", { value: null });
    Object.defineProperty(double, "text", {
      value: async () => "Error: 403, Forbidden " + "x".repeat(50_000),
    });
    scriptedFetch([double, jsonResponse(HIT)]);

    await runWithBackoff(QUERY);

    const [line] = refusalLogLines(warn);
    expect(line).toMatch(/^\[wikidata\] SPARQL 403 :: Error: 403, Forbidden x+$/);
    expect(line.length).toBeLessThan(260);
  });

  test("the body read stops at the byte cap and cancels the stream", async () => {
    const cancel = vi.fn();
    let pulls = 0;
    const chunk = new TextEncoder().encode("Error: 429, Too many requests " + "y".repeat(1_000));
    const big = new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls += 1;
          controller.enqueue(chunk);
        },
        cancel,
      }),
      { status: 429 },
    );
    scriptedFetch([big, jsonResponse(HIT)]);

    await runWithBackoff(QUERY);

    expect(cancel).toHaveBeenCalled();
    // 8 KB at ~1 KB a chunk, plus the stream's own read-ahead; never unbounded.
    expect(pulls).toBeLessThan(20);
    expect(refusalLogLines(warn)[0]).toMatch(/^\[wikidata\] SPARQL 429 :: Error: 429, Too many requests y+$/);
  });

  test("a fast 403 whose body takes ~2 s to read is still retried in-call", async () => {
    const delayed = new ReadableStream<Uint8Array>({
      start(controller) {
        setTimeout(() => {
          controller.enqueue(new TextEncoder().encode("<p>Error: 429, Too many requests</p>"));
          controller.close();
        }, 1_900);
      },
    });
    // The response arrives at 4 s (fast), the body ends ~1.9 s later: 5.9 s in all.
    const stub = scriptedFetch([
      slow(4_000, new Response(delayed, { status: 403 })),
      jsonResponse(HIT),
    ]);
    const trace = newLookupTrace();

    const pending = runSparql(QUERY, trace);
    await vi.advanceTimersByTimeAsync(1_900 + BACKOFF_MS);

    await expect(pending).resolves.toEqual(HIT);
    expect(stub.calls()).toBe(2);
    expect(trace.transportFailed).toBe(false);
    expect(refusalLogLines(warn)[0]).toBe("[wikidata] SPARQL 403 :: Error: 429, Too many requests");
  });

  test("a 500 with a body logs only the status: its body is not read", async () => {
    const stub = scriptedFetch([refusal(500), refusal(500)]);

    await runWithBackoff(QUERY);

    expect(stub.calls()).toBe(2);
    expect(refusalLogLines(warn)).toEqual(["[wikidata] SPARQL 500", "[wikidata] SPARQL 500"]);
  });

  test("a 500's body stream is cancelled, though never read", async () => {
    const cancel = vi.fn();
    const make = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(new TextEncoder().encode("Error: 500 internal"));
          },
          cancel,
        }),
        { status: 500 },
      );
    scriptedFetch([make(), make()]);

    await runWithBackoff(QUERY);

    expect(cancel).toHaveBeenCalledTimes(2);
    expect(refusalLogLines(warn)).toEqual(["[wikidata] SPARQL 500", "[wikidata] SPARQL 500"]);
  });

  test("a 500 test double with no body or cancel does not throw", async () => {
    const double = new Response("unused", { status: 500 });
    Object.defineProperty(double, "body", { value: { cancel: 1 } });
    scriptedFetch([double, refusal(500)]);

    await expect(runWithBackoff(QUERY)).resolves.toBeDefined();
  });

  test("a 403 whose text has only a lower-case 'error:' and no Wikimedia line logs no detail and no name", async () => {
    const body = "<p>error: Vladislav Tretiak</p><p>Error: Vladislav Tretiak</p>";
    scriptedFetch([refusal(403, {}, body), refusal(403, {}, body)]);

    await runWithBackoff(QUERY);

    expect(refusalLogLines(warn)).toEqual(["[wikidata] SPARQL 403", "[wikidata] SPARQL 403"]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("Tretiak");
  });

  test("a 403 with no Error: line logs no detail, so a query echoed back never reaches the log", async () => {
    const echo =
      "<html><body><pre>SPARQL-QUERY: queryStr=SELECT ?p WHERE { ?p rdfs:label \"Vladislav Tretiak\"@en } " +
      "java.util.concurrent.TimeoutException</pre></body></html>";
    scriptedFetch([refusal(403, {}, echo), refusal(403, {}, echo)]);

    await runWithBackoff(QUERY);

    const lines = refusalLogLines(warn);
    expect(lines).toEqual(["[wikidata] SPARQL 403", "[wikidata] SPARQL 403"]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("Tretiak");
  });

  test("a Retry-After over 40 characters is truncated in the line", async () => {
    scriptedFetch([refusal(403, { "Retry-After": "1".repeat(60) })]);

    const pending = runSparql(QUERY);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS * 3);
    await pending;

    expect(refusalLogLines(warn)[0]).toMatch(/^\[wikidata\] SPARQL 403 retry-after=1{40} ::/);
  });
});

describe("sanitizeRefusalBody (NEO-926)", () => {
  const ERR = "Error: 429, Too many requests (620f469) at Mon, 21 Dec 2026 10:00:00 GMT";

  test.each([
    ["caps the detail at 200 characters", "Error: 429 " + "x".repeat(5_000), "Error: 429 " + "x".repeat(189)],
    [
      "drops everything from the client block",
      `<p>${ERR}</p> Sensitive client information IP address: 198.51.100.7`,
      ERR,
    ],
    [
      "drops the client block whatever its case",
      `<p>${ERR}</p> SENSITIVE CLIENT INFORMATION IP address: 198.51.100.7`,
      ERR,
    ],
    ["masks an IPv4 address and a :: IPv6 address", "Error: 403 denied for 198.51.100.7 and 2001:db8::1", "Error: 403 denied for [ip] and [ip]"],
    [
      "masks an eight-group IPv6 address",
      "Error: 403 denied for 2001:0db8:85a3:0000:0000:8a2e:0370:7334 today",
      "Error: 403 denied for [ip] today",
    ],
    ["keeps a 10:00:00 clock time", ERR, ERR],
    ["a body that is only style and script gives nothing", "<style>a { b: c }</style><script>var x = 1</script>", ""],
    ["a body with no Error: line gives nothing", "<p>Blocked</p> some other text", ""],
    ["a query echoed back gives nothing", "SPARQL-QUERY: queryStr=SELECT ?p WHERE { ?p rdfs:label \"Vladislav Tretiak\" }", ""],
  ])("%s", (_label, input, expected) => {
    expect(sanitizeRefusalBody(input)).toBe(expected);
  });

  test("control and format characters (ESC, NUL, U+202E, U+0085) are removed", () => {
    const out = sanitizeRefusalBody("Error: 429\u001b[31m,\u0000 too\u202e many\u0085 requests");
    expect(out).toBe("Error: 429 [31m, too many requests");
    expect(out).not.toMatch(/[\p{Cc}\p{Cf}]/u);
  });

  test("the 200-character cap never splits a surrogate pair", () => {
    // "Error: 429 " is 11 characters; 189 emoji follow, then more that are cut.
    const out = sanitizeRefusalBody("Error: 429 " + "\u{1F600}".repeat(300));
    expect(Array.from(out)).toHaveLength(200);
    expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
  });

  test.each([
    ["100 KB of '<'", "<".repeat(100_000)],
    ["112 KB of unclosed <style> openers", "<style>".repeat(16_000)],
    ["112 KB of unclosed <script> openers then an Error line", "<script>".repeat(14_000) + "Error: 429 x"],
  ])("%s is sanitised in well under 50 ms", (_label, input) => {
    const t0 = performance.now();
    sanitizeRefusalBody(input);
    expect(performance.now() - t0).toBeLessThan(50);
  });

  test("only the first 8 KB is read: an Error line past it is not found", () => {
    expect(sanitizeRefusalBody(" ".repeat(9_000) + "Error: 429 late")).toBe("");
  });
});

describe("a 403 or 429 that says when to come back is not asked again in-call (NEO-926)", () => {
  test.each([403, 429])("a %i with Retry-After: 120 → exactly one fetch, trace unavailable", async (status) => {
    const stub = scriptedFetch([refusal(status, { "Retry-After": "120" })]);
    const trace = newLookupTrace();

    const pending = runSparql(QUERY, trace);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS * 3);

    await expect(pending).resolves.toBeNull();
    expect(stub.calls()).toBe(1);
    expect(trace.transportFailed).toBe(true);
    expect(trace.unavailable).toBe(true);
    expect(trace.unavailableReason).toBe(`http_${status}`);
    expect(retryLines(warn)).toEqual([]);
  });

  test("an HTTP-date in the future counts as longer", async () => {
    const stub = scriptedFetch([
      refusal(429, { "Retry-After": new Date(Date.now() + 120_000).toUTCString() }),
    ]);
    const trace = newLookupTrace();

    const pending = runSparql(QUERY, trace);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS * 3);

    await expect(pending).resolves.toBeNull();
    expect(stub.calls()).toBe(1);
    expect(trace.unavailable).toBe(true);
  });

  test.each([
    ["a short delta (1 s)", "1"],
    ["a date already past", "Wed, 21 Oct 2015 07:28:00 GMT"],
    ["something unparseable", "soon"],
    ["an empty value", ""],
  ])("%s → the in-call retry still happens", async (_label, retryAfter) => {
    const stub = scriptedFetch([refusal(403, { "Retry-After": retryAfter }), jsonResponse(HIT)]);
    const trace = newLookupTrace();

    const result = await runWithBackoff(QUERY, trace);

    expect(result).toEqual(HIT);
    expect(stub.calls()).toBe(2);
    expect(trace.unavailable).toBe(false);
  });

  test("a 500 with Retry-After: 120 is unchanged: still retried in-call", async () => {
    const stub = scriptedFetch([refusal(500, { "Retry-After": "120" }), jsonResponse(HIT)]);

    await expect(runWithBackoff(QUERY)).resolves.toEqual(HIT);
    expect(stub.calls()).toBe(2);
  });
});
