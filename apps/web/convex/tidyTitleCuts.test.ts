/**
 * NEO-711 — `tidyTitleCuts.titleCutReasons`: why a cut-short card waits in
 * Tidy Up, and which toggle ("Drop Team when necessary", "Drop Number when
 * necessary", or both) lets it go.
 *
 * The fixture cards are written as a title writer writes them: the title
 * `titleForStoredCard` gives, flagged with `generatedTitleTruncatedFlag`.
 * Their lengths are chosen so the "#" trim alone never saves them:
 *
 *   - team only:   "Topps Chrome <62> #21 Mets" is 84; without the team, 79.
 *   - number only: "Topps Chrome <66> #21" is 83 (no team); without it, 79.
 *   - both:        "Topps Chrome <66> #21 Mets" is 88; without the team still
 *                  83; without the number too, 79.
 *
 * The release cases need the generator's quiet option and `tidyUpSteps`
 * (NEO-711 contract C1). The omissions and the cap hold on their own.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { titleForStoredCard } from "./storedCardTitle";
import { generatedTitleTruncatedFlag } from "./features/listingInputs";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { insertTestCard } from "../lib/testing/card-row";
import { MAX_TITLE_CUT_REASON_CARDS } from "./lib/titleCutReasonCap";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_admin", role: "admin" };
const NOW = 1_700_000_000_000;
type T = ReturnType<typeof convexTest>;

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
    const leagueId = await ctx.db.insert("leagues", {
      level: "major",
      name: "Major League Baseball",
      nameNormalized: "baseball league major",
      sportId: sport,
      lastUpdated: NOW,
    });
    const mets = await ctx.db.insert("teams", {
      name: "Mets",
      location: "New York",
      nameNormalized: normalizeEntityName("New York Mets"),
      sportId: sport,
      leagueId,
      lastUpdated: NOW,
    });
    const player = (name: string) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalizeEntityName(name),
        sportId: sport,
        lastUpdated: NOW,
      });

    /** A card written as a title writer writes it: generated title + its flag. */
    const card = async (
      playerName: string,
      teamOnCardIds: Array<Id<"teams">>,
      override?: Partial<Pick<Doc<"cardChecklist">, "listingTitle" | "listingTitleTruncated">>,
    ) => {
      const id = await insertTestCard(ctx, {
        selectorOptionId: base,
        cardNumber: "21",
        cardName: "Card #21",
        platformData: {},
        sortOrder: 0,
        lastUpdated: NOW,
        playerIds: [await player(playerName)],
        teamOnCardIds,
      });
      const stored = await titleForStoredCard(ctx, (await ctx.db.get(id))!);
      const flag = generatedTitleTruncatedFlag(stored);
      await ctx.db.patch(id, {
        listingTitle: stored.title,
        listingTitleTruncated: flag,
        ...override,
      });
      return id;
    };

    const cards = {
      teamOnly: await card("T".repeat(62), [mets]),
      numberOnly: await card("N".repeat(66), []),
      both: await card("B".repeat(66), [mets]),
      fits: await card("Dwight Gooden", [mets]),
      handTitle: await card("H".repeat(62), [mets], {
        listingTitle: "A title somebody typed #21",
        listingTitleTruncated: true,
      }),
      staleFlag: await card("Darryl Strawberry", [mets], { listingTitleTruncated: true }),
      overCap: await card("O".repeat(62), [mets], {
        listingTitle: `Topps Chrome ${"O".repeat(70)} #21 Mets`,
        listingTitleTruncated: true,
      }),
    };
    const goneId = await card("G".repeat(62), [mets]);
    await ctx.db.delete(goneId);
    return { cards, goneId };
  });
}

