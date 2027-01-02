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
import { setRowChecklistSections } from "./lib/publishedChecklistSections";
import { findSetYearForSelectorOption } from "./lib/selectorAncestry";
import {
  BLOCKED_CHANGED_NOTHING_CLEARED,
  BLOCKED_PARALLEL_TOO_MANY_CARDS,
  BLOCKED_REVIEW_OPEN,
  BLOCKED_SCANS,
  BLOCKED_SOURCE_NOT_TIDY,
  MAX_INSERT_CARDS_FOR_BUILD,
  bornCardQueryReserve,
  PARALLEL_MODE_CARDS,
  blockedAllPaused,
} from "./parallelChecklistBuild";
import { TEAM_SUGGESTION_LINKS_PER_PLAYER } from "./cardChecklist";
import { MAX_CARD_PLAYERS } from "./lib/splitPlayerNames";
import { MAX_CARD_TEAMS } from "./features/cardAttention";
import { MAX_CARD_NUMBER_LENGTH } from "./selectorOptions";
import { insertTestCard, testCardSport } from "../lib/testing/card-row";
import type { MutationCtx } from "./_generated/server";
import { teamRowFields } from "./lib/teamRow";
import { normalizeTeamName } from "./teams";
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
  teams?: string[];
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

// NEO-752 — a test may shrink the page's card-year team read ceiling (never
// raise it), to end a born page on it as a busy set would.
const yearBudget = vi.hoisted(() => ({
  value: undefined as number | undefined,
  /** NEO-873 — lowers the per-name ceiling (`perName`, lower-only) the same way. */
  perName: undefined as number | undefined,
}));
vi.mock("./players", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./players")>();
  return {
    ...actual,
    createCardYearTeamCache: (opts?: { budget?: number; perName?: number }) =>
      actual.createCardYearTeamCache({
        ...opts,
        ...(yearBudget.value !== undefined ? { budget: yearBudget.value } : {}),
        ...(yearBudget.perName !== undefined ? { perName: yearBudget.perName } : {}),
      }),
  };
});

beforeEach(() => {
  yearBudget.value = undefined;
  yearBudget.perName = undefined;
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
  test("the running count is the cards it added, and nothing when it adds none (NEO-933)", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];
    const { getParallelCountStart, countParallelCardsSince } = api.parallelChecklistBuild;
    const countOver = async () => {
      const asAdmin = t.withIdentity(ADMIN);
      const { after } = await asAdmin.query(getParallelCountStart, { parallelId });
      const result = await build(t, parallelId);
      expect(result.mode).toBe("addNew");
      const { count } = await asAdmin.query(countParallelCardsSince, { parallelId, after });
      return { count, added: result.added?.count };
    };

    bscState.cards = [bscGriffey];
    expect(await countOver()).toEqual({ count: 0, added: 0 });

    bscState.cards = [
      bscGriffey,
      { cardNumber: "3", cardName: "Bo Bichette", players: ["Bo Bichette"], platformRef: "bsc-3" },
      { cardNumber: "142", cardName: "Zed Nobody", players: ["Zed Nobody"], platformRef: "bsc-142" },
    ];
    // The card it already held is not in the count.
    expect(await countOver()).toEqual({ count: 2, added: 2 });
  });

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
      // Another listing of the same card: the source card it pairs with is
      // already here. (NEO-1107: rows equal in everything but the ref are one.)
      { ...bscGriffey, platformRef: "bsc-1-again", attributes: ["SN"] },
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

// ---------------------------------------------------------------------------
// Audit fixes: a born card is the commit's card; a copy's number is the
// rebuild's; the button's expected mode is honoured.
// ---------------------------------------------------------------------------

/** Upload one section to the set's checklist and link the parallel's row to it. */
async function linkChecklist(
  t: T,
  setId: Id<"selectorOptions">,
  rowId: Id<"selectorOptions">,
  rows: Array<{ number: string; players: string[]; teams: string[] }>,
) {
  const who = t.withIdentity(ADMIN);
  const { checklistId } = await who.mutation(api.publishedChecklists.start, {
    setId,
    fileName: "checklist.csv",
    format: "csv",
  });
  await who.mutation(api.publishedChecklists.addSections, {
    checklistId,
    firstOrdinal: 0,
    sections: [{ name: "Chrome", rows }],
  });
  await who.mutation(api.publishedChecklists.finish, {
    checklistId,
    sectionCount: 1,
    rowCount: rows.length,
  });
  await t.run((ctx) =>
    setRowChecklistSections(ctx, { rowId, setId, keys: ["Chrome"], userId: ADMIN.subject }),
  );
}

describe("a card born from a marketplace row is the checklist commit's card", () => {
  test("its number is the marketplace's, trimmed, with the parallel's prefix kept", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    await t.run((ctx) => ctx.db.patch(parallelId, { metadata: { cardNumberPrefix: "CH-" } }));
    bscState.cards = [
      bscGriffey,
      { cardNumber: " CH-142 ", cardName: "Aidan Hutchinson", players: ["Aidan Hutchinson"], platformRef: "bsc-142" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [
      slGriffey,
      { cardNumber: "142", cardName: "Aidan Hutchinson", players: ["Aidan Hutchinson"], platformRef: "sl-142" },
    ];

    const result = await build(t, parallelId);

    expect(result.added?.cards).toEqual(["#CH-142 Aidan Hutchinson"]);
    const born = (await cardsOn(t, parallelId)).find((c) => c.cardName === "Aidan Hutchinson")!;
    // The lettered number across sides, never stripped to "142".
    expect(born.cardNumber).toBe("CH-142");
    expect(born.platformData.bsc?.ref).toBe("bsc-142");
    expect(born.platformData.sportlots?.ref).toBe("sl-142");
  });

  test("a name past 120 characters is stored as the adapter gave it: the build finishes and the others are added", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    const longName = "A".repeat(121);
    bscState.cards = [
      bscGriffey,
      { cardNumber: "142", cardName: longName, players: [], platformRef: "bsc-142" },
      { cardNumber: "3", cardName: "Bo Bichette", players: ["Bo Bichette"], platformRef: "bsc-3" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.added?.count).toBe(2);
    const cards = await cardsOn(t, parallelId);
    expect(cards.find((c) => c.cardNumber === "142")?.cardName).toBe(longName);
    expect(cards.some((c) => c.cardNumber === "3")).toBe(true);
  });

  test("a team the listing prints holds the parallel's set team back and waits for the operator", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    await t.run(async (ctx) => {
      const sportId = await testCardSport(ctx, parallelId);
      const id = await ctx.db.insert("teams", {
        ...teamRowFields({ location: "Seattle", name: "Mariners" }),
        sportId,
        lastUpdated: SENTINEL,
      });
      await ctx.db.patch(parallelId, { teamIds: [id] });
    });
    bscState.cards = [
      bscGriffey,
      {
        cardNumber: "142",
        cardName: "Aidan Hutchinson",
        players: ["Aidan Hutchinson"],
        teams: ["Detroit Lions"],
        platformRef: "bsc-142",
      },
      { cardNumber: "143", cardName: "Another Name", players: [], platformRef: "bsc-143" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    await build(t, parallelId);

    const cards = await cardsOn(t, parallelId);
    const named = cards.find((c) => c.cardNumber === "142")!;
    // The listing names a team: no different one is written, the name is pending.
    expect(named.teamOnCardIds ?? []).toEqual([]);
    expect(named.pendingTeamNames).toEqual(["Detroit Lions"]);
    // A card whose listing names none still takes the parallel's team.
    const plain = cards.find((c) => c.cardNumber === "143")!;
    expect(plain.teamOnCardIds).toHaveLength(1);
    expect(plain.pendingTeamNames ?? []).toEqual([]);
  });

  test("a name two players answer to resolves when the set's year leaves exactly one", async () => {
    const t = convexTest(schema, modules);
    const { sport, parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    const teamId = await t.run(async (ctx) => neutralTeam(ctx, parallelId));
    const smith = (teamYears: Array<{ fromYear: number; toYear: number }>) =>
      t.run((ctx) =>
        ctx.db.insert("players", {
          name: "Jay Smith",
          nameNormalized: normalizePlayerName("Jay Smith"),
          sportId: sport,
          teamYears: teamYears.map((y) => ({ teamId, ...y })),
          lastUpdated: SENTINEL,
        }),
      );
    const modern = await smith([{ fromYear: 2018, toYear: 2026 }]);
    await smith([{ fromYear: 1930, toYear: 1936 }]);
    bscState.cards = [
      bscGriffey,
      { cardNumber: "77", cardName: "Jay Smith", players: ["Jay Smith"], platformRef: "bsc-77" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    await build(t, parallelId);

    const born = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "77")!;
    expect(born.playerIds).toEqual([modern]);
    expect(born.pendingPlayerNames ?? []).toEqual([]);
  });

  test("a born card whose title still fails is counted in titlesToFix", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    // Past the title cap after every cut: a name with no room to shorten.
    const huge = Array.from({ length: 12 }, (_, i) => `Wordynameparticle${i}`).join(" ");
    bscState.cards = [
      bscGriffey,
      { cardNumber: "142", cardName: huge, players: [], platformRef: "bsc-142" },
      { cardNumber: "143", cardName: "Fits", players: [], platformRef: "bsc-143" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    const result = await build(t, parallelId);

    expect(result.added?.count).toBe(2);
    expect(result.titlesToFix).toBe(1);
  });

  test("a variation born under a parent already on the parallel is parented to it, by number stem", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, held, bscGriffey, slGriffey } = await collectedParallel(t);
    bscState.cards = [
      bscGriffey,
      {
        cardNumber: "1b",
        cardName: "Ken Griffey Jr.",
        players: ["Ken Griffey Jr."],
        isVariation: true,
        cardVariation: "Sliding",
        platformRef: "bsc-1b",
        sourceBscSetSlug: "anime-kanji",
      },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    await build(t, parallelId);

    const variation = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "1b")!;
    expect(variation.variationOfCardId).toBe(held);
  });

  test("a variation is parented only within its own marketplace set (the commit's partition)", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    bscState.cards = [
      bscGriffey,
      {
        cardNumber: "1b",
        cardName: "Ken Griffey Jr.",
        players: ["Ken Griffey Jr."],
        isVariation: true,
        cardVariation: "Sliding",
        platformRef: "bsc-1b",
        // Another marketplace set: the held #1 is a different set's card.
        sourceBscSetSlug: "some-other-set",
      },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    await build(t, parallelId);

    const variation = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "1b")!;
    expect(variation.variationOfCardId).toBeUndefined();
  });

  test("the parallel's own cards report the marketplace set their stored link came from", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, held } = await collectedParallel(t);

    const page = await t.query(internal.parallelChecklistBuild.loadParallelCardsForLink, {
      parallelId,
      cursor: null,
    });

    // BSC's slot b0 on the parallel is "anime-kanji".
    expect(page.cards.find((c) => c._id === held)?.setId).toBe("anime-kanji");
  });

  test("a variation born beside its own parent in the same set is parented to it", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    bscState.cards = [
      bscGriffey,
      { cardNumber: "77", cardName: "Jay Born", players: [], platformRef: "bsc-77", sourceBscSetSlug: "anime-kanji" },
      {
        cardNumber: "77b",
        cardName: "Jay Born",
        players: [],
        isVariation: true,
        cardVariation: "Sliding",
        platformRef: "bsc-77b",
        sourceBscSetSlug: "anime-kanji",
      },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    await build(t, parallelId);

    const cards = await cardsOn(t, parallelId);
    const parent = cards.find((c) => c.cardNumber === "77")!;
    expect(cards.find((c) => c.cardNumber === "77b")!.variationOfCardId).toBe(parent._id);
  });
});

