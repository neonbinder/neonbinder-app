/**
 * NEO-1107 — which cards a parallel gets, and how they match its source, in
 * both modes: a first build, and the add-only check over a parallel a collector
 * already holds a card of. The adapters are replaced; the parallel's list and
 * the source's own list are told apart by the request's facets.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { normalizePlayerName } from "./players";
import {
  BLOCKED_NOTHING_MATCHED,
  BLOCKED_SECTION_UNREAD,
  blockedSideFailed,
} from "./parallelChecklistBuild";
import { insertTestCard, testCardSport } from "../lib/testing/card-row";
import { teamRowFields } from "./lib/teamRow";
import { setRowChecklistSections } from "./lib/publishedChecklistSections";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo1107",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo1107",
  role: "admin",
};
const SENTINEL = 1_700_000_000_000;

type StubCard = {
  cardNumber: string;
  cardName: string;
  players?: string[];
  isVariation?: boolean;
  cardVariation?: string;
  attributes?: string[];
  printRun?: number;
  platformRef: string;
  sourceBscSetSlug?: string;
};

const bsc = vi.hoisted(() => ({
  own: [] as StubCard[],
  source: [] as StubCard[],
  sourceFails: false,
  /** "own" or "source", in call order. */
  calls: [] as string[],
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
        facetFilters: v.optional(v.record(v.string(), v.array(v.string()))),
        sourceFacet: v.optional(v.string()),
      },
      returns: v.any(),
      handler: async (_ctx, args) => {
        const own = JSON.stringify(args.facetFilters ?? {}).includes("par-slug");
        bsc.calls.push(own ? "own" : "source");
        if (!own && bsc.sourceFails) return { success: false, cards: [] };
        return { success: true, cards: own ? bsc.own : bsc.source };
      },
    }),
  };
});

/** SportLots lists by set id: "sl-par" the parallel's, "sl-src" the source's. */
const sl = vi.hoisted(() => ({
  bySlId: {} as Record<string, StubCard[]>,
  fails: new Set<string>(),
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
        cacheSetId: v.optional(v.string()),
      },
      returns: v.any(),
      handler: async (_ctx, args) => {
        const slId = args.platformFilters?.parallel ?? "";
        sl.calls.push(slId);
        if (sl.fails.has(slId)) return { success: false, cards: [] };
        return { success: true, cards: sl.bySlId[slId] ?? [] };
      },
    }),
  };
});

/** Makes the read of the parallel's own checklist sections throw. */
const sectionRead = vi.hoisted(() => ({ fails: false }));
vi.mock("./lib/publishedChecklistSections", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/publishedChecklistSections")>();
  return {
    ...actual,
    sectionByKey: async (...args: Parameters<typeof actual.sectionByKey>) => {
      if (sectionRead.fails) throw new Error("section read failed");
      return actual.sectionByKey(...args);
    },
  };
});

beforeEach(() => {
  sectionRead.fails = false;
  bsc.own = [];
  bsc.source = [];
  bsc.sourceFails = false;
  bsc.calls = [];
  sl.bySlId = {};
  sl.fails = new Set();
  sl.calls = [];
});

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;
type SectionRow = {
  number: string;
  players: string[];
  teams: string[];
  variationName?: string;
  chips?: string[];
  printRun?: number;
  noTeam?: boolean;
  rookie?: boolean;
  prospect?: boolean;
};
type Mode = "rebuild" | "addNew";

async function node(
  t: T,
  level: string,
  value: string,
  parentId?: SO,
  extra: Record<string, unknown> = {},
): Promise<SO> {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("selectorOptions", {
      level: level as never,
      value,
      ...(parentId ? { parentId } : {}),
      platformData: {},
      children: [],
      lastUpdated: SENTINEL,
      ...extra,
    });
    if (parentId) {
      const parent = (await ctx.db.get(parentId))!;
      await ctx.db.patch(parentId, { children: [...(parent.children ?? []), id] });
    }
    return id;
  });
}

async function teamId(ctx: MutationCtx, rowId: SO) {
  const sportId = await testCardSport(ctx, rowId);
  const existing = (await ctx.db.query("teams").collect()).find((x) => x.name === "Neutrals");
  if (existing) return existing._id;
  return ctx.db.insert("teams", {
    ...teamRowFields({ location: "Neutral", name: "Neutrals" }),
    sportId,
    lastUpdated: SENTINEL,
  });
}

type CardOptions = Partial<Doc<"cardChecklist">> & {
  number: string;
  /** The one player on the card; absent, a team card named `cardName`. */
  who?: string;
  ref?: string;
};

let order = 0;
async function addCard(t: T, rowId: SO, options: CardOptions): Promise<Id<"cardChecklist">> {
  const { number, who, ref, ...rest } = options;
  return t.run(async (ctx) => {
    const sport = (await ctx.db.query("selectorOptions").collect()).find(
      (r) => r.level === "sport",
    )!;
    let playerId: Id<"players"> | undefined;
    if (who) {
      const found = (await ctx.db.query("players").collect()).find((p) => p.name === who);
      playerId =
        found?._id ??
        (await ctx.db.insert("players", {
          name: who,
          nameNormalized: normalizePlayerName(who),
          sportId: sport._id,
          lastUpdated: SENTINEL,
        }));
    }
    return insertTestCard(ctx, {
      selectorOptionId: rowId,
      cardNumber: number,
      cardName: who ?? "Team Card",
      ...(playerId
        ? { playerIds: [playerId], playerLinks: [{ playerId, nameOnCard: who! }] }
        : {}),
      platformData: ref ? { bsc: { ref, src: "b0" } } : {},
      teamOnCardIds: [await teamId(ctx, rowId)],
      sortOrder: order++,
      lastUpdated: SENTINEL,
      ...rest,
    });
  });
}

