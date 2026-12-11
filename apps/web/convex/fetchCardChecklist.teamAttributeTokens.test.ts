/**
 * NEO-790 - the fresh sync reads the attribute tokens a BSC per-card team
 * lookup answers (a print run or chip BSC printed only in a card's team value,
 * "Seattle Mariners PR5493", "Mariners LL") onto the candidate, through the
 * same fill the background lane uses (`mergeBscAttributeFill`): fill-empty.
 * Jason: "those attributes should parse from all names ... they are not
 * specific to BSC".
 *
 * Adapter mocking follows `fetchCardChecklist.teamFence.test.ts`.
 */

import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { Id } from "./_generated/dataModel";

type Card = {
  cardNumber: string;
  cardName: string;
  teams?: string[];
  attributes?: string[];
  unnumberedPrintRun?: number;
  platformRef?: string;
  sourceBscSetSlug?: string;
};

const mockState = vi.hoisted(() => ({
  bscCards: [] as Card[],
  /**
   * What BSC's per-card lookup answers, by card ref: the team value, every
   * attribute token the card carries, and the subset read off the team text.
   */
  answerByRef: {} as Record<
    string,
    {
      rawTeamName: string;
      teamNames: string[];
      attributeTokens: string[];
      teamAttributeTokens: string[];
    }
  >,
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
        sourceFacet: v.optional(
          v.union(v.literal("setName"), v.literal("variantName")),
        ),
      },
      returns: v.object({
        success: v.boolean(),
        cards: v.array(v.any()),
        message: v.optional(v.string()),
        collisions: v.optional(v.array(v.any())),
      }),
      handler: async () => ({ success: true, cards: mockState.bscCards }),
    }),
    fetchBscCardTeamNames: internalAction({
      args: { bscCardIds: v.array(v.string()) },
      // NEO-335 shape: one entry per requested id with the lookup's own
      // success flag. A ref absent from `teamsByRef` ANSWERED with no team.
      returns: v.array(
        v.object({
          bscCardId: v.string(),
          rawTeamName: v.string(),
          teamNames: v.array(v.string()),
          success: v.boolean(),
          attributeTokens: v.array(v.string()),
          teamAttributeTokens: v.array(v.string()),
        }),
      ),
      handler: async (_ctx, args) =>
        args.bscCardIds.map((bscCardId) => ({
          bscCardId,
          rawTeamName: mockState.answerByRef[bscCardId]?.rawTeamName ?? "",
          teamNames: mockState.answerByRef[bscCardId]?.teamNames ?? [],
          attributeTokens: mockState.answerByRef[bscCardId]?.attributeTokens ?? [],
          teamAttributeTokens: mockState.answerByRef[bscCardId]?.teamAttributeTokens ?? [],
          success: true,
        })),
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

const ADMIN = {
  subject: "admin_user_333",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_user_333",
  name: "Admin",
  role: "admin",
};

/** A sport → year → setName → variantType chain linked to BSC only. */
async function seedBscOnlySet(
  t: ReturnType<typeof convexTest>,
): Promise<Id<"selectorOptions">> {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      sportConfig: { skuCode: "BB", league: "MLB" },
      platformData: { bsc: { b0: "baseball" }, sportlots: { s0: "BB" } },
      platformSlotSeq: { bsc: 1, sportlots: 1 },
      children: [],
      lastUpdated: Date.now(),
    });
    const yearId = await ctx.db.insert("selectorOptions", {
      level: "year",
      value: "2022",
      platformData: { bsc: { b0: "2022" }, sportlots: { s0: "2022" } },
      platformSlotSeq: { bsc: 1, sportlots: 1 },
      parentId: sportId,
      children: [],
      lastUpdated: Date.now(),
    });
    const setNameId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Topps",
      platformData: { bsc: { b0: "topps" } },
      platformSlotSeq: { bsc: 1 },
      parentId: yearId,
      children: [],
      lastUpdated: Date.now(),
    });
    return await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: { bsc: { b0: "base" } },
      platformFacets: { bsc: { b0: "variant" } },
      parentId: setNameId,
      children: [],
      lastUpdated: Date.now(),
    });
  });
}