describe("a copy keeps the rebuild's number rule", () => {
  /** The source card #89B-1 lettered, the marketplace's "1" paired by prefix, the checklist row "89M-1". */
  async function scenario(collected: boolean) {
    const t = convexTest(schema, modules);
    const { sport, setName, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    const griffey = await insertPlayer(t, sport, "Ken Griffey Jr.");
    await insertCard(t, insert, {
      cardNumber: "89B-1",
      cardName: "Ken Griffey Jr.",
      playerIds: [griffey],
      playerLinks: [{ playerId: griffey, nameOnCard: "Ken Griffey Jr." }],
    });
    if (collected) {
      const held = await insertCard(t, parallelId, {
        cardNumber: "500",
        cardName: "Someone Else",
        platformData: { bsc: { ref: "bsc-500", src: "b0" } },
      });
      await collectedBy(t, held);
      bscState.cards.push({ cardNumber: "500", cardName: "Someone Else", platformRef: "bsc-500" });
    }
    await linkChecklist(t, setName, parallelId, [
      { number: "89M-1", players: ["Ken Griffey Jr."], teams: [] },
    ]);
    bscState.cards.push({
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      players: ["Ken Griffey Jr."],
      platformRef: "bsc-1",
      sourceBscSetSlug: "anime-kanji",
    });
    const result = await build(t, parallelId);
    const cards = await cardsOn(t, parallelId);
    return { result, number: cards.find((c) => c.platformData.bsc?.ref === "bsc-1")?.cardNumber };
  }

  test("a prefix pair that kept the source's number is not renumbered from the checklist row, as the rebuild does not", async () => {
    const rebuild = await scenario(false);
    bscState.cards = [];
    const added = await scenario(true);

    expect(rebuild.result.mode).toBe("rebuild");
    expect(added.result.mode).toBe("addNew");
    expect(added.number).toBeDefined();
    expect(added.number).toBe(rebuild.number);
    expect(rebuild.number).toBe("89B-1");
  });
});

describe("NEO-1109 — a marketplace number that differs from the checklist row's only by capitals", () => {
  /** By default: source card #89B-12, the marketplace's "pm-12" paired by prefix, checklist row "PM-12". */
  async function scenario(
    collected: boolean,
    numbers = { source: "89B-12", marketplace: "pm-12", row: "PM-12" },
  ) {
    const t = convexTest(schema, modules);
    const { sport, setName, insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    const griffey = await insertPlayer(t, sport, "Ken Griffey Jr.");
    await insertCard(t, insert, {
      cardNumber: numbers.source,
      cardName: "Ken Griffey Jr.",
      playerIds: [griffey],
      playerLinks: [{ playerId: griffey, nameOnCard: "Ken Griffey Jr." }],
    });
    if (collected) {
      const held = await insertCard(t, parallelId, {
        cardNumber: "500",
        cardName: "Someone Else",
        platformData: { bsc: { ref: "bsc-500", src: "b0" } },
      });
      await collectedBy(t, held);
      bscState.cards.push({ cardNumber: "500", cardName: "Someone Else", platformRef: "bsc-500" });
    }
    await linkChecklist(t, setName, parallelId, [
      { number: numbers.row, players: ["Ken Griffey Jr."], teams: [] },
    ]);
    bscState.cards.push({
      cardNumber: numbers.marketplace,
      cardName: "Ken Griffey Jr.",
      players: ["Ken Griffey Jr."],
      platformRef: "bsc-1",
      sourceBscSetSlug: "anime-kanji",
    });
    const result = await build(t, parallelId);
    const cards = await cardsOn(t, parallelId);
    return { result, number: cards.find((c) => c.platformData.bsc?.ref === "bsc-1")?.cardNumber };
  }

  test("a rebuilt copy stores the checklist row's spelling", async () => {
    const { result, number } = await scenario(false);
    expect(result.mode).toBe("rebuild");
    expect(number).toBe("PM-12");
  });

  test("a copy added to a collected parallel stores the checklist row's spelling", async () => {
    const { result, number } = await scenario(true);
    expect(result.mode).toBe("addNew");
    expect(number).toBe("PM-12");
  });

  test.each([
    ["rebuild", false],
    ["addNew", true],
  ] as const)("%s: a source card and a marketplace both spelled 12a take the row's 12A", async (mode, collected) => {
    const { result, number } = await scenario(collected, { source: "12a", marketplace: "12a", row: "12A" });
    expect(result.mode).toBe(mode);
    expect(number).toBe("12A");
  });
});

describe("a build asked to only look for new cards never turns into a replacement", () => {
  test("nothing is collected any more: blocked, nothing deleted or written", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t);
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Someone" });
    const old = await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Someone",
      platformData: { bsc: { ref: "bsc-1", src: "b0" } },
    });
    bscState.cards = [{ cardNumber: "1", cardName: "Someone", platformRef: "bsc-1" }];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, {
        parallelId,
        expectMode: "addNew",
      });

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_CHANGED_NOTHING_CLEARED);
    expect(result.deletedCount).toBeUndefined();
    expect(bscState.calls).toHaveLength(0);
    expect(await rowOf(t, old)).not.toBeNull();
    expect(await cardsOn(t, parallelId)).toHaveLength(1);
  });

  test("a collected parallel still adds when the button expected it", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    bscState.cards = [
      bscGriffey,
      { cardNumber: "3", cardName: "Bo Bichette", players: ["Bo Bichette"], platformRef: "bsc-3" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    const result = await t
      .withIdentity(ADMIN)
      .action(api.parallelChecklistBuild.buildParallelChecklist, {
        parallelId,
        expectMode: "addNew",
      });
    await drainScheduled(t);

    expect(result.status).toBe("built");
    expect(result.mode).toBe("addNew");
    expect(result.added?.count).toBe(1);
  });
});

