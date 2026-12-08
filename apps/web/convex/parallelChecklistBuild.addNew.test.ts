/**
 * NEO-752 — a parallel a collector owns a card of is never rebuilt: the build
 * asks every marketplace and adds only the cards the parallel is missing.
 *
 * Jason, 2026-12-07: "If there are any listings associated with a card then we
 * should not do a full rebuild, rather we should query all marketplaces and see
 * if there are any additional new cards to add and only add those." And: "if
 * there are no cards in collection/inventories then we should just delete all
 * the cards and start a fresh sync. If there are cards in collection/inventories
 * then we should only look for new cards."
 *
 * Both adapters are replaced wholesale, as in `parallelChecklistBuild.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { normalizePlayerName } from "./players";
import {
  BLOCKED_CHANGED_NOTHING_CLEARED,
  BLOCKED_PARALLEL_TOO_MANY_CARDS,
  BLOCKED_REVIEW_OPEN,
  BLOCKED_SCANS,
  BLOCKED_SOURCE_NOT_TIDY,
  MAX_INSERT_CARDS_FOR_BUILD,
  PARALLEL_MODE_CARDS,
  blockedAllPaused,
} from "./parallelChecklistBuild";
import { insertTestCard, testCardSport } from "../lib/testing/card-row";
import type { MutationCtx } from "./_generated/server";
import { teamRowFields } from "./lib/teamRow";
import { recountCards } from "./cardCounts";
import { captureBscTeamLane, type BscTeamLaneItem } from "../lib/testing/bsc-team-lane";
import { drainScheduled } from "../lib/testing/drain-scheduled";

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

beforeEach(() => {
  bscState.success = true;
  bscState.cards = [];
  bscState.calls = [];
  bscState.duringFetch = null;
  slState.success = true;
  slState.bySlId = {};
  slState.calls = [];
  lane = captureBscTeamLane();
});

// The lane's component is not mounted here: a born card's team lookup lands in a list.
let lane: BscTeamLaneItem[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Fixture: sport → year → setName(Bowman) → variantType(Insert, tagged
// `variant`) → insert(Anime) → parallel(Anime Kanji). Named after the E2E
// fixture (F6 in the plan) on purpose.
// ---------------------------------------------------------------------------

const makeT = () => convexTest(schema, modules);
type T = ReturnType<typeof makeT>;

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

const cardsOn = (t: T, selectorOptionId: Id<"selectorOptions">) =>
  t.run(async (ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", selectorOptionId))
      .collect(),
  );


const collectedBy = (t: T, cardId: Id<"cardChecklist">, ownerId = "collector_1") =>
  t.run(async (ctx) => {
    const card = (await ctx.db.get(cardId))!;
    const home = await ctx.db.insert("collectionContainers", {
      ownerId,
      kind: "binder",
      system: "main",
      name: "Main",
      lastUpdated: SENTINEL,
    });
    return ctx.db.insert("collectionCopies", {
      ownerId,
      cardId,
      variantId: card.selectorOptionId,
      setId: card.selectorOptionId,
      homeId: home,
      quantity: 1,
      lastUpdated: SENTINEL,
    });
  });

const build = async (t: T, parallelId: Id<"selectorOptions">) => {
  const result = await t
    .withIdentity(ADMIN)
    .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });
  // A born card owing a BSC team lookup schedules one: let it land in the lane.
  await drainScheduled(t);
  return result;
};

const rowOf = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id));

/**
 * A parallel that already holds Griffey (#1, BSC ref `bsc-1`, SportLots ref
 * `sl-1`) with a collector's copy, built from an insert with Griffey and
 * Bichette (#3). Nothing is fetched yet.
 */
