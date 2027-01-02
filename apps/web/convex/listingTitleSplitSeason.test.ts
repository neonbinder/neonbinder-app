/**
 * NEO-1099 — the two league facts a listing title reads, on every server path
 * that titles a card.
 *
 * A split season (NEO-1080): "2026-27" when the set's effective leagues ALL say
 * `splitSeason`. The stored year and the `season` feature stay "2026".
 *
 * A high school team (NEO-1039): `leagues.level === "highSchool"` shortens to
 * its school, as a college team does.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { generatedTextForms, titleForStoredCard } from "./storedCardTitle";
import {
  assessNewCardListing,
  setDescriptionForTitles,
  type ListingSetContext,
} from "./features/listingInputs";
import {
  assessListingTitle,
  titleDescription,
  type ListingCardInputs,
} from "./features/generateListing";
import { effectiveSplitSeason } from "./lib/selectorLeagues";
import { parallelSetContext } from "./parallelChecklistBuild";
import { pickTitleChainFacts } from "./listingShortName";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { insertTestCard } from "../lib/testing/card-row";
import { cancelScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_admin", role: "admin" };
const NOW = 1_700_000_000_000;
type T = ReturnType<typeof convexTest>;

// With this name "-27" no longer fits beside the card's team.
const LONG_NAME = "Q".repeat(47);
const SHORT_NAME = "Jo Po";

/** Which leagues the set carries. */
type Leagues = "split" | "splitAndNot" | "none" | "highSchool";

async function seed(t: T, leagues: Leagues) {
  return t.run(async (ctx) => {
    const sport = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Basketball",
      platformData: {},
      children: [],
      lastUpdated: NOW,
    });
    const league = (name: string, extra: Partial<Doc<"leagues">> = {}) =>
      ctx.db.insert("leagues", {
        level: "major",
        name,
        nameNormalized: normalizeEntityName(name),
        sportId: sport,
        lastUpdated: NOW,
        ...extra,
      });
    const flagged = await league("Flagged League", { splitSeason: true });
    const unflagged = await league("Summer League");
    const prep = await league("Prep League", { level: "highSchool" });
    const leagueIds = {
      split: [flagged],
      splitAndNot: [flagged, unflagged],
      none: [],
      highSchool: [prep],
    }[leagues];
    const row = (
      level: Doc<"selectorOptions">["level"],
      value: string,
      parentId: Id<"selectorOptions">,
      extra: Partial<Doc<"selectorOptions">> = {},
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        parentId,
        platformData: {},
        children: [],
        lastUpdated: NOW,
        ...extra,
      });
    const year = await row("year", "2026", sport);
    const brand = await row("manufacturer", "Topps", year);
    const set = await row("setName", "Topps Chrome", brand, leagueIds.length ? { leagueIds } : {});
    const features = { season: "2026" };
    const base = await row("variantType", "Base", set, { features });
    const parallelType = await row("variantType", "Parallel", set, { features });
    const parallel = await row("parallel", "Gold", parallelType, { features });
    const team = await ctx.db.insert("teams", {
      name: "Wolverines",
      location: "Michigan",
      nameNormalized: normalizeEntityName("Michigan Wolverines"),
      sportId: sport,
      leagueId: leagues === "highSchool" ? prep : flagged,
      lastUpdated: NOW,
    });
    const player = (name: string) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalizeEntityName(name),
        sportId: sport,
        lastUpdated: NOW,
      });
    return {
      sport,
      year,
      set,
      base,
      parallel,
      team,
      flagged,
      unflagged,
      long: await player(LONG_NAME),
      short: await player(SHORT_NAME),
    };
  });
}

/** What the commit action hands its chunks (as storedCardTitle.parity.test.ts). */
async function chunkFacts(t: T, s: Awaited<ReturnType<typeof seed>>) {
  const prelude = await t
    .withIdentity(ADMIN)
    .mutation(internal.selectorOptions.commitCardChecklistPrelude, {
      selectorOptionId: s.base,
      sportId: s.sport,
      playerNames: [],
      teamNames: [],
    });
  return { ...pickTitleChainFacts(prelude), inheritedFeatures: prelude.inheritedFeatures };
}

/**
 * One card's title on every path: committed, hand-added, Regenerate, the
 * browser's re-assessment of Regenerate's inputs, and the pre-save step.
 */
