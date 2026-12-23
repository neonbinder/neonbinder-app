/**
 * NEO-681 — the Set Up fetch cache at the BSC request seam, through the REAL
 * adapter with `fetch` stubbed: one network request per key across the
 * checklist fetch, the parallel build and the Base probe, and no change at all
 * without a Set Up run.
 *
 * Jason: "We need to ensure as we build this wizard we fetch from BSC exactly
 * once."
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { teamRowFields } from "./lib/teamRow";
import { insertTestCard, testCardSport } from "../lib/testing/card-row";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo681_seam",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo681_seam",
  name: "Admin",
  role: "admin",
};
const SENTINEL = 1_700_000_000_000;

/** Credentials are not under test: hand the adapter a token. */
vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  const getSiteToken = internalAction({
    args: { site: v.string() },
    returns: v.any(),
    handler: async () => ({ token: "test-bsc-token" }),
  });
  return {
    ...actual,
    getSiteToken,
    siteTokenForCurrentUser: (ctx: unknown, site: string) =>
      (
        getSiteToken as unknown as {
          _handler: (c: unknown, a: { site: string }) => unknown;
        }
      )._handler(ctx, { site }),
    authenticateBsc: internalAction({
      args: { userId: v.optional(v.string()), tokenRefused: v.optional(v.boolean()) },
      returns: v.any(),
      handler: async () => ({ success: true }),
    }),
  };
});
await import("./credentials");

type T = ReturnType<typeof convexTest>;
type Filters = Record<string, string[]>;

/** The network, as the adapter sees it. */
const wire = {
  checklist: [] as Filters[],
  filters: [] as Filters[],
  /** Status the next checklist requests answer (each consumed in order). */
  checklistStatus: [] as number[],
};

beforeEach(() => {
  wire.checklist = [];
  wire.filters = [];
  wire.checklistStatus = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    const text = String(url);
    const body = JSON.parse(String(init?.body ?? "{}")) as { filters?: Filters };
    const ok = (payload: unknown) =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    if (text.includes("/search/bulk-upload/results")) {
      wire.checklist.push(body.filters ?? {});
      const status = wire.checklistStatus.shift();
      if (status && status !== 200) return new Response("boom", { status });
      const slug = body.filters?.variantName?.[0] ?? body.filters?.setName?.[0] ?? "none";
      return ok(
        [1, 2, 3].map((n) => ({
          id: `${slug}-${n}`,
          cardNo: String(n),
          players: `Player ${n}`,
          setName: "bowman",
          playerAttribute: n === 3 ? "RC" : "",
        })),
      );
    }
    if (text.includes("/search/bulk-upload/filters")) {
      wire.filters.push(body.filters ?? {});
      return ok({
        aggregations: {
          variantName: [
            { label: "Anime", slug: "anime", count: 4 },
            { label: "Chrome", slug: "chrome", count: 2 },
            { label: "Empty", slug: "empty", count: 0 },
          ],
        },
      });
    }
    return ok([]);
  }) as unknown as typeof fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SCOPE: Filters = {
  sport: ["baseball"],
  year: ["2024"],
  setName: ["bowman"],
  variant: ["insert"],
};

