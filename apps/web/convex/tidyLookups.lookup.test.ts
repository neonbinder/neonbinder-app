/**
 * NEO-694 — the lookup body behind a `tidyLookups` row (`runTidyLookup`, the
 * pool's work item, and `runNow`). Ports the NEO-645 `runTidyNameLookupImpl`
 * tests and the NEO-301 team-partial test to the row model.
 *
 * What is pinned:
 *   - a lookup that matched is `ready` with its enrichment; one that finished
 *     with no match (or in a sport with no Wikidata mapping) is `ready` with
 *     none; one that could not complete (a 400, a throw) is `error`;
 *   - an unreachable Wikidata writes nothing and throws retryably (the pool
 *     retries); a team's partial ESPN answer is written `ready` FIRST;
 *   - the work item returns at once for a row that is gone, no longer `queued`,
 *     or on a newer generation;
 *   - a failed WRITE is a non-retryable throw (a stub ctx: convex-test never
 *     loses an optimistic-concurrency race), and the backstop then settles it;
 *   - `runNow` claims the row first (once a minute, `queued` rows only), then runs
 *     the same body without the throw: an unavailable Wikidata is `error` at once.
 */

import { convexTest } from "convex-test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { isNonRetryableError } from "@convex-dev/workpool";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import {
  __setEmptySearchReaskBackoffForTests,
  runTidyLookupImpl,
  WIKIDATA_FETCH_TIMEOUT_MS,
  type TidyLookupCtx,
} from "./adapters/wikidata";
import { __resetEspnTeamListCache } from "./adapters/espn";
import { backstopTidyLookupImpl } from "./tidyLookups";
import { WikidataUnavailableError } from "../lib/errors/wikidata-unavailable";
import { cancelScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_tidy_lookup_run_admin", role: "admin" };
type T = ReturnType<typeof convexTest>;

beforeAll(() => __setEmptySearchReaskBackoffForTests(0));
afterAll(() => __setEmptySearchReaskBackoffForTests(undefined));

const live: T[] = [];
beforeEach(() => {
  // A fast failure is retried in-call after a real pause; a slow one is not.
  vi.useFakeTimers({ toFake: ["Date"] });
  __resetEspnTeamListCache();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const t of live.splice(0)) await cancelScheduled(t);
});

const MATCHED_QID = "Q123456";
const NATIONALS_QID = "Q1421";
const MLB_QID = "Q1163715";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const uri = (qid: string) => ({ type: "uri", value: `http://www.wikidata.org/entity/${qid}` });

const ESPN_NATIONALS = {
  sports: [
    {
      leagues: [
        {
          teams: [
            {
              team: {
                id: "20",
                displayName: "Washington Nationals",
                location: "Washington",
                color: "ab0003",
                alternateColor: "14225a",
              },
            },
          ],
        },
      ],
    },
  ],
};

/** The player search answers `qid` (or nothing); every other Wikidata query one empty binding. */
function stubPlayerFetch(qid: string | null): void {
  vi.stubGlobal(
    "fetch",
    (async (url: string | URL) => {
      const decoded = decodeURIComponent(String(url));
      if (decoded.includes("p:P54") || decoded.includes("wdt:P166")) {
        return jsonResponse({ results: { bindings: [{}] } });
      }
      return jsonResponse({ results: { bindings: qid ? [{ player: uri(qid) }] : [] } });
    }) as unknown as typeof fetch,
  );
}

/** Every request ends with this status, after the full timeout ceiling on the faked clock. */
function stubSlowFailure(status: number): void {
  vi.stubGlobal(
    "fetch",
    (async () => {
      vi.setSystemTime(Date.now() + WIKIDATA_FETCH_TIMEOUT_MS);
      return jsonResponse({}, status);
    }) as unknown as typeof fetch,
  );
}

/** Routes ESPN / Wikidata search. "timeout" is a TimeoutError after the full ceiling. */
function stubTeamFetch(espn: Response, search: Response | "timeout"): void {
  vi.stubGlobal(
    "fetch",
    (async (url: string | URL) => {
      const u = String(url);
      if (u.includes("site.web.api.espn.com")) return espn.clone();
      if (u.includes("query.wikidata.org")) {
        if (search === "timeout") {
          vi.setSystemTime(Date.now() + WIKIDATA_FETCH_TIMEOUT_MS);
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        }
        return search.clone();
      }
      throw new Error(`unexpected fetch: ${u}`);
    }) as unknown as typeof fetch,
  );
}

const MAPPED = {
  skuCode: "BB",
  league: "MLB",
  espn: { path: "baseball/mlb", leagueName: "Major League Baseball" },
  wikidata: { sportQid: "Q5369", hallOfFameQid: "Q1194380" },
};