describe("a variation copy whose parent is already on the parallel", () => {
  async function withSourceVariation(t: T) {
    const fixture = await collectedParallel(t);
    const parent = (await cardsOn(t, fixture.insert)).find((c) => c.cardNumber === "1")!;
    await insertCard(t, fixture.insert, {
      cardNumber: "1b",
      cardName: "Ken Griffey Jr.",
      playerIds: [fixture.griffey],
      playerLinks: [{ playerId: fixture.griffey, nameOnCard: "Ken Griffey Jr." }],
      cardVariation: "Sliding",
      variationOfCardId: parent._id,
      sortOrder: 2,
    });
    bscState.cards = [
      fixture.bscGriffey,
      {
        cardNumber: "1b",
        cardName: "Ken Griffey Jr.",
        players: ["Ken Griffey Jr."],
        isVariation: true,
        cardVariation: "Sliding",
        platformRef: "bsc-1b",
      },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [fixture.slGriffey];
    return fixture;
  }

  test("takes the card there that has its parent's key, when exactly one does", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, held } = await withSourceVariation(t);

    const result = await build(t, parallelId);

    expect(result.added?.cards).toEqual(["#1b Ken Griffey Jr., Sliding"]);
    const copy = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "1b")!;
    expect(copy.variationOfCardId).toBe(held);
  });

  test("is left without a parent when two cards there share that key", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await withSourceVariation(t);
    await insertCard(t, parallelId, {
      cardNumber: "1",
      cardName: "Ken Griffey Jr.",
      playerIds: [griffey],
      playerLinks: [{ playerId: griffey, nameOnCard: "Ken Griffey Jr." }],
      platformData: {},
    });

    await build(t, parallelId);

    const copy = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "1b")!;
    expect(copy.variationOfCardId).toBeUndefined();
  });
});

describe("a variation born beside a parent born in the same run", () => {
  test("is parented to it, parents first", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    bscState.cards = [
      bscGriffey,
      // Listed variation first: the parent still goes in before it.
      {
        cardNumber: "40b",
        cardName: "Aidan Hutchinson",
        players: [],
        isVariation: true,
        cardVariation: "Sliding",
        platformRef: "bsc-40b",
      },
      { cardNumber: "40", cardName: "Aidan Hutchinson", players: [], platformRef: "bsc-40" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    await build(t, parallelId);

    const cards = await cardsOn(t, parallelId);
    const parent = cards.find((c) => c.cardNumber === "40")!;
    const variation = cards.find((c) => c.cardNumber === "40b")!;
    expect(variation.variationOfCardId).toBe(parent._id);
    expect(parent.variationOfCardId).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// NEO-752 — a born card takes the commit's team, fill and parent rules.
// ---------------------------------------------------------------------------

/** The reserve of a card at its caps (MAX_CARD_PLAYERS names) with the page's team allowance unspent. */
const WORST_CARD_RESERVE = bornCardQueryReserve(
  { players: Array.from({ length: MAX_CARD_PLAYERS }, (_, i) => `Name ${i}`) },
  { cardYearTeamCache: { reads: 0 } },
);

const insertTeam = (t: T, parallelId: Id<"selectorOptions">, location: string, name: string) =>
  t.run(async (ctx) =>
    ctx.db.insert("teams", {
      ...teamRowFields({ location, name }),
      sportId: await testCardSport(ctx, parallelId),
      lastUpdated: SENTINEL,
    }),
  );

describe("a born card's printed teams resolve as the commit resolves them", () => {
  test("a team NB knows is the card's team; the parallel's set team is not stamped over it", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    const mariners = await insertTeam(t, parallelId, "Seattle", "Mariners");
    const setTeam = await insertTeam(t, parallelId, "Detroit", "Tigers");
    await t.run((ctx) => ctx.db.patch(parallelId, { teamIds: [setTeam] }));
    bscState.cards = [
      bscGriffey,
      {
        cardNumber: "142",
        cardName: "Someone",
        players: [],
        teams: ["Seattle Mariners"],
        platformRef: "bsc-142",
        sourceBscSetSlug: "anime-kanji",
      },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    await build(t, parallelId);

    const born = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "142")!;
    expect(born.teamOnCardIds).toEqual([mariners]);
    expect(born.pendingTeamNames ?? []).toEqual([]);
  });

  test("only the name NB cannot place stays pending, and it holds the set team back", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    const mariners = await insertTeam(t, parallelId, "Seattle", "Mariners");
    const setTeam = await insertTeam(t, parallelId, "Detroit", "Tigers");
    await t.run((ctx) => ctx.db.patch(parallelId, { teamIds: [setTeam] }));
    bscState.cards = [
      bscGriffey,
      {
        cardNumber: "142",
        cardName: "Someone",
        players: [],
        teams: ["Seattle Mariners", "Detroit Lions"],
        platformRef: "bsc-142",
        sourceBscSetSlug: "anime-kanji",
      },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    await build(t, parallelId);

    const born = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "142")!;
    expect(born.teamOnCardIds).toEqual([mariners]);
    expect(born.pendingTeamNames).toEqual(["Detroit Lions"]);
  });

  test("NEO-743: a card born with a team and no player gets the TC chip; a player card does not", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    const mariners = await insertTeam(t, parallelId, "Seattle", "Mariners");
    bscState.cards = [
      bscGriffey,
      {
        cardNumber: "142",
        cardName: "Seattle Mariners",
        players: [],
        teams: ["Seattle Mariners"],
        platformRef: "bsc-142",
        sourceBscSetSlug: "anime-kanji",
      },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    await build(t, parallelId);

    const cards = await cardsOn(t, parallelId);
    const teamCard = cards.find((c) => c.cardNumber === "142")!;
    expect(teamCard.teamOnCardIds).toEqual([mariners]);
    expect(teamCard.attributes ?? []).toContain("TC");
    const playerCard = cards.find((c) => c.cardNumber !== "142" && (c.playerIds ?? []).length > 0)!;
    expect(playerCard).toBeDefined();
    expect(playerCard.attributes ?? []).not.toContain("TC");
  });

  test("NEO-923: a new card named after its team is TC even with the team typed as its player, and a stadium is STAD", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    const mariners = await insertTeam(t, parallelId, "Seattle", "Mariners");
    bscState.cards = [
      bscGriffey,
      {
        cardNumber: "142",
        cardName: "Seattle Mariners",
        players: ["Seattle Mariners"],
        teams: ["Seattle Mariners"],
        platformRef: "bsc-142",
        sourceBscSetSlug: "anime-kanji",
      },
      {
        cardNumber: "143",
        cardName: "T-Mobile Park",
        players: [],
        teams: [],
        platformRef: "bsc-143",
        sourceBscSetSlug: "anime-kanji",
      },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    await build(t, parallelId);

    const cards = await cardsOn(t, parallelId);
    const named = cards.find((c) => c.cardNumber === "142")!;
    expect(named.teamOnCardIds).toEqual([mariners]);
    expect(named.attributes ?? []).toContain("TC");
    const stadium = cards.find((c) => c.cardNumber === "143")!;
    expect(stadium.attributes ?? []).toEqual(["STAD"]);
    const playerCard = cards.find((c) => c.cardNumber !== "142" && c.cardNumber !== "143" && (c.playerIds ?? []).length > 0)!;
    expect(playerCard.attributes ?? []).not.toContain("STAD");
  });

  test("the printed teams are BSC's, else SportLots', never both", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    const mariners = await insertTeam(t, parallelId, "Seattle", "Mariners");
    bscState.cards = [
      bscGriffey,
      // BSC prints a team NB lacks; SportLots prints one it has.
      { cardNumber: "142", cardName: "Someone", players: [], teams: ["Detroit Lions"], platformRef: "bsc-142", sourceBscSetSlug: "anime-kanji" },
      // BSC prints none; SportLots does.
      { cardNumber: "143", cardName: "Other", players: [], platformRef: "bsc-143", sourceBscSetSlug: "anime-kanji" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [
      slGriffey,
      { cardNumber: "142", cardName: "Someone", players: [], teams: ["Seattle Mariners"], platformRef: "sl-142" },
      { cardNumber: "143", cardName: "Other", players: [], teams: ["Seattle Mariners"], platformRef: "sl-143" },
    ];

    await build(t, parallelId);

    const cards = await cardsOn(t, parallelId);
    const first = cards.find((c) => c.cardNumber === "142")!;
    expect(first.pendingTeamNames).toEqual(["Detroit Lions"]);
    expect(first.teamOnCardIds ?? []).toEqual([]);
    expect(cards.find((c) => c.cardNumber === "143")!.teamOnCardIds).toEqual([mariners]);
  });
});

describe("a born card takes the commit's team fill", () => {
  /** A stored card of the player on the insert (the node the parallel copies), with its link. */
  async function storedOnInsert(
    t: T,
    insert: Id<"selectorOptions">,
    playerId: Id<"players">,
    teamId: Id<"teams">,
  ) {
    await t.run(async (ctx) => {
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: insert,
        cardNumber: "50",
        cardName: "Stored",
        platformData: {},
        sortOrder: 9,
        lastUpdated: SENTINEL,
        playerIds: [playerId],
        teamOnCardIds: [teamId],
      });
      await ctx.db.insert("cardPlayerLinks", {
        cardChecklistId: cardId,
        playerId,
        sportId: (await testCardSport(ctx, insert))!,
      });
    });
  }
  const aidan = (cardNumber = "142"): StubCard => ({
    cardNumber,
    cardName: "Aidan Hutchinson",
    players: ["Aidan Hutchinson"],
    platformRef: `sl-${cardNumber}`,
  });

  test("the player's team on his other cards fills a teamless born card", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert, parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    const hutchinson = await insertPlayer(t, sport, "Aidan Hutchinson");
    const lions = await insertTeam(t, parallelId, "Detroit", "Lions");
    await storedOnInsert(t, insert, hutchinson, lions);
    bscState.cards = [bscGriffey];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey, aidan()];

    await build(t, parallelId);

    const born = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "142")!;
    expect(born.teamOnCardIds).toEqual([lions]);
  });

  test("his career for the set's year fills it when no stored card answers", async () => {
    const t = convexTest(schema, modules);
    const { sport, parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    const lions = await insertTeam(t, parallelId, "Detroit", "Lions");
    await t.run((ctx) =>
      ctx.db.insert("players", {
        name: "Aidan Hutchinson",
        nameNormalized: normalizePlayerName("Aidan Hutchinson"),
        sportId: sport,
        teamYears: [{ teamId: lions, fromYear: 2022, toYear: 2026 }],
        lastUpdated: SENTINEL,
      }),
    );
    bscState.cards = [bscGriffey];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey, aidan()];

    await build(t, parallelId);

    const born = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "142")!;
    expect(born.teamOnCardIds).toEqual([lions]);
  });

  test("a team the listing names (even one NB cannot place) holds the fill back", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert, parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    const hutchinson = await insertPlayer(t, sport, "Aidan Hutchinson");
    const lions = await insertTeam(t, parallelId, "Detroit", "Lions");
    await storedOnInsert(t, insert, hutchinson, lions);
    bscState.cards = [bscGriffey];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey, { ...aidan(), teams: ["Nowhere Unknowns"] }];

    await build(t, parallelId);

    const born = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "142")!;
    expect(born.teamOnCardIds ?? []).toEqual([]);
    expect(born.pendingTeamNames).toEqual(["Nowhere Unknowns"]);
  });

  test("the parallel's No Team is not filled over, and stamps the card", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert, parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    const hutchinson = await insertPlayer(t, sport, "Aidan Hutchinson");
    const lions = await insertTeam(t, parallelId, "Detroit", "Lions");
    await storedOnInsert(t, insert, hutchinson, lions);
    await t.run((ctx) =>
      ctx.db.patch(parallelId, { noTeamDefault: { setAt: SENTINEL, setByUserId: "set-by" } }),
    );
    bscState.cards = [bscGriffey];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey, aidan()];

    await build(t, parallelId);

    const born = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "142")!;
    expect(born.teamOnCardIds ?? []).toEqual([]);
    expect(born.teamNoneConfirmedAt).toBeDefined();
    expect(born.teamNoneConfirmedByUserId).toBe("set-by");
  });

  test("a sport flagged as having no teams stamps a born card whose player is that sport's (NEO-426)", async () => {
    const t = convexTest(schema, modules);
    const { sport, parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    await insertPlayer(t, sport, "Aidan Hutchinson");
    await t.run((ctx) =>
      ctx.db.patch(sport, { teamlessSport: { setAt: SENTINEL, setByUserId: "sport-owner" } }),
    );
    bscState.cards = [bscGriffey];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey, aidan()];

    await build(t, parallelId);

    const born = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "142")!;
    expect(born.teamOnCardIds ?? []).toEqual([]);
    expect(born.teamNoneConfirmedAt).toBeDefined();
    expect(born.teamNoneConfirmedByUserId).toBe("sport-owner");
  });

  test("with no such sport a teamless born card is left for the operator, unstamped", async () => {
    const t = convexTest(schema, modules);
    const { sport, parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    await insertPlayer(t, sport, "Aidan Hutchinson");
    bscState.cards = [bscGriffey];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey, aidan()];

    await build(t, parallelId);

    const born = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "142")!;
    expect(born.teamOnCardIds ?? []).toEqual([]);
    expect(born.teamNoneConfirmedAt).toBeUndefined();
  });
});