/** One row of a marketplace list. */
const listed = (
  ref: string,
  number: string,
  who: string,
  extra: Partial<StubCard> = {},
): StubCard => ({
  platformRef: ref,
  cardNumber: number,
  cardName: who,
  players: [who],
  sourceBscSetSlug: "par-slug",
  ...extra,
});

/**
 * sport → year → set → Insert type → source insert → parallel. In `addNew` the
 * parallel holds one card a collector owns, on no list and in no source.
 */
async function seed(
  t: T,
  mode: Mode,
  options: { linked?: boolean; sportlots?: boolean; parallel?: Record<string, unknown> } = {},
) {
  const slot = (id: string) => (options.sportlots ? { sportlots: { s0: id } } : {});
  const sport = await node(t, "sport", "Baseball", undefined, {
    platformData: { bsc: { b0: "baseball" }, ...slot("BB") },
  });
  const year = await node(t, "year", "2024", sport, {
    platformData: { bsc: { b0: "2024" }, ...slot("2024") },
  });
  const set = await node(t, "setName", "Bowman", year, {
    platformData: { bsc: { b0: "bowman" } },
  });
  const type = await node(t, "variantType", "Insert", set, {
    platformData: { bsc: { b0: "insert" } },
    platformFacets: { bsc: { b0: "variant" } },
  });
  const source = await node(t, "insert", "Anime", type, {
    platformData: { bsc: { b0: "src-slug" }, ...slot("sl-src") },
  });
  const parallel = await node(
    t,
    "parallel",
    "Anime Gold",
    source,
    {
      ...(options.linked === false
        ? {}
        : {
            platformData: { bsc: { b0: "par-slug" }, ...slot("sl-par") },
            platformFacets: { bsc: { b0: "variantName" } },
          }),
      ...options.parallel,
    },
  );
  if (mode === "addNew") await collect(t, await addCard(t, parallel, { number: "900", who: "Anchor Person" }));
  return { set, source, parallel };
}

const collect = (t: T, cardId: Id<"cardChecklist">) =>
  t.run(async (ctx) => {
    const card = (await ctx.db.get(cardId))!;
    const homeId = await ctx.db.insert("collectionContainers", {
      ownerId: "collector_1",
      kind: "binder",
      system: "main",
      name: "Main",
      lastUpdated: SENTINEL,
    });
    await ctx.db.insert("collectionCopies", {
      ownerId: "collector_1",
      cardId,
      variantId: card.selectorOptionId,
      setId: card.selectorOptionId,
      homeId,
      quantity: 1,
      lastUpdated: SENTINEL,
    });
  });

async function section(t: T, set: SO, row: SO, rows: SectionRow[]) {
  const who = t.withIdentity(ADMIN);
  const { checklistId } = await who.mutation(api.publishedChecklists.start, {
    setId: set,
    fileName: "checklist.csv",
    format: "csv",
  });
  await who.mutation(api.publishedChecklists.addSections, {
    checklistId,
    firstOrdinal: 0,
    sections: [{ name: "Anime Gold", rows }],
  });
  await who.mutation(api.publishedChecklists.finish, {
    checklistId,
    sectionCount: 1,
    rowCount: rows.length,
  });
  await t.run((ctx) =>
    setRowChecklistSections(ctx, {
      rowId: row,
      setId: set,
      keys: ["Anime Gold"],
      userId: ADMIN.subject,
    }),
  );
}

const row = (number: string, who: string, extra: Partial<SectionRow> = {}): SectionRow => ({
  number,
  players: [who],
  teams: [],
  ...extra,
});

const build = (t: T, parallelId: SO) =>
  t.withIdentity(ADMIN).action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId });

