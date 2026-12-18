/**
 * NEO-835 (D9) — `collegeBasketballTeamFold`: the school's row takes the women's
 * row's stints, cards and names, then the women's row goes. Pinned here:
 *
 *   - a dry run is the default and writes nothing; a real run needs every arm;
 *   - stints join only where production reads them as one, and no year or role is lost;
 *   - cards move through `syncCardTeamLinks`; names become aliases once each;
 *   - every reference the fold does not move refuses the pair by name;
 *   - the delete refuses while a card or stint names the row, and a stint written
 *     during the delete is moved afterwards;
 *   - a stopped run is finished by running it again, also one that died after the
 *     delete, and a third run does nothing;
 *   - a real run refuses beside a college run that may still write team ids.
 *
 * Every person and school is invented.
 */
import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import {
  BASKETBALL_TEAM_FOLD_PROD_PHRASE,
  foldStints,
  TEAM_FOLD_CARD_PAGE,
} from "./collegeBasketballTeamFold";
import { newCardLeagueCache } from "./cardLeague";
import { syncCardTeamLinks } from "./cardTeamLinks";
import schema from "./schema";
import { MAX_TEAM_ALIASES, syncTeamAliases } from "./teams";
import { insertTestCard } from "../lib/testing/card-row";
import { addPlayer, addTeam, seedTidyWorld } from "../lib/testing/tidy-world";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
type TeamId = Id<"teams">;

const ARMED = { dryRun: false, confirm: "BULK_LOAD" };
const run = internal.collegeBasketballTeamFold.run;

beforeEach(() => {
  vi.stubEnv("ALLOW_BULK_LOAD", "true");
  vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
  vi.spyOn(console, "log").mockImplementation(() => {});
});

async function world(t: T, womenExtra: Partial<Doc<"teams">> = {}, schoolExtra: Partial<Doc<"teams">> = {}) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx, { sportValue: "Basketball" });
    // The school's league: a college one, as the fold's rerun checks of the school row read it.
    await ctx.db.patch(w.league, { level: "college", name: "NCAA", nameNormalized: "ncaa" });
    const school = await addTeam(ctx, w, "Larkmoor", "Lanterns", {
      aliases: ["University of Larkmoor"],
      ...schoolExtra,
    });
    const women = await addTeam(ctx, w, "Larkmoor", "Lanterns women's basketball", {
      aliases: ["Larkmoor Women", "Lanterns Larkmoor", "university of larkmoor"],
      ...womenExtra,
    });
    for (const id of [school, women]) {
      const team = (await ctx.db.get(id))!;
      await syncTeamAliases(ctx, { teamId: id, sportId: w.sport, aliases: team.aliases ?? [] });
    }
    return { ...w, school, women, pairs: [{ fromTeamId: women, toTeamId: school }] };
  });
}
type World = Awaited<ReturnType<typeof world>>;

const addCard = (t: T, w: World, number: number, teams: TeamId[]) =>
  t.run(async (ctx) => {
    const id = await insertTestCard(ctx, {
      selectorOptionId: w.base,
      cardNumber: String(number),
      cardName: `Card #${number}`,
      platformData: {},
      sortOrder: number,
      lastUpdated: 1,
      teamOnCardIds: teams,
      leagueId: w.league,
    });
    await syncCardTeamLinks(ctx, (await ctx.db.get(id))!, teams, {
      fresh: true,
      leagueCache: newCardLeagueCache(),
    });
    return id;
  });

const player = (t: T, w: World, name: string, stints: Doc<"players">["teamYears"]) =>
  t.run((ctx) => addPlayer(ctx, w, name, undefined, { teamYears: stints }));

const get = <N extends "players" | "teams" | "cardChecklist">(t: T, id: Id<N>) =>
  t.run((ctx) => ctx.db.get(id)) as Promise<Doc<N> | null>;

const tables = ["players", "teams", "teamAliases", "cardChecklist", "cardTeamLinks"] as const;
const snapshot = (t: T) =>
  t.run(async (ctx) => {
    const out: Record<string, unknown> = {};
    for (const table of tables) out[table] = await ctx.db.query(table).collect();
    return out;
  });

