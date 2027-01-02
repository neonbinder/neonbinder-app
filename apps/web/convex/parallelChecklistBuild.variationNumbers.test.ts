/**
 * NEO-1107 — a variation a parallel has and its parent set does not, on the
 * regular card's plain number, takes the next free letter from "b". Jason,
 * 2027-01-01: "when a parallel has a variation that its parent set doesn't, and
 * its plain number belongs to that player's regular card in the parent, NB
 * gives it the next free letter, starting at 'b'. The BSC link isn't
 * affected." Harness as `parallelChecklistBuild.ownList.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { normalizePlayerName } from "./players";
import { insertTestCard, testCardSport } from "../lib/testing/card-row";
import { teamRowFields } from "./lib/teamRow";
import { bornVariationNumbers } from "./lib/parallelNewCards";
import { MAX_CARD_NUMBER_LENGTH } from "../lib/cards/card-number";
import { setRowChecklistSections } from "./lib/publishedChecklistSections";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo1107v",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo1107v",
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
        // Sent by a Set Up run (the link mode).
        cacheSetId: v.optional(v.string()),
        waitKey: v.optional(v.string()),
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
        waitKey: v.optional(v.string()),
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

/** A Set Up run that is linking this set, so `linkExisting` is honoured. */
const linking = (t: T, set: SO) =>
  t.run((ctx) =>
    ctx.db.insert("setUpRuns", {
      setId: set,
      startedByUserId: ADMIN.subject,
      startedAt: SENTINEL,
      lastActivityAt: SENTINEL,
      linking: true,
    }),
  );
const linkBuild = (t: T, parallelId: SO) =>
  t
    .withIdentity(ADMIN)
    .action(api.parallelChecklistBuild.buildParallelChecklist, { parallelId, linkExisting: true });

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

const variation = (ref: string, number: string, who: string, extra: Partial<StubCard> = {}) =>
  listed(ref, number, who, { isVariation: true, cardVariation: "Image Variation", ...extra });

/** `number name variation ref` per card, sorted. */
const numbered = async (t: T, parallel: SO) =>
  (await made(t, parallel))
    .map(
      (c) => `${c.cardNumber} ${c.cardName} ${c.cardVariation ?? "-"} ${c.platformData.bsc?.ref ?? "-"}`,
    )
    .sort();

describe.each<Mode>(["rebuild", "addNew"])("a variation only the parallel has (%s)", (mode) => {
  /** The parent holds #401 Aaron Able, and the parallel lists it. */
  async function base401(t: T) {
    const seeded = await seed(t, mode);
    await addCard(t, seeded.source, { number: "401", who: "Aaron Able", ref: "s-1" });
    bsc.source = [listed("s-1", "401", "Aaron Able")];
    bsc.own = [listed("p-1", "401", "Aaron Able")];
    return seeded;
  }

  test("on the regular card's number it takes 'b', its link and name unchanged", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await base401(t);
    bsc.own.push(variation("p-v", "401", "Aaron Able", { printRun: 99, attributes: ["SSP"] }));

    const result = await build(t, parallel);

    expect(await numbered(t, parallel)).toEqual([
      "401 Aaron Able - p-1",
      "401b Aaron Able Image Variation p-v",
    ]);
    const cards = await made(t, parallel);
    expect(cards[1].variationOfCardId).toBe(cards[0]._id);
    expect(cards[1].printRun).toBe(99);
    expect(result.added?.cards).toContain("#401b Aaron Able, Image Variation");
  });

  test("the parent's own 'b' is skipped", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await base401(t);
    await addCard(t, source, {
      number: "401b",
      who: "Aaron Able",
      ref: "s-b",
      cardVariation: "Action Variation",
    });
    bsc.own.push(variation("p-v", "401", "Aaron Able", { cardVariation: "Sepia" }));

    await build(t, parallel);

    expect(await numbered(t, parallel)).toContain("401c Aaron Able Sepia p-v");
  });

  test("a 'b' the source brings itself is not collided with", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await base401(t);
    bsc.own.push(
      variation("p-v", "401", "Aaron Able", { cardVariation: "Sepia" }),
      variation("p-b", "401b", "Aaron Able", { cardVariation: "Action Variation" }),
    );

    await build(t, parallel);

    expect(await numbered(t, parallel)).toEqual([
      "401 Aaron Able - p-1",
      "401b Aaron Able Action Variation p-b",
      "401c Aaron Able Sepia p-v",
    ]);
  });

  test("two of them take 'b' and 'c' in list order", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await base401(t);
    bsc.own.push(
      variation("p-s", "401", "Aaron Able", { cardVariation: "Sepia" }),
      variation("p-a", "401", "Aaron Able", { cardVariation: "Action Variation" }),
    );

    await build(t, parallel);

    expect(await numbered(t, parallel)).toEqual([
      "401 Aaron Able - p-1",
      "401b Aaron Able Sepia p-s",
      "401c Aaron Able Action Variation p-a",
    ]);
  });

  test("a different player keeps the number", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await base401(t);
    bsc.own.push(variation("p-v", "401", "Bob Baker"));

    await build(t, parallel);

    expect(await numbered(t, parallel)).toContain("401 Bob Baker Image Variation p-v");
  });

  test("an unmarked row is never lettered", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await base401(t);
    bsc.own.push(listed("p-v", "401", "Aaron Able"));

    await build(t, parallel);

    expect((await made(t, parallel)).map((c) => c.cardNumber)).not.toContain("401b");
  });

  test("NNO stays NNO", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await base401(t);
    await addCard(t, source, { number: "NNO", who: "Bob Baker", ref: "s-n" });
    bsc.source.push(listed("s-n", "NNO", "Bob Baker"));
    bsc.own.push(listed("p-n", "NNO", "Bob Baker"), variation("p-v", "NNO", "Bob Baker"));

    await build(t, parallel);

    expect(await numbered(t, parallel)).toContain("NNO Bob Baker Image Variation p-v");
  });

  test("a variation copied from a parent card keeps today's number", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await base401(t);
    await addCard(t, source, {
      number: "401",
      who: "Aaron Able",
      ref: "s-v",
      cardVariation: "Image Variation",
    });
    bsc.source.push(variation("s-v", "401", "Aaron Able"));
    bsc.own.push(variation("p-v", "401", "Aaron Able"));

    await build(t, parallel);

    expect(await numbered(t, parallel)).toEqual([
      "401 Aaron Able - p-1",
      "401 Aaron Able Image Variation p-v",
    ]);
  });

  test("a variation only the parallel's checklist names takes 'b' too", async () => {
    const t = convexTest(schema, modules);
    const { set, parallel } = await base401(t);
    await section(t, set, parallel, [
      row("401", "Aaron Able"),
      row("401", "Aaron Able", { variationName: "Image Variation" }),
    ]);

    await build(t, parallel);

    expect(await numbered(t, parallel)).toEqual([
      "401 Aaron Able - p-1",
      "401b Aaron Able Image Variation -",
    ]);
  });

  test("with no marketplace ids, the checklist's variation takes 'b'", async () => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, mode, { linked: false });
    await addCard(t, source, { number: "401", who: "Aaron Able" });
    await section(t, set, parallel, [
      row("401", "Aaron Able"),
      row("401", "Aaron Able", { variationName: "Image Variation" }),
    ]);

    await build(t, parallel);

    expect(await numbered(t, parallel)).toEqual([
      "401 Aaron Able - -",
      "401b Aaron Able Image Variation -",
    ]);
    expect(bsc.calls).toEqual([]);
  });
});

