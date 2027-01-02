/**
 * NEO-779 — `buildParallelChecklist` with `linkExisting: true`: a parallel that
 * holds cards is never rebuilt (collected or not), and a fetched card that pairs
 * exactly once with a card holding no ref on that side is attached to it.
 *
 * Jason: "in place of the uploaded checklist the checklist would pull from what
 * exists in Neon Binder ... This would then run the same matching rules as the
 * wizard does today." Ticket: existing NB cards get the marketplace ids attached;
 * never duplicated, renamed or renumbered.
 *
 * Both adapters are replaced wholesale, as in `parallelChecklistBuild.addNew.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { BLOCKED_REVIEW_OPEN, BLOCKED_SCANS } from "./parallelChecklistBuild";
import { insertTestCard, testCardSport } from "../lib/testing/card-row";
import type { MutationCtx } from "./_generated/server";
import { teamRowFields } from "./lib/teamRow";
import { captureBscTeamLane, type BscTeamLaneItem } from "../lib/testing/bsc-team-lane";
import { drainScheduled } from "../lib/testing/drain-scheduled";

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

/** Source (insert) cards #1 Griffey and #3 Bichette; the parallel holds only Griffey, with no refs. */
async function parallelWithUnlinkedGriffey(t: T, run: "linking" | "build" | "none" = "linking") {
  const { insert } = await seedTree(t, run);
  const parallelId = await seedParallel(t, insert);
  await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });
  await insertCard(t, insert, { cardNumber: "3", cardName: "Bo Bichette", sortOrder: 3 });
  const griffey = await insertCard(t, parallelId, {
    cardNumber: "1",
    cardName: "Ken Griffey Jr.",
    sku: "KEEP-SKU-1",
    listingTitle: "Held title",
  });
  return { insert, parallelId, griffey };
}

const gr = (ref: string): StubCard => ({
  cardNumber: "1",
  cardName: "Ken Griffey Jr.",
  players: ["Ken Griffey Jr."],
  platformRef: ref,
  sourceBscSetSlug: "anime-kanji",
});