async function collectedParallel(t: T) {
  const { sport, insert } = await seedTree(t);
  const parallelId = await seedParallel(t, insert);
  const griffey = await insertPlayer(t, sport, "Ken Griffey Jr.");
  const bichette = await insertPlayer(t, sport, "Bo Bichette");
  await insertCard(t, insert, {
    cardNumber: "1",
    cardName: "Ken Griffey Jr.",
    playerIds: [griffey],
    playerLinks: [{ playerId: griffey, nameOnCard: "Ken Griffey Jr." }],
  });
  await insertCard(t, insert, {
    cardNumber: "3",
    cardName: "Bo Bichette",
    playerIds: [bichette],
    playerLinks: [{ playerId: bichette, nameOnCard: "Bo Bichette" }],
    sortOrder: 3,
  });
  const held = await insertCard(t, parallelId, {
    cardNumber: "1",
    cardName: "Ken Griffey Jr.",
    playerIds: [griffey],
    playerLinks: [{ playerId: griffey, nameOnCard: "Ken Griffey Jr." }],
    platformData: {
      bsc: { ref: "bsc-1", src: "b0" },
      sportlots: { ref: "sl-1", src: "s0" },
    },
    sku: "KEEP-SKU-1",
    listingTitle: "Held title",
  });
  await t.run(async (ctx) => {
    await ctx.db.patch(parallelId, { cardCount: 1, nonVariationCardCount: 1 });
  });
  await collectedBy(t, held);
  const bscGriffey: StubCard = {
    cardNumber: "1",
    cardName: "Ken Griffey Jr.",
    players: ["Ken Griffey Jr."],
    platformRef: "bsc-1",
    sourceBscSetSlug: "anime-kanji",
  };
  const slGriffey: StubCard = { ...bscGriffey, platformRef: "sl-1" };
  return { sport, insert, parallelId, held, griffey, bichette, bscGriffey, slGriffey };
}

// ---------------------------------------------------------------------------