/** The parallel's cards, without `seed`'s anchor. */
async function made(t: T, parallel: SO) {
  const cards = await t.run((ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", parallel))
      .collect(),
  );
  return cards
    .filter((c) => c.cardName !== "Anchor Person")
    .sort((a, b) => a.cardNumber.localeCompare(b.cardNumber) || a.cardName.localeCompare(b.cardName));
}
/** `number name ref` per card, "-" where it holds no link. */
const shape = async (t: T, parallel: SO) =>
  (await made(t, parallel)).map(
    (c) => `${c.cardNumber} ${c.cardName} ${c.platformData.bsc?.ref ?? "-"}`,
  );

describe.each<Mode>(["rebuild", "addNew"])("which cards a parallel gets — %s", (mode) => {
  test("listed and on the source is copied, listed only here is born, left out on the source is not built", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "1", who: "Aaron Able", ref: "s-1" });
    bsc.source = [listed("s-1", "1", "Aaron Able"), listed("s-2", "2", "Bob Baker")];
    bsc.own = [
      listed("p-1", "1", "Aaron Able"),
      listed("p-2", "2", "Bob Baker"),
      listed("p-3", "3", "Cal Cole"),
    ];

    const result = await build(t, parallel);

    expect(result.status).toBe("built");
    expect(result.mode).toBe(mode);
    expect(await shape(t, parallel)).toEqual(["1 Aaron Able p-1", "3 Cal Cole p-3"]);
    expect(result.leftOutOnSource).toEqual({ count: 1, cards: ["#2 Bob Baker"] });
    expect(bsc.calls).toEqual(["own", "source"]);
  });

  test("a card the source left out is built, linked, when the parallel's section lists it", async () => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "1", who: "Aaron Able", ref: "s-1" });
    await section(t, set, parallel, [row("1", "Aaron Able"), row("2", "Bob Baker")]);
    bsc.source = [listed("s-1", "1", "Aaron Able"), listed("s-2", "2", "Bob Baker")];
    bsc.own = [listed("p-1", "1", "Aaron Able"), listed("p-2", "2", "Bob Baker")];

    const result = await build(t, parallel);

    // Built once, from the marketplace row, never a second time from the section.
    expect(await shape(t, parallel)).toEqual(["1 Aaron Able p-1", "2 Bob Baker p-2"]);
    expect(result.leftOutOnSource.count).toBe(0);
  });

  test("the section copies an unlisted source card, builds its own rows, and leaves the rest off", async () => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "1", who: "Aaron Able", ref: "s-1" });
    await addCard(t, source, { number: "4", who: "Dee Dunn" });
    await addCard(t, source, { number: "5", who: "Eve East" });
    await section(t, set, parallel, [
      row("1", "Aaron Able"),
      row("4", "Dee Dunn"),
      row("9", "Zed Zane"),
    ]);
    bsc.source = [listed("s-1", "1", "Aaron Able")];
    bsc.own = [listed("p-1", "1", "Aaron Able")];

    const result = await build(t, parallel);

    expect(await shape(t, parallel)).toEqual([
      "1 Aaron Able p-1",
      "4 Dee Dunn -",
      "9 Zed Zane -",
    ]);
    if (mode === "rebuild") {
      expect(result).toMatchObject({ copied: 2, notCopied: 1, added: { count: 1 } });
    } else {
      expect(result.added?.count).toBe(3);
    }
  });

  test("with no section, a source card on no list is left off", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "1", who: "Aaron Able", ref: "s-1" });
    await addCard(t, source, { number: "5", who: "Eve East" });
    bsc.own = [listed("p-1", "1", "Aaron Able")];
    bsc.source = [listed("s-1", "1", "Aaron Able")];

    await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(["1 Aaron Able p-1"]);
  });

  test("lists with no card and no section: a first build copies the whole source unlinked, add-new adds nothing", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "1", who: "Aaron Able" });
    await addCard(t, source, { number: "2", who: "Bob Baker" });

    const result = await build(t, parallel);

    expect(result.status).toBe("built");
    if (mode === "rebuild") {
      expect(result.copiedUnlisted).toBe(true);
      expect(await shape(t, parallel)).toEqual(["1 Aaron Able -", "2 Bob Baker -"]);
    } else {
      expect(result.copiedUnlisted).toBeUndefined();
      expect(result.added?.count).toBe(0);
      expect(await shape(t, parallel)).toEqual([]);
    }
  });

  test("lists with no card and a section: the section's cards", async () => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "1", who: "Aaron Able" });
    await addCard(t, source, { number: "2", who: "Bob Baker" });
    await section(t, set, parallel, [row("1", "Aaron Able"), row("9", "Zed Zane")]);

    const result = await build(t, parallel);

    expect(result.copiedUnlisted).toBeUndefined();
    expect(await shape(t, parallel)).toEqual(["1 Aaron Able -", "9 Zed Zane -"]);
  });

  test("no marketplace ids and a section: the section's cards, no marketplace asked", async () => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, mode, { linked: false });
    await addCard(t, source, { number: "1", who: "Aaron Able" });
    await addCard(t, source, { number: "5", who: "Eve East" });
    await section(t, set, parallel, [row("1", "Aaron Able"), row("9", "Zed Zane")]);

    await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(["1 Aaron Able -", "9 Zed Zane -"]);
    expect(bsc.calls).toEqual([]);
  });

  test("no marketplace ids and no section: a first build takes every source card", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode, { linked: false });
    await addCard(t, source, { number: "1", who: "Aaron Able" });
    await addCard(t, source, { number: "5", who: "Eve East" });

    await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(
      mode === "rebuild" ? ["1 Aaron Able -", "5 Eve East -"] : [],
    );
  });

  test("the source's list is not read when every row links by its own key", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "1", who: "Aaron Able", ref: "s-1" });
    bsc.own = [listed("p-1", "1", "Aaron Able")];

    await build(t, parallel);

    expect(bsc.calls).toEqual(["own"]);
  });

  test("a source holding no ref on a side has no list requested for it", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "1", who: "Aaron Able" });
    bsc.own = [listed("p-1", "1", "Aaron Able"), listed("p-2", "2", "Bob Baker")];

    await build(t, parallel);

    expect(bsc.calls).toEqual(["own"]);
  });

  test("a source list that fails stops the build before anything is written", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "1", who: "Aaron Able", ref: "s-1" });
    bsc.own = [listed("p-1", "1", "Aaron Able"), listed("p-2", "2", "Bob Baker")];
    bsc.sourceFails = true;

    const result = await build(t, parallel);

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(blockedSideFailed("bsc", "other"));
    expect(result.sidesFetched).toEqual(["bsc"]);
    expect(await shape(t, parallel)).toEqual([]);
  });

  test("a checklist section that can't be read stops the build before anything is written", async () => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "1", who: "Aaron Able", ref: "s-1" });
    await section(t, set, parallel, [row("1", "Aaron Able")]);
    bsc.own = [listed("p-1", "1", "Aaron Able")];
    bsc.source = [listed("s-1", "1", "Aaron Able")];
    const all = () => t.run((ctx) => ctx.db.query("cardChecklist").collect());
    const before = await all();
    sectionRead.fails = true;

    const result = await build(t, parallel);

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_SECTION_UNREAD);
    expect(result.mode).toBe(mode);
    expect(await all()).toEqual(before);
  });

  test("a variation is keyed by its name: the copy takes the parallel's own letter", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    const plain = await addCard(t, source, { number: "38", who: "Ken Kay", ref: "s-0" });
    await addCard(t, source, {
      number: "38b",
      who: "Ken Kay",
      ref: "s-b",
      cardVariation: "Action Variation",
      variationOfCardId: plain,
    });
    await addCard(t, source, {
      number: "38c",
      who: "Ken Kay",
      ref: "s-c",
      cardVariation: "Photo Variation",
      variationOfCardId: plain,
    });
    const variation = (ref: string, number: string, name: string) =>
      listed(ref, number, "Ken Kay", { isVariation: true, cardVariation: name });
    bsc.source = [
      listed("s-0", "38", "Ken Kay"),
      variation("s-b", "38b", "Action Variation"),
      variation("s-c", "38c", "Photo Variation"),
    ];
    bsc.own = [
      listed("p-0", "38", "Ken Kay"),
      variation("p-b", "38b", "Photo Variation"),
      variation("p-c", "38c", "Action Variation"),
    ];

    await build(t, parallel);

    expect(
      (await made(t, parallel)).map((c) => [c.cardNumber, c.cardVariation, c.platformData.bsc?.ref]),
    ).toEqual([
      ["38", undefined, "p-0"],
      ["38b", "Photo Variation", "p-b"],
      ["38c", "Action Variation", "p-c"],
    ]);
  });

  test("a bare number never replaces a variation's letter", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, {
      number: "38c",
      who: "Ken Kay",
      ref: "s-c",
      cardVariation: "Photo Variation",
    });
    bsc.source = [
      listed("s-c", "38c", "Ken Kay", { isVariation: true, cardVariation: "Photo Variation" }),
    ];
    bsc.own = [
      listed("p-c", "38", "Ken Kay", { isVariation: true, cardVariation: "Photo Variation" }),
    ];

    await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(["38c Ken Kay p-c"]);
  });

  test("an Etch row is never put on the Award Winner card that has its letter", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    for (const [number, name, ref] of [
      ["266b", "Award Winner Variation", "s-aw"],
      ["266c", "Etch Variation", "s-etch"],
    ]) {
      await addCard(t, source, { number, who: "Ann Ace", ref, cardVariation: name });
    }
    bsc.source = [
      listed("s-aw", "266b", "Ann Ace", { isVariation: true, cardVariation: "Award Winner Variation" }),
      listed("s-etch", "266c", "Ann Ace", { isVariation: true, cardVariation: "Etch Variation" }),
    ];
    bsc.own = [
      listed("p-etch", "266b", "Ann Ace", { isVariation: true, cardVariation: "Etch Variation" }),
    ];

    const result = await build(t, parallel);

    expect((await made(t, parallel)).map((c) => [c.cardNumber, c.cardVariation])).toEqual([
      ["266b", "Etch Variation"],
    ]);
    // The card left off shares its number with the one built: named by its variation.
    if (mode === "rebuild") {
      expect(result.cards.leftOff).toEqual(["#266b Ann Ace, Award Winner Variation"]);
    }
  });

  test("a list that prints each card twice builds one of each", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "1", who: "Aaron Able", ref: "s-1" });
    bsc.own = [listed("p-b", "1", "Aaron Able"), listed("p-a", "1", "Aaron Able")];
    bsc.source = [listed("s-1", "1", "Aaron Able")];

    const result = await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(["1 Aaron Able p-a"]);
    expect(result.extraOnMarketplace.bsc.count).toBe(0);
  });

  test("a corrected name and number still link through the source's list, and keep NB's", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "12", who: "Aaron Able", ref: "s-1" });
    bsc.source = [listed("s-1", "13", "Aron Abel")];
    bsc.own = [listed("p-1", "13", "Aron Abel")];

    await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(["12 Aaron Able p-1"]);
  });

  test("an all-NNO list: a team card and tagged repeats each find their own", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "NNO", ref: "s-team" });
    await addCard(t, source, { number: "NNO", who: "Lee Low", ref: "s-bts", attributes: ["BTS"] });
    await addCard(t, source, { number: "NNO", who: "Lee Low", ref: "s-btr", attributes: ["BTR"] });
    const team = (ref: string): StubCard => ({
      platformRef: ref,
      cardNumber: "NNO",
      cardName: "Team Card",
      players: [],
    });
    bsc.source = [
      team("s-team"),
      listed("s-bts", "NNO", "Lee Low", { attributes: ["BTS"] }),
      listed("s-btr", "NNO", "Lee Low", { attributes: ["BTR"] }),
    ];
    bsc.own = [
      listed("p-btr", "NNO", "Lee Low", { attributes: ["BTR"] }),
      listed("p-bts", "NNO", "Lee Low", { attributes: ["BTS"] }),
      team("p-team"),
    ];

    await build(t, parallel);

    expect(
      (await made(t, parallel))
        .map((c) => [c.platformData.bsc?.ref, (c.attributes ?? []).filter((a) => a.startsWith("BT"))])
        .sort(),
    ).toEqual([
      ["p-btr", ["BTR"]],
      ["p-bts", ["BTS"]],
      ["p-team", []],
    ]);
  });

  test("two untagged cards of one name with no number give two cards", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "NNO", who: "Lee Low", ref: "s-1" });
    await addCard(t, source, { number: "NNO", who: "Lee Low", ref: "s-2" });
    bsc.source = [listed("s-1", "NNO", "Lee Low"), listed("s-2", "NNO", "Lee Low")];
    bsc.own = [listed("p-1", "NNO", "Lee Low"), listed("p-2", "NNO", "Lee Low")];

    await build(t, parallel);

    expect((await made(t, parallel)).map((c) => c.platformData.bsc?.ref).sort()).toEqual([
      "p-1",
      "p-2",
    ]);
  });

  test("NUM follows the parallel's own card, on copies and born cards alike", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "1", who: "Aaron Able", attributes: ["NUM", "RC"] });
    await addCard(t, source, { number: "2", who: "Bob Baker" });
    await addCard(t, source, { number: "3", who: "Cal Cole" });
    bsc.own = [
      listed("p-1", "1", "Aaron Able"),
      listed("p-2", "2", "Bob Baker", { printRun: 10 }),
      listed("p-3", "3", "Cal Cole", { attributes: ["NUM"] }),
      listed("p-4", "4", "Dee Dunn", { printRun: 25 }),
    ];

    await build(t, parallel);

    expect(
      (await made(t, parallel)).map((c) => [c.cardNumber, c.attributes ?? [], c.printRun]),
    ).toEqual([
      ["1", ["RC"], undefined],
      ["2", ["NUM"], 10],
      ["3", ["NUM"], undefined],
      ["4", ["NUM"], 25],
    ]);
  });

  test("a born variation is a rookie card only when it pictures the plain card's player", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "38", who: "Ken Kay", attributes: ["RC"] });
    await addCard(t, source, { number: "40", who: "Lee Low", attributes: ["RC"] });
    const photo = { isVariation: true, cardVariation: "Photo Variation" };
    bsc.own = [
      listed("p-38", "38", "Ken Kay"),
      listed("p-38b", "38b", "Ken Kay", photo),
      listed("p-40", "40", "Lee Low"),
      listed("p-40b", "40b", "Mo Moss", photo),
    ];

    await build(t, parallel);

    const rookies = Object.fromEntries(
      (await made(t, parallel)).map((c) => [c.cardNumber, (c.attributes ?? []).includes("RC")]),
    );
    expect(rookies).toEqual({ "38": true, "38b": true, "40": true, "40b": false });
  });
});

