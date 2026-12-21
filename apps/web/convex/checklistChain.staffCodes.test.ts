/**
 * NEO-915 - a published checklist whose text ends in staff codes ("Jacoby Dale
 * HC / TA / MGR"), from the pasted text to the stored card: the parser takes the
 * codes off the name, `checkPublishedChecklist` and `startCandidateBatch` (inside
 * `fetchCardChecklist`) carry them, and `commitCardChecklist` stores them in the
 * card's attributes with the clean name. Run twice: the row alone, and the row
 * paired with a marketplace card. The manager career question (MGR) is read off
 * the stored card by `careerGapPairs`, for a card from Edit names, from a
 * checklist row and from a BSC row.
 *
 * Both adapter actions are mocked at the module boundary, as in
 * `fetchCardChecklist.publishedChecklist.test.ts`; nothing here reaches a network.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { careerGapPairs } from "./lib/careerGapPairs";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { parsePublishedChecklist } from "@/lib/testing/checklist-parse-starting-tags";

type BscCard = {
  cardNumber: string;
  cardName: string;
  teams?: string[];
  players?: string[];
  platformRef?: string;
  isVariation?: boolean;
  cardVariation?: string;
};

const mockState = vi.hoisted(() => ({
  bscCards: [] as BscCard[],
  teamNamesResult: {} as Record<string, { rawTeamName: string; teamNames: string[] }>,
  teamLookupCalls: [] as string[][],
  teamLookupWaitKeys: [] as Array<string | undefined>,
}));

vi.mock("./adapters/buysportscards", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./adapters/buysportscards")>();
  const { action, internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  return {
    ...actual,
    fetchBscChecklist: action({
      args: {
        parentFilters: v.record(v.string(), v.string()),
        platformFilters: v.optional(v.record(v.string(), v.array(v.string()))),
        facetFilters: v.optional(v.record(v.string(), v.array(v.string()))),
        sourceFacet: v.optional(v.union(v.literal("setName"), v.literal("variantName"))),
        waitKey: v.optional(v.string()),
      },
      returns: v.object({
        success: v.boolean(),
        cards: v.array(v.any()),
        message: v.optional(v.string()),
        collisions: v.optional(v.array(v.any())),
      }),
      handler: async (): Promise<{ success: boolean; cards: BscCard[] }> => ({
        success: true,
        cards: mockState.bscCards,
      }),
    }),
    fetchBscCardTeamNames: internalAction({
      args: { bscCardIds: v.array(v.string()), waitKey: v.optional(v.string()) },
      returns: v.array(
        v.object({
          bscCardId: v.string(),
          rawTeamName: v.string(),
          teamNames: v.array(v.string()),
          success: v.boolean(),
          skipped: v.optional(v.literal(true)),
        }),
      ),
      handler: async (_ctx, args) => {
        mockState.teamLookupCalls.push(args.bscCardIds);
        mockState.teamLookupWaitKeys.push(args.waitKey);
        return args.bscCardIds.map((bscCardId) => ({
          bscCardId,
          rawTeamName: mockState.teamNamesResult[bscCardId]?.rawTeamName ?? "",
          teamNames: mockState.teamNamesResult[bscCardId]?.teamNames ?? [],
          success: true,
        }));
      },
    }),
  };
});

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
      },
      returns: v.object({
        success: v.boolean(),
        cards: v.array(v.any()),
        message: v.optional(v.string()),
      }),
      handler: async () => ({ success: true, cards: [] }),
    }),
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN_IDENTITY = {
  subject: "admin_staff_chain_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_staff_chain_001",
  name: "Admin User",
  role: "admin",
};

async function seedTree(t: ReturnType<typeof convexTest>): Promise<Id<"selectorOptions">> {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      sportConfig: {
        skuCode: "BB",
        league: "MLB",
        espn: { path: "baseball/mlb", leagueName: "Major League Baseball" },
        wikidata: { sportQid: "Q5369", hallOfFameQid: "Q1194380" },
      },
      platformData: { bsc: { b0: "baseball" }, sportlots: { s0: "BB" } },
      platformSlotSeq: { bsc: 1, sportlots: 1 },
      children: [],
      lastUpdated: Date.now(),
    });
    const yearId = await ctx.db.insert("selectorOptions", {
      level: "year",
      value: "2024",
      platformData: { bsc: { b0: "2024" }, sportlots: { s0: "2024" } },
      platformSlotSeq: { bsc: 1, sportlots: 1 },
      parentId: sportId,
      children: [],
      lastUpdated: Date.now(),
    });
    await ctx.db.patch(sportId, { children: [yearId] });
    const setNameId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "2024 Topps",
      platformData: { bsc: { b0: "2024-topps" } },
      platformSlotSeq: { bsc: 1 },
      parentId: yearId,
      children: [],
      lastUpdated: Date.now(),
    });
    await ctx.db.patch(yearId, { children: [setNameId] });
    const variantTypeId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: { bsc: { b0: "base" } },
      platformFacets: { bsc: { b0: "variant" } },
      primaryPlatformId: { bsc: "b0" },
      platformSlotSeq: { bsc: 1 },
      parentId: setNameId,
      children: [],
      lastUpdated: Date.now(),
    });
    await ctx.db.patch(setNameId, { children: [variantTypeId] });
    return variantTypeId;
  });
}


const CUBS = "Chicago Cubs";

async function seedCubs(t: ReturnType<typeof convexTest>, leafId: Id<"selectorOptions">) {
  await t.run(async (ctx) => {
    const leaf = (await ctx.db.get(leafId))!;
    let sport = leaf;
    while (sport.parentId) sport = (await ctx.db.get(sport.parentId))!;
    await ctx.db.insert("teams", {
      location: "Chicago",
      name: "Cubs",
      nameNormalized: normalizeTeamName(CUBS),
      sportId: sport._id,
      yearsActive: { from: 1876 },
      lastUpdated: Date.now(),
    });
    // The players are known to NB, so the commit links them (a new one waits for the operator).
    for (const name of ["Jacoby Dale", "Pat Smith"]) {
      await ctx.db.insert("players", {
        name,
        nameNormalized: normalizePlayerName(name),
        sportId: sport._id,
        lastUpdated: Date.now(),
      });
    }
  });
}

beforeEach(() => {
  mockState.bscCards = [];
  mockState.teamNamesResult = {};
  mockState.teamLookupCalls = [];
  mockState.teamLookupWaitKeys = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
});

type Row = ReturnType<typeof parsePublishedChecklist>["rows"][number];

/** The row as the client sends it: what the parser read, the server re-checks. */
const wireRow = (row: Row) => ({
  number: row.number,
  players: row.players,
  teams: row.teams,
  ...(row.manager ? { manager: true } : {}),
  ...(row.chips ? { chips: row.chips } : {}),
});