describe("a born card's numbers and name are the commit's", () => {
  test("a pair both sides print under different numbers keeps both in sourceNumbers; the same number keeps none", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    await t.run((ctx) => ctx.db.patch(parallelId, { metadata: { cardNumberPrefix: "CH-" } }));
    bscState.cards = [
      bscGriffey,
      { cardNumber: "CH-142", cardName: "Aidan Hutchinson", players: ["Aidan Hutchinson"], platformRef: "bsc-142", sourceBscSetSlug: "anime-kanji" },
      { cardNumber: "CH-150", cardName: "Same Number", players: [], platformRef: "bsc-150", sourceBscSetSlug: "anime-kanji" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [
      slGriffey,
      { cardNumber: "142", cardName: "Aidan Hutchinson", players: ["Aidan Hutchinson"], platformRef: "sl-142" },
      { cardNumber: "CH-150", cardName: "Same Number", players: [], platformRef: "sl-150" },
    ];

    await build(t, parallelId);

    const cards = await cardsOn(t, parallelId);
    const differ = cards.find((c) => c.cardNumber === "CH-142")!;
    expect(differ.sourceNumbers).toEqual({ bsc: "CH-142", sportlots: "142" });
    expect(cards.find((c) => c.cardNumber === "CH-150")!.sourceNumbers).toBeUndefined();
  });

  test("a row with no name is called by its number, whichever side printed it", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    bscState.cards = [
      bscGriffey,
      { cardNumber: "143", cardName: "", players: [], platformRef: "bsc-143", sourceBscSetSlug: "anime-kanji" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [
      slGriffey,
      { cardNumber: "144", cardName: "", players: [], platformRef: "sl-144" },
    ];

    await build(t, parallelId);

    const cards = await cardsOn(t, parallelId);
    expect(cards.find((c) => c.cardNumber === "143")!.cardName).toBe("Card #143");
    expect(cards.find((c) => c.cardNumber === "144")!.cardName).toBe("Card #144");
  });

  test("a number past the cap is not born: it is left to the operator as a tie, and the build does not throw", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    const atCap = "9".repeat(MAX_CARD_NUMBER_LENGTH);
    const pastCap = "8".repeat(MAX_CARD_NUMBER_LENGTH + 1);
    bscState.cards = [
      bscGriffey,
      { cardNumber: atCap, cardName: "At The Cap", players: [], platformRef: "bsc-cap", sourceBscSetSlug: "anime-kanji" },
      { cardNumber: pastCap, cardName: "Past The Cap", players: [], platformRef: "bsc-long", sourceBscSetSlug: "anime-kanji" },
    ];
    slState.bySlId["SL-PARALLEL-1"] = [
      slGriffey,
      { cardNumber: "7".repeat(MAX_CARD_NUMBER_LENGTH + 5), cardName: "Long On SportLots", players: [], platformRef: "sl-long" },
    ];

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    // The card at the cap is born; the ones past it are not.
    expect(result.added).toEqual({ count: 1, cards: [`#${atCap} At The Cap`] });
    expect(result.ties?.bsc).toEqual({ count: 1, cards: [`#${pastCap} Past The Cap`] });
    expect(result.ties?.sportlots).toEqual({
      count: 1,
      cards: [`#${"7".repeat(MAX_CARD_NUMBER_LENGTH + 5)} Long On SportLots`],
    });
    const numbers = (await cardsOn(t, parallelId)).map((c) => c.cardNumber).sort();
    expect(numbers).toEqual(["1", atCap]);
  });
});

describe("a born page shares one card-year team cache and resumes where it stopped", () => {
  /** Two namesakes of each name, both active in 2024, both with a stint on one team. */
  async function ambiguousPlayers(
    t: T,
    sport: Id<"selectorOptions">,
    parallelId: Id<"selectorOptions">,
    names: string[],
  ) {
    const team = await insertTeam(t, parallelId, "Detroit", "Lions");
    for (const name of names) {
      for (let i = 0; i < 2; i++) {
        await t.run((ctx) =>
          ctx.db.insert("players", {
            name,
            nameNormalized: normalizePlayerName(name),
            sportId: sport,
            teamYears: [{ teamId: team, fromYear: 2020, toYear: 2026 }],
            lastUpdated: SENTINEL,
          }),
        );
      }
    }
  }
  const born = (name: string, n: string, team = "Detroit Lions") => ({
    cardNumber: n,
    cardName: name,
    players: [name],
    teams: [team],
    platformRef: `bsc-${n}`,
    sourceBscSetSlug: "anime-kanji",
  });

  test("when the page's team reads are spent the card is not born and `processed` points at it", async () => {
    yearBudget.value = 1;
    const t = convexTest(schema, modules);
    const { sport, insert, parallelId } = await collectedParallel(t);
    await ambiguousPlayers(t, sport, parallelId, ["Jay Smith", "Kay Jones", "Lee Brown"]);
    const args = (names: Array<[string, string]>) => ({
      parallelId,
      sourceId: insert,
      copies: [],
      remap: [],
      born: names.map(([name, n]) => ({
        cardNumber: n,
        cardName: name,
        players: [name],
        teams: ["Detroit Lions"],
      })),
    });

    const first = await t.mutation(
      internal.parallelChecklistBuild.insertNewParallelCardsPage,
      args([["Jay Smith", "201"], ["Kay Jones", "202"], ["Lee Brown", "203"]]),
    );

    expect(first.changed).toBe(false);
    expect(first.processed).toBe(1);
    expect(first.bornLabels).toEqual(["#201 Jay Smith"]);
    const numbers = (await cardsOn(t, parallelId)).map((c) => c.cardNumber).sort();
    expect(numbers).toEqual(["1", "201"]);

    // The next page begins at the deferred card, from a fresh cache.
    const second = await t.mutation(
      internal.parallelChecklistBuild.insertNewParallelCardsPage,
      args([["Kay Jones", "202"], ["Lee Brown", "203"]]),
    );
    expect(second.processed).toBe(1);
    expect(second.bornLabels).toEqual(["#202 Kay Jones"]);
  });

  test("the build resumes after each stopped page: every card is added, once", async () => {
    yearBudget.value = 1;
    const t = convexTest(schema, modules);
    const { sport, parallelId, bscGriffey, slGriffey } = await collectedParallel(t);
    await ambiguousPlayers(t, sport, parallelId, ["Jay Smith", "Kay Jones", "Lee Brown"]);
    bscState.cards = [
      bscGriffey,
      born("Jay Smith", "201"),
      born("Kay Jones", "202"),
      born("Lee Brown", "203"),
    ];
    slState.bySlId["SL-PARALLEL-1"] = [slGriffey];

    const result = await build(t, parallelId);

    expect(result.added?.count).toBe(3);
    const numbers = (await cardsOn(t, parallelId)).map((c) => c.cardNumber).sort();
    expect(numbers).toEqual(["1", "201", "202", "203"]);
  });

  test("NEO-861: the card's team picks the retired namesake over a lone active one who never played there", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert, parallelId } = await collectedParallel(t);
    const lions = await insertTeam(t, parallelId, "Detroit", "Lions");
    const bears = await insertTeam(t, parallelId, "Chicago", "Bears");
    const [active, legend] = await t.run(async (ctx) => {
      const name = "Jay Smith";
      const make = (teamYears: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number }>) =>
        ctx.db.insert("players", {
          name,
          nameNormalized: normalizePlayerName(name),
          sportId: sport,
          teamYears,
          lastUpdated: SENTINEL,
        });
      return [
        await make([{ teamId: bears, fromYear: 2022, toYear: 2026 }]),
        await make([{ teamId: lions, fromYear: 1990, toYear: 1999 }]),
      ];
    });

    const page = (teams: string[]) => ({
      parallelId,
      sourceId: insert,
      copies: [],
      remap: [],
      born: [{ cardNumber: "301", cardName: "Jay Smith", players: ["Jay Smith"], teams }],
    });
    await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, page(["Detroit Lions"]));

    const bornCard = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "301")!;
    expect(bornCard.playerIds).toEqual([legend]);
    expect(bornCard.playerIds).not.toContain(active);
  });

  test("NEO-861: the build traces a card-team link by id, never by name", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert, parallelId } = await collectedParallel(t);
    const lions = await insertTeam(t, parallelId, "Detroit", "Lions");
    const bears = await insertTeam(t, parallelId, "Chicago", "Bears");
    const [active, legend] = await t.run(async (ctx) => {
      const name = "Jay Smith";
      const make = (teamYears: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number }>) =>
        ctx.db.insert("players", {
          name,
          nameNormalized: normalizePlayerName(name),
          sportId: sport,
          teamYears,
          lastUpdated: SENTINEL,
        });
      return [
        await make([{ teamId: bears, fromYear: 2022, toYear: 2026 }]),
        await make([{ teamId: lions, fromYear: 1990, toYear: 1999 }]),
      ];
    });
    const setYear = await t.run(async (ctx) => findSetYearForSelectorOption(ctx, parallelId));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, {
        parallelId,
        sourceId: insert,
        copies: [],
        remap: [],
        born: [
          { cardNumber: "301", cardName: "Jay Smith", players: ["Jay Smith"], teams: ["Detroit Lions"] },
        ],
      });
      const lines = log.mock.calls
        .map(([line]) => line)
        .filter((line): line is string => typeof line === "string" && line.includes("player_narrowed_by_career_team"));
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0])).toEqual({
        msg: "player_narrowed_by_career_team",
        parallelId,
        sportId: sport,
        ...(setYear !== undefined ? { setYear } : {}),
        playerId: legend,
        matchCount: 2,
      });
      // Ids only: neither the printed name nor the other namesake appears.
      expect(lines[0]).not.toContain("Jay Smith");
      expect(lines[0]).not.toContain(active);
    } finally {
      log.mockRestore();
    }
  });
});