describe("check for new cards, run again", () => {
  async function collected401(t: T) {
    const seeded = await seed(t, "addNew");
    await addCard(t, seeded.source, { number: "401", who: "Aaron Able", ref: "s-1" });
    bsc.source = [listed("s-1", "401", "Aaron Able")];
    bsc.own = [listed("p-1", "401", "Aaron Able")];
    return seeded;
  }

  test("adds the lettered card once", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await collected401(t);
    bsc.own.push(variation("p-v", "401", "Aaron Able"));

    await build(t, parallel);
    const again = await build(t, parallel);

    expect(again.added?.count).toBe(0);
    expect(await numbered(t, parallel)).toEqual([
      "401 Aaron Able - p-1",
      "401b Aaron Able Image Variation p-v",
    ]);
  });

  test("a later second variation takes the next letter", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await collected401(t);
    bsc.own.push(variation("p-v", "401", "Aaron Able"));
    await build(t, parallel);
    bsc.own.push(variation("p-s", "401", "Aaron Able", { cardVariation: "Sepia" }));

    await build(t, parallel);

    expect(await numbered(t, parallel)).toEqual([
      "401 Aaron Able - p-1",
      "401b Aaron Able Image Variation p-v",
      "401c Aaron Able Sepia p-s",
    ]);
  });

  test("adds the checklist's own lettered card once", async () => {
    const t = convexTest(schema, modules);
    const { set, parallel } = await collected401(t);
    await section(t, set, parallel, [
      row("401", "Aaron Able"),
      row("401", "Aaron Able", { variationName: "Image Variation" }),
    ]);

    await build(t, parallel);
    const again = await build(t, parallel);

    expect(again.added?.count).toBe(0);
    expect(await numbered(t, parallel)).toEqual([
      "401 Aaron Able - p-1",
      "401b Aaron Able Image Variation -",
    ]);
  });

  test("adds two checklist-only variations once each, as 'b' and 'c'", async () => {
    const t = convexTest(schema, modules);
    const { set, parallel } = await collected401(t);
    await section(t, set, parallel, [
      row("401", "Aaron Able"),
      row("401", "Aaron Able", { variationName: "Image Variation" }),
      row("401", "Aaron Able", { variationName: "Sepia" }),
    ]);

    await build(t, parallel);
    const again = await build(t, parallel);

    expect(again.added?.count).toBe(0);
    expect(await numbered(t, parallel)).toEqual([
      "401 Aaron Able - p-1",
      "401b Aaron Able Image Variation -",
      "401c Aaron Able Sepia -",
    ]);
  });

  test.each([
    ["linked", "p-v"],
    ["unlinked", undefined],
  ])("a variation built earlier on the plain number (%s) is left as it is", async (_, ref) => {
    const t = convexTest(schema, modules);
    const { set, parallel } = await collected401(t);
    await addCard(t, parallel, {
      number: "401",
      who: "Aaron Able",
      ...(ref ? { ref } : {}),
      cardVariation: "Image Variation",
    });
    if (ref) {
      bsc.own.push(variation("p-v", "401", "Aaron Able"));
    } else {
      await section(t, set, parallel, [
        row("401", "Aaron Able"),
        row("401", "Aaron Able", { variationName: "Image Variation" }),
      ]);
    }

    await build(t, parallel);

    expect(await numbered(t, parallel)).toEqual([
      "401 Aaron Able - p-1",
      `401 Aaron Able Image Variation ${ref ?? "-"}`,
    ]);
  });
});

describe("what still follows the lettered card", () => {
  test.each(["401", "CH-401"])(
    "the regular card is its parent and passes on its rookie status (%s)",
    async (number) => {
      const t = convexTest(schema, modules);
      const { source, parallel } = await seed(t, "rebuild");
      await addCard(t, source, { number, who: "Aaron Able", ref: "s-1", attributes: ["RC"] });
      bsc.source = [listed("s-1", number, "Aaron Able")];
      bsc.own = [listed("p-1", number, "Aaron Able"), variation("p-v", number, "Aaron Able")];

      await build(t, parallel);

      const [plain, lettered] = await made(t, parallel);
      expect(lettered.cardNumber).toBe(`${number}b`);
      expect(lettered.variationOfCardId).toBe(plain._id);
      expect(lettered.attributes).toContain("RC");
    },
  );

  test("both marketplaces: one lettered card with both links and both printed numbers", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, "rebuild", { sportlots: true });
    await addCard(t, source, { number: "401", who: "Aaron Able", ref: "s-1" });
    bsc.source = [listed("s-1", "401", "Aaron Able")];
    bsc.own = [listed("p-1", "401", "Aaron Able"), variation("p-v", "401", "Aaron Able")];
    sl.bySlId["sl-par"] = [
      listed("sp-1", "401", "Aaron Able"),
      variation("sp-v", "401", "Aaron Able"),
    ];

    await build(t, parallel);

    const lettered = (await made(t, parallel)).filter((c) => c.cardVariation);
    expect(
      lettered.map((c) => [
        c.cardNumber,
        c.platformData.bsc?.ref,
        c.platformData.sportlots?.ref,
        c.sourceNumbers,
      ]),
    ).toEqual([["401b", "p-v", "sp-v", { bsc: "401", sportlots: "401" }]]);
  });

  test("a second rebuild gives the same letter", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, "rebuild");
    await addCard(t, source, { number: "401", who: "Aaron Able", ref: "s-1" });
    bsc.source = [listed("s-1", "401", "Aaron Able")];
    bsc.own = [listed("p-1", "401", "Aaron Able"), variation("p-v", "401", "Aaron Able")];

    await build(t, parallel);
    await build(t, parallel);

    expect(await numbered(t, parallel)).toEqual([
      "401 Aaron Able - p-1",
      "401b Aaron Able Image Variation p-v",
    ]);
  });
});

/**
 * A card the parallel holds may carry NB's own letter: BSC prints it 401, NB
 * saved 401b. The other side's rows are paired against the number BSC printed,
 * never against NB's letter.
 */