async function everyPath(
  t: T,
  s: Awaited<ReturnType<typeof seed>>,
  playerId: Id<"players">,
  playerName: string,
) {
  const commit = await t.mutation(internal.selectorOptions.commitCardChecklistChunk, {
    selectorOptionId: s.base,
    sportValue: "Basketball",
    setNameValue: "Topps Chrome",
    ...(await chunkFacts(t, s)),
    cards: [
      {
        cardNumber: "21",
        cardName: "Card #21",
        playerIds: [playerId],
        teamOnCardIds: [s.team],
        platformData: {},
        sortOrder: 21,
        playerNames: [playerName],
        teamNames: ["Michigan Wolverines"],
      },
    ],
  });
  const committed = await t.run(async (ctx) => (await ctx.db.get(commit.storedIds[0]))!);
  const addedId = await t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, {
    selectorOptionId: s.base,
    cardNumber: "21",
    cardName: "Card #21",
    playerIds: [playerId],
    teamOnCardIds: [s.team],
  });
  const added = await t.run(async (ctx) => (await ctx.db.get(addedId))!);
  const preview = await t
    .withIdentity(ADMIN)
    .query(api.selectorOptions.previewListingTitle, { cardId: committed._id });
  const facts = await t.query(internal.listingTitleContext.titleSetFacts, {
    selectorOptionId: s.base,
    sportId: s.sport,
    resolvedTeamIds: [s.team],
  });
  const preSave = assessNewCardListing({ cardNumber: "21" }, facts as ListingSetContext, {
    playerNames: [playerName],
    teamNames: ["Michigan Wolverines"],
    teamSplits: facts.teamSplits,
  });
  await cancelScheduled(t);

  const titles = [
    committed.listingTitle,
    added.listingTitle,
    preview.title,
    assessListingTitle(preview.inputs).title,
    preSave.assessment.title,
  ];
  expect(new Set(titles).size, titles.join(" | ")).toBe(1);
  return { title: preview.title, committed, preview };
}

describe("a split season in titles", () => {
  test("every league flagged: every path says 2026-27", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "split");
    const { title, preview } = await everyPath(t, s, s.short, SHORT_NAME);
    expect(title.startsWith("2026-27 Topps Chrome ")).toBe(true);
    expect(preview.inputs).toMatchObject({ year: "2026", splitSeason: true });
  });

  test("a long title falls back to the plain year", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "split");
    const { title } = await everyPath(t, s, s.long, LONG_NAME);
    expect(title.startsWith("2026 Topps Chrome ")).toBe(true);
    expect(title).not.toContain("-27");
    expect(title.length).toBeLessThanOrEqual(80);
  });

  test.each(["splitAndNot", "none"] as const)("leagues %s: the plain year", async (leagues) => {
    const t = convexTest(schema, modules);
    const s = await seed(t, leagues);
    const { title, preview } = await everyPath(t, s, s.short, SHORT_NAME);
    expect(title.startsWith("2026 Topps Chrome ")).toBe(true);
    expect(preview.inputs.splitSeason).toBeUndefined();
  });

  test("the stored year, the season feature and the card's features stay plain", async () => {
    const stored = async (leagues: Leagues) => {
      const t = convexTest(schema, modules);
      const s = await seed(t, leagues);
      const { committed } = await everyPath(t, s, s.short, SHORT_NAME);
      const { year, leaf } = await t.run(async (ctx) => ({
        year: (await ctx.db.get(s.year))!,
        leaf: (await ctx.db.get(s.base))!,
      }));
      return { committed, year: year.value, leafFeatures: leaf.features };
    };
    const split = await stored("split");
    const plain = await stored("none");

    expect(split.committed.listingTitle).toContain("2026-27");
    expect(split.year).toBe("2026");
    expect(split.leafFeatures).toEqual({ season: "2026" });
    // What a marketplace is sent and matched by is the same either way.
    expect(split.committed.features?.season).toBe("2026");
    expect(split.committed.features).toEqual(plain.committed.features);
    expect(split.committed.platformData).toEqual(plain.committed.platformData);
    expect(split.committed.cardNumber).toBe(plain.committed.cardNumber);
    // The last part is the row's own hash; the rest is read off the stored year.
    const spelled = (sku: string | undefined) => sku?.replace(/-[0-9A-F]+$/, "");
    expect(spelled(split.committed.sku)).toBe("NB-BA-2026-TOPPSCHROME-21");
    expect(spelled(split.committed.sku)).toBe(spelled(plain.committed.sku));
  });

  test("a parallel's cards, the Leagues row and a row's own list read the same answer", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "split");
    const context = () =>
      t.run(async (ctx) => parallelSetContext(ctx, (await ctx.db.get(s.parallel))!));
    const leaguesRow = () =>
      t
        .withIdentity(ADMIN)
        .query(api.selectorOptions.getSelectorOptionLeagues, { selectorOptionId: s.parallel });

    expect((await context()).splitSeason).toBe(true);
    expect((await leaguesRow()).splitSeason).toBe(true);

    // The row's own list wins over the set's.
    await t.run((ctx) => ctx.db.patch(s.parallel, { leagueIds: [s.unflagged] }));
    expect((await context()).splitSeason).toBeUndefined();
    expect((await leaguesRow()).splitSeason).toBeUndefined();
  });

  test("a set's leagues are read once each, and a league that is gone is not a split", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "split");
    const { split, reads, gone } = await t.run(async (ctx) => {
      const chain = [await ctx.db.get(s.base), await ctx.db.get(s.set)];
      const read: string[] = [];
      const counting = {
        db: {
          get: (async (id: Id<"selectorOptions">) => {
            read.push(id);
            return ctx.db.get(id);
          }) as typeof ctx.db.get,
        },
      };
      const split = await effectiveSplitSeason(counting, s.base, chain);
      const reads = [...read];
      await ctx.db.delete(s.flagged);
      return { split, reads, gone: await effectiveSplitSeason(counting, s.base, chain) };
    });
    expect(split).toBe(true);
    // The chain rows were handed in, so only the league is read.
    expect(reads).toEqual([s.flagged]);
    expect(gone).toBe(false);
  });

  test("the Set name in titles prefill keeps the plain year", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "split");
    const facts = await t.query(internal.listingTitleContext.titleSetFacts, {
      selectorOptionId: s.base,
      sportId: s.sport,
    });
    expect(facts.splitSeason).toBe(true);
    expect(setDescriptionForTitles(facts as ListingSetContext)).toBe("2026 Topps Chrome");
    // The generator itself still reads the split season off the inputs.
    const { preview } = await everyPath(t, s, s.short, SHORT_NAME);
    expect(titleDescription(preview.inputs)).toBe("2026-27 Topps Chrome");

  });
});