const linksOf = (t: T, teamId: TeamId) =>
  t.run(async (ctx) =>
    (await ctx.db.query("cardTeamLinks").collect())
      .filter((l) => l.teamId === teamId)
      .map((l) => l.cardChecklistId),
  );

describe("foldStints", () => {
  const A = "women" as TeamId;
  const B = "school" as TeamId;
  const C = "other" as TeamId;
  const fold = (...career: Array<Doc<"players">["teamYears"] extends (infer S)[] | undefined ? S : never>) =>
    foldStints(career, A, B);

  test("a career without the old team is left alone", () => {
    expect(fold({ teamId: B, fromYear: 2020, toYear: 2024 })).toBeNull();
  });

  test("a stint on its own is re-pointed; other teams stay as they are", () => {
    expect(fold({ teamId: A, fromYear: 2020, toYear: 2024 }, { teamId: C, fromYear: 2024 })).toEqual({
      teamYears: [{ teamId: B, fromYear: 2020, toYear: 2024 }, { teamId: C, fromYear: 2024 }],
      moved: 1,
      joined: 0,
    });
  });

  test("overlapping and touching stints join, bridging two that they reach", () => {
    expect(
      fold(
        { teamId: B, fromYear: 2018, toYear: 2020 },
        { teamId: A, fromYear: 2020, toYear: 2022 },
        { teamId: B, fromYear: 2022, toYear: 2024 },
      ),
    ).toEqual({ teamYears: [{ teamId: B, fromYear: 2018, toYear: 2024 }], moved: 1, joined: 1 });
  });

  test("stints with a season missing between them stay two", () => {
    expect(
      fold({ teamId: B, fromYear: 2018, toYear: 2020 }, { teamId: A, fromYear: 2021, toYear: 2022 }),
    ).toMatchObject({
      teamYears: [
        { teamId: B, fromYear: 2018, toYear: 2020 },
        { teamId: B, fromYear: 2021, toYear: 2022 },
      ],
      joined: 0,
    });
  });

  test("an open end stays open", () => {
    expect(
      fold({ teamId: B, fromYear: 2022, toYear: 2024 }, { teamId: A, fromYear: 2023 })?.teamYears,
    ).toEqual([{ teamId: B, fromYear: 2022 }]);
  });

  test("a different role never joins", () => {
    expect(
      fold(
        { teamId: B, fromYear: 2020, toYear: 2024 },
        { teamId: A, fromYear: 2021, toYear: 2022, role: "coach" },
      ),
    ).toMatchObject({
      teamYears: [
        { teamId: B, fromYear: 2020, toYear: 2024 },
        { teamId: B, fromYear: 2021, toYear: 2022, role: "coach" },
      ],
      joined: 0,
    });
  });

  test("an undated stint gives way to the dated one, whichever row holds it", () => {
    const dated = { fromYear: 2020, toYear: 2022 };
    expect(fold({ teamId: B }, { teamId: A, ...dated })?.teamYears).toEqual([{ teamId: B, ...dated }]);
    // Two dated stints are not run together by an undated one.
    const two = [{ teamId: B, ...dated }, { teamId: B, fromYear: 2025, toYear: 2026 }];
    expect(fold(...two, { teamId: A })?.teamYears).toEqual(two);
    expect(fold({ teamId: A })?.teamYears).toEqual([{ teamId: B }]);
  });
});

