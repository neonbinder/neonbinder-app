/**
 * NEO-312 — building an insert's parallels from the insert's own checklist,
 * end to end through `getParallelsForBuild` / `buildParallelChecklist`.
 *
 * The tree shape and mocking style follow
 * `convex/fetchCardChecklist.facetSources.test.ts` and
 * `convex/applyParallelGroupings.facet.test.ts`: both marketplace adapters are
 * replaced wholesale with test-controlled actions, so these tests assert on
 * what actually gets built rather than on live marketplace HTML.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { normalizePlayerName } from "./players";
import {
  BLOCKED_CROSS_LISTED,
  BLOCKED_NOTHING_BUILT,
  BLOCKED_NOTHING_MATCHED,
  BLOCKED_SCANS,
  BLOCKED_TOO_MANY_CARDS,
  BLOCKED_UNLINKED_OVER_LINKED_CARDS,
  BLOCKED_SOURCE_NOT_TIDY,
  BORN_CARDS_PER_PAGE,
  MAX_INSERT_CARDS_FOR_BUILD,
  blockedAllPaused,
  blockedIdsUnreachable,
  blockedSidePaused,
} from "./parallelChecklistBuild";
import { insertTestCard, testCardSport } from "../lib/testing/card-row";
import type { MutationCtx } from "./_generated/server";

import { teamRowFields } from "./lib/teamRow";
import { LISTING_TITLE_MAX } from "./features/listingLimits";
import { captureBscTeamLane } from "../lib/testing/bsc-team-lane";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { buildParallelLeaf } from "./lib/setUp/leafBuild";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo312",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo312",
  role: "admin",
};

const SENTINEL = 1_700_000_000_000;

// ---------------------------------------------------------------------------
// Adapter mocks — both marketplaces are replaced wholesale, exactly the
// pattern `fetchCardChecklist.facetSources.test.ts` uses for SportLots.
// ---------------------------------------------------------------------------

type StubCard = {
  cardNumber: string;
  cardName: string;
  players?: string[];
  isVariation?: boolean;
  cardVariation?: string;
  printRun?: number;
  platformRef: string;
  sourceBscSetSlug?: string;
};

const bscState = vi.hoisted(() => ({
  success: true,
  cards: [] as StubCard[],
  calls: [] as Array<Record<string, string[]>>,
  /** Runs inside the BSC fetch: after the hold check, before any copy page. */
  duringFetch: null as null | (() => Promise<void>),
}));
vi.mock("./adapters/buysportscards", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./adapters/buysportscards")>();
  const { action } = await import("./_generated/server");
  const { v } = await import("convex/values");
  return {
    ...actual,
    fetchBscChecklist: action({
      args: {
        parentFilters: v.record(v.string(), v.string()),
        platformFilters: v.optional(v.record(v.string(), v.array(v.string()))),
        facetFilters: v.optional(v.record(v.string(), v.array(v.string()))),
        sourceFacet: v.optional(v.string()),
        // The Set Up job runner's own call carries one (`buildParallelLeaf`).
        waitKey: v.optional(v.string()),
      },
      returns: v.any(),
      handler: async (_ctx, args) => {
        bscState.calls.push(args.facetFilters ?? {});
        await bscState.duringFetch?.();
        if (!bscState.success) return { success: false, cards: [] };
        return { success: true, cards: bscState.cards };
      },
    }),
  };
});

const slState = vi.hoisted(() => ({
  success: true,
  bySlId: {} as Record<string, StubCard[]>,
  calls: [] as string[],
}));
vi.mock("./adapters/sportlots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./adapters/sportlots")>();
  const { action } = await import("./_generated/server");
  const { v } = await import("convex/values");
  return {
    ...actual,
    fetchSportLotsChecklist: action({
      args: {
        parentFilters: v.record(v.string(), v.string()),
        platformFilters: v.optional(v.record(v.string(), v.string())),
      },
      returns: v.any(),
      handler: async (_ctx, args) => {
        const slId = args.platformFilters?.parallel ?? "";
        slState.calls.push(slId);
        if (!slState.success) return { success: false, cards: [] };
        return { success: true, cards: slState.bySlId[slId] ?? [] };
      },
    }),
  };
});

// NEO-751 — counts the stock-photo lookups, through the real implementation.
const photoLookups = vi.hoisted(() => ({ count: 0 }));
vi.mock("./lib/catalogPhotoRows", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/catalogPhotoRows")>();
  return {
    ...actual,
    hasLiveCatalogPhoto: ((...args: Parameters<typeof actual.hasLiveCatalogPhoto>) => {
      photoLookups.count++;
      return actual.hasLiveCatalogPhoto(...args);
    }) as typeof actual.hasLiveCatalogPhoto,
  };
});

