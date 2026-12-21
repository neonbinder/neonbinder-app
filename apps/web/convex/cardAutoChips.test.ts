/**
 * NEO-923 — the saved-card side of the auto chips: every writer that can make a
 * saved card a team card (a player cleared, a team set, a name changed) folds
 * the chips its name now earns into its own patch (`autoChipsForPatch`), and the
 * hand-add door gives them at birth. Add-only; a call that sets `attributes`
 * itself keeps what it sent; a title is rebuilt only by the writers that
 * rebuild it anyway. The rule itself: `features/autoCardChips.test.ts`.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { teamRowFields } from "./lib/teamRow";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { insertTestCard } from "../lib/testing/card-row";
import { autoChipsForPatch, newTeamFormsCache, patchNamesAutoChipFacts, withAddedChips } from "./cardAutoChips";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo923_auto_chips", role: "admin" };
type T = ReturnType<typeof convexTest>;

const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
beforeEach(() => {
  vi.stubGlobal("fetch", (async (url: string | URL) => {
    throw new Error(`NEO-923: this test file must not reach the network: ${String(url)}`);
  }) as unknown as typeof fetch);
});
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
  vi.unstubAllGlobals();
});

async function tree(t: T) {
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
      value: "Insert",
      platformData: {},
      features: { season: "2025" },
      parentId: setId,
      children: [],
      lastUpdated: Date.now(),
    });
    const royals = await ctx.db.insert("teams", {
      ...teamRowFields({ location: "Kansas City", name: "Royals" }),
      sportId,
      lastUpdated: Date.now(),
    });
    const yankees = await ctx.db.insert("teams", {
      ...teamRowFields({ location: "New York", name: "Yankees" }),
      sportId,
      lastUpdated: Date.now(),
    });
    const judge = await ctx.db.insert("players", {
      name: "Aaron Judge",
      nameNormalized: "aaron judge",
      sportId,
      lastUpdated: Date.now(),
    });
    return { sportId, setId, leafId, royals, yankees, judge };
  });
}

const add = (t: T, leafId: Id<"selectorOptions">, over: Record<string, unknown> = {}) =>
  t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, {
    selectorOptionId: leafId,
    cardNumber: "7",
    cardName: "Kansas City Royals",
    ...over,
  });
const get = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id)) as Promise<Doc<"cardChecklist">>;

describe("addCustomCard: the chips its name earns at birth", () => {
  test("a card named after its team is born TC even with a typed player the same name; a stadium is born STAD", async () => {
    const t = newT();
    const { leafId, royals } = await tree(t);
    const typed = await add(t, leafId, { teamOnCardIds: [royals], players: ["Kansas City Royals"] });
    expect((await get(t, typed)).attributes).toEqual(["TC"]);
    const stadium = await add(t, leafId, { cardNumber: "8", cardName: "Kauffman Stadium" });
    expect((await get(t, stadium)).attributes).toEqual(["STAD"]);
    expect((await get(t, stadium)).listingDescription).toBeTruthy();
  });

  test("a real player on the card earns neither chip", async () => {
    const t = newT();
    const { leafId, royals, judge } = await tree(t);
    const named = await add(t, leafId, { teamOnCardIds: [royals], playerIds: [judge] });
    const stadium = await add(t, leafId, { cardNumber: "8", cardName: "Kauffman Stadium", playerIds: [judge] });
    expect((await get(t, named)).attributes).toBeUndefined();
    expect((await get(t, stadium)).attributes).toBeUndefined();
  });

  test("a pending player who is not the team: no TC, as before", async () => {
    const t = newT();
    const { leafId, royals } = await tree(t);
    const id = await add(t, leafId, { teamOnCardIds: [royals], players: ["Some Player"] });
    expect((await get(t, id)).attributes).toBeUndefined();
  });
});

describe("updateCard: clearing what held the chip back", () => {
  async function typedCard(t: T) {
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { teamOnCardIds: [fx.royals], players: ["Some Player"] });
    return { ...fx, id };
  }
  const update = (t: T, id: Id<"cardChecklist">, over: Record<string, unknown>) =>
    t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, { id, ...over });

  test("clearing the pending player makes it a team card: TC added, description follows, title does not", async () => {
    const t = newT();
    const { id } = await typedCard(t);
    const before = await get(t, id);
    expect(before.attributes).toBeUndefined();
    await update(t, id, { pendingPlayerNames: [] });
    const after = await get(t, id);
    expect(after.attributes).toEqual(["TC"]);
    expect(after.listingDescription).toContain("Team Card (TC).");
    expect(after.listingTitle).toBe(before.listingTitle);
  });

  test("a write that touches none of name, players or teams adds nothing", async () => {
    const t = newT();
    const { id } = await typedCard(t);
    await update(t, id, { cardVariation: "Kanji" });
    expect((await get(t, id)).attributes).toBeUndefined();
  });

  test("a call that sets attributes itself keeps exactly what it sent", async () => {
    const t = newT();
    const { id } = await typedCard(t);
    await update(t, id, { pendingPlayerNames: [], attributes: ["LL"] });
    expect((await get(t, id)).attributes).toEqual(["LL"]);
  });

  test("a chip already on the card is not repeated, and an existing chip is never removed", async () => {
    const t = newT();
    const { id } = await typedCard(t);
    await t.run((ctx) => ctx.db.patch(id, { attributes: ["tc", "LL"] }));
    await update(t, id, { pendingPlayerNames: [] });
    expect((await get(t, id)).attributes).toEqual(["tc", "LL"]);
  });

  test("a team the name does not say adds no chip; the team the name says adds TC", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { cardNumber: "9", cardName: "Kansas City Royals" });
    expect((await get(t, id)).attributes).toBeUndefined();
    // A different team: the name is not that team's.
    await update(t, id, { teamOnCardIds: [fx.yankees] });
    expect((await get(t, id)).attributes ?? []).toEqual([]);
    // The team the name says.
    await update(t, id, { teamOnCardIds: [fx.royals] });
    expect((await get(t, id)).attributes).toEqual(["TC"]);
  });
});

describe("the tidy name writer", () => {
  test("a name change that leaves only the team's own name pending adds TC, and the rebuilt title carries it", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { teamOnCardIds: [fx.royals], players: ["Some Player"] });
    await t.withIdentity(ADMIN).mutation(api.tidyEditNames.editCardNames, {
      cardId: id,
      text: "Kansas City Royals",
    });
    const after = await get(t, id);
    expect(after.pendingPlayerNames).toEqual(["Kansas City Royals"]);
    expect(after.attributes).toEqual(["TC"]);
    expect(after.listingTitle?.split(" ")).toContain("TC");
    expect(after.listingDescription).toContain("Team Card (TC).");
  });
});

describe("add-only and change detection (adversarial)", () => {
  const update = (t: T, id: Id<"cardChecklist">, over: Record<string, unknown>) =>
    t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, { id, ...over });

  test("an operator-removed TC is not re-added by a write that leaves name, players and teams as they were", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { teamOnCardIds: [fx.royals] });
    expect((await get(t, id)).attributes).toEqual(["TC"]);
    await update(t, id, { attributes: [] });
    expect((await get(t, id)).attributes ?? []).toEqual([]);
    await update(t, id, { cardVariation: "Kanji" });
    await update(t, id, { cardName: "Kansas City Royals", teamOnCardIds: [fx.royals], pendingPlayerNames: [] });
    expect((await get(t, id)).attributes ?? []).toEqual([]);
  });

  test("a patch that carries attributes wins even when the name changes", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { cardName: "Some Card", teamOnCardIds: [fx.royals], players: ["Some Player"] });
    expect((await get(t, id)).attributes).toBeUndefined();
    await update(t, id, { cardName: "Kansas City Royals", pendingPlayerNames: [], attributes: ["LL"] });
    expect((await get(t, id)).attributes).toEqual(["LL"]);
  });

  test("renaming a card into its team's name adds TC, keeping the chips it had", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { cardName: "Some Card", teamOnCardIds: [fx.royals], players: ["Some Player"], attributes: ["LL"] });
    expect((await get(t, id)).attributes).toEqual(["LL"]);
    await update(t, id, { cardName: "Kansas City Royals", pendingPlayerNames: [] });
    expect((await get(t, id)).attributes).toEqual(["LL", "TC"]);
  });

  test("renaming a card into a stadium name adds STAD", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { cardName: "Some Card" });
    await update(t, id, { cardName: "Haymarket Park" });
    expect((await get(t, id)).attributes).toEqual(["STAD"]);
  });

  test("a card with two linked teams is TC when named after the second", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { cardName: "Yankees", teamOnCardIds: [fx.royals, fx.yankees], players: ["Some Player"] });
    expect((await get(t, id)).attributes).toBeUndefined();
    await update(t, id, { pendingPlayerNames: [] });
    expect((await get(t, id)).attributes).toEqual(["TC"]);
  });

  test("a pending team name alone (no team row) is enough once only it changes", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { cardName: "Team Italy" });
    expect((await get(t, id)).attributes).toBeUndefined();
    await update(t, id, { pendingTeamNames: ["Italy"] });
    expect((await get(t, id)).attributes).toEqual(["TC"]);
  });

  test("autoChipsForPatch: a patch with attributes, an unchanged name, or a blank name adds nothing", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { cardName: "Some Card", teamOnCardIds: [fx.royals], players: ["Some Player"] });
    const card = await get(t, id);
    expect(card.attributes).toBeUndefined();
    await t.run(async (ctx) => {
      const cache = newTeamFormsCache();
      expect(await autoChipsForPatch(ctx, card, { cardName: "Kansas City Royals", attributes: [] }, cache)).toBeUndefined();
      expect(await autoChipsForPatch(ctx, card, { cardName: "Some Card" }, cache)).toBeUndefined();
      expect(await autoChipsForPatch(ctx, card, { cardName: "   " }, cache)).toBeUndefined();
      expect(await autoChipsForPatch(ctx, card, { cardName: "Kansas City Royals", pendingPlayerNames: [] }, cache)).toEqual(["TC"]);
    });
  });

  test("a card with a linked player is not tagged when it is renamed to its team", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { cardName: "Some Card", teamOnCardIds: [fx.royals], playerIds: [fx.judge] });
    await update(t, id, { cardName: "Kansas City Royals" });
    expect((await get(t, id)).attributes).toBeUndefined();
  });
});

describe("a team resolved onto a card", () => {
  test("the BSC team answer links the team a card is named after: TC joins the same write", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { cardName: "Kansas City Royals" });
    expect((await get(t, id)).attributes).toBeUndefined();
    await t.mutation(internal.cardChecklist.applyBscTeamResolution, {
      cardChecklistId: id,
      rawTeamName: "Kansas City Royals",
      teamNames: ["Kansas City Royals"],
    });
    const after = await get(t, id);
    expect(after.teamOnCardIds).toEqual([fx.royals]);
    expect(after.attributes).toEqual(["TC"]);
    expect(after.listingDescription).toContain("Team Card (TC).");
  });

  test("a card named after another team gets no chip from it", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { cardName: "New York Yankees" });
    await t.mutation(internal.cardChecklist.applyBscTeamResolution, {
      cardChecklistId: id,
      rawTeamName: "Kansas City Royals",
      teamNames: ["Kansas City Royals"],
    });
    expect((await get(t, id)).attributes).toBeUndefined();
  });
});

describe("the set-level team cascade", () => {
  test("a card that follows the new team and is named after it gets TC; one named otherwise does not", async () => {
    vi.useFakeTimers();
    try {
      const t = newT();
      const fx = await tree(t);
      await t.run(async (ctx) => {
        await ctx.db.patch(fx.setId, { teamIds: [fx.yankees], children: [fx.leafId] });
        await ctx.db.patch(fx.leafId, { teamIds: [fx.yankees] });
      });
      // Born with a typed player, so the shape rule leaves it plain.
      const named = await add(t, fx.leafId, { cardNumber: "1", cardName: "Kansas City Royals", teamOnCardIds: [fx.yankees], players: ["Some Player"] });
      await t.run((ctx) => ctx.db.patch(named, { pendingPlayerNames: undefined }));
      const other = await add(t, fx.leafId, { cardNumber: "2", cardName: "Card 2", teamOnCardIds: [fx.yankees], players: ["Some Player"] });
      await t.withIdentity(ADMIN).mutation(api.selectorOptions.setSelectorOptionTeams, {
        selectorOptionId: fx.setId,
        teamIds: [fx.royals],
      });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect((await get(t, named)).teamOnCardIds).toEqual([fx.royals]);
      expect((await get(t, named)).attributes).toEqual(["TC"]);
      expect((await get(t, other)).teamOnCardIds).toEqual([fx.royals]);
      expect((await get(t, other)).attributes).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("autoChipsForPatch and its helpers", () => {
  test("withAddedChips adds what is missing after what is there, case-insensitively, and is undefined when nothing is missing", () => {
    expect(withAddedChips(undefined, ["TC"])).toEqual(["TC"]);
    expect(withAddedChips(["LL"], ["TC", "STAD"])).toEqual(["LL", "TC", "STAD"]);
    expect(withAddedChips(["tc"], ["TC"])).toBeUndefined();
    expect(withAddedChips(["LL"], [])).toBeUndefined();
  });

  test("patchNamesAutoChipFacts: only a write naming a watched field, and not attributes", () => {
    expect(patchNamesAutoChipFacts({ cardName: "x" })).toBe(true);
    expect(patchNamesAutoChipFacts({ teamOnCardIds: [] })).toBe(true);
    expect(patchNamesAutoChipFacts({ printRun: 5 })).toBe(false);
    expect(patchNamesAutoChipFacts({ cardName: "x", attributes: [] })).toBe(false);
  });

  test("an empty list and no list are the same value; a repeated write changes nothing", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { teamOnCardIds: [fx.royals], players: ["Some Player"] });
    const card = await get(t, id);
    await t.run(async (ctx) => {
      expect(await autoChipsForPatch(ctx, card, { pendingTeamNames: [] }, newTeamFormsCache())).toBeUndefined();
      expect(
        await autoChipsForPatch(ctx, card, { pendingPlayerNames: card.pendingPlayerNames }, newTeamFormsCache()),
      ).toBeUndefined();
      expect(await autoChipsForPatch(ctx, card, { pendingPlayerNames: undefined }, newTeamFormsCache())).toEqual(["TC"]);
    });
  });

  test("a card whose players are in dispute earns nothing", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await add(t, fx.leafId, { teamOnCardIds: [fx.royals], players: ["Some Player"] });
    await t.run((ctx) =>
      ctx.db.patch(id, {
        sourceDisagreements: [
          {
            field: "players",
            values: [
              { value: ["A"], sources: ["bsc"] },
              { value: ["B"], sources: ["sportlots"] },
            ],
          },
        ],
      }),
    );
    const card = await get(t, id);
    await t.run(async (ctx) => {
      expect(await autoChipsForPatch(ctx, card, { pendingPlayerNames: undefined }, newTeamFormsCache())).toBeUndefined();
    });
  });

  test("a team row that is gone is skipped, never thrown on", async () => {
    const t = newT();
    const fx = await tree(t);
    const id = await t.run((ctx) =>
      insertTestCard(ctx, {
        selectorOptionId: fx.leafId,
        cardNumber: "1",
        cardName: "Kansas City Royals",
        platformData: {},
        sortOrder: 1,
        lastUpdated: 1,
      }),
    );
    const card = await get(t, id);
    await t.run(async (ctx) => {
      await ctx.db.delete(fx.royals);
      expect(
        await autoChipsForPatch(ctx, card, { teamOnCardIds: [fx.royals] }, newTeamFormsCache()),
      ).toBeUndefined();
    });
  });
});
