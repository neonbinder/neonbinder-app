/**
 * NEO-915 — `buildParallelChecklist` reads the tags a name's end may hold from the
 * Tags list once and compares every name with them: a tag ADDED on Admin -> Tags
 * comes off a saved name before the link and the new-card check, and a tag
 * FORGOTTEN stays on it. The pure rules are pinned in `lib/parallelCardLink.test.ts`
 * and `lib/parallelNewCards.test.ts`; this runs the whole action over the list.
 *
 * Both adapters are replaced wholesale, as in `parallelChecklistBuild.linkExisting.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { insertTestCard, testCardSport } from "../lib/testing/card-row";
import type { MutationCtx } from "./_generated/server";
import { teamRowFields } from "./lib/teamRow";
import { captureBscTeamLane, type BscTeamLaneItem } from "../lib/testing/bsc-team-lane";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { normalizePlayerName } from "./players";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo779",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo779",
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
  attributes?: string[];
  /** What the real adapters add: only the tags taken off the end of the name. */
  nameTags?: string[];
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
        cacheSetId: v.optional(v.id("selectorOptions")),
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
        cacheSetId: v.optional(v.id("selectorOptions")),
        waitKey: v.optional(v.string()),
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

async function seedTree(t: T, run: "linking" | "build" | "none" = "none") {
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
    // NEO-779 (S1, P-A): the server honours `linkExisting` only under a run latched `linking`.
    if (run !== "none") {
      await ctx.db.insert("setUpRuns", {
        setId: setName,
        startedByUserId: ADMIN.subject,
        startedAt: SENTINEL,
        lastActivityAt: SENTINEL,
        ...(run === "linking" ? { linking: true as const } : {}),
      });
    }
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

/**
 * A card with a player on it, named as printed: a card with a team and no player
 * is a team card, which links by number alone and never reads a name.
 */
async function insertCard(
  t: T,
  insertId: Id<"selectorOptions">,
  card: Partial<Doc<"cardChecklist">> & { cardNumber: string; cardName: string },
): Promise<Id<"cardChecklist">> {
  return t.run(async (ctx) => {
    const sport = (await ctx.db.query("selectorOptions").collect()).find((r) => r.level === "sport")!;
    const playerId = await ctx.db.insert("players", {
      name: card.cardName,
      nameNormalized: normalizePlayerName(card.cardName),
      sportId: sport._id,
      lastUpdated: SENTINEL,
    });
    return insertTestCard(ctx, {
      selectorOptionId: insertId,
      platformData: {},
      teamOnCardIds: [await neutralTeam(ctx, insertId)],
      playerIds: [playerId],
      playerLinks: [{ playerId, nameOnCard: card.cardName }],
      sortOrder: 0,
      lastUpdated: SENTINEL,
      ...card,
    });
  });
}

const cardsOn = (t: T, selectorOptionId: Id<"selectorOptions">) =>
  t.run(async (ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", selectorOptionId))
      .collect(),
  );



const build = async (
  t: T,
  parallelId: Id<"selectorOptions">,
  args: { linkExisting?: true } = {},
) => {
  const result = await t
    .withIdentity(ADMIN)
    .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId, ...args });
  await drainScheduled(t);
  return result;
};

const rowOf = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id));


const added = (t: T) => t.withIdentity(ADMIN).mutation(api.attributeTags.add, { token: "TRAINR" });
const forgotten = (t: T) => t.withIdentity(ADMIN).mutation(api.attributeTags.forget, { token: "HC" });

/**
 * Source and parallel both hold "Pat Smith TRAINR" (#31) and "Pete Rose HC"
 * (#32), saved with their staff-code tags. The marketplaces list the same two
 * without the codes.
 */
async function parallelWithCodedNames(t: T) {
  const { insert } = await seedTree(t, "linking");
  const parallelId = await seedParallel(t, insert);
  for (const [cardNumber, cardName] of [["31", "Pat Smith TRAINR"], ["32", "Pete Rose HC"]] as const) {
    await insertCard(t, insert, { cardNumber, cardName });
  }
  const smith = await insertCard(t, parallelId, { cardNumber: "31", cardName: "Pat Smith TRAINR" });
  const rose = await insertCard(t, parallelId, { cardNumber: "32", cardName: "Pete Rose HC" });
  return { parallelId, smith, rose };
}

const listed = (cardNumber: string, name: string, ref: string): StubCard => ({
  cardNumber,
  cardName: name,
  players: [name],
  platformRef: ref,
  sourceBscSetSlug: "anime-kanji",
});