describe("the dry run and the arms", () => {
  test("a dry run is the default, needs no arming, reports the fold and writes nothing", async () => {
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    const t = convexTest(schema, modules);
    const w = await world(
      t,
      { externalIds: { wikidataId: "Q1", espnId: "9" }, yearsActive: { from: 1974 } },
      { externalIds: { espnId: "2" } },
    );
    const marrowby = await player(t, w, "Odette Marrowby", [
      { teamId: w.women, fromYear: 2020, toYear: 2024 },
      { teamId: w.school, fromYear: 2023, toYear: 2024 },
    ]);
    await addCard(t, w, 1, [w.women]);
    const before = await snapshot(t);

    const { dryRun, pairs } = await t.action(run, { pairs: w.pairs });
    expect(dryRun).toBe(true);
    expect(pairs).toEqual([
      {
        fromTeamId: w.women,
        toTeamId: w.school,
        fromName: "Larkmoor Lanterns women's basketball",
        toName: "Larkmoor Lanterns",
        status: "would-fold",
        reasons: [],
        found: { players: 1, stints: 1, joined: 1, cards: 1 },
        moved: { players: 0, stints: 0, joined: 0, cards: 0 },
        players: [
          {
            playerId: marrowby,
            name: "Odette Marrowby",
            stints: [{ fromYear: 2020, toYear: 2024 }],
            schoolStints: [{ fromYear: 2020, toYear: 2024 }],
            joined: 1,
          },
        ],
        // "Lanterns Larkmoor" is the school's own name and "university of larkmoor" it already has.
        aliasesToAdd: ["Larkmoor Lanterns women's basketball", "Larkmoor Women"],
        aliasesSkipped: [],
        dropped: [
          { field: "externalIds.espnId", dropped: '"9"', kept: '"2"' },
          { field: "externalIds.wikidataId", dropped: '"Q1"', kept: null },
          { field: "yearsActive", dropped: '{"from":1974}', kept: null },
        ],
        otherReferences: [],
      },
    ]);
    expect(await snapshot(t)).toEqual(before);
  });

  test("a real run refuses without each arm, and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await player(t, w, "Odette Marrowby", [{ teamId: w.women, fromYear: 2020, toYear: 2024 }]);
    const before = await snapshot(t);

    await expect(t.action(run, { pairs: w.pairs, dryRun: false })).rejects.toThrow(/BULK_LOAD/);
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    await expect(t.action(run, { pairs: w.pairs, ...ARMED })).rejects.toThrow(/not armed/);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(t.action(run, { pairs: w.pairs, ...ARMED })).rejects.toThrow(
      new RegExp(BASKETBALL_TEAM_FOLD_PROD_PHRASE),
    );
    const [pair] = w.pairs;
    const fold = internal.collegeBasketballTeamFold;
    const unarmed = { pair, confirm: "BULK_LOAD" };
    await expect(t.mutation(fold.moveStints, { ...unarmed, playerIds: [] })).rejects.toThrow();
    await expect(t.mutation(fold.moveCards, { ...unarmed, after: null })).rejects.toThrow();
    await expect(t.mutation(fold.deleteFoldedTeam, { ...unarmed, playerIds: [] })).rejects.toThrow();
    expect(await snapshot(t)).toEqual(before);

    const done = await t.action(run, {
      pairs: w.pairs,
      ...ARMED,
      confirmProd: BASKETBALL_TEAM_FOLD_PROD_PHRASE,
    });
    expect(done.pairs[0].status).toBe("folded");
  });
});

