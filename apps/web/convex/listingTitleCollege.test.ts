/**
 * NEO-711 — a college team keeps its school and gives up its mascot.
 *
 * "College" is NB's own data: the team's `leagueId` → `leagues.level ===
 * "college"` (`lib/teamTitleSplit.ts`). Every server path that titles a card
 * reads it onto the team's split: Regenerate and the stored title
 * (`titleForStoredCard`), the card the commit chunk inserts (its own team, or
 * the set's team it is born with), the hand-added card, and the pre-save title
 * facts (`titleSetFacts`). A team in any other league gives up its location,
 * as it did before (NEO-606).
 *
 * The plumbing cases (the split carries `college`, the league is read once)
 * hold on their own. The title cases ("Michigan", not "Wolverines") need the
 * generator's college seam (NEO-711 contract C1) as well.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { titleForStoredCard } from "./storedCardTitle";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { insertTestCard } from "../lib/testing/card-row";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { pickTitleChainFacts } from "./listingShortName";
import { newLeagueCollegeCache, titleSplitOfTeam } from "./lib/teamTitleSplit";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_admin", role: "admin" };
const NOW = 1_700_000_000_000;
type T = ReturnType<typeof convexTest>;

// "Topps Chrome <name> #21 Michigan Wolverines" is 82 with a 45-letter name:
// over the cap even with the "#" trimmed, so the team part has to go. Without
// the mascot it is 71; without the school, 73.
const LONG_NAME = "Q".repeat(45);
const COLLEGE_SPLIT = { location: "Michigan", name: "Wolverines", college: true };

async function seed(t: T) {
  return t.run(async (ctx) => {
    const row = (
      level: Doc<"selectorOptions">["level"],
      value: string,
      parentId?: Id<"selectorOptions">,
      features?: Record<string, string>,
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        ...(features ? { features } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2024", sport);
    const brand = await row("manufacturer", "Topps", year);
    const set = await row("setName", "Topps Chrome", brand);
    const base = await row("variantType", "Base", set, { season: "2024", cardType: "Base" });
    const league = (level: Doc<"leagues">["level"], name: string) =>
      ctx.db.insert("leagues", {
        level,
        name,
        nameNormalized: normalizeEntityName(name),
        sportId: sport,
        lastUpdated: NOW,
      });
    const ncaa = await league("college", "NCAA Division I");
    const minors = await league("minor", "Midwest League");
    const team = (leagueId: Id<"leagues"> | undefined, location: string, name: string) =>
      ctx.db.insert("teams", {
        name,
        location,
        nameNormalized: normalizeEntityName(`${location} ${name}`),
        sportId: sport,
        ...(leagueId ? { leagueId } : {}),
        lastUpdated: NOW,
      });
    const michigan = await team(ncaa, "Michigan", "Wolverines");
    const ohioState = await team(ncaa, "Ohio State", "Buckeyes");
    const notCollege = await team(minors, "Michigan", "Wolverines");
    const noLeague = await team(undefined, "Michigan", "Wolverines");
    const long = await ctx.db.insert("players", {
      name: LONG_NAME,
      nameNormalized: normalizeEntityName(LONG_NAME),
      sportId: sport,
      lastUpdated: NOW,
    });
    return { sport, base, ncaa, michigan, ohioState, notCollege, noLeague, long };
  });
}

async function storedCard(t: T, s: Awaited<ReturnType<typeof seed>>, teamId: Id<"teams">) {
  return t.run(async (ctx) =>
    insertTestCard(ctx, {
      selectorOptionId: s.base,
      cardNumber: "21",
      cardName: "Card #21",
      platformData: {},
      sortOrder: 0,
      lastUpdated: NOW,
      playerIds: [s.long],
      teamOnCardIds: [teamId],
    }),
  );
}

/** What the commit action hands its chunks (as storedCardTitle.parity.test.ts). */
async function chunkFacts(t: T, selectorOptionId: Id<"selectorOptions">, sportId: Id<"selectorOptions">) {
  const prelude = await t
    .withIdentity(ADMIN)
    .mutation(internal.selectorOptions.commitCardChecklistPrelude, {
      selectorOptionId,
      sportId,
      playerNames: [],
      teamNames: [],
    });
  return pickTitleChainFacts(prelude);
}