async function seedSetWithRun(t: T, withRun = true) {
  return t.run(async (ctx) => {
    const set = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Bowman",
      platformData: { bsc: { b0: "bowman" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    if (withRun) {
      await ctx.db.insert("setUpRuns", {
        setId: set,
        startedByUserId: ADMIN.subject,
        startedAt: Date.now(),
        lastActivityAt: Date.now(),
      });
    }
    return set;
  });
}

const fetchChecklist = (
  t: T,
  facetFilters: Filters,
  cacheSetId?: Id<"selectorOptions">,
) =>
  t.withIdentity(ADMIN).action(api.adapters.buysportscards.fetchBscChecklist, {
    parentFilters: {},
    facetFilters,
    sourceFacet: "variantName",
    ...(cacheSetId ? { cacheSetId } : {}),
  });

const cacheHeaders = (t: T) =>
  t.run(async (ctx) => ctx.db.query("marketplaceFetchCache").collect());

describe("fetchBscChecklist with a Set Up run", () => {
  test("the same request twice is one network request, and the replay is the same answer", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    const filters = { ...SCOPE, variantName: ["anime"] };

    const first = await fetchChecklist(t, filters, set);
    const second = await fetchChecklist(t, filters, set);

    expect(wire.checklist).toHaveLength(1);
    expect(first.success).toBe(true);
    expect(first.cards).toHaveLength(3);
    expect(second).toEqual({ ...first, slowestPageMs: 0 });
    const [header] = await cacheHeaders(t);
    expect(header).toMatchObject({
      status: "ok",
      side: "bsc",
      kind: "checklist",
      rowCount: 3,
      nonVariationCount: 3, // none of the three is a variation
    });
  });

  test("the answer is the live answer: a cached replay equals a run-less fetch of the same rows", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    const noRun = await seedSetWithRun(t, false);
    const filters = { ...SCOPE, variantName: ["anime"] };

    const live = await fetchChecklist(t, filters, noRun);
    await fetchChecklist(t, filters, set);
    const replay = await fetchChecklist(t, filters, set);

    expect(replay.cards).toEqual(live.cards);
    expect(replay.message).toBe(live.message);
    expect(replay.pages).toBe(live.pages);
  });

  test("a different request is a different entry", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    await fetchChecklist(t, { ...SCOPE, variantName: ["anime"] }, set);
    await fetchChecklist(t, { ...SCOPE, variantName: ["chrome"] }, set);
    await fetchChecklist(t, { ...SCOPE, variantName: ["anime"], variant: ["parallel"] }, set);
    expect(wire.checklist).toHaveLength(3);
    expect(await cacheHeaders(t)).toHaveLength(3);
  });

  test("a fan-out over two source sets shares its requests with each set fetched alone, in any order", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    await fetchChecklist(t, { ...SCOPE, setName: ["series-1", "series-2"] }, set);
    expect(wire.checklist).toHaveLength(2);

    await fetchChecklist(t, { ...SCOPE, setName: ["series-1"] }, set);
    await fetchChecklist(t, { ...SCOPE, setName: ["series-2", "series-1"] }, set);
    expect(wire.checklist).toHaveLength(2);
  });

  test("a failed request is not kept as an answer: Retry asks again, once, and the next call is served", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    const filters = { ...SCOPE, variantName: ["anime"] };
    // NEO-936: both the send and its one server-error retry.
    wire.checklistStatus = [500, 500];

    const failed = await fetchChecklist(t, filters, set);
    expect(failed.success).toBe(false);
    expect(failed.failure?.kind).toBe("http_error");
    expect(await cacheHeaders(t)).toMatchObject([{ status: "failed", failureKind: "http_error" }]);

    const retried = await fetchChecklist(t, filters, set);
    expect(retried.success).toBe(true);
    expect(wire.checklist).toHaveLength(3);
    expect(await cacheHeaders(t)).toMatchObject([{ status: "ok", generation: 2 }]);

    await fetchChecklist(t, filters, set);
    expect(wire.checklist).toHaveLength(3);
  });

  test("a request another attempt is fetching is waited for, then fetched live when the wait runs out, and the header is left to its owner", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    const filters = { ...SCOPE, variantName: ["anime"] };
    await fetchChecklist(t, filters, set);
    // Turn the kept answer into an attempt in flight.
    await t.run(async (ctx) => {
      const [header] = await ctx.db.query("marketplaceFetchCache").collect();
      await ctx.db.patch(header._id, { status: "fetching", attemptStartedAt: Date.now() });
    });

    // The ask waits for the owner (bounded), then fetches live. Only the wait's
    // own timer is faked, and the loop below runs it out.
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      let done = false;
      const pending = fetchChecklist(t, filters, set).finally(() => {
        done = true;
      });
      for (let i = 0; i < 400 && !done; i++) {
        await vi.advanceTimersByTimeAsync(2_000);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      const result = await pending;
      expect(result.success).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    expect(wire.checklist).toHaveLength(2);
    expect(await cacheHeaders(t)).toMatchObject([{ status: "fetching", generation: 1 }]);
  });

  test("the probe shares entries with the fetch", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    const filters = { ...SCOPE, variantName: ["anime"] };

    const probed = await t.withIdentity(ADMIN).action(internal.adapters.buysportscards.probeBscChecklistBatch, {
      requests: [{ id: "anime", facetFilters: filters }],
      cacheSetId: set,
    });
    expect(probed).toMatchObject([{ id: "anime", status: "ok" }]);
    expect(wire.checklist).toHaveLength(1);

    await fetchChecklist(t, filters, set);
    expect(wire.checklist).toHaveLength(1);
    const again = await t.withIdentity(ADMIN).action(internal.adapters.buysportscards.probeBscChecklistBatch, {
      requests: [{ id: "anime", facetFilters: filters }],
      cacheSetId: set,
    });
    expect(again).toEqual(probed);
    expect(wire.checklist).toHaveLength(1);
  });
});