describe("linkExisting — a parallel that holds cards is linked, never rebuilt", () => {
  test("a card with no ref on a side gets the fetched ref, and nothing else about it changes", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t);
    bscState.cards = [gr("bsc-1")];
    slState.bySlId["SL-PARALLEL-1"] = [gr("sl-1")];
    const before = (await rowOf(t, griffey))!;

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    expect(result.mode).toBe("addNew");
    expect(result.rebuilt).toBe(false);
    expect(result.deletedCount).toBeUndefined();
    expect(result.alreadyHere).toEqual({ bsc: 1, sportlots: 1 });
    const after = (await rowOf(t, griffey))!;
    expect(after.platformData.bsc).toEqual({ ref: "bsc-1", src: "b0" });
    expect(after.platformData.sportlots).toEqual({ ref: "sl-1", src: "s0" });
    // Same row, same number, name, SKU and title: only the links arrived.
    const { platformData: _p, lastUpdated: _l, ...rest } = after;
    const { platformData: _bp, lastUpdated: _bl, ...restBefore } = before;
    expect(rest).toEqual(restBefore);
    // Griffey was linked in place, not copied: only #3 (a source card the
    // parallel lacks) arrives, and only the one Griffey exists.
    const cards = await cardsOn(t, parallelId);
    expect(cards.filter((c) => c.cardName === "Ken Griffey Jr.")).toHaveLength(1);
  });

  test("a ref goes only on a side the card holds none on", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t);
    await t.run((ctx) =>
      ctx.db.patch(griffey, { platformData: { sportlots: { ref: "sl-held", src: "s0" } } }),
    );
    bscState.cards = [gr("bsc-1")];
    slState.bySlId["SL-PARALLEL-1"] = [gr("sl-held")];

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    const after = (await rowOf(t, griffey))!;
    expect(after.platformData.bsc).toEqual({ ref: "bsc-1", src: "b0" });
    expect(after.platformData.sportlots).toEqual({ ref: "sl-held", src: "s0" });
  });

  test("a ref a card already holds is never replaced by another the marketplace lists", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t);
    await t.run((ctx) =>
      ctx.db.patch(griffey, { platformData: { bsc: { ref: "bsc-OLD", src: "b0" } } }),
    );
    bscState.cards = [gr("bsc-OLD"), { ...gr("bsc-NEW"), cardNumber: "7" }];
    slState.bySlId["SL-PARALLEL-1"] = [];

    await build(t, parallelId, { linkExisting: true });

    expect((await rowOf(t, griffey))!.platformData.bsc).toEqual({ ref: "bsc-OLD", src: "b0" });
  });

  test("a tie stays unlinked: two cards for one listing, or two listings for one card", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t);
    const twin = await insertCard(t, parallelId, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    bscState.cards = [gr("bsc-1")];
    // Two listings that differ: rows equal in everything but the ref are one
    // row (NEO-1107).
    slState.bySlId["SL-PARALLEL-1"] = [gr("sl-a"), { ...gr("sl-b"), attributes: ["SN"] }];

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    expect(result.ties?.bsc.count).toBe(1);
    expect(result.ties?.sportlots.count).toBe(2);
    for (const id of [griffey, twin]) {
      expect((await rowOf(t, id))!.platformData).toEqual({});
    }
  });

  test("nothing is deleted: a card the marketplace does not list stays, unlinked", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t);
    const extra = await insertCard(t, parallelId, {
      cardNumber: "88",
      cardName: "Someone Unlisted",
      platformData: { bsc: { ref: "bsc-gone", src: "b0" } },
    });
    bscState.cards = [gr("bsc-1")];
    slState.bySlId["SL-PARALLEL-1"] = [];

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.mode).toBe("addNew");
    expect(await rowOf(t, extra)).not.toBeNull();
    expect((await rowOf(t, extra))!.platformData.bsc).toEqual({ ref: "bsc-gone", src: "b0" });
    expect(await rowOf(t, griffey)).not.toBeNull();
  });

  test("an uncollected parallel with scans on its cards is linked, not blocked and not rebuilt", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t);
    await t.run((ctx) =>
      ctx.db.patch(griffey, { imageUrls: { front: "https://example.invalid/front.jpg" } }),
    );
    bscState.cards = [gr("bsc-1")];
    slState.bySlId["SL-PARALLEL-1"] = [];

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    expect(result.mode).toBe("addNew");
    expect((await rowOf(t, griffey))!.platformData.bsc).toEqual({ ref: "bsc-1", src: "b0" });
    expect((await rowOf(t, griffey))!.imageUrls?.front).toBe("https://example.invalid/front.jpg");
  });

  test("a live review still blocks it", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t);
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
    bscState.cards = [gr("bsc-1")];

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_REVIEW_OPEN);
    expect((await rowOf(t, griffey))!.platformData).toEqual({});
  });

  test("an empty parallel builds as today: copies of the source, a rebuild-mode result", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seedTree(t, "linking");
    const parallelId = await seedParallel(t, insert);
    await insertCard(t, insert, { cardNumber: "1", cardName: "Ken Griffey Jr." });
    bscState.cards = [gr("bsc-1")];
    slState.bySlId["SL-PARALLEL-1"] = [gr("sl-1")];

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    expect(result.mode).toBe("rebuild");
    expect(result.rebuilt).toBe(false);
    const cards = await cardsOn(t, parallelId);
    expect(cards).toHaveLength(1);
    expect(cards[0].platformData.bsc).toEqual({ ref: "bsc-1", src: "b0" });
  });
});

describe("without linkExisting an uncollected parallel is unchanged", () => {
  test("the cards are replaced, as before, and the old row is gone", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t, "none");
    bscState.cards = [gr("bsc-1")];
    slState.bySlId["SL-PARALLEL-1"] = [gr("sl-1")];

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.mode).toBe("rebuild");
    expect(result.rebuilt).toBe(true);
    expect(await rowOf(t, griffey)).toBeNull();
  });

  test("scans still block an uncollected parallel", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t, "none");
    await t.run((ctx) =>
      ctx.db.patch(griffey, { imageUrls: { front: "https://example.invalid/front.jpg" } }),
    );
    bscState.cards = [gr("bsc-1")];

    const result = await build(t, parallelId);

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_SCANS);
    expect(await rowOf(t, griffey)).not.toBeNull();
  });
});

/*
 * NEO-779 adversarial pass — the link mode's attach against a card that is
 * already linked, a ref another card holds, and a second run.
 */