describe("the fold", () => {
  test("moves stints, cards and names, deletes the old row, and a rerun does nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t, { externalIds: { wikidataId: "Q1" } });
    const joined = await player(t, w, "Odette Marrowby", [
      { teamId: w.school, fromYear: 2020, toYear: 2021 },
      { teamId: w.women, fromYear: 2021, toYear: 2024 },
      { teamId: w.mets, fromYear: 2024 },
    ]);
    const coach = await player(t, w, "Maude Fairlight", [{ teamId: w.women, role: "coach" }]);
    const own = await addCard(t, w, 1, [w.women]);
    const both = await addCard(t, w, 2, [w.mets, w.women, w.school]);

    const { pairs } = await t.action(run, { pairs: w.pairs, ...ARMED });
    expect(pairs[0]).toMatchObject({
      status: "folded",
      reasons: [],
      moved: { players: 2, stints: 2, joined: 1, cards: 2 },
    });

    expect((await get(t, joined))?.teamYears).toEqual([
      { teamId: w.school, fromYear: 2020, toYear: 2024 },
      { teamId: w.mets, fromYear: 2024 },
    ]);
    expect((await get(t, coach))?.teamYears).toEqual([{ teamId: w.school, role: "coach" }]);
    expect(await get(t, own)).toMatchObject({ teamOnCardIds: [w.school], leagueId: w.league });
    expect((await get(t, both))?.teamOnCardIds).toEqual([w.mets, w.school]);
    expect((await linksOf(t, w.school)).sort()).toEqual([own, both].sort());
    expect(await linksOf(t, w.women)).toEqual([]);

    expect(await get(t, w.women)).toBeNull();
    const school = await get(t, w.school);
    expect(school?.aliases).toEqual([
      "University of Larkmoor",
      "Larkmoor Lanterns women's basketball",
      "Larkmoor Women",
    ]);
    expect(school?.externalIds).toBeUndefined();
    const aliasRows = await t.run((ctx) => ctx.db.query("teamAliases").collect());
    expect(aliasRows.map((r) => r.teamId)).toEqual([w.school, w.school, w.school]);

    const after = await snapshot(t);
    const again = await t.action(run, { pairs: w.pairs, ...ARMED });
    expect(again.pairs[0]).toMatchObject({
      status: "nothing-to-do",
      reasons: [],
      moved: { players: 0, stints: 0, joined: 0, cards: 0 },
    });
    expect(await snapshot(t)).toEqual(after);
  });

  test("a run stopped after some moves is finished by running it again", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const first = await player(t, w, "Odette Marrowby", [{ teamId: w.women, fromYear: 2020, toYear: 2024 }]);
    const second = await player(t, w, "Philippa Thornquist", [{ teamId: w.women, fromYear: 2019, toYear: 2024 }]);
    const count = TEAM_FOLD_CARD_PAGE + 3;
    for (let n = 1; n <= count; n++) await addCard(t, w, n, [w.women]);
    const [pair] = w.pairs;
    const args = { pair, confirm: "BULK_LOAD" };
    await t.mutation(internal.collegeBasketballTeamFold.moveStints, { ...args, playerIds: [first] });
    const page = await t.mutation(internal.collegeBasketballTeamFold.moveCards, { ...args, after: null });
    expect(page.cards).toBe(TEAM_FOLD_CARD_PAGE);

    const { pairs } = await t.action(run, { pairs: w.pairs, ...ARMED });
    expect(pairs[0]).toMatchObject({
      status: "folded",
      moved: { players: 1, stints: 1, joined: 0, cards: 3 },
    });
    for (const id of [first, second]) {
      expect((await get(t, id))?.teamYears?.map((s) => s.teamId)).toEqual([w.school]);
    }
    expect(await linksOf(t, w.school)).toHaveLength(count);
  });

  test("a stint on a later page of players is moved", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    // A full page of players (`SCAN_PAGE.players`) ahead of the one with the stint.
    await t.run(async (ctx) => {
      for (let i = 0; i < 1000; i++) {
        await ctx.db.insert("players", { name: `Filler ${i}`, nameNormalized: `filler ${i}`, sportId: w.sport, lastUpdated: 1 });
      }
    });
    const last = await player(t, w, "Juniper Kestrelby", [{ teamId: w.women, fromYear: 2020, toYear: 2024 }]);
    const { pairs } = await t.action(run, { pairs: w.pairs, ...ARMED });
    expect(pairs[0]).toMatchObject({ status: "folded", moved: { players: 1, stints: 1 } });
    expect((await get(t, last))?.teamYears).toEqual([{ teamId: w.school, fromYear: 2020, toYear: 2024 }]);
  });

  test("an alias that is a third team's own name is left out and reported", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t, { aliases: ["New York Mets", "Larkmoor Women"] });
    const { pairs } = await t.action(run, { pairs: w.pairs, ...ARMED });
    expect(pairs[0].aliasesSkipped).toEqual([
      { alias: "New York Mets", reason: "It is another team's own name (New York Mets)." },
    ]);
    expect((await get(t, w.school))?.aliases).not.toContain("New York Mets");
  });
});