describe.each<"addNew" | "link">(["addNew", "link"])("a held card on NB's letter (%s)", (mode) => {
  /** A card the parallel holds: NB's number, and the one BSC prints for it. */
  type Held = { number: string; printed: string; name: string; ref: string };
  type Collected = {
    held: Held[];
    sl: StubCard[];
    /** Why BSC's list says nothing about the held cards this run. */
    bscUnknown?: "paused" | "ref not listed" | "no ref";
    /** Store each held card under the number BSC prints for it. */
    asPrinted?: boolean;
    /** Numbers of "Action Variation" cards the parent set also has. */
    parentCards?: string[];
  };

  /** `number variation bsc sportlots` per card, sorted. */
  async function collected(options: Collected) {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, "addNew", { sportlots: true });
    await addCard(t, source, { number: "401", who: "Aaron Able", ref: "s-1" });
    bsc.source = [listed("s-1", "401", "Aaron Able")];
    for (const number of options.parentCards ?? []) {
      await addCard(t, source, {
        number,
        who: "Aaron Able",
        ref: `s-${number}`,
        cardVariation: "Action Variation",
      });
    }
    await addCard(t, parallel, { number: "401", who: "Aaron Able", ref: "h-1" });
    for (const held of options.held) {
      await addCard(t, parallel, {
        number: options.asPrinted ? held.printed : held.number,
        who: "Aaron Able",
        cardVariation: held.name,
        // A lettered card holds what its source printed.
        ...(!options.asPrinted && held.number !== held.printed
          ? { sourceNumbers: { bsc: held.printed }, letteredNumber: held.number }
          : {}),
        ...(options.bscUnknown === "no ref" ? {} : { ref: held.ref }),
      });
    }
    bsc.own = [
      listed("h-1", "401", "Aaron Able"),
      ...(options.bscUnknown === "ref not listed" || options.bscUnknown === "no ref"
        ? []
        : options.held.map((held) =>
            variation(held.ref, held.printed, "Aaron Able", { cardVariation: held.name }),
          )),
    ];
    sl.bySlId["sl-par"] = options.sl;
    if (options.bscUnknown === "paused") {
      vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "buysportscards");
    }
    if (mode === "link") {
      await linking(t, set);
      await linkBuild(t, parallel);
    } else {
      await build(t, parallel);
    }
    return (await made(t, parallel))
      .map(
        (c) =>
          `${c.cardNumber} ${c.cardVariation ?? "-"} ${c.platformData.bsc?.ref ?? "-"} ${c.platformData.sportlots?.ref ?? "-"}`,
      )
      .sort();
  }
  /** Without the numbers, to compare against the card stored as printed. */
  const links = (cards: string[]) => cards.map((c) => c.slice(c.indexOf(" ") + 1)).sort();

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** The SportLots ref the link mode writes onto a held card. */
  const attached = (ref: string) => (mode === "link" ? ref : "-");

  const held = (number: string, printed: string, name: string, ref: string): Held => ({
    number,
    printed,
    name,
    ref,
  });
  const image = held("401b", "401", "Image Variation", "h-v");
  const slRow = (ref: string, number: string, name: string | undefined) =>
    variation(ref, number, "Aaron Able", { cardVariation: name });

  test.each([
    ["Image first", false],
    ["Sepia first", true],
  ])("SportLots prints its own 401b (%s): Image takes 401, Sepia is its own card", async (_, reverse) => {
    const rows = [slRow("o-i", "401", "Image Variation"), slRow("o-s", "401b", "Sepia Variation")];

    expect(await collected({ held: [image], sl: reverse ? rows.reverse() : rows })).toEqual(
      [
        "401 - h-1 -",
        `401b Image Variation h-v ${attached("o-i")}`,
        "401b Sepia Variation - o-s",
      ].sort(),
    );
  });

  test("SportLots' 401b never lands on the card BSC prints 401c", async () => {
    const options: Collected = {
      held: [
        held("401b", "401", "Dugout Variation", "h-d"),
        held("401c", "401c", "Running Variation", "h-r"),
      ],
      sl: [slRow("o-d", "401", "Dugout Variation"), slRow("o-s", "401b", "Sliding Variation")],
    };

    const cards = await collected(options);

    expect(cards.filter((c) => c.includes("h-r"))).toEqual(["401c Running Variation h-r -"]);
    expect(links(cards)).toEqual(links(await collected({ ...options, asPrinted: true })));
  });

  test.each(["In Dugout", undefined])(
    "a differently named 401 (%j) pairs as it does with the card stored as 401",
    async (name) => {
      const options: Collected = {
        held: [held("401b", "401", "Dugout Shot", "h-v")],
        sl: [slRow("o-d", "401", name), slRow("o-r", "401b", "Running")],
      };

      const cards = await collected(options);

      expect(cards).toContain(`401b Dugout Shot h-v ${attached("o-d")}`);
      expect(links(cards)).toEqual(links(await collected({ ...options, asPrinted: true })));
    },
  );

  // BSC's list need not be read: the card says what BSC printed.
  describe.each(["paused", "ref not listed", "no ref"] as const)("BSC unread (%s)", (bscUnknown) => {
    const bscRef = bscUnknown === "no ref" ? "-" : "h-v";

    /** The held card takes `onHeld`'s ref in link mode; `others` are cards of their own. */
    test.each<[string, StubCard[], string | undefined, string[]]>([
      [
        "SportLots' 401 Image and 401b Image",
        [slRow("o-i", "401", "Image Variation"), slRow("o-s", "401b", "Image Variation")],
        "o-i",
        ["401b Image Variation - o-s"],
      ],
      [
        "SportLots' 401 Image and 401b Sepia",
        [slRow("o-i", "401", "Image Variation"), slRow("o-s", "401b", "Sepia Variation")],
        "o-i",
        ["401b Sepia Variation - o-s"],
      ],
      // The held card has no SportLots name, so the number alone pairs it.
      ["SportLots' 401b Sepia alone", [slRow("o-s", "401b", "Sepia Variation")], "o-s", []],
    ])("%s, as with the card stored as 401", async (_, rows, onHeld, others) => {
      const options: Collected = { held: [image], sl: rows, bscUnknown };

      const cards = await collected(options);

      expect(cards).toEqual(
        [
          "401 - h-1 -",
          `401b Image Variation ${bscRef} ${onHeld ? attached(onHeld) : "-"}`,
          ...others,
        ].sort(),
      );
      expect(links(cards)).toEqual(links(await collected({ ...options, asPrinted: true })));
    });
  });

  test("a parent that later gains the letter changes nothing", async () => {
    const options: Collected = {
      held: [image],
      sl: [slRow("o-i", "401", "Image Variation"), slRow("o-s", "401b", "Sepia Variation")],
      parentCards: ["401b"],
      bscUnknown: "paused",
    };

    const cards = await collected(options);

    // The parent's new 401b is copied to the parallel; the held card keeps 401's row.
    expect(cards).toEqual(
      ["401 - h-1 -", `401b Image Variation h-v ${attached("o-i")}`, "401b Action Variation - o-s"].sort(),
    );
    expect(links(cards)).toEqual(links(await collected({ ...options, asPrinted: true })));
  });

  test("a lone row of that name on another card's number is its own card", async () => {
    expect(await collected({ held: [image], sl: [slRow("o-250", "250", "Image Variation")] })).toEqual([
      "250 Image Variation - o-250",
      "401 - h-1 -",
      "401b Image Variation h-v -",
    ]);
  });

  test("a printed 38b on both sides pairs as before", async () => {
    const cards = await collected({
      held: [held("38b", "38b", "Image Variation", "h-v")],
      sl: [slRow("o-i", "38b", "Image Variation")],
      parentCards: ["38b"],
    });

    expect(cards).toContain(`38b Image Variation h-v ${attached("o-i")}`);
  });
});