describe("buildParallelChecklist — a collected parallel adds only its new cards", () => {
  test("nothing is deleted, the held rows stay identical, and the missing cards arrive", async () => {
    const t = convexTest(schema, modules);
    const { sport, parallelId, held, bichette, bscGriffey, slGriffey } = await collectedParallel(t);
    const hutchinson = await insertPlayer(t, sport, "Aidan Hutchinson");
    bscState.cards = [
      bscGriffey,
      // Source card #3 is not on the parallel: copied.
      { cardNumber: "3", cardName: "Bo Bichette", players: ["Bo Bichette"], platformRef: "bsc-3" },
      // No source card: born from the marketplace row, one named player found
      // and one name nobody in NB answers to.
      {
        cardNumber: "142",
        cardName: "Aidan Hutchinson",
        players: ["Aidan Hutchinson", "Zed Nobody"],
        platformRef: "bsc-142",
        sourceBscSetSlug: "anime-kanji",
      },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];
    const before = await rowOf(t, held);

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.mode).toBe("addNew");
    expect(result.rebuilt).toBe(false);
    expect(result.deletedCount).toBeUndefined();
    expect(result.copied).toBe(2);
    expect(result.added?.count).toBe(2);
    expect(result.added?.cards).toEqual(["#3 Bo Bichette", "#142 Aidan Hutchinson"]);
    expect(result.alreadyHere).toEqual({ bsc: 1, sportlots: 1 });
    expect(result.ties?.bsc.count).toBe(0);
    expect(result.sidesFetched.sort()).toEqual(["bsc", "sportlots"]);

    // The held card is exactly what it was: SKU, links, title, counts.
    expect(await rowOf(t, held)).toEqual(before);
    const cards = await cardsOn(t, parallelId);
    expect(cards).toHaveLength(3);

    // The copy of source card #3.
    const copy = cards.find((c) => c.cardNumber === "3")!;
    expect(copy.platformData.bsc).toEqual({ ref: "bsc-3", src: "b0" });
    expect(copy.playerIds).toEqual([bichette]);
    expect(copy.selectorOptionId).toBe(parallelId);

    // The born card.
    const born = cards.find((c) => c.cardNumber === "142")!;
    expect(born.cardName).toBe("Aidan Hutchinson");
    expect(born.platformData.bsc).toEqual({ ref: "bsc-142", src: "b0" });
    expect(born.sportId).toBe(sport);
    expect(born.sku).toBeTruthy();
    expect(born.playerIds).toEqual([hutchinson]);
    expect(born.playerLinks).toEqual([{ playerId: hutchinson, nameOnCard: "Aidan Hutchinson" }]);
    expect(born.pendingPlayerNames).toEqual(["Zed Nobody"]);
    expect(born.listingNamedPlayer).toBe(true);
    expect(born.variationOfCardId).toBeUndefined();
    // After the parallel's last card.
    expect(born.sortOrder).toBeGreaterThan(Math.max(...cards.filter((c) => c !== born).map((c) => c.sortOrder)));

    // The parallel's count moved by the two added cards, and is the true count.
    const row = (await t.run((ctx) => ctx.db.get(parallelId)))!;
    expect(row.cardCount).toBe(3);
    const truth = await t.run(async (ctx) => (await recountCards(ctx, parallelId))!);
    expect({ cardCount: row.cardCount, nonVariationCardCount: row.nonVariationCardCount }).toEqual(truth);
  });

  test("a printed name two NB players answer to stays a pending name, never a guess", async () => {
    const t = convexTest(schema, modules);
    const { sport, parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    await insertPlayer(t, sport, "Jay Smith");
    await t.run(async (ctx) => {
      await ctx.db.insert("players", {
        name: "Jay Smith",
        nameNormalized: normalizePlayerName("Jay Smith"),
        sportId: sport,
        birthYear: 1950,
        lastUpdated: SENTINEL,
      });
    });
    bscState.cards = [
      bscGriffey,
      { cardNumber: "77", cardName: "Jay Smith", players: ["Jay Smith"], platformRef: "bsc-77" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    const result = await build(t, parallelId);

    expect(result.added?.count).toBe(1);
    const born = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "77")!;
    expect(born.playerIds ?? []).toEqual([]);
    expect(born.pendingPlayerNames).toEqual(["Jay Smith"]);
  });

  test("a born card takes the parallel's set team, and a BSC-linked one with none is queued for its team lookup", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    bscState.cards = [
      bscGriffey,
      { cardNumber: "142", cardName: "Aidan Hutchinson", players: ["Aidan Hutchinson"], platformRef: "bsc-142" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    await build(t, parallelId);
    await drainScheduled(t);

    const born = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "142")!;
    expect(born.teamOnCardIds ?? []).toEqual([]);
    expect(lane.some((l) => l.item.cardChecklistId === born._id)).toBe(true);

    // The parallel's own set-level team goes on the next card born, and no lookup is owed.
    const team = await t.run(async (ctx) => {
      const sportId = await testCardSport(ctx, parallelId);
      const id = await ctx.db.insert("teams", {
        ...teamRowFields({ location: "Seattle", name: "Mariners" }),
        sportId,
        lastUpdated: SENTINEL,
      });
      await ctx.db.patch(parallelId, { teamIds: [id] });
      return id;
    });
    bscState.cards = [
      ...bscState.cards,
      { cardNumber: "143", cardName: "Another Name", players: [], platformRef: "bsc-143" },
    ];
    lane.length = 0;
    await build(t, parallelId);
    await drainScheduled(t);
    const next = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "143")!;
    expect(next.teamOnCardIds).toEqual([team]);
    expect(lane.some((l) => l.item.cardChecklistId === next._id)).toBe(false);
  });

  test("a second run adds nothing", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    bscState.cards = [
      bscGriffey,
      { cardNumber: "3", cardName: "Bo Bichette", players: ["Bo Bichette"], platformRef: "bsc-3" },
      { cardNumber: "142", cardName: "Aidan Hutchinson", players: ["Aidan Hutchinson"], platformRef: "bsc-142" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    expect((await build(t, parallelId)).added?.count).toBe(2);
    const afterFirst = await cardsOn(t, parallelId);
    const second = await build(t, parallelId);

    expect(second.status).toBe("built");
    expect(second.mode).toBe("addNew");
    expect(second.added).toEqual({ count: 0, cards: [] });
    expect(second.alreadyHere).toEqual({ bsc: 3, sportlots: 1 });
    expect(await cardsOn(t, parallelId)).toEqual(afterFirst);
  });

  test("the add page is idempotent: a card already holding the ref is skipped", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, insert } = await collectedParallel(t);
    const page = () =>
      t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, {
        parallelId,
        sourceId: insert,
        copies: [],
        born: [
          {
            cardNumber: "142",
            cardName: "Aidan Hutchinson",
            players: [],
            bsc: { ref: "bsc-142", setId: "anime-kanji" },
          },
        ],
        remap: [],
      });
    const first = await page();
    expect(first.bornLabels).toEqual(["#142 Aidan Hutchinson"]);
    const again = await page();
    expect(again.bornLabels).toEqual([]);
    expect(again.alreadyHeld).toBe(1);
    expect(await cardsOn(t, parallelId)).toHaveLength(2);
  });

  test("a marketplace card that may already be here is left for the operator", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    bscState.cards = [
      bscGriffey,
      // The same card again under another ref: the source card it pairs with is already here.
      { ...bscGriffey, platformRef: "bsc-1-again" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    const result = await build(t, parallelId);

    expect(result.added?.count).toBe(0);
    expect(result.ties?.bsc).toEqual({ count: 1, cards: ["#1 Ken Griffey Jr."] });
    expect(await cardsOn(t, parallelId)).toHaveLength(1);
  });

  test("a paused side is skipped and reported, and a held link on it blocks nothing", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey } = await collectedParallel(t);
    bscState.cards = [
      bscGriffey,
      { cardNumber: "3", cardName: "Bo Bichette", players: ["Bo Bichette"], platformRef: "bsc-3" },
    ];
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "sportlots");

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.mode).toBe("addNew");
    expect(result.sidesFetched).toEqual(["bsc"]);
    expect(result.sidesSkipped).toEqual(["sportlots"]);
    expect(slState.calls).toHaveLength(0);
    expect(result.added?.count).toBe(1);
    expect(await cardsOn(t, parallelId)).toHaveLength(2);
  });

  test("a side that fails writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, held } = await collectedParallel(t);
    bscState.success = false;
    const before = await cardsOn(t, parallelId);

    const result = await build(t, parallelId);

    expect(result.status).toBe("blocked");
    expect(result.mode).toBe("addNew");
    expect(await cardsOn(t, parallelId)).toEqual(before);
    expect(await rowOf(t, held)).toEqual(before[0]);
  });

  test("every owned side paused still refuses, as a rebuild does", async () => {
    const t = convexTest(schema, modules);
    const { parallelId } = await collectedParallel(t);
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "sportlots,buysportscards");

    const result = await build(t, parallelId);

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(blockedAllPaused(["bsc", "sportlots"]));
  });

  test("scans alone still block; scans beside a collected card take the add path", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });
    const scanned = await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Someone",
      platformData: { bsc: { ref: "bsc-1", src: "b0" } },
      imageUrls: { front: "https://example.invalid/front.jpg" },
    });
    bscState.cards = [
      { cardNumber: "1", cardName: "Someone", platformRef: "bsc-1" },
      { cardNumber: "9", cardName: "Someone Else", platformRef: "bsc-9" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [];

    const refused = await build(t, parallelId);
    expect(refused.status).toBe("blocked");
    expect(refused.blockedReason).toBe(BLOCKED_SCANS);
    expect(await cardsOn(t, parallelId)).toHaveLength(1);

    await collectedBy(t, scanned);
    const added = await build(t, parallelId);
    expect(added.status).toBe("built");
    expect(added.mode).toBe("addNew");
    expect(added.added?.count).toBe(1);
    expect(await cardsOn(t, parallelId)).toHaveLength(2);
  });

  test("a live review on the parallel still blocks", async () => {
    const t = convexTest(schema, modules);
    const { parallelId } = await collectedParallel(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("checklistCandidates", {
        selectorOptionId: parallelId,
        batchId: "batch-1",
        createdByUserId: "someone",
        cardNumber: "1",
        cardName: "Someone",
        platformData: {},
        bucket: "matched",
        stem: "1",
        status: "ready",
        lastUpdated: Date.now(),
      });
    });
    bscState.cards = [];

    const result = await build(t, parallelId);

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_REVIEW_OPEN);
    expect(await cardsOn(t, parallelId)).toHaveLength(1);
  });

  test("a source that is not tidy still holds the build back", async () => {
    const t = convexTest(schema, modules);
    const { insert, parallelId } = await collectedParallel(t);
    await insertCard(t, insert, { cardNumber: "5", cardName: "Pink", teamOnCardIds: [] });

    const result = await build(t, parallelId);

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_SOURCE_NOT_TIDY);
  });

  test("more cards than one build holds still refuses", async () => {
    const t = convexTest(schema, modules);
    const { parallelId } = await collectedParallel(t);
    await t.run(async (ctx) => {
      for (let i = 0; i < MAX_INSERT_CARDS_FOR_BUILD; i++) {
        await insertTestCard(ctx, {
          selectorOptionId: parallelId,
          cardNumber: `X${i}`,
          cardName: `Filler ${i}`,
          platformData: {},
          sortOrder: i + 10,
          lastUpdated: SENTINEL,
        });
      }
    });

    const result = await build(t, parallelId);

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_PARALLEL_TOO_MANY_CARDS);
    expect(result.mode).toBe("addNew");
  }, 60_000);
});