describe("refusals", () => {
  const refused = async (t: T, w: World, reason: RegExp) => {
    const stint = await player(t, w, "Odette Marrowby", [{ teamId: w.women, fromYear: 2020, toYear: 2024 }]);
    const before = await snapshot(t);
    const { pairs } = await t.action(run, { pairs: w.pairs, ...ARMED });
    expect(pairs[0].status).toBe("refused");
    expect(pairs[0].reasons.join(" ")).toMatch(reason);
    expect(await snapshot(t)).toEqual(before);
    expect((await get(t, stint))?.teamYears?.[0].teamId).toBe(w.women);
  };

  test("another league, or no league on either row", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t, { leagueId: undefined }, { leagueId: undefined });
    await refused(t, w, /not in the same league/);
    const other = await t.run((ctx) =>
      ctx.db.insert("leagues", {
        level: "college",
        name: "NCAA",
        nameNormalized: "ncaa",
        sportId: w.sport,
        lastUpdated: 1,
      }),
    );
    await t.run(async (ctx) => {
      await ctx.db.patch(w.women, { leagueId: other });
      await ctx.db.patch(w.school, { leagueId: w.league });
    });
    await refused(t, w, /not in the same league/);
  });

  test("another sport", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await t.run(async (ctx) => {
      const sport = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Football",
        platformData: {},
        children: [],
        lastUpdated: 1,
      });
      await ctx.db.patch(w.women, { sportId: sport });
    });
    await refused(t, w, /different sports/);
  });

  test("a school outside college basketball, though the two rows match each other", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const dryRunSays = async (reason: RegExp) => {
      const [pair] = (await t.action(run, { pairs: w.pairs })).pairs;
      expect(pair.status).toBe("refused");
      expect(pair.reasons.join(" ")).toMatch(reason);
    };
    await t.run((ctx) => ctx.db.patch(w.league, { level: "major" }));
    await dryRunSays(/not in a college league/);
    await refused(t, w, /not in a college league/);

    await t.run(async (ctx) => {
      await ctx.db.patch(w.league, { level: "college" });
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport", value: "Football", platformData: {}, children: [], lastUpdated: 1,
      });
      for (const id of [w.women, w.school]) await ctx.db.patch(id, { sportId });
    });
    await dryRunSays(/not in basketball/);
    await refused(t, w, /not in basketball/);
  });

  test("more names than one team may hold", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t, {}, {
      aliases: Array.from({ length: MAX_TEAM_ALIASES }, (_, i) => `Larkmoor name ${i}`),
    });
    await refused(t, w, /aliases; the limit is/);
  });

  test("a set whose cards carry the old team", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await t.run((ctx) => ctx.db.patch(w.set, { teamIds: [w.women] }));
    await refused(t, w, /selectorOptions\.teamIds\): 1/);
  });

  test.each(["team", "playedFor"] as const)("a smart binder's %s line", async (kind) => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await t.run((ctx) =>
      ctx.db.insert("collectionContainers", {
        ownerId: "user_1",
        kind: "binder",
        name: "Lanterns",
        lastUpdated: 1,
        rule: { version: 1, match: "any", terms: [{ test: { kind, teamIds: [w.women] } }] },
      } as never),
    );
    await refused(t, w, /collectionContainers\.rule\): 1/);
  });

  test("another team's parent club", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await t.run((ctx) =>
      ctx.db.patch(w.mets, { parentClubs: [{ parentTeamId: w.women, fromYear: 2000 }] }),
    );
    await refused(t, w, /teams\.parentClubs\): 1/);
  });

  test("an open sync question, whichever field names the team", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const asked = await player(t, w, "Someone Else", undefined);
    const common = { season: 2026, updatedAt: 1 };
    await t.run(async (ctx) => {
      await ctx.db.insert("mlbSyncSuggestions", {
        kind: "teamName",
        targetId: w.women,
        mlbName: "Lamps",
        ...common,
      });
      await ctx.db.insert("mlbSyncSuggestions", {
        kind: "teamParentClub",
        targetId: w.mets,
        mlbParentTeamId: w.women,
        ...common,
      });
      await ctx.db.insert("mlbSyncSuggestions", {
        kind: "playerIdentity",
        targetId: asked,
        reason: "nameTie",
        mlbName: "Someone Else",
        otherPlayerIds: [],
        rosterTeamId: w.women,
        ...common,
      });
      await ctx.db.insert("mlbSyncSuggestions", {
        kind: "managerPlayingOverlap",
        targetId: asked,
        teamId: w.women,
        playingStints: [{}],
        ...common,
      });
      await ctx.db.insert("mlbSyncSuggestions", {
        kind: "playerName",
        targetId: asked,
        mlbName: "Other",
        ...common,
      });
    });
    await refused(t, w, /mlbSyncSuggestions\): 4/);
  });

  test("a card index row whose card is gone", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const card = await addCard(t, w, 1, [w.women]);
    await t.run((ctx) => ctx.db.delete(card));
    await refused(t, w, /cardTeamLinks\): 1/);
  });

  test("a refused pair does not stop the others", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await t.run((ctx) => ctx.db.patch(w.set, { teamIds: [w.women] }));
    const { pairs } = await t.action(run, {
      pairs: [...w.pairs, { fromTeamId: w.padres, toTeamId: w.mets }],
      ...ARMED,
    });
    expect(pairs.map((p) => p.status)).toEqual(["refused", "folded"]);
  });

  test("the same team twice, or on both sides", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const bad = [
      [],
      [{ fromTeamId: w.women, toTeamId: w.women }],
      [...w.pairs, ...w.pairs],
      [...w.pairs, { fromTeamId: w.school, toTeamId: w.mets }],
    ];
    for (const pairs of bad) await expect(t.action(run, { pairs })).rejects.toThrow();
  });
});

