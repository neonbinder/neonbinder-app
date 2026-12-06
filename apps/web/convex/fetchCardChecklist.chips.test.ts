/**
 * NEO-743 - `fetchCardChecklist` with a publisher checklist whose rows print
 * card-type chips: a card the row paired with carries them as the candidate's
 * `chips`, and its `checklistLink.row` keeps them so an Unlink or a relink puts
 * back the same row; a row no card paired is a checklist-only card carrying
 * them. A row with no chips changes nothing. Harness:
 * `fetchCardChecklist.publishedChecklist.test.ts`.
 */

import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { Id } from "./_generated/dataModel";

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
  subject: "admin_published_743",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_published_743",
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

/** The staged candidate rows, with the fields the live view does not return. */
async function candidates(t: ReturnType<typeof convexTest>) {
  const rows = await t.run((ctx) => ctx.db.query("checklistCandidates").collect());
  return new Map(rows.map((r) => [r.cardNumber, r]));
}

const bsc = (n: string, extra: Partial<BscCard> = {}): BscCard => ({
  cardNumber: n,
  cardName: `Card ${n}`,
  platformRef: `bsc-${n}`,
  ...extra,
});

beforeEach(() => {
  mockState.bscCards = [];
  mockState.teamNamesResult = {};
  mockState.teamLookupCalls = [];
  mockState.teamLookupWaitKeys = [];
});

async function run(
  publishedChecklist?: {
    rows: {
      number: string;
      players: string[];
      teams: string[];
      subset?: string;
      noNumber?: boolean;
      noTeam?: boolean;
      chips?: string[];
    }[];
  },
  extra: { waitKey?: string } = {},
) {
  const t = convexTest(schema, modules);
  const id = await seedTree(t);
  const result = await t
    .withIdentity(ADMIN_IDENTITY)
    .action(api.selectorOptions.fetchCardChecklist, {
      selectorOptionId: id,
      ...(publishedChecklist ? { publishedChecklist } : {}),
      ...extra,
    });
  return { t, id, result };
}

describe("fetchCardChecklist with a publisher checklist: card-type chips (NEO-743)", () => {
  test("a paired card carries the row's chips, and the paired row keeps them", async () => {
    mockState.bscCards = [bsc("1", { players: ["Elly De La Cruz"] }), bsc("2", { players: ["Rhett Lowder"] })];
    const { t, result } = await run({
      rows: [
        { number: "1", players: ["Elly De La Cruz"], teams: ["Cincinnati Reds"], chips: ["LL", "CL"] },
        { number: "2", players: ["Rhett Lowder"], teams: ["Cincinnati Reds"] },
      ],
    });
    expect(result.success).toBe(true);
    const rows = await candidates(t);
    expect(rows.get("1")!.chips).toEqual(["CL", "LL"]);
    expect(rows.get("1")!.checklistLink?.row?.chips).toEqual(["CL", "LL"]);
    // No claim: no key, on the card or on its paired row.
    expect(rows.get("2")).not.toHaveProperty("chips");
    expect(rows.get("2")!.checklistLink?.row).not.toHaveProperty("chips");
  });

  test("a row no card paired is a checklist-only card carrying the chips", async () => {
    const { t } = await run({
      rows: [{ number: "9", players: ["Only On Checklist"], teams: ["Cincinnati Reds"], chips: ["AS"] }],
    });
    const only = [...(await candidates(t)).values()].find((r) => r.bucket === "checklistOnly")!;
    expect(only.chips).toEqual(["AS"]);
  });
});
