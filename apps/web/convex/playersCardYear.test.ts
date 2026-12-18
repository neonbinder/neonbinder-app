/**
 * NEO-254 — the card's own year, used to tell two same-name players apart.
 *
 * ## What this covers and why it is its own file
 *
 * `convex/playersAmbiguity.test.ts` pins the RULE that two rows sharing a
 * normalized name never auto-link. That rule is correct and, on its own,
 * expensive: a 1990 set with eight hundred commons would hand the operator a
 * decision for every name two people have ever shared, almost all of which
 * have exactly one plausible answer because the other man retired in 1937.
 *
 * This file pins the narrowing that spends the card's own evidence before
 * spending the operator's attention — and, just as importantly, every case
 * where it declines to. Every test here is one branch of
 * `players.narrowSameNamePlayersByCardYear`, exercised through the two entry
 * points that use it: the review gate (`players.resolveNameForReview`) and the
 * commit prelude (`selectorOptions.commitCardChecklistPrelude`).
 *
 * The pure arithmetic underneath — what a span is, where the ±2 window ends —
 * is asserted in `lib/players/career-span.test.ts`.
 */

import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import type { Id } from "./_generated/dataModel";
import type { GateLink } from "./lib/tidyAnswerDecisions";
import {
  NAMESAKE_TEAM_READS_PER_NAME,
  CARD_YEAR_TEAM_READS_PER_TRANSACTION,
  MAX_CARD_TEAM_NAMES_PER_PLAYER,
  PLAYER_AMBIGUITY_SCAN_LIMIT,
  PLAYER_AUTO_LINK_SCAN_LIMIT,
  buildExistingPlayerCandidates,
  buildExistingPlayerCandidatesForIds,
  createCardYearTeamCache,
  namesakesForAutoLink,
  narrowSameNamePlayersByCardYear,
  sameNamePlayers,
} from "./players";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN_IDENTITY = {
  subject: "admin_card_year_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_card_year_001",
  name: "Admin User",
  role: "admin",
};

/**
 * sport → year → setName → variantType, so the year the narrowing reads is a
 * real `year`-level ancestor rather than a `features.season` shortcut.
 *
 * `season` is deliberately LEFT OFF every node here: it wins over the ancestor
 * when present, and a fixture that set both would never prove the ancestor
 * walk runs at all.
 */
async function seedSetOfYear(
  t: ReturnType<typeof convexTest>,
  year: string | null,
) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      sportConfig: { skuCode: "BB", league: "MLB" },
      platformData: {},
      children: [],
      lastUpdated: Date.now(),
    });
    // `year === null` is the set with NO year anywhere in its chain — an
    // orphaned subtree, or a fixture built before the year row existed. It is
    // the case the narrowing must refuse to act on.
    const yearId =
      year === null
        ? undefined
        : await ctx.db.insert("selectorOptions", {
            level: "year",
            value: year,
            platformData: {},
            parentId: sportId,
            children: [],
            lastUpdated: Date.now(),
          });
    const setNameId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Topps",
      platformData: {},
      ...(yearId ? { parentId: yearId } : { parentId: sportId }),
      children: [],
      lastUpdated: Date.now(),
    });
    const variantTypeId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: {},
      parentId: setNameId,
      children: [],
      lastUpdated: Date.now(),
    });
    await ctx.db.patch(setNameId, { children: [variantTypeId] });
    if (yearId) await ctx.db.patch(yearId, { children: [setNameId] });
    await ctx.db.patch(sportId, { children: [yearId ?? setNameId] });
    return { sportId, variantTypeId };
  });
}

async function insertTeam(
  t: ReturnType<typeof convexTest>,
  sportId: Id<"selectorOptions">,
  location: string,
  name: string,
  nameNormalized: string,
): Promise<Id<"teams">> {
  return t.run(async (ctx) =>
    ctx.db.insert("teams", {
      location,
      name,
      nameNormalized,
      sportId,
      lastUpdated: Date.now(),
    }),
  );
}

async function insertBobAllen(
  t: ReturnType<typeof convexTest>,
  sportId: Id<"selectorOptions">,
  teamYears?: Array<{ teamId: Id<"teams">; fromYear: number; toYear?: number }>,
): Promise<Id<"players">> {
  return t.run(async (ctx) =>
    ctx.db.insert("players", {
      name: "Bob Allen",
      nameNormalized: "allen bob",
      sportId,
      ...(teamYears ? { teamYears } : {}),
      lastUpdated: Date.now(),
    }),
  );
}

function resolve(
  t: ReturnType<typeof convexTest>,
  args: {
    sportId: Id<"selectorOptions">;
    cardYear?: number;
    cardTeamNames?: string[];
    /** Defaults to the file's stock ambiguous name. */
    name?: string;
  },
) {
  return t.query(internal.players.resolveNameForReview, {
    name: args.name ?? "Bob Allen",
    sportId: args.sportId,
    ...(args.cardYear !== undefined ? { cardYear: args.cardYear } : {}),
    ...(args.cardTeamNames ? { cardTeamNames: args.cardTeamNames } : {}),
  });
}

/**
 * The narrowing itself on a cache of the caller's choosing, so the per-name
 * allowance can be LOWERED (`perName`, NEO-873) to put its edge inside a small
 * fixture. The gate builds its own cache, so this is the only way to reach it.
 */
async function narrowWith(
  t: ReturnType<typeof convexTest>,
  sportId: Id<"selectorOptions">,
  args: {
    cardYear: number;
    cardTeamNames?: string[];
    cache?: ReturnType<typeof createCardYearTeamCache>;
    withSport?: boolean;
  },
) {
  const cache = args.cache ?? createCardYearTeamCache();
  const narrowed = await t.run(async (ctx) => {
    const candidates = await ctx.db
      .query("players")
      .withIndex("by_name_normalized_and_sport_id", (q) =>
        q.eq("nameNormalized", "allen bob").eq("sportId", sportId),
      )
      .collect();
    return narrowSameNamePlayersByCardYear(ctx, candidates, {
      cardYear: args.cardYear,
      ...(args.cardTeamNames ? { cardTeamNames: args.cardTeamNames } : {}),
      teamCache: cache,
      ...(args.withSport ? { sportId } : {}),
    });
  });
  return { narrowed, cache };
}

// ===========================================================================
// The review gate
// ===========================================================================

describe("NEO-254: the card's year narrows same-name players at the review gate", () => {
  test("one match links, with or without a year", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    const only = await insertBobAllen(t, sportId);

    const withYear = await resolve(t, { sportId, cardYear: 1990 });
    expect(withYear).toEqual({ matchCount: 1, playerId: only });
    // No `narrowedByCardYear`: one row was never a choice, so nothing was
    // narrowed and the flag must not claim otherwise.
    const withoutYear = await resolve(t, { sportId });
    expect(withoutYear).toEqual({ matchCount: 1, playerId: only });
  });

  test("two rows, only one active in the card's year → that one links", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    const modern = await insertBobAllen(t, sportId, [
      { teamId: padres, fromYear: 1986, toYear: 1994 },
    ]);
    await insertBobAllen(t, sportId, [
      { teamId: padres, fromYear: 1930, toYear: 1937 },
    ]);

    const resolved = await resolve(t, { sportId, cardYear: 1990 });
    expect(resolved.matchCount).toBe(2);
    expect(resolved.playerId).toBe(modern);
    // Flagged, so an automatic link made on the strength of a year is
    // distinguishable in the logs from one made because the name was unique.
    expect(resolved.narrowedByCardYear).toBe(true);
  });

  test("two rows both active in the card's year → review, not a coin toss", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 1986, toYear: 1994 }]);
    await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 1988, toYear: 1991 }]);

    const resolved = await resolve(t, { sportId, cardYear: 1990 });
    expect(resolved.matchCount).toBe(2);
    expect(resolved.playerId).toBeUndefined();
  });

  test("the team printed on the card breaks a tie the year cannot", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const cub = await insertBobAllen(t, sportId, [
      { teamId: cubs, fromYear: 1988, toYear: 1991 },
    ]);
    await insertBobAllen(t, sportId, [
      { teamId: padres, fromYear: 1986, toYear: 1994 },
    ]);

    // Both are contemporaries, so the year alone still says "ask a human"…
    expect((await resolve(t, { sportId, cardYear: 1990 })).playerId).toBeUndefined();
    // …and the team on the card settles it.
    const byTeam = await resolve(t, {
      sportId,
      cardYear: 1990,
      cardTeamNames: ["Chicago Cubs"],
    });
    expect(byTeam.playerId).toBe(cub);
    expect(byTeam.narrowedByCardYear).toBe(true);
  });

  test("the bare nickname on the card matches a row that carries a location", async () => {
    // The normaliser TOKEN-SORTS, so "Cubs" and "Chicago Cubs" are two
    // different keys. A checklist writes either one depending on the source
    // column, and the tie-break has to answer to both.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const cub = await insertBobAllen(t, sportId, [
      { teamId: cubs, fromYear: 1988, toYear: 1991 },
    ]);
    await insertBobAllen(t, sportId, [
      { teamId: padres, fromYear: 1986, toYear: 1994 },
    ]);

    expect(
      (await resolve(t, { sportId, cardYear: 1990, cardTeamNames: ["Cubs"] }))
        .playerId,
    ).toBe(cub);
  });

  test("a team the card names that BOTH were on in that year does not break the tie", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    await insertBobAllen(t, sportId, [{ teamId: cubs, fromYear: 1988, toYear: 1991 }]);
    await insertBobAllen(t, sportId, [{ teamId: cubs, fromYear: 1989, toYear: 1990 }]);

    expect(
      (await resolve(t, { sportId, cardYear: 1990, cardTeamNames: ["Chicago Cubs"] }))
        .playerId,
    ).toBeUndefined();
  });

  test("the team tie-break reads the stint that covers the YEAR, not any stint", async () => {
    // The other man was a Cub, but in 1975. A card of 1990 naming the Cubs is
    // not about him, and a tie-break that ignored the year would say it was.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    const current = await insertBobAllen(t, sportId, [
      { teamId: cubs, fromYear: 1989, toYear: 1992 },
    ]);
    await insertBobAllen(t, sportId, [
      { teamId: cubs, fromYear: 1975, toYear: 1977 },
      { teamId: padres, fromYear: 1986, toYear: 1994 },
    ]);

    expect(
      (await resolve(t, { sportId, cardYear: 1990, cardTeamNames: ["Chicago Cubs"] }))
        .playerId,
    ).toBe(current);
  });

  test("an unknown career span is never excluded — it forces the review", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 1986, toYear: 1994 }]);
    // No stints at all: a bare row created from a card and never enriched.
    // Excluding him would hand the 1990 card to the other man on the strength
    // of a gap in OUR data.
    await insertBobAllen(t, sportId);

    const resolved = await resolve(t, { sportId, cardYear: 1990 });
    expect(resolved.matchCount).toBe(2);
    expect(resolved.playerId).toBeUndefined();
  });

  test("no card year → review, never a guess", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 1986, toYear: 1994 }]);
    await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 1930, toYear: 1937 }]);

    // The 1937 man is obviously wrong, and the answer is STILL "ask": with no
    // year there is no evidence, and picking the plausible one is a guess.
    const resolved = await resolve(t, { sportId });
    expect(resolved.matchCount).toBe(2);
    expect(resolved.playerId).toBeUndefined();
  });
});

// ===========================================================================
// The set year comes from the ancestry, and an absent one narrows nothing
// ===========================================================================

describe("NEO-254: the set year is walked from the selectorOption ancestry", () => {
  test("a set with no year row anywhere narrows nothing", async () => {
    const t = convexTest(schema, modules);
    const { sportId, variantTypeId } = await seedSetOfYear(t, null);
    expect(
      await t.query(internal.selectorOptions.findSetYearForSelectorOptionQuery, {
        selectorOptionId: variantTypeId,
      }),
    ).toBeNull();
    expect(sportId).toBeTruthy();
  });

  test("the year-level ancestor is found from the variant leaf", async () => {
    const t = convexTest(schema, modules);
    const { variantTypeId } = await seedSetOfYear(t, "1990");
    expect(
      await t.query(internal.selectorOptions.findSetYearForSelectorOptionQuery, {
        selectorOptionId: variantTypeId,
      }),
    ).toBe(1990);
  });
});

// ===========================================================================
// The commit prelude — the same rule, on the write path
// ===========================================================================

function makeCard(overrides: {
  cardNumber?: string;
  players?: string[];
  teams?: string[];
}) {
  return {
    cardNumber: overrides.cardNumber ?? "1",
    cardName: "Card",
    team: undefined,
    teams: overrides.teams ?? [],
    players: overrides.players ?? [],
    attributes: [],
    isRookie: false,
    isRelic: false,
    printRun: undefined,
    autographType: undefined,
    cardVariation: undefined,
    platformData: {},
    unmatched: undefined,
  };
}

async function commit(
  t: ReturnType<typeof convexTest>,
  ids: { sportId: Id<"selectorOptions">; variantTypeId: Id<"selectorOptions"> },
  cards: ReturnType<typeof makeCard>[],
  gateLinks?: GateLink[],
) {
  await t
    .withIdentity(ADMIN_IDENTITY)
    .action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: ids.variantTypeId,
      sportId: ids.sportId,
      cards,
      ...(gateLinks ? { gateLinks } : {}),
    });
  return t.run(async (ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) =>
        q.eq("selectorOptionId", ids.variantTypeId),
      )
      .collect(),
  );
}