describe("late references", () => {
  test("the delete refuses while a card or a moved player names the row", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const args = { pair: w.pairs[0], confirm: "BULK_LOAD" };
    const remove = internal.collegeBasketballTeamFold.deleteFoldedTeam;
    const marrowby = await player(t, w, "Odette Marrowby", [{ teamId: w.women }]);
    expect(await t.mutation(remove, { ...args, playerIds: [marrowby] })).toMatchObject({ deleted: false });
    await t.run((ctx) => ctx.db.patch(marrowby, { teamYears: [] }));
    await addCard(t, w, 1, [w.women]);
    expect(await t.mutation(remove, { ...args, playerIds: [marrowby] })).toMatchObject({ deleted: false });
    expect(await get(t, w.women)).not.toBeNull();
  });

  test("a stint written while the row is deleted is moved by the walk after it", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    let late: Promise<Id<"players">> | undefined;
    // The delete logs inside its transaction; this insert queues right behind it.
    vi.mocked(console.log).mockImplementation((line) => {
      if (String(line).includes("team_fold_deleted")) {
        late = player(t, w, "Late Arrival", [{ teamId: w.women, fromYear: 2025, toYear: 2026 }]);
      }
    });
    const { pairs } = await t.action(run, { pairs: w.pairs, ...ARMED });
    expect(pairs[0]).toMatchObject({ status: "folded", found: { players: 0 }, moved: { players: 1 } });
    expect((await get(t, await late!))?.teamYears).toEqual([
      { teamId: w.school, fromYear: 2025, toYear: 2026 },
    ]);
  });

  test("a smart binder rule saved while the row is deleted is reported as left over, by name", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    let late: Promise<string> | undefined;
    // The delete logs inside its transaction; this insert queues right behind it.
    vi.mocked(console.log).mockImplementation((line) => {
      if (String(line).includes("team_fold_deleted")) {
        late = t.run((ctx) =>
          ctx.db.insert("collectionContainers", {
            ownerId: "user_1",
            kind: "binder",
            name: "Lanterns",
            lastUpdated: 1,
            rule: { version: 1, match: "any", terms: [{ test: { kind: "team", teamIds: [w.women] } }] },
          } as never),
        );
      }
    });
    const { pairs } = await t.action(run, { pairs: w.pairs, ...ARMED });
    expect(pairs[0]).toMatchObject({
      status: "leftover",
      reasons: [expect.stringMatching(/collectionContainers\.rule\): 1/)],
      otherReferences: [{ count: 1, sampleIds: [await late!] }],
    });
    expect(await get(t, w.women)).toBeNull();
  });

  test("a run that died after the delete: the rerun moves the late stint and card, and only that id's", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const otherGone = await t.run((ctx) => addTeam(ctx, w, "Larkmoor", "Otters"));
    const [pair] = w.pairs;
    const remove = internal.collegeBasketballTeamFold.deleteFoldedTeam;
    expect(await t.mutation(remove, { pair, confirm: "BULK_LOAD", playerIds: [] })).toMatchObject({ deleted: true });
    await t.run((ctx) => ctx.db.delete(otherGone));
    const late = await player(t, w, "Late Arrival", [
      { teamId: w.school, fromYear: 2024, toYear: 2025 },
      { teamId: w.women, fromYear: 2025, toYear: 2026 },
      { teamId: otherGone, fromYear: 2020, toYear: 2021 },
    ]);
    const card = await addCard(t, w, 1, [w.women]);
    const otherCard = await addCard(t, w, 2, [otherGone]);

    const before = await snapshot(t);
    const dry = await t.action(run, { pairs: w.pairs });
    expect(dry.pairs[0]).toMatchObject({
      status: "leftover",
      fromName: null,
      toName: "Larkmoor Lanterns",
      reasons: [expect.stringMatching(/A real run moves them/)],
      found: { players: 1, stints: 1, cards: 1 },
      moved: { players: 0, cards: 0 },
      players: [{ playerId: late, name: "Late Arrival" }],
    });
    expect(await snapshot(t)).toEqual(before);

    const { pairs } = await t.action(run, { pairs: w.pairs, ...ARMED });
    expect(pairs[0]).toMatchObject({ status: "folded", reasons: [], moved: { players: 1, stints: 1, joined: 1, cards: 1 } });
    expect((await get(t, late))?.teamYears).toEqual([
      { teamId: otherGone, fromYear: 2020, toYear: 2021 },
      { teamId: w.school, fromYear: 2024, toYear: 2026 },
    ]);
    expect((await get(t, card))?.teamOnCardIds).toEqual([w.school]);
    expect((await get(t, otherCard))?.teamOnCardIds).toEqual([otherGone]);
    expect(await linksOf(t, w.women)).toEqual([]);

    const after = await snapshot(t);
    expect((await t.action(run, { pairs: w.pairs, ...ARMED })).pairs[0].status).toBe("nothing-to-do");
    expect(await snapshot(t)).toEqual(after);
  });

  describe("a rerun after the old row is gone checks the school row", () => {
    // The old row is deleted by the fold that died; the rerun then names the wrong school row.
    const rerunRefused = async (t: T, w: World, wrongSchool: (ctx: MutationCtx) => Promise<void>, reason: RegExp) => {
      const [pair] = w.pairs;
      const remove = internal.collegeBasketballTeamFold.deleteFoldedTeam;
      expect(await t.mutation(remove, { pair, confirm: "BULK_LOAD", playerIds: [] })).toMatchObject({ deleted: true });
      await t.run(wrongSchool);
      const late = await player(t, w, "Late Arrival", [{ teamId: w.women, fromYear: 2025, toYear: 2026 }]);
      const card = await addCard(t, w, 1, [w.women]);
      const before = await snapshot(t);
      const [dry] = (await t.action(run, { pairs: w.pairs })).pairs;
      expect(dry.status).toBe("refused");
      expect(dry.reasons.join(" ")).toMatch(reason);
      await expect(t.action(run, { pairs: w.pairs, ...ARMED })).rejects.toThrow(reason);
      expect(await snapshot(t)).toEqual(before);
      expect((await get(t, late))?.teamYears).toEqual([{ teamId: w.women, fromYear: 2025, toYear: 2026 }]);
      expect((await get(t, card))?.teamOnCardIds).toEqual([w.women]);
    };

    test("a school row in another sport is refused and nothing moves", async () => {
      const t = convexTest(schema, modules);
      const w = await world(t);
      await rerunRefused(
        t,
        w,
        async (ctx) => {
          const sport = await ctx.db.insert("selectorOptions", {
            level: "sport",
            value: "Football",
            platformData: {},
            children: [],
            lastUpdated: 1,
          });
          await ctx.db.patch(w.school, { sportId: sport });
        },
        /not in basketball/,
      );
    });

    test("a school row in a professional basketball league is refused and nothing moves", async () => {
      const t = convexTest(schema, modules);
      const w = await world(t);
      await rerunRefused(
        t,
        w,
        async (ctx) => {
          const pro = await ctx.db.insert("leagues", {
            level: "major",
            name: "Eastern Hoops Association",
            nameNormalized: "eastern hoops association",
            sportId: w.sport,
            lastUpdated: 1,
          });
          await ctx.db.patch(w.school, { leagueId: pro });
        },
        /not in a college league/,
      );
    });
  });

  test("with the school gone as well, a late stint stays where it is", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await t.run(async (ctx) => {
      await ctx.db.delete(w.women);
      await ctx.db.delete(w.school);
    });
    await player(t, w, "Late Arrival", [{ teamId: w.women, fromYear: 2025, toYear: 2026 }]);
    const before = await snapshot(t);
    const { pairs } = await t.action(run, { pairs: w.pairs, ...ARMED });
    expect(pairs[0]).toMatchObject({ status: "refused", moved: { players: 0 } });
    expect(await snapshot(t)).toEqual(before);
  });
});

