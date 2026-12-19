/**
 * NEO-619 — `ebayCardFacts` and the Insert Set aspect under "Parallels name
 * themselves". A parallel whose insert has the switch on names itself in its
 * title, so its facts carry no `insertName`; the parallel's own name stays.
 * Everything else (the insert's own cards, a switch that is off) keeps the
 * insert name, as before.
 *
 * Invented words: insert "Zorbo Special Purple", parallel "Zorbo Special Gold".
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import { buildEbayAspects, type EbayAspectFacts } from "./lib/ebayListing";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const NOW = 1_700_000_000_000;
type T = ReturnType<typeof convexTest>;

async function seed(t: T, opts: { on?: boolean; typeTitle?: string } = {}) {
  return t.run(async (ctx) => {
    const row = (
      level: Doc<"selectorOptions">["level"],
      value: string,
      parentId?: Id<"selectorOptions">,
      metadata?: Doc<"selectorOptions">["metadata"],
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        ...(metadata ? { metadata } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2026", sport);
    const brand = await row("manufacturer", "Leaf", year);
    const set = await row("setName", "Pulse", brand);
    const type = await row("variantType", opts.typeTitle ?? "Inserts", set);
    const insert = await row(
      "insert",
      "Zorbo Special Purple",
      type,
      opts.on ? { parallelsNameThemselves: true } : undefined,
    );
    const gold = await row("parallel", "Zorbo Special Gold", insert);
    const card = (selectorOptionId: Id<"selectorOptions">) =>
      insertTestCard(ctx, {
        selectorOptionId,
        cardNumber: "7",
        cardName: "Card 7",
        platformData: {},
        sortOrder: 0,
        lastUpdated: NOW,
      });
    return { onInsert: await card(insert), onGold: await card(gold) };
  });
}

const factsOf = async (t: T, cardId: Id<"cardChecklist">) => {
  const [one] = await t.query(internal.listingDrainEbay.ebayCardFacts, { cardIds: [cardId] });
  return one.facts;
};

describe("ebayCardFacts — insertName under Parallels name themselves (NEO-619)", () => {
  test("the switch on: a parallel's card has no insertName but keeps its parallel name", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { on: true });
    const facts = await factsOf(t, s.onGold);
    expect(facts.insertName).toBeUndefined();
    expect(facts.parallelName).toBe("Zorbo Special Gold");
  });

  test("the switch on: the insert's own card still has its insertName", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { on: true });
    expect((await factsOf(t, s.onInsert)).insertName).toBe("Zorbo Special Purple");
  });

  test("the switch off: a parallel's card has the insertName, as before", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { on: false });
    const facts = await factsOf(t, s.onGold);
    expect(facts.insertName).toBe("Zorbo Special Purple");
    expect(facts.parallelName).toBe("Zorbo Special Gold");
  });

  test("the switch on under a type with no insert kind: nothing was an insertName, nothing changes", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { on: true, typeTitle: "Promo" });
    expect((await factsOf(t, s.onGold)).insertName).toBeUndefined();
    expect((await factsOf(t, s.onInsert)).insertName).toBeUndefined();
  });
});

describe("ebayCardFacts — the card's traits come from its chips (NEO-693)", () => {
  test("chips, autograph format, variation fields and error note reach the aspects", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { on: false });
    await t.run(async (ctx) => {
      await ctx.db.patch(s.onInsert, {
        attributes: ["AU", "SSP", "FY", "ERR", "unmatched-bsc", "SN25"],
        cardVariation: "Sliding",
        cardError: "wrong birth year",
        features: { autographed: "On Card", isRookie: "true", shortPrint: "SP" },
      });
    });
    const facts = await factsOf(t, s.onInsert);
    expect(facts.attributes).toEqual(["AU", "SSP", "FY", "ERR", "unmatched-bsc", "SN25"]);
    expect(facts.autographed).toBe("On Card");
    expect(facts.cardVariation).toBe("Sliding");
    expect(facts.cardError).toBe("wrong birth year");
    const aspects = buildEbayAspects(facts as EbayAspectFacts);
    expect(aspects.Features).toEqual(["Short Print", "Variation", "First Year", "Error"]);
    expect(aspects.Autographed).toEqual(["Yes"]);
    expect(aspects["Autograph Format"]).toEqual(["On Card"]);
  });

  test("a tag with a chip and a name goes to eBay as its name; one with a chip alone as the chip (NEO-915)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { on: false });
    await t.run(async (ctx) => {
      await ctx.db.patch(s.onInsert, { attributes: ["XYZ"] });
      await ctx.db.patch(s.onGold, { attributes: ["CO"] });
    });
    // Before the mapping the tag is unknown and goes as stored.
    const unknown = buildEbayAspects((await factsOf(t, s.onInsert)) as EbayAspectFacts);
    expect(unknown.Features).toEqual(["XYZ"]);
    await t.run((ctx) =>
      ctx.db.insert("attributeTags", {
        token: "XYZ",
        meaning: { kind: "tag", chip: "CO", name: "Coach" },
        lastUpdated: NOW,
      }),
    );
    const mapped = await factsOf(t, s.onInsert);
    expect(mapped.attributeTags).toEqual([{ token: "XYZ", meaning: { chip: "CO", name: "Coach" } }]);
    // CO is a starting tag with the name Coach: the card stored with CO sends the same word.
    const stored = await factsOf(t, s.onGold);
    expect(buildEbayAspects(mapped as EbayAspectFacts).Features).toEqual(["Coach"]);
    expect(buildEbayAspects(mapped as EbayAspectFacts).Features).toEqual(
      buildEbayAspects(stored as EbayAspectFacts).Features,
    );
    // A chip with no name goes as the chip.
    await t.run(async (ctx) => {
      const row = await ctx.db.query("attributeTags").first();
      await ctx.db.patch(row!._id, { meaning: { kind: "tag", chip: "XY" }, lastUpdated: NOW + 1 });
    });
    const chipOnly = await factsOf(t, s.onInsert);
    expect(buildEbayAspects(chipOnly as EbayAspectFacts).Features).toEqual(["XY"]);
  });

  test("the card's own Card Thickness reaches the facts and the aspect as <n>pt (NEO-773)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { on: false });
    await t.run(async (ctx) => {
      await ctx.db.patch(s.onInsert, { features: { cardThickness: "35" } });
    });
    const facts = await factsOf(t, s.onInsert);
    expect(facts.cardThickness).toBe("35");
    expect(buildEbayAspects(facts as EbayAspectFacts)["Card Thickness"]).toEqual(["35pt"]);
    // A card with none carries no fact and no aspect.
    const none = await factsOf(t, s.onGold);
    expect(none.cardThickness).toBeUndefined();
    expect(buildEbayAspects(none as EbayAspectFacts)["Card Thickness"]).toBeUndefined();
  });

  test("a card with no chips has no Features and is not autographed", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { on: false });
    const facts = await factsOf(t, s.onInsert);
    const aspects = buildEbayAspects(facts as EbayAspectFacts);
    expect(aspects.Features).toBeUndefined();
    expect(aspects.Autographed).toEqual(["No"]);
  });
});

describe("ebayCardFacts — Player/Athlete is the linked players, not the card's name (NEO-742)", () => {
  test("a card whose name is a title text still lists its linked player", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { on: false });
    await t.run(async (ctx) => {
      const card = await ctx.db.get(s.onInsert);
      const sport = (await ctx.db.get(s.onInsert))!.sportId;
      const rose = await ctx.db.insert("players", {
        name: "Pete Rose",
        nameNormalized: "pete rose",
        sportId: sport,
        lastUpdated: NOW,
      });
      await ctx.db.patch(card!._id, {
        cardName: "1963 Topps Pete Rose #537 Graded",
        playerIds: [rose],
        playerLinks: [{ playerId: rose, nameOnCard: "Pete Rose" }],
      });
    });
    const facts = await factsOf(t, s.onInsert);
    expect(facts.playerNames).toEqual(["Pete Rose"]);
    expect(buildEbayAspects(facts as EbayAspectFacts)["Player/Athlete"]).toEqual(["Pete Rose"]);
  });
});