describe("a set with no Base that counts: a parallel with its own section (NEO-1138, NEO-1107)", () => {
  test("it takes that section's cards alone, from the picked parallel", async () => {
    const t = convexTest(schema, modules);
    const sport = await node(t, "sport", "Baseball", undefined, { platformData: {} });
    const year = await node(t, "year", "2024", sport);
    const set = await node(t, "setName", "Bowman", year);
    // Nothing fills this Base: no link, no section, no job.
    const base = await node(t, "variantType", "Base", set);
    const type = await node(t, "variantType", "Parallel", set);
    const picked = await node(t, "insert", "Gold", type);
    const parallel = await node(t, "insert", "Anime Gold", type);
    await addCard(t, picked, { number: "1", who: "Aaron Able" });
    await addCard(t, picked, { number: "5", who: "Eve East" });
    await t.run((ctx) => ctx.db.patch(type, { parallelSourceId: picked }));
    await section(t, set, parallel, [row("1", "Aaron Able"), row("9", "Zed Zane")]);

    await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(["1 Aaron Able -", "9 Zed Zane -"]);
    expect(await made(t, base)).toEqual([]);
  });
});

describe("a parallel copied because no marketplace lists it, with one paused", () => {
  afterEach(() => vi.unstubAllEnvs());

  test("says which paused side it holds ids on and did not read", async () => {
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "sportlots");
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, "rebuild");
    await addCard(t, source, { number: "1", who: "Aaron Able" });
    // Without the pause SportLots would be asked: its sport and year are linked too.
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("selectorOptions").collect()) {
        if (row.level !== "sport" && row.level !== "year" && row._id !== parallel) continue;
        await ctx.db.patch(row._id, {
          platformData: { ...row.platformData, sportlots: { s0: "900" } },
        });
      }
    });

    const result = await build(t, parallel);

    expect(result.copiedUnlisted).toBe(true);
    expect(result.sidesPaused).toEqual(["sportlots"]);
    expect(result.sidesFetched).toEqual(["bsc"]);
  });

  test("with no ids on the paused side there is nothing to say", async () => {
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "sportlots");
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, "rebuild");
    await addCard(t, source, { number: "1", who: "Aaron Able" });

    const result = await build(t, parallel);

    expect(result.copiedUnlisted).toBe(true);
    expect(result).not.toHaveProperty("sidesPaused");
  });
});