describe("NEO-254: the commit prelude narrows on the card's year too", () => {
  test("the only candidate active in the set's year gets the card", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedSetOfYear(t, "1990");
    const padres = await insertTeam(t, ids.sportId, "San Diego", "Padres", "diego padres san");
    const modern = await insertBobAllen(t, ids.sportId, [
      { teamId: padres, fromYear: 1986, toYear: 1994 },
    ]);
    await insertBobAllen(t, ids.sportId, [
      { teamId: padres, fromYear: 1930, toYear: 1937 },
    ]);

    const cards = await commit(t, ids, [makeCard({ players: ["Bob Allen"] })]);
    expect(cards).toHaveLength(1);
    expect(cards[0].playerIds).toEqual([modern]);
    // And no third Bob Allen was minted on the way.
    const allPlayers = await t.run(async (ctx) => ctx.db.query("players").collect());
    expect(allPlayers).toHaveLength(2);
  });

  test("two contemporaries leave the card unlinked, awaiting the wizard", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedSetOfYear(t, "1990");
    const padres = await insertTeam(t, ids.sportId, "San Diego", "Padres", "diego padres san");
    await insertBobAllen(t, ids.sportId, [{ teamId: padres, fromYear: 1986, toYear: 1994 }]);
    await insertBobAllen(t, ids.sportId, [{ teamId: padres, fromYear: 1988, toYear: 1991 }]);

    const cards = await commit(t, ids, [makeCard({ players: ["Bob Allen"] })]);
    expect(cards[0].playerIds ?? []).toEqual([]);
    // The name survives as free text, so nothing about the card is lost and
    // the attention walker can still surface it.
    expect(cards[0].pendingPlayerNames).toContain("Bob Allen");
    expect(await t.run(async (ctx) => ctx.db.query("players").collect())).toHaveLength(2);
  });

  test("the team printed on the card breaks the tie on the write path", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedSetOfYear(t, "1990");
    const padres = await insertTeam(t, ids.sportId, "San Diego", "Padres", "diego padres san");
    const cubs = await insertTeam(t, ids.sportId, "Chicago", "Cubs", "chicago cubs");
    const cub = await insertBobAllen(t, ids.sportId, [
      { teamId: cubs, fromYear: 1988, toYear: 1991 },
    ]);
    await insertBobAllen(t, ids.sportId, [
      { teamId: padres, fromYear: 1986, toYear: 1994 },
    ]);

    const cards = await commit(t, ids, [
      makeCard({ players: ["Bob Allen"], teams: ["Chicago Cubs"] }),
    ]);
    expect(cards[0].playerIds).toEqual([cub]);
  });

  test("a gate link beats the narrowing", async () => {
    /*
     * The ordering this pins.
     *
     * The gate's own link (NEO-656: `gateLinks`, handed back at commit) is the
     * answer the commit reads. If the narrowing ran first it would overrule the
     * row the gate already linked. Inference fills a silence; it never
     * overrules an answer.
     */
    const t = convexTest(schema, modules);
    const ids = await seedSetOfYear(t, "1990");
    const padres = await insertTeam(t, ids.sportId, "San Diego", "Padres", "diego padres san");
    // The one the year evidence would pick on its own.
    await insertBobAllen(t, ids.sportId, [
      { teamId: padres, fromYear: 1986, toYear: 1994 },
    ]);
    const linkedByGate = await insertBobAllen(t, ids.sportId, [
      { teamId: padres, fromYear: 1930, toYear: 1937 },
    ]);

    const cards = await commit(
      t,
      ids,
      [makeCard({ players: ["Bob Allen"] })],
      [{ kind: "player", name: "Bob Allen", playerId: linkedByGate, origin: "careerTeam" }],
    );
    expect(cards[0].playerIds).toEqual([linkedByGate]);
  });

  test("two spellings of one name pool the teams their cards carry", async () => {
    /*
     * NEO-254 — `cardTeamNamesByPlayer` is keyed by the NORMALIZED name.
     *
     * "J.T. Realmuto" and "JT Realmuto" are one row in `players`, and a
     * checklist routinely spells a player both ways across a base card and a
     * subset. Keyed by the raw string, the tie-break would see only the teams
     * from whichever spelling it happened to look up — here, the Cubs card
     * would be invisible to the "JT Realmuto" lookup and the tie would stand
     * unbroken.
     */
    const t = convexTest(schema, modules);
    const ids = await seedSetOfYear(t, "1990");
    const padres = await insertTeam(t, ids.sportId, "San Diego", "Padres", "diego padres san");
    const cubs = await insertTeam(t, ids.sportId, "Chicago", "Cubs", "chicago cubs");
    const cub = await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "J.T. Realmuto",
        nameNormalized: "jt realmuto",
        sportId: ids.sportId,
        teamYears: [{ teamId: cubs, fromYear: 1988, toYear: 1991 }],
        lastUpdated: Date.now(),
      }),
    );
    await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "JT Realmuto",
        nameNormalized: "jt realmuto",
        sportId: ids.sportId,
        teamYears: [{ teamId: padres, fromYear: 1986, toYear: 1994 }],
        lastUpdated: Date.now(),
      }),
    );

    const cards = await commit(t, ids, [
      // The team rides on the DOTTED spelling…
      makeCard({
        cardNumber: "1",
        players: ["J.T. Realmuto"],
        teams: ["Chicago Cubs"],
      }),
      // …and this card, spelled the other way, carries no team at all.
      makeCard({ cardNumber: "2", players: ["JT Realmuto"] }),
    ]);
    const byNumber = new Map(cards.map((c) => [c.cardNumber, c]));
    // Both spellings resolve to the same man, on the pooled evidence.
    expect(byNumber.get("1")!.playerIds).toEqual([cub]);
    expect(byNumber.get("2")!.playerIds).toEqual([cub]);
  });

  test("a set with no year leaves both candidates standing", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedSetOfYear(t, null);
    const padres = await insertTeam(t, ids.sportId, "San Diego", "Padres", "diego padres san");
    await insertBobAllen(t, ids.sportId, [{ teamId: padres, fromYear: 1986, toYear: 1994 }]);
    await insertBobAllen(t, ids.sportId, [{ teamId: padres, fromYear: 1930, toYear: 1937 }]);

    const cards = await commit(t, ids, [makeCard({ players: ["Bob Allen"] })]);
    expect(cards[0].playerIds ?? []).toEqual([]);
  });
});

// ===========================================================================
// The wizard's candidate list says who was active
// ===========================================================================

describe("NEO-254: candidates carry whether they were active in the set's year", () => {
  test("only the candidate whose stints cover the year is flagged", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    const modern = await insertBobAllen(t, sportId, [
      { teamId: padres, fromYear: 1986, toYear: 1994 },
    ]);
    const older = await insertBobAllen(t, sportId, [
      { teamId: padres, fromYear: 1930, toYear: 1937 },
    ]);
    // A third with no stints, so "unflagged" covers both reasons: not that
    // year, and nothing on file to say.
    const bare = await insertBobAllen(t, sportId);

    const candidates = await t.run(async (ctx) =>
      buildExistingPlayerCandidates(ctx, "Bob Allen", sportId, { cardYear: 1990 }),
    );
    const byId = new Map(candidates.map((c) => [c.playerId, c]));
    expect(byId.get(modern)!.activeInSetYear).toBe(true);
    // Absent, never `false`: the flag states what we can stand behind.
    expect(byId.get(older)!.activeInSetYear).toBeUndefined();
    expect(byId.get(bare)!.activeInSetYear).toBeUndefined();
  });

  test("with no set year, nothing is flagged and nothing is dropped", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, null);
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 1986, toYear: 1994 }]);
    await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 1930, toYear: 1937 }]);

    const candidates = await t.run(async (ctx) =>
      buildExistingPlayerCandidates(ctx, "Bob Allen", sportId, {}),
    );
    expect(candidates).toHaveLength(2);
    expect(candidates.every((c) => c.activeInSetYear === undefined)).toBe(true);
  });
});

// ===========================================================================
// NEO-254 — the career-start rule, on the case it was written for
//
// Jason, 2026-09-08, verbatim: "not to consider any players that started their
// career after the card was made." Both Griffeys answer to "Ken Griffey" —
// that is the point of allowing a shared alias — and the card's year is what
// decides which man a given card means.
// ===========================================================================

describe("NEO-254: two Griffeys, one alias, and the card's year", () => {
  /** Sr 1973–1991, Jr 1989–2010 with "Ken Griffey" as an alias. */
  async function seedGriffeys(
    t: ReturnType<typeof convexTest>,
    sportId: Id<"selectorOptions">,
  ) {
    const reds = await insertTeam(t, sportId, "Cincinnati", "Reds", "cincinnati reds");
    const mariners = await insertTeam(t, sportId, "Seattle", "Mariners", "mariners seattle");
    const father = await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Ken Griffey",
        nameNormalized: "griffey ken",
        sportId,
        teamYears: [{ teamId: reds, fromYear: 1973, toYear: 1991 }],
        lastUpdated: Date.now(),
      }),
    );
    const son = await t.run(async (ctx) => {
      const id = await ctx.db.insert("players", {
        name: "Ken Griffey Jr",
        nameNormalized: "griffey jr ken",
        sportId,
        aliases: ["Ken Griffey"],
        teamYears: [{ teamId: mariners, fromYear: 1989, toYear: 2010 }],
        lastUpdated: Date.now(),
      });
      await ctx.db.insert("playerAliases", {
        playerId: id,
        sportId,
        aliasNormalized: "griffey ken",
      });
      return id;
    });
    return { father, son, mariners };
  }

  test("a 1985 card is the FATHER — the son had not started", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1985");
    const { father } = await seedGriffeys(t, sportId);

    const resolved = await resolve(t, {
      sportId,
      cardYear: 1985,
      name: "Ken Griffey",
    });
    expect(resolved.matchCount).toBe(2);
    expect(resolved.playerId).toBe(father);
    expect(resolved.narrowedByCardYear).toBe(true);
  });

  test("a 1989 card WITH the Mariners on it is the son", async () => {
    // Both were playing in 1989, so the year alone cannot decide — the team
    // printed on the card is what separates them.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1989");
    const { son } = await seedGriffeys(t, sportId);

    const resolved = await resolve(t, {
      sportId,
      cardYear: 1989,
      cardTeamNames: ["Seattle Mariners"],
      name: "Ken Griffey",
    });
    expect(resolved.playerId).toBe(son);
  });

  test("a 1989 card with NO team goes to review, with the son flagged active", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1989");
    const { father, son } = await seedGriffeys(t, sportId);

    // Neither wins: both were on a roster that year.
    expect(
      (await resolve(t, { sportId, cardYear: 1989, name: "Ken Griffey" }))
        .playerId,
    ).toBeUndefined();

    const candidates = await t.run(async (ctx) =>
      buildExistingPlayerCandidates(ctx, "Ken Griffey", sportId, { cardYear: 1989 }),
    );
    const byId = new Map(candidates.map((c) => [c.playerId, c]));
    expect(byId.size).toBe(2);
    expect(byId.get(son)!.activeInSetYear).toBe(true);
    expect(byId.get(father)!.activeInSetYear).toBe(true);
    // And the son says WHY he is on a list for a name that is not his.
    expect(byId.get(son)!.matchedAlias).toBe("Ken Griffey");
  });
});

describe("NEO-254: a prospect card printed before the debut", () => {
  async function seedProspect(
    t: ReturnType<typeof convexTest>,
    sportId: Id<"selectorOptions">,
    debutYear: number,
    /** Absent = still playing. A retired rival is what makes the year decide. */
    lastYear?: number,
  ) {
    const team = await insertTeam(t, sportId, "Seattle", "Mariners", "mariners seattle");
    return t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Julio Rodriguez",
        nameNormalized: "julio rodriguez",
        sportId,
        teamYears: [
          {
            teamId: team,
            fromYear: debutYear,
            ...(lastYear !== undefined ? { toYear: lastYear } : {}),
          },
        ],
        lastUpdated: Date.now(),
      }),
    );
  }

  test("2019 card, 2021 debut — inside the tolerance, so it links", async () => {
    // The set year routinely precedes the first recorded game by a season, and
    // a source's "first year" is its own opinion. ±2 covers an ordinary rookie
    // card without re-admitting Griffey Jr. to a 1985 card.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2019");
    const player = await seedProspect(t, sportId, 2021);
    // A retired man of the same name — long out of the game by 2019, so the
    // year rules him out and leaves the prospect alone.
    await seedProspect(t, sportId, 1975, 1984);

    const resolved = await t.query(internal.players.resolveNameForReview, {
      name: "Julio Rodriguez",
      sportId,
      cardYear: 2019,
    });
    expect(resolved.matchCount).toBe(2);
    expect(resolved.playerId).toBe(player);
  });

  test("2018 card, 2021 debut — past the tolerance, so it goes to review", async () => {
    /*
     * The Bowman caveat, stated as a test. A deep prospect card starts after
     * the card by more than the window allows, so the candidate is excluded
     * and the name routes to a human.
     *
     * That is the intended trade: widening the window to cover it would
     * re-admit Griffey Jr. to a 1985 card, which is exactly the case the rule
     * exists to exclude. Sending a genuine prospect card to review costs one
     * decision and loses nothing.
     */
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2018");
    await seedProspect(t, sportId, 2021);

    const resolved = await t.query(internal.players.resolveNameForReview, {
      name: "Julio Rodriguez",
      sportId,
      cardYear: 2018,
    });
    expect(resolved.matchCount).toBe(1);
    // One row of that name, so it links regardless — the narrowing only ever
    // rules between several. The exclusion is visible with a second candidate.
    expect(resolved.playerId).toBeTruthy();

    const second = await seedProspect(t, sportId, 1975, 2019);
    const withRival = await t.query(internal.players.resolveNameForReview, {
      name: "Julio Rodriguez",
      sportId,
      cardYear: 2018,
    });
    expect(withRival.matchCount).toBe(2);
    // The 2021 debut is out; the 1975 man is the only survivor.
    expect(withRival.playerId).toBe(second);
  });
});

// ===========================================================================
// NEO-296 — the team tie-break's budget is PER NAME, and the answer no longer
// depends on where the name sits
//
// It used to be a commit-wide budget of 64 documents, held in the shared
// cache's `spent`. Two things followed, and the second is what forced the
// change: the same ambiguous name resolved differently at position 700 than at
// position 5 (the budget was simply gone by then), and once the prelude's
// resolution walk is split across transactions, "where the budget resets"
// becomes a function of the page size — so paging would have moved an ANSWER,
// not just a cost.
//
// Jason, 2026-09-22, chose the per-name bound knowing it links MORE names
// automatically than the commit-wide one did: names that used to fall past a
// spent budget now get their tie-break. The property bought is the one these
// tests pin — the same name resolves the same way wherever it sits.
//
// The budget is charged on CONSULTATION, not on the read, so a team another
// name already warmed in the shared memo still costs this name a unit. That is
// what keeps the memo a pure cost saving with no say in the answer.
// ===========================================================================

describe("NEO-296: the card-team tie-break is bounded per NAME", () => {
  /**
   * `count` distinct teams, all named on the card, all covering 1994 — so the
   * tie-break must consult every one of them before it can conclude anything.
   */
  async function seedManyTeamStints(
    t: ReturnType<typeof convexTest>,
    sportId: Id<"selectorOptions">,
    count: number,
  ) {
    const teamIds: Id<"teams">[] = [];
    for (let i = 0; i < count; i++) {
      teamIds.push(
        await insertTeam(t, sportId, `City${i}`, `Club${i}`, `city${i} club${i}`),
      );
    }
    return teamIds;
  }

  test("a name consulting more teams than the old 8-team allowance still resolves, on the namesake's whole career", async () => {
    // NEO-873: the allowance is no longer 8. This Bob Allen holds twelve
    // concurrent stints and the card names his TWELFTH team, so the answer is
    // only reachable past the eighth consultation. The other Bob Allen is on a
    // team the card does not name and is active in 1994 too, so the teams are
    // the only thing that separates the two.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1994");
    const teamIds = await seedManyTeamStints(t, sportId, 12);
    const other = await insertTeam(t, sportId, "Elsewhere", "Nine", "elsewhere nine");
    const twelveClubs = await insertBobAllen(
      t,
      sportId,
      teamIds.map((teamId) => ({ teamId, fromYear: 1990, toYear: 1999 })),
    );
    await insertBobAllen(t, sportId, [
      { teamId: other, fromYear: 1993, toYear: 1995 },
    ]);

    const resolved = await resolve(t, {
      sportId,
      cardYear: 1994,
      cardTeamNames: ["City11 Club11"],
    });

    expect(resolved.playerId).toBe(twelveClubs);
    expect(resolved.narrowedByCardYear).toBe(true);
    expect(resolved.matchCount).toBe(2);
  });

  test("a name whose careers need more teams than the per-name allowance falls to a human, never to a guess", async () => {
    // The fail-safe twin, with the allowance lowered below the twelve stints
    // (`perName`, a lower-only test hook). The fixture would resolve if the
    // allowance covered it (the test above is that proof), so a null here is a
    // real bound and not a fixture that never could resolve.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1994");
    const teamIds = await seedManyTeamStints(t, sportId, 12);
    const other = await insertTeam(t, sportId, "Elsewhere", "Nine", "elsewhere nine");
    await insertBobAllen(
      t,
      sportId,
      teamIds.map((teamId) => ({ teamId, fromYear: 1990, toYear: 1999 })),
    );
    await insertBobAllen(t, sportId, [
      { teamId: other, fromYear: 1993, toYear: 1995 },
    ]);

    const { narrowed } = await narrowWith(t, sportId, {
      cardYear: 1994,
      cardTeamNames: ["City11 Club11"],
      cache: createCardYearTeamCache({ perName: 8 }),
    });

    expect(narrowed.playerId).toBeNull();
    expect(narrowed.viaCareerTeam).toBeUndefined();
  });

  test("a name inside the budget takes the tie-break and REPORTS that it did", async () => {
    // `narrowedByCardYear` is the marker on the one link an operator never
    // sees. The budget change makes this fire more often, not less, so the
    // reporting matters more than it did — it is what answers "which cards did
    // this happen to" on the day the inference is wrong.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1994");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const onPadres = await insertBobAllen(t, sportId, [
      { teamId: padres, fromYear: 1990, toYear: 1999 },
    ]);
    await insertBobAllen(t, sportId, [
      { teamId: cubs, fromYear: 1990, toYear: 1999 },
    ]);

    const resolved = await resolve(t, {
      sportId,
      cardYear: 1994,
      cardTeamNames: ["San Diego Padres"],
    });

    expect(resolved.playerId).toBe(onPadres);
    expect(resolved.narrowedByCardYear).toBe(true);
    // Two rows really did answer to the name — this was a tie-break, not a
    // lookup that happened to find one row.
    expect(resolved.matchCount).toBe(2);
  });

  test("the SAME name resolves the same way however many names were narrowed before it", async () => {
    /*
     * THE PROPERTY JASON BOUGHT. Under the old commit-wide budget this is
     * exactly what broke: enough earlier narrowing spent the 64, and this
     * name — unchanged, on an unchanged card — stopped getting its tie-break
     * and went to the operator instead.
     *
     * Driven through `resolveNameForReview`, which builds a fresh cache per
     * call, and then through a long run of OTHER ambiguous names in one
     * process, so any shared counter would have been drained by the time the
     * subject is asked again.
     */
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1994");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const onPadres = await insertBobAllen(t, sportId, [
      { teamId: padres, fromYear: 1990, toYear: 1999 },
    ]);
    await insertBobAllen(t, sportId, [
      { teamId: cubs, fromYear: 1990, toYear: 1999 },
    ]);

    const first = await resolve(t, {
      sportId,
      cardYear: 1994,
      cardTeamNames: ["San Diego Padres"],
    });

    // Plenty of other ambiguous names, each consulting teams of its own.
    const noise = await seedManyTeamStints(t, sportId, 40);
    for (let i = 0; i < 40; i++) {
      await t.run(async (ctx) => {
        for (const suffix of ["a", "b"]) {
          await ctx.db.insert("players", {
            name: `Noise${i}${suffix}`,
            nameNormalized: `noise${i}`,
            sportId,
            teamYears: [{ teamId: noise[i], fromYear: 1990, toYear: 1999 }],
            lastUpdated: Date.now(),
          });
        }
      });
      await resolve(t, {
        sportId,
        name: `Noise${i}a`,
        cardYear: 1994,
        cardTeamNames: [`City${i} Club${i}`],
      });
    }

    const later = await resolve(t, {
      sportId,
      cardYear: 1994,
      cardTeamNames: ["San Diego Padres"],
    });

    expect(later.playerId).toBe(onPadres);
    expect(later.playerId).toBe(first.playerId);
    expect(later.narrowedByCardYear).toBe(first.narrowedByCardYear);
  });
});