describe("buildParallelChecklist — nothing collected is still a full rebuild", () => {
  test("replaces the cards, as before, and says it rebuilt", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });
    const old = await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Someone",
      platformData: {
        bsc: { ref: "bsc-1", src: "b0" },
        sportlots: { ref: "sl-1", src: "s0" },
      },
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Someone", platformRef: "bsc-1" }];
    slState.bySlId["SL-PARALLEL-1"] = [{ cardNumber: "1", cardName: "Someone", platformRef: "sl-1" }];

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.mode).toBe("rebuild");
    expect(result.rebuilt).toBe(true);
    expect(result.added).toBeUndefined();
    expect(await rowOf(t, old)).toBeNull();
    expect(await cardsOn(t, parallelId)).toHaveLength(1);
  });
});

describe("a collector who arrives mid-build", () => {
  test("a rebuild planned before the collector came deletes nothing", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });
    const old = await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Someone",
      platformData: {
        bsc: { ref: "bsc-1", src: "b0" },
        sportlots: { ref: "sl-1", src: "s0" },
      },
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Someone", platformRef: "bsc-1" }];
    slState.bySlId["SL-PARALLEL-1"] = [{ cardNumber: "1", cardName: "Someone", platformRef: "sl-1" }];
    // Between the block check and the delete: the card is collected.
    bscState.duringFetch = async () => {
      await collectedBy(t, old);
    };

    const result = await build(t, parallelId);

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_CHANGED_NOTHING_CLEARED);
    expect(result.deletedCount).toBeUndefined();
    expect(await rowOf(t, old)).not.toBeNull();
  });
});