describe("a parallel that already holds cards", () => {
  test("a second ref a card holds is kept and is not reported as no longer listed", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, "rebuild");
    await addCard(t, source, { number: "1", who: "Aaron Able", ref: "s-1" });
    await addCard(t, parallel, { number: "1", who: "Aaron Able", ref: "p-b" });
    bsc.own = [listed("p-a", "1", "Aaron Able"), listed("p-b", "1", "Aaron Able")];
    bsc.source = [listed("s-1", "1", "Aaron Able")];

    const result = await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(["1 Aaron Able p-b"]);
    expect(result.earlierLinksMissing.bsc).toBe(0);
    expect(result.stillListedNotRelinked.bsc).toBe(0);
  });

  test("lists with no card and no section are refused and the cards kept", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, "rebuild");
    await addCard(t, source, { number: "1", who: "Aaron Able" });
    await addCard(t, parallel, { number: "7", who: "Old Owen" });

    const result = await build(t, parallel);

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_NOTHING_MATCHED);
    expect(await shape(t, parallel)).toEqual(["7 Old Owen -"]);
  });
});

describe.each<Mode>(["rebuild", "addNew"])("left out on the source — %s (NEO-1107)", (mode) => {
  test("a row a parent card with no ref has the number of was not left out", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "1", who: "Aaron Able", ref: "s-1" });
    await addCard(t, source, { number: "5", who: "John Smith" });
    bsc.source = [listed("s-1", "1", "Aaron Able"), listed("s-5", "5", "Jon Smyth")];
    bsc.own = [listed("p-1", "1", "Aaron Able"), listed("p-5", "5", "Jon Smyth")];

    const result = await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(["1 Aaron Able p-1", "5 Jon Smyth p-5"]);
    expect(result.leftOutOnSource.count).toBe(0);
  });

  test("a parent set no parent card came from left nothing out", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "1", who: "Aaron Able", ref: "s-1" });
    bsc.source = [
      listed("s-1", "1", "Aaron Able", { sourceBscSetSlug: "src-slug" }),
      listed("s-7", "7", "Gil Gray", { sourceBscSetSlug: "src-two" }),
    ];
    bsc.own = [listed("p-1", "1", "Aaron Able"), listed("p-7", "7", "Gil Gray")];

    const result = await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(["1 Aaron Able p-1", "7 Gil Gray p-7"]);
    expect(result.leftOutOnSource.count).toBe(0);
  });
});

