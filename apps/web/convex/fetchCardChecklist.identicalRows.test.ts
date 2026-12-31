/**
 * NEO-1107 (NEO-1026) — a marketplace list that prints a card twice: rows equal
 * in everything but the ref are one row by the time they are paired, so the
 * card is offered once and can pair. Every ref a card already holds is kept.
 *
 * Header (adapter mocks) after `fetchCardChecklist.storedChecklist.test.ts`.
 */
import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { Id } from "./_generated/dataModel";

type MockCard = {
  cardNumber: string;
  cardName: string;
  players?: string[];
  teams?: string[];
  attributes?: string[];
  printRun?: number;
  platformRef?: string;
  sportlotsRef?: string;
};

const mockState = vi.hoisted(() => ({
  bscCards: [] as MockCard[],
  slCards: [] as MockCard[],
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
      }),
      handler: async (): Promise<{ success: boolean; cards: MockCard[] }> => ({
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
        }),
      ),
      handler: async (_ctx, args) =>
        args.bscCardIds.map((bscCardId) => ({
          bscCardId,
          rawTeamName: "",
          teamNames: [],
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
      handler: async () => ({ success: true, cards: mockState.slCards }),
    }),
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN_IDENTITY = {
  subject: "admin_identical_1107",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_identical_1107",
  name: "Admin User",
  role: "admin",
};

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

beforeEach(() => {
  mockState.bscCards = [];
  mockState.slCards = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

/** sport → year → set → Base, with ids on both sides. */
async function seedTree(t: T) {
  return t.run(async (ctx) => {
    const row = async (
      level: "sport" | "year" | "setName" | "variantType",
      value: string,
      ids: { bsc: string; sl?: string },
      parentId?: SO,
      extra: Record<string, unknown> = {},
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        platformData: {
          bsc: { b0: ids.bsc },
          ...(ids.sl ? { sportlots: { s0: ids.sl } } : {}),
        },
        platformSlotSeq: { bsc: 1, ...(ids.sl ? { sportlots: 1 } : {}) },
        ...(parentId ? { parentId } : {}),
        children: [],
        lastUpdated: Date.now(),
        ...extra,
      });
    const sportId = await row("sport", "Baseball", { bsc: "baseball", sl: "BB" }, undefined, {
      sportConfig: { skuCode: "BB", league: "MLB" },
    });
    const yearId = await row("year", "2025", { bsc: "2025", sl: "2025" }, sportId);
    const setId = await row("setName", "Synthetic Set", { bsc: "2025-synthetic" }, yearId);
    const baseId = await row("variantType", "Base", { bsc: "base", sl: "1234" }, setId, {
      platformFacets: { bsc: { b0: "variant" } },
      primaryPlatformId: { bsc: "b0" },
    });
    await ctx.db.patch(sportId, { children: [yearId] });
    await ctx.db.patch(yearId, { children: [setId] });
    await ctx.db.patch(setId, { children: [baseId] });
    return { sportId, baseId };
  });
}

const fetchFor = (t: T, selectorOptionId: SO, extra: Record<string, unknown> = {}) =>
  t.withIdentity(ADMIN_IDENTITY).action(api.selectorOptions.fetchCardChecklist, {
    selectorOptionId,
    ...extra,
  });

const candidates = (t: T) => t.run((ctx) => ctx.db.query("checklistCandidates").collect());

const bsc = (number: string, player: string, ref: string, extra: Partial<MockCard> = {}) => ({
  cardNumber: number,
  cardName: player,
  players: [player],
  platformRef: ref,
  ...extra,
});

const NAMES = ["Ann Example", "Bob Sample", "Cy Fixture", "Dee Mockman"];
/** Every card listed twice, the two rows differing only in the ref. */
const DOUBLED = NAMES.flatMap((name, i) => [
  bsc(String(i + 1), name, `bsc-${i + 1}-z`),
  bsc(String(i + 1), name, `bsc-${i + 1}-a`),
]);

const collapsedLogs = () =>
  vi
    .mocked(console.log)
    .mock.calls.map((c) => String(c[0]))
    .filter((line) => line.includes("identical_rows_collapsed"));

describe("fetchCardChecklist: a doubled marketplace list (NEO-1026)", () => {
  test("N doubled cards give N candidates, and each pairs with the checklist", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t);
    mockState.bscCards = DOUBLED;

    const result = await fetchFor(t, baseId, {
      publishedChecklist: {
        rows: NAMES.map((name, i) => ({ number: String(i + 1), players: [name], teams: [] })),
      },
    });

    expect(result.success).toBe(true);
    const rows = await candidates(t);
    expect(rows).toHaveLength(NAMES.length);
    for (const row of rows) {
      // The lowest ref, and the checklist row paired with it.
      expect(row.platformData.bsc?.ref).toBe(`bsc-${row.cardNumber}-a`);
      expect(row.checklistLink).toBeDefined();
    }
    expect(result.checklistMatch?.checklistOnlyCount ?? 0).toBe(0);
    // A count and nothing else.
    expect(collapsedLogs()).toEqual([
      JSON.stringify({ msg: "identical_rows_collapsed", count: NAMES.length }),
    ]);
  });

  test("the ref a card already holds is the one kept", async () => {
    const t = convexTest(schema, modules);
    const { sportId, baseId } = await seedTree(t);
    await t.withIdentity(ADMIN_IDENTITY).action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: baseId,
      sportId,
      cards: [
        {
          cardNumber: "1",
          cardName: "Ann Example",
          platformData: { bsc: { ref: "bsc-1-z" } },
        },
      ],
    });
    mockState.bscCards = DOUBLED.slice(0, 2);

    await fetchFor(t, baseId);

    const rows = await candidates(t);
    expect(rows.map((r) => r.platformData.bsc?.ref)).toEqual(["bsc-1-z"]);
  });

  test("one differing field means two rows", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t);
    mockState.bscCards = [
      bsc("1", "Ann Example", "bsc-1"),
      bsc("1", "Ann Example", "bsc-2", { attributes: ["SP"] }),
      bsc("2", "Bob Sample", "bsc-3", { printRun: 10 }),
      bsc("2", "Bob Sample", "bsc-4", { printRun: 25 }),
    ];

    await fetchFor(t, baseId);

    expect(await candidates(t)).toHaveLength(4);
    expect(collapsedLogs()).toEqual([]);
  });

  test("two cards with no number that read the same stay two", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t);
    mockState.bscCards = [
      bsc("NNO", "Ann Example", "bsc-1"),
      bsc("NNO", "Ann Example", "bsc-2"),
    ];

    await fetchFor(t, baseId);

    expect(await candidates(t)).toHaveLength(2);
  });

  test("the SportLots side collapses by the same rule", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t);
    mockState.slCards = [
      bsc("1", "Ann Example", "#1 Ann Example", { sportlotsRef: "1" }),
      bsc("1", "Ann Example", "#1  Ann Example", { sportlotsRef: "1" }),
    ];

    await fetchFor(t, baseId);

    expect(await candidates(t)).toHaveLength(1);
  });
});
