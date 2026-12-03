/**
 * NEO-681 (risk R1) — the key the Set Up Fetch step computes for a line is the
 * key the checklist fetch and the parallel build send.
 *
 * The wizard fetches every line BEFORE any NB row exists for it, then the build
 * runs through `fetchCardChecklist` / `buildParallelChecklist` on the rows the
 * Reconcile and Group steps stored. The cache serves a build only if both
 * sides turn into the same request. A mismatch is a silent second BSC request
 * (or, worse, a cache hit for another request).
 *
 * The rows here are made by the production writers, not seeded by hand:
 * `storeReconciledOptions` for the insert-level lines (an Insert type's and a
 * Parallel type's) and `applyParallelGroupings` for the grouping. The request
 * is read off the wire: the real adapter runs with `fetch` stubbed, so what is
 * compared is the body BSC would receive, keyed by `fetchCacheKey`.
 *
 * Kinds: Base, insert, base parallel (a Parallel type's row), insert parallel
 * after grouping (the promotion), and a promoted parallel regrouped to a
 * different insert.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { bscLineFilters } from "./lib/bscChecklistRequests";
import { fetchCacheKey } from "./lib/fetchCacheKey";
import { teamRowFields } from "./lib/teamRow";
import { insertTestCard, testCardSport } from "../lib/testing/card-row";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo681_r1",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo681_r1",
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
type Id_ = Id<"selectorOptions">;
type Sent = Record<string, string[]>;

/** Every checklist request BSC would receive, in order. */
const sent: Sent[] = [];

beforeEach(() => {
  sent.length = 0;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("/search/bulk-upload/results")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { filters?: Sent };
      sent.push(body.filters ?? {});
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const keyOf = (filters: Sent) => fetchCacheKey("bsc", "checklist", "deployment", filters);

async function insertRow(
  t: T,
  fields: Partial<Doc<"selectorOptions">> & {
    level: Doc<"selectorOptions">["level"];
    value: string;
  },
): Promise<Id_> {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("selectorOptions", {
      platformData: {},
      children: [],
      lastUpdated: SENTINEL,
      ...fields,
    } as Omit<Doc<"selectorOptions">, "_id" | "_creationTime">);
    if (fields.parentId) {
      const parent = await ctx.db.get(fields.parentId);
      await ctx.db.patch(fields.parentId, {
        children: [...(parent?.children ?? []), id],
      });
    }
    return id;
  });
}

/** sport > year > set, then Base / Insert / Parallel variant types as the variant-type sync writes them. */
async function seedSet(t: T) {
  const sport = await insertRow(t, {
    level: "sport",
    value: "Baseball",
    platformData: { bsc: { b0: "baseball" } },
  });
  const year = await insertRow(t, {
    level: "year",
    value: "2024",
    parentId: sport,
    platformData: { bsc: { b0: "2024" } },
  });
  const set = await insertRow(t, {
    level: "setName",
    value: "Bowman",
    parentId: year,
    platformData: { bsc: { b0: "bowman" } },
  });
  const variantType = (value: string, bscId: string) =>
    insertRow(t, {
      level: "variantType",
      value,
      parentId: set,
      platformData: { bsc: { b0: bscId } },
      platformFacets: { bsc: { b0: "variant" } },
    });
  return {
    set,
    base: await variantType("Base", "base"),
    insertType: await variantType("Insert", "insert"),
    parallelType: await variantType("Parallel", "parallel"),
  };
}

async function store(
  t: T,
  parentId: Id_,
  lines: Array<{ value: string; bsc: string }>,
  bscAxisFrom?: Id_,
) {
  const res = await t
    .withIdentity(ADMIN)
    .mutation(api.setReconciliation.storeReconciledOptions, {
      level: "insert",
      parentId,
      ...(bscAxisFrom ? { bscAxisFrom } : {}),
      reconciledItems: lines.map((l) => ({
        value: l.value,
        platformData: { bsc: l.bsc },
        metadata: undefined,
      })),
    });
  expect(res.success).toBe(true);
  expect(res.hasMore).toBe(false);
  const rows = await t.run(async (ctx) =>
    ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) => q.eq("level", "insert").eq("parentId", parentId))
      .collect(),
  );
  const idOf = (value: string): Id_ => {
    const row = rows.find((r) => r.value === value);
    if (!row) throw new Error(`stored row ${value} missing`);
    return row._id;
  };
  return idOf;
}

