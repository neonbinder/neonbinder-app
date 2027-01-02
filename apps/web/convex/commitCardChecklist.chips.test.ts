/**
 * NEO-743 — what `commitCardChecklist` does with a checklist's card-type chip
 * claims (`claimedChips`) and with a card born with a team and no player,
 * through the real commit chunk (a hand-kept validator copy that misses
 * `claimedChips` refuses here).
 *
 *  - A claimed chip is born as the chip, on a NEW card only; an unknown token
 *    is dropped (the client is not trusted); a card with no claim is born
 *    exactly as before.
 *  - A new card with a team and no player is born with TC; one with a player
 *    is not.
 *  - A card that already exists is never touched by either.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { Doc, Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { teamRowFields } from "./lib/teamRow";
import { CARD_TYPE_CHIP_TOKENS, MAX_CLAIMED_CHIPS } from "./lib/cardAttributes";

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
  subject: "admin_chips_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_chips_001",
  name: "Admin User",
  role: "admin",
};

type T = ReturnType<typeof convexTest>;

async function seedTree(t: T): Promise<{ sportId: Id<"selectorOptions">; leafId: Id<"selectorOptions"> }> {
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

function card(opts: {
  cardNumber: string;
  bscRef?: string;
  teams?: string[];
  players?: string[];
  claimedChips?: string[];
  isManager?: boolean;
  attributes?: string[];
  applyFields?: string[];
  baseVersion?: number;
  checklistConflict?: {
    players?: { marketplace: string[]; checklist: string[] };
    teams?: { marketplace: string[]; checklist: string[] };
  };
}) {
  return {
    cardNumber: opts.cardNumber,
    cardName: `Card ${opts.cardNumber}`,
    teams: opts.teams ?? ([] as string[]),
    players: opts.players ?? ([] as string[]),
    platformData: opts.bscRef !== undefined ? { bsc: { ref: opts.bscRef } } : {},
    ...(opts.claimedChips ? { claimedChips: opts.claimedChips } : {}),
    ...(opts.isManager ? { isManager: true } : {}),
    ...(opts.attributes ? { attributes: opts.attributes } : {}),
    ...(opts.applyFields ? { applyFields: opts.applyFields } : {}),
    ...(opts.baseVersion !== undefined ? { baseVersion: opts.baseVersion } : {}),
    ...(opts.checklistConflict ? { checklistConflict: opts.checklistConflict } : {}),
  };
}

const commit = (
  t: T,
  sportId: Id<"selectorOptions">,
  leafId: Id<"selectorOptions">,
  cards: ReturnType<typeof card>[],
) =>
  t.withIdentity(ADMIN_IDENTITY).action(api.selectorOptions.commitCardChecklist, {
    selectorOptionId: leafId,
    sportId,
    cards,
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

async function settle(t: T) {
  await drainScheduled(t);
  await cancelScheduled(t);
}

describe("commitCardChecklist: a checklist's card-type chip claims", () => {
  test("a new card is born with the chips the checklist claims, beside MGR, in catalogue order", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);

    await commit(t, sportId, leafId, [
      card({ cardNumber: "1", claimedChips: ["LL"] }),
      card({ cardNumber: "2", claimedChips: ["CL", "1ST"], isManager: true }),
      card({ cardNumber: "3", claimedChips: ["AS"], attributes: ["RC"] }),
      card({ cardNumber: "4" }),
    ]);

    const rows = await rowsByNumber(t, leafId);
    expect(rows.get("1")!.attributes).toEqual(["LL"]);
    expect(rows.get("2")!.attributes).toEqual(["MGR", "CL", "1ST"]);
    expect(rows.get("3")!.attributes).toEqual(["RC", "AS"]);
    // No claim: the row carries no chips, as before.
    expect(rows.get("4")!.attributes ?? []).toEqual([]);
    await settle(t);
  });

  test("a claimed chip is trimmed, upper-cased and held to the card-type chips and the tags a name's end can hold, each once", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);

    await commit(t, sportId, leafId, [
      card({ cardNumber: "1", claimedChips: [" ll ", "LL", "SSP", "NUM", "n0nsense", " hc ", "HC"] }),
    ]);

    // Card-type chips first, then the tags (NEO-915), a printed code letter
    // among them (NEO-1109); a code a name never prints is not a claim.
    expect((await rowsByNumber(t, leafId)).get("1")!.attributes).toEqual(["LL", "SSP", "HC"]);
    await settle(t);
  });

  test("a list longer than the limit is refused, and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);

    await expect(
      commit(t, sportId, leafId, [
        card({ cardNumber: "1", claimedChips: Array.from({ length: 41 }, () => "LL") }),
      ]),
    ).rejects.toThrow(/claims 41 tags; the limit is 40/);
    expect((await rowsByNumber(t, leafId)).size).toBe(0);
    await settle(t);
  });

  test("exactly the limit of distinct claims is stored, and one more is refused with nothing written (NEO-915)", async () => {
    const claims = (n: number) =>
      [...CARD_TYPE_CHIP_TOKENS, ...Array.from({ length: n }, (_, i) => `T${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`)].slice(0, n);
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);

    await commit(t, sportId, leafId, [card({ cardNumber: "1", claimedChips: claims(MAX_CLAIMED_CHIPS) })]);
    expect((await rowsByNumber(t, leafId)).get("1")!.attributes).toHaveLength(MAX_CLAIMED_CHIPS);

    await expect(
      commit(t, sportId, leafId, [card({ cardNumber: "2", claimedChips: claims(MAX_CLAIMED_CHIPS + 1) })]),
    ).rejects.toThrow(new RegExp(`claims ${MAX_CLAIMED_CHIPS + 1} tags; the limit is ${MAX_CLAIMED_CHIPS}`));
    expect((await rowsByNumber(t, leafId)).has("2")).toBe(false);
    await settle(t);
  });

  test("an existing card is untouched by a later checklist's claims, even when its fields are applied", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);
    await commit(t, sportId, leafId, [card({ cardNumber: "1", bscRef: "B1" })]);
    const before = (await rowsByNumber(t, leafId)).get("1")!;

    await commit(t, sportId, leafId, [
      card({
        cardNumber: "1",
        bscRef: "B1",
        claimedChips: ["LL", "CL"],
        teams: ["Cubs"],
        applyFields: ["cardName"],
        baseVersion: before.lastUpdated,
      }),
    ]);

    const after = (await rowsByNumber(t, leafId)).get("1")!;
    expect(after._id).toBe(before._id);
    expect(after.attributes ?? []).toEqual([]);
    await settle(t);
  });
});

describe("commitCardChecklist: a new card with a team and no player is born a team card", () => {
  test("a team-only card is born with TC; a card with a player, or with no team, is not", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);

    await commit(t, sportId, leafId, [
      card({ cardNumber: "1", teams: ["Chicago Cubs"] }),
      card({ cardNumber: "2", teams: ["Chicago Cubs"], players: ["Some Player"] }),
      card({ cardNumber: "3" }),
      card({ cardNumber: "4", teams: ["Chicago Cubs"], claimedChips: ["CL"] }),
    ]);

    const rows = await rowsByNumber(t, leafId);
    expect(rows.get("1")!.attributes).toEqual(["TC"]);
    expect(rows.get("2")!.attributes ?? []).toEqual([]);
    expect(rows.get("3")!.attributes ?? []).toEqual([]);
    expect(rows.get("4")!.attributes).toEqual(["TC", "CL"]);
    await settle(t);
  });

  test("TC is the chip of its tag: it is in the title the card is born with, and an existing team-only card is not given it", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("cardChecklist", {
        selectorOptionId: leafId,
        sportId,
        cardNumber: "9",
        cardName: "Card 9",
        pendingTeamNames: ["Chicago Cubs"],
        platformData: {},
        listingTitle: "Existing",
        listingDescription: "Existing",
        sortOrder: 0,
        lastUpdated: 1,
      });
    });

    await commit(t, sportId, leafId, [card({ cardNumber: "1", teams: ["Chicago Cubs"] })]);

    const rows = await rowsByNumber(t, leafId);
    expect(rows.get("1")!.attributes).toEqual(["TC"]);
    // NEO-915: the born chip reads through the Tags list, so it is in the title.
    expect(rows.get("1")!.listingTitle).toMatch(/\bTC$/);
    expect(rows.get("1")!.listingDescription).toContain("Team Card (TC).");
    expect(rows.get("9")!.attributes ?? []).toEqual([]);
    await settle(t);
  });
});

describe("commitCardChecklist: a card whose players are in dispute is not born a team card (NEO-915)", () => {
  const noTc = (row: Doc<"cardChecklist">) => {
    expect(row.attributes ?? []).not.toContain("TC");
    expect(row.listingTitle).not.toMatch(/\bTC\b/);
    expect(row.listingDescription).not.toContain("Team Card (TC)");
  };

  test("players disputed against the publisher's checklist: no TC at birth, and none once the operator settles the player", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("players", {
        name: "Pete Rose",
        nameNormalized: "pete rose",
        sportId,
        lastUpdated: 1,
      });
    });

    await commit(t, sportId, leafId, [
      card({
        cardNumber: "1",
        bscRef: "B1",
        teams: ["Cincinnati Reds"],
        checklistConflict: { players: { marketplace: ["Pete Rose"], checklist: ["Johnny Bench"] } },
      }),
    ]);

    const born = (await rowsByNumber(t, leafId)).get("1")!;
    expect(born.sourceDisagreements?.map((e) => e.field)).toEqual(["players"]);
    expect(born.playerIds ?? []).toEqual([]);
    expect(born.pendingPlayerNames ?? []).toEqual([]);
    noTc(born);

    await t.withIdentity(ADMIN_IDENTITY).mutation(api.tidyCards.pickSourceValue, {
      cardId: born._id,
      field: "players",
      value: ["Pete Rose"],
    });
    const settled = (await rowsByNumber(t, leafId)).get("1")!;
    expect(settled.playerIds?.length ?? 0).toBe(1);
    expect(settled.sourceDisagreements).toBeUndefined();
    noTc(settled);
    await settle(t);
  });

  test("a real team card (no source names a player) is still born with TC", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);
    await commit(t, sportId, leafId, [card({ cardNumber: "1", bscRef: "B1", teams: ["Cincinnati Reds"] })]);
    const born = (await rowsByNumber(t, leafId)).get("1")!;
    expect(born.sourceDisagreements).toBeUndefined();
    expect(born.attributes).toEqual(["TC"]);
    expect(born.listingTitle).toMatch(/\bTC$/);
    await settle(t);
  });

  test("only the teams in dispute (no player named): the team is held, so no TC, as before", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);
    await commit(t, sportId, leafId, [
      card({
        cardNumber: "1",
        bscRef: "B1",
        checklistConflict: { teams: { marketplace: ["Cincinnati Reds"], checklist: ["Chicago Cubs"] } },
      }),
    ]);
    const born = (await rowsByNumber(t, leafId)).get("1")!;
    expect(born.sourceDisagreements?.map((e) => e.field)).toEqual(["teams"]);
    noTc(born);
    await settle(t);
  });
});