describe("no Set Up run: nothing changes", () => {
  test("a set with no run, a call with no cacheSetId and a row that is not a set each ask BSC every time and write nothing", async () => {
    const t = convexTest(schema, modules);
    const noRun = await seedSetWithRun(t, false);
    const withRun = await seedSetWithRun(t);
    const year = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "year",
        value: "2024",
        platformData: {},
        children: [],
        lastUpdated: SENTINEL,
      }),
    );
    const filters = { ...SCOPE, variantName: ["anime"] };

    await fetchChecklist(t, filters, noRun);
    await fetchChecklist(t, filters, noRun);
    await fetchChecklist(t, filters);
    await fetchChecklist(t, filters);
    await fetchChecklist(t, filters, year);
    await fetchChecklist(t, filters, year);
    expect(wire.checklist).toHaveLength(6);
    expect(await cacheHeaders(t)).toHaveLength(0);
    void withRun;
  });

  test("an under-scoped request is still refused before any cache or network", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    const result = await fetchChecklist(t, { sport: ["baseball"] }, set);
    expect(result.success).toBe(false);
    expect(result.failure?.kind).toBe("refused");
    expect(wire.checklist).toHaveLength(0);
    expect(await cacheHeaders(t)).toHaveLength(0);
  });
});

describe("fetchBscSelectorOptions", () => {
  const optionArgs = {
    level: "insert",
    parentFilters: {},
    platformFilters: {
      sport: ["baseball"],
      year: ["2024"],
      setName: ["bowman"],
      variantType: ["insert"],
    },
  };
  const options = (t: T, cacheSetId?: Id<"selectorOptions">, level = "insert") =>
    t.withIdentity(ADMIN).action(api.adapters.buysportscards.fetchBscSelectorOptions, {
      ...optionArgs,
      level,
      ...(cacheSetId ? { cacheSetId } : {}),
    });

  test("with a run the list is asked for once; without, every time", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    const first = await options(t, set);
    const second = await options(t, set);
    expect(wire.filters).toHaveLength(1);
    expect(second).toEqual(first);
    expect(first.options).toEqual([
      { value: "Anime", platformValue: "anime" },
      { value: "Chrome", platformValue: "chrome" },
    ]);
    expect(await cacheHeaders(t)).toMatchObject([{ kind: "options", status: "ok", rowCount: 2 }]);

    await options(t);
    await options(t);
    expect(wire.filters).toHaveLength(3);
  });

  test("a different level or scope is a different entry", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    await options(t, set);
    await t.withIdentity(ADMIN).action(api.adapters.buysportscards.fetchBscSelectorOptions, {
      ...optionArgs,
      platformFilters: { ...optionArgs.platformFilters, variantType: ["parallel"] },
      cacheSetId: set,
    });
    expect(wire.filters).toHaveLength(2);
  });

  test("a failed list is not kept", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    // A level BSC does not serve fails without a request and is never cached.
    const refused = await options(t, set, "parallel");
    expect(refused.success).toBe(false);
    expect(await cacheHeaders(t)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Fetch + build + probe share one request, through the production callers
// ---------------------------------------------------------------------------

async function neutralTeam(ctx: Pick<MutationCtx, "db">, rowId: Id<"selectorOptions">) {
  const sportId = await testCardSport(ctx, rowId);
  return ctx.db.insert("teams", {
    ...teamRowFields({ location: "Neutral", name: "Neutrals" }),
    sportId,
    lastUpdated: SENTINEL,
  });
}

describe("fetchCardChecklist, buildParallelChecklist and the probe on one set", () => {
  async function seedTree(t: T) {
    return t.run(async (ctx) => {
      const mk = async (
        level: Doc<"selectorOptions">["level"],
        value: string,
        parentId: Id<"selectorOptions"> | undefined,
        platformData: Doc<"selectorOptions">["platformData"],
        platformFacets?: Doc<"selectorOptions">["platformFacets"],
      ) => {
        const id = await ctx.db.insert("selectorOptions", {
          level,
          value,
          ...(parentId ? { parentId } : {}),
          platformData,
          ...(platformFacets ? { platformFacets } : {}),
          children: [],
          lastUpdated: SENTINEL,
        });
        if (parentId) {
          const parent = (await ctx.db.get(parentId))!;
          await ctx.db.patch(parentId, { children: [...parent.children, id] });
        }
        return id;
      };
      const sport = await mk("sport", "Baseball", undefined, { bsc: { b0: "baseball" } });
      const year = await mk("year", "2024", sport, { bsc: { b0: "2024" } });
      const set = await mk("setName", "Bowman", year, { bsc: { b0: "bowman" } });
      const base = await mk("variantType", "Base", set, { bsc: { b0: "base" } }, { bsc: { b0: "variant" } });
      const insertType = await mk("variantType", "Insert", set, { bsc: { b0: "insert" } }, { bsc: { b0: "variant" } });
      const anime = await mk("insert", "Anime", insertType, { bsc: { b0: "anime" } });
      const kanji = await mk("parallel", "Anime Kanji", anime, { bsc: { b0: "anime-kanji" } }, { bsc: { b0: "variantName" } });
      await insertTestCard(ctx, {
        selectorOptionId: anime,
        platformData: {},
        teamOnCardIds: [await neutralTeam(ctx, anime)],
        cardNumber: "1",
        cardName: "Ken Griffey Jr.",
        sortOrder: 0,
        lastUpdated: SENTINEL,
      });
      await ctx.db.insert("setUpRuns", {
        setId: set,
        startedByUserId: ADMIN.subject,
        startedAt: Date.now(),
        lastActivityAt: Date.now(),
      });
      return { set, base, anime, kanji };
    });
  }

  test("with a run: fetch, build and probe of one parallel send ONE request; a different row sends its own", async () => {
    const t = convexTest(schema, modules);
    const { set, base, kanji } = await seedTree(t);
    const as = t.withIdentity(ADMIN);

    // The build first: it asks BSC for the parallel's own cards. (A fetch's
    // candidates would put the row under review and hold the build.)
    const built = await as.action(api.parallelChecklistBuild.buildParallelChecklist, {
      parallelId: kanji,
    });
    expect(built.sidesFetched).toEqual(["bsc"]);
    expect(wire.checklist).toHaveLength(1);
    await as.action(api.selectorOptions.fetchCardChecklist, { selectorOptionId: kanji });
    expect(wire.checklist).toHaveLength(1);

    const probeFilters = wire.checklist[0];
    await as.action(internal.adapters.buysportscards.probeBscChecklistBatch, {
      requests: [{ id: "kanji", facetFilters: probeFilters }],
      cacheSetId: set,
    });
    expect(wire.checklist).toHaveLength(1);

    await as.action(api.selectorOptions.fetchCardChecklist, { selectorOptionId: base });
    expect(wire.checklist).toHaveLength(2);
    await as.action(api.selectorOptions.fetchCardChecklist, { selectorOptionId: base });
    expect(wire.checklist).toHaveLength(2);
  });

  test("without a run: every call asks BSC, exactly as before", async () => {
    const t = convexTest(schema, modules);
    const { set, kanji } = await seedTree(t);
    await t.run(async (ctx) => {
      const run = await ctx.db.query("setUpRuns").first();
      await ctx.db.delete(run!._id);
    });
    const as = t.withIdentity(ADMIN);

    const built = await as.action(api.parallelChecklistBuild.buildParallelChecklist, {
      parallelId: kanji,
    });
    expect(built.sidesFetched).toEqual(["bsc"]);
    await as.action(api.selectorOptions.fetchCardChecklist, { selectorOptionId: kanji });
    await as.action(api.selectorOptions.fetchCardChecklist, { selectorOptionId: kanji });
    expect(wire.checklist).toHaveLength(3);
    expect(await cacheHeaders(t)).toHaveLength(0);
    void set;
  });
});
