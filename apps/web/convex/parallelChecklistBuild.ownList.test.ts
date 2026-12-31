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
async function seed(t: T, mode: Mode, options: { linked?: boolean } = {}) {
  const sport = await node(t, "sport", "Baseball", undefined, {
    platformData: { bsc: { b0: "baseball" } },
  });
  const year = await node(t, "year", "2024", sport, { platformData: { bsc: { b0: "2024" } } });
  const set = await node(t, "setName", "Bowman", year, {
    platformData: { bsc: { b0: "bowman" } },
  });
  const type = await node(t, "variantType", "Insert", set, {
    platformData: { bsc: { b0: "insert" } },
    platformFacets: { bsc: { b0: "variant" } },
  });
  const source = await node(t, "insert", "Anime", type, {
    platformData: { bsc: { b0: "src-slug" } },
  });
  const parallel = await node(
    t,
    "parallel",
    "Anime Gold",
    source,
    options.linked === false
      ? {}
      : {
          platformData: { bsc: { b0: "par-slug" } },
          platformFacets: { bsc: { b0: "variantName" } },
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

    await build(t, parallel);

    expect((await made(t, parallel)).map((c) => [c.cardNumber, c.cardVariation])).toEqual([
      ["266b", "Etch Variation"],
    ]);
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

describe("partial lists and dropped links (NEO-1107)", () => {
  test("a born card of the same player does not stand in for a section card by name", async () => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, "rebuild");
    await addCard(t, source, { number: "TT-B", who: "Aaron Able" });
    await addCard(t, source, { number: "TT-MT", who: "Aaron Able" });
    await section(t, set, parallel, [row("TT-B", "Aaron Able"), row("TT-MT", "Aaron Able")]);
    bsc.own = [listed("p-b", "TT-B", "Aaron Able"), listed("p-250", "250", "Aaron Able")];

    const result = await build(t, parallel);

    // The section card is built; the 250 is not born beside that unlinked copy,
    // it stays with the operator.
    expect(await shape(t, parallel)).toEqual(["TT-B Aaron Able p-b", "TT-MT Aaron Able -"]);
    expect(result.extraOnMarketplace.bsc).toEqual({ count: 1, cards: ["#250 Aaron Able"] });
  });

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