// ===========================================================================
// NEO-296 (audit condition 2) — the per-name budget is JOINED by a
// transaction total, and reaching it ENDS THE PAGE
//
// The per-name bound above is what makes an answer position-independent, and
// it stands. On its own, though, it bounds nothing at the transaction: 8 reads
// times `PRELUDE_NAMES_PER_PAGE` (300) is 2,400, past the ~1,800 the house
// calibration calls straining. So a transaction total came back —
// `CARD_YEAR_TEAM_READS_PER_TRANSACTION`, counted on actual `db.get`s and held
// on the shared cache.
//
// The whole point is WHAT REACHING IT DOES. Letting the remaining names fall
// to review would put position-dependence straight back: the same name would
// resolve near the top of a page and go to a human near the bottom of one, and
// the boundary would move with the page size. Instead the page ENDS, `hasMore`
// carries the rest, and every deferred name is walked by the next transaction
// from a fresh cache — where it answers exactly as it would have at position
// 0. That is the property these tests pin.
// ===========================================================================

describe("NEO-296: the tie-break's transaction total ends the page, never an answer", () => {
  /** Two rows under one name, separable only by the team on the card. */
  async function seedAmbiguousPair(
    t: ReturnType<typeof convexTest>,
    sportId: Id<"selectorOptions">,
    name: string,
    normalized: string,
    wanted: { location: string; club: string },
    other: { location: string; club: string },
  ): Promise<{ winner: Id<"players">; cardTeam: string }> {
    const wantedTeam = await insertTeam(
      t,
      sportId,
      wanted.location,
      wanted.club,
      `${wanted.club} ${wanted.location}`.toLowerCase(),
    );
    const otherTeam = await insertTeam(
      t,
      sportId,
      other.location,
      other.club,
      `${other.club} ${other.location}`.toLowerCase(),
    );
    const winner = await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalized,
        sportId,
        teamYears: [{ teamId: wantedTeam, fromYear: 1990, toYear: 1999 }],
        lastUpdated: Date.now(),
      }),
    );
    await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalized,
        sportId,
        teamYears: [{ teamId: otherTeam, fromYear: 1990, toYear: 1999 }],
        lastUpdated: Date.now(),
      }),
    );
    return { winner, cardTeam: `${wanted.location} ${wanted.club}` };
  }

  /** One resolve page, with the team-read ceiling under the test's control. */
  function resolvePage(
    t: ReturnType<typeof convexTest>,
    variantTypeId: Id<"selectorOptions">,
    sportId: Id<"selectorOptions">,
    playerNames: string[],
    playerTeamNames: Array<{ playerNameNormalized: string; teams: string[] }>,
    extra: Record<string, unknown>,
  ) {
    return t
      .withIdentity(ADMIN_IDENTITY)
      .mutation(internal.selectorOptions.commitCardChecklistPrelude, {
        selectorOptionId: variantTypeId,
        sportId,
        playerNames,
        teamNames: [],
        playerTeamNames,
        phase: "resolve" as const,
        ...extra,
      });
  }

  async function seedTwoAmbiguousNames(t: ReturnType<typeof convexTest>) {
    const { sportId, variantTypeId } = await seedSetOfYear(t, "1994");
    const first = await seedAmbiguousPair(
      t,
      sportId,
      "Bob Allen",
      "allen bob",
      { location: "San Diego", club: "Padres" },
      { location: "Chicago", club: "Cubs" },
    );
    const second = await seedAmbiguousPair(
      t,
      sportId,
      "Cal Baker",
      "baker cal",
      { location: "New York", club: "Yankees" },
      { location: "Boston", club: "Red Sox" },
    );
    return {
      sportId,
      variantTypeId,
      first,
      second,
      names: ["Bob Allen", "Cal Baker"],
      cardTeams: [
        { playerNameNormalized: "allen bob", teams: [first.cardTeam] },
        { playerNameNormalized: "baker cal", teams: [second.cardTeam] },
      ],
    };
  }

  test("a page that spends the transaction's team reads STOPS instead of answering the rest", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedTwoAmbiguousNames(t);

    // A ceiling of one read: the first name spends it, so the second cannot be
    // evaluated on its full allowance and must not be evaluated at all.
    const page = await resolvePage(
      t,
      seed.variantTypeId,
      seed.sportId,
      seed.names,
      seed.cardTeams,
      { resume: { offset: 0 }, cardYearTeamReads: 1 },
    );

    // The first name got its tie-break, on its own full allowance.
    expect(page.playerIdByName).toEqual([
      { name: "Bob Allen", id: seed.first.winner },
    ]);
    // The second was neither answered nor reported as needing a human — it was
    // simply not reached. THIS is the fix: a name that falls to review here
    // would be a different answer from the one it gets at the top of a page.
    expect(page.unreviewedPlayerNames ?? []).not.toContain("Cal Baker");
    expect(page.hasMore).toBe(true);
    // The cursor points AT the deferred name, not past it.
    expect(page.resume).toEqual({ offset: 1 });
  });

  test("the deferred name resolves in the next transaction exactly as it would have first", async () => {
    const t = convexTest(schema, modules);
    const seed = await seedTwoAmbiguousNames(t);

    const first = await resolvePage(
      t,
      seed.variantTypeId,
      seed.sportId,
      seed.names,
      seed.cardTeams,
      { resume: { offset: 0 }, cardYearTeamReads: 1 },
    );
    const second = await resolvePage(
      t,
      seed.variantTypeId,
      seed.sportId,
      seed.names,
      seed.cardTeams,
      { resume: first.resume!, cardYearTeamReads: 1 },
    );

    expect(second.hasMore).toBe(false);
    expect(second.playerIdByName).toEqual([
      { name: "Cal Baker", id: seed.second.winner },
    ]);

    // The control: the same name walked FIRST, with no page boundary in front
    // of it. Identical answer — which is the guarantee the per-name budget was
    // chosen for, and the reason ending the page beats degrading the rest.
    const control = await resolvePage(
      t,
      seed.variantTypeId,
      seed.sportId,
      ["Cal Baker"],
      seed.cardTeams,
      { resume: { offset: 0 }, cardYearTeamReads: 1 },
    );
    expect(control.playerIdByName).toEqual(second.playerIdByName);
  });

  test("a page that has walked NOTHING still makes progress — the livelock guard", async () => {
    // `sweepAbandonedBatches` guards its reschedule on `rows > 0`; this is the
    // equivalent. A fresh cache starts at zero reads with a budget of at least
    // one, so the FIRST name of any page always gets its full allowance and
    // the walk can never stop where it started. Asserted at the tightest
    // possible ceiling, and with a name that needs more reads than the ceiling
    // allows.
    const t = convexTest(schema, modules);
    const seed = await seedTwoAmbiguousNames(t);

    const page = await resolvePage(
      t,
      seed.variantTypeId,
      seed.sportId,
      ["Bob Allen"],
      seed.cardTeams,
      { resume: { offset: 0 }, cardYearTeamReads: 0 },
    );

    expect(page.hasMore).toBe(false);
    expect(page.resume).toBeNull();
    expect(page.playerIdByName).toEqual([
      { name: "Bob Allen", id: seed.first.winner },
    ]);
  });
});

describe("NEO-296: the shared cache counts READS, and the ceiling cannot be raised", () => {
  test("a memo hit costs the transaction nothing, and a fresh read costs one", async () => {
    // The memo must stay a pure cost saving: it may change what a lookup
    // COSTS, never what it CONCLUDES, which is why the per-name budget is
    // charged on consultation and this one on the read.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1994");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const onPadres = await insertBobAllen(t, sportId, [
      { teamId: padres, fromYear: 1990, toYear: 1999 },
    ]);
    await insertBobAllen(t, sportId, [
      { teamId: cubs, fromYear: 1990, toYear: 1999 },
    ]);

    await t.run(async (ctx) => {
      const cache = createCardYearTeamCache();
      const candidates = await ctx.db
        .query("players")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", "allen bob").eq("sportId", sportId),
        )
        .collect();

      const first = await narrowSameNamePlayersByCardYear(ctx, candidates, {
        cardYear: 1994,
        cardTeamNames: ["San Diego Padres"],
        teamCache: cache,
      });
      expect(first.playerId).toBe(onPadres);
      const afterFirst = cache.reads;
      expect(afterFirst).toBeGreaterThan(0);

      // Same teams, so every lookup is a memo hit: the answer repeats and the
      // meter does not move.
      const second = await narrowSameNamePlayersByCardYear(ctx, candidates, {
        cardYear: 1994,
        cardTeamNames: ["San Diego Padres"],
        teamCache: cache,
      });
      expect(second.playerId).toBe(onPadres);
      expect(cache.reads).toBe(afterFirst);
    });
  });

  test("a spent cache defers the name instead of answering it on a spent budget", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1994");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    await insertBobAllen(t, sportId, [
      { teamId: padres, fromYear: 1990, toYear: 1999 },
    ]);
    await insertBobAllen(t, sportId, [
      { teamId: cubs, fromYear: 1990, toYear: 1999 },
    ]);

    await t.run(async (ctx) => {
      const cache = createCardYearTeamCache({ budget: 2 });
      cache.reads = 2;
      const candidates = await ctx.db
        .query("players")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", "allen bob").eq("sportId", sportId),
        )
        .collect();

      const narrowed = await narrowSameNamePlayersByCardYear(ctx, candidates, {
        cardYear: 1994,
        cardTeamNames: ["San Diego Padres"],
        teamCache: cache,
      });

      // Flagged, and specifically NOT half a tie-break: no read was made.
      expect(narrowed.transactionBudgetExhausted).toBe(true);
      expect(narrowed.playerId).toBeNull();
      expect(cache.reads).toBe(2);
    });
  });

  test("the ceiling can only be lowered, never raised, and never to zero", async () => {
    // Same contract as `commitCardChecklistPrelude`'s `namesPerPage`: the
    // transaction's bound belongs to the transaction. `Infinity` is the one
    // exception, for the unpaged caller that has nowhere to resume to.
    expect(createCardYearTeamCache().budget).toBe(
      CARD_YEAR_TEAM_READS_PER_TRANSACTION,
    );
    expect(
      createCardYearTeamCache({
        budget: CARD_YEAR_TEAM_READS_PER_TRANSACTION * 10,
      }).budget,
    ).toBe(CARD_YEAR_TEAM_READS_PER_TRANSACTION);
    expect(createCardYearTeamCache({ budget: 5 }).budget).toBe(5);
    expect(createCardYearTeamCache({ budget: 0 }).budget).toBe(1);
    expect(
      createCardYearTeamCache({ budget: Number.POSITIVE_INFINITY }).budget,
    ).toBe(Number.POSITIVE_INFINITY);
  });

  test("the per-name allowance can only be lowered, never raised, and never to zero", () => {
    expect(createCardYearTeamCache().perName).toBe(NAMESAKE_TEAM_READS_PER_NAME);
    expect(
      createCardYearTeamCache({ perName: NAMESAKE_TEAM_READS_PER_NAME * 10 }).perName,
    ).toBe(NAMESAKE_TEAM_READS_PER_NAME);
    expect(createCardYearTeamCache({ perName: 5 }).perName).toBe(5);
    expect(createCardYearTeamCache({ perName: 0 }).perName).toBe(1);
    expect(createCardYearTeamCache({ perName: -3 }).perName).toBe(1);
  });

  test("a transaction budget cannot be set below what one name may need", () => {
    // The guarantee behind "a name that starts fresh never defers": the
    // transaction's ceiling is at least a name's allowance.
    expect(CARD_YEAR_TEAM_READS_PER_TRANSACTION).toBeGreaterThanOrEqual(
      NAMESAKE_TEAM_READS_PER_NAME,
    );
  });
});

// ===========================================================================
// NEO-424 rule D — the Hall of Fame tie-break
// ===========================================================================

/** A "Bob Allen" with an explicit Hall of Fame flag; `insertBobAllen` has none. */
async function insertFamer(
  t: ReturnType<typeof convexTest>,
  sportId: Id<"selectorOptions">,
  hof: boolean,
  teamYears?: Array<{ teamId: Id<"teams">; fromYear: number; toYear?: number }>,
): Promise<Id<"players">> {
  return t.run(async (ctx) =>
    ctx.db.insert("players", {
      name: "Bob Allen",
      nameNormalized: "allen bob",
      sportId,
      ...(teamYears ? { teamYears } : {}),
      ...(hof ? { isHallOfFame: true } : {}),
      lastUpdated: Date.now(),
    }),
  );
}