async function seedRow(
  kind: "player" | "team",
  opts: { sportConfig?: Record<string, unknown> | null; row?: Record<string, unknown> } = {},
) {
  const t = convexTest(schema, modules);
  live.push(t);
  const ids = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      ...(opts.sportConfig === null ? {} : { sportConfig: (opts.sportConfig ?? MAPPED) as never }),
      lastUpdated: 1,
    });
    const leafId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      parentId: sportId,
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    const rowId = await ctx.db.insert("tidyLookups", {
      leafId,
      kind,
      nameKey: kind === "player" ? "quinn rookie" : "washington nationals",
      name: kind === "player" ? "Quinn Rookie" : "Washington Nationals",
      sportId,
      status: "queued",
      gen: 2,
      expiresAt: Date.now() + 60_000,
      ...(opts.row ?? {}),
    } as never);
    return { sportId, leafId, rowId };
  });
  return { t, ...ids };
}
type Seeded = Awaited<ReturnType<typeof seedRow>>;
const getRow = (s: Seeded) => s.t.run((ctx) => ctx.db.get(s.rowId));
const attempt = (s: Seeded, gen = 2) =>
  s.t.action(internal.adapters.wikidata.runTidyLookup, { rowId: s.rowId, gen }).then(
    () => "resolved" as const,
    (error: unknown) => error,
  );

describe("a player lookup", () => {
  test("that matched is `ready` with its enrichment", async () => {
    stubPlayerFetch(MATCHED_QID);
    const s = await seedRow("player");
    expect(await attempt(s)).toBe("resolved");
    const row = (await getRow(s))!;
    expect(row.status).toBe("ready");
    expect(row.enrichment).toMatchObject({ wikidataId: MATCHED_QID });
    expect(row.gen).toBe(2);
  });

  test("that finished with no Wikidata match is `ready` with no enrichment", async () => {
    stubPlayerFetch(null);
    const s = await seedRow("player");
    await attempt(s);
    const row = (await getRow(s))!;
    expect(row.status).toBe("ready");
    expect(row.enrichment).toBeUndefined();
  });

  test("in a sport with no Wikidata mapping is `ready` with no enrichment, and asks nothing", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const s = await seedRow("player", { sportConfig: null });
    await attempt(s);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await getRow(s))!.status).toBe("ready");
  });

  test("that the endpoint refused (a 400) is `error`: it did not finish", async () => {
    vi.stubGlobal("fetch", (async () => jsonResponse({}, 400)) as unknown as typeof fetch);
    const s = await seedRow("player");
    expect(await attempt(s)).toBe("resolved");
    const row = (await getRow(s))!;
    expect(row.status).toBe("error");
    expect(row.enrichment).toBeUndefined();
  });

  test.each([500, 429, 403])(
    "that found Wikidata unavailable (a %i) writes nothing, stays queued and throws retryably",
    async (status) => {
      stubSlowFailure(status);
      const s = await seedRow("player");
      const outcome = await attempt(s);
      expect(String(outcome)).toContain("wikidata_unavailable kind=player");
      expect(isNonRetryableError(outcome)).toBe(false);
      const row = (await getRow(s))!;
      expect(row.status).toBe("queued");
      expect(row.enrichment).toBeUndefined();
    },
  );
});

describe("a team lookup that found Wikidata unavailable but had ESPN's answer", () => {
  test("writes the ESPN partial `ready` FIRST, and still throws retryable", async () => {
    stubTeamFetch(jsonResponse(ESPN_NATIONALS), "timeout");
    const s = await seedRow("team");
    const outcome = await attempt(s);
    const row = (await getRow(s))!;
    expect(row.status).toBe("ready");
    expect(row.enrichment).toMatchObject({
      league: "Major League Baseball",
      location: "Washington",
      espnId: "20",
    });
    expect(row.enrichment?.colors?.primary).toBeTruthy();
    expect(row.enrichment?.wikidataId).toBeUndefined();
    expect(outcome).toBeInstanceOf(Error);
    expect(String(outcome)).toContain("wikidata_unavailable kind=team reason=timeout");
    expect(isNonRetryableError(outcome)).toBe(false);
  });

  test("the pool's retry returns at once (the row is no longer queued) and the backstop leaves it ready", async () => {
    stubTeamFetch(jsonResponse(ESPN_NATIONALS), "timeout");
    const s = await seedRow("team");
    await attempt(s);
    const partial = (await getRow(s))!.enrichment;
    // The retry would reach Wikidata this time; it is never asked.
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(await attempt(s)).toBe("resolved");
    expect(fetchSpy).not.toHaveBeenCalled();
    await s.t.run((ctx) =>
      backstopTidyLookupImpl(ctx, { rowId: s.rowId, gen: 2 }, { kind: "success" }),
    );
    const row = (await getRow(s))!;
    expect(row.status).toBe("ready");
    expect(row.enrichment).toEqual(partial);
  });

  test("that finished with no match is `ready` with no enrichment", async () => {
    stubTeamFetch(jsonResponse({ sports: [] }), jsonResponse({ results: { bindings: [] } }));
    const s = await seedRow("team");
    await attempt(s);
    const row = (await getRow(s))!;
    expect(row.status).toBe("ready");
    expect(row.enrichment).toBeUndefined();
  });
});