describe.each<Mode>(["rebuild", "addNew"])("the section row's number — %s (NEO-1107)", (mode) => {
  test.each([
    ["no prefix on the parent", undefined, false],
    ["the parent's prefix, its list not read", "89B-", false],
    ["the parent's prefix, its list read for another row", "89B-", true],
  ])("%s", async (_name, prefix, unrelated) => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, mode);
    if (prefix) {
      await t.run((ctx) => ctx.db.patch(source, { metadata: { cardNumberPrefix: prefix } }));
    }
    await addCard(t, source, { number: "89B-12", who: "Aaron Able", ref: "s-1" });
    await section(t, set, parallel, [row("89M-12", "Aaron Able")]);
    bsc.source = [listed("s-1", "12", "Aaron Able")];
    bsc.own = [
      listed("p-1", "12", "Aaron Able"),
      ...(unrelated ? [listed("p-2", "77", "Bob Baker")] : []),
    ];

    await build(t, parallel);

    expect((await shape(t, parallel)).filter((c) => c.includes("Aaron"))).toEqual([
      "89M-12 Aaron Able p-1",
    ]);
  });
});

describe.each<Mode>(["rebuild", "addNew"])("a born card beside a section card — %s (NEO-1107)", (mode) => {
  test("a born card of the same player does not stand in for a section card by name", async () => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "TT-B", who: "Aaron Able" });
    await addCard(t, source, { number: "TT-MT", who: "Aaron Able" });
    await section(t, set, parallel, [row("TT-B", "Aaron Able"), row("TT-MT", "Aaron Able")]);
    bsc.own = [listed("p-b", "TT-B", "Aaron Able"), listed("p-250", "250", "Aaron Able")];

    const result = await build(t, parallel);

    // The section card is built; the 250 is not born beside that unlinked copy,
    // it stays with the operator.
    expect(await shape(t, parallel)).toEqual(
      expect.arrayContaining(["TT-B Aaron Able p-b", "TT-MT Aaron Able -"]),
    );
    if (mode === "rebuild") {
      expect(await shape(t, parallel)).toHaveLength(2);
      expect(result.extraOnMarketplace.bsc).toEqual({ count: 1, cards: ["#250 Aaron Able"] });
    }
  });

  test("a born card never takes the only section row of that player by name", async () => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "TT-B", who: "Aaron Able" });
    await addCard(t, source, { number: "TT-MT", who: "Aaron Able" });
    await section(t, set, parallel, [row("TT-MT", "Aaron Able")]);
    bsc.own = [listed("p-b", "TT-B", "Aaron Able"), listed("p-250", "250", "Aaron Able")];

    await build(t, parallel);

    expect(await shape(t, parallel)).toContain("TT-MT Aaron Able -");
  });
});

describe("partial lists and dropped links (NEO-1107)", () => {

  test("a side that answers with no rows never costs the old cards their links", async () => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, "rebuild");
    await addCard(t, source, { number: "1", who: "Aaron Able" });
    await addCard(t, parallel, { number: "1", who: "Aaron Able", ref: "p-1" });
    await section(t, set, parallel, [row("1", "Aaron Able")]);
    const all = () => t.run((ctx) => ctx.db.query("cardChecklist").collect());
    const before = await all();

    const result = await build(t, parallel);

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(BLOCKED_NOTHING_MATCHED);
    expect(await all()).toEqual(before);
  });

  test("a source card with no ref takes a row whose variation name differs", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, "rebuild");
    await addCard(t, source, { number: "38b", who: "Ken Kay", cardVariation: "Photo Variation" });
    bsc.own = [
      listed("p-b", "38b", "Ken Kay", { isVariation: true, cardVariation: "Image Variation" }),
    ];

    await build(t, parallel);

    expect((await made(t, parallel)).map((c) => [c.cardNumber, c.cardVariation, c.platformData.bsc?.ref])).toEqual([
      ["38b", "Photo Variation", "p-b"],
    ]);
  });
});