beforeEach(() => {
  bscState.success = true;
  bscState.cards = [];
  bscState.calls = [];
  bscState.duringFetch = null;
  slState.success = true;
  slState.bySlId = {};
  slState.calls = [];
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function armFake() {
  vi.stubEnv("NEONBINDER_BSC_API_BASE", "https://neonbinder-fake-bsc-0000-uc.a.run.app");
  vi.stubEnv("NEONBINDER_FAKE_BSC_KEY", "caller-key");
  vi.stubEnv("TESTING_RESET_SECRET", "armed");
  vi.stubEnv("CONVEX_CLOUD_URL", "https://happy-otter-123.convex.cloud");
}

// ---------------------------------------------------------------------------
// Fixture: sport → year → setName(Bowman) → variantType(Insert, tagged
// `variant`) → insert(Anime) → parallel(Anime Kanji). Named after the E2E
// fixture (F6 in the plan) on purpose.
// ---------------------------------------------------------------------------

type T = ReturnType<typeof convexTest>;

async function seedTree(t: T) {
  return t.run(async (ctx) => {
    const sport = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: { bsc: { b0: "baseball" }, sportlots: { s0: "BB" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    const year = await ctx.db.insert("selectorOptions", {
      level: "year",
      value: "2024",
      parentId: sport,
      platformData: { bsc: { b0: "2024" }, sportlots: { s0: "2024" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    const setName = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Bowman",
      parentId: year,
      platformData: { bsc: { b0: "bowman" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    const variantType = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Insert",
      parentId: setName,
      platformData: { bsc: { b0: "insert" } },
      platformFacets: { bsc: { b0: "variant" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    const insert = await ctx.db.insert("selectorOptions", {
      level: "insert",
      value: "Anime",
      parentId: variantType,
      // Untagged — legacy insert rule buckets it to variantName. This is the
      // insert's ANCESTOR id, never sent once the parallel is fetched.
      platformData: { bsc: { b0: "anime" }, sportlots: { s0: "SL-INSERT-1" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    await ctx.db.patch(variantType, { children: [insert] });
    return { sport, year, setName, variantType, insert };
  });
}

async function seedParallel(
  t: T,
  insertId: Id<"selectorOptions">,
  overrides: Partial<Pick<Doc<"selectorOptions">, "platformData" | "platformFacets" | "value">> = {},
): Promise<Id<"selectorOptions">> {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("selectorOptions", {
      level: "parallel",
      value: "Anime Kanji",
      parentId: insertId,
      platformData: {
        bsc: { b0: "anime-kanji" },
        sportlots: { s0: "SL-PARALLEL-1" },
      },
      platformFacets: { bsc: { b0: "variantName" } },
      children: [],
      lastUpdated: SENTINEL,
      ...overrides,
    });
    const insert = (await ctx.db.get(insertId))!;
    await ctx.db.patch(insertId, { children: [...(insert.children ?? []), id] });
    return id;
  });
}

async function insertPlayer(t: T, sportId: Id<"selectorOptions">, name: string) {
  return t.run(async (ctx) =>
    ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      lastUpdated: SENTINEL,
    }),
  );
}

/**
 * NEO-661: a source card with no team shows pink, and any pink card holds the
 * parallel build. A fixture card therefore carries this neutral team unless it
 * names its own (or passes `teamOnCardIds: []` to be the teamless case). Not
 * `teamNoneConfirmedAt`: it is copied to the parallel's copy and would switch
 * off the Set Team fill those tests are about.
 */
async function neutralTeam(
  ctx: Pick<MutationCtx, "db">,
  selectorOptionId: Id<"selectorOptions">,
): Promise<Id<"teams">> {
  const sportId = await testCardSport(ctx, selectorOptionId);
  const existing = (await ctx.db.query("teams").collect()).find(
    (team) => team.sportId === sportId && team.name === "Neutrals",
  );
  if (existing) return existing._id;
  return ctx.db.insert("teams", {
    ...teamRowFields({ location: "Neutral", name: "Neutrals" }),
    sportId,
    lastUpdated: SENTINEL,
  });
}

async function insertCard(
  t: T,
  insertId: Id<"selectorOptions">,
  card: Partial<Doc<"cardChecklist">> & { cardNumber: string; cardName: string },
): Promise<Id<"cardChecklist">> {
  return t.run(async (ctx) =>
    insertTestCard(ctx, {
      selectorOptionId: insertId,
      platformData: {},
      teamOnCardIds: [await neutralTeam(ctx, insertId)],
      sortOrder: 0,
      lastUpdated: SENTINEL,
      ...card,
    }),
  );
}

/**
 * NEO-661: a source waiting on its team lookup holds the build, so a copy owing
 * a lookup of its own comes only from a source that loses its team after the
 * hold check. Arms the BSC fetch (which runs between that check and the copy
 * pages) to take the team off the given insert card, as that state.
 */
function dropTeamDuringFetch(t: T, cardId: Id<"cardChecklist">) {
  bscState.duringFetch = () =>
    t.run(async (ctx) => {
      await ctx.db.patch(cardId, { teamOnCardIds: undefined });
    });
}

const cardsOn = (t: T, selectorOptionId: Id<"selectorOptions">) =>
  t.run(async (ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", selectorOptionId))
      .collect(),
  );

// ---------------------------------------------------------------------------

describe("getParallelsForBuild", () => {
  test("lists a parallel's own sides and whether it has cards", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });

    const result = await t
      .withIdentity(ADMIN)
      .query(api.parallelChecklistBuild.getParallelsForBuild, { insertId: insert });

    expect(result.truncated).toBe(false);
    expect(result.parallels).toEqual([
      {
        _id: parallelId,
        value: "Anime Kanji",
        owned: { bsc: true, sportlots: true },
        sides: { bsc: true, sportlots: true },
        hasCards: false,
      },
    ]);
  });

  test("a non-insert row (or one that's gone) answers an empty list, not a throw", async () => {
    const t = convexTest(schema, modules);
    const { setName } = await seedTree(t);
    const result = await t
      .withIdentity(ADMIN)
      .query(api.parallelChecklistBuild.getParallelsForBuild, { insertId: setName });
    expect(result).toEqual({ parallels: [], truncated: false, sourcePickable: false });
  });

  test("a parallel with a scanned card is reported blocked", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      imageUrls: { front: "gs://bucket/front.jpg" },
    });

    const result = await t
      .withIdentity(ADMIN)
      .query(api.parallelChecklistBuild.getParallelsForBuild, { insertId: insert });
    expect(result.parallels[0].blocked).toBe(BLOCKED_SCANS);
  });

  test("NEO-381: a parallel whose card has a live stock photo is reported blocked; a replaced one is not", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    const cardId = await insertCard(t, parallelId, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    const photoId = await t.run((ctx) =>
      ctx.db.insert("catalogCardPhotos", {
        cardId,
        side: "back",
        token: "f".repeat(32),
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "replaced",
        since: 1,
        source: "upload",
        addedBy: "admin",
      }),
    );
    const read = () =>
      t.withIdentity(ADMIN).query(api.parallelChecklistBuild.getParallelsForBuild, { insertId: insert });
    expect((await read()).parallels[0].blocked).not.toBe(BLOCKED_SCANS);
    await t.run((ctx) => ctx.db.patch(photoId, { status: "live" }));
    expect((await read()).parallels[0].blocked).toBe(BLOCKED_SCANS);
  });

  test("a parallel with no marketplace ids of its own reports both sides false", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    await seedParallel(t, insert, { platformData: {}, platformFacets: undefined });

    const result = await t
      .withIdentity(ADMIN)
      .query(api.parallelChecklistBuild.getParallelsForBuild, { insertId: insert });
    expect(result.parallels[0].sides).toEqual({ bsc: false, sportlots: false });
    expect(result.parallels[0].owned).toEqual({ bsc: false, sportlots: false });
    expect(result.parallels[0].blocked).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// NEO-751 — the list's stock-photo lookups are bounded. NEO-381 made `hasScans`
// one indexed read per card, and the list calls it on up to 4000 sampled cards,
// which with its other reads went past a transaction's index-range limit and
// threw in production.
// ---------------------------------------------------------------------------

describe("getParallelsForBuild — stock-photo lookups are bounded (NEO-751)", () => {
  const PARALLELS = 21;
  const CARDS_EACH = 200; // the per-parallel sample cap; 21 x 200 passes the 4000-card budget
  const LOOKUP_BUDGET = 1000;

  /**
   * 4,200 cards outweigh the default read-byte reserve in a few parallels, which
   * would stop the scan early; a larger limit keeps every parallel's sample in play.
   */
  const roomyT = () =>
    convexTest({ schema, modules, transactionLimits: { bytesRead: 256 * 1024 * 1024 } });

  const livePhotoRow = (cardId: Id<"cardChecklist">) => ({
    cardId,
    side: "front" as const,
    token: "a".repeat(32),
    contentType: "image/jpeg",
    imageBytes: 1,
    thumbBytes: 1,
    status: "live" as const,
    since: 1,
    source: "upload" as const,
    addedBy: "admin" as const,
  });

  async function seedManyParallels(t: T, insert: Id<"selectorOptions">) {
    const ids: Array<Id<"selectorOptions">> = [];
    for (let i = 0; i < PARALLELS; i++) {
      ids.push(await seedParallel(t, insert, { value: `Parallel ${i}` }));
    }
    // One transaction per parallel: a transaction may touch only 4,096 index ranges.
    for (const id of ids) {
      await t.run(async (ctx) => {
        const team = await neutralTeam(ctx, insert);
        for (let n = 1; n <= CARDS_EACH; n++) {
          await insertTestCard(ctx, {
            selectorOptionId: id,
            platformData: {},
            teamOnCardIds: [team],
            sortOrder: n,
            lastUpdated: SENTINEL,
            cardNumber: String(n),
            cardName: `Player ${n}`,
          });
        }
      });
    }
    return ids;
  }

  test("a list over thousands of sampled cards answers, looking up at most the lookup budget", async () => {
    const t = roomyT();
    const { insert } = await seedTree(t);
    await seedManyParallels(t, insert);
    photoLookups.count = 0;

    const result = await t
      .withIdentity(ADMIN)
      .query(api.parallelChecklistBuild.getParallelsForBuild, { insertId: insert });

    expect(result.parallels).toHaveLength(PARALLELS);
    // Before the fix: one lookup per sampled card, 4000 here, and the query
    // threw on the 4,096 index-range limit (convex-test enforces it).
    expect(photoLookups.count).toBeGreaterThan(0);
    expect(photoLookups.count).toBeLessThanOrEqual(LOOKUP_BUDGET);
    // Past the budget `blocked` is left unset, as for the cross-listing checks.
    expect(result.parallels.every((p) => p.blocked === undefined)).toBe(true);
  }, 120_000);

  test("the production shape: 500 parallels of 8 cards each answers inside the transaction's index-range limit", async () => {
    const t = roomyT();
    const { insert } = await seedTree(t);
    const ids = await t.run(async (ctx) => {
      const out: Array<Id<"selectorOptions">> = [];
      for (let i = 0; i < 500; i++) {
        out.push(
          await ctx.db.insert("selectorOptions", {
            level: "parallel",
            value: `Parallel ${i}`,
            parentId: insert,
            platformData: { bsc: { b0: `p-${i}` }, sportlots: { s0: `SL-${i}` } },
            platformFacets: { bsc: { b0: "variantName" } },
            children: [],
            lastUpdated: SENTINEL,
          }),
        );
      }
      await ctx.db.patch(insert, { children: out });
      return out;
    });
    for (let from = 0; from < ids.length; from += 50) {
      await t.run(async (ctx) => {
        const team = await neutralTeam(ctx, insert);
        for (const id of ids.slice(from, from + 50)) {
          for (let n = 1; n <= 8; n++) {
            await insertTestCard(ctx, {
              selectorOptionId: id,
              platformData: {},
              teamOnCardIds: [team],
              sortOrder: n,
              lastUpdated: SENTINEL,
              cardNumber: String(n),
              cardName: `Player ${n}`,
            });
          }
        }
      });
    }

    // One photographed card and one cross-listed card in early parallels: well
    // inside both budgets, so the list still says so at this shape.
    await t.run(async (ctx) => {
      const photoCard = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", ids[3]))
        .first();
      await ctx.db.insert("catalogCardPhotos", livePhotoRow(photoCard!._id));
      const linkedCard = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", ids[5]))
        .first();
      await ctx.db.insert("cardCrossListings", {
        cardChecklistId: linkedCard!._id,
        selectorOptionId: insert,
        lastUpdated: SENTINEL,
      });
    });

    const result = await t
      .withIdentity(ADMIN)
      .query(api.parallelChecklistBuild.getParallelsForBuild, { insertId: insert });

    expect(result.parallels).toHaveLength(500);
    expect(result.truncated).toBe(false);
    expect(result.parallels[3].blocked).toBe(BLOCKED_SCANS);
    expect(result.parallels[5].blocked).toBe(BLOCKED_CROSS_LISTED);
    expect(result.parallels[4].blocked).toBeUndefined();
  }, 120_000);

  test("a card with a live stock photo, within the budget, still blocks its parallel", async () => {
    const t = roomyT();
    const { insert } = await seedTree(t);
    const ids = await seedManyParallels(t, insert);
    // The third card of the second parallel: 200 + 3 lookups in, far inside the budget.
    await t.run(async (ctx) => {
      const cards = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", ids[1]))
        .take(3);
      await ctx.db.insert("catalogCardPhotos", {
        cardId: cards[2]._id,
        side: "front",
        token: "a".repeat(32),
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "live",
        since: 1,
        source: "upload",
        addedBy: "admin",
      });
    });
    photoLookups.count = 0;

    const result = await t
      .withIdentity(ADMIN)
      .query(api.parallelChecklistBuild.getParallelsForBuild, { insertId: insert });

    expect(result.parallels[1].blocked).toBe(BLOCKED_SCANS);
    expect(result.parallels[0].blocked).toBeUndefined();
    expect(photoLookups.count).toBeLessThanOrEqual(LOOKUP_BUDGET);
  }, 120_000);

  test("a legacy scan is judged on every sampled card, past the lookup budget", async () => {
    const t = roomyT();
    const { insert } = await seedTree(t);
    const ids = await seedManyParallels(t, insert);
    // The 20th parallel is well past the 1000 lookups, but `imageUrls` costs no read.
    await t.run(async (ctx) => {
      const cards = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", ids[PARALLELS - 2]))
        .take(200);
      await ctx.db.patch(cards[199]._id, { imageUrls: { front: "gs://bucket/front.jpg" } });
    });

    const result = await t
      .withIdentity(ADMIN)
      .query(api.parallelChecklistBuild.getParallelsForBuild, { insertId: insert });

    expect(result.parallels[PARALLELS - 2].blocked).toBe(BLOCKED_SCANS);
  }, 120_000);
});

describe("getParallelsForBuild — no read room and the shared lookup budget (NEO-751)", () => {
  async function seedCards(t: T, insert: Id<"selectorOptions">, id: Id<"selectorOptions">, count: number) {
    await t.run(async (ctx) => {
      const team = await neutralTeam(ctx, insert);
      for (let n = 1; n <= count; n++) {
        await insertTestCard(ctx, {
          selectorOptionId: id,
          platformData: {},
          teamOnCardIds: [team],
          sortOrder: n,
          lastUpdated: SENTINEL,
          cardNumber: String(n),
          cardName: `Player ${n}`,
        });
      }
    });
  }
  async function firstCardOf(t: T, id: Id<"selectorOptions">, skip = 0) {
    return t.run(async (ctx) => {
      const cards = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", id))
        .take(skip + 1);
      return cards[skip]._id;
    });
  }
  const photoOn = (t: T, cardId: Id<"cardChecklist">) =>
    t.run(async (ctx) =>
      ctx.db.insert("catalogCardPhotos", {
        cardId,
        side: "front",
        token: "a".repeat(32),
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "live",
        since: 1,
        source: "upload",
        addedBy: "admin",
      }),
    );
  const crossListed = (t: T, insert: Id<"selectorOptions">, cardId: Id<"cardChecklist">) =>
    t.run(async (ctx) =>
      ctx.db.insert("cardCrossListings", {
        cardChecklistId: cardId,
        selectorOptionId: insert,
        lastUpdated: SENTINEL,
      }),
    );
  const listOf = (t: T, insert: Id<"selectorOptions">) =>
    t.withIdentity(ADMIN).query(api.parallelChecklistBuild.getParallelsForBuild, { insertId: insert });

  // A 1 MiB transaction leaves under the 4 MiB read reserve from the first read.
  const noRoomT = () => convexTest({ schema, modules, transactionLimits: { bytesRead: 1024 * 1024 } });

  test("no read room: a live stock photo is not looked up, so blocked stays unset", async () => {
    const t = noRoomT();
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await seedCards(t, insert, parallelId, 1);
    await photoOn(t, await firstCardOf(t, parallelId));
    photoLookups.count = 0;

    const result = await listOf(t, insert);

    expect(result.parallels[0].hasCards).toBe(true);
    expect(result.parallels[0].blocked).toBeUndefined();
    expect(photoLookups.count).toBe(0);
  });

  test("no read room: a legacy scan on the card still blocks with BLOCKED_SCANS", async () => {
    const t = noRoomT();
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await seedCards(t, insert, parallelId, 1);
    const cardId = await firstCardOf(t, parallelId);
    await t.run(async (ctx) => ctx.db.patch(cardId, { imageUrls: { front: "gs://bucket/front.jpg" } }));

    const result = await listOf(t, insert);

    expect(result.parallels[0].blocked).toBe(BLOCKED_SCANS);
  });

  // Each unblocked parallel of 200 cards spends 200 photo lookups, then 200
  // cross-listing lookups. Parallels 0 and 1 spend 800; parallel 2 spends its
  // 200 photo lookups and reaches exactly 1000, so parallel 3 gets none.
  const roomyT = () =>
    convexTest({ schema, modules, transactionLimits: { bytesRead: 256 * 1024 * 1024 } });
  async function seedBudgetShape(t: T, insert: Id<"selectorOptions">) {
    const ids: Array<Id<"selectorOptions">> = [];
    for (let i = 0; i < 4; i++) {
      const id = await seedParallel(t, insert, { value: `Parallel ${i}` });
      await seedCards(t, insert, id, i === 3 ? 1 : 200);
      ids.push(id);
    }
    return ids;
  }

  test("a cross-listed card on a parallel past the shared budget leaves blocked unset", async () => {
    const t = roomyT();
    const { insert } = await seedTree(t);
    const ids = await seedBudgetShape(t, insert);
    await crossListed(t, insert, await firstCardOf(t, ids[3]));

    const result = await listOf(t, insert);

    expect(result.parallels[3].blocked).toBeUndefined();
  }, 120_000);

  test("a cross-listed card on a parallel within the budget still blocks with BLOCKED_CROSS_LISTED", async () => {
    const t = roomyT();
    const { insert } = await seedTree(t);
    const ids = await seedBudgetShape(t, insert);
    await crossListed(t, insert, await firstCardOf(t, ids[1], 199));

    const result = await listOf(t, insert);

    expect(result.parallels[1].blocked).toBe(BLOCKED_CROSS_LISTED);
  }, 120_000);

  test("a photo on the first card past the budget is not found; one on the last card inside it is", async () => {
    const t = roomyT();
    const { insert } = await seedTree(t);
    const ids = await seedBudgetShape(t, insert);
    await photoOn(t, await firstCardOf(t, ids[3]));
    await photoOn(t, await firstCardOf(t, ids[2], 199));

    const result = await listOf(t, insert);

    expect(result.parallels[2].blocked).toBe(BLOCKED_SCANS);
    expect(result.parallels[3].blocked).toBeUndefined();
  }, 120_000);
});

// ---------------------------------------------------------------------------
// NEO-496 — the list says what the build will do. Each case asks the list
// query AND runs the build on the same rows, and pins that the two agree.
// ---------------------------------------------------------------------------

describe("getParallelsForBuild — judged as the build judges it (NEO-496)", () => {
  /** The list's line for `parallelId`, then the build's answer for it. */
  async function listThenBuild(
    t: T,
    insert: Id<"selectorOptions">,
    parallelId: Id<"selectorOptions">,
  ) {
    const listed = await t
      .withIdentity(ADMIN)
      .query(api.parallelChecklistBuild.getParallelsForBuild, { sourceId: insert });
    const line = listed.parallels.find((p) => p._id === parallelId)!;
    const built = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });
    return { line, built };
  }

  test("owns ids it can't reach: blocked with the build's own sentence, not counted unlinked", async () => {
    const t = convexTest(schema, modules);
    const { insert, year } = await seedTree(t);
    // The year loses its BSC id, so the parallel's own BSC id can't be asked.
    await t.run(async (ctx) => ctx.db.patch(year, { platformData: { sportlots: { s0: "2024" } } }));
    const parallelId = await seedParallel(t, insert, {
      platformData: { bsc: { b0: "anime-kanji" } },
      platformFacets: { bsc: { b0: "variantName" } },
    });
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });

    const { line, built } = await listThenBuild(t, insert, parallelId);

    expect(line.owned).toEqual({ bsc: true, sportlots: false });
    expect(line.sides).toEqual({ bsc: false, sportlots: false });
    expect(line.blocked).toBe(blockedIdsUnreachable("2024", "bsc"));
    expect(built.status).toBe("blocked");
    expect(built.blockedReason).toBe(line.blocked);
    expect(bscState.calls).toHaveLength(0);
  });

  test("every owned side paused: the list says paused, as the build does", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "sportlots,buysportscards");

    const { line, built } = await listThenBuild(t, insert, parallelId);

    expect(line.owned).toEqual({ bsc: true, sportlots: true });
    // A paused side is not one a build would ask.
    expect(line.sides).toEqual({ bsc: false, sportlots: false });
    expect(line.blocked).toBe(blockedAllPaused(["bsc", "sportlots"]));
    expect(built.blockedReason).toBe(line.blocked);
  });

  test("one side paused while old cards hold links there: blockedSidePaused on both", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Someone",
      platformData: { sportlots: { ref: "sl-old-ref", src: "s0" } },
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Someone", platformRef: "bsc-1" }];
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "sportlots");

    const { line, built } = await listThenBuild(t, insert, parallelId);

    expect(line.sides).toEqual({ bsc: true, sportlots: false });
    expect(line.blocked).toBe(blockedSidePaused("sportlots"));
    expect(built.blockedReason).toBe(line.blocked);
  });

  test("unlinked parallel over old cards that hold links: blocked in the list, as the build blocks it", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert, { platformData: {}, platformFacets: undefined });
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Someone",
      platformData: { bsc: { ref: "bsc-1", src: "b0" } },
    });

    const { line, built } = await listThenBuild(t, insert, parallelId);

    expect(line.owned).toEqual({ bsc: false, sportlots: false });
    expect(line.blocked).toBe(BLOCKED_UNLINKED_OVER_LINKED_CARDS);
    expect(built.blockedReason).toBe(line.blocked);
  });

  test("one side reachable, old links on the side it can't reach (Security 1): blocked on both", async () => {
    const t = convexTest(schema, modules);
    const { insert, year } = await seedTree(t);
    // The year loses its SportLots id: BSC still reachable, SportLots not.
    await t.run(async (ctx) => ctx.db.patch(year, { platformData: { bsc: { b0: "2024" } } }));
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Someone",
      platformData: { sportlots: { ref: "sl-old-ref", src: "s0" } },
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Someone", platformRef: "bsc-1" }];

    const { line, built } = await listThenBuild(t, insert, parallelId);

    expect(line.owned).toEqual({ bsc: true, sportlots: true });
    expect(line.sides).toEqual({ bsc: true, sportlots: false });
    expect(line.blocked).toBe(blockedIdsUnreachable("2024", "sportlots"));
    expect(built.blockedReason).toBe(line.blocked);
  });

  test("control: an unlinked parallel with no old cards is buildable in the list and builds", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert, { platformData: {}, platformFacets: undefined });
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });

    const { line, built } = await listThenBuild(t, insert, parallelId);

    expect(line.blocked).toBeUndefined();
    expect(built.status).toBe("built");
    expect(built.copied).toBe(1);
  });
});

