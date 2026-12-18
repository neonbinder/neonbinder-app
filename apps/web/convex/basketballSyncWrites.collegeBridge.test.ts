/**
 * NEO-835 (D6) - the pro nights and the players the college night made. A
 * drafted player is found by his college ESPN id; a same-name player with a
 * DIFFERENT college id is linked only on proof, else asked about; a player with
 * no college id is handled as before. Invented names and ids only.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { BasketballLeague } from "./lib/basketballSync/leagues";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import type { PlayerSourceSlot } from "./lib/sourceSlots";
import { normalizePlayerName } from "./players";
import schema from "./schema";
import { normalizeTeamName } from "./teams";

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
type Stint = NonNullable<Doc<"players">["teamYears"]>[number];
/** The stint year: the college season labelled S ended in the spring before it. */
const S = 2026;
const NAME = "Dexter Quillfeather";
const BORN = "2004-05-06";

beforeEach(() => vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true"));
afterEach(() => vi.unstubAllEnvs());

/** A moment after every seed: a player made since the run began is one the loader never adopts by name. */
const nightStart = async () => {
  await new Promise((resolve) => setTimeout(resolve, 3));
  return Date.now();
};

async function world() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport", value: "Basketball", platformData: {}, children: [], lastUpdated: 1,
    });
    const league = (name: string, level: "college" | "major") =>
      ctx.db.insert("leagues", { name, nameNormalized: name.toLowerCase(), sportId, level, lastUpdated: 1 });
    const college = await league("Invented Conference", "college");
    const major = await league("Invented Pros", "major");
    const team = (name: string, leagueId: Id<"leagues">, externalIds: Doc<"teams">["externalIds"]) =>
      ctx.db.insert("teams", {
        name, nameNormalized: normalizeTeamName(name), sportId, leagueId, externalIds, lastUpdated: 1,
      });
    return {
      sportId,
      ravens: await team("Hollow State Ravens", college, { espnCollegeBasketballTeamId: "9001" }),
      nba: await team("Harbor Foxes", major, { espnNbaTeamId: "9001" }),
      wnba: await team("Prairie Wrens", major, { espnWnbaTeamId: "9001" }),
    };
  });
  return { t, ...ids };
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  extra: { name?: string; teamYears?: Stint[]; slot?: [PlayerSourceSlot, string]; birthDate?: string; birthYear?: number } = {},
) {
  return t.run(async (ctx) => {
    const { name = NAME, slot, ...rest } = extra;
    const id = await ctx.db.insert("players", {
      name, nameNormalized: normalizePlayerName(name), sportId, ...rest, lastUpdated: 1,
    });
    if (slot) await linkPlayerSourceId(ctx, id, slot[0], slot[1]);
    return id;
  });
}

type Row = { athleteId: string; fullName: string; birthDate?: string };
const apply = async (t: T, league: BasketballLeague, teamId: Id<"teams">, rows: Row[]) =>
  t.mutation(internal.basketballSyncWrites.applyRoster, {
    plan: false, league, season: S, teamId, teamCode: "9001", loadStartedAt: await nightStart(), rows,
  });

const snapshot = (t: T) =>
  t.run(async (ctx) => ({
    players: await ctx.db.query("players").collect(),
    sourceIds: await ctx.db.query("playerSourceIds").collect(),
    questions: await ctx.db.query("mlbSyncSuggestions").collect(),
  }));
const heldBy = async (t: T, id: Id<"players">) =>
  (await snapshot(t)).sourceIds.filter((r) => r.playerId === id).map((r) => [r.slot, r.value]);