async function group(
  t: T,
  variantTypeId: Id_,
  promotions: Array<{ insertId: Id_; targetInsertId: Id_ }>,
) {
  await t.withIdentity(ADMIN).mutation(api.selectorOptions.applyParallelGroupings, {
    variantTypeId,
    promotions,
    demotions: [],
  });
}

/** Root-to-row chain, as the fetch builds it. */
async function chainTo(t: T, id: Id_): Promise<Array<Doc<"selectorOptions">>> {
  return t.run(async (ctx) => {
    const chain: Array<Doc<"selectorOptions">> = [];
    let cursor: Id_ | undefined = id;
    while (cursor) {
      const row: Doc<"selectorOptions"> | null = await ctx.db.get(cursor);
      if (!row) break;
      chain.unshift(row);
      cursor = row.parentId;
    }
    return chain;
  });
}

/** What the Fetch step computes for a line: the variant type's chain plus the line's id. */
async function fetchStepKey(t: T, variantTypeId: Id_, platformValue?: string) {
  const chain = await chainTo(t, variantTypeId);
  return keyOf(bscLineFilters(chain, platformValue));
}

async function sentBy(run: () => Promise<unknown>): Promise<Sent[]> {
  const before = sent.length;
  await run();
  return sent.slice(before);
}

async function neutralTeam(ctx: Pick<MutationCtx, "db">, rowId: Id_) {
  const sportId = await testCardSport(ctx, rowId);
  return ctx.db.insert("teams", {
    ...teamRowFields({ location: "Neutral", name: "Neutrals" }),
    sportId,
    lastUpdated: SENTINEL,
  });
}

/** The build refuses a source with no cards, and a team-less (pink) one. */
async function giveCards(t: T, rowId: Id_) {
  await t.run(async (ctx) => {
    await insertTestCard(ctx, {
      selectorOptionId: rowId,
      platformData: {},
      teamOnCardIds: [await neutralTeam(ctx, rowId)],
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      sortOrder: 0,
      lastUpdated: SENTINEL,
    });
  });
}

const fetchChecklist = (t: T, leaf: Id_) =>
  t.withIdentity(ADMIN).action(api.selectorOptions.fetchCardChecklist, {
    selectorOptionId: leaf,
  });

const build = (t: T, parallelId: Id_) =>
  t.withIdentity(ADMIN).action(api.parallelChecklistBuild.buildParallelChecklist, {
    parallelId,
  });

/** One request, and it is the one the Fetch step keyed. */
function expectOneKey(requests: Sent[], expected: string | null) {
  expect(requests).toHaveLength(1);
  expect(expected).not.toBeNull();
  expect(keyOf(requests[0])).toBe(expected);
}