describe("buildParallelChecklist — the happy path", () => {
  test("copies a linked card, sets src to the parallel's own slot, and reports counts", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    const griffey = await insertPlayer(t, sport, "Ken Griffey Jr.");
    await insertCard(t, insert, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      playerIds: [griffey],
      playerLinks: [{ playerId: griffey, nameOnCard: "Ken Griffey Jr." }],
    });

    bscState.cards = [
      {
        cardNumber: "1",
        cardName: "Ken Griffey Jr.",
        players: ["Ken Griffey Jr."],
        platformRef: "bsc-ref-1",
        sourceBscSetSlug: "anime-kanji",
      },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [
      {
        cardNumber: "1",
        cardName: "Ken Griffey Jr.",
        players: ["Ken Griffey Jr."],
        platformRef: "sl-ref-1",
        printRun: 99,
      },
    ];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("built");
    expect(result.copied).toBe(1);
    expect(result.notCopied).toBe(0);
    expect(result.rebuilt).toBe(false);
    expect(result.sidesFetched.sort()).toEqual(["bsc", "sportlots"]);

    const copies = await cardsOn(t, parallelId);
    expect(copies).toHaveLength(1);
    const copy = copies[0];
    expect(copy.platformData.bsc).toEqual({ ref: "bsc-ref-1", src: "b0" });
    expect(copy.platformData.sportlots).toEqual({ ref: "sl-ref-1", src: "s0" });
    // M5/M3 — the linked SportLots card is the only source of printRun.
    expect(copy.printRun).toBe(99);
    expect(copy.selectorOptionId).toBe(parallelId);
    // The same number on both: the copy keeps the insert's own.
    expect(copy.cardNumber).toBe("1");
  });

  test("a card the marketplace numbers with another prefix is copied under the parallel's own number (NEO-616)", async () => {
    // Jason, 2026-11-24: "if just the prefix varies then it is still a
    // prallel and should keep its proper number not reuse the base".
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    const griffey = await insertPlayer(t, sport, "Ken Griffey Jr.");
    await insertCard(t, insert, {
      cardNumber: "89B-1",
      cardName: "Ken Griffey Jr.",
      playerIds: [griffey],
      playerLinks: [{ playerId: griffey, nameOnCard: "Ken Griffey Jr." }],
    });
    bscState.cards = [
      {
        cardNumber: "89M-1",
        cardName: "Ken Griffey Jr.",
        players: ["Ken Griffey Jr."],
        platformRef: "bsc-ref-1",
        sourceBscSetSlug: "anime-kanji",
      },
    ];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("built");
    expect(result.copied).toBe(1);
    const copies = await cardsOn(t, parallelId);
    expect(copies).toHaveLength(1);
    expect(copies[0].cardNumber).toBe("89M-1");
    expect(copies[0].platformData.bsc).toEqual({ ref: "bsc-ref-1", src: "b0" });
  });

  test("a marketplace's bare number links the card but never replaces a lettered one (NEO-616, rule 7)", async () => {
    // Wrapper rule 7 (Jason, 2026-11-18): letters over digits; a side that
    // stripped the prefix "just took the lazy way".
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    const griffey = await insertPlayer(t, sport, "Ken Griffey Jr.");
    await insertCard(t, insert, {
      cardNumber: "89B-1",
      cardName: "Ken Griffey Jr.",
      playerIds: [griffey],
      playerLinks: [{ playerId: griffey, nameOnCard: "Ken Griffey Jr." }],
    });
    bscState.cards = [
      {
        cardNumber: "1",
        cardName: "Ken Griffey Jr.",
        players: ["Ken Griffey Jr."],
        platformRef: "bsc-ref-1",
        sourceBscSetSlug: "anime-kanji",
      },
    ];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("built");
    const copies = await cardsOn(t, parallelId);
    expect(copies).toHaveLength(1);
    expect(copies[0].cardNumber).toBe("89B-1");
    expect(copies[0].platformData.bsc).toEqual({ ref: "bsc-ref-1", src: "b0" });
  });

  test("imageUrls is never copied onto the parallel's new row", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, {
      cardNumber: "1",
      cardName: "Team Card",
      imageUrls: { front: "gs://bucket/front.jpg" },
    });
    bscState.cards = [
      { cardNumber: "1", cardName: "Team Card", platformRef: "bsc-1" },
    ];

    await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    const [copy] = await cardsOn(t, parallelId);
    expect(copy).not.toHaveProperty("imageUrls");
  });

  test("a build queues nothing but the BSC team lookups its copies owe (NEO-556); on the fake each is queued for the building operator", async () => {
    armFake();
    const t = convexTest(schema, modules);
    // The lane's component is not mounted here: the enqueue lands in a list.
    const lane = captureBscTeamLane();
    try {
      const { insert } = await seedTree(t);
      const parallelId = await seedParallel(t, insert);
      // A card with a team when the build checks it, and whose BSC team lookup
      // is owed (no team, no stamp) by the time the copies are made, so the
      // build owes the copy a lookup of its own.
      const owing = await insertCard(t, insert, {
        cardNumber: "1",
        cardName: "Team Card",
        platformData: { bsc: { ref: "ins-1", src: "b0" } },
      });
      dropTeamDuringFetch(t, owing);
      // A card whose lookup has been and gone: its answer travels instead.
      await insertCard(t, insert, {
        cardNumber: "2",
        cardName: "Answered Card",
        teamCheckDoneAt: SENTINEL,
        teamCheckOutcome: "answered",
      });
      bscState.cards = [
        { cardNumber: "1", cardName: "Team Card", platformRef: "bsc-1" },
        { cardNumber: "2", cardName: "Answered Card", platformRef: "bsc-2" },
      ];

      await t
        .withIdentity(ADMIN)
        .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });
      await drainScheduled(t);

      const copies = await cardsOn(t, parallelId);
      const one = copies.find((c) => c.cardNumber === "1")!;
      const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
      expect(scheduled.map((s) => s.name)).toEqual(["bscTeamPool:enqueueBscTeamChecks"]);
      // NEO-628: queued for the operator who built (the action's verified subject).
      expect(scheduled[0].args).toEqual([{ cardChecklistIds: [one._id], queuedBy: ADMIN.subject }]);
      // It reached the lane. (Filtered: another test's late job can land in
      // the same spy, and convex-test ids repeat across instances.)
      expect(lane.some((l) => l.item.cardChecklistId === one._id)).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  test("NEO-628 N2: on real BSC the build's scheduled enqueue carries no queuedBy", async () => {
    const t = convexTest(schema, modules);
    const lane = captureBscTeamLane();
    try {
      const { insert } = await seedTree(t);
      const parallelId = await seedParallel(t, insert);
      const owing = await insertCard(t, insert, {
        cardNumber: "1",
        cardName: "Team Card",
        platformData: { bsc: { ref: "ins-1", src: "b0" } },
      });
      dropTeamDuringFetch(t, owing);
      bscState.cards = [{ cardNumber: "1", cardName: "Team Card", platformRef: "bsc-1" }];

      await t
        .withIdentity(ADMIN)
        .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });
      await drainScheduled(t);

      const copies = await cardsOn(t, parallelId);
      const one = copies.find((c) => c.cardNumber === "1")!;
      const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
      expect(scheduled.map((s) => s.name)).toEqual(["bscTeamPool:enqueueBscTeamChecks"]);
      expect(scheduled[0].args).toEqual([{ cardChecklistIds: [one._id] }]);
      expect(lane.some((l) => l.item.cardChecklistId === one._id && !("queuedBy" in l.item))).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  test("a card with no link on any side is not copied (J2)", async () => {
    // NEO-1107 — with lists that have cards. Lists that answer with none are
    // the copy-the-whole-source case below.
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "99", cardName: "Nobody Fetched" });
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "bsc-1" }];
    slState.bySlId["SL-PARALLEL-1"] = [];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("built");
    expect(result.copied).toBe(1);
    expect(result.notCopied).toBe(1);
    expect(result.copiedUnlisted).toBeUndefined();
    expect((await cardsOn(t, parallelId)).map((c) => c.cardNumber)).toEqual(["1"]);
  });

  test("variation pairs are copied together, with variationOfCardId remapped", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    const parentId = await insertCard(t, insert, { cardNumber: "5", cardName: "Ken Griffey Jr." });
    await insertCard(t, insert, {
      cardNumber: "5b",
      cardName: "Ken Griffey Jr.",
      cardVariation: "Action",
      variationOfCardId: parentId,
    });

    bscState.cards = [
      { cardNumber: "5", cardName: "Ken Griffey Jr.", platformRef: "bsc-5" },
      {
        cardNumber: "5b",
        cardName: "Ken Griffey Jr.",
        platformRef: "bsc-5b",
        isVariation: true,
        cardVariation: "Action",
      },
    ];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });
    expect(result.copied).toBe(2);

    const copies = await cardsOn(t, parallelId);
    const newParent = copies.find((c) => c.cardNumber === "5")!;
    const newChild = copies.find((c) => c.cardNumber === "5b")!;
    expect(newChild.variationOfCardId).toBe(newParent._id);
    expect(newChild.variationOfCardId).not.toBe(parentId);
  });

  test("sides the parallel doesn't hold are skipped, and the insert's own id is never sent", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    // A parallel with a BSC id but no SportLots id of its own.
    const parallelId = await seedParallel(t, insert, {
      platformData: { bsc: { b0: "anime-kanji" } },
      platformFacets: { bsc: { b0: "variantName" } },
    });
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "bsc-1" }];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.sidesFetched).toEqual(["bsc"]);
    expect(result.sidesSkipped).toEqual(["sportlots"]);
    expect(slState.calls).toHaveLength(0);
    // The insert's own SportLots id ("SL-INSERT-1") is never what would have
    // been asked for even if SL had been fetched.
    expect(slState.calls).not.toContain("SL-INSERT-1");
  });
});

