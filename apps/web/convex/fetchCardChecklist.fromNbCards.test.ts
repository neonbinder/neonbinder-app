/**
 * NEO-779 (D6) — `fetchCardChecklist` with `fromNbCards`: the leaf's OWN cards
 * are the checklist (Set Up link mode). The marketplace's cards pair with them
 * by the rules a checklist pairs by (an NB card already holding the ref, then
 * names first, numbers confirm); every pair carries the NB card's id; NB cards
 * nothing paired arrive as unkept `checklistOnly` rows with theirs; with no
 * marketplace to ask, nothing is written.
 *
 * Header (adapter mocks, seedTree) copied from
 * `fetchCardChecklist.storedChecklist.test.ts`.
 */
import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";

type BscCard = {
  cardNumber: string;
  cardName: string;
  teams?: string[];
  players?: string[];
  platformRef?: string;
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
  subject: "admin_nbcards_779",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_nbcards_779",
  name: "Admin User",
  role: "admin",
};

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

beforeEach(() => {
  mockState.bscCards = [];
  mockState.teamNamesResult = {};
  mockState.teamLookupCalls = [];
  mockState.teamLookupWaitKeys = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

/** sport → year → set → Base (BSC ids, or none) and Insert (no ids). */
async function seedTree(t: T, opts: { baseHasIds: boolean }) {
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
      platformData: { bsc: { b0: "baseball" } },
      platformSlotSeq: { bsc: 1 },
      children: [],
      lastUpdated: Date.now(),
    });
    const yearId = await ctx.db.insert("selectorOptions", {
      level: "year",
      value: "2025",
      platformData: { bsc: { b0: "2025" } },
      platformSlotSeq: { bsc: 1 },
      parentId: sportId,
      children: [],
      lastUpdated: Date.now(),
    });
    await ctx.db.patch(sportId, { children: [yearId] });
    const setId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Donruss",
      platformData: opts.baseHasIds ? { bsc: { b0: "2025-donruss" } } : {},
      ...(opts.baseHasIds ? { platformSlotSeq: { bsc: 1 } } : {}),
      parentId: yearId,
      children: [],
      lastUpdated: Date.now(),
    });
    await ctx.db.patch(yearId, { children: [setId] });
    const baseId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: opts.baseHasIds ? { bsc: { b0: "base" } } : {},
      ...(opts.baseHasIds
        ? {
            platformFacets: { bsc: { b0: "variant" } },
            primaryPlatformId: { bsc: "b0" },
            platformSlotSeq: { bsc: 1 },
          }
        : {}),
      parentId: setId,
      children: [],
      lastUpdated: Date.now(),
    });
    await ctx.db.patch(setId, { children: [baseId] });
    return { setId, baseId };
  });
}


const fetchFor = (t: T, selectorOptionId: SO, extra: Record<string, unknown> = {}) =>
  t.withIdentity(ADMIN_IDENTITY).action(api.selectorOptions.fetchCardChecklist, {
    selectorOptionId,
    fromNbCards: true,
    ...extra,
  });

const candidateRows = (t: T) => t.run((ctx) => ctx.db.query("checklistCandidates").collect());

/** An NB card on the leaf, its printed name carried on `playerLinks` the way the commit writes it. */
async function nbCard(
  t: T,
  leafId: SO,
  opts: { number: string; player: string; bscRef?: string; sort?: number },
) {
  return t.run(async (ctx) => {
    const sport = (await ctx.db.query("selectorOptions").collect()).find((r) => r.level === "sport")!;
    const playerId = await ctx.db.insert("players", {
      name: opts.player,
      nameNormalized: opts.player.toLowerCase(),
      sportId: sport._id,
      lastUpdated: Date.now(),
    });
    return insertTestCard(ctx, {
      selectorOptionId: leafId,
      cardNumber: opts.number,
      cardName: opts.player,
      playerIds: [playerId],
      playerLinks: [{ playerId, nameOnCard: opts.player }],
      platformData: opts.bscRef ? { bsc: { ref: opts.bscRef, src: "b0" } } : {},
      sortOrder: opts.sort ?? 0,
      lastUpdated: Date.now(),
    });
  });
}

const bsc = (cardNumber: string, player: string, platformRef: string): BscCard => ({
  cardNumber,
  cardName: player,
  players: [player],
  teams: ["Cincinnati Reds"],
  platformRef,
});

