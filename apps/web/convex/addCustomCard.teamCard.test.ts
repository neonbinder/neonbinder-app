/**
 * NEO-743 - a hand-added card (`addCustomCard`) with a team and no player is
 * born with the TC chip: a linked team or a typed team name counts as a team, a
 * linked player or a typed player name counts as a player. Any other card is
 * born as it was. Harness: `addCustomCard.typedName.test.ts`.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { teamRowFields } from "./lib/teamRow";
import { cancelScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo743_team_card", role: "admin" };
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
    return { sportId, leafId, yankees, judge };
  });
}

const add = (t: T, leafId: Id<"selectorOptions">, over: Record<string, unknown> = {}) =>
  t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, {
    selectorOptionId: leafId,
    cardNumber: "FS-3",
    cardName: "Checklist",
    ...over,
  });

describe("addCustomCard: the TC chip (NEO-743)", () => {
  const chips = async (t: T, id: Id<"cardChecklist">) => (await t.run((ctx) => ctx.db.get(id)))!.attributes;

  test("a card with a linked team and no player is born TC", async () => {
    const t = newT();
    const { leafId, yankees } = await tree(t);
    expect(await chips(t, await add(t, leafId, { teamOnCardIds: [yankees] }))).toEqual(["TC"]);
  });

  test("a typed team name counts as a team", async () => {
    const t = newT();
    const { leafId } = await tree(t);
    expect(await chips(t, await add(t, leafId, { teams: ["New York Yankees"] }))).toEqual(["TC"]);
  });

  test("TC comes after the chips the form sent", async () => {
    const t = newT();
    const { leafId, yankees } = await tree(t);
    expect(await chips(t, await add(t, leafId, { teamOnCardIds: [yankees], attributes: ["SP"] }))).toEqual([
      "SP",
      "TC",
    ]);
  });

  test("a linked player, or a typed player name, makes it no team card", async () => {
    const t = newT();
    const { leafId, yankees, judge } = await tree(t);
    const linked = await add(t, leafId, { cardNumber: "1", playerIds: [judge], teamOnCardIds: [yankees] });
    const typed = await add(t, leafId, { cardNumber: "2", players: ["Aaron Judge"], teamOnCardIds: [yankees] });
    expect(await chips(t, linked)).toBeUndefined();
    expect(await chips(t, typed)).toBeUndefined();
  });

  test("a card with no team is born as it was, with no chips", async () => {
    const t = newT();
    const { leafId, judge } = await tree(t);
    expect(await chips(t, await add(t, leafId, { cardNumber: "1" }))).toBeUndefined();
    expect(await chips(t, await add(t, leafId, { cardNumber: "2", playerIds: [judge] }))).toBeUndefined();
  });

  test("a team card's stored title carries TC as its chip and its description names it, never as an attribute", async () => {
    const t = newT();
    const { leafId, yankees } = await tree(t);
    const id = await add(t, leafId, { teamOnCardIds: [yankees] });
    const stored = (await t.run((ctx) => ctx.db.get(id)))!;
    expect(stored.listingTitle?.split(" ")).toContain("TC");
    expect(stored.listingDescription).toContain("Team Card (TC).");
    expect(stored.listingDescription).not.toContain("Attribute: TC");
  });
});