describe("buildParallelChecklist — the insert's own ids never reach the adapter args", () => {
  test("the recorded BSC facet filters carry the PARALLEL's own tagged slot, not the insert's", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "bsc-1" }];

    await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(bscState.calls).toHaveLength(1);
    // The chain judged with the insert row taken out: the parallel's own
    // `variantName` slot ("anime-kanji"), never the insert's ("anime").
    expect(bscState.calls[0].variantName).toEqual(["anime-kanji"]);
    expect(JSON.stringify(bscState.calls[0])).not.toContain("anime\"");
  });

  test("the SportLots platformFilters carry the parallel's own set id, not the insert's", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    slState.bySlId["SL-PARALLEL-1"] = [
      { cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "sl-1" },
    ];

    await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(slState.calls).toEqual(["SL-PARALLEL-1"]);
    expect(slState.calls).not.toContain("SL-INSERT-1");
  });
});

describe("buildParallelChecklist — SKU is kept on the same card, fresh otherwise (R2)", () => {
  test("a copy that is clearly the old card (same key, same ref) keeps the old SKU", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      platformData: { bsc: { ref: "bsc-1", src: "b0" } },
      sku: "NB-BB-KEPT-SKU",
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "bsc-1" }];

    await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    const [copy] = await cardsOn(t, parallelId);
    expect(copy.sku).toBe("NB-BB-KEPT-SKU");
  });

  test("a copy whose ref changed from the old card's gets a fresh SKU", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      platformData: { bsc: { ref: "stale-ref", src: "b0" } },
      sku: "NB-BB-OLD-SKU",
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "fresh-ref" }];

    await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    const [copy] = await cardsOn(t, parallelId);
    expect(copy.sku).not.toBe("NB-BB-OLD-SKU");
    expect(copy.sku).toBeTruthy();
  });

  test("two old cards sharing one key both lose the SKU carry — ambiguous which one a copy replaces", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      platformData: { bsc: { ref: "bsc-1", src: "b0" } },
      sku: "NB-BB-SKU-A",
    });
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      platformData: { bsc: { ref: "bsc-1", src: "b0" } },
      sku: "NB-BB-SKU-B",
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "bsc-1" }];

    await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    const [copy] = await cardsOn(t, parallelId);
    expect(copy.sku).not.toBe("NB-BB-SKU-A");
    expect(copy.sku).not.toBe("NB-BB-SKU-B");
  });
});

describe("buildParallelChecklist — earlierLinksMissing / stillListedNotRelinked / legacyLinksRemoved", () => {
  test("an old ref the fresh fetch still lists, but the insert card is now ambiguous there, is stillListedNotRelinked", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    // A team card (a team and no players); the team is LINKED, so the source is
    // tidy and the build runs (a pending team name, or no team at all, is pink
    // and would be refused: NEO-645 J3, NEO-661).
    const yankees = await t.run(async (ctx) => {
      const sportId = (await ctx.db.get(insert))!.parentId as Id<"selectorOptions">;
      return ctx.db.insert("teams", {
        ...teamRowFields({ location: "New York", name: "Yankees" }),
        sportId,
        lastUpdated: SENTINEL,
      });
    });
    await insertCard(t, insert, {
      cardNumber: "1",
      cardName: "Team Card",
      teamOnCardIds: [yankees],
    });
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Team Card",
      teamOnCardIds: [yankees],
      platformData: { bsc: { ref: "bsc-old-ref", src: "b0" } },
    });
    // Two BSC candidates for number "1" — an unresolvable guess, so the
    // insert card stays ambiguous on BSC. Neither candidate is "bsc-old-ref",
    // so the earlier-link tiebreak (which would otherwise resolve it) never
    // sees it as a candidate; "bsc-old-ref" is still listed under an
    // unrelated number, which is what "stillListedNotRelinked" means. (NEO-917:
    // a listed card no insert card claims is born as a card of the parallel and
    // so keeps its link; this one has a number too long to store, so the build
    // leaves it for the operator and the old link is not re-linked.)
    bscState.cards = [
      { cardNumber: "1", cardName: "A", platformRef: "bsc-cand-a" },
      { cardNumber: "1", cardName: "B", platformRef: "bsc-cand-b" },
      { cardNumber: "9".repeat(40), cardName: "Unrelated", platformRef: "bsc-old-ref" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [
      { cardNumber: "1", cardName: "Team Card", platformRef: "sl-1" },
    ];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.ambiguous.bsc).toBe(1);
    expect(result.earlierLinksMissing.bsc).toBe(0);
    expect(result.stillListedNotRelinked.bsc).toBe(1);
  });

  test("an old ref on a side the parallel no longer owns is legacyLinksRemoved, not earlierLinksMissing", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    // This parallel owns BSC only — no SportLots id of its own.
    const parallelId = await seedParallel(t, insert, {
      platformData: { bsc: { b0: "anime-kanji" } },
      platformFacets: { bsc: { b0: "variantName" } },
    });
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    // The pre-NEO-312 inheritance bug: this old card carries a SportLots ref
    // even though the parallel itself never held a SportLots id.
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      platformData: {
        bsc: { ref: "bsc-old", src: "b0" },
        sportlots: { ref: "legacy-sl-ref", src: "s0" },
      },
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "bsc-fresh" }];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.legacyLinksRemoved.sportlots).toBe(1);
    expect(result.earlierLinksMissing.sportlots).toBe(0);
    expect(result.stillListedNotRelinked.sportlots).toBe(0);
  });
});