/** Parse, fetch with the checklist, then commit what the dialog hands on, as the client does. */
async function chain(text: string) {
  const parsed = parsePublishedChecklist(text);
  const t = convexTest(schema, modules);
  const leafId = await seedTree(t);
  await seedCubs(t, leafId);
  const asAdmin = t.withIdentity(ADMIN_IDENTITY);
  await asAdmin.action(api.selectorOptions.fetchCardChecklist, {
    selectorOptionId: leafId,
    publishedChecklist: { rows: parsed.rows.map(wireRow) },
  });
  const staged = await t.run((ctx) => ctx.db.query("checklistCandidates").collect());
  const ready = await asAdmin.query(api.checklistCandidates.getReadyCandidates, { selectorOptionId: leafId });
  const sportId = (await t.run(async (ctx) => {
    let node = (await ctx.db.get(leafId))!;
    while (node.parentId) node = (await ctx.db.get(node.parentId))!;
    return node._id;
  })) as Id<"selectorOptions">;
  await asAdmin.action(api.selectorOptions.commitCardChecklist, {
    selectorOptionId: leafId,
    sportId,
    cards: ready.cards.map((c) => ({
      cardNumber: c.cardNumber,
      cardName: c.cardName,
      teams: c.teams ?? [],
      players: c.players ?? [],
      ...(c.attributes ? { attributes: c.attributes } : {}),
      ...(c.isManager ? { isManager: true } : {}),
      ...(c.claimedChips ? { claimedChips: c.claimedChips } : {}),
      ...(c.teamLookup ? { teamLookup: c.teamLookup } : {}),
      platformData: c.platformData,
    })),
  });
  await drainScheduled(t);
  await cancelScheduled(t);
  const stored = await t.run((ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId))
      .collect(),
  );
  return { t, staged, ready, stored, parsed };
}