describe("NEO-424: Hall of Fame breaks a tie only when nobody was active in the card's year", () => {
  test("an active namesake in the set year beats the Hall of Famer", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    const active = await insertFamer(t, sportId, false, [{ teamId: padres, fromYear: 2020 }]);
    await insertFamer(t, sportId, true, [{ teamId: padres, fromYear: 1951, toYear: 1966 }]);

    const resolved = await resolve(t, { sportId, cardYear: 2024 });
    expect(resolved.playerId).toBe(active);
    // The year did it, not fame: the gate must treat this as a silent link.
    expect(resolved.narrowedBy).toBe("cardYear");
  });

  test("two active namesakes and a retired Hall of Famer is still review", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    await insertFamer(t, sportId, false, [{ teamId: padres, fromYear: 2020 }]);
    await insertFamer(t, sportId, false, [{ teamId: padres, fromYear: 2022 }]);
    await insertFamer(t, sportId, true, [{ teamId: padres, fromYear: 1951, toYear: 1966 }]);

    const resolved = await resolve(t, { sportId, cardYear: 2024 });
    expect(resolved.matchCount).toBe(3);
    expect(resolved.playerId).toBeUndefined();
  });

  test("an active Hall of Famer and an active non-Famer is review: fame does not break an active tie", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    await insertFamer(t, sportId, true, [{ teamId: padres, fromYear: 2010 }]);
    await insertFamer(t, sportId, false, [{ teamId: padres, fromYear: 2020 }]);

    expect((await resolve(t, { sportId, cardYear: 2024 })).playerId).toBeUndefined();
  });

  test("two Hall of Famers, nobody active, is review", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    await insertFamer(t, sportId, true, [{ teamId: padres, fromYear: 1951, toYear: 1966 }]);
    await insertFamer(t, sportId, true, [{ teamId: padres, fromYear: 1930, toYear: 1945 }]);

    const resolved = await resolve(t, { sportId, cardYear: 2024 });
    expect(resolved.playerId).toBeUndefined();
    expect(resolved.candidatePlayerIds).toHaveLength(2);
  });

  test("no Hall of Famer among legends of a modern card is review", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    await insertFamer(t, sportId, false, [{ teamId: padres, fromYear: 1951, toYear: 1966 }]);
    await insertFamer(t, sportId, false, [{ teamId: padres, fromYear: 1930, toYear: 1945 }]);

    expect((await resolve(t, { sportId, cardYear: 2024 })).playerId).toBeUndefined();
  });

  test("with survivors, the pool is the survivors: a retired Hall of Famer outside them does not win", async () => {
    // Two namesakes with no dated career are never excluded by the year, so
    // both survive, and neither is KNOWN active. The third is a Hall of Famer
    // the year ruled out. Only the survivors are weighed, and neither is one.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    await insertFamer(t, sportId, false);
    await insertFamer(t, sportId, false);
    await insertFamer(t, sportId, true, [{ teamId: padres, fromYear: 1951, toYear: 1966 }]);

    expect((await resolve(t, { sportId, cardYear: 2024 })).playerId).toBeUndefined();
  });

  test("with survivors, a Hall of Famer among them wins", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    await insertFamer(t, sportId, false);
    const famer = await insertFamer(t, sportId, true);

    const resolved = await resolve(t, { sportId, cardYear: 2024 });
    expect(resolved.playerId).toBe(famer);
    expect(resolved.narrowedBy).toBe("hallOfFame");
  });

  test("a rival's stint on the card's team, in ANY year, holds the Hall of Famer back", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const famer = await insertFamer(t, sportId, true, [
      { teamId: cubs, fromYear: 1951, toYear: 1966 },
    ]);
    // The rival's Padres years are nowhere near the card's year.
    const rival = await insertFamer(t, sportId, false, [
      { teamId: padres, fromYear: 1930, toYear: 1937 },
    ]);

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });
    expect(resolved.playerId).not.toBe(famer);
    // NEO-490 — the card's team is the evidence, and only the rival ever
    // played for it, so rule 6b (career team) names him.
    expect(resolved.playerId).toBe(rival);
    expect(resolved.narrowedBy).toBe("careerTeam");
  });

  test("the Hall of Famer's OWN team on the card supports him, and a third team blocks nobody", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const mets = await insertTeam(t, sportId, "New York", "Mets", "mets new york");
    const famer = await insertFamer(t, sportId, true, [
      { teamId: cubs, fromYear: 1951, toYear: 1966 },
    ]);
    await insertFamer(t, sportId, false, [{ teamId: padres, fromYear: 1930, toYear: 1937 }]);

    for (const team of ["Chicago Cubs", "Cubs", "New York Mets"]) {
      const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: [team] });
      expect(resolved.playerId, team).toBe(famer);
    }
    void mets;
  });

  test("a rival whose stint points at a deleted team cannot block him", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const ghostTeam = await insertTeam(t, sportId, "Ghost", "Town", "ghost town");
    const famer = await insertFamer(t, sportId, true);
    await insertFamer(t, sportId, false, [{ teamId: ghostTeam, fromYear: 1930, toYear: 1937 }]);
    await t.run(async (ctx) => ctx.db.delete(ghostTeam));

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });
    expect(resolved.playerId).toBe(famer);
  });

  test("no card year means no Hall of Fame guess", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    await insertFamer(t, sportId, true);
    await insertFamer(t, sportId, false);

    expect((await resolve(t, { sportId })).playerId).toBeUndefined();
  });
});

describe("NEO-424: the commit prelude applies the Hall of Fame tie-break to a name with no review row", () => {
  test("a lone Hall of Famer gets the card, and the narrowing is logged by id", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, ids.sportId, "San Diego", "Padres", "diego padres san");
    const famer = await insertFamer(t, ids.sportId, true, [
      { teamId: padres, fromYear: 1951, toYear: 1966 },
    ]);
    await insertFamer(t, ids.sportId, false, [{ teamId: padres, fromYear: 1930, toYear: 1937 }]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const cards = await commit(t, ids, [makeCard({ players: ["Bob Allen"] })]);
      expect(cards[0].playerIds).toEqual([famer]);
      const lines = log.mock.calls
        .map((c) => String(c[0]))
        .filter((s) => s.includes("player_narrowed_by_hall_of_fame"));
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0])).toMatchObject({ playerId: famer, matchCount: 2 });
      expect(lines[0]).not.toContain("Bob Allen");
    } finally {
      log.mockRestore();
    }
    expect(await t.run(async (ctx) => ctx.db.query("players").collect())).toHaveLength(2);
  });

  test("a gate link to the other man beats the Hall of Fame tie-break", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedSetOfYear(t, "2024");
    await insertFamer(t, ids.sportId, true);
    const linkedByGate = await insertFamer(t, ids.sportId, false);

    const cards = await commit(t, ids, [makeCard({ players: ["Bob Allen"] })], [
      { kind: "player", name: "Bob Allen", playerId: linkedByGate, origin: "setHistory" },
    ]);
    expect(cards[0].playerIds).toEqual([linkedByGate]);
  });

  test("two Hall of Famers leave the card unlinked", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedSetOfYear(t, "2024");
    await insertFamer(t, ids.sportId, true);
    await insertFamer(t, ids.sportId, true);

    const cards = await commit(t, ids, [makeCard({ players: ["Bob Allen"] })]);
    expect(cards[0].playerIds ?? []).toEqual([]);
    expect(cards[0].pendingPlayerNames).toContain("Bob Allen");
  });
});

// ===========================================================================
// NEO-490 rule 6b — the career-team tie-break
// ===========================================================================

/** Stints long before any card year these tests use, so no span covers it. */
const LONG_AGO = { fromYear: 1930, toYear: 1937 };

describe("NEO-490: the career-team tie-break (rule 6b) names the one namesake who ever played for the card's team", () => {
  test("one career stint on the card's team wins, reported as careerTeam", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const onPadres = await insertBobAllen(t, sportId, [{ teamId: padres, ...LONG_AGO }]);
    await insertBobAllen(t, sportId, [{ teamId: cubs, ...LONG_AGO }]);

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBe(onPadres);
    expect(resolved.narrowedBy).toBe("careerTeam");
    expect(resolved.narrowedByCardYear).toBe(true);
  });

  test("a stint in ANY year counts, not only the card's year", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    await insertBobAllen(t, sportId, [{ teamId: cubs, fromYear: 1960, toYear: 1965 }]);
    const early = await insertBobAllen(t, sportId, [
      { teamId: cubs, fromYear: 1970, toYear: 1971 },
      { teamId: padres, fromYear: 1972, toYear: 1974 },
    ]);

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });
    expect(resolved.playerId).toBe(early);
  });

  test("a rival with no career on file sends the name to review", async () => {
    // A namesake with no stints has an unknown career, and unknown is not
    // absent: he could have played for the card's team too. (Two such rivals
    // here: a lone career-less namesake would be the year's only survivor and
    // win by rule 5, which is a different rule.)
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    await insertBobAllen(t, sportId, [{ teamId: padres, ...LONG_AGO }]);
    await insertBobAllen(t, sportId);
    await insertBobAllen(t, sportId);

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBeUndefined();
    expect(resolved.narrowedBy).toBeUndefined();
    expect(resolved.matchCount).toBe(3);
  });

  test("two namesakes who both played for the card's team go to review", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    await insertBobAllen(t, sportId, [{ teamId: padres, ...LONG_AGO }]);
    await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 1950, toYear: 1955 }]);

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBeUndefined();
    expect(resolved.matchCount).toBe(2);
  });

  test("two namesakes with stints on the card's team in different eras, among other clubs: rule 6b does not decide", async () => {
    // Collector review (NEO-490): the second Bob Allen reached the Padres
    // twenty years after the first, mid-way through a longer career. Each is
    // "a namesake who played for the card's team", so the career-team rule
    // has two answers and must give none; neither era is the card's year, so
    // no year rule can separate them either.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const mets = await insertTeam(t, sportId, "New York", "Mets", "mets new york");
    await insertBobAllen(t, sportId, [
      { teamId: padres, fromYear: 1972, toYear: 1975 },
      { teamId: cubs, fromYear: 1976, toYear: 1978 },
    ]);
    await insertBobAllen(t, sportId, [
      { teamId: mets, fromYear: 1990, toYear: 1993 },
      { teamId: cubs, fromYear: 1994, toYear: 1995 },
      { teamId: padres, fromYear: 1996, toYear: 1998 },
    ]);

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBeUndefined();
    expect(resolved.narrowedBy).toBeUndefined();
    expect(resolved.matchCount).toBe(2);

    // The narrowing itself, so the reason is pinned too, not only the gate.
    await t.run(async (ctx) => {
      const candidates = await ctx.db
        .query("players")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", "allen bob").eq("sportId", sportId),
        )
        .collect();
      const narrowed = await narrowSameNamePlayersByCardYear(ctx, candidates, {
        cardYear: 2024,
        cardTeamNames: ["San Diego Padres"],
      });
      expect(narrowed.playerId).toBeNull();
      expect(narrowed.viaCareerTeam).toBeUndefined();
      expect(narrowed.transactionBudgetExhausted).toBeUndefined();
    });
  });

  test("nobody ever played for the card's team: review", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const mets = await insertTeam(t, sportId, "New York", "Mets", "mets new york");
    await insertBobAllen(t, sportId, [{ teamId: cubs, ...LONG_AGO }]);
    await insertBobAllen(t, sportId, [{ teamId: mets, ...LONG_AGO }]);

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });
    expect(resolved.playerId).toBeUndefined();
  });

  test("a card naming no team never reaches it", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    await insertBobAllen(t, sportId, [{ teamId: padres, ...LONG_AGO }]);
    await insertBobAllen(t, sportId, [{ teamId: cubs, ...LONG_AGO }]);

    expect((await resolve(t, { sportId, cardYear: 2024 })).playerId).toBeUndefined();
  });

  test("when the Hall of Fame rule fires, 6b never runs", async () => {
    // The Hall of Famer's own team is on the card and no rival played there,
    // so rule 6 answers. Rule 6b would have named the same man, which is why
    // the REASON is what proves the order: hallOfFame, never careerTeam.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const famer = await insertFamer(t, sportId, true, [{ teamId: cubs, fromYear: 1951, toYear: 1966 }]);
    await insertFamer(t, sportId, false, [{ teamId: padres, ...LONG_AGO }]);

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Chicago Cubs"] });

    expect(resolved.playerId).toBe(famer);
    expect(resolved.narrowedBy).toBe("hallOfFame");
  });

  // NEO-861 changed this one: a lone survivor who never played for the card's
  // team no longer beats a rival who did (rule 5a). It still wins by rule 5
  // when the card's team is his own, even though a rival played there too.
  test("a lone year-survivor still wins by rule 5, even when a rival ever played for the card's team", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const active = await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 2020 }]);
    await insertBobAllen(t, sportId, [{ teamId: padres, ...LONG_AGO }]);

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBe(active);
    expect(resolved.narrowedBy).toBe("cardYear");
  });

  test.each([
    ["the nickname", "Padres"],
    ["the full name", "San Diego Padres"],
    ["the full name in another case", "san diego padres"],
  ])("the card naming the team by %s matches its stint", async (_label, cardTeam) => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const onPadres = await insertBobAllen(t, sportId, [{ teamId: padres, ...LONG_AGO }]);
    await insertBobAllen(t, sportId, [{ teamId: cubs, ...LONG_AGO }]);

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: [cardTeam] });
    expect(resolved.playerId).toBe(onPadres);
  });
});