function bscCard(n: string, teams?: string[]): Card {
  return {
    cardNumber: n,
    cardName: `BSC Card ${n}`,
    platformRef: `bsc-${n}`,
    sourceBscSetSlug: "topps",
    ...(teams ? { teams } : {}),
  };
}


beforeEach(() => {
  mockState.bscCards = [];
  mockState.answerByRef = {};
});

async function fetchCandidates(cards: Card[]) {
  const t = convexTest(schema, modules);
  const rowId = await seedBscOnlySet(t);
  mockState.bscCards = cards;
  const admin = t.withIdentity(ADMIN);
  const result = await admin.action(api.selectorOptions.fetchCardChecklist, { selectorOptionId: rowId });
  expect(result.success).toBe(true);
  const live = await admin.query(api.checklistCandidates.getReadyCandidates, { selectorOptionId: rowId });
  return new Map(live.cards.map((c) => [c.cardNumber, c]));
}

describe("fetchCardChecklist - the team lookup's attribute tokens reach the candidate (NEO-790)", () => {
  test("a print run and a chip BSC printed only in the team value fill the candidate", async () => {
    mockState.answerByRef = {
      "bsc-1": { rawTeamName: "Seattle Mariners", teamNames: ["Seattle Mariners"], attributeTokens: ["PR5493", "LL"], teamAttributeTokens: ["PR5493", "LL"] },
    };
    const byNumber = await fetchCandidates([bscCard("1")]);
    const card = byNumber.get("1");
    expect(card?.unnumberedPrintRun).toBe(5493);
    expect(card?.attributes).toEqual(["LL"]);
    expect(card?.printRun).toBeUndefined();
    expect(card?.teams).toEqual(["Seattle Mariners"]);
  });

  test("fill-empty: a run the card already has is never overwritten, and BSC's different run stays a raw token", async () => {
    mockState.answerByRef = {
      "bsc-1": { rawTeamName: "Seattle Mariners", teamNames: ["Seattle Mariners"], attributeTokens: ["PR5493", "RC"], teamAttributeTokens: ["PR5493"] },
    };
    const byNumber = await fetchCandidates([
      { ...bscCard("1"), unnumberedPrintRun: 100, attributes: ["RC"] },
    ]);
    const card = byNumber.get("1");
    expect(card?.unnumberedPrintRun).toBe(100);
    // BSC's run disagrees with the card's own, so it is kept as the raw token
    // (the way a disagreeing serial run is kept as SN<n>); RC is not doubled.
    expect(card?.attributes).toEqual(["RC", "PR5493"]);
  });

  test("a card-listing-only token (not in the team text) is not forwarded on the fresh path", async () => {
    mockState.answerByRef = {
      "bsc-1": {
        rawTeamName: "Seattle Mariners",
        teamNames: ["Seattle Mariners"],
        // AU came from the card listing's own attribute list; only PR5493 and LL
        // were read off the team text.
        attributeTokens: ["AU", "PR5493", "LL"],
        teamAttributeTokens: ["PR5493", "LL"],
      },
    };
    const byNumber = await fetchCandidates([bscCard("1")]);
    const card = byNumber.get("1");
    expect(card?.unnumberedPrintRun).toBe(5493);
    expect(card?.attributes).toEqual(["LL"]);
    expect(card?.attributes).not.toContain("AU");
  });

  test("an answer whose only tokens came from the card listing forwards none", async () => {
    mockState.answerByRef = {
      "bsc-1": {
        rawTeamName: "Seattle Mariners",
        teamNames: ["Seattle Mariners"],
        attributeTokens: ["AU"],
        teamAttributeTokens: [],
      },
    };
    const byNumber = await fetchCandidates([bscCard("1")]);
    expect(byNumber.get("1")?.attributes ?? []).toEqual([]);
  });

  test("a card whose answer carries no tokens is untouched", async () => {
    mockState.answerByRef = {
      "bsc-1": { rawTeamName: "Seattle Mariners", teamNames: ["Seattle Mariners"], attributeTokens: [], teamAttributeTokens: [] },
    };
    const byNumber = await fetchCandidates([bscCard("1")]);
    expect(byNumber.get("1")?.unnumberedPrintRun).toBeUndefined();
    expect(byNumber.get("1")?.teams).toEqual(["Seattle Mariners"]);
  });
});
