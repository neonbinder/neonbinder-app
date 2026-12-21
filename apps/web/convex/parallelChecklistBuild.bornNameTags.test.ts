/**
 * NEO-915 — a card BORN in a parallel build (a marketplace card no source card
 * claims) is stored with the tags the marketplace took off its name, from
 * either side, once: "HC / TA", MGR (the manager claim), CO and the card-type
 * chips (LL, ...), which are tags like any other. The row's other attributes
 * (RC, ...) are still not carried.
 *
 * Both adapters are replaced wholesale, as in `parallelChecklistBuild.nameTags.test.ts`;
 * the stub cards carry `nameTags` as the real adapters do (their own tests pin that).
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



const listed = (cardNumber: string, name: string, ref: string, extra: Partial<StubCard> = {}): StubCard => ({
  cardNumber,
  cardName: name,
  players: [name],
  platformRef: ref,
  sourceBscSetSlug: "anime-kanji",
  ...extra,
});

/** The parallel already holds #31, listed by both sides, so both sides are asked and linked. */
async function parallelWithOneCard(t: T) {
  const { insert } = await seedTree(t, "linking");
  const parallelId = await seedParallel(t, insert);
  await insertCard(t, insert, { cardNumber: "31", cardName: "Pat Smith" });
  await insertCard(t, parallelId, { cardNumber: "31", cardName: "Pat Smith" });
  bscState.cards = [listed("31", "Pat Smith", "bsc-31")];
  slState.bySlId["SL-PARALLEL-1"] = [listed("31", "Pat Smith", "sl-31")];
  return parallelId;
}

const bornCard = async (t: T, parallelId: Id<"selectorOptions">, cardNumber: string) => {
  const found = (await cardsOn(t, parallelId)).find((c) => c.cardNumber === cardNumber);
  expect(found).toBeDefined();
  return found!;
};