describe("NEO-490: rule 6b is bounded, and a bound always means review", () => {
  /** `count` old teams "Club0".."Club<count-1>" in one sport. */
  async function seedClubs(
    t: ReturnType<typeof convexTest>,
    sportId: Id<"selectorOptions">,
    count: number,
  ) {
    const ids: Id<"teams">[] = [];
    for (let i = 0; i < count; i++) {
      ids.push(await insertTeam(t, sportId, `City${i}`, `Club${i}`, `city${i} club${i}`));
    }
    return ids;
  }

  /**
   * One namesake whose career covers `clubs` (the card names the LAST of
   * them), and a rival parked on the first club so he adds no consultation.
   */
  async function seedLongCareer(
    t: ReturnType<typeof convexTest>,
    sportId: Id<"selectorOptions">,
    clubs: Id<"teams">[],
  ) {
    const longCareer = await insertBobAllen(
      t,
      sportId,
      clubs.map((teamId) => ({ teamId, ...LONG_AGO })),
    );
    await insertBobAllen(t, sportId, [{ teamId: clubs[0], ...LONG_AGO }]);
    return longCareer;
  }

  test("a career past the old 24-team allowance still resolves", async () => {
    // NEO-873: the allowance was 24 and a 25-club career went to review.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const clubs = await seedClubs(t, sportId, 30);
    const longCareer = await seedLongCareer(t, sportId, clubs);

    const resolved = await resolve(t, {
      sportId,
      cardYear: 2024,
      cardTeamNames: [`City${clubs.length - 1} Club${clubs.length - 1}`],
    });

    expect(resolved.playerId).toBe(longCareer);
    expect(resolved.narrowedBy).toBe("careerTeam");
  });

  test("a name consulting exactly the per-name allowance still resolves", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const clubs = await seedClubs(t, sportId, 10);
    const longCareer = await seedLongCareer(t, sportId, clubs);

    const { narrowed } = await narrowWith(t, sportId, {
      cardYear: 2024,
      cardTeamNames: ["City9 Club9"],
      cache: createCardYearTeamCache({ perName: clubs.length }),
    });

    expect(narrowed).toMatchObject({ playerId: longCareer, viaCareerTeam: true });
  });

  test("one team past the per-name allowance is review, never a guess on half the careers", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const clubs = await seedClubs(t, sportId, 10);
    await seedLongCareer(t, sportId, clubs);

    const { narrowed } = await narrowWith(t, sportId, {
      cardYear: 2024,
      cardTeamNames: ["City9 Club9"],
      cache: createCardYearTeamCache({ perName: clubs.length - 1 }),
    });

    expect(narrowed.playerId).toBeNull();
    expect(narrowed.viaCareerTeam).toBeUndefined();
  });

  test("when rule 4's allowance is already blown, 6b does not run", async () => {
    // Twelve concurrent stints in the card's year, the card names the twelfth,
    // and rule 4's allowance (lowered to 8) cannot cover them. 6b reads the
    // same career and WOULD name him (the only one on that team; its own
    // allowance, left at full, covers it), so a null proves it stood down.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1994");
    const clubs = await seedClubs(t, sportId, 12);
    const other = await insertTeam(t, sportId, "Elsewhere", "Nine", "elsewhere nine");
    const twelve = await insertBobAllen(
      t,
      sportId,
      clubs.map((teamId) => ({ teamId, fromYear: 1990, toYear: 1999 })),
    );
    await insertBobAllen(t, sportId, [{ teamId: other, fromYear: 1993, toYear: 1995 }]);

    const standing = await narrowWith(t, sportId, {
      cardYear: 1994,
      cardTeamNames: ["City11 Club11"],
    });
    expect(standing.narrowed.playerId).toBe(twelve);

    const { narrowed } = await narrowWith(t, sportId, {
      cardYear: 1994,
      cardTeamNames: ["City11 Club11"],
      cache: createCardYearTeamCache({ perName: 8 }),
    });
    expect(narrowed.playerId).toBeNull();
    expect(narrowed.viaCareerTeam).toBeUndefined();
  });

  test("a spent shared cache defers the name whole, reading nothing", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    await insertBobAllen(t, sportId, [{ teamId: padres, ...LONG_AGO }]);
    await insertBobAllen(t, sportId, [{ teamId: cubs, ...LONG_AGO }]);

    await t.run(async (ctx) => {
      const cache = createCardYearTeamCache({ budget: 2 });
      cache.reads = 2;
      const candidates = await ctx.db
        .query("players")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", "allen bob").eq("sportId", sportId),
        )
        .collect();

      const narrowed = await narrowSameNamePlayersByCardYear(ctx, candidates, {
        cardYear: 2024,
        cardTeamNames: ["Padres"],
        teamCache: cache,
      });

      expect(narrowed.transactionBudgetExhausted).toBe(true);
      expect(narrowed.playerId).toBeNull();
      expect(narrowed.viaCareerTeam).toBeUndefined();
      expect(cache.reads).toBe(2);
    });
  });

  test("a fresh shared cache lets it answer and meters its reads", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const onPadres = await insertBobAllen(t, sportId, [{ teamId: padres, ...LONG_AGO }]);
    await insertBobAllen(t, sportId, [{ teamId: cubs, ...LONG_AGO }]);

    await t.run(async (ctx) => {
      const cache = createCardYearTeamCache();
      const candidates = await ctx.db
        .query("players")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", "allen bob").eq("sportId", sportId),
        )
        .collect();

      const narrowed = await narrowSameNamePlayersByCardYear(ctx, candidates, {
        cardYear: 2024,
        cardTeamNames: ["Padres"],
        teamCache: cache,
      });

      expect(narrowed).toMatchObject({ playerId: onPadres, viaCareerTeam: true });
      expect(cache.reads).toBeGreaterThan(0);
    });
  });
});

// ===========================================================================
// NEO-574 — rule 6b shares the career-coverage rule
// ===========================================================================

describe("NEO-574: rule 6b counts a stint only when it began by the card's year, and matches teams by franchise", () => {
  async function insertTeamIn(
    t: ReturnType<typeof convexTest>,
    sportId: Id<"selectorOptions">,
    location: string,
    name: string,
    nameNormalized: string,
    franchiseId?: Id<"franchises">,
  ): Promise<Id<"teams">> {
    return t.run(async (ctx) =>
      ctx.db.insert("teams", {
        location,
        name,
        nameNormalized,
        sportId,
        ...(franchiseId ? { franchiseId } : {}),
        lastUpdated: Date.now(),
      }),
    );
  }

  test("a namesake whose only stint with the card's team begins AFTER the card year is not linked", async () => {
    // The prospect case (Jason, 2026-11-16: strict). Before NEO-574 this
    // linked him, because "any year" counted the 2030 stint.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 2030, toYear: 2032 }]);
    await insertBobAllen(t, sportId, [{ teamId: cubs, ...LONG_AGO }]);

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBeUndefined();
    expect(resolved.narrowedBy).toBeUndefined();
    expect(resolved.matchCount).toBe(2);
  });

  test("a stint beginning in the card's own year counts", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    // Starts 2024 and ends 2024: the career span covers the year, but the
    // namesake is one of two survivors only if the other is active too.
    const onPadres = await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 2024, toYear: 2024 }]);
    await insertBobAllen(t, sportId, [{ teamId: cubs, fromYear: 2024, toYear: 2024 }]);

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });

    // Rule 4 (the team in the card's year) answers first; either way the
    // namesake on the Padres is the one.
    expect(resolved.playerId).toBe(onPadres);
  });

  test("an undated stint counts toward the card's team", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const onPadres = await insertBobAllen(t, sportId, [{ teamId: padres }]);
    await insertBobAllen(t, sportId, [{ teamId: cubs }]);

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBe(onPadres);
    expect(resolved.narrowedBy).toBe("careerTeam");
  });

  test("a stint on another row of the card team's FRANCHISE counts", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1999");
    const franchiseId = await t.run(async (ctx) =>
      ctx.db.insert("franchises", {
        name: "Titans / Oilers",
        nameNormalized: "oilers titans",
        sportId,
        lastUpdated: Date.now(),
      }),
    );
    const oilers = await insertTeamIn(t, sportId, "Houston", "Oilers", "houston oilers", franchiseId);
    await insertTeamIn(t, sportId, "Tennessee", "Titans", "tennessee titans", franchiseId);
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const oiler = await insertBobAllen(t, sportId, [{ teamId: oilers, ...LONG_AGO }]);
    await insertBobAllen(t, sportId, [{ teamId: cubs, ...LONG_AGO }]);

    const resolved = await resolve(t, { sportId, cardYear: 1999, cardTeamNames: ["Tennessee Titans"] });

    expect(resolved.playerId).toBe(oiler);
    expect(resolved.narrowedBy).toBe("careerTeam");
  });

  test("without the franchise link the same names do not match", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1999");
    const oilers = await insertTeamIn(t, sportId, "Houston", "Oilers", "houston oilers");
    await insertTeamIn(t, sportId, "Tennessee", "Titans", "tennessee titans");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    await insertBobAllen(t, sportId, [{ teamId: oilers, ...LONG_AGO }]);
    await insertBobAllen(t, sportId, [{ teamId: cubs, ...LONG_AGO }]);

    const resolved = await resolve(t, { sportId, cardYear: 1999, cardTeamNames: ["Tennessee Titans"] });

    expect(resolved.playerId).toBeUndefined();
  });

  test("the franchise leg is off without a sport, and its rows are metered on the shared cache", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1999");
    const franchiseId = await t.run(async (ctx) =>
      ctx.db.insert("franchises", {
        name: "Titans / Oilers",
        nameNormalized: "oilers titans",
        sportId,
        lastUpdated: Date.now(),
      }),
    );
    const oilers = await insertTeamIn(t, sportId, "Houston", "Oilers", "houston oilers", franchiseId);
    await insertTeamIn(t, sportId, "Tennessee", "Titans", "tennessee titans", franchiseId);
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    const oiler = await insertBobAllen(t, sportId, [{ teamId: oilers, ...LONG_AGO }]);
    await insertBobAllen(t, sportId, [{ teamId: cubs, ...LONG_AGO }]);

    await t.run(async (ctx) => {
      const candidates = await ctx.db
        .query("players")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", "allen bob").eq("sportId", sportId),
        )
        .collect();
      const without = await narrowSameNamePlayersByCardYear(ctx, candidates, {
        cardYear: 1999,
        cardTeamNames: ["Tennessee Titans"],
      });
      expect(without.playerId).toBeNull();

      const cache = createCardYearTeamCache();
      const withSport = await narrowSameNamePlayersByCardYear(ctx, candidates, {
        cardYear: 1999,
        cardTeamNames: ["Tennessee Titans"],
        sportId,
        teamCache: cache,
      });
      expect(withSport).toMatchObject({ playerId: oiler, viaCareerTeam: true });
      // The franchise leg's printed-team lookup was charged to the meter, and
      // a second name printing the same team pays for it once.
      const afterFirst = cache.reads;
      expect(afterFirst).toBeGreaterThan(0);
      await narrowSameNamePlayersByCardYear(ctx, candidates, {
        cardYear: 1999,
        cardTeamNames: ["Tennessee Titans"],
        sportId,
        teamCache: cache,
      });
      expect(cache.reads).toBe(afterFirst);
    });
  });

  test("a rival whose only stint on the card's team begins after the card does not block the link", async () => {
    // The mirror of the prospect case: the namesake who played for the club in
    // the past is the one; a rival who joins it years later is not "also on
    // that team" as of the card.
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const veteran = await insertBobAllen(t, sportId, [{ teamId: padres, ...LONG_AGO }]);
    await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 2031, toYear: 2033 }]);

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBe(veteran);
    expect(resolved.narrowedBy).toBe("careerTeam");
  });
});

describe("NEO-574 adversarial: rule 6b's exactly-one guard holds under the widened matching", () => {
  async function franchiseOf(t: ReturnType<typeof convexTest>, sportId: Id<"selectorOptions">) {
    return t.run(async (ctx) =>
      ctx.db.insert("franchises", {
        name: "Titans / Oilers",
        nameNormalized: "oilers titans",
        sportId,
        lastUpdated: Date.now(),
      }),
    );
  }
  async function teamOf(
    t: ReturnType<typeof convexTest>,
    sportId: Id<"selectorOptions">,
    location: string,
    name: string,
    franchiseId?: Id<"franchises">,
  ) {
    return t.run(async (ctx) =>
      ctx.db.insert("teams", {
        location,
        name,
        nameNormalized: `${location} ${name}`.toLowerCase().split(" ").sort().join(" "),
        sportId,
        ...(franchiseId ? { franchiseId } : {}),
        lastUpdated: Date.now(),
      }),
    );
  }

  test("two namesakes on DIFFERENT rows of the card team's franchise are both covered: review, not a pick", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1999");
    const franchiseId = await franchiseOf(t, sportId);
    const oilers = await teamOf(t, sportId, "Houston", "Oilers", franchiseId);
    const titans = await teamOf(t, sportId, "Tennessee", "Titans", franchiseId);
    await insertBobAllen(t, sportId, [{ teamId: oilers, ...LONG_AGO }]);
    await insertBobAllen(t, sportId, [{ teamId: titans, ...LONG_AGO }]);

    const resolved = await resolve(t, { sportId, cardYear: 1999, cardTeamNames: ["Tennessee Titans"] });

    expect(resolved.playerId).toBeUndefined();
    expect(resolved.narrowedBy).toBeUndefined();
  });

  test("a franchise-row stint that begins after the card year does not cover it", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1999");
    const franchiseId = await franchiseOf(t, sportId);
    const oilers = await teamOf(t, sportId, "Houston", "Oilers", franchiseId);
    await teamOf(t, sportId, "Tennessee", "Titans", franchiseId);
    const cubs = await teamOf(t, sportId, "Chicago", "Cubs");
    await insertBobAllen(t, sportId, [{ teamId: oilers, fromYear: 2005, toYear: 2006 }]);
    await insertBobAllen(t, sportId, [{ teamId: cubs, ...LONG_AGO }]);

    const resolved = await resolve(t, { sportId, cardYear: 1999, cardTeamNames: ["Tennessee Titans"] });

    expect(resolved.playerId).toBeUndefined();
  });

  test("a bare printed nickname shared by two clubs matches both namesakes: review", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1995");
    const lsu = await teamOf(t, sportId, "LSU", "Tigers");
    const auburn = await teamOf(t, sportId, "Auburn", "Tigers");
    await insertBobAllen(t, sportId, [{ teamId: lsu, ...LONG_AGO }]);
    await insertBobAllen(t, sportId, [{ teamId: auburn, ...LONG_AGO }]);

    const resolved = await resolve(t, { sportId, cardYear: 1995, cardTeamNames: ["Tigers"] });

    expect(resolved.playerId).toBeUndefined();
  });

  test("an undated stint on the card's team makes a second namesake a rival: review", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await teamOf(t, sportId, "San Diego", "Padres");
    // Two undated careers: unknown spans are never excluded, so rules 4-5
    // cannot pick, and both "have a stint" on the card's team.
    for (let i = 0; i < 2; i++) {
      await t.run(async (ctx) =>
        ctx.db.insert("players", {
          name: "Bob Allen",
          nameNormalized: "allen bob",
          sportId,
          teamYears: [{ teamId: padres }],
          lastUpdated: Date.now(),
        }),
      );
    }

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBeUndefined();
  });

  test("a stint whose team row was deleted covers nothing and does not make the player a rival", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "2024");
    const padres = await teamOf(t, sportId, "San Diego", "Padres");
    const gone = await teamOf(t, sportId, "Gone", "Ghosts");
    const onPadres = await insertBobAllen(t, sportId, [{ teamId: padres, ...LONG_AGO }]);
    await insertBobAllen(t, sportId, [{ teamId: gone, ...LONG_AGO }]);
    await t.run(async (ctx) => ctx.db.delete(gone));

    const resolved = await resolve(t, { sportId, cardYear: 2024, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBe(onPadres);
  });
});

// ===========================================================================
// NEO-792 (Q3): a player's own career years help pick between namesakes
// ===========================================================================