describe("buildParallelChecklist — capped result lists (MAX_LISTED_CARDS)", () => {
  test("extraOnMarketplace.cards, added.cards and cards.leftOff are capped at 50, counts stay exact", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    // One card that copies, so the build doesn't hit BLOCKED_NOTHING_MATCHED.
    await insertCard(t, insert, { cardNumber: "1", cardName: "Copies Fine" });
    bscState.cards = [{ cardNumber: "1", cardName: "Copies Fine", platformRef: "bsc-1" }];

    // 60 insert cards that link nowhere — left off — 60 BSC cards no insert
    // card claims, which the build keeps as cards of the parallel (NEO-917),
    // and 60 more with a number too long to store, which it cannot place: the
    // operator's, counted in extraOnMarketplace.
    await t.run(async (ctx) => {
      for (let i = 0; i < 60; i++) {
        await insertTestCard(ctx, {
          selectorOptionId: insert,
          cardNumber: `unmatched-${i}`,
          cardName: `Unmatched ${i}`,
          platformData: {},
          // "No Team" rather than a team: a card with a team and no player is
          // a team card, which the matcher pairs differently.
          teamNoneConfirmedAt: SENTINEL,
          sortOrder: i + 1,
          lastUpdated: SENTINEL,
        });
      }
    });
    for (let i = 0; i < 60; i++) {
      bscState.cards.push({
        cardNumber: `extra-${i}`,
        cardName: `Extra ${i}`,
        platformRef: `bsc-extra-${i}`,
      });
      bscState.cards.push({
        cardNumber: `${"9".repeat(40)}-${i}`,
        cardName: `Too long ${i}`,
        platformRef: `bsc-long-${i}`,
      });
    }

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.notCopied).toBe(60);
    expect(result.cards.leftOff).toHaveLength(50);
    expect(result.added?.count).toBe(60);
    expect(result.added?.cards).toHaveLength(50);
    expect(result.extraOnMarketplace.bsc.count).toBe(60);
    expect(result.extraOnMarketplace.bsc.cards).toHaveLength(50);
  });
});

describe("buildParallelChecklist — unreachable ids and over-cap sets are blocked", () => {
  test("an owned id that can't be reached names the missing row in the block sentence", async () => {
    const t = convexTest(schema, modules);
    const { insert, year } = await seedTree(t);
    await t.run(async (ctx) => ctx.db.patch(year, { platformData: { sportlots: { s0: "2024" } } }));
    const parallelId = await seedParallel(t, insert, {
      platformData: { bsc: { b0: "anime-kanji" } },
      platformFacets: { bsc: { b0: "variantName" } },
    });
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toContain("2024");
    expect(result.blockedReason).toContain("linked");
  });

  test("more than 10 SportLots sets of its own blocks the build", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const manySlIds: Record<string, string> = {};
    for (let i = 0; i <= 10; i++) manySlIds[`s${i}`] = `SL-SET-${i}`;
    const parallelId = await seedParallel(t, insert, {
      platformData: { sportlots: manySlIds },
      platformFacets: undefined,
    });
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(
      "it has more than 10 SportLots sets linked, which is more than one build reads — unlink the extras first",
    );
    expect(slState.calls).toHaveLength(0);
  });

  test("more than 10 BSC fan-out combinations blocks the build", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    // Eleven distinct values under the parallel's own `variantName` facet —
    // one BSC request per value, more than MAX_BSC_FAN_OUT.
    const manyBscIds: Record<string, string> = {};
    const manyBscFacets: Record<string, string> = {};
    for (let i = 0; i <= 10; i++) {
      manyBscIds[`b${i}`] = `anime-kanji-${i}`;
      manyBscFacets[`b${i}`] = "variantName";
    }
    const parallelId = await seedParallel(t, insert, {
      platformData: { bsc: manyBscIds },
      platformFacets: { bsc: manyBscFacets },
    });
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(
      "its BSC links add up to more than 10 lookups, which is more than one build reads — unlink the extras first",
    );
    expect(bscState.calls).toHaveLength(0);
  });
});

describe("buildParallelChecklist — card-level facts carry, the parallel wins on parallel facts (hobby A4)", () => {
  test("an autograph observed on the insert card survives the copy; the parallel's own parallelName wins", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    await t.run((ctx) =>
      ctx.db.patch(insert, { features: { cardType: "Insert", autographed: "None" } }),
    );
    const parallelId = await seedParallel(t, insert, {
      value: "Anime Kanji",
      // The parallel already declares what it IS.
    });
    await t.run((ctx) =>
      ctx.db.patch(parallelId, {
        features: { cardType: "Parallel", parallelName: "Kanji" },
      }),
    );
    await insertCard(t, insert, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      // A fact OBSERVED on this card only — differs from the insert's own
      // snapshot ("None").
      features: { cardType: "Insert", autographed: "Yes", signedBy: "Ken Griffey Jr." },
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "bsc-1" }];

    await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    const [copy] = await cardsOn(t, parallelId);
    expect(copy.features?.autographed).toBe("Yes");
    expect(copy.features?.signedBy).toBe("Ken Griffey Jr.");
    // The parallel's own snapshot wins on what the parallel IS.
    expect(copy.features?.cardType).toBe("Parallel");
    // NEO-321 (Jason, 2026-10-04) — parallelName is the parallel ROW's own NB
    // name, over any snapshot value.
    expect(copy.features?.parallelName).toBe("Anime Kanji");
  });
});

describe("buildParallelChecklist — a signed insert card's copy is signed (NEO-978)", () => {
  test("AU, the type and AUTO reach the copy, over a parallel row that says None", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert, { value: "Gold" });
    await t.run(async (ctx) => {
      await ctx.db.patch(insert, { features: { cardType: "Insert", autographed: "Sticker/Label" } });
      await ctx.db.patch(parallelId, { features: { cardType: "Parallel", autographed: "None" } });
    });
    await insertCard(t, insert, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      attributes: ["AU"],
      features: { cardType: "Insert", autographed: "Sticker/Label" },
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "bsc-1" }];

    await t.withIdentity(ADMIN).action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    const [copy] = await cardsOn(t, parallelId);
    expect(copy.attributes).toContain("AU");
    expect(copy.features?.autographed).toBe("Sticker/Label");
    expect(copy.listingTitle).toContain("AUTO");
  });
});

describe("buildParallelChecklist — traits are chips, the copy keeps its source's (NEO-693)", () => {
  test("the copy keeps the insert card's chips and cardError, writes no trait column or key", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    await t.run((ctx) =>
      ctx.db.patch(insert, { features: { cardType: "Insert", autographed: "None" } }),
    );
    const parallelId = await seedParallel(t, insert, { value: "Gold" });
    await t.run((ctx) =>
      ctx.db.patch(parallelId, { features: { cardType: "Parallel", isReprint: "false" } }),
    );
    await insertCard(t, insert, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      attributes: ["RC", "SP", "UER"],
      cardError: "Wrong birth year",
      // An older source that still carries trait keys does not hand them on.
      features: { cardType: "Insert", autographed: "None", shortPrint: "SP", isRookie: "true" },
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "bsc-1" }];

    await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    const [copy] = await cardsOn(t, parallelId);
    // NEO-743: the fixture card has a team and no player, so its copy is born TC.
    expect(copy.attributes).toEqual(["RC", "SP", "UER", "TC"]);
    expect(copy.cardError).toBe("Wrong birth year");
    for (const key of ["shortPrint", "isRookie", "isRelic", "isReprint", "isCaseHit", "isProspect"]) {
      expect(copy.features ?? {}).not.toHaveProperty(key);
    }
  });

  test("a RELIC chip on the insert card reaches the copy's attributes, with no trait column", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    await t.run((ctx) =>
      ctx.db.patch(insert, { features: { cardType: "Insert", autographed: "None" } }),
    );
    const parallelId = await seedParallel(t, insert, { value: "Gold" });
    await t.run((ctx) =>
      ctx.db.patch(parallelId, { features: { cardType: "Parallel", isReprint: "false" } }),
    );
    await insertCard(t, insert, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      attributes: ["RELIC"],
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "bsc-1" }];

    await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    const [copy] = await cardsOn(t, parallelId);
    // NEO-743: team and no player: the copy is born TC.
    expect(copy.attributes).toEqual(["RELIC", "TC"]);
    expect(copy.features ?? {}).not.toHaveProperty("isRelic");
  });

  test("the parallel node's own trait defaults reach its copies, beside the source's chips (production parity)", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert, { value: "Gold" });
    await t.run((ctx) =>
      ctx.db.patch(parallelId, {
        features: { cardType: "Parallel", shortPrint: "SSP", isReprint: "true", isCaseHit: "false" },
      }),
    );
    await insertCard(t, insert, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      attributes: ["RC"],
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "bsc-1" }];

    await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    const [copy] = await cardsOn(t, parallelId);
    // NEO-743: team and no player: the copy is born TC.
    expect(copy.attributes).toEqual(["RC", "SSP", "REPRINT", "TC"]);
    for (const key of ["shortPrint", "isReprint", "isCaseHit"]) {
      expect(copy.features ?? {}).not.toHaveProperty(key);
    }
  });

  test("a trait the parallel sets differently from the insert is the parallel's: the source's chip is dropped (production parallelOwns)", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    await t.run((ctx) =>
      ctx.db.patch(insert, { features: { cardType: "Insert", shortPrint: "SP", isReprint: "true" } }),
    );
    const parallelId = await seedParallel(t, insert, { value: "Gold" });
    await t.run((ctx) =>
      ctx.db.patch(parallelId, {
        // Short Print "None" differs from the insert's SP; Reprint is the same.
        features: { cardType: "Parallel", shortPrint: "None", isReprint: "true" },
      }),
    );
    await insertCard(t, insert, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      attributes: ["RC", "SP", "REPRINT"],
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "bsc-1" }];

    await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    const [copy] = await cardsOn(t, parallelId);
    // NEO-743: team and no player: the copy is born TC.
    expect(copy.attributes).toEqual(["RC", "REPRINT", "TC"]);
  });
});