/**
 * Only the number a build lettered a card with (`letteredNumber`) is read as
 * printed. A letter from Match Cards, a sync or the operator reads as stored.
 */
describe.each<"addNew" | "link">(["addNew", "link"])("a letter no build gave (%s)", (mode) => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** `number variation sportlots` per card of the parallel after one run with BSC unread. */
  async function run(number: string, extra: Partial<Doc<"cardChecklist">>) {
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "buysportscards");
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, "addNew", { sportlots: true });
    await addCard(t, source, { number: "38", who: "Aaron Able", ref: "s-1" });
    bsc.source = [listed("s-1", "38", "Aaron Able")];
    await addCard(t, parallel, { number: "38", who: "Aaron Able", ref: "h-1" });
    await addCard(t, parallel, {
      number,
      who: "Aaron Able",
      cardVariation: "Dugout Shot",
      ref: "h-v",
      ...extra,
    });
    sl.bySlId["sl-par"] = [
      variation("o-d", "38", "Aaron Able", { cardVariation: "In Dugout" }),
      variation("o-r", number, "Aaron Able", { cardVariation: "Running" }),
    ];
    if (mode === "link") {
      await linking(t, set);
      await linkBuild(t, parallel);
    } else {
      await build(t, parallel);
    }
    return (await made(t, parallel))
      .map((c) => `${c.cardNumber} ${c.cardVariation ?? "-"} ${c.platformData.sportlots?.ref ?? "-"}`)
      .sort();
  }

  test.each<[string, string, Partial<Doc<"cardChecklist">>]>([
    ["a pairing's note, SportLots on the plain number", "38b", { sourceNumbers: { sportlots: "38" } }],
    ["a pairing's note, the checklist's letter", "38b", { sourceNumbers: { bsc: "38", checklist: "38b" } }],
    ["the operator's new number", "38d", { sourceNumbers: { bsc: "38" }, letteredNumber: "38b" }],
  ])("%s: read as stored", async (_, number, extra) => {
    const cards = await run(number, extra);

    expect(cards).toEqual(await run(number, {}));
    expect(cards).toContain(`${number} Dugout Shot ${mode === "link" ? "o-r" : "-"}`);
  });

  test("the operator types the build's letter back: read as printed again", async () => {
    const cards = await run("38b", { sourceNumbers: { bsc: "38" }, letteredNumber: "38b" });

    expect(cards).toContain(`38b Dugout Shot ${mode === "link" ? "o-d" : "-"}`);
  });
});

/**
 * A card born lettered with no name and no parent reads as its source printed
 * it all the same.
 */
describe.each<"addNew" | "link">(["addNew", "link"])("a nameless variation with no parent (%s)", (mode) => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("is not added again from a row of its printed number", async () => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, "addNew", { sportlots: true });
    await addCard(t, source, { number: "12", who: "Aaron Able", ref: "s-1" });
    bsc.source = [listed("s-1", "12", "Aaron Able")];
    bsc.own = [listed("p-v", "12", "Aaron Able", { isVariation: true })];
    if (mode === "link") await linking(t, set);
    const run = () => (mode === "link" ? linkBuild : build)(t, parallel);
    await run();
    const [born] = await made(t, parallel);
    expect([born.cardNumber, born.letteredNumber, born.variationOfCardId, born.cardVariation]).toEqual([
      "12b",
      "12b",
      undefined,
      undefined,
    ]);

    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "buysportscards");
    // SportLots' row shows no variation mark.
    sl.bySlId["sl-par"] = [listed("o-v", "12", "Aaron Able")];
    const second = await run();

    expect(second.added?.count).toBe(0);
    expect((await made(t, parallel)).map((c) => [c.cardNumber, c.platformData.sportlots?.ref])).toEqual([
      ["12b", mode === "link" ? "o-v" : undefined],
    ]);
  });
});

/**
 * A lettered card keeps what its sources printed (`sourceNumbers`), so a later
 * run reads it by that number, whatever its shape: nothing is cut off a number.
 */
