/**
 * NEO-1107 — what an INSERTED card is born with.
 *
 * NEO-1055: a card with a print run carries the NUM chip, wherever the run came
 * from; a row tagged NUM with no run keeps it.
 *
 * NEO-1052 (variations only): a new variation is a rookie card when the plain
 * card it is a variation of is one and both picture the same player(s).
 *
 * Fixture conventions mirror convex/commitCardChecklist.variations.test.ts.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { Id } from "./_generated/dataModel";
import { commitChunkSize } from "./selectorOptions";
import { normalizePlayerName } from "./players";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN_IDENTITY = {
  subject: "admin_born_1107",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_born_1107",
  name: "Admin User",
  role: "admin",
};

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

async function seedTree(t: T, leafFeatures: Record<string, string> = {}) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      sportConfig: { skuCode: "BB", league: "MLB" },
      platformData: {},
      children: [],
      lastUpdated: Date.now(),
    });
    const setNameId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Synthetic Set",
      platformData: {},
      features: { manufacturer: "Acme", season: "2021" },
      parentId: sportId,
      children: [],
      lastUpdated: Date.now(),
    });
    const leafId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: {},
      features: { manufacturer: "Acme", season: "2021", ...leafFeatures },
      parentId: setNameId,
      children: [],
      lastUpdated: Date.now(),
    });
    return { sportId, leafId };
  });
}

type CardExtra = {
  players?: string[];
  attributes?: string[];
  printRun?: number;
  isRookie?: boolean;
  isVariation?: boolean;
  cardVariation?: string;
  platformData?: { bsc?: { ref: string }; sportlots?: { ref: string } };
};

function card(cardNumber: string, extra: CardExtra = {}) {
  const { platformData, ...rest } = extra;
  return {
    cardNumber,
    cardName: extra.players?.join(" / ") || `Card ${cardNumber}`,
    ...rest,
    platformData: platformData ?? {},
  };
}

/** A variation of `number`, printed "<number>b". */
const variationOf = (number: string, extra: CardExtra = {}) =>
  card(`${number}b`, { isVariation: true, cardVariation: "Action", ...extra });

async function commit(
  t: T,
  w: { sportId: SO; leafId: SO },
  cards: ReturnType<typeof card>[],
) {
  await t.withIdentity(ADMIN_IDENTITY).action(api.selectorOptions.commitCardChecklist, {
    selectorOptionId: w.leafId,
    sportId: w.sportId,
    cards,
  });
}

async function byNumber(t: T, leafId: SO) {
  const rows = await t.run(async (ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId))
      .collect(),
  );
  return new Map(rows.map((r) => [r.cardNumber, r]));
}

const hasRC = (row: { attributes?: string[] } | undefined) =>
  (row?.attributes ?? []).includes("RC");

async function addPlayer(t: T, sportId: SO, name: string) {
  return t.run(async (ctx) =>
    ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      lastUpdated: Date.now(),
    }),
  );
}

describe("NEO-1055 — NUM on an inserted card", () => {
  test("a run from a marketplace side or the client adds NUM, once", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTree(t);

    await commit(t, w, [
      card("1", { printRun: 10, platformData: { bsc: { ref: "bsc-1" } } }),
      card("2", { printRun: 25, platformData: { sportlots: { ref: "#2 Two" } } }),
      card("3", { printRun: 99 }),
      card("4", { printRun: 5, attributes: ["NUM", "AU"] }),
    ]);

    const rows = await byNumber(t, w.leafId);
    expect(rows.get("1")!.attributes).toEqual(["NUM"]);
    expect(rows.get("2")!.attributes).toEqual(["NUM"]);
    expect(rows.get("3")!.attributes).toEqual(["NUM"]);
    expect(rows.get("4")!.attributes).toEqual(["NUM", "AU"]);
    expect(rows.get("3")!.printRun).toBe(99);
    expect(rows.get("3")!.listingTitle).toContain("/99");
  });

  test("a run that is the row's default adds NUM", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTree(t, { defaultPrintRun: "50" });

    await commit(t, w, [card("1"), card("2", { attributes: ["SP"] })]);

    const rows = await byNumber(t, w.leafId);
    expect(rows.get("1")!.printRun).toBe(50);
    expect(rows.get("1")!.attributes).toEqual(["NUM"]);
    expect(rows.get("2")!.attributes).toEqual(["SP", "NUM"]);
  });

  test("a row tagged NUM with no run keeps it; no run adds none", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTree(t);

    await commit(t, w, [
      card("1", { attributes: ["NUM"] }),
      card("2", { attributes: ["SP"] }),
      card("3"),
    ]);

    const rows = await byNumber(t, w.leafId);
    expect(rows.get("1")!.attributes).toEqual(["NUM"]);
    expect(rows.get("1")!.printRun).toBeUndefined();
    expect(rows.get("2")!.attributes).toEqual(["SP"]);
    expect(rows.get("3")!.attributes ?? []).not.toContain("NUM");
  });

  test("a card already stored is left as it was", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTree(t);
    const first = card("1", { platformData: { bsc: { ref: "bsc-1" } } });
    await commit(t, w, [first]);

    await commit(t, w, [{ ...first, printRun: 10 }]);

    const rows = await byNumber(t, w.leafId);
    expect(rows.size).toBe(1);
    expect(rows.get("1")!.attributes ?? []).not.toContain("NUM");
  });
});