describe("buildParallelChecklist — rebuild (J3)", () => {
  test("rebuilding deletes the old cards, then inserts the fresh copies", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    const oldCardId = await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      platformData: { bsc: { ref: "stale-ref", src: "b0" } },
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "fresh-ref" }];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("built");
    expect(result.rebuilt).toBe(true);
    const copies = await cardsOn(t, parallelId);
    expect(copies).toHaveLength(1);
    expect(copies[0]._id).not.toBe(oldCardId);
    expect(copies[0].platformData.bsc?.ref).toBe("fresh-ref");
  });

  test("a link the old cards held that no new copy carries is counted earlierLinksMissing", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    // The insert now has only ONE card; the parallel used to carry a second
    // ref ("orphan-ref") that the fresh build will not reproduce.
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      platformData: { bsc: { ref: "kept-differently", src: "b0" } },
    });
    await insertCard(t, parallelId, {
      cardNumber: "2",
      cardName: "Someone Else",
      platformData: { bsc: { ref: "orphan-ref", src: "b0" } },
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Ken Griffey Jr.", platformRef: "fresh-ref" }];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    // Both old refs are missing from the fresh build: "kept-differently" is
    // not reproduced (the new copy's ref is "fresh-ref"), and "orphan-ref"
    // belonged to a card number the insert no longer has at all.
    expect(result.earlierLinksMissing.bsc).toBe(2);
  });
});

describe("buildParallelChecklist — blocks write nothing", () => {
  test("old cards holding a marketplace link block an unlinked rebuild (NEO-496 NQ2), nothing changes", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert, { platformData: {}, platformFacets: undefined });
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });
    const oldCard = await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Someone",
      platformData: { bsc: { ref: "bsc-1", src: "b0" } },
    });

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_UNLINKED_OVER_LINKED_CARDS);
    expect((await cardsOn(t, parallelId)).map((c) => c._id)).toEqual([oldCard]);
    expect(bscState.calls).toHaveLength(0);
    expect(slState.calls).toHaveLength(0);
  });

  // NEO-645 (J3, Q4), widened by NEO-661 (Jason, 2026-11-24: "if there is
  // anything that would cause a pink box we should hold the parallels back."):
  // the parallel copies its source, so the source must show no pink card, whatever
  // the pink item is. The refusal comes before anything is deleted or fetched.
  test.each([
    ["a player name still waiting", { pendingPlayerNames: ["S. Ohtani"] }],
    ["a team name still waiting", { pendingTeamNames: ["Yankees"] }],
    ["no team (and no lookup waiting)", { teamOnCardIds: [] }],
    ["an autograph with no format", { attributes: ["AU"] }],
    ["a title over the limit", { listingTitle: "T".repeat(LISTING_TITLE_MAX + 1) }],
    ["no name", { cardName: "Card #1" }],
    [
      "sources that disagree and nobody has chosen",
      {
        sourceDisagreements: [
          {
            field: "players" as const,
            values: [
              { value: ["A One"], sources: ["bsc" as const] },
              { value: ["A Two"], sources: ["checklist" as const] },
            ],
          },
        ],
      },
    ],
  ])("a source with %s blocks the build, nothing changes (NEO-645 J3)", async (_label, extra) => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone", ...extra });
    const oldCard = await insertCard(t, parallelId, { cardNumber: "1", cardName: "Someone" });

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_SOURCE_NOT_TIDY);
    expect((await cardsOn(t, parallelId)).map((c) => c._id)).toEqual([oldCard]);
    expect(bscState.calls).toHaveLength(0);
    expect(slState.calls).toHaveLength(0);
  });

  test("ids that can't be reached (owned but the scope above is incomplete): blocked, nothing fetched", async () => {
    const t = convexTest(schema, modules);
    const { insert, year } = await seedTree(t);
    // Break BSC's required scope: the year row loses its BSC id, so BSC is
    // unresolvable even though the parallel owns a source id of its own.
    await t.run(async (ctx) => ctx.db.patch(year, { platformData: { sportlots: { s0: "2024" } } }));
    const parallelId = await seedParallel(t, insert, {
      platformData: { bsc: { b0: "anime-kanji" } },
      platformFacets: { bsc: { b0: "variantName" } },
    });
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("blocked");
    expect(bscState.calls).toHaveLength(0);
    expect(await cardsOn(t, parallelId)).toHaveLength(0);
  });

  test("a scanned card blocks the build before any marketplace is asked", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Someone",
      imageUrls: { front: "gs://bucket/front.jpg" },
    });

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_SCANS);
    expect(bscState.calls).toHaveLength(0);
    expect(slState.calls).toHaveLength(0);
    expect(await cardsOn(t, parallelId)).toHaveLength(1);
  });

  test("a cross-listed card blocks the build, and nothing is deleted", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });
    const homeCardId = await insertCard(t, parallelId, { cardNumber: "1", cardName: "Someone" });
    await t.run(async (ctx) =>
      ctx.db.insert("cardCrossListings", {
        cardChecklistId: homeCardId,
        selectorOptionId: insert,
        lastUpdated: SENTINEL,
      }),
    );
    bscState.cards = [{ cardNumber: "1", cardName: "Someone", platformRef: "bsc-1" }];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_CROSS_LISTED);
    expect(await cardsOn(t, parallelId)).toHaveLength(1);
  });

  test("more than 5000 insert cards blocks the build", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await t.run(async (ctx) => {
      for (let i = 0; i <= MAX_INSERT_CARDS_FOR_BUILD; i++) {
        await insertTestCard(ctx, {
          selectorOptionId: insert,
          cardNumber: String(i),
          cardName: `Card ${i}`,
          platformData: {},
          sortOrder: i,
          lastUpdated: SENTINEL,
        });
      }
    });

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_TOO_MANY_CARDS);
    expect(bscState.calls).toHaveLength(0);
    expect(await cardsOn(t, parallelId)).toHaveLength(0);
  }, 30_000);

  test("zero matches on a parallel that already has cards is blocked, not silently emptied", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone New" });
    await insertCard(t, parallelId, { cardNumber: "1", cardName: "Someone Old" });
    bscState.cards = []; // nothing matches on either side
    slState.bySlId["SL-PARALLEL-1"] = [];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_NOTHING_MATCHED);
    // Nothing touched — the old card is exactly as it was.
    expect(await cardsOn(t, parallelId)).toHaveLength(1);
  });

  test("a failed side aborts before any delete", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });
    await insertCard(t, parallelId, { cardNumber: "1", cardName: "Someone Old" });
    bscState.success = false; // BSC fails
    slState.bySlId["SL-PARALLEL-1"] = [
      { cardNumber: "1", cardName: "Someone", platformRef: "sl-1" },
    ];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("blocked");
    // The old card survives untouched: the failed side aborted before the
    // delete/insert phase ever ran.
    const cards = await cardsOn(t, parallelId);
    expect(cards).toHaveLength(1);
    expect(cards[0].cardName).toBe("Someone Old");
  });

  test("a rebuild is blocked when a paused side's old cards hold links on it", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Someone",
      platformData: { sportlots: { ref: "sl-old-ref", src: "s0" } },
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Someone", platformRef: "bsc-1" }];
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "sportlots");

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(blockedSidePaused("sportlots"));
    expect(await cardsOn(t, parallelId)).toHaveLength(1);
  });

  test("every side paused, with the parallel owning ids on both: blockedAllPaused, nothing fetched", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "sportlots,buysportscards");

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(blockedAllPaused(["bsc", "sportlots"]));
    expect(bscState.calls).toHaveLength(0);
    expect(slState.calls).toHaveLength(0);
  });

  test("deleteParallelCardsPage refuses a page where a card changed under it, deleting nothing on that page", async () => {
    // The low-level guard `insertParallelCardsPage`'s sibling relies on:
    // every card in a page is checked BEFORE any is deleted, so a scan or
    // cross-listing that appeared since the action's own pre-flight check
    // still loses nothing on the page it is found on.
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    const untouched = await insertCard(t, parallelId, { cardNumber: "1", cardName: "Fine" });
    const scanned = await insertCard(t, parallelId, {
      cardNumber: "2",
      cardName: "Scanned",
      imageUrls: { front: "gs://bucket/front.jpg" },
    });

    const page = await t.run((ctx) =>
      ctx.runMutation(internal.parallelChecklistBuild.deleteParallelCardsPage, {
        parallelId,
        sourceId: insert,
      }),
    );
    expect(page.deleted).toBe(0);
    expect(page.blockedReason).toBe(BLOCKED_SCANS);
    // Nothing on the page was deleted — not even the card that was fine.
    const remaining = await cardsOn(t, parallelId);
    expect(remaining.map((c) => c._id).sort()).toEqual([scanned, untouched].sort());
  });

  test("a scan that appears after the FIRST delete page is reported as BLOCKED_CHANGED_MID_BUILD, not the plain scan message", () => {
    // Pinned as source, in the style of the NEO-291/NEO-306 blocks in
    // `publicFunctionAuth.test.ts`: the distinction ("this parallel has
    // scans" vs "something changed while this rebuild was already under
    // way") only exists inside the action's own control flow — deletedTotal
    // is local to `buildParallelChecklist` and is not observable through any
    // return value once a rebuild has fully succeeded or fully blocked.
    const src = readFileSync(join(__dirname, "parallelChecklistBuild.ts"), "utf8");
    expect(src).toMatch(
      /deletedTotal > 0 \? BLOCKED_CHANGED_MID_BUILD : page\.blockedReason/,
    );
  });
});