describe.each<"addNew" | "link">(["addNew", "link"])("a lettered card, run again (%s)", (mode) => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const NUMBERS: Array<[string, string, string | undefined]> = [
    ["plain", "12", undefined],
    ["the parallel's own prefix", "CH-12", "CH-"],
    ["an unconfigured prefix", "CH-12", undefined],
    ["BCP-12", "BCP-12", undefined],
    ["US12", "US12", undefined],
    ["T88-12", "T88-12", undefined],
  ];

  /** The parent's regular card on `number`, listed by the parallel. */
  async function parent(t: T, number: string, prefix: string | undefined) {
    const seeded = await seed(t, "addNew", {
      sportlots: true,
      ...(prefix ? { parallel: { metadata: { cardNumberPrefix: prefix } } } : {}),
    });
    await addCard(t, seeded.source, { number, who: "Aaron Able", ref: "s-1" });
    bsc.source = [listed("s-1", number, "Aaron Able")];
    bsc.own = [listed("p-1", number, "Aaron Able")];
    if (mode === "link") await linking(t, seeded.set);
    const run = () => (mode === "link" ? linkBuild : build)(t, seeded.parallel);
    return { ...seeded, run };
  }
  const state = async (t: T, parallel: SO) =>
    (await made(t, parallel))
      .map(
        (c) =>
          `${c.cardNumber} ${c.cardVariation ?? "-"} ${c.platformData.bsc?.ref ?? "-"} ${c.platformData.sportlots?.ref ?? "-"}`,
      )
      .sort();

  test.each(NUMBERS)(
    "%s: SportLots' row of that number is the card BSC's was born as",
    async (_, number, prefix) => {
      const t = convexTest(schema, modules);
      const { parallel, run } = await parent(t, number, prefix);
      bsc.own.push(variation("p-v", number, "Aaron Able"));
      await run();
      const first = await made(t, parallel);
      expect(first.find((c) => c.platformData.bsc?.ref === "p-v")?.sourceNumbers).toEqual({
        bsc: number,
      });

      vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "buysportscards");
      sl.bySlId["sl-par"] = [variation("o-v", number, "Aaron Able")];
      const second = await run();
      const third = await run();

      expect([second.added?.count, third.added?.count]).toEqual([0, 0]);
      expect(await state(t, parallel)).toEqual(
        [
          `${number} - p-1 -`,
          `${number}b Image Variation p-v ${mode === "link" ? "o-v" : "-"}`,
        ].sort(),
      );
    },
  );

  test.each(NUMBERS)(
    "%s: the checklist's own variations are added once",
    async (_, number, prefix) => {
      const t = convexTest(schema, modules);
      const { set, parallel, run } = await parent(t, number, prefix);
      await section(t, set, parallel, [
        row(number, "Aaron Able"),
        row(number, "Aaron Able", { variationName: "Image Variation" }),
        row(number, "Aaron Able", { variationName: "Sepia" }),
      ]);

      await run();
      const again = await run();

      expect(again.added?.count).toBe(0);
      expect(await state(t, parallel)).toEqual(
        [
          `${number} - p-1 -`,
          `${number}b Image Variation - -`,
          `${number}c Sepia - -`,
        ].sort(),
      );
      expect(
        (await made(t, parallel)).filter((c) => c.cardVariation).map((c) => c.sourceNumbers),
      ).toEqual([{ checklist: number }, { checklist: number }]);
    },
  );

  test("the checklist's letter under another prefix reads as BSC printed it", async () => {
    const t = convexTest(schema, modules);
    const { set, parallel, run } = await parent(t, "12", "CH-");
    bsc.own.push(variation("p-v", "CH-12", "Aaron Able"));
    await section(t, set, parallel, [
      row("12", "Aaron Able"),
      row("12b", "Aaron Able", { variationName: "Image Variation" }),
    ]);
    await run();
    expect(
      (await made(t, parallel))
        .filter((c) => c.cardVariation)
        .map((c) => [c.cardNumber, c.letteredNumber, c.sourceNumbers]),
    ).toEqual([["12b", "12b", { bsc: "CH-12", checklist: "12b" }]]);

    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "buysportscards");
    sl.bySlId["sl-par"] = [
      variation("o-d", "CH-12", "Aaron Able", { cardVariation: "In Dugout" }),
      variation("o-r", "12b", "Aaron Able", { cardVariation: "Running" }),
    ];
    const again = await run();

    // BSC's own number takes the row of that number; the other row is new.
    expect(again.added?.count).toBe(1);
    expect(await state(t, parallel)).toEqual(
      [
        "12 - p-1 -",
        `12b Image Variation p-v ${mode === "link" ? "o-d" : "-"}`,
        "12b Running - o-r",
      ].sort(),
    );
  });

  test("the build's letter reaches no client", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel, run } = await parent(t, "12", undefined);
    await addCard(t, source, { number: "13b", who: "Bob Baker", ref: "s-2", letteredNumber: "13b" });
    bsc.source.push(listed("s-2", "13b", "Bob Baker"));
    bsc.own.push(listed("p-2", "13b", "Bob Baker"), variation("p-v", "12", "Aaron Able"));

    await run();

    // A copy does not carry the source card's.
    expect(
      (await made(t, parallel)).map((c) => [c.cardNumber, c.letteredNumber]),
    ).toEqual([
      ["12", undefined],
      ["12b", "12b"],
      ["13b", undefined],
    ]);
    const shown = await t
      .withIdentity(ADMIN)
      .query(api.selectorOptions.getCardChecklist, { selectorOptionId: parallel });
    expect(shown).toHaveLength(4);
    expect(shown.filter((c) => "letteredNumber" in c)).toEqual([]);
  });

  test("the checklist's own letter keeps both printed numbers", async () => {
    const t = convexTest(schema, modules);
    const { set, parallel, run } = await parent(t, "12", undefined);
    bsc.own.push(variation("p-v", "12", "Aaron Able"));
    await section(t, set, parallel, [
      row("12", "Aaron Able"),
      row("12c", "Aaron Able", { variationName: "Image Variation" }),
    ]);

    await run();
    const again = await run();

    expect(again.added?.count).toBe(0);
    expect((await made(t, parallel)).filter((c) => c.cardVariation).map((c) => c.sourceNumbers))
      .toEqual([{ bsc: "12", checklist: "12c" }]);
  });
});

/**
 * A letter the parent set prints is the card's own, though SportLots files the
 * card and its variations under the plain number.
 */
describe.each<"addNew" | "link">(["addNew", "link"])("a printed 38b held on SportLots only (%s)", (mode) => {
  test.each<[string, StubCard[], string[]]>([
    [
      "BSC also lists a 38 of another name",
      [
        variation("b-x", "38", "Aaron Able", { cardVariation: "Gum" }),
        variation("b-b", "38b", "Aaron Able", { cardVariation: "Image" }),
        variation("b-c", "38c", "Aaron Able", { cardVariation: "Sepia" }),
      ],
      // The parent has no "Gum": a card of the parallel's own.
      ["38d Aaron Able Gum b-x"],
    ],
    [
      "BSC names the letters differently",
      [
        variation("b-b", "38b", "Aaron Able", { cardVariation: "Photo" }),
        variation("b-c", "38c", "Aaron Able", { cardVariation: "Toned" }),
      ],
      [],
    ],
  ])("%s: each card takes its own letter's row", async (_, bscRows, own) => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, "addNew", { sportlots: true });
    const cards = [
      { number: "38", ref: "38" },
      { number: "38b", ref: "38b", cardVariation: "Image" },
      { number: "38c", ref: "38c", cardVariation: "Sepia" },
    ];
    for (const { number, ref, cardVariation } of cards) {
      const name = cardVariation ? { cardVariation } : {};
      await addCard(t, source, { number, who: "Aaron Able", ref: `s-${ref}`, ...name });
      await addCard(t, parallel, {
        number,
        who: "Aaron Able",
        ...name,
        platformData: { sportlots: { ref: `o-${ref}`, src: "s0" } },
      });
    }
    bsc.source = [
      listed("s-38", "38", "Aaron Able"),
      variation("s-38b", "38b", "Aaron Able", { cardVariation: "Image" }),
      variation("s-38c", "38c", "Aaron Able", { cardVariation: "Sepia" }),
    ];
    bsc.own = [listed("b-p", "38", "Aaron Able"), ...bscRows];
    sl.bySlId["sl-par"] = [
      listed("o-38", "38", "Aaron Able"),
      variation("o-38b", "38", "Aaron Able", { cardVariation: "Image" }),
      variation("o-38c", "38", "Aaron Able", { cardVariation: "Sepia" }),
    ];

    if (mode === "link") {
      await linking(t, set);
      await linkBuild(t, parallel);
    } else {
      await build(t, parallel);
    }

    const bscOf = (ref: string) => (mode === "link" ? ref : "-");
    expect(await numbered(t, parallel)).toEqual([
      `38 Aaron Able - ${bscOf("b-p")}`,
      `38b Aaron Able Image ${bscOf("b-b")}`,
      `38c Aaron Able Sepia ${bscOf("b-c")}`,
      ...own,
    ]);
  });
});