describe("buildParallelChecklist follows the Tags list (NEO-915)", () => {
  test("an added tag links the saved name; a forgotten tag leaves it unlinked and the listed card new", async () => {
    const t = convexTest(schema, modules);
    await added(t);
    await forgotten(t);
    const { parallelId, smith, rose } = await parallelWithCodedNames(t);
    bscState.cards = [listed("31", "Pat Smith", "bsc-31"), listed("32", "Pete Rose", "bsc-32")];

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    expect(result.mode).toBe("addNew");
    // Pat Smith TRAINR: TRAINR is on the list, so it came off and the names agree.
    expect((await rowOf(t, smith))!.platformData.bsc).toEqual({ ref: "bsc-31", src: "b0" });
    // Pete Rose HC: HC was forgotten, so it stays on the name and nothing agrees.
    expect((await rowOf(t, rose))!.platformData.bsc).toBeUndefined();
    const cards = await cardsOn(t, parallelId);
    expect(cards.filter((c) => c.platformData.bsc?.ref === "bsc-32").map((c) => c.cardName)).toEqual(["Pete Rose"]);
    expect(result).toMatchObject({ alreadyHere: { bsc: 1 } });
  });

  test("the starting tags decide the other way: HC links, TRAINR does not", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, smith, rose } = await parallelWithCodedNames(t);
    bscState.cards = [listed("31", "Pat Smith", "bsc-31"), listed("32", "Pete Rose", "bsc-32")];

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    expect((await rowOf(t, rose))!.platformData.bsc).toEqual({ ref: "bsc-32", src: "b0" });
    expect((await rowOf(t, smith))!.platformData.bsc).toBeUndefined();
    const cards = await cardsOn(t, parallelId);
    expect(cards.filter((c) => c.platformData.bsc?.ref === "bsc-31").map((c) => c.cardName)).toEqual(["Pat Smith"]);
  });
});

describe("a rebuild copies the source and links it by the Tags list (NEO-915)", () => {
  test("the added tag's card is linked and copied; the forgotten tag's card is not, and its listing is born as its own card (NEO-917)", async () => {
    const t = convexTest(schema, modules);
    await added(t);
    await forgotten(t);
    const { insert } = await seedTree(t, "none");
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "31", cardName: "Pat Smith TRAINR" });
    await insertCard(t, insert, { cardNumber: "32", cardName: "Pete Rose HC", sortOrder: 1 });
    bscState.cards = [listed("31", "Pat Smith", "bsc-31"), listed("32", "Pete Rose", "bsc-32")];

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.mode).toBe("rebuild");
    const copies = await cardsOn(t, parallelId);
    // A rebuild copies only the source cards a marketplace listing links to; the
    // listing no source card claims (HC was forgotten, so "Pete Rose HC" does not
    // agree with it) is born as its own card (NEO-917), not copied from the source.
    expect(copies.map((c) => [c.cardName, c.platformData.bsc?.ref])).toEqual([
      ["Pat Smith TRAINR", "bsc-31"],
      ["Pete Rose", "bsc-32"],
    ]);
    expect(result.copied).toBe(1);
    expect(result.notCopied).toBe(1);
    expect(result.extraOnMarketplace.bsc.count).toBe(0);
  });
});

describe("the codes a name carried are stored on the parallel's cards (NEO-915)", () => {
  // Jason, 2026-12-19: "we should store them all".
  test("a card born from a listing that printed the codes holds them in its attributes", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t, "linking");
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "31", cardName: "Pat Smith" });
    await insertCard(t, parallelId, { cardNumber: "31", cardName: "Pat Smith" });
    bscState.cards = [
      listed("31", "Pat Smith", "bsc-31"),
      { ...listed("41", "Jacoby Dale", "bsc-41"), attributes: ["HC", "TA", "LL"], nameTags: ["HC", "TA"] },
    ];

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    const born = (await cardsOn(t, parallelId)).find((c) => c.platformData.bsc?.ref === "bsc-41");
    expect(born?.cardName).toBe("Jacoby Dale");
    expect(born?.attributes).toEqual(expect.arrayContaining(["HC", "TA"]));
    // As on main, the listing's other attributes (here LL) are not carried onto a born card.
    expect(born?.attributes).not.toContain("LL");
  });

  test("a copy keeps its source card's tags, and a source without any copies none", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t, "none");
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "41", cardName: "Jacoby Dale", attributes: ["HC", "TA"] });
    await insertCard(t, insert, { cardNumber: "42", cardName: "Pete Rose", sortOrder: 1 });
    bscState.cards = [listed("41", "Jacoby Dale", "bsc-41"), listed("42", "Pete Rose", "bsc-42")];

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.mode).toBe("rebuild");
    const byNumber = new Map((await cardsOn(t, parallelId)).map((c) => [c.cardNumber, c]));
    expect(byNumber.get("41")!.attributes).toEqual(["HC", "TA"]);
    expect(byNumber.get("42")!.attributes ?? []).toEqual([]);
  });
});