describe("NEO-873: a born card reads up to 32 namesakes, and more than 32 are never matched", () => {
  const NAME = "Chris Jones";

  /**
   * Twelve retired namesakes, one on the Chiefs (open stint), the one on Florida
   * State (the 14th, past the 8-row window), then retired ones up to `total`.
   * The parallel's set is 2024.
   */
  async function seedChrisJones(t: T, total: number) {
    const w = await collectedParallel(t);
    const old = await insertTeam(t, w.parallelId, "Old", "Timers");
    const chiefs = await insertTeam(t, w.parallelId, "Kansas City", "Chiefs");
    const southernMiss = await insertTeam(t, w.parallelId, "Southern Miss", "Golden Eagles");
    await insertTeam(t, w.parallelId, "Florida State", "Seminoles");
    const fsu = (await t.run((ctx) => ctx.db.query("teams").collect())).find((x) => x.name === "Seminoles")!._id;
    const make = (teamYears: Array<{ teamId: Id<"teams">; fromYear: number; toYear?: number }>) =>
      t.run((ctx) =>
        ctx.db.insert("players", {
          name: NAME,
          nameNormalized: normalizePlayerName(NAME),
          sportId: w.sport,
          teamYears,
          lastUpdated: SENTINEL,
        }),
      );
    const retired = [{ teamId: old, fromYear: 2005, toYear: 2015 }];
    for (let i = 0; i < 12; i++) await make(retired);
    await make([{ teamId: chiefs, fromYear: 2016 }]);
    const target = await make([
      { teamId: southernMiss, fromYear: 2022, toYear: 2023 },
      { teamId: fsu, fromYear: 2024, toYear: 2026 },
    ]);
    for (let i = 14; i < total; i++) await make(retired);
    return { ...w, target };
  }

  const bornPage = (w: { parallelId: Id<"selectorOptions">; insert: Id<"selectorOptions"> }) => ({
    parallelId: w.parallelId,
    sourceId: w.insert,
    copies: [],
    remap: [],
    born: [{ cardNumber: "401", cardName: NAME, players: [NAME], teams: ["Florida State Seminoles"] }],
  });

  const bornCard = async (t: T, parallelId: Id<"selectorOptions">) =>
    (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "401")!;

  test("16 namesakes: the 14th, past the 8-row window, links by the card's team", async () => {
    const t = convexTest(schema, modules);
    const w = await seedChrisJones(t, 16);
    await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, bornPage(w));
    expect((await bornCard(t, w.parallelId)).playerIds).toEqual([w.target]);
  });

  test("exactly 32 namesakes still link", async () => {
    const t = convexTest(schema, modules);
    const w = await seedChrisJones(t, 32);
    await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, bornPage(w));
    expect((await bornCard(t, w.parallelId)).playerIds).toEqual([w.target]);
  });

  test("33 namesakes: the name stays pending and no player is linked or created", async () => {
    const t = convexTest(schema, modules);
    const w = await seedChrisJones(t, 33);
    const before = (await t.run((ctx) => ctx.db.query("players").collect())).length;

    await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, bornPage(w));

    const born = await bornCard(t, w.parallelId);
    expect(born.playerIds ?? []).toEqual([]);
    expect(born.pendingPlayerNames).toEqual([NAME]);
    expect((await t.run((ctx) => ctx.db.query("players").collect())).length).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// NEO-752 — a born page counts its index ranges, as the commit sizes its chunks.
// ---------------------------------------------------------------------------

describe("a born page stays under the transaction's index-range limit", () => {
  /** Convex's per-transaction cap on index ranges read (every `db.get` and query is one). */
  const RANGE_LIMIT = 4096;
  /** Letters only, so the normalised name keeps every character. */
  const nameOf = (i: number) => {
    let n = i;
    let out = "";
    do {
      out = String.fromCharCode(97 + (n % 26)) + out;
      n = Math.floor(n / 26);
    } while (n > 0);
    return `Qq${out} Zz${out}`;
  };
  const enforcedT = () =>
    convexTest({ schema, modules, transactionLimits: { databaseQueries: RANGE_LIMIT } });

  /**
   * One name, three NB players answering to it (the year narrowing leaves the one
   * active in 2024), and `stored` cards of the winner on the insert the parallel
   * copies, each with its player link: the evidence `storedTeamEvidenceFor` reads.
   */
  async function seedNamesake(
    t: T,
    sport: Id<"selectorOptions">,
    insert: Id<"selectorOptions">,
    team: Id<"teams">,
    name: string,
    stored: number,
  ) {
    await t.run(async (ctx) => {
      const nameNormalized = normalizePlayerName(name);
      const winner = await ctx.db.insert("players", {
        name,
        nameNormalized,
        sportId: sport,
        teamYears: [{ teamId: team, fromYear: 2020, toYear: 2026 }],
        lastUpdated: SENTINEL,
      });
      await ctx.db.insert("players", {
        name,
        nameNormalized,
        sportId: sport,
        teamYears: [{ teamId: team, fromYear: 1990, toYear: 1999 }],
        lastUpdated: SENTINEL,
      });
      await ctx.db.insert("players", {
        name,
        nameNormalized,
        sportId: sport,
        teamYears: [{ teamId: team, fromYear: 1980, toYear: 1985 }],
        lastUpdated: SENTINEL,
      });
      for (let n = 0; n < stored; n++) {
        const cardId = await ctx.db.insert("cardChecklist", {
          selectorOptionId: insert,
          sportId: sport,
          cardNumber: `S${n}`,
          cardName: name,
          listingTitle: `#S${n}`,
          platformData: {},
          sortOrder: n + 10,
          lastUpdated: SENTINEL,
          playerIds: [winner],
          teamOnCardIds: [team],
        });
        await ctx.db.insert("cardPlayerLinks", {
          cardChecklistId: cardId,
          playerId: winner,
          sportId: sport,
        });
      }
    });
  }

  /**
   * The career-step worst case for one name: three NB players answer to it, the
   * winner is dated on `datedTeam` over the set year (2024) AND carries an
   * undated stint on `undatedTeam` (an undated stint makes the verdict read every
   * team of the career), and his `stored` cards sit on `elsewhere`, a node outside
   * the parallel, its insert and the base. Those cards are still read (every
   * one is a `db.get`) but are no evidence, so the fill falls through to his career.
   */
  async function seedCareerNamesake(
    t: T,
    sport: Id<"selectorOptions">,
    elsewhere: Id<"selectorOptions">,
    name: string,
    datedTeam: Id<"teams">,
    undatedTeams: ReadonlyArray<Id<"teams">>,
    stored: number,
  ) {
    await t.run(async (ctx) => {
      const nameNormalized = normalizePlayerName(name);
      const winner = await ctx.db.insert("players", {
        name,
        nameNormalized,
        sportId: sport,
        teamYears: [
          { teamId: datedTeam, fromYear: 2020, toYear: 2026 },
          ...undatedTeams.map((teamId) => ({ teamId })),
        ],
        lastUpdated: SENTINEL,
      });
      await ctx.db.insert("players", {
        name,
        nameNormalized,
        sportId: sport,
        teamYears: [{ teamId: datedTeam, fromYear: 1990, toYear: 1999 }],
        lastUpdated: SENTINEL,
      });
      await ctx.db.insert("players", {
        name,
        nameNormalized,
        sportId: sport,
        teamYears: [{ teamId: datedTeam, fromYear: 1980, toYear: 1985 }],
        lastUpdated: SENTINEL,
      });
      for (let n = 0; n < stored; n++) {
        const cardId = await ctx.db.insert("cardChecklist", {
          selectorOptionId: elsewhere,
          sportId: sport,
          cardNumber: `E${n}`,
          cardName: name,
          listingTitle: `#E${n}`,
          platformData: {},
          sortOrder: n + 10,
          lastUpdated: SENTINEL,
          playerIds: [winner],
          teamOnCardIds: [datedTeam],
        });
        await ctx.db.insert("cardPlayerLinks", {
          cardChecklistId: cardId,
          playerId: winner,
          sportId: sport,
        });
      }
    });
  }

  /**
   * A card at its caps whose fill reaches the career step: `MAX_CARD_PLAYERS`
   * names, each with namesakes, a full window of stored cards that are no
   * evidence, a dated stint on one of `MAX_CARD_TEAMS` teams (the answers' union
   * stays inside the cap, so the fill is written) and an undated stint on a team
   * of his own. Returns the page's `processed` list and the card as born.
   */
  async function careerWorstCard(limit: number, undatedCareerTeams: number) {
    const t = convexTest({ schema, modules, transactionLimits: { databaseQueries: limit } });
    const { sport, year, insert, parallelId } = await collectedParallel(t);
    const elsewhere = await t.run((ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Elsewhere",
        parentId: year,
        platformData: {},
        children: [],
        lastUpdated: SENTINEL,
      }),
    );
    const names = Array.from({ length: MAX_CARD_PLAYERS }, (_, i) => nameOf(i));
    const datedTeams: Array<Id<"teams">> = [];
    for (let i = 0; i < MAX_CARD_TEAMS; i++) {
      datedTeams.push(await insertTeam(t, parallelId, `Dated${nameOf(i)}`, `Dated${nameOf(i)}`));
    }
    for (const [i, name] of names.entries()) {
      const undated: Array<Id<"teams">> = [];
      for (let k = 0; k < undatedCareerTeams; k++) {
        const label = `U${nameOf(i)}${nameOf(k)}`;
        undated.push(await insertTeam(t, parallelId, label, label));
      }
      await seedCareerNamesake(
        t,
        sport,
        elsewhere,
        name,
        datedTeams[i % MAX_CARD_TEAMS],
        undated,
        TEAM_SUGGESTION_LINKS_PER_PLAYER,
      );
    }
    const pages = await walk(t, parallelId, insert, [
      { cardNumber: "300", cardName: "Everyone", players: names },
    ]);
    const born = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "300");
    return { pages, born, datedTeams };
  }

  type Born = {
    cardNumber: string;
    cardName: string;
    players: string[];
  };
  /** Pages as the build's loop does: `i += max(1, processed)`. Returns each page's `processed`. */
  async function walk(
    t: T,
    parallelId: Id<"selectorOptions">,
    insert: Id<"selectorOptions">,
    cards: Born[],
  ) {
    const pages: number[] = [];
    for (let i = 0; i < cards.length; ) {
      const page = await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, {
        parallelId,
        sourceId: insert,
        copies: [],
        remap: [],
        born: cards.slice(i, i + 150),
      });
      expect(page.changed).toBe(false);
      pages.push(page.processed);
      i += Math.max(1, page.processed);
    }
    return pages;
  }

  test("many born cards, each player with namesakes and a full window of stored cards: every page ends before the limit, every card is born once", async () => {
    const t = enforcedT();
    const { sport, insert, parallelId } = await collectedParallel(t);
    const team = await insertTeam(t, parallelId, "Detroit", "Lions");
    const COUNT = 150;
    const names = Array.from({ length: COUNT }, (_, i) => nameOf(i));
    for (const name of names) {
      await seedNamesake(t, sport, insert, team, name, TEAM_SUGGESTION_LINKS_PER_PLAYER);
    }
    const cards = names.map((name, i) => ({
      cardNumber: String(300 + i),
      cardName: name,
      players: [name],
    }));

    const pages = await walk(t, parallelId, insert, cards);

    // Several pages, because the reads of one would pass the limit.
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.reduce((a, b) => a + b, 0)).toBe(COUNT);
    const held = (await cardsOn(t, parallelId)).filter((c) => Number(c.cardNumber) >= 300);
    expect(held).toHaveLength(COUNT);
    // The fill ran for every one of them, the first and the last page alike.
    expect(held.every((c) => (c.teamOnCardIds ?? []).length === 1 && c.teamOnCardIds![0] === team)).toBe(true);
  });

  test("one card at its caps (every name with namesakes and a full window) fits inside the reserve", async () => {
    const t = convexTest({
      schema,
      modules,
      transactionLimits: { databaseQueries: WORST_CARD_RESERVE },
    });
    const { sport, insert, parallelId } = await collectedParallel(t);
    const team = await insertTeam(t, parallelId, "Detroit", "Lions");
    const names = Array.from({ length: MAX_CARD_PLAYERS }, (_, i) => nameOf(i));
    for (const name of names) {
      await seedNamesake(t, sport, insert, team, name, TEAM_SUGGESTION_LINKS_PER_PLAYER);
    }

    // The page's first card always answers, so this is a single card against the reserve.
    const pages = await walk(t, parallelId, insert, [
      { cardNumber: "300", cardName: "Everyone", players: names },
    ]);

    expect(pages).toEqual([1]);
  });

  // The fill's career step is the dearest read of a born card: stored cards that are
  // no evidence (read, then dropped) send every player to his career, and an undated
  // stint makes the verdict read EVERY team of it (up to the verdict's 24-team read
  // cap). The dated teams' answers are written, so the team rows are read again.
  test.each([
    ["one undated stint each", 1],
    ["a full 24-team career each (23 undated stints)", 23],
  ])(
    "one card at its caps whose fill reaches every career (%s) fits inside the reserve",
    async (_label, undatedTeams) => {
      const { pages, born, datedTeams } = await careerWorstCard(WORST_CARD_RESERVE, undatedTeams);

      expect(pages).toEqual([1]);
      // The career step ran and answered: every player's dated team, once each.
      expect([...(born?.teamOnCardIds ?? [])].sort()).toEqual([...datedTeams].sort());
    },
  );
});