describe.each<Mode>(["rebuild", "addNew"])("a number this run did not build is not minted (%s)", (mode) => {
  test("a row left out on the source holds its letter", async () => {
    const t = convexTest(schema, modules);
    const { source, parallel } = await seed(t, mode);
    await addCard(t, source, { number: "401", who: "Aaron Able", ref: "s-1" });
    const action = { cardVariation: "Action Variation" };
    bsc.source = [listed("s-1", "401", "Aaron Able"), variation("s-x", "401b", "Aaron Able", action)];
    bsc.own = [
      listed("p-1", "401", "Aaron Able"),
      variation("p-x", "401b", "Aaron Able", action),
      variation("p-v", "401", "Aaron Able"),
    ];
    const expected = [
      "401 Aaron Able - p-1",
      "401c Aaron Able Image Variation p-v",
    ];

    await build(t, parallel);

    expect(await numbered(t, parallel)).toEqual(expected);
    // Again: a rebuild over the cards just made, or a second check.
    await build(t, parallel);
    expect(await numbered(t, parallel)).toEqual(expected);
  });
});

describe("the checklist section's numbers are not minted", () => {
  test("a section letter a held card already answers for is not given to another", async () => {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, "addNew");
    await addCard(t, source, { number: "401", who: "Aaron Able", ref: "s-1" });
    await addCard(t, parallel, {
      number: "401",
      who: "Aaron Able",
      ref: "p-a",
      cardVariation: "Action Variation",
    });
    await addCard(t, parallel, { number: "401", who: "Aaron Able", ref: "p-1" });
    bsc.source = [listed("s-1", "401", "Aaron Able")];
    bsc.own = [
      listed("p-1", "401", "Aaron Able"),
      variation("p-a", "401", "Aaron Able", { cardVariation: "Action Variation" }),
      variation("p-s", "401", "Aaron Able", { cardVariation: "Sepia" }),
    ];
    await section(t, set, parallel, [
      row("401", "Aaron Able"),
      row("401b", "Aaron Able", { variationName: "Action Variation" }),
    ]);

    await build(t, parallel);

    expect(await numbered(t, parallel)).toContain("401c Aaron Able Sepia p-s");
  });
});

describe.each<"rebuild" | "addNew" | "link">(["rebuild", "addNew", "link"])(
  "a born card's own section row is not taken for it (%s)",
  (mode) => {
    const lettered = (number: string) => row(number, "Aaron Able", { variationName: "Image Variation" });

    /** Builds twice (in `rebuild`, a first build and then a rebuild). */
    async function built(rows: SectionRow[], own: StubCard[], parentCards: string[] = []) {
      const t = convexTest(schema, modules);
      const { set, source, parallel } = await seed(t, mode === "rebuild" ? "rebuild" : "addNew");
      await addCard(t, source, { number: "401", who: "Aaron Able", ref: "s-1" });
      for (const number of parentCards) {
        await addCard(t, source, {
          number,
          who: "Aaron Able",
          ref: `s-${number}`,
          cardVariation: "Action Variation",
        });
      }
      bsc.source = [listed("s-1", "401", "Aaron Able")];
      bsc.own = [listed("p-1", "401", "Aaron Able"), ...own];
      await section(t, set, parallel, [row("401", "Aaron Able"), ...rows]);
      if (mode === "link") await linking(t, set);
      const run = mode === "link" ? linkBuild : build;

      await run(t, parallel);
      const first = await numbered(t, parallel);
      await run(t, parallel);

      expect(await numbered(t, parallel)).toEqual(first);
      return first;
    }

    test("the checklist's 401b and BSC's plain 401 are one card, numbered 401b", async () => {
      expect(await built([lettered("401b")], [variation("p-v", "401", "Aaron Able")])).toEqual([
        "401 Aaron Able - p-1",
        "401b Aaron Able Image Variation p-v",
      ]);
    });

    test("a new card takes its checklist row's capitals (NEO-1109)", async () => {
      expect(await built([row("OT-5", "Aaron Able")], [listed("p-5", "ot-5", "Aaron Able")])).toEqual([
        "401 Aaron Able - p-1",
        "OT-5 Aaron Able - p-5",
      ]);
    });

    test("a variation both print with the letter takes the checklist's capitals (NEO-1109)", async () => {
      expect(
        await built(
          [row("401B", "Aaron Able", { variationName: "Image Variation" })],
          [variation("p-v", "401b", "Aaron Able")],
        ),
      ).toEqual(["401 Aaron Able - p-1", "401B Aaron Able Image Variation p-v"]);
    });

    test("it still counts against every other card", async () => {
      const cards = await built(
        [lettered("401b")],
        [
          variation("p-s", "401", "Aaron Able", { cardVariation: "Sepia" }),
          variation("p-v", "401", "Aaron Able"),
        ],
      );

      expect(cards).toEqual([
        "401 Aaron Able - p-1",
        "401b Aaron Able Image Variation p-v",
        "401c Aaron Able Sepia p-s",
      ]);
    });

    test("the checklist's letter is taken, b being free", async () => {
      expect(await built([lettered("401c")], [variation("p-v", "401", "Aaron Able")])).toEqual([
        "401 Aaron Able - p-1",
        "401c Aaron Able Image Variation p-v",
      ]);
    });

    test("the checklist's letter held by another card: the next free one from b", async () => {
      const cards = await built(
        [lettered("401c")],
        [variation("p-v", "401", "Aaron Able")],
        ["401c"],
      );

      expect(cards).toContain("401b Aaron Able Image Variation p-v");
    });

    const sepia = { cardVariation: "Sepia" };
    test.each([
      ["b", "c"],
      ["c", "b"],
    ])(
      "a card the checklist letters %s, and one it doesn't gets %s, in either order",
      async (mine, other) => {
        const rows = [
          variation("p-v", "401", "Aaron Able"),
          variation("p-s", "401", "Aaron Able", sepia),
        ];
        for (const own of [rows, [...rows].reverse()]) {
          const cards = await built([lettered(`401${mine}`)], own);

          expect(cards).toEqual(
            [
              "401 Aaron Able - p-1",
              `401${mine} Aaron Able Image Variation p-v`,
              `401${other} Aaron Able Sepia p-s`,
            ].sort(),
          );
        }
      },
    );

    test("a letter another card holds is not taken over: the next free one", async () => {
      const cards = await built(
        [lettered("401b")],
        [variation("p-v", "401", "Aaron Able")],
        ["401b"],
      );

      expect(cards).toContain("401c Aaron Able Image Variation p-v");
    });
  },
);