describe.each<Mode>(["rebuild", "addNew"])("an unlinked copy and a second number — %s (NEO-1107)", (mode) => {
  test("an unlinked section copy and a same-kind different number of that player are two cards", async () => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "12", who: "Aaron Able" });
    await section(t, set, parallel, [row("12", "Aaron Able")]);
    bsc.own = [listed("p-250", "250", "Aaron Able")];

    const result = await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(["12 Aaron Able -", "250 Aaron Able p-250"]);
    expect(result.extraOnMarketplace.bsc.count).toBe(0);
  });
});

describe.each<Mode>(["rebuild", "addNew"])("a row two source cards contest — %s (NEO-1107)", (mode) => {
  const leftForOperator = (result: Awaited<ReturnType<typeof build>>) =>
    mode === "rebuild" ? result.extraOnMarketplace.bsc.count : result.ties?.bsc.count;

  test("it is not born beside a copy of that player linked only on the other side", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode, { sportlots: true });
    await addCard(t, source, { number: "142", who: "Aaron Able" });
    await addCard(t, source, { number: "142", who: "Aaron Able" });
    await addCard(t, source, { number: "12", who: "Aaron Able" });
    bsc.own = [listed("p-142", "142", "Aaron Able")];
    sl.bySlId["sl-par"] = [listed("sl-12", "12", "Aaron Able")];

    const result = await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(["12 Aaron Able -"]);
    expect((await made(t, parallel))[0].platformData.sportlots?.ref).toBe("sl-12");
    expect(leftForOperator(result)).toBe(1);
  });

  test("it is not born beside an unlinked section copy that is plausibly it", async () => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "142", who: "Aaron Able" });
    await addCard(t, source, { number: "142", who: "Aaron Able" });
    await addCard(t, source, { number: "NNO", who: "Aaron Able" });
    await section(t, set, parallel, [row("NNO", "Aaron Able")]);
    bsc.own = [listed("p-142", "142", "Aaron Able")];

    const result = await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(["NNO Aaron Able -"]);
    expect(leftForOperator(result)).toBe(1);
  });
});

describe("a row two source cards contest, beside a card already held (NEO-1107)", () => {
  test("it is not born beside a held card of that player that lacks this side", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, "addNew");
    await addCard(t, source, { number: "142", who: "Aaron Able" });
    await addCard(t, source, { number: "142", who: "Aaron Able" });
    await addCard(t, parallel, {
      number: "7",
      who: "Aaron Able",
      platformData: { sportlots: { ref: "sl-7", src: "s0" } },
    });
    bsc.own = [listed("p-142", "142", "Aaron Able")];

    const result = await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(["7 Aaron Able -"]);
    expect(result.ties?.bsc.count).toBe(1);
  });
});

describe("a copy that holds the other side's link (NEO-1107)", () => {
  test("a same-kind different number of that player on this side is not born, and is counted", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, "rebuild", { sportlots: true });
    await addCard(t, source, { number: "12", who: "Aaron Able", ref: "s-1" });
    bsc.source = [listed("s-1", "12", "Aaron Able")];
    bsc.own = [listed("p-1", "12", "Aaron Able")];
    sl.bySlId["sl-par"] = [listed("sl-250", "250", "Aaron Able")];

    const result = await build(t, parallel);

    expect(await shape(t, parallel)).toEqual(["12 Aaron Able p-1"]);
    expect(result.extraOnMarketplace.sportlots).toEqual({
      count: 1,
      cards: ["#250 Aaron Able"],
    });
  });
});

describe("a marketplace row in a list is named by its variation too (NEO-1107)", () => {
  test("a row the build couldn't place", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, "rebuild", { sportlots: true });
    await addCard(t, source, { number: "12", who: "Aaron Able", ref: "s-1" });
    bsc.source = [listed("s-1", "12", "Aaron Able")];
    bsc.own = [listed("p-1", "12", "Aaron Able")];
    sl.bySlId["sl-par"] = [
      listed("sl-250", "250", "Aaron Able", { isVariation: true, cardVariation: "Etch Variation" }),
    ];

    const result = await build(t, parallel);

    expect(result.extraOnMarketplace.sportlots).toEqual({
      count: 1,
      cards: ["#250 Aaron Able, Etch Variation"],
    });
  });
});

/** The source card both marketplaces hold, and each side's two lists. */
async function twoSided(t: T, mode: Mode) {
  const seeded = await seed(t, mode, { sportlots: true });
  await addCard(t, seeded.source, {
    number: "1",
    who: "Aaron Able",
    platformData: { bsc: { ref: "s-1", src: "b0" }, sportlots: { ref: "sl-s-1", src: "s0" } },
  });
  bsc.source = [listed("s-1", "1", "Aaron Able"), listed("s-2", "2", "Bob Baker")];
  bsc.own = [listed("p-1", "1", "Aaron Able"), listed("p-2", "2", "Bob Baker")];
  sl.bySlId["sl-src"] = [listed("sl-s-1", "1", "Aaron Able"), listed("sl-s-2", "2", "Bob Baker")];
  sl.bySlId["sl-par"] = [listed("sl-p-1", "1", "Aaron Able"), listed("sl-p-2", "2", "Bob Baker")];
  return seeded;
}