const careerRole = (card: Doc<"cardChecklist">) =>
  careerGapPairs([card]).map((pair) => pair.role ?? null);

describe("a checklist's staff codes, from the pasted text to the stored card (NEO-915)", () => {
  test("a row alone: the codes are the card's attributes, MGR first, and the name is clean", async () => {
    const { staged, stored, parsed } = await chain(`1 Jacoby Dale HC / TA / MGR - ${CUBS}\n2 Pat Smith - ${CUBS}`);
    expect(parsed.rows[0]).toMatchObject({ players: ["Jacoby Dale"], manager: true, chips: ["HC", "TA"] });

    const candidate = staged.find((r) => r.cardNumber === "1")!;
    expect(candidate.players).toEqual(["Jacoby Dale"]);
    expect(candidate.isManager).toBe(true);
    expect(candidate.chips).toEqual(["HC", "TA"]);

    const card = stored.find((c) => c.cardNumber === "1")!;
    expect(card.attributes).toEqual(["MGR", "HC", "TA"]);
    expect(card.playerLinks?.map((l) => l.nameOnCard)).toEqual(["Jacoby Dale"]);
    expect(card.cardName).toBe("Jacoby Dale");
    // The card beside it, with no codes, holds none.
    expect(stored.find((c) => c.cardNumber === "2")!.attributes ?? []).not.toContain("HC");
  });

  test("a row paired with a marketplace card: the card keeps its name and takes the codes", async () => {
    mockState.bscCards = [
      { cardNumber: "1", cardName: "Jacoby Dale", players: ["Jacoby Dale"], platformRef: "bsc-1" },
    ];
    const { staged, stored } = await chain(`1 Jacoby Dale HC / TA / MGR - ${CUBS}`);
    const candidate = staged.find((r) => r.cardNumber === "1")!;
    // Paired: the card carries the row it was paired with, and is not a checklist-only card.
    expect(candidate.bucket).not.toBe("checklistOnly");
    expect(candidate.checklistLink?.row).toMatchObject({ number: "1", players: ["Jacoby Dale"], manager: true, chips: ["HC", "TA"] });
    expect(candidate.platformData.bsc?.ref).toBe("bsc-1");
    expect(candidate.chips).toEqual(["HC", "TA"]);
    expect(candidate.isManager).toBe(true);

    const card = stored.find((c) => c.cardNumber === "1")!;
    expect(card.platformData.bsc?.ref).toBe("bsc-1");
    expect(card.attributes).toEqual(["MGR", "HC", "TA"]);
    expect(card.playerLinks?.map((l) => l.nameOnCard)).toEqual(["Jacoby Dale"]);
  });

  test("MGR asks the manager career question for the checklist card, and a card without MGR asks the player one", async () => {
    const { stored } = await chain(`1 Jacoby Dale HC / MGR - ${CUBS}\n2 Pat Smith HC - ${CUBS}`);
    const manager = stored.find((c) => c.cardNumber === "1")!;
    const player = stored.find((c) => c.cardNumber === "2")!;
    expect(manager.playerIds).toHaveLength(1);
    expect(manager.teamOnCardIds).toHaveLength(1);
    expect(careerRole(manager)).toEqual(["manager"]);
    expect(careerRole(player)).toEqual([null]);
  });
});