describe("bornVariationNumbers", () => {
  const parent = (id: string, cardNumber: string, who = "Aaron Able") => ({
    id,
    cardNumber,
    cardName: who,
    namesOnCard: [who],
    isTeamCard: false,
    isVariation: false,
  });
  const born = (cardNumber: string) => ({
    cardNumber,
    cardName: "Aaron Able",
    players: ["Aaron Able"],
    isVariation: true,
  });
  const run = (cardNumber: string, taken: string[] = [], parents = [parent("1", cardNumber)]) => [
    ...bornVariationNumbers([born(cardNumber)], {
      parents,
      taken,
      prefixes: {},
      nameTags: new Set(),
    }).values(),
  ];

  test("keeps the source's number when b through z are taken", () => {
    const all = [..."bcdefghijklmnopqrstuvwxyz"].map((l) => `401${l.toUpperCase()}`);
    expect(run("401", all)).toEqual([]);
    expect(run("401", all.slice(0, -1))).toEqual(["401z"]);
  });

  test("1000 variations on one number take b to z in order, the rest keep it", () => {
    const many = Array.from({ length: 1000 }, () => born("401"));

    const lettered = bornVariationNumbers(many, {
      parents: [parent("1", "401")],
      taken: [],
      prefixes: {},
      nameTags: new Set(),
    });

    expect([...lettered.values()]).toEqual([..."bcdefghijklmnopqrstuvwxyz"].map((l) => `401${l}`));
    expect([...lettered.keys()]).toEqual(many.slice(0, 25));
  });

  test("keeps the source's number when the letter would not fit", () => {
    expect(run("1".repeat(MAX_CARD_NUMBER_LENGTH))).toEqual([]);
  });

  test.each([
    ["its letter", "401c", "401c"],
    ["its letter under the parallel's prefix", "PAR-401c", "PAR-401c"],
    ["a plain row", "401", "401b"],
    ["a row on another number", "250c", "401b"],
  ])("with its own checklist row on %s (%s)", (_name, ownRow, expected) => {
    const card = born("401");

    const lettered = bornVariationNumbers([card], {
      parents: [parent("1", "401")],
      taken: [ownRow],
      ownRowNumbers: new Map([[card, ownRow]]),
      prefixes: { parallel: "PAR-" },
      nameTags: new Set(),
    });

    expect([...lettered.values()]).toEqual([expected]);
  });

  test("keeps a number no regular card of the parent has", () => {
    expect(run("401", [], [parent("1", "402")])).toEqual([]);
    expect(run("401", [], [{ ...parent("1", "401"), isVariation: true }])).toEqual([]);
  });

  test.each([
    ["on the parent's plain number it takes 'b'", ["BC-12"], "BCV-12b"],
    ["the parent's own 'b' under its prefix is skipped", ["BC-12", "BC-12b"], "BCV-12c"],
  ])("with differing set prefixes, %s", (_name, numbers, expected) => {
    const lettered = bornVariationNumbers([born("BCV-12")], {
      parents: numbers.map((n, i) => parent(String(i), n)),
      taken: [],
      prefixes: { source: "BC-", parallel: "BCV-" },
      nameTags: new Set(),
    });

    expect([...lettered.values()]).toEqual([expected]);
  });

  test("keeps a number that has its own letter", () => {
    expect(run("401c", [], [parent("1", "401")])).toEqual([]);
    expect(run("401a", [], [parent("1", "401")])).toEqual([]);
  });
});

/**
 * NEO-1109 — BSC and SportLots print "AB-402" where the checklist prints
 * "Ab-402". Only a card on the checklist takes its spelling, so a player's
 * regular card and variation can differ in capitals; a later list still finds
 * both and adds neither again.
 */