describe("the work item's early returns", () => {
  test("a newer generation writes nothing and asks nothing", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const s = await seedRow("player");
    expect(await attempt(s, 1)).toBe("resolved");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await getRow(s))!.status).toBe("queued");
  });

  test("a row that is no longer queued is left alone", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const s = await seedRow("player", { row: { status: "error" } });
    expect(await attempt(s)).toBe("resolved");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await getRow(s))!.status).toBe("error");
  });

  test("a row that is gone returns", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const s = await seedRow("player");
    await s.t.run((ctx) => ctx.db.delete(s.rowId));
    expect(await attempt(s)).toBe("resolved");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("a result for a generation the row moved past while the lookup was in flight is dropped at the write", async () => {
    const s = await seedRow("player");
    // A retry lands (gen 2 -> 3) while the search is being asked.
    vi.stubGlobal(
      "fetch",
      (async () => {
        await s.t.run((ctx) => ctx.db.patch(s.rowId, { gen: 3 }));
        return jsonResponse({ results: { bindings: [{ player: uri(MATCHED_QID) }] } });
      }) as unknown as typeof fetch,
    );
    expect(await attempt(s)).toBe("resolved");
    const row = (await getRow(s))!;
    expect(row).toMatchObject({ status: "queued", gen: 3 });
    expect(row.enrichment).toBeUndefined();
  });
});

describe("a failed write", () => {
  const ROW_ID = "tidy_lookup_1" as unknown as Id<"tidyLookups">;
  const SPORT_ID = "sport_1" as unknown as Id<"selectorOptions">;

  function stubCtx(writeFails: boolean) {
    const writes: unknown[] = [];
    const ctx = {
      runQuery: async (ref: FunctionReference<"query">) => {
        switch (getFunctionName(ref)) {
          case getFunctionName(internal.tidyLookups.getForLookup):
            return { kind: "player", name: "Quinn Rookie", sportId: SPORT_ID, status: "queued", gen: 2 };
          case getFunctionName(internal.selectorOptions.getSportEnrichmentContext):
            return { label: "Baseball", wikidata: { sportQid: "Q5369" } };
          default:
            throw new Error(`unexpected query: ${getFunctionName(ref)}`);
        }
      },
      runMutation: async (ref: FunctionReference<"mutation">, args: unknown) => {
        if (getFunctionName(ref) !== getFunctionName(internal.tidyLookups.applyResult)) {
          throw new Error(`unexpected mutation: ${getFunctionName(ref)}`);
        }
        if (writeFails) throw new Error("boom");
        writes.push(args);
        return null;
      },
    } as unknown as TidyLookupCtx;
    return { ctx, writes };
  }

  test("is a NON-retryable throw (the backstop settles it), never a second write", async () => {
    stubPlayerFetch(MATCHED_QID);
    const { ctx } = stubCtx(true);
    const outcome = await runTidyLookupImpl(ctx, { rowId: ROW_ID, gen: 2 }, {
      occRetry: { sleep: async () => {} },
    }).then(
      () => "resolved" as const,
      (error: unknown) => error,
    );
    expect(isNonRetryableError(outcome)).toBe(true);
  });

  test("a good write is handed the generation it was asked under", async () => {
    stubPlayerFetch(MATCHED_QID);
    const { ctx, writes } = stubCtx(false);
    await runTidyLookupImpl(ctx, { rowId: ROW_ID, gen: 2 });
    expect(writes).toEqual([
      { rowId: ROW_ID, gen: 2, status: "ready", enrichment: expect.objectContaining({ wikidataId: MATCHED_QID }) },
    ]);
  });

  test("a lookup that throws is logged by error name and scrubbed message, never the raw error or a URL", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, writes } = stubCtx(false);
    const failing = {
      ...ctx,
      runQuery: async (ref: FunctionReference<"query">, args: unknown) => {
        if (getFunctionName(ref) === getFunctionName(internal.selectorOptions.getSportEnrichmentContext)) {
          throw new TypeError("fetch failed for https://query.wikidata.org/sparql?query=SECRET_Q&format=json");
        }
        return (ctx as unknown as { runQuery: (r: unknown, a: unknown) => unknown }).runQuery(ref, args);
      },
    } as unknown as TidyLookupCtx;
    await runTidyLookupImpl(failing, { rowId: ROW_ID, gen: 2 });
    expect(writes).toEqual([{ rowId: ROW_ID, gen: 2, status: "error" }]);
    const logged = errorSpy.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
    expect(logged).toContain("TypeError");
    expect(logged).toContain("tidy_lookup_failed");
    expect(logged).not.toContain("query.wikidata.org");
    expect(logged).not.toContain("SECRET_Q");
    // A string, not an error object: nothing with a stack or a cause reaches the log.
    expect(errorSpy.mock.calls.every((c) => c.every((a) => typeof a === "string"))).toBe(true);
  });

  test("an unavailable Wikidata throws WikidataUnavailableError before any write", async () => {
    stubSlowFailure(503);
    const { ctx, writes } = stubCtx(false);
    const outcome = await runTidyLookupImpl(ctx, { rowId: ROW_ID, gen: 2 }).then(
      () => "resolved" as const,
      (error: unknown) => error,
    );
    expect(outcome).toBeInstanceOf(WikidataUnavailableError);
    expect(writes).toEqual([]);
  });
});