describe("NEO-1052 — a variation takes RC from its plain card", () => {
  test("same printed player: born RC, and the title says so", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTree(t);

    await commit(t, w, [
      card("11", { players: ["Ann Example"], isRookie: true }),
      // The shared matcher reads accents and initials, not the raw string.
      variationOf("11", { players: ["Ann Éxample"] }),
      card("12", { players: ["Bob Sample"] }),
    ]);

    const rows = await byNumber(t, w.leafId);
    expect(hasRC(rows.get("11b"))).toBe(true);
    expect(rows.get("11b")!.variationOfCardId).toBe(rows.get("11")!._id);
    expect(rows.get("11b")!.listingTitle).toMatch(/\bRC\b/);
    expect(hasRC(rows.get("12"))).toBe(false);
  });

  test("same linked player, and an RC chip rather than a flag on the plain card", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTree(t);
    const playerId = await addPlayer(t, w.sportId, "Ann Example");

    await commit(t, w, [
      card("11", { players: ["Ann Example"], attributes: ["RC"] }),
      variationOf("11", { players: ["Ann Example"] }),
    ]);

    const rows = await byNumber(t, w.leafId);
    expect(rows.get("11b")!.playerIds).toEqual([playerId]);
    expect(hasRC(rows.get("11b"))).toBe(true);
  });

  test("a tag whose chip is RC counts as the plain card's RC", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTree(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("attributeTags", {
        token: "ZRK",
        meaning: { kind: "chip", chip: "RC" },
        lastUpdated: Date.now(),
      });
    });

    await commit(t, w, [
      card("11", { players: ["Ann Example"], attributes: ["ZRK"] }),
      variationOf("11", { players: ["Ann Example"] }),
    ]);

    expect(hasRC((await byNumber(t, w.leafId)).get("11b"))).toBe(true);
  });

  test("a different player, or a card naming nobody, takes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTree(t);

    await commit(t, w, [
      card("52", { players: ["Ann Example"], isRookie: true }),
      variationOf("52", { players: ["Old Legend"] }),
      card("53", { isRookie: true }),
      variationOf("53"),
      card("54", { players: ["Ann Example", "Bob Sample"], isRookie: true }),
      variationOf("54", { players: ["Ann Example"] }),
    ]);

    const rows = await byNumber(t, w.leafId);
    expect(hasRC(rows.get("52b"))).toBe(false);
    expect(hasRC(rows.get("53b"))).toBe(false);
    expect(hasRC(rows.get("54b"))).toBe(false);
  });

  test("never from a variation to the plain card, and an explicit value wins", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTree(t);

    await commit(t, w, [
      card("11", { players: ["Ann Example"] }),
      variationOf("11", { players: ["Ann Example"], isRookie: true }),
      card("12", { players: ["Bob Sample"], isRookie: true }),
      variationOf("12", { players: ["Bob Sample"], isRookie: false }),
      card("13", { players: ["Cy Fixture"] }),
      variationOf("13", { players: ["Cy Fixture"] }),
    ]);

    const rows = await byNumber(t, w.leafId);
    expect(hasRC(rows.get("11"))).toBe(false);
    expect(hasRC(rows.get("12b"))).toBe(false);
    expect(hasRC(rows.get("13b"))).toBe(false);
  });

  test("the plain card may be in another chunk", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTree(t);
    // One more card than a chunk holds, the variation last.
    const filler = Array.from({ length: commitChunkSize(5) }, (_, i) =>
      card(String(1000 + i)),
    );

    await commit(t, w, [
      card("11", { players: ["Ann Example"], isRookie: true }),
      ...filler,
      variationOf("11", { players: ["Ann Example"] }),
    ]);

    expect(hasRC((await byNumber(t, w.leafId)).get("11b"))).toBe(true);
  }, 120_000);

  test("a stored plain card answers for itself", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTree(t);
    await addPlayer(t, w.sportId, "Ann Example");
    const plain = card("11", {
      players: ["Ann Example"],
      platformData: { bsc: { ref: "bsc-11" } },
    });
    const other = card("12", {
      players: ["Bob Sample"],
      isRookie: true,
      platformData: { bsc: { ref: "bsc-12" } },
    });
    await commit(t, w, [{ ...plain, isRookie: true }, other]);
    // The stored rows are the record: card 12's chip was taken off since.
    const stored = await byNumber(t, w.leafId);
    await t.run(async (ctx) => {
      await ctx.db.patch(stored.get("12")!._id, { attributes: [] });
    });

    await commit(t, w, [
      plain,
      variationOf("11", { players: ["Ann Example"] }),
      other,
      variationOf("12", { players: ["Bob Sample"] }),
    ]);

    const rows = await byNumber(t, w.leafId);
    expect(rows.size).toBe(4);
    expect(hasRC(rows.get("11b"))).toBe(true);
    expect(hasRC(rows.get("12b"))).toBe(false);
  });

  test("a variation already stored is not touched", async () => {
    const t = convexTest(schema, modules);
    const w = await seedTree(t);
    const plain = card("11", {
      players: ["Ann Example"],
      platformData: { bsc: { ref: "bsc-11" } },
    });
    const variation = variationOf("11", {
      players: ["Ann Example"],
      platformData: { bsc: { ref: "bsc-11b" } },
    });
    await commit(t, w, [plain, variation]);
    const stored = await byNumber(t, w.leafId);
    await t.run(async (ctx) => {
      await ctx.db.patch(stored.get("11")!._id, { attributes: ["RC"] });
    });

    await commit(t, w, [plain, variation]);

    expect(hasRC((await byNumber(t, w.leafId)).get("11b"))).toBe(false);
  });
});