describe.each<"rebuild" | "addNew" | "link">(["rebuild", "addNew", "link"])(
  "a number the checklist spells in other capitals (%s)",
  (mode) => {
    const IMAGE = { variationName: "Image Variation" };

    async function thenSportLots(options: {
      parentCard?: boolean;
      rows: SectionRow[];
      own: StubCard[];
      sl: StubCard[];
      /** Cards the parallel already holds, from before the checklist. */
      held?: CardOptions[];
      /** More cards of the parent set; BSC lists each there as `s-<ref>`. */
      parentCards?: Array<{ number: string; who: string; name?: string }>;
      /** SportLots lists its cards from the first build on. */
      slFirst?: boolean;
      /** BSC's id for AB-401. */
      ownOfFirst?: string;
    }) {
      const t = convexTest(schema, modules);
      const { set, source, parallel } = await seed(t, mode === "rebuild" ? "rebuild" : "addNew", {
        sportlots: true,
      });
      await addCard(t, source, { number: "AB-401", who: "Aaron Able", ref: "s-1" });
      for (const card of options.held ?? []) await addCard(t, parallel, card);
      bsc.source = [listed("s-1", "AB-401", "Aaron Able")];
      for (const [i, { number, who, name }] of (options.parentCards ?? []).entries()) {
        const ref = `s-p${i}`;
        const variationName = name ? { cardVariation: name, isVariation: true } : {};
        await addCard(t, source, { number, who, ref, ...(name ? { cardVariation: name } : {}) });
        bsc.source.push(listed(ref, number, who, variationName));
      }
      if (options.slFirst) sl.bySlId = { "sl-par": options.sl };
      bsc.own = [listed(options.ownOfFirst ?? "p-1", "AB-401", "Aaron Able"), ...options.own];
      await section(t, set, parallel, options.rows);
      if (mode === "link") await linking(t, set);
      const run = mode === "link" ? linkBuild : build;

      await run(t, parallel);
      const first = await made(t, parallel);
      sl.bySlId = { "sl-par": options.sl };
      await run(t, parallel);

      const kept = (cards: typeof first) =>
        cards.map((c) => (mode === "rebuild" ? `${c.cardName} ${c.cardVariation}` : c._id)).sort();
      expect(kept(await made(t, parallel))).toEqual(kept(first));
      const refs = (await made(t, parallel))
        .map(
          (c) =>
            `${c.cardVariation ?? "-"} ${c.platformData.bsc?.ref ?? "-"} ${c.platformData.sportlots?.ref ?? "-"}`,
        )
        .sort();
      return { first, refs, cards: await numbered(t, parallel) };
    }

    test("a new card and its variation, the checklist listing only the card", async () => {
      const { first, cards } = await thenSportLots({
        rows: [row("Ab-401", "Aaron Able"), row("Ab-402", "Bo Baker")],
        own: [listed("p-2", "AB-402", "Bo Baker"), variation("p-v", "AB-402", "Bo Baker")],
        sl: [listed("o-2", "AB-402", "Bo Baker")],
      });

      expect(cards).toEqual([
        "AB-402 Bo Baker Image Variation p-v",
        "Ab-401 Aaron Able - p-1",
        "Ab-402 Bo Baker - p-2",
      ]);
      const regular = first.find((c) => c.cardName === "Bo Baker" && !c.cardVariation)!;
      expect(first.find((c) => c.cardVariation)!.variationOfCardId).toBe(regular._id);
    });

    test("a copied card whose number the checklist lists twice", async () => {
      const { cards } = await thenSportLots({
        rows: [row("Ab-401", "Aaron Able"), row("Ab-401", "Aaron Able", IMAGE)],
        own: [variation("p-v", "AB-401", "Aaron Able")],
        sl: [listed("o-1", "AB-401", "Aaron Able")],
      });

      expect(cards).toEqual([
        "Ab-401 Aaron Able - p-1",
        "Ab-401b Aaron Able Image Variation p-v",
      ]);
    });

    test.each([
      ["AB-401", "Aaron Able", "AB-401b"],
      ["AB-402", "Bo Baker", "AB-402"],
    ])("%s held from before the checklist, and its new variation", async (number, who, expected) => {
      const { first, cards } = await thenSportLots({
        held: [{ number, who, ref: "p-h" }],
        rows: [row("Ab-401", "Aaron Able"), row("Ab-402", "Bo Baker")],
        own: [
          ...(who === "Bo Baker" ? [listed("p-h", number, who)] : []),
          variation("p-v", number, who),
        ],
        sl: [listed("o-1", number, who), variation("o-v", number, who)],
        ownOfFirst: who === "Aaron Able" ? "p-h" : "p-1",
      });

      // A rebuild replaces the held card, so it takes the checklist's spelling.
      const regularNumber = mode === "rebuild" ? number.replace("AB", "Ab") : number;
      expect(cards).toContain(`${regularNumber} ${who} - p-h`);
      expect(cards).toContain(`${expected} ${who} Image Variation p-v`);
      const regular = first.find((c) => c.cardName === who && !c.cardVariation)!;
      expect(first.find((c) => c.cardVariation)!.variationOfCardId).toBe(regular._id);
    });

    test("a copied card and a variation the checklist doesn't list", async () => {
      const { first, cards } = await thenSportLots({
        rows: [row("Ab-401", "Aaron Able")],
        own: [variation("p-v", "AB-401", "Aaron Able")],
        sl: [listed("o-1", "AB-401", "Aaron Able")],
      });

      expect(cards).toEqual([
        "AB-401b Aaron Able Image Variation p-v",
        "Ab-401 Aaron Able - p-1",
      ]);
      const regular = first.find((c) => !c.cardVariation)!;
      expect(first.find((c) => c.cardVariation)!.variationOfCardId).toBe(regular._id);
    });

    test("two players both marketplaces print under one spelling", async () => {
      const { cards } = await thenSportLots({
        rows: [row("Ab-401", "Aaron Able"), row("SA-JD", "Jo Dane"), row("SA-Jd", "Jim Dodd")],
        own: [listed("p-2", "SA-JD", "Jo Dane"), listed("p-3", "SA-JD", "Jim Dodd")],
        sl: [listed("o-2", "SA-JD", "Jo Dane"), listed("o-3", "SA-JD", "Jim Dodd")],
      });

      expect(cards).toEqual([
        "Ab-401 Aaron Able - p-1",
        "SA-JD Jo Dane - p-2",
        "SA-Jd Jim Dodd - p-3",
      ]);
    });

    const dane = (ref: string) => listed(ref, "SA-JD", "Jo Dane");
    const dodd = (ref: string) => listed(ref, "SA-JD", "Jim Dodd");

    test.each([true, false])("a card both marketplaces list and one only the checklist spells (%s)", async (slFirst) => {
      const { cards } = await thenSportLots({
        slFirst,
        parentCards: [{ number: "SA-JD", who: "Jo Dane" }],
        rows: [row("Ab-401", "Aaron Able"), row("SA-Jd", "Jim Dodd")],
        own: [dane("p-2"), dodd("p-3")],
        sl: [dane("o-2"), dodd("o-3")],
      });

      expect(cards).toEqual([
        "Ab-401 Aaron Able - p-1",
        "SA-JD Jo Dane - p-2",
        "SA-Jd Jim Dodd - p-3",
      ]);
    });

    test("a variation hangs under its own player's card, not the other's", async () => {
      const { first } = await thenSportLots({
        parentCards: [{ number: "SA-JD", who: "Jim Dodd" }],
        rows: [
          row("Ab-401", "Aaron Able"),
          row("SA-JD", "Jo Dane"),
          row("SA-Jd", "Jim Dodd"),
          row("SA-Jd", "Jim Dodd", IMAGE),
        ],
        own: [dane("p-2"), dodd("p-3"), variation("p-v", "SA-JD", "Jim Dodd")],
        sl: [],
      });

      const jim = first.find((c) => c.cardName === "Jim Dodd" && !c.cardVariation)!;
      expect(first.find((c) => c.cardVariation)!.variationOfCardId).toBe(jim._id);
    });

    test("a variation never hangs under another player's card in other capitals", async () => {
      const { first } = await thenSportLots({
        parentCards: [{ number: "SA-JD", who: "Jo Dane" }],
        rows: [row("Ab-401", "Aaron Able"), row("SA-JD", "Jo Dane")],
        own: [dane("p-2"), variation("p-v", "SA-Jd", "Jim Dodd")],
        sl: [],
      });

      expect(first.find((c) => c.cardVariation)!.variationOfCardId).toBeUndefined();
    });

    test("several regular cards on a number for another reason still give no parent", async () => {
      const { first } = await thenSportLots({
        rows: [row("Ab-401", "Aaron Able")],
        own: [
          listed("p-2", "11", "Jo Dane"),
          listed("p-3", "11a", "Jim Dodd"),
          variation("p-v", "11b", "Jim Dodd"),
        ],
        sl: [],
      });

      expect(first.find((c) => c.cardVariation)!.variationOfCardId).toBeUndefined();
    });

    test.each([true, false])("two variations of one card each keep their own SportLots card (%s)", async (slFirst) => {
      const sepia = { cardVariation: "Sepia" };
      const { refs } = await thenSportLots({
        slFirst,
        parentCards: [
          { number: "AB-402", who: "Bo Baker" },
          { number: "AB-402", who: "Bo Baker", name: "Sepia" },
        ],
        rows: [
          row("Ab-401", "Aaron Able"),
          row("Ab-402", "Bo Baker"),
          row("Ab-402", "Bo Baker", { variationName: "Sepia" }),
          row("Ab-402", "Bo Baker", IMAGE),
        ],
        own: [
          listed("p-2", "AB-402", "Bo Baker"),
          variation("p-s", "AB-402", "Bo Baker", sepia),
          variation("p-i", "AB-402", "Bo Baker"),
        ],
        sl: [
          listed("o-2", "AB-402", "Bo Baker"),
          variation("o-s", "AB-402", "Bo Baker", sepia),
          variation("o-i", "AB-402", "Bo Baker"),
        ],
      });

      // Check for new cards never writes a ref onto a card already held.
      const on = (ref: string) => (slFirst || mode !== "addNew" ? ref : "-");
      expect(refs).toEqual([
        "- p-1 -",
        `- p-2 ${on("o-2")}`,
        `Image Variation p-i ${on("o-i")}`,
        `Sepia p-s ${on("o-s")}`,
      ]);
    });

    test("two players whose initials differ only in capitals keep their own numbers", async () => {
      const { cards } = await thenSportLots({
        rows: [row("Ab-401", "Aaron Able"), row("SA-JD", "Jo Dane"), row("SA-Jd", "Jim Dodd")],
        own: [listed("p-2", "SA-JD", "Jo Dane"), listed("p-3", "SA-Jd", "Jim Dodd")],
        sl: [],
      });

      expect(cards).toEqual([
        "Ab-401 Aaron Able - p-1",
        "SA-JD Jo Dane - p-2",
        "SA-Jd Jim Dodd - p-3",
      ]);
    });
  },
);
