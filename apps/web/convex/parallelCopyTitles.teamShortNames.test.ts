/**
 * NEO-852 — a team's `titleShortNames` on a parallel copy's title dialog.
 * `failingTitles` hands the client the copy's inputs, team splits included, and
 * its returns validator is strict: a split field it does not name makes the
 * dialog throw. The box rewrite then builds the title server-side with the
 * same list. Copies are made by the real build, as in
 * `parallelCopyTitles.test.ts`, whose mocks and fixture this file repeats.
 */

import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { normalizePlayerName } from "./players";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { assessParallelCopyTitle, storedTitleFails } from "./features/carriedTitle";
import { insertTestCard } from "../lib/testing/card-row";
import { drainScheduled } from "../lib/testing/drain-scheduled";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo535_dialog",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo535_dialog",
  role: "admin",
};
const SENTINEL = 1_700_000_000_000;
const PARALLEL = "Kanji Orange Wave Refractor Sapphire Gold XYZW";
const SET_FACTS = { season: "2024", manufacturer: "Topps" };
const BOX = "Anime Kanji XYZW";

type StubCard = { cardNumber: string; cardName: string; platformRef: string };

const bscState = vi.hoisted(() => ({ cards: [] as StubCard[] }));
const requeued = vi.hoisted(() => [] as string[]);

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
      handler: async () => ({ success: true, cards: bscState.cards }),
    }),
  };
});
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
      handler: async () => ({ success: true, cards: [] }),
    }),
  };
});
vi.mock("./listingTitleRequeue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./listingTitleRequeue")>();
  return {
    ...actual,
    queueRetitledCardNow: async (_ctx: unknown, cardId: string) => {
      requeued.push(cardId);
      return 0;
    },
  };
});

beforeEach(() => {
  bscState.cards = [];
  requeued.length = 0;
});

type T = ReturnType<typeof convexTest>;