describe.each<Mode>(["rebuild", "addNew"])("a parallel on both sides — %s (NEO-1107)", (mode) => {
  test("a card the source left out on both sides is left out once", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await twoSided(t, mode);

    const result = await build(t, parallel);

    expect(sl.calls).toContain("sl-src");
    expect(await shape(t, parallel)).toEqual(["1 Aaron Able p-1"]);
    expect(result.leftOutOnSource).toEqual({ count: 1, cards: ["#2 Bob Baker"] });
  });

  test("a failed SportLots read of the source stops the build before anything is written", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await twoSided(t, mode);
    sl.fails.add("sl-src");
    const all = () => t.run((ctx) => ctx.db.query("cardChecklist").collect());
    const before = await all();

    const result = await build(t, parallel);

    expect(result.status).toBe("blocked");
    expect(result.blockedReason).toBe(blockedSideFailed("sportlots", "other"));
    expect(await all()).toEqual(before);
  });
});

/** The team `addCard` puts on source cards, by its row id. */
const neutrals = (t: T, rowId: SO) => t.run((ctx) => teamId(ctx, rowId));

/** A player whose career gives exactly the Neutrals for the set's year. */
async function careerPlayer(t: T, name: string, rowId: SO) {
  const team = await neutrals(t, rowId);
  await t.run(async (ctx) => {
    await ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId: await testCardSport(ctx, rowId),
      teamYears: [{ teamId: team, fromYear: 2020 }],
      lastUpdated: SENTINEL,
    });
  });
}

describe.each<Mode>(["rebuild", "addNew"])("a card built from a section row — %s (NEO-1107)", (mode) => {
  /** Builds one section-only card, "9 Zed Zane", and returns it. */
  async function fromRow(
    extra: Partial<SectionRow>,
    options: Parameters<typeof seed>[2] & { teamDefault?: boolean; noCareer?: boolean } = {},
  ) {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, mode, options);
    const team = await neutrals(t, parallel);
    if (options.teamDefault) {
      await t.run((ctx) => ctx.db.patch(parallel, { teamIds: [team] }));
    }
    if (!options.noCareer) await careerPlayer(t, "Zed Zane", parallel);
    await addCard(t, source, { number: "1", who: "Aaron Able" });
    await section(t, set, parallel, [row("1", "Aaron Able"), row("9", "Zed Zane", extra)]);

    await build(t, parallel);

    const card = (await made(t, parallel)).find((c) => c.cardNumber === "9")!;
    return { card, team };
  }

  test("the team the row prints is put on the card", async () => {
    // No career: only the row's own team can put one on the card.
    const { card, team } = await fromRow({ teams: ["Neutral Neutrals"] }, { noCareer: true });

    expect(card.teamOnCardIds).toEqual([team]);
    expect(card.pendingTeamNames ?? []).toEqual([]);
  });

  test("a row that says No Team is confirmed teamless: no default and no career team", async () => {
    const { card } = await fromRow({ noTeam: true }, { teamDefault: true });

    expect(card.teamOnCardIds ?? []).toEqual([]);
    expect(card.teamNoneConfirmedAt).toEqual(expect.any(Number));
    expect(card.teamNoneConfirmedByUserId).toBe(ADMIN.subject);
  });

  test("a row that says No Team gets no team from the player's career", async () => {
    const { card } = await fromRow({ noTeam: true });

    expect(card.teamOnCardIds ?? []).toEqual([]);
  });

  test("a row that says nothing about a team takes the player's career team", async () => {
    const { card, team } = await fromRow({});

    expect(card.teamOnCardIds).toEqual([team]);
  });

  test("a row that says nothing about a team takes the parallel's default", async () => {
    const { card, team } = await fromRow({}, { teamDefault: true });

    expect(card.teamOnCardIds).toEqual([team]);
    expect(card.teamNoneConfirmedAt).toBeUndefined();
  });

  test("the row's rookie claim is on the card", async () => {
    const { card } = await fromRow({ rookie: true });

    expect(card.attributes).toContain("RC");
  });

  test("the row's prospect claim is on the card", async () => {
    const { card } = await fromRow({ prospect: true, teams: ["Neutral Neutrals"] });

    expect(card.attributes).toContain("PROSPECT");
  });

  test("the row's print run is on the card, with NUM", async () => {
    const { card } = await fromRow({ printRun: 25 });

    expect(card.printRun).toBe(25);
    expect(card.attributes).toContain("NUM");
  });
});

describe.each<Mode>(["rebuild", "addNew"])("the parallel's default print run — %s (NEO-1107)", (mode) => {
  test("a copy and a born card with no run of their own are both numbered", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode, {
      parallel: { features: { defaultPrintRun: "50" } },
    });
    await addCard(t, source, { number: "1", who: "Aaron Able" });
    bsc.own = [listed("p-1", "1", "Aaron Able"), listed("p-4", "4", "Dee Dunn")];

    await build(t, parallel);

    expect((await made(t, parallel)).map((c) => [c.cardNumber, c.attributes ?? []])).toEqual([
      ["1", ["NUM"]],
      ["4", ["NUM"]],
    ]);
  });
});