describe("buildParallelChecklist — a parallel with no marketplace ids (NEO-496 NQ2)", () => {
  const noIds = { platformData: {}, platformFacets: undefined };

  test("copies EVERY card of its insert, unlinked, and asks no marketplace", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert, noIds);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr.", sortOrder: 0 });
    await insertCard(t, insert, {
      cardNumber: "2",
      cardName: "Mike Trout",
      sortOrder: 1,
      platformData: { bsc: { ref: "insert-ref-2", src: "b0" } },
    });

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("built");
    expect(result.copied).toBe(2);
    expect(result.notCopied).toBe(0);
    expect(result.cards.leftOff).toEqual([]);
    expect(result.sidesFetched).toEqual([]);
    expect(result.sidesSkipped).toEqual(["bsc", "sportlots"]);
    expect(result.rebuilt).toBe(false);
    expect(bscState.calls).toHaveLength(0);
    expect(slState.calls).toHaveLength(0);
    const copies = await cardsOn(t, parallelId);
    expect(copies.map((c) => c.cardNumber).sort()).toEqual(["1", "2"]);
    // The insert's own links are never inherited.
    expect(copies.every((c) => Object.keys(c.platformData ?? {}).length === 0)).toBe(true);
  });

  test("a rebuild over unlinked cards replaces them and keeps each SKU by card key (R2)", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert, noIds);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    await insertCard(t, insert, { cardNumber: "2", cardName: "Mike Trout" });
    await insertCard(t, parallelId, { cardNumber: "1", cardName: "Ken Griffey Jr.", sku: "NB-BB-KEPT-1" });
    await insertCard(t, parallelId, { cardNumber: "9", cardName: "Gone Player", sku: "NB-BB-GONE-9" });

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("built");
    expect(result.rebuilt).toBe(true);
    const copies = await cardsOn(t, parallelId);
    const byNumber = new Map(copies.map((c) => [c.cardNumber, c]));
    expect([...byNumber.keys()].sort()).toEqual(["1", "2"]);
    expect(byNumber.get("1")?.sku).toBe("NB-BB-KEPT-1");
    expect(byNumber.get("2")?.sku).toBeTruthy();
    expect(byNumber.get("2")?.sku).not.toBe("NB-BB-GONE-9");
  });

  test("two old cards sharing one key: neither SKU is carried", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert, noIds);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    await insertCard(t, parallelId, { cardNumber: "1", cardName: "Ken Griffey Jr.", sku: "NB-BB-SKU-A" });
    await insertCard(t, parallelId, { cardNumber: "1", cardName: "Ken Griffey Jr.", sku: "NB-BB-SKU-B" });

    await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    const [copy] = await cardsOn(t, parallelId);
    expect(copy.sku).not.toBe("NB-BB-SKU-A");
    expect(copy.sku).not.toBe("NB-BB-SKU-B");
  });

  test("an id the leaf gate cannot use (untagged BSC slot) counts as none: an unlinked copy, the row's id untouched", async () => {
    // The owned-but-unreachable case stays blocked (the "unreachable ids"
    // block above); this is the id no side can ever be asked with.
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert, {
      platformData: { bsc: { b0: "anime-kanji" } },
      platformFacets: undefined,
    });
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

    expect(result.status).toBe("built");
    expect(result.sidesFetched).toEqual([]);
    expect(bscState.calls).toHaveLength(0);
    const [copy] = await cardsOn(t, parallelId);
    expect(copy.platformData).toEqual({});
    const row = await t.run((ctx) => ctx.db.get(parallelId));
    expect(row?.platformData).toEqual({ bsc: { b0: "anime-kanji" } });
  });
});

// ---------------------------------------------------------------------------
// NEO-917 — a parallel that prints a different number ENDING, and the cards the
// marketplace lists that the source does not have
// ---------------------------------------------------------------------------

