/**
 * NEO-915 — a tag only the checklist file claims (`claimedChips`) is born as a
 * chip on the new card, so it reads the card-tag vocabulary exactly as a tag in
 * `attributes` does: a dropped tag stays out of the title and description, a
 * named one is out of the title and named in the description. Through the real
 * commit chunk (`insertCardRow`) and the gate's title context
 * (`buildTitleContext`), which both used to look at `attributes` alone.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { buildTitleContext, emptyResolvedNames } from "./listingTitleContext";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    (async (url: string | URL) => {
      throw new Error(`this test file must not reach the network: ${String(url)}`);
    }) as unknown as typeof fetch,
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_claimed_tags_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_claimed_tags_001",
  name: "Admin User",
  role: "admin",
};

type T = ReturnType<typeof convexTest>;

async function seedTree(t: T) {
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
      value: "Test Set",
      platformData: {},
      features: { manufacturer: "Topps", season: "2024" },
      parentId: sportId,
      children: [],
      lastUpdated: Date.now(),
    });
    const leafId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: {},
      features: { manufacturer: "Topps", season: "2024" },
      parentId: setNameId,
      children: [],
      lastUpdated: Date.now(),
    });
    return { sportId, leafId };
  });
}

const commit = (
  t: T,
  sportId: Id<"selectorOptions">,
  leafId: Id<"selectorOptions">,
  cards: Array<{
    cardNumber: string;
    cardName: string;
    claimedChips?: string[];
    attributes?: string[];
  }>,
) =>
  t.withIdentity(ADMIN).action(api.selectorOptions.commitCardChecklist, {
    selectorOptionId: leafId,
    sportId,
    cards: cards.map((c) => ({
      cardNumber: c.cardNumber,
      cardName: c.cardName,
      teams: [] as string[],
      players: [] as string[],
      platformData: {},
      ...(c.claimedChips ? { claimedChips: c.claimedChips } : {}),
      ...(c.attributes ? { attributes: c.attributes } : {}),
    })),
  });

async function rowsByNumber(t: T, leafId: Id<"selectorOptions">): Promise<Map<string, Doc<"cardChecklist">>> {
  const rows = await t.run(async (ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId))
      .collect(),
  );
  return new Map(rows.map((r) => [r.cardNumber, r]));
}

/** The card's own number and name aside, so two cards compare by what the tag did. */
const asCardOne = (text: string | undefined) => text?.replace(/Card 2/g, "Card 1").replace(/#2\b/g, "#1");

async function settle(t: T) {
  await drainScheduled(t);
  await cancelScheduled(t);
}

describe("commitCardChecklist: a claimed tag reads the card-tag vocabulary (NEO-915)", () => {
  test("only claimedChips [HC]: the tag is stored and is in neither the title nor the description", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);

    await commit(t, sportId, leafId, [
      { cardNumber: "1", cardName: "Card 1", claimedChips: ["HC"] },
      { cardNumber: "2", cardName: "Card 2", attributes: ["HC"] },
    ]);

    const rows = await rowsByNumber(t, leafId);
    const claimed = rows.get("1")!;
    expect(claimed.attributes).toEqual(["HC"]);
    // HC is a starting tag: out of listings until an admin names it.
    expect(claimed.listingTitle).not.toMatch(/\bHC\b/);
    expect(claimed.listingDescription).not.toMatch(/\bHC\b/);
    // The same card with the tag in `attributes` reads the same way.
    expect(claimed.listingTitle).toBe(asCardOne(rows.get("2")!.listingTitle));
    await settle(t);
  });

  test("a claimed MAS with a stored row named Mascot reads as it does when the tag comes in attributes", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("attributeTags", {
        token: "MAS",
        meaning: { kind: "named", name: "Mascot" },
        lastUpdated: Date.now(),
      });
    });

    await commit(t, sportId, leafId, [
      { cardNumber: "1", cardName: "Card 1", claimedChips: ["MAS"] },
      { cardNumber: "2", cardName: "Card 2", attributes: ["MAS"] },
    ]);

    const rows = await rowsByNumber(t, leafId);
    const claimed = rows.get("1")!;
    const viaAttributes = rows.get("2")!;
    expect(claimed.attributes).toEqual(["MAS"]);
    expect(claimed.listingDescription).toContain("Mascot (MAS).");
    expect(claimed.listingTitle).not.toMatch(/\bMAS\b/);
    expect(claimed.listingTitle).toBe(asCardOne(viaAttributes.listingTitle));
    expect(claimed.listingDescription).toBe(asCardOne(viaAttributes.listingDescription));
    await settle(t);
  });
});