describe("NEO-873: a born page reads every namesake's whole career", () => {
  /**
   * `total` namesakes of `name`: one active in 2024 on the Bears who never
   * played for the Lions, and `total - 1` retired ones with `clubs` clubs of
   * their own, the first of whom has the Lions stint LAST (rule 5a's target).
   */
  async function careers(
    t: T,
    sport: Id<"selectorOptions">,
    parallelId: Id<"selectorOptions">,
    teams: { lions: Id<"teams">; bears: Id<"teams"> },
    name: string,
    total: number,
    clubs: number,
  ) {
    const tag = name.split(" ")[0];
    const make = (teamYears: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number }>) =>
      t.run((ctx) =>
        ctx.db.insert("players", {
          name,
          nameNormalized: normalizePlayerName(name),
          sportId: sport,
          teamYears,
          lastUpdated: SENTINEL,
        }),
      );
    await make([{ teamId: teams.bears, fromYear: 2022, toYear: 2026 }]);
    let target: Id<"players"> | undefined;
    for (let i = 0; i < total - 1; i++) {
      const own: Id<"teams">[] = [];
      for (let c = 0; c < clubs; c++) own.push(await insertTeam(t, parallelId, `${tag}${i} City ${c}`, `${tag}${i} Club ${c}`));
      const stints = own.map((teamId) => ({ teamId, fromYear: 1930, toYear: 1937 }));
      if (i === 0) {
        target = await make([...stints, { teamId: teams.lions, fromYear: 1930, toYear: 1937 }]);
      } else {
        await make(stints);
      }
    }
    return target!;
  }

  const bornArgs = (parallelId: Id<"selectorOptions">, insert: Id<"selectorOptions">, names: Array<[string, string]>) => ({
    parallelId,
    sourceId: insert,
    copies: [],
    remap: [],
    born: names.map(([name, n]) => ({
      cardNumber: n,
      cardName: name,
      players: [name],
      teams: ["Detroit Lions"],
    })),
  });

  async function seedWorld(t: T) {
    const world = await collectedParallel(t);
    const lions = await insertTeam(t, world.parallelId, "Detroit", "Lions");
    const bears = await insertTeam(t, world.parallelId, "Chicago", "Bears");
    return { ...world, teams: { lions, bears } };
  }

  test("a retired namesake whose Lions stint is past the old 24-team allowance is the born card's player", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert, parallelId, teams } = await seedWorld(t);
    const target = await careers(t, sport, parallelId, teams, "Jay Smith", 4, 30);

    await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, bornArgs(parallelId, insert, [["Jay Smith", "201"]]));

    const born = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "201")!;
    expect(born.playerIds).toEqual([target]);
  });

  test("the second heavy card waits for the next page and is born with the same player it would have had first", async () => {
    yearBudget.value = 120;
    const t = convexTest(schema, modules);
    const { sport, insert, parallelId, teams } = await seedWorld(t);
    const a = await careers(t, sport, parallelId, teams, "Alan Smith", 8, 12);
    const b = await careers(t, sport, parallelId, teams, "Bert Smith", 8, 12);
    const names: Array<[string, string]> = [["Alan Smith", "201"], ["Bert Smith", "202"]];

    const first = await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, bornArgs(parallelId, insert, names));
    expect(first.processed).toBe(1);
    const second = await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, bornArgs(parallelId, insert, names.slice(1)));
    expect(second.processed).toBe(1);

    const cards = await cardsOn(t, parallelId);
    expect(cards.find((c) => c.cardNumber === "201")!.playerIds).toEqual([a]);
    expect(cards.find((c) => c.cardNumber === "202")!.playerIds).toEqual([b]);
  });

  test("a name whose careers exceed the per-name allowance is born unlinked, its name pending, never the active survivor", async () => {
    const t = convexTest(schema, modules);
    const { sport, insert, parallelId, teams } = await seedWorld(t);
    const target = await careers(t, sport, parallelId, teams, "Jay Smith", 4, 10);

    // Control: the full allowance links the retired namesake.
    await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, bornArgs(parallelId, insert, [["Jay Smith", "201"]]));
    expect((await cardsOn(t, parallelId)).find((c) => c.cardNumber === "201")!.playerIds).toEqual([target]);

    yearBudget.perName = 10;
    await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, bornArgs(parallelId, insert, [["Jay Smith", "202"]]));

    const cut = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === "202")!;
    expect(cut.playerIds ?? []).toEqual([]);
    expect(cut.pendingPlayerNames).toContain("Jay Smith");
  });
});