describe("beside a college run", () => {
  type Pass = Doc<"basketballSyncState">["pass"];
  const HOUR = 3_600_000;
  const state = (t: T, pass: Pass, fields: Partial<Doc<"basketballSyncState">>) =>
    t.run(async (ctx) => void (await ctx.db.insert("basketballSyncState", { pass, ...fields })));
  const blobOf = async (t: T, runId: string) => ({
    runId,
    storageId: await t.run((ctx) => ctx.storage.store(new Blob(["{}"]))),
  });
  const history = (runId: string, done: boolean) => ({
    collegeRosterHistory: {
      runId, done, fromSeason: 2004, toSeason: 2005, dryRun: false, loadStartedAt: 1, seasons: [], waiting: [], waitingTotal: 0,
    },
  });
  /** The run refuses, and so does the delete on its own; a dry run still answers. */
  const refuses = async (t: T, w: World, reason: RegExp) => {
    await player(t, w, "Odette Marrowby", [{ teamId: w.women, fromYear: 2020, toYear: 2024 }]);
    const before = await snapshot(t);
    await expect(t.action(run, { pairs: w.pairs, ...ARMED })).rejects.toThrow(reason);
    await expect(
      t.mutation(internal.collegeBasketballTeamFold.deleteFoldedTeam, { pair: w.pairs[0], confirm: "BULK_LOAD", playerIds: [] }),
    ).rejects.toThrow(reason);
    expect(await snapshot(t)).toEqual(before);
    expect((await t.action(run, { pairs: w.pairs })).pairs[0].status).toBe("would-fold");
  };

  test("a real run refuses while the college lease is held", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await state(t, "mcbbRosters", { lease: { runId: "night", expiresAt: Date.now() + HOUR } });
    await refuses(t, w, /holds the lease until .* Wait for it to finish/);
  });

  test.each([
    ["mcbbRosterHistory", /The men's college basketball history stopped/],
    ["wcbbRosterHistory", /The women's college basketball history stopped/],
  ] as const)("a real run refuses while a stopped %s has its file on record", async (pass, reason) => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await state(t, "mcbbRosters", { stagedBlob: await blobOf(t, "h1"), lease: { runId: "h1", expiresAt: 1 } });
    await state(t, pass, history("h1", false));
    await refuses(t, w, reason);
  });

  test("an expired lease, a finished history and a dead night's file stop nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await state(t, "mcbbRosters", { stagedBlob: await blobOf(t, "night"), lease: { runId: "night", expiresAt: 1 } });
    await state(t, "mcbbRosterHistory", history("h1", true));
    await state(t, "wcbbRosterHistory", history("h2", false));
    expect((await t.action(run, { pairs: w.pairs, ...ARMED })).pairs[0].status).toBe("folded");
  });
});