describe("the pro night finds a college player by his id", () => {
  test.each([
    ["nba", "espnMcbbAthleteId", "espnNbaAthleteId"],
    ["wnba", "espnWcbbAthleteId", "espnWnbaAthleteId"],
  ] as const)("%s: he is linked, keeps his college id and gets the season; a rerun writes nothing", async (league, college, pro) => {
    const w = await world();
    const { t, sportId, ravens } = w;
    const id = await seedPlayer(t, sportId, {
      slot: [college, "5001"],
      teamYears: [{ teamId: ravens, fromYear: 2022, toYear: 2025 }],
    });
    const rows = [{ athleteId: "5001", fullName: NAME, birthDate: BORN }];
    expect(await apply(t, league, w[league], rows)).toMatchObject({ counts: { stintsAdded: 1 } });
    const after = await snapshot(t);
    expect(after.players).toHaveLength(1);
    expect(after.questions).toEqual([]);
    expect(after.players[0].teamYears).toEqual(
      expect.arrayContaining([
        { teamId: ravens, fromYear: 2022, toYear: 2025 },
        { teamId: w[league], fromYear: S, toYear: S },
      ]),
    );
    expect(await heldBy(t, id)).toEqual([[college, "5001"], [pro, "5001"]]);
    await apply(t, league, w[league], rows);
    expect(await snapshot(t)).toEqual(after);
  });

  test("a new pro NB does not hold is created with no college id", async () => {
    const { t, nba } = await world();
    await apply(t, "nba", nba, [{ athleteId: "5001", fullName: NAME, birthDate: BORN }]);
    expect((await snapshot(t)).sourceIds.map((r) => [r.slot, r.value])).toEqual([["espnNbaAthleteId", "5001"]]);
  });

  test("the id held under another name is a question, never a link", async () => {
    const { t, sportId, nba } = await world();
    const id = await seedPlayer(t, sportId, { name: "Marla Thistlewood", slot: ["espnMcbbAthleteId", "5001"] });
    await apply(t, "nba", nba, [{ athleteId: "5001", fullName: NAME, birthDate: BORN }]);
    const { players, questions } = await snapshot(t);
    expect(players).toHaveLength(1);
    expect(questions).toMatchObject([
      { kind: "playerIdentity", targetId: id, sourceId: { slot: "espnNbaAthleteId", value: "5001" } },
    ]);
    expect(await heldBy(t, id)).toEqual([["espnMcbbAthleteId", "5001"]]);
  });
});