describe("the list and the mode query know a collected parallel", () => {
  test("getParallelsForBuild reports addOnly in place of a block, scans and cross-listing beside it included", async () => {
    const t = convexTest(schema, modules);
    const { insert, parallelId, held } = await collectedParallel(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(held, { imageUrls: { front: "https://example.invalid/front.jpg" } });
    });

    const list = await t
      .withIdentity(ADMIN)
      .query(api.parallelChecklistBuild.getParallelsForBuild, { insertId: insert });

    expect(list.parallels).toHaveLength(1);
    expect(list.parallels[0].addOnly).toBe(true);
    expect(list.parallels[0].blocked).toBeUndefined();
    expect(list.parallels[0]._id).toBe(parallelId);
  });

  test("an uncollected parallel with scans is still blocked, with no addOnly", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Someone",
      imageUrls: { front: "https://example.invalid/front.jpg" },
    });

    const list = await t
      .withIdentity(ADMIN)
      .query(api.parallelChecklistBuild.getParallelsForBuild, { insertId: insert });

    expect(list.parallels[0].blocked).toBe(BLOCKED_SCANS);
    expect(list.parallels[0].addOnly).toBeUndefined();
  });

  test("getParallelBuildMode answers addOnly for a collected parallel only", async () => {
    const t = convexTest(schema, modules);
    const { parallelId } = await collectedParallel(t);
    const { insert } = await seedTree(t);
    const plain = await seedParallel(t, insert, { value: "Plain" });
    await insertCard(t, plain, { cardNumber: "1", cardName: "Someone" });

    const mode = (id: Id<"selectorOptions">) =>
      t.withIdentity(ADMIN).query(api.parallelChecklistBuild.getParallelBuildMode, { parallelId: id });

    expect(await mode(parallelId)).toEqual({ addOnly: true });
    expect(await mode(plain)).toEqual({ addOnly: false });
  });

  test("getParallelBuildMode reads a bounded sample: a collected card past it is the build's to find", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await t.run(async (ctx) => {
      for (let i = 0; i < PARALLEL_MODE_CARDS; i++) {
        await insertTestCard(ctx, {
          selectorOptionId: parallelId,
          cardNumber: String(i + 1),
          cardName: `Filler ${i}`,
          platformData: {},
          sortOrder: i,
          lastUpdated: SENTINEL,
        });
      }
    });
    const late = await insertCard(t, parallelId, {
      cardNumber: "999",
      cardName: "Late",
      sortOrder: 999,
    });
    await collectedBy(t, late);

    const mode = await t
      .withIdentity(ADMIN)
      .query(api.parallelChecklistBuild.getParallelBuildMode, { parallelId });

    expect(mode).toEqual({ addOnly: false });
  });
});