describe("a born card holds the tags taken off its name (NEO-915)", () => {
  // Jason, 2026-12-19: "we should store them all".
  test("born from BSC: HC / TA are stored, LL and RC are not, and the title is clean", async () => {
    const t = convexTest(schema, modules);
    const parallelId = await parallelWithOneCard(t);
    bscState.cards.push(
      listed("41", "Jacoby Dale", "bsc-41", { attributes: ["HC", "TA", "LL", "RC"], nameTags: ["HC", "TA"] }),
    );

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    const born = await bornCard(t, parallelId, "41");
    expect(born.cardName).toBe("Jacoby Dale");
    expect(born.attributes).toEqual(["HC", "TA"]);
    expect(born.listingTitle).not.toMatch(/\b(HC|TA|LL|RC)\b/);
    expect(born.listingDescription).not.toMatch(/\b(HC|TA)\b/);
  });

  test("a card-type chip the name carried is a tag like any other: LL is stored, RC (not a name tag) is not", async () => {
    const t = convexTest(schema, modules);
    const parallelId = await parallelWithOneCard(t);
    bscState.cards.push(
      listed("41", "Jacoby Dale", "bsc-41", { attributes: ["LL", "HC", "RC"], nameTags: ["LL", "HC"] }),
    );
    slState.bySlId["SL-PARALLEL-1"].push(
      listed("42", "Pete Rose", "sl-42", { attributes: ["LL", "RC"], nameTags: ["LL"] }),
    );

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    expect((await bornCard(t, parallelId, "41")).attributes).toEqual(["LL", "HC"]);
    expect((await bornCard(t, parallelId, "42")).attributes).toEqual(["LL"]);
  });

  test("born from SportLots: the same", async () => {
    const t = convexTest(schema, modules);
    const parallelId = await parallelWithOneCard(t);
    slState.bySlId["SL-PARALLEL-1"].push(
      listed("41", "Jacoby Dale", "sl-41", { attributes: ["RC", "HC", "TA"], nameTags: ["HC", "TA"] }),
    );

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    const born = await bornCard(t, parallelId, "41");
    expect(born.attributes).toEqual(["HC", "TA"]);
    expect(born.listingTitle).not.toMatch(/\b(HC|TA|RC)\b/);
  });

  test("born from both sides: the union is stored once", async () => {
    const t = convexTest(schema, modules);
    const parallelId = await parallelWithOneCard(t);
    bscState.cards.push(listed("41", "Jacoby Dale", "bsc-41", { attributes: ["HC", "LL"], nameTags: ["HC"] }));
    slState.bySlId["SL-PARALLEL-1"].push(
      listed("41", "Jacoby Dale", "sl-41", { attributes: ["HC", "TA"], nameTags: ["HC", "TA"] }),
    );

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    const cards = (await cardsOn(t, parallelId)).filter((c) => c.cardNumber === "41");
    expect(cards).toHaveLength(1);
    expect(cards[0].attributes).toEqual(["HC", "TA"]);
    expect(cards[0].platformData.bsc?.ref).toBe("bsc-41");
    expect(cards[0].platformData.sportlots?.ref).toBe("sl-41");
  });

  test("MGR is born as the manager chip, from either side, and CO as the coach chip", async () => {
    const t = convexTest(schema, modules);
    const parallelId = await parallelWithOneCard(t);
    bscState.cards.push(
      listed("42", "Pete Rose", "bsc-42", { attributes: ["MGR", "LL"], nameTags: ["MGR"] }),
      listed("43", "Brian Pozos", "bsc-43", { attributes: ["CO"], nameTags: ["CO"] }),
    );
    slState.bySlId["SL-PARALLEL-1"].push(
      listed("44", "Sparky Anderson", "sl-44", { attributes: ["MGR", "HC"], nameTags: ["MGR", "HC"] }),
    );

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    expect((await bornCard(t, parallelId, "42")).attributes).toEqual(["MGR"]);
    expect((await bornCard(t, parallelId, "43")).attributes).toEqual(["CO"]);
    expect((await bornCard(t, parallelId, "44")).attributes).toEqual(["MGR", "HC"]);
  });

  test("a born card whose name printed no tag carries none, whatever else its row listed", async () => {
    const t = convexTest(schema, modules);
    const parallelId = await parallelWithOneCard(t);
    bscState.cards.push(listed("45", "Al Kaline", "bsc-45", { attributes: ["LL", "RC", "SP"] }));

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    expect((await bornCard(t, parallelId, "45")).attributes ?? []).toEqual([]);
  });

  test("a tag the admin named reads in the born card's description, as on any card", async () => {
    const t = convexTest(schema, modules);
    const parallelId = await parallelWithOneCard(t);
    await t.withIdentity(ADMIN).mutation(api.attributeTags.save, {
      token: "MAS",
      name: "Mascot",
    });
    bscState.cards.push(listed("46", "Mr. Met", "bsc-46", { nameTags: ["MAS"] }));

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    const born = await bornCard(t, parallelId, "46");
    expect(born.attributes).toEqual(["MAS"]);
    expect(born.listingDescription).toContain("Mascot (MAS).");
    expect(born.listingTitle).not.toMatch(/\bMAS\b/);
  });

  test("a card born on a REBUILD from an unclaimed listing carries its HC tag and the manager chip, with a clean name", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t, "none");
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "31", cardName: "Pat Smith" });
    bscState.cards = [
      listed("31", "Pat Smith", "bsc-31"),
      listed("41", "Jacoby Dale", "bsc-41", { attributes: ["HC", "MGR", "LL"], nameTags: ["HC", "MGR"] }),
    ];

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.mode).toBe("rebuild");
    const born = await bornCard(t, parallelId, "41");
    expect(born.platformData.bsc?.ref).toBe("bsc-41");
    expect(born.cardName).toBe("Jacoby Dale");
    // HC is a claimed chip; MGR (the manager claim) is born as the MGR chip.
    expect(born.attributes).toEqual(["MGR", "HC"]);
  });
});