// ---------------------------------------------------------------------------
// NEO-873 audit round — heavy namesake careers under Convex's ENFORCED limit.
// ---------------------------------------------------------------------------

describe("NEO-873: a born page with heavy namesakes stays under the enforced query limit", () => {
  const RANGE_LIMIT = 4096;
  const enforced = () => convexTest({ schema, modules, transactionLimits: { databaseQueries: RANGE_LIMIT } });
  type Stint = { teamId: Id<"teams">; fromYear: number; toYear: number };

  const page = (
    parallelId: Id<"selectorOptions">,
    insert: Id<"selectorOptions">,
    names: Array<[string, string]>,
  ) => ({
    parallelId,
    sourceId: insert,
    copies: [],
    remap: [],
    born: names.map(([name, n]) => ({
      cardNumber: n,
      cardName: name,
      players: [name],
      teams: ["Detroit Lions"],
    })),
  });

  async function world(t: T) {
    const w = await collectedParallel(t);
    const lions = await insertTeam(t, w.parallelId, "Detroit", "Lions");
    const bears = await insertTeam(t, w.parallelId, "Chicago", "Bears");
    const otherSport = await t.run((ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Hockey",
        platformData: {},
        children: [],
        lastUpdated: SENTINEL,
      }),
    );
    return { ...w, lions, bears, otherSport };
  }
  type World = Awaited<ReturnType<typeof world>>;

  async function clubsOf(t: T, w: World, tag: string, count: number): Promise<Stint[]> {
    const out: Stint[] = [];
    for (let c = 0; c < count; c++) {
      out.push({
        teamId: await insertTeam(t, w.parallelId, `${tag} City ${c}`, `${tag} Club ${c}`),
        fromYear: 1930,
        toYear: 1937,
      });
    }
    return out;
  }

  /**
   * `total` namesakes of `name`: one active in 2024 on the Bears who never played
   * for the Lions, the rest retired with `clubs` clubs each, the first of them
   * with the Lions stint last (rule 5a's target). `leg` says how the namesakes
   * answer to the name: "name" (the primary index), or the dearer legs, where
   * the active one and half of the retired are `playerSports` members of this
   * sport (home sport elsewhere) and the target and the rest are `playerAliases`
   * hits (each leg row costs one more `db.get`).
   */
  async function careers(t: T, w: World, name: string, total: number, clubs: number, leg: "name" | "legs") {
    const norm = normalizePlayerName(name);
    const tag = name.split(" ")[0];
    const insertPlayerRow = (teamYears: Stint[], home: Id<"selectorOptions">) =>
      t.run((ctx) =>
        ctx.db.insert("players", { name, nameNormalized: norm, sportId: home, teamYears, lastUpdated: SENTINEL }),
      );
    const member = (playerId: Id<"players">) =>
      t.run((ctx) => ctx.db.insert("playerSports", { playerId, sportId: w.sport, nameNormalized: norm }));
    const alias = (playerId: Id<"players">) =>
      t.run((ctx) => ctx.db.insert("playerAliases", { playerId, sportId: w.sport, aliasNormalized: norm }));

    // The active namesake first in merge order.
    const active = [{ teamId: w.bears, fromYear: 2022, toYear: 2026 }];
    if (leg === "name") await insertPlayerRow(active, w.sport);
    else await member(await t.run((ctx) =>
      ctx.db.insert("players", { name, nameNormalized: norm, sportId: w.otherSport, teamYears: active, lastUpdated: SENTINEL }),
    ));

    let target: Id<"players"> | undefined;
    for (let i = 0; i < total - 1; i++) {
      const own = await clubsOf(t, w, `${tag}${i}`, clubs);
      const isTarget = i === total - 2;
      const stints = isTarget ? [...own, { teamId: w.lions, fromYear: 1930, toYear: 1937 }] : own;
      if (leg === "name") {
        const id = await insertPlayerRow(stints, w.sport);
        if (isTarget) target = id;
      } else if (i < (total - 1) / 2) {
        const id = await t.run((ctx) =>
          ctx.db.insert("players", { name, nameNormalized: norm, sportId: w.otherSport, teamYears: stints, lastUpdated: SENTINEL }),
        );
        await member(id);
      } else {
        const id = await t.run((ctx) =>
          ctx.db.insert("players", {
            name: `${tag} Holder ${i}`,
            nameNormalized: normalizePlayerName(`${tag} Holder ${i}`),
            sportId: w.otherSport,
            teamYears: stints,
            lastUpdated: SENTINEL,
          }),
        );
        await alias(id);
        if (isTarget) target = id;
      }
    }
    return target!;
  }

  const born = async (t: T, w: World, n: string) =>
    (await cardsOn(t, w.parallelId)).find((c) => c.cardNumber === n)!;

  test("a first card whose namesakes total hundreds of teams, then a second heavy card: the page completes, the second waits, and is born with the player it would have had first", async () => {
    const t = enforced();
    const w = await world(t);
    // 10 namesakes x 45 own clubs = ~450 distinct teams a name; 768 holds one, not two.
    const a = await careers(t, w, "Alan Smith", 10, 45, "name");
    const b = await careers(t, w, "Bert Smith", 10, 45, "name");
    const names: Array<[string, string]> = [["Alan Smith", "201"], ["Bert Smith", "202"]];

    const first = await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, page(w.parallelId, w.insert, names));

    expect(first.processed).toBe(1);
    expect((await born(t, w, "201")).playerIds).toEqual([a]);
    expect(await born(t, w, "202")).toBeUndefined();

    const second = await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, page(w.parallelId, w.insert, names.slice(1)));
    expect(second.processed).toBe(1);
    expect((await born(t, w, "202")).playerIds).toEqual([b]);

    // The control: the same name, asked first in a world of its own, links the same way.
    const alone = enforced();
    const w2 = await world(alone);
    const b2 = await careers(alone, w2, "Bert Smith", 10, 45, "name");
    await alone.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, page(w2.parallelId, w2.insert, [["Bert Smith", "202"]]));
    expect((await born(alone, w2, "202")).playerIds).toEqual([b2]);
  });

  test("32 namesakes reached through the playerSports and playerAliases legs: the first card links, the second heavy card waits and links later", async () => {
    const t = enforced();
    const w = await world(t);
    // 32 namesakes x 14 own clubs = ~450 teams a name.
    const a = await careers(t, w, "Alan Smith", 32, 14, "legs");
    const b = await careers(t, w, "Bert Smith", 32, 14, "legs");
    const names: Array<[string, string]> = [["Alan Smith", "201"], ["Bert Smith", "202"]];

    const first = await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, page(w.parallelId, w.insert, names));

    expect(first.processed).toBe(1);
    expect((await born(t, w, "201")).playerIds).toEqual([a]);
    expect(await born(t, w, "202")).toBeUndefined();

    const second = await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, page(w.parallelId, w.insert, names.slice(1)));
    expect(second.processed).toBe(1);
    expect((await born(t, w, "202")).playerIds).toEqual([b]);
  });
});