describe("runNow", () => {
  test("lands a good answer on the row, like the pool item", async () => {
    stubPlayerFetch(MATCHED_QID);
    const s = await seedRow("player");
    await s.t.withIdentity(ADMIN).action(api.tidyLookups.runNow, { rowId: s.rowId });
    const row = (await getRow(s))!;
    expect(row.status).toBe("ready");
    expect(row.enrichment).toMatchObject({ wikidataId: MATCHED_QID });
  });

  test("writes `error` at once when Wikidata is unavailable (one try, main's behaviour), and does not throw", async () => {
    stubSlowFailure(503);
    const s = await seedRow("player");
    await expect(
      s.t.withIdentity(ADMIN).action(api.tidyLookups.runNow, { rowId: s.rowId }),
    ).resolves.toBeNull();
    const row = (await getRow(s))!;
    expect(row.status).toBe("error");
    expect(row.gen).toBe(2);
    expect(row.enrichment).toBeUndefined();
    // The pool item then finds the row settled and does nothing.
    stubPlayerFetch(MATCHED_QID);
    expect(await attempt(s)).toBe("resolved");
    expect((await getRow(s))!.status).toBe("error");
  });

  test("a team's ESPN half is still written `ready` when Wikidata is unavailable", async () => {
    stubTeamFetch(jsonResponse(ESPN_NATIONALS), "timeout");
    const s = await seedRow("team");
    await s.t.withIdentity(ADMIN).action(api.tidyLookups.runNow, { rowId: s.rowId });
    const row = (await getRow(s))!;
    expect(row.status).toBe("ready");
    expect(row.enrichment).toBeDefined();
  });

  test("claims the row: a second runNow inside a minute does no lookup, a later one may", async () => {
    const fetchSpy = vi.fn(async () => jsonResponse({ results: { bindings: [] } }));
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch);
    const s = await seedRow("player");
    const run = () => s.t.withIdentity(ADMIN).action(api.tidyLookups.runNow, { rowId: s.rowId });
    // Take the claim by hand, so the row stays `queued` under a fresh stamp.
    const claim = await s.t.mutation(internal.tidyLookups.claimRunNow, { rowId: s.rowId });
    expect(claim).toEqual({ gen: 2 });
    const stamped = (await getRow(s))!;
    expect(stamped.runNowAt).toBeDefined();
    await run();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await getRow(s))!.status).toBe("queued");
    vi.setSystemTime(Date.now() + 60_001);
    await run();
    expect(fetchSpy).toHaveBeenCalled();
    expect((await getRow(s))!.status).toBe("ready");
  });

  test("refuses a row that is not `queued`, without a lookup", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const s = await seedRow("player", { row: { status: "ready" } });
    await s.t.withIdentity(ADMIN).action(api.tidyLookups.runNow, { rowId: s.rowId });
    expect(await s.t.mutation(internal.tidyLookups.claimRunNow, { rowId: s.rowId })).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await getRow(s))!.runNowAt).toBeUndefined();
  });

  test("a claim refreshes the row's expiry", async () => {
    const s = await seedRow("player", { row: { expiresAt: Date.now() + 1000 } });
    await s.t.mutation(internal.tidyLookups.claimRunNow, { rowId: s.rowId });
    expect((await getRow(s))!.expiresAt).toBeGreaterThan(Date.now() + 60 * 60 * 1000);
  });

  test("a row that is gone is a no-op", async () => {
    const s = await seedRow("player");
    await s.t.run((ctx) => ctx.db.delete(s.rowId));
    await expect(
      s.t.withIdentity(ADMIN).action(api.tidyLookups.runNow, { rowId: s.rowId }),
    ).resolves.toBeNull();
  });
});