describe("NEO-792: careerYears decide between same-name players with no teams", () => {
  const THIS_YEAR = new Date().getFullYear();

  async function insertAllen(
    t: ReturnType<typeof convexTest>,
    sportId: Id<"selectorOptions">,
    careerYears?: { from?: number; to?: number },
  ): Promise<Id<"players">> {
    return t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Bob Allen",
        nameNormalized: "allen bob",
        sportId,
        ...(careerYears ? { careerYears } : {}),
        lastUpdated: Date.now(),
      }),
    );
  }

  test("neither has career years: review", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    await insertAllen(t, sportId);
    await insertAllen(t, sportId);

    const resolved = await resolve(t, { sportId, cardYear: 1990 });
    expect(resolved.matchCount).toBe(2);
    expect(resolved.playerId).toBeUndefined();
  });

  test("both in range: review", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    await insertAllen(t, sportId, { from: 1985, to: 1995 });
    await insertAllen(t, sportId, { from: 1988, to: 1992 });

    const resolved = await resolve(t, { sportId, cardYear: 1990 });
    expect(resolved.matchCount).toBe(2);
    expect(resolved.playerId).toBeUndefined();
  });

  test("a card two years after the career still survives; three years after is excluded", async () => {
    // The rival is in range for both cards, so the answer is the survivor count.
    const t = convexTest(schema, modules);
    const early = await seedSetOfYear(t, "1992");
    await insertAllen(t, early.sportId, { from: 1975, to: 1990 });
    await insertAllen(t, early.sportId, { from: 1980, to: 2020 });
    // to + 2: both survive, so it is a tie and goes to review.
    expect((await resolve(t, { sportId: early.sportId, cardYear: 1992 })).playerId).toBeUndefined();

    const late = convexTest(schema, modules);
    const lateSet = await seedSetOfYear(late, "1993");
    await insertAllen(late, lateSet.sportId, { from: 1975, to: 1990 });
    const stillOn = await insertAllen(late, lateSet.sportId, { from: 1980, to: 2020 });
    // to + 3: the retired one is out, the other links.
    const resolved = await resolve(late, { sportId: lateSet.sportId, cardYear: 1993 });
    expect(resolved.playerId).toBe(stillOn);
    expect(resolved.narrowedByCardYear).toBe(true);
  });

  test("a card two years before the career still survives; three years before is excluded", async () => {
    const t = convexTest(schema, modules);
    const near = await seedSetOfYear(t, "1988");
    await insertAllen(t, near.sportId, { from: 1990, to: 2005 });
    await insertAllen(t, near.sportId, { from: 1970, to: 2000 });
    // from - 2: both survive, so it is a tie and goes to review.
    expect((await resolve(t, { sportId: near.sportId, cardYear: 1988 })).playerId).toBeUndefined();

    const far = convexTest(schema, modules);
    const farSet = await seedSetOfYear(far, "1987");
    await insertAllen(far, farSet.sportId, { from: 1990, to: 2005 });
    const earlier = await insertAllen(far, farSet.sportId, { from: 1970, to: 2000 });
    // from - 3: the one who had not started is out, the other links.
    const resolved = await resolve(far, { sportId: farSet.sportId, cardYear: 1987 });
    expect(resolved.playerId).toBe(earlier);
    expect(resolved.narrowedByCardYear).toBe(true);
  });

  test("an open `to` covers this year", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, String(THIS_YEAR));
    await insertAllen(t, sportId, { from: 1950, to: 1965 });
    const active = await insertAllen(t, sportId, { from: 1999 });

    const resolved = await resolve(t, { sportId, cardYear: THIS_YEAR });
    expect(resolved.playerId).toBe(active);
  });

  test("one in range and one out: the one in range", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    const inRange = await insertAllen(t, sportId, { from: 1985, to: 1995 });
    await insertAllen(t, sportId, { from: 1930, to: 1937 });

    const resolved = await resolve(t, { sportId, cardYear: 1990 });
    expect(resolved.playerId).toBe(inRange);
    expect(resolved.narrowedByCardYear).toBe(true);
  });

  test("one out and the other undated: the undated one (rule 5, as in production)", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    await insertAllen(t, sportId, { from: 1930, to: 1937 });
    const undated = await insertAllen(t, sportId);

    const resolved = await resolve(t, { sportId, cardYear: 1990 });
    expect(resolved.playerId).toBe(undated);
  });

  test("a `to` with no `from` carries no year evidence", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    await insertAllen(t, sportId, { to: 1937 });
    await insertAllen(t, sportId, { from: 1985, to: 1995 });

    // The first has no usable span, so it is never excluded: both stand.
    expect((await resolve(t, { sportId, cardYear: 1990 })).playerId).toBeUndefined();
  });

  test("a team-sport player with stints and no careerYears is decided as before", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "diego padres san");
    const modern = await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 1986, toYear: 1994 }]);
    await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 1930, toYear: 1937 }]);

    const resolved = await resolve(t, { sportId, cardYear: 1990 });
    expect(resolved.playerId).toBe(modern);
  });

  test("the \"active that year\" marker follows careerYears too", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedSetOfYear(t, "1990");
    const inRange = await insertAllen(t, sportId, { from: 1985, to: 1995 });
    const retired = await insertAllen(t, sportId, { from: 1930, to: 1937 });
    const bare = await insertAllen(t, sportId);

    const candidates = await t.run(async (ctx) =>
      buildExistingPlayerCandidatesForIds(ctx, [inRange, retired, bare], {
        name: "Bob Allen",
        cardYear: 1990,
      }),
    );
    const byId = new Map(candidates.map((c) => [c.playerId, c]));
    expect(byId.get(inRange)!.activeInSetYear).toBe(true);
    expect(byId.get(retired)!.activeInSetYear).toBeUndefined();
    expect(byId.get(bare)!.activeInSetYear).toBeUndefined();
  });
});

// ===========================================================================
// NEO-861 — rule 5a: the card's team beats a lone active namesake
// ===========================================================================