async function seed(t: T, parallelFeatures: Record<string, string> = {}) {
  return t.run(async (ctx) => {
    const sport = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: { bsc: { b0: "baseball" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    const year = await ctx.db.insert("selectorOptions", {
      level: "year",
      value: "2024",
      parentId: sport,
      platformData: { bsc: { b0: "2024" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    const setName = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Topps Chrome",
      parentId: year,
      platformData: { bsc: { b0: "topps-chrome" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    const inserts = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Inserts",
      parentId: setName,
      platformData: { bsc: { b0: "insert" } },
      platformFacets: { bsc: { b0: "variant" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    const anime = await ctx.db.insert("selectorOptions", {
      level: "insert",
      value: "Anime",
      parentId: inserts,
      platformData: { bsc: { b0: "anime" } },
      platformFacets: { bsc: { b0: "variantName" } },
      features: { ...SET_FACTS, cardType: "Insert" },
      children: [],
      lastUpdated: SENTINEL,
    });
    const parallel = await ctx.db.insert("selectorOptions", {
      level: "parallel",
      value: PARALLEL,
      parentId: anime,
      platformData: { bsc: { b0: "kanji-xyzw" } },
      platformFacets: { bsc: { b0: "variantName" } },
      features: { ...SET_FACTS, cardType: "Parallel", ...parallelFeatures },
      children: [],
      lastUpdated: SENTINEL,
    });
    await ctx.db.patch(inserts, { children: [anime] });
    await ctx.db.patch(anime, { children: [parallel] });
    const trout = await ctx.db.insert("players", {
      name: "Mike Trout",
      nameNormalized: normalizePlayerName("Mike Trout"),
      sportId: sport,
      lastUpdated: SENTINEL,
    });
    const albo = await ctx.db.insert("players", {
      name: "Al Bo",
      nameNormalized: normalizePlayerName("Al Bo"),
      sportId: sport,
      lastUpdated: SENTINEL,
    });
    return { anime, parallel, trout, albo };
  });
}

async function addSourceCard(
  t: T,
  anime: Id<"selectorOptions">,
  card: Partial<Doc<"cardChecklist">> & { cardNumber: string; cardName: string },
) {
  bscState.cards.push({
    cardNumber: card.cardNumber,
    cardName: card.cardName,
    platformRef: `bsc-${card.cardNumber}`,
  });
  return t.run(async (ctx) =>
    insertTestCard(ctx, {
      selectorOptionId: anime,
      platformData: {},
      // NEO-661: a teamless source card is pink and holds the build. "No Team"
      // is the default here because a team's name would join the title and
      // move these tests' length-tuned outcomes.
      teamNoneConfirmedAt: SENTINEL,
      sortOrder: Number.parseInt(card.cardNumber, 10) || 0,
      lastUpdated: SENTINEL,
      features: { ...SET_FACTS, cardType: "Insert" },
      ...card,
    }),
  );
}

const build = (t: T, parallelId: Id<"selectorOptions">) =>
  t
    .withIdentity(ADMIN)
    .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

const cardsOn = (t: T, selectorOptionId: Id<"selectorOptions">) =>
  t.run(async (ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", selectorOptionId))
      .collect(),
  );

const byNumber = async (t: T, parallel: Id<"selectorOptions">) =>
  new Map((await cardsOn(t, parallel)).map((c) => [c.cardNumber, c]));

/**
 * The standard parallel: #1 fits (Al Bo), #2 carried a hand edit, #3 fails
 * with nothing to carry, #4 fails although its source has a hand edit (too
 * long re-headed), so the dialog gets its carried rest.
 */
async function standardParallel(t: T) {
  const ids = await seed(t);
  await addSourceCard(t, ids.anime, { cardNumber: "1", cardName: "Al Bo", playerIds: [ids.albo] });
  await addSourceCard(t, ids.anime, {
    cardNumber: "2",
    cardName: "Mike Trout",
    playerIds: [ids.trout],
    listingTitle: "2024 Topps Chrome Anime Trout",
  });
  await addSourceCard(t, ids.anime, { cardNumber: "3", cardName: "Mike Trout", playerIds: [ids.trout] });
  await addSourceCard(t, ids.anime, {
    cardNumber: "4",
    cardName: "Mike Trout",
    playerIds: [ids.trout],
    listingTitle: "2024 Topps Chrome Anime Trout Halos Angels Rookie Card",
  });
  const result = await build(t, ids.parallel);
  expect(result.copied).toBe(4);
  expect(result.titlesToFix).toBe(2);
  return { ...ids, cards: await byNumber(t, ids.parallel) };
}

const failingTitles = (
  t: T,
  parallelId: Id<"selectorOptions">,
  cursor?: string,
  wantCards?: number,
) =>
  t.withIdentity(ADMIN).query(api.parallelCopyTitles.failingTitles, {
    parallelId,
    ...(cursor ? { cursor } : {}),
    ...(wantCards !== undefined ? { wantCards } : {}),
  });

const save = (
  t: T,
  args: { parallelId: Id<"selectorOptions">; listingShortName?: string; cards: never[] },
) => t.withIdentity(ADMIN).mutation(api.parallelCopyTitles.saveTitleFixes, args);

describe("NEO-852 — a team with title short names on a parallel copy", () => {
  // "Anime Kanji XYZW <45 Qs> #5 Tohoku Rakuten Golden Eagles" is over the cap
  // even with the "#" trimmed, so the team part has to give; the row lists
  // "Eagles", which is what the title says.
  const LONG_NAME = "Q".repeat(45);
  const EAGLES = "Tohoku Rakuten Golden Eagles";

  test("failingTitles hands back the list, and the box rewrite says the listed name", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    const { eagles, long } = await t.run(async (ctx) => {
      const sport = (await ctx.db.get(ids.trout))!.sportId;
      const eagles = await ctx.db.insert("teams", {
        name: EAGLES,
        nameNormalized: normalizeEntityName(EAGLES),
        sportId: sport,
        titleShortNames: ["Eagles"],
        lastUpdated: SENTINEL,
      });
      const long = await ctx.db.insert("players", {
        name: LONG_NAME,
        nameNormalized: normalizePlayerName(LONG_NAME),
        sportId: sport,
        lastUpdated: SENTINEL,
      });
      return { eagles, long };
    });
    await addSourceCard(t, ids.anime, {
      cardNumber: "5",
      cardName: LONG_NAME,
      playerIds: [long],
      teamNoneConfirmedAt: undefined,
      teamOnCardIds: [eagles],
    });
    expect((await build(t, ids.parallel)).copied).toBe(1);

    // The returns validator accepts the list (it throws on an undeclared field).
    const page = await failingTitles(t, ids.parallel);
    expect(page.cards.map((c) => c.cardNumber)).toEqual(["5"]);
    const [five] = page.cards;
    expect(five.inputs.teamSplits).toEqual([{ location: "", name: EAGLES, titleShortNames: ["Eagles"] }]);

    const shown = assessParallelCopyTitle({ ...five.inputs, setShortName: BOX }, five.carriedRest).title;
    expect(shown).toBe(`${BOX} ${LONG_NAME} 5 Eagles Baseball`);

    await save(t, { parallelId: ids.parallel, listingShortName: BOX, cards: [] });
    await drainScheduled(t);
    const copy = (await byNumber(t, ids.parallel)).get("5")!;
    expect(copy.listingTitle).toBe(`${BOX} ${LONG_NAME} 5 Eagles Baseball`);
    expect(storedTitleFails(copy)).toBe(false);
  });
});