// ---------------------------------------------------------------------------
// NEO-873 — per-card admission: a card is admitted by what it can read.
// ---------------------------------------------------------------------------

describe("NEO-873: a born page admits cards by what each can read", () => {
  const RANGE_LIMIT = 4096;
  const enforced = () => convexTest({ schema, modules, transactionLimits: { databaseQueries: RANGE_LIMIT } });
  const letters = (i: number) => {
    let n = i;
    let out = "";
    do {
      out = String.fromCharCode(97 + (n % 26)) + out;
      n = Math.floor(n / 26);
    } while (n > 0);
    return out;
  };
  const args = (
    parallelId: Id<"selectorOptions">,
    insert: Id<"selectorOptions">,
    cards: Array<{ cardNumber: string; players: string[] }>,
  ) => ({
    parallelId,
    sourceId: insert,
    copies: [],
    remap: [],
    born: cards.map((c) => ({
      cardNumber: c.cardNumber,
      cardName: c.players.join(" / "),
      players: c.players,
      teams: ["Detroit Lions"],
    })),
  });

  test("a card's reserve is its own: one name 2,087, twenty names 3,398, twenty-five 3,743, the team allowance spent is not reserved again", () => {
    const one = { players: ["A B"] };
    const twenty = { players: Array.from({ length: MAX_CARD_PLAYERS }, (_, i) => `Name ${i}`) };
    const many = { players: Array.from({ length: MAX_CARD_PLAYERS + 5 }, (_, i) => `Name ${i}`) };
    expect(bornCardQueryReserve(one, { cardYearTeamCache: { reads: 0 } })).toBe(2087);
    expect(bornCardQueryReserve(twenty, { cardYearTeamCache: { reads: 0 } })).toBe(3398);
    expect(bornCardQueryReserve(many, { cardYearTeamCache: { reads: 0 } })).toBe(3743);
    expect(bornCardQueryReserve(one, { cardYearTeamCache: { reads: 768 } })).toBe(2087 - 768);
    expect(bornCardQueryReserve(one, { cardYearTeamCache: { reads: 5000 } })).toBe(2087 - 768);
    // Repeated and blank names are one read each, as the card is split.
    expect(bornCardQueryReserve({ players: ["A B", " A B ", ""] }, { cardYearTeamCache: { reads: 0 } })).toBe(2087);
  });

  test("fifty-plus one-name cards fit in one page", async () => {
    const t = enforced();
    const { sport, insert, parallelId } = await collectedParallel(t);
    await insertTeam(t, parallelId, "Detroit", "Lions");
    const COUNT = 60;
    const cards = Array.from({ length: COUNT }, (_, i) => {
      const name = `Qq${letters(i)} Zz${letters(i)}`;
      return { cardNumber: String(300 + i), players: [name] };
    });
    await t.run(async (ctx) => {
      for (const c of cards) {
        await ctx.db.insert("players", {
          name: c.players[0],
          nameNormalized: normalizePlayerName(c.players[0]),
          sportId: sport,
          teamYears: [],
          lastUpdated: SENTINEL,
        });
      }
    });

    const page = await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, args(parallelId, insert, cards));

    expect(page.processed).toBeGreaterThanOrEqual(50);
  });

  /**
   * Twenty names, 32 namesakes each: the active one and half the retired reach
   * the name through `playerSports`, the rest through `playerAliases` (the last,
   * the target, has the Lions stint). The card's printed team has 16 stale
   * `teamAliases` rows (their holders deleted) beside the real team.
   */
  async function heavyWorld(t: ReturnType<typeof enforced>, tag: string) {
    const w = await collectedParallel(t);
    const lions = await insertTeam(t, w.parallelId, "Detroit", "Lions");
    const bears = await insertTeam(t, w.parallelId, "Chicago", "Bears");
    return { ...w, lions, bears, tag };
  }
  async function seedHeavyCard(t: ReturnType<typeof enforced>, w: Awaited<ReturnType<typeof heavyWorld>>, tag: string) {
    const names = Array.from({ length: MAX_CARD_PLAYERS }, (_, i) => `${tag}${letters(i)} Smith`);
    const targets = new Map<string, Id<"players">>();
    await t.run(async (ctx) => {
      const otherSport = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: `Hockey ${tag}`,
        platformData: {},
        children: [],
        lastUpdated: SENTINEL,
      });
      const sportId = await testCardSport(ctx, w.parallelId);
      for (const name of names) {
        const norm = normalizePlayerName(name);
        const row = async (teamYears: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number }>, nm = name) =>
          ctx.db.insert("players", {
            name: nm,
            nameNormalized: normalizePlayerName(nm),
            sportId: otherSport,
            teamYears,
            lastUpdated: SENTINEL,
          });
        const active = await row([{ teamId: w.bears, fromYear: 2022, toYear: 2026 }]);
        await ctx.db.insert("playerSports", { playerId: active, sportId, nameNormalized: norm });
        for (let i = 0; i < 31; i++) {
          const club = await ctx.db.insert("teams", {
            ...teamRowFields({ location: `${name} ${i} City`, name: `${name} ${i} Club` }),
            sportId,
            lastUpdated: SENTINEL,
          });
          const stints = [{ teamId: club, fromYear: 1930, toYear: 1937 }];
          const isTarget = i === 30;
          if (isTarget) stints.push({ teamId: w.lions, fromYear: 1930, toYear: 1937 });
          if (i < 15) {
            const id = await row(stints);
            await ctx.db.insert("playerSports", { playerId: id, sportId, nameNormalized: norm });
          } else {
            const holderName = `${name} Holder ${i}`;
            const id = await row(stints, holderName);
            await ctx.db.insert("playerAliases", { playerId: id, sportId, aliasNormalized: norm });
            if (isTarget) targets.set(name, id);
          }
        }
      }
    });
    return { names, targets };
  }
  async function staleLionsAliases(t: ReturnType<typeof enforced>, w: Awaited<ReturnType<typeof heavyWorld>>) {
    await t.run(async (ctx) => {
      const sportId = await testCardSport(ctx, w.parallelId);
      for (let i = 0; i < 16; i++) {
        const gone = await ctx.db.insert("teams", {
          ...teamRowFields({ location: `Gone${i}`, name: `Gone${i}` }),
          sportId,
          lastUpdated: SENTINEL,
        });
        await ctx.db.insert("teamAliases", { teamId: gone, sportId, aliasNormalized: normalizeTeamName("Detroit Lions") });
        await ctx.db.delete(gone);
      }
    });
  }

  test("a 20-name card with 32 namesakes a name and stale franchise aliases stays under the enforced limit; a heavy later card waits and is born later with the same player", async () => {
    const t = enforced();
    const w = await heavyWorld(t, "Aa");
    const a = await seedHeavyCard(t, w, "Aa");
    const b = await seedHeavyCard(t, w, "Bb");
    await staleLionsAliases(t, w);
    const cards = [
      { cardNumber: "201", players: a.names },
      { cardNumber: "202", players: b.names },
    ];

    const first = await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, args(w.parallelId, w.insert, cards));

    expect(first.processed).toBe(1);
    const held = async (n: string) => (await cardsOn(t, w.parallelId)).find((c) => c.cardNumber === n);
    expect((await held("201"))?.playerIds).toEqual(a.names.map((n) => a.targets.get(n)));
    expect(await held("202")).toBeUndefined();

    const second = await t.mutation(internal.parallelChecklistBuild.insertNewParallelCardsPage, args(w.parallelId, w.insert, cards.slice(1)));
    expect(second.processed).toBe(1);
    expect((await held("202"))?.playerIds).toEqual(b.names.map((n) => b.targets.get(n)));
  });
});