describe("NEO-861: the card's team picks the right same-name player when only one namesake is active", () => {
  /** A set of 2026: the active namesake is a current college player. */
  const ACTIVE = { fromYear: 2022, toYear: 2027 };
  const LEGEND = { fromYear: 1994, toYear: 2001 };

  async function candidatesOf(
    ctx: Parameters<Parameters<ReturnType<typeof convexTest>["run"]>[0]>[0],
    sportId: Id<"selectorOptions">,
  ) {
    return ctx.db
      .query("players")
      .withIndex("by_name_normalized_and_sport_id", (q) =>
        q.eq("nameNormalized", "allen bob").eq("sportId", sportId),
      )
      .collect();
  }

  /** The narrowing itself, with its cache, so reads and the flag are visible. */
  async function narrow(
    t: ReturnType<typeof convexTest>,
    sportId: Id<"selectorOptions">,
    opts: {
      cardTeamNames?: string[];
      cache?: ReturnType<typeof createCardYearTeamCache>;
      withSport?: boolean;
    },
  ) {
    const cache = opts.cache ?? createCardYearTeamCache();
    const narrowed = await t.run(async (ctx) =>
      narrowSameNamePlayersByCardYear(ctx, await candidatesOf(ctx, sportId), {
        cardYear: 2026,
        ...(opts.cardTeamNames ? { cardTeamNames: opts.cardTeamNames } : {}),
        teamCache: cache,
        ...(opts.withSport ? { sportId } : {}),
      }),
    );
    return { narrowed, cache };
  }

  async function seedTwoClubs(t: ReturnType<typeof convexTest>) {
    const { sportId } = await seedSetOfYear(t, "2026");
    const padres = await insertTeam(t, sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
    return { sportId, padres, cubs };
  }

  test("the legend on the card's team links, shown as careerTeam, over the active college namesake", async () => {
    const t = convexTest(schema, modules);
    const { sportId, padres, cubs } = await seedTwoClubs(t);
    const active = await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
    const legend = await insertBobAllen(t, sportId, [{ teamId: padres, ...LEGEND }]);

    const resolved = await resolve(t, { sportId, cardYear: 2026, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBe(legend);
    expect(resolved.playerId).not.toBe(active);
    expect(resolved.narrowedBy).toBe("careerTeam");
    expect(resolved.narrowedByCardYear).toBe(true);
    expect(resolved.matchCount).toBe(2);

    const { narrowed } = await narrow(t, sportId, { cardTeamNames: ["San Diego Padres"] });
    expect(narrowed).toMatchObject({
      playerId: legend,
      activePlayerIds: [active],
      viaCareerTeam: true,
    });
  });

  test("nobody on file played for the card's team: the active namesake links as before", async () => {
    const t = convexTest(schema, modules);
    const { sportId, cubs } = await seedTwoClubs(t);
    const mets = await insertTeam(t, sportId, "New York", "Mets", "mets new york");
    const active = await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
    await insertBobAllen(t, sportId, [{ teamId: mets, ...LEGEND }]);

    const resolved = await resolve(t, { sportId, cardYear: 2026, cardTeamNames: ["Padres"] });
    expect(resolved.playerId).toBe(active);
    expect(resolved.narrowedBy).toBe("cardYear");

    const { narrowed } = await narrow(t, sportId, { cardTeamNames: ["Padres"] });
    expect(narrowed.viaCareerTeam).toBeUndefined();
    expect(narrowed.playerId).toBe(active);
  });

  test("the active namesake played for the card's team: he links, even when the legend did too", async () => {
    const t = convexTest(schema, modules);
    const { sportId, padres } = await seedTwoClubs(t);
    const active = await insertBobAllen(t, sportId, [{ teamId: padres, ...ACTIVE }]);
    await insertBobAllen(t, sportId, [{ teamId: padres, ...LEGEND }]);

    const resolved = await resolve(t, { sportId, cardYear: 2026, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBe(active);
    expect(resolved.narrowedBy).toBe("cardYear");
  });

  test("the active namesake's first stint with the team begins the year after the card: he still links", async () => {
    // The prospect case: inside the two-year tolerance, so he is the survivor,
    // and "never played for the team" counts stints that begin after the card.
    const t = convexTest(schema, modules);
    const { sportId, padres } = await seedTwoClubs(t);
    const prospect = await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 2027, toYear: 2030 }]);
    await insertBobAllen(t, sportId, [{ teamId: padres, ...LEGEND }]);

    const resolved = await resolve(t, { sportId, cardYear: 2026, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBe(prospect);
    expect(resolved.narrowedBy).toBe("cardYear");
    const { narrowed } = await narrow(t, sportId, { cardTeamNames: ["Padres"] });
    expect(narrowed.viaCareerTeam).toBeUndefined();
  });

  test("two others played for the card's team: the active namesake links", async () => {
    const t = convexTest(schema, modules);
    const { sportId, padres, cubs } = await seedTwoClubs(t);
    const active = await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
    await insertBobAllen(t, sportId, [{ teamId: padres, ...LEGEND }]);
    await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 1970, toYear: 1975 }]);

    const resolved = await resolve(t, { sportId, cardYear: 2026, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBe(active);
    expect(resolved.narrowedBy).toBe("cardYear");
  });

  test("another namesake whose only stint with the team begins after the card's year does not count: the active namesake links", async () => {
    const t = convexTest(schema, modules);
    const { sportId, padres, cubs } = await seedTwoClubs(t);
    const active = await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
    await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 2030, toYear: 2032 }]);

    const resolved = await resolve(t, { sportId, cardYear: 2026, cardTeamNames: ["Padres"] });

    expect(resolved.playerId).toBe(active);
    expect(resolved.narrowedBy).toBe("cardYear");
  });

  test("a rival with no teams on file: the active namesake links, and no team is read", async () => {
    // Unknown is not absent: a namesake whose career is only a span of years
    // (no teams) might have played for the card's team too. He is outside the
    // card's window, so the active namesake is the lone survivor, and the
    // rule stands down rather than guess.
    const t = convexTest(schema, modules);
    const { sportId, padres, cubs } = await seedTwoClubs(t);
    const active = await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
    await insertBobAllen(t, sportId, [{ teamId: padres, ...LEGEND }]);
    await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Bob Allen",
        nameNormalized: "allen bob",
        sportId,
        careerYears: { from: 1930, to: 1937 },
        lastUpdated: Date.now(),
      }),
    );

    const { narrowed, cache } = await narrow(t, sportId, { cardTeamNames: ["Padres"] });

    expect(narrowed).toMatchObject({ playerId: active, activePlayerIds: [active] });
    expect(narrowed.viaCareerTeam).toBeUndefined();
    expect(cache.reads).toBe(0);
  });

  test("a lone survivor with no known years keeps today's answer and reads nothing", async () => {
    const t = convexTest(schema, modules);
    const { sportId, padres } = await seedTwoClubs(t);
    const unknown = await insertBobAllen(t, sportId);
    await insertBobAllen(t, sportId, [{ teamId: padres, ...LEGEND }]);

    const { narrowed, cache } = await narrow(t, sportId, { cardTeamNames: ["Padres"] });

    expect(narrowed).toMatchObject({ playerId: unknown, activePlayerIds: [] });
    expect(narrowed.viaCareerTeam).toBeUndefined();
    expect(cache.reads).toBe(0);
  });

  test("a card naming no team: today's answer, zero team reads", async () => {
    const t = convexTest(schema, modules);
    const { sportId, padres, cubs } = await seedTwoClubs(t);
    const active = await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
    await insertBobAllen(t, sportId, [{ teamId: padres, ...LEGEND }]);

    const { narrowed, cache } = await narrow(t, sportId, {});

    expect(narrowed).toMatchObject({ playerId: active });
    expect(narrowed.viaCareerTeam).toBeUndefined();
    expect(cache.reads).toBe(0);
  });

  test("the legend's stint is on another row of the card team's franchise: he links", async () => {
    const t = convexTest(schema, modules);
    const { sportId, cubs } = await seedTwoClubs(t);
    const franchiseId = await t.run(async (ctx) =>
      ctx.db.insert("franchises", {
        name: "Titans / Oilers",
        nameNormalized: "oilers titans",
        sportId,
        lastUpdated: Date.now(),
      }),
    );
    const [oilers] = await t.run(async (ctx) => {
      const make = (location: string, name: string, nameNormalized: string) =>
        ctx.db.insert("teams", {
          location,
          name,
          nameNormalized,
          sportId,
          franchiseId,
          lastUpdated: Date.now(),
        });
      return [
        await make("Houston", "Oilers", "houston oilers"),
        await make("Tennessee", "Titans", "tennessee titans"),
      ];
    });
    const active = await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
    const legend = await insertBobAllen(t, sportId, [{ teamId: oilers, ...LEGEND }]);

    const withSport = await narrow(t, sportId, {
      cardTeamNames: ["Tennessee Titans"],
      withSport: true,
    });
    expect(withSport.narrowed).toMatchObject({ playerId: legend, viaCareerTeam: true });

    // Without the sport there is no franchise leg, so nobody is on the team.
    const withoutSport = await narrow(t, sportId, { cardTeamNames: ["Tennessee Titans"] });
    expect(withoutSport.narrowed.playerId).toBe(active);
    expect(withoutSport.narrowed.viaCareerTeam).toBeUndefined();
  });

  test("a spent shared budget defers the name whole; a fresh cache then answers", async () => {
    const t = convexTest(schema, modules);
    const { sportId, padres, cubs } = await seedTwoClubs(t);
    const active = await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
    const legend = await insertBobAllen(t, sportId, [{ teamId: padres, ...LEGEND }]);

    const spent = createCardYearTeamCache({ budget: 2 });
    spent.reads = 2;
    const deferred = await narrow(t, sportId, { cardTeamNames: ["Padres"], cache: spent });
    // A caller that cannot defer leaves the card unlinked.
    expect(deferred.narrowed.transactionBudgetExhausted).toBe(true);
    // NEO-873: nobody, not the survivor: that would be rule 5's answer standing
    // in for a rule that could not read its evidence.
    expect(deferred.narrowed.playerId).toBeNull();
    expect(deferred.narrowed.viaCareerTeam).toBeUndefined();
    expect(spent.reads).toBe(2);

    const fresh = await narrow(t, sportId, { cardTeamNames: ["Padres"] });
    expect(fresh.narrowed).toMatchObject({ playerId: legend, viaCareerTeam: true });
    expect(fresh.narrowed.transactionBudgetExhausted).toBeUndefined();
  });

  describe("a blown allowance never moves the link off the active namesake", () => {
    async function seedClubs(
      t: ReturnType<typeof convexTest>,
      sportId: Id<"selectorOptions">,
      count: number,
    ) {
      const ids: Id<"teams">[] = [];
      for (let i = 0; i < count; i++) {
        ids.push(await insertTeam(t, sportId, `City${i}`, `Club${i}`, `city${i} club${i}`));
      }
      return ids;
    }

    test("a legend whose career is past the old 24-team allowance still links", async () => {
      const t = convexTest(schema, modules);
      const { sportId, cubs } = await seedTwoClubs(t);
      const clubs = await seedClubs(t, sportId, 30);
      await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
      const legend = await insertBobAllen(
        t,
        sportId,
        clubs.map((teamId) => ({ teamId, fromYear: 1930, toYear: 1937 })),
      );

      const { narrowed } = await narrow(t, sportId, {
        cardTeamNames: [`City${clubs.length - 1} Club${clubs.length - 1}`],
      });

      expect(narrowed).toMatchObject({ playerId: legend, viaCareerTeam: true });
    });

    test("the other namesake's career is the one that blows: nobody links, not the survivor", async () => {
      const t = convexTest(schema, modules);
      const { sportId, cubs } = await seedTwoClubs(t);
      const exact = await seedClubs(t, sportId, 10);
      await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
      const legend = await insertBobAllen(
        t,
        sportId,
        exact.map((teamId) => ({ teamId, fromYear: 1930, toYear: 1937 })),
      );
      const last = `City${exact.length - 1} Club${exact.length - 1}`;
      // Both careers are read: the survivor's one club plus the legend's ten.
      const careers = exact.length + 1;

      // Exactly the allowance still answers.
      const atAllowance = await narrow(t, sportId, {
        cardTeamNames: [last],
        cache: createCardYearTeamCache({ perName: careers }),
      });
      expect(atAllowance.narrowed).toMatchObject({ playerId: legend, viaCareerTeam: true });

      // One short of it cannot read the legend whole, so nobody is linked: the
      // survivor would be rule 5's answer from a partial read.
      const blown = await narrow(t, sportId, {
        cardTeamNames: [last],
        cache: createCardYearTeamCache({ perName: careers - 1 }),
      });
      expect(blown.narrowed.playerId).toBeNull();
      expect(blown.narrowed.viaCareerTeam).toBeUndefined();
    });

    test("the survivor's own career blows: nobody links, not the survivor and not the legend", async () => {
      const t = convexTest(schema, modules);
      const { sportId, padres } = await seedTwoClubs(t);
      const clubs = await seedClubs(t, sportId, 10);
      await insertBobAllen(
        t,
        sportId,
        clubs.map((teamId) => ({ teamId, ...ACTIVE })),
      );
      const legend = await insertBobAllen(t, sportId, [{ teamId: padres, ...LEGEND }]);

      // Control: with the full allowance the legend on the card's team links.
      const whole = await narrow(t, sportId, { cardTeamNames: ["Padres"] });
      expect(whole.narrowed).toMatchObject({ playerId: legend, viaCareerTeam: true });

      const { narrowed } = await narrow(t, sportId, {
        cardTeamNames: ["Padres"],
        cache: createCardYearTeamCache({ perName: 5 }),
      });

      expect(narrowed.playerId).toBeNull();
      expect(narrowed.viaCareerTeam).toBeUndefined();
    });
  });

  test("the commit prelude links the legend the card's team names, not the active namesake", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedSetOfYear(t, "2026");
    const padres = await insertTeam(t, ids.sportId, "San Diego", "Padres", "padres san diego");
    const cubs = await insertTeam(t, ids.sportId, "Chicago", "Cubs", "chicago cubs");
    await insertBobAllen(t, ids.sportId, [{ teamId: cubs, ...ACTIVE }]);
    const legend = await insertBobAllen(t, ids.sportId, [{ teamId: padres, ...LEGEND }]);

    const cards = await commit(t, ids, [
      makeCard({ players: ["Bob Allen"], teams: ["San Diego Padres"] }),
    ]);

    expect(cards).toHaveLength(1);
    expect(cards[0].playerIds).toEqual([legend]);
  });

  test("the commit prelude keeps the active namesake when nobody on file played for the card's team", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedSetOfYear(t, "2026");
    const cubs = await insertTeam(t, ids.sportId, "Chicago", "Cubs", "chicago cubs");
    const mets = await insertTeam(t, ids.sportId, "New York", "Mets", "mets new york");
    await insertTeam(t, ids.sportId, "San Diego", "Padres", "padres san diego");
    const active = await insertBobAllen(t, ids.sportId, [{ teamId: cubs, ...ACTIVE }]);
    await insertBobAllen(t, ids.sportId, [{ teamId: mets, ...LEGEND }]);

    const cards = await commit(t, ids, [
      makeCard({ players: ["Bob Allen"], teams: ["San Diego Padres"] }),
    ]);

    expect(cards[0].playerIds).toEqual([active]);
  });


  describe("several cards print different teams beside one name (the pooled team list)", () => {
    // Card 1 "Bob Allen, Mets": the active namesake just moved and nobody on
    // file was a Met. Card 2 "Bob Allen, Padres": the legend was a Padre. The
    // name's pool is both teams, and the legend must not take either card.
    async function seedPool(t: ReturnType<typeof convexTest>) {
      const ids = await seedSetOfYear(t, "2026");
      const padres = await insertTeam(t, ids.sportId, "San Diego", "Padres", "padres san diego");
      const cubs = await insertTeam(t, ids.sportId, "Chicago", "Cubs", "chicago cubs");
      const mets = await insertTeam(t, ids.sportId, "New York", "Mets", "mets new york");
      const active = await insertBobAllen(t, ids.sportId, [{ teamId: cubs, ...ACTIVE }]);
      const legend = await insertBobAllen(t, ids.sportId, [{ teamId: padres, ...LEGEND }]);
      return { ...ids, padres, cubs, mets, active, legend };
    }

    const POOL = ["New York Mets", "San Diego Padres"];

    test("the review gate keeps the active namesake on both cards", async () => {
      const t = convexTest(schema, modules);
      const w = await seedPool(t);

      const gate = (teamsPerCard: string[][]) =>
        t.withIdentity(ADMIN_IDENTITY).action(api.selectorOptions.resolveChecklistEntities, {
          selectorOptionId: w.variantTypeId,
          sportId: w.sportId,
          cards: teamsPerCard.map((teams, i) =>
            makeCard({ cardNumber: String(i + 1), players: ["Bob Allen"], teams }),
          ),
        });

      const both = await gate([["New York Mets"], ["San Diego Padres"]]);
      expect((both.gateLinks ?? []).filter((l) => l.kind === "player")).toEqual([]);
      expect(both.ambiguousPlayers).toEqual([]);

      // The control: the Padres card alone is the case the rule is for.
      const padresOnly = await gate([["San Diego Padres"]]);
      expect(padresOnly.gateLinks ?? []).toContainEqual(
        expect.objectContaining({
          kind: "player",
          name: "Bob Allen",
          playerId: w.legend,
          origin: "careerTeam",
        }),
      );
    });

    test("the commit prelude keeps the active namesake on both cards", async () => {
      const t = convexTest(schema, modules);
      const w = await seedPool(t);

      const cards = await commit(t, w, [
        makeCard({ cardNumber: "1", players: ["Bob Allen"], teams: ["New York Mets"] }),
        makeCard({ cardNumber: "2", players: ["Bob Allen"], teams: ["San Diego Padres"] }),
      ]);

      expect(cards.map((c) => c.playerIds)).toEqual([[w.active], [w.active]]);
    });

    test("the narrowing itself: the pool of both teams keeps the survivor", async () => {
      const t = convexTest(schema, modules);
      const w = await seedPool(t);

      const { narrowed } = await narrow(t, w.sportId, { cardTeamNames: POOL, withSport: true });

      expect(narrowed).toMatchObject({ playerId: w.active, activePlayerIds: [w.active] });
      expect(narrowed.viaCareerTeam).toBeUndefined();
    });

    test("a legend who played for BOTH printed teams links", async () => {
      const t = convexTest(schema, modules);
      const w = await seedPool(t);
      await t.run(async (ctx) =>
        ctx.db.patch(w.legend, {
          teamYears: [
            { teamId: w.padres, ...LEGEND },
            { teamId: w.mets, fromYear: 1985, toYear: 1990 },
          ],
        }),
      );

      const { narrowed } = await narrow(t, w.sportId, { cardTeamNames: POOL, withSport: true });

      expect(narrowed).toMatchObject({ playerId: w.legend, viaCareerTeam: true });
    });

    test("two different others, one per printed team: the active namesake stays", async () => {
      const t = convexTest(schema, modules);
      const w = await seedPool(t);
      await insertBobAllen(t, w.sportId, [{ teamId: w.mets, fromYear: 1985, toYear: 1990 }]);

      const { narrowed } = await narrow(t, w.sportId, { cardTeamNames: POOL, withSport: true });

      expect(narrowed).toMatchObject({ playerId: w.active });
      expect(narrowed.viaCareerTeam).toBeUndefined();
    });

    test("the survivor played for ANY printed team: he stays, though the legend played for both", async () => {
      const t = convexTest(schema, modules);
      const w = await seedPool(t);
      await t.run(async (ctx) => {
        await ctx.db.patch(w.legend, {
          teamYears: [
            { teamId: w.padres, ...LEGEND },
            { teamId: w.mets, fromYear: 1985, toYear: 1990 },
          ],
        });
        await ctx.db.patch(w.active, {
          teamYears: [{ teamId: w.mets, ...ACTIVE }],
        });
      });

      const { narrowed } = await narrow(t, w.sportId, { cardTeamNames: POOL, withSport: true });

      expect(narrowed).toMatchObject({ playerId: w.active });
      expect(narrowed.viaCareerTeam).toBeUndefined();
    });

    test("text that is not a team ('No Team') does not count as a printed team", async () => {
      const t = convexTest(schema, modules);
      const w = await seedPool(t);

      // The Padres card plus a "No Team" card: only the Padres is a claim.
      const { narrowed } = await narrow(t, w.sportId, {
        cardTeamNames: ["No Team", "San Diego Padres"],
        withSport: true,
      });
      expect(narrowed).toMatchObject({ playerId: w.legend, viaCareerTeam: true });

      // Nothing but non-claims: nothing to test, the survivor links.
      const none = await narrow(t, w.sportId, { cardTeamNames: ["No Team", "N/A"], withSport: true });
      expect(none.narrowed).toMatchObject({ playerId: w.active });
      expect(none.narrowed.viaCareerTeam).toBeUndefined();
    });
  });

  describe("missing evidence never moves the link off the active namesake", () => {
    test("a team list at the pool's cap may have lost names: the survivor links", async () => {
      const t = convexTest(schema, modules);
      const { sportId } = await seedSetOfYear(t, "2026");
      const cubs = await insertTeam(t, sportId, "Chicago", "Cubs", "chicago cubs");
      const clubs: Id<"teams">[] = [];
      for (let i = 0; i < MAX_CARD_TEAM_NAMES_PER_PLAYER; i++) {
        clubs.push(await insertTeam(t, sportId, `City${i}`, `Club${i}`, `city${i} club${i}`));
      }
      const active = await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
      const legend = await insertBobAllen(
        t,
        sportId,
        clubs.map((teamId) => ({ teamId, ...LEGEND })),
      );
      const names = clubs.map((_, i) => `City${i} Club${i}`);

      // One name short of the cap the pool is complete, and the legend links.
      const complete = await narrow(t, sportId, {
        cardTeamNames: names.slice(0, MAX_CARD_TEAM_NAMES_PER_PLAYER - 1),
        withSport: true,
      });
      expect(complete.narrowed).toMatchObject({ playerId: legend, viaCareerTeam: true });

      // At the cap names may have been dropped: the survivor links.
      const full = await narrow(t, sportId, { cardTeamNames: names, withSport: true });
      expect(full.narrowed).toMatchObject({ playerId: active });
      expect(full.narrowed.viaCareerTeam).toBeUndefined();
    });

    test("a card-side lookup that returned its full rows may have been cut: the survivor links", async () => {
      const t = convexTest(schema, modules);
      const { sportId, padres, cubs } = await seedTwoClubs(t);
      // Five rows answer to "San Diego Padres" (other eras): the lookup stops at four.
      await t.run(async (ctx) => {
        for (let i = 0; i < 4; i++) {
          await ctx.db.insert("teams", {
            location: "San Diego",
            name: "Padres",
            nameNormalized: "diego padres san",
            sportId,
            yearsActive: { from: 1900 + i * 10, to: 1905 + i * 10 },
            lastUpdated: Date.now(),
          });
        }
      });
      const active = await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
      await insertBobAllen(t, sportId, [{ teamId: padres, ...LEGEND }]);

      const { narrowed } = await narrow(t, sportId, {
        cardTeamNames: ["San Diego Padres"],
        withSport: true,
      });

      expect(narrowed.playerId).toBe(active);
      expect(narrowed.viaCareerTeam).toBeUndefined();
    });

    test("a survivor stint whose team row no longer exists: the survivor links", async () => {
      const t = convexTest(schema, modules);
      const { sportId, padres, cubs } = await seedTwoClubs(t);
      const gone = await insertTeam(t, sportId, "Gone", "Club", "gone club");
      const active = await insertBobAllen(t, sportId, [
        { teamId: cubs, ...ACTIVE },
        { teamId: gone, fromYear: 2018, toYear: 2021 },
      ]);
      const legend = await insertBobAllen(t, sportId, [{ teamId: padres, ...LEGEND }]);

      const before = await narrow(t, sportId, { cardTeamNames: ["Padres"] });
      expect(before.narrowed).toMatchObject({ playerId: legend, viaCareerTeam: true });

      await t.run(async (ctx) => ctx.db.delete(gone));
      const after = await narrow(t, sportId, { cardTeamNames: ["Padres"] });
      expect(after.narrowed.playerId).toBe(active);
      expect(after.narrowed.viaCareerTeam).toBeUndefined();
    });
  });

  describe("a printed name that means more than one club, and counting the others over their whole careers", () => {
    async function seedJets(t: ReturnType<typeof convexTest>, sharedFranchise: boolean) {
      const { sportId, cubs } = await seedTwoClubs(t);
      const franchiseId = sharedFranchise
        ? await t.run(async (ctx) =>
            ctx.db.insert("franchises", {
              name: "Jets",
              nameNormalized: "jets",
              sportId,
              lastUpdated: Date.now(),
            }),
          )
        : undefined;
      const [oldJets, newJets] = await t.run(async (ctx) => {
        const make = (from: number, to?: number) =>
          ctx.db.insert("teams", {
            location: "Winnipeg",
            name: "Jets",
            nameNormalized: "jets winnipeg",
            sportId,
            yearsActive: { from, ...(to !== undefined ? { to } : {}) },
            ...(franchiseId ? { franchiseId } : {}),
            lastUpdated: Date.now(),
          });
        return [await make(1972, 1996), await make(2011)];
      });
      const active = await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
      const legend = await insertBobAllen(t, sportId, [{ teamId: oldJets, fromYear: 1980, toYear: 1989 }]);
      return { sportId, active, legend, newJets };
    }

    test("two Winnipeg Jets rows that are not one franchise: the name may mean either club, so the active namesake links", async () => {
      const t = convexTest(schema, modules);
      const w = await seedJets(t, false);

      const { narrowed } = await narrow(t, w.sportId, {
        cardTeamNames: ["Winnipeg Jets"],
        withSport: true,
      });

      expect(narrowed.playerId).toBe(w.active);
      expect(narrowed.viaCareerTeam).toBeUndefined();
    });

    test("the control: both rows on one franchise, the 1980s Jet links", async () => {
      const t = convexTest(schema, modules);
      const w = await seedJets(t, true);

      const { narrowed } = await narrow(t, w.sportId, {
        cardTeamNames: ["Winnipeg Jets"],
        withSport: true,
      });

      expect(narrowed).toMatchObject({ playerId: w.legend, viaCareerTeam: true });
    });

    test("a 1990s Padre and a namesake who joins the Padres after the card's year are two: the active namesake links", async () => {
      const t = convexTest(schema, modules);
      const { sportId, padres, cubs } = await seedTwoClubs(t);
      const active = await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
      await insertBobAllen(t, sportId, [{ teamId: padres, ...LEGEND }]);
      await insertBobAllen(t, sportId, [{ teamId: padres, fromYear: 2030, toYear: 2032 }]);

      const { narrowed } = await narrow(t, sportId, { cardTeamNames: ["Padres"] });

      expect(narrowed.playerId).toBe(active);
      expect(narrowed.viaCareerTeam).toBeUndefined();
    });

    test("a complete list of 8 or of 32 runs rule 5a: the legend on the card's team links over the lone active namesake", async () => {
      for (const total of [PLAYER_AMBIGUITY_SCAN_LIMIT, PLAYER_AUTO_LINK_SCAN_LIMIT]) {
        const t = convexTest(schema, modules);
        const { sportId, padres, cubs } = await seedTwoClubs(t);
        const mets = await insertTeam(t, sportId, "New York", "Mets", "mets new york");
        await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
        const legend = await insertBobAllen(t, sportId, [{ teamId: padres, ...LEGEND }]);
        for (let i = 0; i < total - 2; i++) {
          await insertBobAllen(t, sportId, [{ teamId: mets, fromYear: 1930, toYear: 1937 }]);
        }

        const { narrowed } = await narrow(t, sportId, { cardTeamNames: ["Padres"] });

        expect(narrowed).toMatchObject({ playerId: legend, viaCareerTeam: true });
      }
    });
  });

  describe("only the card's sport counts for the other namesakes", () => {
    async function seedCardinals(t: ReturnType<typeof convexTest>, legendPlaysBaseball: boolean) {
      const { sportId, cubs } = await seedTwoClubs(t);
      const footballId = await t.run(async (ctx) =>
        ctx.db.insert("selectorOptions", {
          level: "sport",
          value: "Football",
          platformData: {},
          children: [],
          lastUpdated: Date.now(),
        }),
      );
      const baseballCardinals = await insertTeam(
        t, sportId, "St. Louis", "Cardinals", "cardinals louis st",
      );
      const footballCardinals = await insertTeam(
        t, footballId, "St. Louis", "Cardinals", "cardinals louis st",
      );
      const active = await insertBobAllen(t, sportId, [{ teamId: cubs, ...ACTIVE }]);
      // A two-sport namesake: his Cardinals stint is the football club's.
      const legend = await insertBobAllen(t, sportId, [
        { teamId: legendPlaysBaseball ? baseballCardinals : footballCardinals, ...LEGEND },
      ]);
      return { sportId, active, legend };
    }

    test("his football 'St. Louis Cardinals' stint does not match a baseball card: the active namesake links", async () => {
      const t = convexTest(schema, modules);
      const w = await seedCardinals(t, false);

      const { narrowed } = await narrow(t, w.sportId, {
        cardTeamNames: ["St. Louis Cardinals"],
        withSport: true,
      });

      expect(narrowed.playerId).toBe(w.active);
      expect(narrowed.viaCareerTeam).toBeUndefined();
    });

    test("the control: his baseball Cardinals stint links him", async () => {
      const t = convexTest(schema, modules);
      const w = await seedCardinals(t, true);

      const { narrowed } = await narrow(t, w.sportId, {
        cardTeamNames: ["St. Louis Cardinals"],
        withSport: true,
      });

      expect(narrowed).toMatchObject({ playerId: w.legend, viaCareerTeam: true });
    });
  });

  describe("a paged commit prelude defers a lone survivor whole", () => {
    async function seedTwoLoneSurvivors(t: ReturnType<typeof convexTest>) {
      const { sportId, variantTypeId } = await seedSetOfYear(t, "2026");
      const seedName = async (name: string, normalized: string, live: [string, string], old: [string, string]) => {
        const liveTeam = await insertTeam(t, sportId, live[0], live[1], `${live[1]} ${live[0]}`.toLowerCase());
        const oldTeam = await insertTeam(t, sportId, old[0], old[1], `${old[1]} ${old[0]}`.toLowerCase());
        const make = (teamId: Id<"teams">, years: { fromYear: number; toYear: number }) =>
          t.run(async (ctx) =>
            ctx.db.insert("players", {
              name,
              nameNormalized: normalized,
              sportId,
              teamYears: [{ teamId, ...years }],
              lastUpdated: Date.now(),
            }),
          );
        await make(liveTeam, ACTIVE);
        const legend = await make(oldTeam, LEGEND);
        return { legend, cardTeam: `${old[0]} ${old[1]}` };
      };
      const first = await seedName("Bob Allen", "allen bob", ["Chicago", "Cubs"], ["San Diego", "Padres"]);
      const second = await seedName("Cal Baker", "baker cal", ["Boston", "Red Sox"], ["New York", "Yankees"]);
      return { sportId, variantTypeId, first, second };
    }

    const page = (
      t: ReturnType<typeof convexTest>,
      seed: Awaited<ReturnType<typeof seedTwoLoneSurvivors>>,
      names: string[],
      extra: Record<string, unknown>,
    ) =>
      t.withIdentity(ADMIN_IDENTITY).mutation(internal.selectorOptions.commitCardChecklistPrelude, {
        selectorOptionId: seed.variantTypeId,
        sportId: seed.sportId,
        playerNames: names,
        teamNames: [],
        playerTeamNames: [
          { playerNameNormalized: "allen bob", teams: [seed.first.cardTeam] },
          { playerNameNormalized: "baker cal", teams: [seed.second.cardTeam] },
        ],
        phase: "resolve" as const,
        ...extra,
      });

    test("the second name waits for the next page, answers as it would have first, and no name is lost", async () => {
      const t = convexTest(schema, modules);
      const seed = await seedTwoLoneSurvivors(t);
      const names = ["Bob Allen", "Cal Baker"];

      const first = await page(t, seed, names, { resume: { offset: 0 }, cardYearTeamReads: 1 });
      expect(first.playerIdByName).toEqual([{ name: "Bob Allen", id: seed.first.legend }]);
      expect(first.unreviewedPlayerNames ?? []).toEqual([]);
      expect(first.hasMore).toBe(true);
      expect(first.resume).toEqual({ offset: 1 });

      const second = await page(t, seed, names, { resume: first.resume!, cardYearTeamReads: 1 });
      expect(second.playerIdByName).toEqual([{ name: "Cal Baker", id: seed.second.legend }]);
      expect(second.unreviewedPlayerNames ?? []).toEqual([]);
      expect(second.hasMore).toBe(false);

      // The control: the same name walked first, no page boundary in front.
      const alone = await page(t, seed, ["Cal Baker"], { resume: { offset: 0 }, cardYearTeamReads: 1 });
      expect(alone.playerIdByName).toEqual(second.playerIdByName);
    });
  });
});

