/**
 * NEO-693 — the card doors in `selectorOptions.ts` read and write the chips:
 *
 *   - `addCustomCard` is born with the chips (its own, plus the trait defaults
 *     its leaf holds) and no trait feature key, and its born title is the one
 *     `previewListingTitle` offers;
 *   - `updateCard` still accepts the legacy `isRookie` / `isRelic` an old tab
 *     sends and turns them into the RC / RELIC chip (D8), never a column;
 *   - `updateCard` takes a `cardError` ("" clears, bounded);
 *   - `setCardFeature` refuses a card-level trait key, set-level writes keep
 *     working;
 *   - the commit gives a variation row the VAR chip and BSC's error note
 *     `cardError` at creation, and a re-sync never writes either.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { CARD_NOTES_MAX } from "./cardNotes";
import { CARD_TRAIT_FEATURE_REFUSAL } from "./selectorOptions";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo693", role: "admin" };
type T = ReturnType<typeof convexTest>;
const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
});

async function tree(t: T, leafFeatures: Record<string, string> = { season: "2025" }) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      sportConfig: { skuCode: "BB", league: "MLB" },
      platformData: {},
      children: [],
      lastUpdated: Date.now(),
    });
    const setId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Chrome",
      platformData: {},
      parentId: sportId,
      children: [],
      lastUpdated: Date.now(),
    });
    const leafId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: {},
      features: leafFeatures,
      parentId: setId,
      children: [],
      lastUpdated: Date.now(),
    });
    return { sportId, leafId };
  });
}

const get = (t: T, id: Id<"cardChecklist">): Promise<Doc<"cardChecklist">> =>
  t.run(async (ctx) => (await ctx.db.get(id))!);

const add = (t: T, leafId: Id<"selectorOptions">, over: Record<string, unknown> = {}) =>
  t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, {
    selectorOptionId: leafId,
    cardNumber: "7",
    cardName: "Checklist",
    ...over,
  });

describe("addCustomCard is born with chips (NEO-693)", () => {
  test("its own chips plus the leaf's trait defaults, with no trait feature key and no column", async () => {
    const t = newT();
    const { leafId } = await tree(t, { season: "2025", shortPrint: "SP", isReprint: "true" });
    const id = await add(t, leafId, { attributes: ["RC", "AU"] });
    const card = await get(t, id);

    expect(card.attributes).toEqual(["RC", "AU", "SP", "REPRINT"]);
    expect(card.isRookie).toBeUndefined();
    expect(card.isRelic).toBeUndefined();
    for (const key of ["shortPrint", "isRookie", "isRelic", "isReprint", "isCaseHit", "isProspect"]) {
      expect(card.features ?? {}).not.toHaveProperty(key);
    }
  });

  test("the born title is the one previewListingTitle offers", async () => {
    const t = newT();
    const { leafId } = await tree(t, { season: "2025", shortPrint: "SP" });
    const id = await add(t, leafId, { attributes: ["RC"] });
    const card = await get(t, id);

    const preview = await t
      .withIdentity(ADMIN)
      .query(api.selectorOptions.previewListingTitle, { cardId: id });
    expect(preview.title).toBe(card.listingTitle);
    expect(card.listingTitle).toMatch(/\bRC\b/);
    expect(card.listingTitle).toMatch(/\bSP\b/);
    expect(preview.inputs).toMatchObject({ isRookie: true, shortPrint: "SP" });
  });

  test("a card added with no chips and a plain leaf stays chip-free", async () => {
    const t = newT();
    const { leafId } = await tree(t);
    const card = await get(t, await add(t, leafId));
    expect(card.attributes ?? []).toEqual([]);
  });
});

describe("updateCard: legacy flags from an old tab are chips (NEO-693, D8)", () => {
  async function seeded(attributes?: string[]) {
    const t = newT();
    const { leafId } = await tree(t);
    const id = await add(t, leafId, attributes ? { attributes } : {});
    return { t, id };
  }
  const update = (t: T, args: Record<string, unknown>) =>
    t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, args as never);

  test("isRookie true adds the RC chip and writes no column", async () => {
    const { t, id } = await seeded();
    await update(t, { id, isRookie: true });
    const card = await get(t, id);
    expect(card.attributes).toEqual(["RC"]);
    expect(card.isRookie).toBeUndefined();
  });

  test("isRookie false removes the RC chip; other chips stay", async () => {
    const { t, id } = await seeded(["RC", "AU"]);
    await update(t, { id, isRookie: false });
    expect((await get(t, id)).attributes).toEqual(["AU"]);
  });

  test("isRelic true adds RELIC; a repeat adds nothing", async () => {
    const { t, id } = await seeded();
    await update(t, { id, isRelic: true });
    await update(t, { id, isRelic: true });
    const card = await get(t, id);
    expect(card.attributes).toEqual(["RELIC"]);
    expect(card.isRelic).toBeUndefined();
  });

  test("a call that sends attributes and the flag it derives writes the chips once", async () => {
    const { t, id } = await seeded();
    await update(t, { id, attributes: ["RC", "SP"], isRookie: true });
    expect((await get(t, id)).attributes).toEqual(["RC", "SP"]);
  });

  test("isRookie false with no RC chip writes nothing", async () => {
    const { t, id } = await seeded(["AU"]);
    const before = await get(t, id);
    await update(t, { id, isRookie: false });
    const after = await get(t, id);
    expect(after.attributes).toEqual(["AU"]);
    expect(after.isRookie).toBeUndefined();
    expect(after).toEqual(before);
  });

  test("isRookie true with attributes in the same call: the call's list, plus RC", async () => {
    const { t, id } = await seeded(["AU"]);
    await update(t, { id, attributes: ["SP"], isRookie: true });
    const card = await get(t, id);
    expect(card.attributes).toEqual(["SP", "RC"]);
    expect(card.isRookie).toBeUndefined();
  });

  test("isRookie and isRelic in one call add both chips", async () => {
    const { t, id } = await seeded(["AU"]);
    await update(t, { id, isRookie: true, isRelic: true });
    const card = await get(t, id);
    expect(card.attributes).toEqual(["AU", "RC", "RELIC"]);
    expect(card.isRookie).toBeUndefined();
    expect(card.isRelic).toBeUndefined();
  });

  test("a flag that already agrees with the chips writes nothing to attributes", async () => {
    const { t, id } = await seeded(["RC"]);
    const before = await get(t, id);
    await update(t, { id, isRookie: true, isRelic: false });
    const after = await get(t, id);
    expect(after.attributes).toEqual(before.attributes);
  });
});

describe("updateCard: cardError (NEO-693)", () => {
  const update = (t: T, args: Record<string, unknown>) =>
    t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, args as never);

  test("stores the trimmed note and clears on empty", async () => {
    const t = newT();
    const { leafId } = await tree(t);
    const id = await add(t, leafId, { attributes: ["UER"] });
    await update(t, { id, cardError: "  wrong birth year  " });
    expect((await get(t, id)).cardError).toBe("wrong birth year");
    await update(t, { id, cardError: "" });
    expect((await get(t, id)).cardError).toBeUndefined();
  });

  test("a note over the cap is refused and nothing else in the call is written", async () => {
    const t = newT();
    const { leafId } = await tree(t);
    const id = await add(t, leafId);
    await expect(
      update(t, { id, cardError: "x".repeat(CARD_NOTES_MAX + 1), cardName: "Changed" }),
    ).rejects.toThrow(/limit is 1000/);
    expect((await get(t, id)).cardName).toBe("Checklist");
  });
});

describe("setCardFeature refuses card-level trait keys (NEO-693, D8)", () => {
  test.each(["shortPrint", "isRookie", "isRelic", "isReprint", "isCaseHit", "isProspect"])(
    "%s",
    async (key) => {
      const t = newT();
      const { leafId } = await tree(t);
      const id = await add(t, leafId);
      await expect(
        t.withIdentity(ADMIN).mutation(api.selectorOptions.setCardFeature, {
          cardChecklistId: id,
          key,
          value: key === "shortPrint" ? "SP" : "true",
        }),
      ).rejects.toThrow(CARD_TRAIT_FEATURE_REFUSAL);
      expect((await get(t, id)).features ?? {}).not.toHaveProperty(key);
    },
  );

  test("a clear is refused too, and a non-trait key still writes", async () => {
    const t = newT();
    const { leafId } = await tree(t);
    const id = await add(t, leafId);
    await expect(
      t.withIdentity(ADMIN).mutation(api.selectorOptions.setCardFeature, {
        cardChecklistId: id,
        key: "isRookie",
        value: "",
      }),
    ).rejects.toThrow(CARD_TRAIT_FEATURE_REFUSAL);
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.setCardFeature, {
      cardChecklistId: id,
      key: "signedBy",
      value: "Someone",
    });
    expect((await get(t, id)).features?.signedBy).toBe("Someone");
  });

  test("the set-level door still writes the toggle as a default", async () => {
    const t = newT();
    const { leafId } = await tree(t);
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: leafId,
      key: "shortPrint",
      value: "SP",
    });
    const leaf = await t.run(async (ctx) => (await ctx.db.get(leafId))!);
    expect(leaf.features?.shortPrint).toBe("SP");
  });
});

describe("commit: VAR chip and BSC's error note at creation only (NEO-693)", () => {
  const card = (over: Record<string, unknown>) => ({
    cardNumber: "1",
    cardName: "Some Player",
    teams: [],
    players: [],
    attributes: [] as string[],
    platformData: { bsc: { ref: "bsc-1" } },
    ...over,
  });

  async function commit(
    t: T,
    sportId: Id<"selectorOptions">,
    leafId: Id<"selectorOptions">,
    cards: Array<Record<string, unknown>>,
  ) {
    await t.withIdentity(ADMIN).action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: leafId,
      sportId,
      cards: cards as never,
    });
    await drainScheduled(t);
    return t.run((ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId))
        .collect(),
    );
  }

  test("a variation row is born with the VAR chip, name or not, and a plain row is not", async () => {
    const t = newT();
    const { sportId, leafId } = await tree(t);
    const rows = await commit(t, sportId, leafId, [
      card({ cardNumber: "38", platformData: { bsc: { ref: "bsc-38" } } }),
      card({ cardNumber: "38b", isVariation: true, platformData: { bsc: { ref: "bsc-38b" } } }),
      card({
        cardNumber: "38c",
        isVariation: true,
        cardVariation: "Sliding",
        platformData: { bsc: { ref: "bsc-38c" } },
      }),
    ]);
    const byNumber = new Map(rows.map((r) => [r.cardNumber, r]));
    expect(byNumber.get("38")?.attributes ?? []).not.toContain("VAR");
    expect(byNumber.get("38b")?.attributes).toContain("VAR");
    expect(byNumber.get("38c")?.attributes).toContain("VAR");
    expect(byNumber.get("38b")?.listingTitle).toMatch(/Variation|VAR/);
  });

  test("BSC's error note is born as cardError; a re-sync never writes it", async () => {
    const t = newT();
    const { sportId, leafId } = await tree(t);
    const [born] = await commit(t, sportId, leafId, [
      card({ attributes: ["UER"], cardError: "wrong birth year" }),
    ]);
    expect(born.cardError).toBe("wrong birth year");
    expect(born.attributes).toContain("UER");

    // The operator changes it; the next sync (a different upstream note, even
    // with the field accepted by name) leaves NB's text alone.
    await t
      .withIdentity(ADMIN)
      .mutation(api.selectorOptions.updateCard, { id: born._id, cardError: "NB's own text" });
    const stored = await get(t, born._id);
    await t.withIdentity(ADMIN).action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: leafId,
      sportId,
      cards: [
        {
          ...card({ attributes: ["UER"], cardError: "upstream rewrote it" }),
          applyFields: ["attributes", "cardError"],
          baseVersion: stored.lastUpdated,
        },
      ] as never,
    });
    await drainScheduled(t);
    // It paired with the stored row (no second row), and left NB's text alone.
    const all = await t.run((ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId))
        .collect(),
    );
    expect(all).toHaveLength(1);
    expect((await get(t, born._id)).cardError).toBe("NB's own text");
  });

  test("an error note over the cap refuses the commit before anything is written", async () => {
    const t = newT();
    const { sportId, leafId } = await tree(t);
    await expect(
      commit(t, sportId, leafId, [
        card({ attributes: ["UER"], cardError: "x".repeat(CARD_NOTES_MAX + 1) }),
      ]),
    ).rejects.toThrow(/error note over 1000/);
    const rows = await t.run((ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId))
        .collect(),
    );
    expect(rows).toHaveLength(0);
  });
});