describe("fetchCardChecklist fromNbCards (NEO-779)", () => {
  test("an NB card that already holds the fetched card's ref pairs by ref, whatever the name and number", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: true });
    const id = await nbCard(t, baseId, { number: "1", player: "Elly De La Cruz", bscRef: "bsc-1" });
    mockState.bscCards = [bsc("OV-9", "E. De La Cruz", "bsc-1")];

    const result = await fetchFor(t, baseId);

    expect(result.success).toBe(true);
    expect(result.sources).toEqual(["bsc", "checklist"]);
    const rows = await candidateRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      bucket: "bscOnly",
      nbCardId: id,
      // The pair carries the NB card's number; a ref pair is no disagreement.
      cardNumber: "1",
      checklistLink: { via: "number" },
    });
    expect(rows[0].sourceNumbers).toBeUndefined();
    expect(rows[0].numberMinted).toBeUndefined();
    expect(rows[0].checklistLink?.checklistNumber).toBeUndefined();
  });

  test("names first: the same player under another number pairs at 0.9 and carries the NB number", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: true });
    const id = await nbCard(t, baseId, { number: "1", player: "Rhett Lowder" });
    mockState.bscCards = [bsc("NNO", "Rhett Lowder", "bsc-77")];

    await fetchFor(t, baseId);

    const rows = await candidateRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      nbCardId: id,
      cardNumber: "1",
      checklistLink: { via: "playerName", confidence: 0.9 },
      sourceNumbers: { bsc: "NNO", checklist: "1" },
    });
    expect(rows[0].numberMinted).toBeUndefined();
    expect(rows[0].checklistConflict).toBeUndefined();
  });

  test("a player with two NB cards stays unmatched: the card has no id, both NB cards are listed", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: true });
    const a = await nbCard(t, baseId, { number: "5", player: "Noelvi Marte" });
    const b = await nbCard(t, baseId, { number: "9", player: "Noelvi Marte", sort: 1 });
    mockState.bscCards = [bsc("77", "Noelvi Marte", "bsc-77")];

    await fetchFor(t, baseId);

    const rows = await candidateRows(t);
    const market = rows.find((c) => c.bucket === "bscOnly");
    expect(market?.nbCardId).toBeUndefined();
    expect(market?.checklistLink).toBeUndefined();
    const setRows = rows.filter((c) => c.bucket === "checklistOnly");
    expect(setRows.map((c) => c.nbCardId).sort()).toEqual([a, b].sort());
  });

  test("NB cards no marketplace card pairs with arrive as checklist-only rows carrying their id, never pre-kept", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: true });
    await nbCard(t, baseId, { number: "1", player: "Elly De La Cruz" });
    const lone = await nbCard(t, baseId, { number: "3", player: "Noelvi Marte", sort: 1 });
    mockState.bscCards = [bsc("1", "Elly De La Cruz", "bsc-1")];

    const result = await fetchFor(t, baseId);

    const rows = await candidateRows(t);
    const onlyNb = rows.find((c) => c.bucket === "checklistOnly");
    expect(onlyNb).toMatchObject({ nbCardId: lone, cardNumber: "3", cardName: "Noelvi Marte" });
    expect(onlyNb?.preKept).toBeUndefined();
    expect(onlyNb?.platformData).toEqual({});
    expect(result.checklistMatch?.checklistOnlyCount).toBe(1);
  });

  test("a marketplace card the set does not have is listed with no NB id", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: true });
    await nbCard(t, baseId, { number: "1", player: "Elly De La Cruz" });
    mockState.bscCards = [bsc("1", "Elly De La Cruz", "bsc-1"), bsc("2", "Rhett Lowder", "bsc-2")];

    await fetchFor(t, baseId);

    const rows = await candidateRows(t);
    expect(rows.find((c) => c.cardNumber === "2")).toMatchObject({ bucket: "bscOnly" });
    expect(rows.find((c) => c.cardNumber === "2")?.nbCardId).toBeUndefined();
    expect(rows.find((c) => c.cardNumber === "1")?.nbCardId).toBeDefined();
  });

  test("the NB cards as the only source: no marketplace is asked and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: false });
    await nbCard(t, baseId, { number: "1", player: "Elly De La Cruz" });
    mockState.bscCards = [bsc("1", "Should Not Be Read", "bsc-1")];

    const result = await fetchFor(t, baseId);

    expect(result.success).toBe(true);
    expect(result.candidateCount).toBe(0);
    expect(result.sources).toEqual([]);
    expect(result.checklist).toBeUndefined();
    expect(await candidateRows(t)).toHaveLength(0);
  });

  test("a leaf with no cards reads its stored checklist as before; the flag changes nothing", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: true });
    mockState.bscCards = [bsc("1", "Elly De La Cruz", "bsc-1")];

    const result = await fetchFor(t, baseId);

    expect(result.sources).toEqual(["bsc"]);
    expect(result.checklist).toBeUndefined();
    const rows = await candidateRows(t);
    expect(rows.map((c) => c.bucket)).toEqual(["bscOnly"]);
    expect(rows[0].nbCardId).toBeUndefined();
  });

  test("without the flag the leaf's cards are not read (the Set Builder's fetch)", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: true });
    await nbCard(t, baseId, { number: "1", player: "Elly De La Cruz" });
    mockState.bscCards = [bsc("1", "Elly De La Cruz", "bsc-1")];

    const result = await t
      .withIdentity(ADMIN_IDENTITY)
      .action(api.selectorOptions.fetchCardChecklist, { selectorOptionId: baseId });

    expect(result.sources).toEqual(["bsc"]);
    expect((await candidateRows(t)).every((c) => c.nbCardId === undefined)).toBe(true);
  });
});