describe("a same-name player with a different college id", () => {
  /** He left Hollow State after the season labelled `last`. */
  const from = (teamId: Id<"teams">, last: number) => [{ teamId, fromYear: last - 2, toYear: last }];

  test.each([
    ["his birth date", { birthDate: BORN }, S - 3, true],
    ["his birth year, when NB holds only that", { birthYear: 2004 }, S - 3, true],
    ["his last college season ending where the pros begin", {}, S, true],
    ["the same birth year but another day", { birthDate: "2004-11-12" }, S - 3, false],
    ["nothing but the name", {}, S - 1, false],
    ["college after the pro season", {}, S + 1, false],
  ] as const)("%s", async (_, born, last, links) => {
    const { t, sportId, ravens, nba } = await world();
    const id = await seedPlayer(t, sportId, { slot: ["espnMcbbAthleteId", "4001"], teamYears: from(ravens, last), ...born });
    const rows = [{ athleteId: "5001", fullName: NAME, birthDate: BORN }];
    await apply(t, "nba", nba, rows);
    const after = await snapshot(t);
    expect(after.players).toHaveLength(1);
    expect(await heldBy(t, id)).toEqual([
      ["espnMcbbAthleteId", "4001"],
      ...(links ? [["espnNbaAthleteId", "5001"]] : []),
    ]);
    expect(after.players[0].teamYears).toHaveLength(links ? 2 : 1);
    expect(after.questions).toHaveLength(links ? 0 : 1);
    if (!links) {
      expect(after.questions[0]).toMatchObject({ kind: "playerIdentity", reason: "nameTie", syncSource: "hoopr", targetId: id });
    }
    await apply(t, "nba", nba, rows);
    expect(await snapshot(t)).toEqual(after);
  });

  test("an equal birth date links him though he has a college season after the first pro year; a birth year does not", async () => {
    const { t, sportId, ravens, nba } = await world();
    const seed = (name: string, value: string, born: { birthDate: string } | { birthYear: number }) =>
      seedPlayer(t, sportId, { name, slot: ["espnMcbbAthleteId", value], teamYears: from(ravens, S + 1), ...born });
    const dated = await seed(NAME, "4001", { birthDate: BORN });
    const yearOnly = await seed("Rowan Pettibone", "4002", { birthYear: 2004 });
    await apply(t, "nba", nba, [
      { athleteId: "5001", fullName: NAME, birthDate: BORN },
      { athleteId: "5002", fullName: "Rowan Pettibone", birthDate: BORN },
    ]);
    expect(await heldBy(t, dated)).toEqual([["espnMcbbAthleteId", "4001"], ["espnNbaAthleteId", "5001"]]);
    expect(await heldBy(t, yearOnly)).toHaveLength(1);
    const { players, questions } = await snapshot(t);
    expect(players).toHaveLength(2);
    expect(questions).toMatchObject([{ targetId: yearOnly }]);
  });

  test("with no college stint on him, only a birth date can prove it", async () => {
    const { t, sportId, nba } = await world();
    const proven = await seedPlayer(t, sportId, { slot: ["espnMcbbAthleteId", "4001"], birthDate: BORN });
    const other = await seedPlayer(t, sportId, { name: "Rowan Pettibone", slot: ["espnMcbbAthleteId", "4002"] });
    await apply(t, "nba", nba, [
      { athleteId: "5001", fullName: NAME, birthDate: BORN },
      { athleteId: "5002", fullName: "Rowan Pettibone", birthDate: BORN },
    ]);
    expect(await heldBy(t, proven)).toHaveLength(2);
    expect(await heldBy(t, other)).toHaveLength(1);
    expect((await snapshot(t)).questions).toMatchObject([{ targetId: other }]);
  });

  test("one who already played in the league is not proven by this season being a first one", async () => {
    const { t, sportId, ravens, nba } = await world();
    const id = await seedPlayer(t, sportId, {
      slot: ["espnMcbbAthleteId", "4001"],
      teamYears: [...from(ravens, S), { teamId: nba, fromYear: S - 5, toYear: S - 4 }],
    });
    await apply(t, "nba", nba, [{ athleteId: "5001", fullName: NAME }]);
    expect(await heldBy(t, id)).toHaveLength(1);
    expect((await snapshot(t)).questions).toHaveLength(1);
  });

  test.each(["nba", "wnba"] as const)(
    "%s: one holding college ids of both genders is linked on an equal whole birth date, else asked about",
    async (league) => {
      const w = await world();
      const { t, sportId, ravens } = w;
      const people = [
        ["Dexter Quillfeather", {}, false],
        ["Rowan Pettibone", { birthYear: 2004 }, false],
        ["Juniper Kestrelby", { birthDate: BORN }, true],
      ] as const;
      for (const [i, [name, born, links]] of people.entries()) {
        const id = await seedPlayer(t, sportId, { name, slot: ["espnMcbbAthleteId", `400${i}`], teamYears: from(ravens, S), ...born });
        await t.run((ctx) => linkPlayerSourceId(ctx, id, "espnWcbbAthleteId", `400${i}`));
        await apply(t, league, w[league], [{ athleteId: `500${i}`, fullName: name, birthDate: BORN }]);
        expect(await heldBy(t, id)).toHaveLength(links ? 3 : 2);
        const { players, questions } = await snapshot(t);
        expect(players).toHaveLength(i + 1);
        expect(questions.filter((q) => q.targetId === id)).toHaveLength(links ? 0 : 1);
      }
    },
  );

  test.each([
    ["nba", "espnWcbbAthleteId"],
    ["nba", "espnWnbaAthleteId"],
    ["wnba", "espnMcbbAthleteId"],
    ["wnba", "espnNbaAthleteId"],
  ] as const)("%s: a holder of %s is of the other gender: set aside, not asked about, and a new player is made", async (league, slot) => {
    const w = await world();
    const id = await seedPlayer(w.t, w.sportId, { slot: [slot, "5001"], birthDate: BORN });
    await apply(w.t, league, w[league], [{ athleteId: "5001", fullName: NAME, birthDate: BORN }]);
    expect(await heldBy(w.t, id)).toEqual([[slot, "5001"]]);
    const { players, questions } = await snapshot(w.t);
    expect(players).toHaveLength(2);
    expect(questions).toEqual([]);
  });

  test.each([["nba", "wnba"], ["wnba", "nba"]] as const)(
    "%s: one known only by a %s career is never linked, but is still asked about",
    async (league, other) => {
      const w = await world();
      const id = await seedPlayer(w.t, w.sportId, { teamYears: [{ teamId: w[other], fromYear: 2023, toYear: 2025 }] });
      await apply(w.t, league, w[league], [{ athleteId: "5001", fullName: NAME, birthDate: BORN }]);
      expect(await heldBy(w.t, id)).toEqual([]);
      expect((await snapshot(w.t)).questions).toMatchObject([{ targetId: id }]);
    },
  );
});

describe("a same-name player with no college id", () => {
  test("is linked by name as before, and a different birth year still makes a new player", async () => {
    const { t, sportId, nba } = await world();
    const undated = await seedPlayer(t, sportId);
    const older = await seedPlayer(t, sportId, { name: "Rowan Pettibone", birthYear: 1980 });
    await apply(t, "nba", nba, [
      { athleteId: "5001", fullName: NAME, birthDate: BORN },
      { athleteId: "5002", fullName: "Rowan Pettibone", birthDate: BORN },
    ]);
    expect(await heldBy(t, undated)).toEqual([["espnNbaAthleteId", "5001"]]);
    expect(await heldBy(t, older)).toEqual([]);
    const { players, questions } = await snapshot(t);
    expect(players).toHaveLength(3);
    expect(questions).toEqual([]);
  });
});