describe("titleCutReasons (NEO-711)", () => {
  test("omits a card whose title is not the generator's, an unflagged or stale-flagged card, an over-cap title and a gone card", async () => {
    const t = convexTest(schema, modules);
    const { cards, goneId } = await seed(t);
    const reasons = await t.withIdentity(ADMIN).query(api.tidyTitleCuts.titleCutReasons, {
      cardIds: [cards.fits, cards.handTitle, cards.staleFlag, cards.overCap, goneId],
    });
    expect(reasons).toEqual([]);
  });

  test("refuses more than the cap and answers a full chunk", async () => {
    const t = convexTest(schema, modules);
    const { cards } = await seed(t);
    const asAdmin = t.withIdentity(ADMIN);
    await expect(
      asAdmin.query(api.tidyTitleCuts.titleCutReasons, {
        cardIds: Array.from({ length: MAX_TITLE_CUT_REASON_CARDS + 1 }, () => cards.fits),
      }),
    ).rejects.toThrow(/at most 100 cards/);
    const full = await asAdmin.query(api.tidyTitleCuts.titleCutReasons, {
      cardIds: Array.from({ length: MAX_TITLE_CUT_REASON_CARDS }, () => cards.fits),
    });
    expect(full).toEqual([]);
  });

  test("answers a full chunk of 100 distinct cut-short cards over several leaves", async () => {
    // The default Convex limits are enforced (one query reads at most 16,384 documents and
    // 8 MiB). Each card is seeded in its own transaction, as a sync writes them.
    const t = convexTest({ schema, modules, transactionLimits: true });
    const world = await t.run(async (ctx) => {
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
      const leagueId = await ctx.db.insert("leagues", {
        level: "major",
        name: "Major League Baseball",
        nameNormalized: "baseball league major",
        sportId: sport,
        lastUpdated: NOW,
      });
      const teams: Array<Id<"teams">> = [];
      for (const [location, name] of [
        ["New York", "Mets"],
        ["Chicago", "Cubs"],
        ["Cincinnati", "Reds"],
        ["Tampa Bay", "Rays"],
      ]) {
        teams.push(
          await ctx.db.insert("teams", {
            name,
            location,
            nameNormalized: normalizeEntityName(`${location} ${name}`),
            sportId: sport,
            leagueId,
            lastUpdated: NOW,
          }),
        );
      }
      // Five years, each its own Topps Chrome Base leaf: 20 cards a leaf.
      const leaves: Array<Id<"selectorOptions">> = [];
      for (const season of ["2020", "2021", "2022", "2023", "2024"]) {
        const year = await row("year", season, sport);
        const brand = await row("manufacturer", "Topps", year);
        const set = await row("setName", "Topps Chrome", brand);
        leaves.push(
          await row("variantType", "Base", set, { season, cardType: "Base" }),
        );
      }
      return { sport, leaves, teams };
    });
    const letters = "ABCDEFGHIJKLMNOPQRST";
    const ids: Array<Id<"cardChecklist">> = [];
    for (let n = 0; n < MAX_TITLE_CUT_REASON_CARDS; n++) {
      // 62 characters, every one different from the next card's, like "Team only".
      const name = `${"T".repeat(60)}${letters[Math.floor(n / 20)]}${letters[n % 20]}`;
      const id = await t.run(async (ctx) => {
        const id = await insertTestCard(ctx, {
          selectorOptionId: world.leaves[n % world.leaves.length],
          cardNumber: "21",
          cardName: "Card #21",
          platformData: {},
          sortOrder: n,
          lastUpdated: NOW,
          playerIds: [
            await ctx.db.insert("players", {
              name,
              nameNormalized: normalizeEntityName(name),
              sportId: world.sport,
              lastUpdated: NOW,
            }),
          ],
          teamOnCardIds: [world.teams[n % world.teams.length]],
        });
        const stored = await titleForStoredCard(ctx, (await ctx.db.get(id))!);
        await ctx.db.patch(id, {
          listingTitle: stored.title,
          listingTitleTruncated: generatedTitleTruncatedFlag(stored),
        });
        return id;
      });
      ids.push(id);
    }
    expect(new Set(ids).size).toBe(MAX_TITLE_CUT_REASON_CARDS);
    const reasons = await t
      .withIdentity(ADMIN)
      .query(api.tidyTitleCuts.titleCutReasons, {
        cardIds: ids,
      });
    expect(reasons.map((r) => r.cardId).sort()).toEqual([...ids].sort());
    expect(reasons.every((r) => r.steps.length > 0 && r.releasedBy.team)).toBe(
      true,
    );
  });

  describe("releases by step (needs C1)", () => {
    test("a card that lost only its team is released by Drop Team, not by Drop Number", async () => {
      const t = convexTest(schema, modules);
      const { cards } = await seed(t);
      const stored = await t.run(async (ctx) => (await ctx.db.get(cards.teamOnly))!);
      const [reason] = await t.withIdentity(ADMIN).query(api.tidyTitleCuts.titleCutReasons, {
        cardIds: [cards.teamOnly],
      });
      expect(reason).toEqual({
        cardId: cards.teamOnly,
        title: stored.listingTitle,
        steps: [14],
        releasedBy: { team: true, number: false, both: true },
      });
      expect(stored.listingTitle).toBe(`Topps Chrome ${"T".repeat(62)} #21`);
    });

    test("a card that lost only its number is released by Drop Number, not by Drop Team", async () => {
      const t = convexTest(schema, modules);
      const { cards } = await seed(t);
      const [reason] = await t.withIdentity(ADMIN).query(api.tidyTitleCuts.titleCutReasons, {
        cardIds: [cards.numberOnly],
      });
      expect(reason).toEqual({
        cardId: cards.numberOnly,
        title: `Topps Chrome ${"N".repeat(66)}`,
        steps: [15],
        releasedBy: { team: false, number: true, both: true },
      });
    });

    test("a card that lost both is released only with both on", async () => {
      const t = convexTest(schema, modules);
      const { cards } = await seed(t);
      const [reason] = await t.withIdentity(ADMIN).query(api.tidyTitleCuts.titleCutReasons, {
        cardIds: [cards.both],
      });
      expect(reason).toEqual({
        cardId: cards.both,
        title: `Topps Chrome ${"B".repeat(66)}`,
        steps: [14, 15],
        releasedBy: { team: false, number: false, both: true },
      });
    });

    test("one call answers each waiting card once, in the order asked, and leaves the rest out", async () => {
      const t = convexTest(schema, modules);
      const { cards } = await seed(t);
      const reasons = await t.withIdentity(ADMIN).query(api.tidyTitleCuts.titleCutReasons, {
        cardIds: [cards.both, cards.fits, cards.teamOnly, cards.handTitle, cards.numberOnly, cards.both],
      });
      expect(reasons.map((r) => [r.cardId, r.steps])).toEqual([
        [cards.both, [14, 15]],
        [cards.teamOnly, [14]],
        [cards.numberOnly, [15]],
      ]);
    });
  });
});
