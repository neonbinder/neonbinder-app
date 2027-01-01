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

  test("both marketplaces: one lettered card with both links and no numbers note", async () => {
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
    ).toEqual([["401b", "p-v", "sp-v", undefined]]);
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
 * A card the parallel holds, built earlier on the letter "b" with one side's
 * link, takes the OTHER side's row of the same variation name before any number
 * is read (rule 7: names first).
 */
describe.each<"addNew" | "link">(["addNew", "link"])("a held variation pairs by its name first (%s)", (mode) => {
  type Side = "bsc" | "sportlots";
  /** `number variation bsc sportlots` per card, sorted. */
  const linked = async (t: T, parallel: SO) =>
    (await made(t, parallel))
      .map(
        (c) =>
          `${c.cardNumber} ${c.cardName} ${c.cardVariation ?? "-"} ${c.platformData.bsc?.ref ?? "-"} ${c.platformData.sportlots?.ref ?? "-"}`,
      )
      .sort();

  /**
   * The parallel holds #401 and its 401b "Image Variation", linked on `held`
   * only; the other side now lists `rows`.
   */
  async function collected(held: Side, rows: StubCard[]) {
    const t = convexTest(schema, modules);
    const { set, source, parallel } = await seed(t, "addNew", { sportlots: true });
    await addCard(t, source, { number: "401", who: "Aaron Able", ref: "s-1" });
    bsc.source = [listed("s-1", "401", "Aaron Able")];
    const links = (ref: string) => ({ platformData: { [held]: { ref, src: held === "bsc" ? "b0" : "s0" } } });
    await addCard(t, parallel, { number: "401", who: "Aaron Able", ...links("h-1") });
    await addCard(t, parallel, {
      number: "401b",
      who: "Aaron Able",
      cardVariation: "Image Variation",
      ...links("h-v"),
    });
    const holding = [listed("h-1", "401", "Aaron Able"), variation("h-v", "401", "Aaron Able")];
    if (held === "bsc") {
      bsc.own = holding;
      sl.bySlId["sl-par"] = rows;
    } else {
      sl.bySlId["sl-par"] = holding;
      bsc.own = rows;
    }
    if (mode === "link") {
      await linking(t, set);
      await linkBuild(t, parallel);
    } else {
      await build(t, parallel);
    }
    return linked(t, parallel);
  }

  /** `bsc sportlots` refs for a card: `held`'s, and in link mode the other's. */
  const refs = (held: Side, mine: string | undefined, theirs: string | undefined) => {
    const bscRef = held === "bsc" ? mine : theirs;
    const slRef = held === "bsc" ? theirs : mine;
    return `${bscRef ?? "-"} ${slRef ?? "-"}`;
  };
  /** The ref an attach writes: only the link mode writes one onto a held card. */
  const attached = (ref: string) => (mode === "link" ? ref : undefined);
  /** A card born from one row of the other side. */
  const born = (held: Side, ref: string) => refs(held, undefined, ref);

  const image = variation("o-v", "401", "Aaron Able");
  const sepia = variation("o-s", "401b", "Aaron Able", { cardVariation: "Sepia Variation" });

  test.each<[Side, string, StubCard[]]>([
    ["bsc", "Image first", [image, sepia]],
    ["bsc", "Sepia first", [sepia, image]],
    ["sportlots", "Image first", [image, sepia]],
    ["sportlots", "Sepia first", [sepia, image]],
  ])("held on %s, %s: Image takes the Image row, Sepia is its own card", async (held, _, rows) => {
    expect(await collected(held, rows)).toEqual(
      [
        `401 Aaron Able - ${refs(held, "h-1", undefined)}`,
        `401b Aaron Able Image Variation ${refs(held, "h-v", attached("o-v"))}`,
        `401b Aaron Able Sepia Variation ${born(held, "o-s")}`,
      ].sort(),
    );
  });

  test.each<Side>(["bsc", "sportlots"])(
    "held on %s: a lone row of that name on another card's number is its own card",
    async (held) => {
      expect(await collected(held, [variation("o-250", "250", "Aaron Able")])).toEqual(
        [
          `250 Aaron Able Image Variation ${born(held, "o-250")}`,
          `401 Aaron Able - ${refs(held, "h-1", undefined)}`,
          `401b Aaron Able Image Variation ${refs(held, "h-v", undefined)}`,
        ].sort(),
      );
    },
  );

  test("with another card's row of that name listed too, its own number's row pairs", async () => {
    const cards = await collected("bsc", [variation("o-250", "250", "Aaron Able"), image]);

    expect(cards).toEqual(
      [
        `250 Aaron Able Image Variation ${born("bsc", "o-250")}`,
        `401 Aaron Able - ${refs("bsc", "h-1", undefined)}`,
        `401b Aaron Able Image Variation ${refs("bsc", "h-v", attached("o-v"))}`,
      ].sort(),
    );
  });

  test("a row with no number is not paired by name", async () => {
    const cards = await collected("bsc", [variation("o-n", "NNO", "Aaron Able")]);

    expect(cards).toContain(`401b Aaron Able Image Variation ${refs("bsc", "h-v", undefined)}`);
    expect(cards).toContain(`NNO Aaron Able Image Variation ${born("bsc", "o-n")}`);
  });

  test("two rows with that name fall through to the number", async () => {
    const cards = await collected("bsc", [
      image,
      variation("o-b", "401b", "Aaron Able"),
    ]);

    expect(cards).toContain(
      `401b Aaron Able Image Variation ${refs("bsc", "h-v", attached("o-b"))}`,
    );
    expect(cards).toContain(`401c Aaron Able Image Variation ${born("bsc", "o-v")}`);
    expect(cards).toHaveLength(3);
  });

  test("another player's row of that name changes nothing", async () => {
    const cards = await collected("bsc", [variation("o-x", "401", "Bob Baker"), sepia]);

    expect(cards).toContain(
      `401b Aaron Able Image Variation ${refs("bsc", "h-v", attached("o-s"))}`,
    );
    expect(cards).toContain(`401 Bob Baker Image Variation ${born("bsc", "o-x")}`);
    expect(cards).toHaveLength(3);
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