// ===========================================================================
// NEO-873 — an automatic link reads up to 32 namesakes, never just the first 8
// ===========================================================================

describe("NEO-873: a namesake past the 8th still links, and more than 32 go to the operator", () => {
  const NAME = "Chris Jones";
  const KEY = normalizeEntityName(NAME);

  /**
   * Twelve Chris Joneses retired by 2020, then one on the Chiefs (open stint
   * from 2016), then the one on Florida State (Southern Miss 2024-25, FSU 2026),
   * then `after` more retired ones. The FSU man is the 14th, so the 8-row window
   * never sees him. The set is 2026 and the card names Florida State.
   */
  async function seedChrisJones(t: ReturnType<typeof convexTest>, total: number) {
    const ids = await seedSetOfYear(t, "2026");
    const { sportId } = ids;
    const retired = await insertTeam(t, sportId, "Old", "Timers", "old timers");
    const chiefs = await insertTeam(t, sportId, "Kansas City", "Chiefs", "chiefs city kansas");
    const southernMiss = await insertTeam(t, sportId, "Southern Miss", "Golden Eagles", "eagles golden miss southern");
    const fsu = await insertTeam(
      t,
      sportId,
      "Florida State",
      "Seminoles",
      normalizeEntityName("Florida State Seminoles"),
    );
    const make = (teamYears: Array<{ teamId: Id<"teams">; fromYear: number; toYear?: number }>) =>
      t.run(async (ctx) =>
        ctx.db.insert("players", {
          name: NAME,
          nameNormalized: KEY,
          sportId,
          teamYears,
          lastUpdated: Date.now(),
        }),
      );
    const retiredStint = [{ teamId: retired, fromYear: 2010, toYear: 2020 }];
    for (let i = 0; i < 12; i++) await make(retiredStint);
    await make([{ teamId: chiefs, fromYear: 2016 }]);
    const target = await make([
      { teamId: southernMiss, fromYear: 2024, toYear: 2025 },
      { teamId: fsu, fromYear: 2026, toYear: 2026 },
    ]);
    for (let i = 14; i < total; i++) await make(retiredStint);
    return { ...ids, target };
  }

  const resolveJones = (t: ReturnType<typeof convexTest>, sportId: Id<"selectorOptions">) =>
    resolve(t, {
      sportId,
      name: NAME,
      cardYear: 2026,
      cardTeamNames: ["Florida State Seminoles"],
    });

  test("the 8-row window does not hold the target, so this is the case the 32 window fixes", async () => {
    const t = convexTest(schema, modules);
    const w = await seedChrisJones(t, 16);
    const window = await t.run(async (ctx) => sameNamePlayers(ctx, KEY, w.sportId));
    expect(window).toHaveLength(PLAYER_AMBIGUITY_SCAN_LIMIT);
    expect(window.map((p) => p._id)).not.toContain(w.target);
  });

  test("gate: 16 namesakes, the 14th is the only one on the card's team: he links", async () => {
    const t = convexTest(schema, modules);
    const w = await seedChrisJones(t, 16);

    const resolved = await resolveJones(t, w.sportId);

    expect(resolved.matchCount).toBe(16);
    expect(resolved.playerId).toBe(w.target);
  });

  test("gate: exactly 32 namesakes still link", async () => {
    const t = convexTest(schema, modules);
    const w = await seedChrisJones(t, PLAYER_AUTO_LINK_SCAN_LIMIT);

    const resolved = await resolveJones(t, w.sportId);

    expect(resolved.matchCount).toBe(PLAYER_AUTO_LINK_SCAN_LIMIT);
    expect(resolved.playerId).toBe(w.target);
  });

  test("gate: 33 namesakes link nobody, and the operator is shown the 32 read", async () => {
    const t = convexTest(schema, modules);
    const w = await seedChrisJones(t, PLAYER_AUTO_LINK_SCAN_LIMIT + 1);

    const resolved = await resolveJones(t, w.sportId);

    expect(resolved.matchCount).toBe(PLAYER_AUTO_LINK_SCAN_LIMIT + 1);
    expect(resolved.playerId).toBeUndefined();
    expect(resolved.candidatePlayerIds).toHaveLength(PLAYER_AUTO_LINK_SCAN_LIMIT);
  });

  test("gate batch: resolveNamesForReview answers 33 namesakes the same way", async () => {
    const t = convexTest(schema, modules);
    const w = await seedChrisJones(t, PLAYER_AUTO_LINK_SCAN_LIMIT + 1);

    const [answer] = await t.query(internal.players.resolveNamesForReview, {
      names: [{ name: NAME, cardTeamNames: ["Florida State Seminoles"] }],
      sportId: w.sportId,
      cardYear: 2026,
    });

    expect(answer.matchCount).toBe(PLAYER_AUTO_LINK_SCAN_LIMIT + 1);
    expect(answer.playerId).toBeUndefined();
  });

  const chrisCard = () => makeCard({ players: [NAME], teams: ["Florida State Seminoles"] });

  test("commit prelude: 16 namesakes, the card's team picks the 14th", async () => {
    const t = convexTest(schema, modules);
    const w = await seedChrisJones(t, 16);

    const cards = await commit(t, w, [chrisCard()]);

    expect(cards[0].playerIds).toEqual([w.target]);
  });

  test("commit prelude: exactly 32 namesakes still link", async () => {
    const t = convexTest(schema, modules);
    const w = await seedChrisJones(t, PLAYER_AUTO_LINK_SCAN_LIMIT);

    const cards = await commit(t, w, [chrisCard()]);

    expect(cards[0].playerIds).toEqual([w.target]);
  });

  test("commit prelude: 33 namesakes leave the card unlinked and mint nobody", async () => {
    const t = convexTest(schema, modules);
    const w = await seedChrisJones(t, PLAYER_AUTO_LINK_SCAN_LIMIT + 1);

    const cards = await commit(t, w, [chrisCard()]);

    expect(cards[0].playerIds ?? []).toEqual([]);
    expect(cards[0].pendingPlayerNames).toContain(NAME);
    const players = await t.run(async (ctx) => ctx.db.query("players").collect());
    expect(players).toHaveLength(PLAYER_AUTO_LINK_SCAN_LIMIT + 1);
  });

  /*
   * NEO-865 — the "Which Chris Jones is this?" list holds every namesake the
   * auto-link window reads, not the first 8, with the same flags on each row.
   */
  describe("NEO-865: the pick list holds every namesake up to 32", () => {
    const listFor = (t: ReturnType<typeof convexTest>, sportId: Id<"selectorOptions">) =>
      t.run(async (ctx) =>
        buildExistingPlayerCandidates(ctx, NAME, sportId, {
          cardYear: 2026,
          cardTeamNames: ["Florida State Seminoles"],
        }),
      );

    test("16 namesakes are all listed, in the window's order, 13th and 14th carrying their flags", async () => {
      const t = convexTest(schema, modules);
      const w = await seedChrisJones(t, 16);

      const list = await listFor(t, w.sportId);
      const window = await t.run(async (ctx) => namesakesForAutoLink(ctx, KEY, w.sportId));

      expect(list).toHaveLength(16);
      expect(list.map((c) => c.playerId)).toEqual(window.players.map((p) => p._id));
      // The 13th (the Chiefs man, open stint) is active in 2026 and not on the card's team.
      expect(list[12].activeInSetYear).toBe(true);
      expect(list[12].onCardTeamInSetYear).toBeUndefined();
      // The 14th is the Florida State man: active and on the card's team.
      expect(list[13].playerId).toBe(w.target);
      expect(list[13].activeInSetYear).toBe(true);
      expect(list[13].onCardTeamInSetYear).toBe(true);
      // Retired in 2020: neither flag.
      expect(list[0].activeInSetYear).toBeUndefined();
      expect(list[0].onCardTeamInSetYear).toBeUndefined();
      expect(list.filter((c) => c.onCardTeamInSetYear)).toHaveLength(1);
    });

    test("exactly 32 are all listed", async () => {
      const t = convexTest(schema, modules);
      const w = await seedChrisJones(t, PLAYER_AUTO_LINK_SCAN_LIMIT);
      expect(await listFor(t, w.sportId)).toHaveLength(PLAYER_AUTO_LINK_SCAN_LIMIT);
    });

    test("32 namesakes on 32 different teams are all listed, and the reads stay under the stated worst case", async () => {
      const t = convexTest(schema, modules);
      const ids = await seedSetOfYear(t, "2026");
      const { sportId } = ids;
      await t.run(async (ctx) => {
        for (let i = 0; i < PLAYER_AUTO_LINK_SCAN_LIMIT; i++) {
          const teamId = await ctx.db.insert("teams", {
            location: `City${i}`,
            name: `Team${i}`,
            nameNormalized: `team${i} city${i}`,
            sportId,
            lastUpdated: Date.now(),
          });
          await ctx.db.insert("players", {
            name: NAME,
            nameNormalized: KEY,
            sportId,
            teamYears: [{ teamId, fromYear: 2020, toYear: 2027 }],
            lastUpdated: Date.now(),
          });
        }
      });

      const { list, calls } = await t.run(async (ctx) => {
        let calls = 0;
        const db = new Proxy(ctx.db, {
          get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver);
            if (typeof value !== "function") return value;
            return (...args: unknown[]) => {
              if (prop === "get" || prop === "query") calls++;
              return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
          },
        });
        const list = await buildExistingPlayerCandidates({ ...ctx, db } as typeof ctx, NAME, sportId, {
          cardYear: 2026,
          cardTeamNames: ["Team3 City3"],
        });
        return { list, calls };
      });

      expect(list).toHaveLength(PLAYER_AUTO_LINK_SCAN_LIMIT);
      expect(new Set(list.map((c) => c.playerId)).size).toBe(PLAYER_AUTO_LINK_SCAN_LIMIT);
      // Measured: 67 `db.get` and `db.query` calls for 32 namesakes on 32 teams
      // of their own; the builder's doc comment gives about 165 as the worst.
      expect(calls).toBeLessThanOrEqual(70);
    });

    test("33 return the first 32, the same 32 the gate shows", async () => {
      const t = convexTest(schema, modules);
      const w = await seedChrisJones(t, PLAYER_AUTO_LINK_SCAN_LIMIT + 1);

      const list = await listFor(t, w.sportId);
      const resolved = await resolveJones(t, w.sportId);

      expect(list).toHaveLength(PLAYER_AUTO_LINK_SCAN_LIMIT);
      expect(list.map((c) => c.playerId)).toEqual(resolved.candidatePlayerIds);
    });
  });
});