describe("buildParallelChecklist — number endings and the marketplace's own cards (NEO-917)", () => {
  // A born card with a BSC link owes a team lookup; the lane's component is not
  // mounted here, so the enqueue lands in a list.
  beforeEach(() => {
    captureBscTeamLane();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** An insert card for a named player, as the checklist saves it. */
  async function playerCard(
    t: T,
    insertId: Id<"selectorOptions">,
    sport: Id<"selectorOptions">,
    cardNumber: string,
    name: string,
    extra: Partial<Doc<"cardChecklist">> = {},
  ) {
    const playerId = await insertPlayer(t, sport, name);
    return insertCard(t, insertId, {
      cardNumber,
      cardName: name,
      playerIds: [playerId],
      playerLinks: [{ playerId, nameOnCard: name }],
      ...extra,
    });
  }
  const fetchedCard = (
    cardNumber: string,
    name: string,
    ref: string,
    extra: Partial<StubCard> = {},
  ): StubCard => ({
    cardNumber,
    cardName: name,
    players: [name],
    platformRef: ref,
    sourceBscSetSlug: "anime-kanji",
    ...extra,
  });
  const build = (t: T, parallelId: Id<"selectorOptions">) =>
    t.withIdentity(ADMIN).action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

  test("a card the parallel prints with extra letters on its number is copied under the parallel's own number", async () => {
    // Jason, 2026-12-19: "Match on a different ending: same player, one number
    // is the other plus extra letters, and exactly one possible match each
    // way. The card keeps its own printed number."
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "SSSb1-AB", "Adrian Beltre");
    await playerCard(t, insert, sport, "SSSb1-PM", "Paul Molitor", { sortOrder: 1 });
    await playerCard(t, insert, sport, "SSSb1-PM", "Pedro Martinez", { sortOrder: 2 });
    bscState.cards = [
      fetchedCard("SSSb1-PMA", "Pedro Martinez", "bsc-pedro"),
      fetchedCard("SSSb1-ABA", "Adrian Beltre", "bsc-adrian"),
      fetchedCard("SSSb1-PMA", "Paul Molitor", "bsc-paul"),
    ];

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.copied).toBe(3);
    expect(result.notCopied).toBe(0);
    expect(result.added).toBeUndefined();
    expect(result.extraOnMarketplace.bsc.count).toBe(0);
    const cards = await cardsOn(t, parallelId);
    expect(cards.map((c) => [c.cardNumber, c.cardName, c.platformData.bsc?.ref]).sort()).toEqual([
      ["SSSb1-ABA", "Adrian Beltre", "bsc-adrian"],
      ["SSSb1-PMA", "Paul Molitor", "bsc-paul"],
      ["SSSb1-PMA", "Pedro Martinez", "bsc-pedro"],
    ]);
  });

  test("the marketplace's own cards no source card claims are added, and a parent card on no marketplace is still left off", async () => {
    // Jason, 2026-12-19: "Keep the parallel's unmatched cards: add them as
    // their own cards."
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "1", "Ken Griffey Jr.");
    await playerCard(t, insert, sport, "2", "Gone Player", { sortOrder: 1 });
    bscState.cards = [
      fetchedCard("1", "Ken Griffey Jr.", "bsc-1"),
      fetchedCard("77", "Only Here", "bsc-77"),
      // The same number as a source card, a different player: its own card.
      fetchedCard("2", "Someone Else", "bsc-2"),
    ];

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.copied).toBe(1);
    expect(result.notCopied).toBe(1);
    expect(result.cards.leftOff).toEqual(["#2 Gone Player"]);
    expect(result.added?.count).toBe(2);
    expect([...(result.added?.cards ?? [])].sort()).toEqual(["#2 Someone Else", "#77 Only Here"]);
    expect(result.extraOnMarketplace.bsc.count).toBe(0);
    const cards = await cardsOn(t, parallelId);
    expect(cards.map((c) => [c.cardNumber, c.platformData.bsc?.ref]).sort()).toEqual([
      ["1", "bsc-1"],
      ["2", "bsc-2"],
      ["77", "bsc-77"],
    ]);
  });

  test("a parallel with nothing copied but cards born is a real build", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "1", "Ken Griffey Jr.");
    bscState.cards = [fetchedCard("500", "Only Here", "bsc-500")];

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.copied).toBe(0);
    expect(result.notCopied).toBe(1);
    expect(result.added?.count).toBe(1);
    expect((await cardsOn(t, parallelId)).map((c) => c.cardNumber)).toEqual(["500"]);
  });

  test("a rebuild keeps a born card's SKU when its key and ref are unchanged", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "1", "Ken Griffey Jr.");
    await insertCard(t, parallelId, {
      cardNumber: "500",
      cardName: "Only Here",
      pendingPlayerNames: ["Only Here"],
      platformData: { bsc: { ref: "bsc-500", src: "b0" } },
      sku: "NB-BB-BORN-SKU",
    });
    bscState.cards = [
      fetchedCard("1", "Ken Griffey Jr.", "bsc-1"),
      fetchedCard("500", "Only Here", "bsc-500"),
    ];

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.rebuilt).toBe(true);
    expect(result.copied).toBe(1);
    expect(result.added?.count).toBe(1);
    // The old link rode along on the born card: relinked, not dropped.
    expect(result.earlierLinksMissing.bsc).toBe(0);
    expect(result.stillListedNotRelinked.bsc).toBe(0);
    const cards = await cardsOn(t, parallelId);
    const born = cards.find((c) => c.cardNumber === "500")!;
    expect(born.platformData.bsc?.ref).toBe("bsc-500");
    // Same key and same ref, exactly one each way: the SKU stays.
    expect(born.sku).toBe("NB-BB-BORN-SKU");
  });

  test("nothing copied over cards the parallel already holds is refused and deletes nothing, though unrelated marketplace cards come back", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "1", "Ken Griffey Jr.");
    await insertCard(t, parallelId, {
      cardNumber: "500",
      cardName: "Only Here",
      pendingPlayerNames: ["Only Here"],
      platformData: { bsc: { ref: "bsc-500", src: "b0" } },
      sku: "NB-BB-KEEP",
    });
    bscState.cards = [
      fetchedCard("500", "Only Here", "bsc-500"),
      fetchedCard("600", "Someone Else", "bsc-600"),
    ];

    const result = await build(t, parallelId);

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_NOTHING_MATCHED);
    const cards = await cardsOn(t, parallelId);
    expect(cards.map((c) => [c.cardNumber, c.sku])).toEqual([["500", "NB-BB-KEEP"]]);
  });

  // NEO-1107 — the name is the key across two kinds of number (letters/digits).
  test("a card BSC lists that SportLots files under another number links both: same player", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "SSSb1-AB", "Adrian Beltre");
    bscState.cards = [fetchedCard("SSSb1-AB", "Adrian Beltre", "bsc-adrian")];
    slState.bySlId["SL-PARALLEL-1"] = [fetchedCard("1", "Adrian Beltre", "sl-1")];

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.copied).toBe(1);
    expect(result.added).toBeUndefined();
    expect(result.extraOnMarketplace.sportlots.count).toBe(0);
    const cards = await cardsOn(t, parallelId);
    expect(cards).toHaveLength(1);
    expect(cards[0].cardNumber).toBe("SSSb1-AB");
    expect(cards[0].platformData.bsc?.ref).toBe("bsc-adrian");
    expect(cards[0].platformData.sportlots?.ref).toBe("sl-1");
  });

  test("a two-player card on BSC and a SportLots team-style row on the same number: one card, the row counted extra", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    const judge = await insertPlayer(t, sport, "Aaron Judge");
    const soto = await insertPlayer(t, sport, "Juan Soto");
    await insertCard(t, insert, {
      cardNumber: "200",
      cardName: "Aaron Judge / Juan Soto",
      playerIds: [judge, soto],
      playerLinks: [
        { playerId: judge, nameOnCard: "Aaron Judge" },
        { playerId: soto, nameOnCard: "Juan Soto" },
      ],
    });
    bscState.cards = [
      fetchedCard("200", "Aaron Judge / Juan Soto", "bsc-200", {
        players: ["Aaron Judge", "Juan Soto"],
      }),
    ];
    slState.bySlId["SL-PARALLEL-1"] = [
      fetchedCard("200", "Yankees Leaders", "sl-200", { players: [] }),
    ];

    const result = await build(t, parallelId);

    expect(result.copied).toBe(1);
    expect(result.added).toBeUndefined();
    expect(result.extraOnMarketplace.sportlots.count).toBe(1);
    expect(await cardsOn(t, parallelId)).toHaveLength(1);
  });

  test("a build that would make more cards than a rebuild can replace is refused before anything is deleted", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "1", "Ken Griffey Jr.");
    await insertCard(t, parallelId, { cardNumber: "1", cardName: "Old", sku: "NB-BB-OLD" });
    bscState.cards = [
      fetchedCard("1", "Ken Griffey Jr.", "bsc-1"),
      ...Array.from({ length: MAX_INSERT_CARDS_FOR_BUILD }, (_, i) =>
        fetchedCard(`X${i + 1000}`, `Extra ${i}`, `bsc-x-${i}`),
      ),
    ];

    const result = await build(t, parallelId);

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_TOO_MANY_CARDS);
    expect((await cardsOn(t, parallelId)).map((c) => c.sku)).toEqual(["NB-BB-OLD"]);
  }, 30_000);

  test("the added cards' labels are cleaned of control characters, as the extra list is", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "1", "Ken Griffey Jr.");
    bscState.cards = [
      fetchedCard("1", "Ken Griffey Jr.", "bsc-1"),
      fetchedCard("77", "Only\nHere", "bsc-77", { players: [] }),
    ];

    const result = await build(t, parallelId);

    expect(result.added?.count).toBe(1);
    expect(result.added?.cards[0]).not.toMatch(/[\u0000-\u001F]/);
  });

  test("a born card survives a rebuild: built twice, the parallel holds each card once", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "SSSb1-AB", "Adrian Beltre");
    bscState.cards = [
      fetchedCard("SSSb1-ABA", "Adrian Beltre", "bsc-adrian"),
      fetchedCard("SSSb1-ZZ", "Zed Extra", "bsc-zed"),
    ];

    await build(t, parallelId);
    const second = await build(t, parallelId);

    expect(second.status).toBe("built");
    expect(second.rebuilt).toBe(true);
    expect(second.copied).toBe(1);
    expect(second.added?.count).toBe(1);
    expect(second.earlierLinksMissing.bsc).toBe(0);
    expect(second.stillListedNotRelinked.bsc).toBe(0);
    const cards = await cardsOn(t, parallelId);
    expect(cards.map((c) => [c.cardNumber, c.platformData.bsc?.ref]).sort()).toEqual([
      ["SSSb1-ABA", "bsc-adrian"],
      ["SSSb1-ZZ", "bsc-zed"],
    ]);
  });

  test("two candidates for one card are left for the operator: neither copies, neither is added", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "SSSb1-AB", "Adrian Beltre");
    bscState.cards = [
      fetchedCard("SSSb1-ABA", "Adrian Beltre", "bsc-a"),
      fetchedCard("SSSb1-ABX", "Adrian Beltre", "bsc-x"),
    ];

    const result = await build(t, parallelId);

    // NEO-1107 — a first build with nothing to write says so and can be rerun.
    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_NOTHING_BUILT);
    expect(result.copied).toBe(0);
    // The marketplace cards it couldn't place are still named.
    expect(result.notCopied).toBe(1);
    expect(result.extraOnMarketplace.bsc.count).toBe(2);
    expect([...result.extraOnMarketplace.bsc.cards].sort()).toEqual([
      "#SSSb1-ABA Adrian Beltre",
      "#SSSb1-ABX Adrian Beltre",
    ]);
    expect(result.added).toBeUndefined();
    expect(await cardsOn(t, parallelId)).toEqual([]);
  });

  test("a first build with nothing to write fails its job with a note naming the unplaced cards", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "SSSb1-AB", "Adrian Beltre");
    bscState.cards = [
      fetchedCard("SSSb1-ABA", "Adrian Beltre", "bsc-a"),
      fetchedCard("SSSb1-ABX", "Adrian Beltre", "bsc-x"),
    ];

    const outcome = await buildParallelLeaf(
      {
        buildParallel: (args) =>
          t.withIdentity(ADMIN).action(api.parallelChecklistBuild.buildParallelChecklist, args),
      },
      parallelId,
    );

    expect(outcome).toEqual({
      kind: "failed",
      failure: `Blocked — ${BLOCKED_NOTHING_BUILT}`,
      note: {
        check: "2 marketplace cards couldn't be placed: #SSSb1-ABA Adrian Beltre, #SSSb1-ABX Adrian Beltre.",
        leftOff: "1 card from its parent is on no list for this parallel and was left off: #SSSb1-AB Adrian Beltre.",
      },
    });
  });

  test("a card BSC and SportLots both list is one added card holding both links", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "1", "Ken Griffey Jr.");
    bscState.cards = [
      fetchedCard("1", "Ken Griffey Jr.", "bsc-1"),
      fetchedCard("90", "Only Here", "bsc-90"),
    ];
    slState.bySlId["SL-PARALLEL-1"] = [
      fetchedCard("1", "Ken Griffey Jr.", "sl-1"),
      fetchedCard("90", "Only Here", "sl-90"),
    ];

    const result = await build(t, parallelId);

    expect(result.added?.count).toBe(1);
    const born = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "90")!;
    expect(born.platformData.bsc?.ref).toBe("bsc-90");
    expect(born.platformData.sportlots?.ref).toBe("sl-90");
  });

  test("a born variation takes the born card of its number as its parent", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "1", "Ken Griffey Jr.");
    bscState.cards = [
      fetchedCard("1", "Ken Griffey Jr.", "bsc-1"),
      fetchedCard("50b", "Only Here", "bsc-50b", { isVariation: true, cardVariation: "Gold" }),
      fetchedCard("50", "Only Here", "bsc-50"),
    ];

    const result = await build(t, parallelId);

    expect(result.added?.count).toBe(2);
    const cards = await cardsOn(t, parallelId);
    const parent = cards.find((c) => c.cardNumber === "50")!;
    const variation = cards.find((c) => c.cardNumber === "50b")!;
    expect(variation.variationOfCardId).toBe(parent._id);
  });

  test("born cards over several pages are each added once, a variation finding its parent on an earlier page", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "1", "Ken Griffey Jr.");
    // Two full pages of cards, then the variation (variations are born last).
    const numbers = Array.from({ length: BORN_CARDS_PER_PAGE * 2 }, (_, n) => String(100 + n));
    bscState.cards = [
      fetchedCard("1", "Ken Griffey Jr.", "bsc-1"),
      fetchedCard("100b", "Only Here 100", "bsc-100b", { isVariation: true, cardVariation: "Gold" }),
      ...numbers.map((n) => fetchedCard(n, `Only Here ${n}`, `bsc-${n}`)),
    ];

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.copied).toBe(1);
    expect(result.added?.count).toBe(numbers.length + 1);
    const cards = await cardsOn(t, parallelId);
    expect(cards.map((c) => c.cardNumber).sort()).toEqual(["1", "100b", ...numbers].sort());
    const parent = cards.find((c) => c.cardNumber === "100")!;
    const variation = cards.find((c) => c.cardNumber === "100b")!;
    expect(variation.variationOfCardId).toBe(parent._id);
  });

  test("a born card's number too long to store is left for the operator and counted", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await playerCard(t, insert, sport, "1", "Ken Griffey Jr.");
    bscState.cards = [
      fetchedCard("1", "Ken Griffey Jr.", "bsc-1"),
      fetchedCard("9".repeat(40), "Too Long", "bsc-long"),
    ];

    const result = await build(t, parallelId);

    expect(result.added).toBeUndefined();
    expect(result.extraOnMarketplace.bsc.count).toBe(1);
    expect(await cardsOn(t, parallelId)).toHaveLength(1);
  });

  test("the born pages refuse a parallel another build already filled (expectEmpty) or emptied (firstCreatedId)", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    const heldCard = await insertCard(t, parallelId, { cardNumber: "1", cardName: "Held" });
    const born = [{ cardNumber: "9", cardName: "Born", players: [] as string[] }];

    const full = await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, {
      parallelId,
      sourceId: insert,
      copies: [],
      born,
      remap: [],
      expectEmpty: true,
    });
    expect(full.changed).toBe(true);
    expect(full.bornLabels).toEqual([]);

    await t.run(async (ctx) => {
      await ctx.db.delete(heldCard);
    });
    const gone = await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, {
      parallelId,
      sourceId: insert,
      copies: [],
      born,
      remap: [],
      firstCreatedId: heldCard,
    });
    expect(gone.changed).toBe(true);
    expect(await cardsOn(t, parallelId)).toEqual([]);

    const ok = await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, {
      parallelId,
      sourceId: insert,
      copies: [],
      born,
      remap: [],
      expectEmpty: true,
    });
    expect(ok.changed).toBe(false);
    expect(ok.bornLabels).toHaveLength(1);
  });
});

describe("the running count over a real build (NEO-933)", () => {
  const { getParallelCountStart, countParallelCardsSince } = api.parallelChecklistBuild;

  test("a rebuild counts only the cards it saves: never the ones it replaces", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert, { platformData: {}, platformFacets: undefined });
    for (const n of ["1", "2", "3"]) {
      await insertCard(t, insert, { cardNumber: n, cardName: `Player ${n}` });
    }
    for (const n of ["1", "2", "8", "9"]) {
      await insertCard(t, parallelId, { cardNumber: n, cardName: `Player ${n}` });
    }

    const { after } = await asAdmin.query(getParallelCountStart, { parallelId });
    // Until the build saves its first card the four old ones count for nothing.
    expect(await asAdmin.query(countParallelCardsSince, { parallelId, after })).toEqual({
      count: 0,
      next: null,
    });

    const result = await asAdmin.action(api.parallelChecklistBuild.buildParallelChecklist, {
      parallelId,
    });

    expect(result.rebuilt).toBe(true);
    expect(await asAdmin.query(countParallelCardsSince, { parallelId, after })).toEqual({
      count: result.copied,
      next: null,
    });
    expect(result.copied).toBe(3);
  });
});