describe("linkExisting — adversarial (NEO-779)", () => {
  test("a linked card whose ref the fetch no longer lists keeps it and is not copied a second time", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t);
    await t.run((ctx) =>
      ctx.db.patch(griffey, { platformData: { bsc: { ref: "bsc-OLD", src: "b0" } } }),
    );
    bscState.cards = [gr("bsc-NEW")];
    slState.bySlId["SL-PARALLEL-1"] = [];

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.status).toBe("built");
    expect((await rowOf(t, griffey))!.platformData.bsc).toEqual({ ref: "bsc-OLD", src: "b0" });
    const cards = await cardsOn(t, parallelId);
    expect(cards.filter((c) => c.cardName === "Ken Griffey Jr.")).toHaveLength(1);
  });

  test("a ref another parallel card already holds is not attached to a second card", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t);
    const holder = await insertCard(t, parallelId, {
      cardNumber: "1A",
      cardName: "Ken Griffey Jr.",
      platformData: { bsc: { ref: "bsc-1", src: "b0" } },
    });
    bscState.cards = [gr("bsc-1")];
    slState.bySlId["SL-PARALLEL-1"] = [];

    await build(t, parallelId, { linkExisting: true });

    expect((await rowOf(t, holder))!.platformData.bsc).toEqual({ ref: "bsc-1", src: "b0" });
    expect((await rowOf(t, griffey))!.platformData.bsc).toBeUndefined();
    const cards = await cardsOn(t, parallelId);
    expect(cards.filter((c) => c.platformData.bsc?.ref === "bsc-1")).toHaveLength(1);
  });

  test("a second link run is idempotent: no new card, the same refs", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t);
    bscState.cards = [gr("bsc-1")];
    slState.bySlId["SL-PARALLEL-1"] = [gr("sl-1")];

    await build(t, parallelId, { linkExisting: true });
    const first = await cardsOn(t, parallelId);
    await build(t, parallelId, { linkExisting: true });
    const second = await cardsOn(t, parallelId);

    expect(second.map((c) => c._id).sort()).toEqual(first.map((c) => c._id).sort());
    expect((await rowOf(t, griffey))!.platformData).toMatchObject({
      bsc: { ref: "bsc-1" },
      sportlots: { ref: "sl-1" },
    });
  });
});

/*
 * NEO-779 (S1, P-A) — the SERVER's latch decides. The wizard sends the flag on
 * every call as "this is a wizard call"; a run that is not latched `linking`
 * is a build, and a latched run never rebuilds a parallel that holds cards.
 */
describe("linkExisting — the set's run decides, not the caller (NEO-779 S1)", () => {
  test("a linking run, flag omitted (the Set Builder): production behaviour, the parallel is rebuilt", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t, "linking");
    bscState.cards = [gr("bsc-1")];
    slState.bySlId["SL-PARALLEL-1"] = [gr("sl-1")];

    const result = await build(t, parallelId);

    expect(result.status).toBe("built");
    expect(result.mode).toBe("rebuild");
    expect(result.rebuilt).toBe(true);
    expect(await rowOf(t, griffey)).toBeNull();
  });

  test("a linking run, flag sent (the wizard), a parallel with cards: refs attach and nothing is deleted", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t, "linking");
    bscState.cards = [gr("bsc-1")];

    const result = await build(t, parallelId, { linkExisting: true });

    expect(result.mode).toBe("addNew");
    expect(result.deletedCount).toBeUndefined();
    expect((await rowOf(t, griffey))!.platformData.bsc).toEqual({ ref: "bsc-1", src: "b0" });
  });

  test.each([["a brand-new build run", "build"], ["no run at all", "none"]] as const)(
    "%s with the flag sent: the parallel is rebuilt as production does, nothing is attached",
    async (_label, run) => {
      const t = convexTest(schema, modules);
      const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t, run);
      bscState.cards = [gr("bsc-1")];
      slState.bySlId["SL-PARALLEL-1"] = [gr("sl-1")];

      const result = await build(t, parallelId, { linkExisting: true });

      expect(result.mode).toBe("rebuild");
      expect(result.rebuilt).toBe(true);
      expect(await rowOf(t, griffey)).toBeNull();
    },
  );

  test("a linking run, flag omitted: scans block exactly as in production", async () => {
    const t = convexTest(schema, modules);
    const { parallelId, griffey } = await parallelWithUnlinkedGriffey(t, "linking");
    await t.run((ctx) =>
      ctx.db.patch(griffey, { imageUrls: { front: "https://example.invalid/front.jpg" } }),
    );
    bscState.cards = [gr("bsc-1")];

    const result = await build(t, parallelId);

    // No flag: production's block.
    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_SCANS);
    expect(await rowOf(t, griffey)).not.toBeNull();
  });
});