describe("the Fetch step's key equals the key the build sends (R1)", () => {
  test("Base", async () => {
    const t = convexTest(schema, modules);
    const { base } = await seedSet(t);
    const fetchStep = await fetchStepKey(t, base);

    expectOneKey(await sentBy(() => fetchChecklist(t, base)), fetchStep);
  });

  test("insert", async () => {
    const t = convexTest(schema, modules);
    const { insertType } = await seedSet(t);
    const idOf = await store(t, insertType, [
      { value: "Anime", bsc: "anime" },
      { value: "Chrome", bsc: "chrome" },
    ]);

    expectOneKey(
      await sentBy(() => fetchChecklist(t, idOf("Anime"))),
      await fetchStepKey(t, insertType, "anime"),
    );
    expectOneKey(
      await sentBy(() => fetchChecklist(t, idOf("Chrome"))),
      await fetchStepKey(t, insertType, "chrome"),
    );
  });

  test("base parallel: a Parallel type's row, through the checklist fetch and the build", async () => {
    const t = convexTest(schema, modules);
    const { base, parallelType } = await seedSet(t);
    const idOf = await store(t, parallelType, [{ value: "Refractor", bsc: "refractor" }]);
    await giveCards(t, base);
    const fetchStep = await fetchStepKey(t, parallelType, "refractor");

    expectOneKey(await sentBy(() => fetchChecklist(t, idOf("Refractor"))), fetchStep);
    expectOneKey(await sentBy(() => build(t, idOf("Refractor"))), fetchStep);
  });

  test("insert parallel after grouping: the promoted row, through the checklist fetch and the build", async () => {
    const t = convexTest(schema, modules);
    const { insertType } = await seedSet(t);
    const idOf = await store(t, insertType, [
      { value: "Anime", bsc: "anime" },
      { value: "Anime Kanji", bsc: "anime-kanji" },
    ]);
    // The Fetch step keys the line before grouping: it is an Insert type option.
    const fetchStep = await fetchStepKey(t, insertType, "anime-kanji");
    const [anime, kanji] = [idOf("Anime"), idOf("Anime Kanji")];
    await group(t, insertType, [{ insertId: kanji, targetInsertId: anime }]);
    await giveCards(t, anime);

    const row = await t.run(async (ctx) => ctx.db.get(kanji));
    expect(row?.level).toBe("parallel");
    expect(row?.parentId).toBe(anime);

    expectOneKey(await sentBy(() => fetchChecklist(t, kanji)), fetchStep);
    expectOneKey(await sentBy(() => build(t, kanji)), fetchStep);
  });

  test("promoted parallel regrouped under another insert keeps its key; the insert above never scopes it", async () => {
    const t = convexTest(schema, modules);
    const { insertType } = await seedSet(t);
    const idOf = await store(t, insertType, [
      { value: "Anime", bsc: "anime" },
      { value: "Chrome", bsc: "chrome" },
      { value: "Gold", bsc: "gold" },
    ]);
    const fetchStep = await fetchStepKey(t, insertType, "gold");
    const [anime, chrome, gold] = [idOf("Anime"), idOf("Chrome"), idOf("Gold")];
    await group(t, insertType, [{ insertId: gold, targetInsertId: anime }]);
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.applyParallelGroupings, {
      variantTypeId: insertType,
      promotions: [],
      demotions: [],
      reparentings: [{ parallelId: gold, newInsertId: chrome }],
    });
    await giveCards(t, chrome);

    const row = await t.run(async (ctx) => ctx.db.get(gold));
    expect(row?.parentId).toBe(chrome);

    expectOneKey(await sentBy(() => fetchChecklist(t, gold)), fetchStep);
    const built = await sentBy(() => build(t, gold));
    expectOneKey(built, fetchStep);
    // The insert's own id (variantName) is not in what the build sent.
    expect(built[0].variantName).toEqual(["gold"]);
  });

  test("NEO-729: a BSC parallel filed as an insert sends the request the Parallel type's Fetch step keyed", async () => {
    const t = convexTest(schema, modules);
    const { insertType, parallelType } = await seedSet(t);
    // The Fetch step keys the line on the PARALLEL type's chain: variant=parallel.
    const fetchStep = await fetchStepKey(t, parallelType, "anime-kanji");
    const idOf = await store(
      t,
      insertType,
      [{ value: "Anime Kanji", bsc: "anime-kanji" }],
      parallelType,
    );

    const requests = await sentBy(() => fetchChecklist(t, idOf("Anime Kanji")));
    expectOneKey(requests, fetchStep);
    expect(requests[0].variant).toEqual(["parallel"]);
    expect(requests[0].variantName).toEqual(["anime-kanji"]);
    // And it is not the insert request an untagged insert would send.
    expect(fetchStep).not.toBe(await fetchStepKey(t, insertType, "anime-kanji"));
  });

  test("NEO-729: a refractor of a moved insert, filed the same way then grouped, builds with its own variant=parallel request", async () => {
    const t = convexTest(schema, modules);
    const { insertType, parallelType } = await seedSet(t);
    const fetchStep = await fetchStepKey(t, parallelType, "kanji-refractor");
    const idOf = await store(
      t,
      insertType,
      [
        { value: "Anime Kanji", bsc: "anime-kanji" },
        { value: "Kanji Refractor", bsc: "kanji-refractor" },
      ],
      parallelType,
    );
    const [kanji, refractor] = [idOf("Anime Kanji"), idOf("Kanji Refractor")];
    await group(t, insertType, [{ insertId: refractor, targetInsertId: kanji }]);
    await giveCards(t, kanji);

    const row = await t.run(async (ctx) => ctx.db.get(refractor));
    expect(row?.level).toBe("parallel");
    expect(row?.platformFacets).toEqual({ bsc: { b0: "variantName", b1: "variant" } });

    const built = await sentBy(() => build(t, refractor));
    expectOneKey(built, fetchStep);
    expect(built[0].variant).toEqual(["parallel"]);
    expectOneKey(await sentBy(() => fetchChecklist(t, refractor)), fetchStep);
  });

  test("a parallel and its insert are different requests, so never one entry", async () => {
    const t = convexTest(schema, modules);
    const { insertType } = await seedSet(t);
    expect(await fetchStepKey(t, insertType, "anime")).not.toBe(
      await fetchStepKey(t, insertType, "anime-kanji"),
    );
  });
});