describe("the split carries `college` off the team's league (plumbing)", () => {
  test("titleSplitOfTeam: college only for a college league; one league read per league", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const { splits, leagueReads } = await t.run(async (ctx) => {
      let leagueReads = 0;
      const counting = {
        db: {
          get: (async (id: Id<"teams"> | Id<"leagues">) => {
            if (id === s.ncaa) leagueReads += 1;
            return ctx.db.get(id);
          }) as typeof ctx.db.get,
        },
      };
      const cache = newLeagueCollegeCache();
      const rows = await Promise.all(
        [s.michigan, s.ohioState, s.notCollege, s.noLeague].map((id) => ctx.db.get(id)),
      );
      const splits = [];
      for (const row of rows) splits.push(await titleSplitOfTeam(counting, row!, cache));
      return { splits, leagueReads };
    });
    expect(splits).toEqual([
      COLLEGE_SPLIT,
      { location: "Ohio State", name: "Buckeyes", college: true },
      { location: "Michigan", name: "Wolverines" },
      { location: "Michigan", name: "Wolverines" },
    ]);
    expect(leagueReads).toBe(1);
  });

  test("a team with no location reads no league; a league that is gone is not college", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const result = await t.run(async (ctx) => {
      await ctx.db.patch(s.michigan, { location: undefined, name: "Michigan Wolverines" });
      let reads = 0;
      const counting = {
        db: {
          get: (async (id: Id<"teams"> | Id<"leagues">) => {
            reads += 1;
            return ctx.db.get(id);
          }) as typeof ctx.db.get,
        },
      };
      const unsplit = await titleSplitOfTeam(counting, (await ctx.db.get(s.michigan))!);
      const readsForUnsplit = reads;
      await ctx.db.delete(s.ncaa);
      const orphaned = await titleSplitOfTeam(counting, (await ctx.db.get(s.ohioState))!);
      return { unsplit, readsForUnsplit, orphaned };
    });
    expect(result.unsplit).toBeUndefined();
    expect(result.readsForUnsplit).toBe(0);
    expect(result.orphaned).toEqual({ location: "Ohio State", name: "Buckeyes" });
  });

  test("Regenerate and the stored title hand the client the college split", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const cardId = await storedCard(t, s, s.michigan);
    const stored = await t.run(async (ctx) => titleForStoredCard(ctx, (await ctx.db.get(cardId))!));
    expect(stored.inputs.teamSplits).toEqual([COLLEGE_SPLIT]);
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.selectorOptions.previewListingTitle, { cardId });
    // The returns validator accepts `college` (a returns validator throws on
    // an undeclared field).
    expect(preview.inputs.teamSplits).toEqual([COLLEGE_SPLIT]);
    expect(preview.title).toBe(stored.title);
  });

  test("titleSetFacts: the set's team and a resolved team carry `college`", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => ctx.db.patch(s.base, { teamIds: [s.michigan] }));
    const facts = await t.query(internal.listingTitleContext.titleSetFacts, {
      selectorOptionId: s.base,
      sportId: s.sport,
      resolvedTeamIds: [s.ohioState, s.notCollege],
    });
    expect(facts.teamSplits).toEqual([
      COLLEGE_SPLIT,
      { location: "Ohio State", name: "Buckeyes", college: true },
    ]);
  });
});

describe("a college team keeps its school in every title (needs C1)", () => {
  function expectSchool(title: string) {
    expect(title.length).toBeLessThanOrEqual(80);
    // The "#" is one of the small trims (NEO-713), so it may or may not be there.
    expect(title).toMatch(new RegExp(`${LONG_NAME} #?21 Michigan`));
    expect(title).not.toContain("Wolverines");
  }

  test("the stored title and Regenerate keep 'Michigan'", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const cardId = await storedCard(t, s, s.michigan);
    const stored = await t.run(async (ctx) => titleForStoredCard(ctx, (await ctx.db.get(cardId))!));
    expectSchool(stored.title);
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.selectorOptions.previewListingTitle, { cardId });
    expect(preview.title).toBe(stored.title);
  });

  test("a team in any other league (or none) still gives up its location", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    for (const teamId of [s.notCollege, s.noLeague]) {
      const cardId = await storedCard(t, s, teamId);
      const stored = await t.run(async (ctx) => titleForStoredCard(ctx, (await ctx.db.get(cardId))!));
      expect(stored.title).toContain(`${LONG_NAME} #21 Wolverines`);
      expect(stored.title).not.toContain("Michigan");
    }
  });

  test("a card the commit chunk inserts with its own college team stores what Regenerate offers", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const result = await t.mutation(internal.selectorOptions.commitCardChecklistChunk, {
      selectorOptionId: s.base,
      sportValue: "Baseball",
      setNameValue: "Topps Chrome",
      ...(await chunkFacts(t, s.base, s.sport)),
      cards: [
        {
          cardNumber: "21",
          cardName: "Card #21",
          playerIds: [s.long],
          teamOnCardIds: [s.michigan],
          platformData: {},
          sortOrder: 21,
          playerNames: [LONG_NAME],
          teamNames: ["Michigan Wolverines"],
        },
      ],
    });
    const cardId = result.storedIds[0];
    const stored = await t.run(async (ctx) => (await ctx.db.get(cardId))!);
    expectSchool(stored.listingTitle);
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.selectorOptions.previewListingTitle, { cardId });
    expect(stored.listingTitle).toBe(preview.title);
    await cancelScheduled(t);
  });

  test("a card born with the set's college team is shortened the same way", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => ctx.db.patch(s.base, { teamIds: [s.michigan] }));
    const result = await t.mutation(internal.selectorOptions.commitCardChecklistChunk, {
      selectorOptionId: s.base,
      sportValue: "Baseball",
      setNameValue: "Topps Chrome",
      ...(await chunkFacts(t, s.base, s.sport)),
      cards: [
        {
          cardNumber: "21",
          cardName: "Card #21",
          playerIds: [s.long],
          platformData: {},
          sortOrder: 21,
          playerNames: [LONG_NAME],
          teamNames: [],
        },
      ],
    });
    const cardId = result.storedIds[0];
    const stored = await t.run(async (ctx) => (await ctx.db.get(cardId))!);
    expect(stored.teamOnCardIds).toEqual([s.michigan]);
    expectSchool(stored.listingTitle);
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.selectorOptions.previewListingTitle, { cardId });
    expect(stored.listingTitle).toBe(preview.title);
    await cancelScheduled(t);
  });

  test("a hand-added card with a picked college team is shortened the same way", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const cardId = await t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, {
      selectorOptionId: s.base,
      cardNumber: "21",
      cardName: "Card #21",
      playerIds: [s.long],
      teamOnCardIds: [s.michigan],
    });
    const stored = await t.run(async (ctx) => (await ctx.db.get(cardId))!);
    expectSchool(stored.listingTitle);
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.selectorOptions.previewListingTitle, { cardId });
    expect(stored.listingTitle).toBe(preview.title);
    await cancelScheduled(t);
  });
});