describe("a high school team in titles", () => {
  test("keeps its school on every path", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "highSchool");
    const { title, preview } = await everyPath(t, s, s.long, LONG_NAME);
    expect(preview.inputs.teamSplits).toEqual([
      { location: "Michigan", name: "Wolverines", highSchool: true },
    ]);
    expect(title).toMatch(new RegExp(`${LONG_NAME} #?21 Michigan`));
    expect(title).not.toContain("Wolverines");
    expect(title.length).toBeLessThanOrEqual(80);
  });
});

describe("a title written before its league was flagged is still the builder's own", () => {
  const card: ListingCardInputs = {
    cardNumber: "21",
    year: "2026",
    manufacturer: "Topps",
    setName: "Topps Chrome",
    playerNames: [LONG_NAME.slice(0, 40)],
    teamNames: ["Michigan Wolverines"],
    sport: "Basketball",
  };
  const split = { location: "Michigan", name: "Wolverines" };

  // The flag changes only the year here, so no older build writes this title.
  test("a split season turned on, on a rookie short print", () => {
    const rookie: ListingCardInputs = {
      ...card,
      playerNames: ["Bo " + "x".repeat(33)],
      isRookie: true,
      shortPrint: "SP",
    };
    const written = assessListingTitle(rookie).title;
    const flagged = { ...rookie, splitSeason: true };
    expect(assessListingTitle(flagged).title).not.toBe(written);
    expect(generatedTextForms(flagged).titles).toContain(written);
  });

  test.each([
    ["splitSeason", { playerNames: [SHORT_NAME] }, { splitSeason: true }],
    ["highSchool", { teamSplits: [split] }, { teamSplits: [{ ...split, highSchool: true }] }],
  ] as const)("%s turned on", (_name, before, after) => {
    const written = assessListingTitle({ ...card, ...before }).title;
    const flagged = { ...card, ...before, ...after } as ListingCardInputs;
    expect(assessListingTitle(flagged).title).not.toBe(written);
    expect(generatedTextForms(flagged).titles).toContain(written);
  });
});