describe("buildTitleContext asks for the vocabulary when only claimedChips names a tag (NEO-915)", () => {
  const asked: Array<boolean | undefined> = [];
  const runQuery = (async (_ref: unknown, args: { needsTags?: boolean }) => {
    asked.push(args.needsTags);
    return { sportValue: "Baseball", setTeamNames: [], setPlayerNames: [] };
  }) as never;
  const build = (card: { attributes?: string[]; claimedChips?: string[] }) =>
    buildTitleContext({ runQuery }, {
      selectorOptionId: "s" as Id<"selectorOptions">,
      sportId: "p" as Id<"selectorOptions">,
      cards: [{ players: [], ...card }],
      resolved: emptyResolvedNames(),
    });

  beforeEach(() => {
    asked.length = 0;
  });

  test("a claimed tag (or a claimed chip with a tag beside it) needs the tags; code-table chips do not", async () => {
    await build({ claimedChips: ["HC"] });
    await build({ attributes: ["RC"], claimedChips: ["LL", "MAS"] });
    // NEO-915: a card-type chip is a tag too.
    await build({ claimedChips: ["LL", "CL"] });
    expect(asked).toEqual([true, true, true]);
    asked.length = 0;
    // Tokens the claim rule drops, and code-table chips, are no tags: no read.
    await build({ claimedChips: ["RC", "not a tag"] });
    await build({ attributes: ["RC", "AU"] });
    await build({});
    expect(asked).toEqual([false, false, false]);
  });

  // NEO-923 — a name can earn a tag chip (STAD, or TC from the team rows the
  // gate has not read yet), so the vocabulary is read for such a card.
  const buildWithTags = async (card: { cardName: string; players: string[] }) => {
    const tagMap = [{ code: "STAD", label: "Stadium" }];
    const result = await buildTitleContext(
      {
        runQuery: (async (_ref: unknown, args: { needsTags?: boolean }) => {
          asked.push(args.needsTags);
          return {
            sportValue: "Baseball",
            setTeamNames: [],
            setPlayerNames: [],
            ...(args.needsTags ? { attributeTags: tagMap } : {}),
          };
        }) as never,
      },
      {
        selectorOptionId: "s" as Id<"selectorOptions">,
        sportId: "p" as Id<"selectorOptions">,
        cards: [card],
        resolved: emptyResolvedNames(),
      },
    );
    return result;
  };

  test("a stadium-named card with no player reads the vocabulary and the context carries the tag map", async () => {
    const context = await buildWithTags({ cardName: "Haymarket Park", players: [] });
    expect(asked).toEqual([true]);
    expect(context.attributeTags).toEqual([{ code: "STAD", label: "Stadium" }]);
  });

  test("stadium words alone ask for the vocabulary, even beside a printed player", async () => {
    await buildWithTags({ cardName: "Haymarket Park", players: ["Joe Smith"] });
    expect(asked).toEqual([true]);
  });

  test("a card with a real player (and no stadium words) does not read the vocabulary", async () => {
    const context = await buildWithTags({ cardName: "Nolan Ryan Rookie", players: ["Nolan Ryan"] });
    expect(asked).toEqual([false]);
    expect(context.attributeTags).toBeUndefined();
  });

  test("a card whose only player is its own name reads the vocabulary", async () => {
    const context = await buildWithTags({
      cardName: "Kansas City Royals",
      players: ["Kansas City Royals"],
    });
    expect(asked).toEqual([true]);
    expect(context.attributeTags).toEqual([{ code: "STAD", label: "Stadium" }]);
  });

  test("a short-form card name beside a pending long team form reads the vocabulary", async () => {
    // "Hawks" printed with the player "Fukuoka SoftBank Hawks" is born with TC
    // once the team rows say the name is a form of the card's team.
    await buildWithTags({ cardName: "Hawks", players: ["Fukuoka SoftBank Hawks"] });
    expect(asked).toEqual([true]);
  });

  test("a \"Team <place>\" card beside the bare place as a pending player reads the vocabulary", async () => {
    await buildWithTags({ cardName: "Team Italy", players: ["Italy"] });
    expect(asked).toEqual([true]);
  });

  test("a Team Photo or Staff Photo card reads the vocabulary whatever player it prints", async () => {
    await buildWithTags({ cardName: "Team Photo", players: ["Kansas City Royals"] });
    await buildWithTags({ cardName: "Staff Photo", players: ["Royals"] });
    expect(asked).toEqual([true, true]);
  });
});
