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
        cacheSetId: v.optional(v.id("selectorOptions")),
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
        cacheSetId: v.optional(v.id("selectorOptions")),
        waitKey: v.optional(v.string()),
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
async function seedTree(
  t: T,
  opts: { baseHasIds: boolean; /** The set's Set Up run: latched linking (default), a plain build run, or none. */ run?: "linking" | "build" | "none" },
) {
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
    // NEO-779 (S1, P-A): the server honours `fromNbCards` only under a run latched `linking`.
    if ((opts.run ?? "linking") !== "none") {
      await ctx.db.insert("setUpRuns", {
        setId,
        startedByUserId: "admin_nbcards_779",
        startedAt: Date.now(),
        lastActivityAt: Date.now(),
        ...((opts.run ?? "linking") === "linking" ? { linking: true as const } : {}),
      });
    }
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

  test.each([["a brand-new build run", "build"], ["no run at all", "none"]] as const)(
    "the flag is a request: %s never reads the leaf's cards (its stored checklist is used)",
    async (_label, run) => {
      const t = convexTest(schema, modules);
      const { baseId } = await seedTree(t, { baseHasIds: true, run });
      await nbCard(t, baseId, { number: "1", player: "Elly De La Cruz" });
      mockState.bscCards = [bsc("1", "Elly De La Cruz", "bsc-1")];

      const result = await fetchFor(t, baseId);

      expect(result.sources).toEqual(["bsc"]);
      expect(result.checklist).toBeUndefined();
      const rows = await candidateRows(t);
      expect(rows.map((c) => c.bucket)).toEqual(["bscOnly"]);
      expect(rows.every((c) => c.nbCardId === undefined)).toBe(true);
    },
  );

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

/*
 * NEO-779 adversarial pass — the ref pre-pass and names-first against the
 * shapes the cases above leave out (rule 7: names first, ties left unmatched).
 */
describe("fetchCardChecklist fromNbCards — adversarial (NEO-779)", () => {
  test("an NB card numbered NNO pairs by name with a numbered card and keeps NNO; the note names both", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: true });
    const id = await nbCard(t, baseId, { number: "NNO", player: "Rhett Lowder" });
    mockState.bscCards = [bsc("12", "Rhett Lowder", "bsc-12")];

    await fetchFor(t, baseId);

    const rows = await candidateRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ nbCardId: id, cardNumber: "NNO" });
    expect(rows[0].numberMinted).toBeUndefined();
    expect(rows[0].sourceNumbers?.bsc).toBe("12");
  });

  test("a ref pair takes its NB card out of names-first: a same-named card with another ref gets no id", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: true });
    const id = await nbCard(t, baseId, { number: "1", player: "Elly De La Cruz", bscRef: "bsc-1" });
    mockState.bscCards = [bsc("1", "Someone Else", "bsc-1"), bsc("1", "Elly De La Cruz", "bsc-9")];

    await fetchFor(t, baseId);

    const rows = await candidateRows(t);
    expect(rows.find((c) => c.platformData?.bsc?.ref === "bsc-1")?.nbCardId).toBe(id);
    expect(rows.find((c) => c.platformData?.bsc?.ref === "bsc-9")?.nbCardId).toBeUndefined();
  });

  test("a player with two NB cards: the one already holding the fetched ref pairs by ref, the other stays listed", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: true });
    const linked = await nbCard(t, baseId, { number: "5", player: "Noelvi Marte", bscRef: "bsc-5" });
    const other = await nbCard(t, baseId, { number: "9", player: "Noelvi Marte", sort: 1 });
    mockState.bscCards = [bsc("5", "Noelvi Marte", "bsc-5")];

    await fetchFor(t, baseId);

    const rows = await candidateRows(t);
    expect(rows.find((c) => c.bucket === "bscOnly")?.nbCardId).toBe(linked);
    expect(rows.filter((c) => c.bucket === "checklistOnly").map((c) => c.nbCardId)).toEqual([other]);
  });

  test("two marketplace cards for one NB player are a tie: neither takes the NB card's id", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: true });
    const id = await nbCard(t, baseId, { number: "3", player: "Matt McLain" });
    mockState.bscCards = [bsc("3", "Matt McLain", "bsc-3a"), bsc("30", "Matt McLain", "bsc-3b")];

    await fetchFor(t, baseId);

    const rows = await candidateRows(t);
    const market = rows.filter((c) => c.bucket === "bscOnly");
    // A number may confirm one of them; it never gives the NB card to both.
    expect(market.filter((c) => c.nbCardId === id).length).toBeLessThanOrEqual(1);
  });

  test("two NB cards holding one ref (bad data) are no identity: the ref pre-pass pairs neither by ref", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: true });
    await nbCard(t, baseId, { number: "1", player: "Spencer Steer", bscRef: "bsc-dup" });
    await nbCard(t, baseId, { number: "2", player: "Tyler Stephenson", bscRef: "bsc-dup", sort: 1 });
    mockState.bscCards = [bsc("77", "Nobody Here", "bsc-dup")];

    await fetchFor(t, baseId);

    const market = (await candidateRows(t)).find((c) => c.bucket === "bscOnly");
    expect(market?.nbCardId).toBeUndefined();
  });

  test("an NB card linked on BSC to a ref the fetch no longer returns is not name-paired to a different BSC card", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: true });
    await nbCard(t, baseId, { number: "1", player: "Elly De La Cruz", bscRef: "bsc-original" });
    mockState.bscCards = [bsc("1", "Elly De La Cruz", "bsc-other")];

    await fetchFor(t, baseId);

    // Paired, the commit's per-side merge replaces bsc-original with bsc-other
    // (see commitCardChecklist.nbCardId.test.ts, "already holds a BSC ref").
    const market = (await candidateRows(t)).find((c) => c.bucket === "bscOnly");
    expect(market?.nbCardId).toBeUndefined();
  });

  // NEO-779 (P-B) — a stem link would hand one NB card to two marketplace cards.
  test("NB 38 against BSC 38a and 38b: neither takes the NB card; it is listed on its own; the commit refuses nothing", async () => {
    const t = convexTest(schema, modules);
    const { baseId } = await seedTree(t, { baseHasIds: true });
    const id = await nbCard(t, baseId, { number: "38", player: "Pete Alonso" });
    mockState.bscCards = [bsc("38a", "Pete Alonso", "bsc-a"), bsc("38b", "Pete Alonso", "bsc-b")];
    const warn = vi.spyOn(console, "warn");

    await fetchFor(t, baseId);

    const rows = await candidateRows(t);
    const market = rows.filter((c) => c.bucket === "bscOnly");
    expect(market).toHaveLength(2);
    expect(market.every((c) => c.nbCardId === undefined)).toBe(true);
    expect(rows.filter((c) => c.bucket === "checklistOnly").map((c) => c.nbCardId)).toEqual([id]);

    // The two marketplace cards, unclaimed, go to the commit: nothing is refused.
    await t.withIdentity(ADMIN_IDENTITY).action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: baseId,
      sportId: (await t.run((ctx) => ctx.db.query("selectorOptions").collect())).find((r) => r.level === "sport")!._id,
      cards: market.map((c) => ({
        cardNumber: c.cardNumber,
        cardName: c.cardName,
        teams: [],
        players: [],
        attributes: [],
        platformData: { bsc: { ref: c.platformData.bsc!.ref, setId: "2025-donruss" } },
      })),
    });
    expect(warn.mock.calls.some(([line]) => String(line).includes("commit_nb_cards_refused"))).toBe(false);
  });
});
