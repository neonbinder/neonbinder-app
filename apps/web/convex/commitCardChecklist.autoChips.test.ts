/**
 * NEO-923 — a NEW card born through the real commit chunk gets the chips its
 * name earns (`autoCardChips`): TC for a card named after its team (even when
 * the team was typed as a player), STAD for a stadium. The shape rule of
 * NEO-743 is unchanged: a team and no player is still TC. Harness:
 * `commitCardChecklist.chips.test.ts`.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";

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

const ADMIN_IDENTITY = {
  subject: "admin_autochips_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_autochips_001",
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

function card(cardNumber: string, cardName: string, over: { teams?: string[]; players?: string[] } = {}) {
  return {
    cardNumber,
    cardName,
    teams: over.teams ?? ([] as string[]),
    players: over.players ?? ([] as string[]),
    platformData: {},
  };
}

async function rowsByNumber(t: T, leafId: Id<"selectorOptions">): Promise<Map<string, Doc<"cardChecklist">>> {
  const rows = await t.run(async (ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId))
      .collect(),
  );
  return new Map(rows.map((r) => [r.cardNumber, r]));
}

describe("commitCardChecklist: the chips a new card's name earns (NEO-923)", () => {
  test("a stadium is born STAD; a stadium with a player named is not", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);
    await t.withIdentity(ADMIN_IDENTITY).action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: leafId,
      sportId,
      cards: [
        card("1", "Haymarket Park"),
        card("2", "Estadio Francisco Villa"),
        card("3", "Haymarket Park", { players: ["Some Player"] }),
        card("4", "Some Player"),
      ],
    });
    const rows = await rowsByNumber(t, leafId);
    expect(rows.get("1")!.attributes).toEqual(["STAD"]);
    expect(rows.get("2")!.attributes).toEqual(["STAD"]);
    expect(rows.get("3")!.attributes ?? []).toEqual([]);
    expect(rows.get("4")!.attributes ?? []).toEqual([]);
    // The chip reads through the Tags list, so it is in the title the card is born with.
    expect(rows.get("1")!.listingTitle).toBeTruthy();
    await drainScheduled(t);
    await cancelScheduled(t);
  });

  test("a card named after its team is born TC, with the team typed as its player too", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);
    await t.withIdentity(ADMIN_IDENTITY).action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: leafId,
      sportId,
      cards: [
        card("1", "Chicago Cubs", { teams: ["Chicago Cubs"] }),
        card("2", "Chicago Cubs", { teams: ["Chicago Cubs"], players: ["Chicago Cubs"] }),
        card("3", "Chicago Cubs", { teams: ["Chicago Cubs"], players: ["Some Player"] }),
      ],
    });
    const rows = await rowsByNumber(t, leafId);
    expect(rows.get("1")!.attributes).toEqual(["TC"]);
    expect(rows.get("2")!.attributes).toEqual(["TC"]);
    expect(rows.get("2")!.listingDescription).toContain("Team Card (TC).");
    // A real player on the card: not a team card, whatever its name says.
    expect(rows.get("3")!.attributes ?? []).toEqual([]);
    await drainScheduled(t);
    await cancelScheduled(t);
  });
});
