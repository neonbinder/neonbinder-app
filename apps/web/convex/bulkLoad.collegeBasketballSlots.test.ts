/**
 * NEO-835 — the armed bulk loader learns ESPN's college basketball slots.
 *
 * Teams: `espnCollegeBasketballTeamId` (`teams.externalIds`, text), one slot
 * for men and women because NB keeps one row per school. A team list in it is
 * tested against the college world. `candidateDrop` names the gender a row is
 * NOT, so a man and a woman of one name at one school stay two people.
 *
 * As in `bulkLoad.basketballSlots.test.ts`, a missed team slot is text too and
 * typecheck cannot see it: each place it belongs has a case here.
 *
 * Invented names and ids only, bar the small team numbers that show one number
 * meaning two teams.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import {
  collegeBasketballStintsFitCareer,
  playedInProLeague,
  readStintTeamFacts,
  type CandidateDrop,
  type ReadStintTeamFacts,
} from "./bulkLoad";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import type { PlayerSourceSlot } from "./lib/sourceSlots";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const CONFIRM = "BULK_LOAD" as const;
const SPORT = "Basketball";
const NAME = "Jordan Quillfeather";
const BORN = 2001;
type T = ReturnType<typeof convexTest>;
type TeamSlot = "espnNbaTeamId" | "espnWnbaTeamId" | "espnCollegeBasketballTeamId";
type Role = "manager" | "coach";

afterEach(() => vi.unstubAllEnvs());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function epoch(): Promise<number> {
  await sleep(5);
  const e = Date.now();
  await sleep(5);
  return e;
}

async function seedTeam(
  t: T,
  sportId: Id<"selectorOptions">,
  parts: {
    location: string;
    name: string;
    years?: { from: number; to?: number };
    leagueId?: Id<"leagues">;
    ids?: Partial<Record<TeamSlot, string>>;
  },
) {
  return t.run(async (ctx) =>
    ctx.db.insert("teams", {
      name: parts.name,
      location: parts.location,
      nameNormalized: normalizeTeamName(`${parts.location} ${parts.name}`),
      sportId,
      ...(parts.years ? { yearsActive: parts.years } : {}),
      ...(parts.leagueId ? { leagueId: parts.leagueId } : {}),
      ...(parts.ids ? { externalIds: parts.ids } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

async function world() {
  const t = convexTest(schema, modules);
  vi.stubEnv("ALLOW_BULK_LOAD", "true");
  const sportId = await t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value: SPORT,
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    }),
  );
  const league = (name: string, level: "major" | "college") =>
    t.run(async (ctx) =>
      ctx.db.insert("leagues", {
        name,
        nameNormalized: name.toLowerCase(),
        sportId,
        level,
        lastUpdated: 1_700_000_000_000,
      }),
    );
  const collegeLeague = await league("Invented College Conference", "college");
  const nbaLeague = await league("National Basketball Association", "major");
  const wnbaLeague = await league("Women's National Basketball Association", "major");
  // One number, three teams: college 1, NBA 1 and WNBA 1.
  const school = await seedTeam(t, sportId, { location: "Hollow State", name: "Ravens", leagueId: collegeLeague, ids: { espnCollegeBasketballTeamId: "1" } });
  const school2 = await seedTeam(t, sportId, { location: "Stonehollow", name: "Marlins", leagueId: collegeLeague, ids: { espnCollegeBasketballTeamId: "2" } });
  const unlinkedSchool = await seedTeam(t, sportId, { location: "Brightwater", name: "Otters", leagueId: collegeLeague });
  const nba = await seedTeam(t, sportId, { location: "Moonridge", name: "Vasquells", leagueId: nbaLeague, ids: { espnNbaTeamId: "1" } });
  const wnba = await seedTeam(t, sportId, { location: "Sunridge", name: "Comets", leagueId: wnbaLeague, ids: { espnWnbaTeamId: "1" } });
  return { t, sportId, school, school2, unlinkedSchool, nba, wnba };
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  extra: {
    stints?: Array<{ teamId: Id<"teams">; role?: Role }>;
    slots?: Partial<Record<PlayerSourceSlot, string>>;
  },
) {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("players", {
      name: NAME,
      nameNormalized: normalizePlayerName(NAME),
      sportId,
      birthYear: BORN,
      teamYears: (extra.stints ?? []).map((s) => ({ ...s, fromYear: 2021, toYear: 2022 })),
      lastUpdated: 1_700_000_000_000,
    });
    for (const [slot, value] of Object.entries(extra.slots ?? {})) {
      await ctx.db.insert("playerSourceIds", { playerId: id, slot: slot as PlayerSourceSlot, value });
    }
    return id;
  });
}

type PlayerIn = {
  key: string;
  name: string;
  birthYear?: number;
  sourceId?: { slot: PlayerSourceSlot; value: string };
  sourceTeamIds?: { slot: TeamSlot; values: string[] };
  candidateDrop?: CandidateDrop;
};
const callArgs = (loadStartedAt: number, rows: PlayerIn[]) => ({
  confirm: CONFIRM,
  sport: SPORT,
  loadStartedAt,
  players: rows.map((r) => ({ ...r, stints: [] })),
});
const players = async (t: T, rows: PlayerIn[]) =>
  t.mutation(internal.bulkLoad.upsertPlayers, callArgs(await epoch(), rows));
const previewPlayers = async (t: T, rows: PlayerIn[]) =>
  t.query(internal.bulkLoad.previewPlayers, callArgs(await epoch(), rows));

type TeamIn = {
  key: string;
  location: string;
  name: string;
  yearsActive?: { from: number; to?: number };
  sourceId?: { slot: TeamSlot; value: string };
};
const teamArgs = (rows: TeamIn[]) => ({ confirm: CONFIRM, sport: SPORT, teams: rows });
const teams = (t: T, rows: TeamIn[]) => t.mutation(internal.bulkLoad.upsertTeams, teamArgs(rows));
const externalIds = (t: T, id: Id<"teams">) =>
  t.run(async (ctx) => (await ctx.db.get(id))?.externalIds);
const allPlayers = (t: T) => t.run(async (ctx) => ctx.db.query("players").collect());

const college = (...values: string[]) => ({ slot: "espnCollegeBasketballTeamId" as const, values });
const collegeId = (value: string) => ({ slot: "espnCollegeBasketballTeamId" as const, value });

/** A men's and a women's row, each naming the other gender, and the slots and pro team they concern. */
const GENDERS = {
  men: { drop: "womensBasketball", own: "espnMcbbAthleteId", ownPro: "espnNbaAthleteId", other: "espnWcbbAthleteId", otherPro: "espnWnbaAthleteId", ownTeam: "nba", otherTeam: "wnba" },
  women: { drop: "mensBasketball", own: "espnWcbbAthleteId", ownPro: "espnWnbaAthleteId", other: "espnMcbbAthleteId", otherPro: "espnNbaAthleteId", ownTeam: "wnba", otherTeam: "nba" },
} as const;
type Gender = keyof typeof GENDERS;
const BOTH: Gender[] = ["men", "women"];

/** A row of one gender on the first school, with the guard unless told otherwise. */
const rowOf = (gender: Gender, over: Partial<PlayerIn> = {}): PlayerIn => ({
  key: gender,
  name: NAME,
  birthYear: BORN,
  sourceId: { slot: GENDERS[gender].own, value: "9500001" },
  sourceTeamIds: college("1"),
  candidateDrop: GENDERS[gender].drop,
  ...over,
});

// ---------------------------------------------------------------------------
// The team slot
// ---------------------------------------------------------------------------

describe("ESPN's college basketball team slot", () => {
  test("a create carries it, and a name adopt fills it beside another source's id", async () => {
    const { t, unlinkedSchool } = await world();
    await t.run(async (ctx) => ctx.db.patch(unlinkedSchool, { externalIds: { cfbdTeamId: 77 } }));
    const out = await teams(t, [
      { key: "fill", location: "Brightwater", name: "Otters", sourceId: collegeId("9300001") },
      { key: "new", location: "Newhollow", name: "Herons", sourceId: collegeId("9300002") },
    ]);
    expect(out.results[0]).toMatchObject({
      id: unlinkedSchool,
      status: "adopted",
      matchedBy: "name",
      filled: ["espnCollegeBasketballTeamId"],
    });
    expect(await externalIds(t, unlinkedSchool)).toEqual({ cfbdTeamId: 77, espnCollegeBasketballTeamId: "9300001" });
    expect(out.results[1].status).toBe("created");
    expect(await externalIds(t, out.results[1].id!)).toEqual({ espnCollegeBasketballTeamId: "9300002" });
  });

  test("NBA 1, WNBA 1 and college 1 are three teams, written and previewed", async () => {
    const { t, school, nba, wnba } = await world();
    const rows: TeamIn[] = [
      { key: "c", location: "Hollow State", name: "Ravens", sourceId: collegeId("1") },
      { key: "n", location: "Moonridge", name: "Vasquells", sourceId: { slot: "espnNbaTeamId", value: "1" } },
      { key: "w", location: "Sunridge", name: "Comets", sourceId: { slot: "espnWnbaTeamId", value: "1" } },
    ];
    const matches = [
      { id: school, matchedBy: "espnCollegeBasketballTeamId" },
      { id: nba, matchedBy: "espnNbaTeamId" },
      { id: wnba, matchedBy: "espnWnbaTeamId" },
    ];
    const preview = await t.query(internal.bulkLoad.previewTeams, teamArgs(rows));
    expect(preview.results).toMatchObject(matches.map((m) => ({ ...m, status: "would-adopt" })));
    const written = await teams(t, rows);
    expect(written.results).toMatchObject(matches.map((m) => ({ ...m, status: "adopted" })));
    expect(await externalIds(t, school)).toEqual({ espnCollegeBasketballTeamId: "1" });
    expect(await externalIds(t, nba)).toEqual({ espnNbaTeamId: "1" });
    expect(await externalIds(t, wnba)).toEqual({ espnWnbaTeamId: "1" });
  });

  test("an id on two era rows picks the era the row's seasons fall in", async () => {
    const { t, sportId } = await world();
    const era = (years: { from: number; to?: number }) =>
      seedTeam(t, sportId, { location: "Oldhollow", name: "Larks", years, ids: { espnCollegeBasketballTeamId: "9300003" } });
    await era({ from: 1950, to: 1999 });
    const now = await era({ from: 2000 });
    const out = await teams(t, [
      { key: "a", location: "Oldhollow", name: "Larks", yearsActive: { from: 2000 }, sourceId: collegeId("9300003") },
    ]);
    expect(out.results[0]).toMatchObject({ id: now, status: "adopted", matchedBy: "espnCollegeBasketballTeamId" });
  });

  test("another id on the school holds the row, and a bad id is refused", async () => {
    const { t, school } = await world();
    const out = await teams(t, [
      { key: "a", location: "Hollow State", name: "Ravens", sourceId: collegeId("9300004") },
    ]);
    expect(out.results[0]).toMatchObject({
      id: null,
      status: "ambiguous",
      disagreements: [{ field: "espnCollegeBasketballTeamId", nb: "1", mlb: "9300004" }],
    });
    expect(await externalIds(t, school)).toEqual({ espnCollegeBasketballTeamId: "1" });
    for (const bad of ["0", "01", "1.0", ""]) {
      await expect(
        teams(t, [{ key: "bad", location: "X", name: "Y", sourceId: collegeId(bad) }]),
      ).rejects.toThrow(/The ESPN college basketball team id for "bad" is not valid/);
    }
  });
});

// ---------------------------------------------------------------------------
// The college career fit
// ---------------------------------------------------------------------------

describe("sourceTeamIds in the college basketball slot", () => {
  test("a namesake at a listed school is adopted and gains the id", async () => {
    const { t, sportId, school } = await world();
    const id = await seedPlayer(t, sportId, { stints: [{ teamId: school }] });
    const out = await players(t, [rowOf("men", { sourceTeamIds: college("1", "2") })]);
    expect(out.results[0]).toMatchObject({ playerId: id, status: "adopted", filled: ["espnMcbbAthleteId"] });
  });

  test("a namesake at another school, or at an unlinked one, does not fit", async () => {
    for (const where of ["school2", "unlinkedSchool"] as const) {
      const w = await world();
      const id = await seedPlayer(w.t, w.sportId, { stints: [{ teamId: w.school }, { teamId: w[where] }] });
      const out = await players(w.t, [rowOf("men")]);
      expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous", candidates: [{ id }] });
    }
  });

  test("a pro stint is outside the college world: an NBA team numbered 1 is not school 1", async () => {
    const { t, sportId, nba } = await world();
    const id = await seedPlayer(t, sportId, { stints: [{ teamId: nba }] });
    const out = await players(t, [rowOf("men", { sourceTeamIds: college("2") })]);
    expect(out.results[0]).toMatchObject({ playerId: id, status: "adopted" });
  });

  test("a bad id in the list is refused", async () => {
    const { t } = await world();
    await expect(players(t, [rowOf("men", { sourceTeamIds: college("1", "x") })])).rejects.toThrow(
      /The ESPN college basketball team id for "men" is not valid/,
    );
  });

  test("the rule alone: every college-world stint must be on a listed school", () => {
    const at = (id?: string, over: Partial<ReadStintTeamFacts> = {}): ReadStintTeamFacts => ({
      inSport: true,
      leagueLevel: "college",
      hasParentClub: false,
      ...(id !== undefined ? { espnCollegeBasketballTeamId: id } : {}),
      ...over,
    });
    const career = new Set(["1", "2"]);
    expect(collegeBasketballStintsFitCareer([], career)).toBe(true);
    expect(collegeBasketballStintsFitCareer([at("1"), at("2"), null], career)).toBe(true);
    expect(collegeBasketballStintsFitCareer([at("1"), at("3")], career)).toBe(false);
    expect(collegeBasketballStintsFitCareer([at()], career)).toBe(false);
    expect(collegeBasketballStintsFitCareer([at("3", { inSport: false })], career)).toBe(true);
    expect(collegeBasketballStintsFitCareer([at("3", { leagueLevel: "major" })], career)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The gender guard
// ---------------------------------------------------------------------------

describe.each(BOTH)("candidateDrop on a %s's row: the other gender is never its match", (gender) => {
  const g = GENDERS[gender];

  test.each([g.other, g.otherPro])("a holder of %s at the same school is set aside, so the row creates", async (slot) => {
    const { t, sportId, school } = await world();
    const holder = await seedPlayer(t, sportId, { stints: [{ teamId: school }], slots: { [slot]: "9500009" } });
    const out = await players(t, [rowOf(gender)]);
    expect(out.results[0].status).toBe("created");
    expect(out.results[0].playerId).not.toBe(holder);
  });

  test.each([g.own, g.ownPro])("a holder of %s stays a candidate", async (slot) => {
    const { t, sportId, school } = await world();
    const holder = await seedPlayer(t, sportId, { stints: [{ teamId: school }], slots: { [slot]: "9500009" } });
    const out = await players(t, [rowOf(gender)]);
    expect(out.results[0]).toMatchObject({ playerId: holder, status: "adopted" });
  });

  test("a holder of an id of each gender, one player in both files, stays a candidate", async () => {
    const { t, sportId, school } = await world();
    const holder = await seedPlayer(t, sportId, {
      stints: [{ teamId: school }], slots: { [g.own]: "9500009", [g.other]: "9500009" },
    });
    const out = await players(t, [rowOf(gender)]);
    expect(out.results[0]).toMatchObject({ playerId: holder, status: "adopted" });
  });

  test("a playing stint in the other pro league does not fit; one in its own does", async () => {
    const no = await world();
    const other = await seedPlayer(no.t, no.sportId, { stints: [{ teamId: no.school }, { teamId: no[g.otherTeam] }] });
    const refused = await players(no.t, [rowOf(gender)]);
    expect(refused.results[0]).toMatchObject({ playerId: null, status: "ambiguous", candidates: [{ id: other }] });

    const yes = await world();
    const own = await seedPlayer(yes.t, yes.sportId, { stints: [{ teamId: yes.school }, { teamId: yes[g.ownTeam] }] });
    const adopted = await players(yes.t, [rowOf(gender)]);
    expect(adopted.results[0]).toMatchObject({ playerId: own, status: "adopted" });
  });

  test.each(["manager", "coach"] as const)("a former player who is now a %s in the other league still fits", async (role) => {
    const w = await world();
    const id = await seedPlayer(w.t, w.sportId, { stints: [{ teamId: w.school }, { teamId: w[g.otherTeam], role }] });
    const out = await players(w.t, [rowOf(gender)]);
    expect(out.results[0]).toMatchObject({ playerId: id, status: "adopted" });
  });

  test("playing and then managing one team in the other league is still playing there", async () => {
    const w = await world();
    const teamId = w[g.otherTeam];
    await seedPlayer(w.t, w.sportId, { stints: [{ teamId, role: "manager" }, { teamId }] });
    const out = await players(w.t, [rowOf(gender)]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
  });

  test("without the guard the same candidates match as they always did", async () => {
    const w = await world();
    const id = await seedPlayer(w.t, w.sportId, {
      stints: [{ teamId: w.school }, { teamId: w[g.otherTeam] }],
      slots: { [g.other]: "9500009", [g.otherPro]: "9500008" },
    });
    const out = await players(w.t, [rowOf(gender, { candidateDrop: undefined })]);
    expect(out.results[0]).toMatchObject({ playerId: id, status: "adopted" });
  });
});

describe("a man and a woman of one name in one call", () => {
  test("both are created, and the preview says so too", async () => {
    const { t } = await world();
    const rows = [rowOf("men"), rowOf("women")];
    const preview = await previewPlayers(t, rows);
    expect(preview.results.map((r) => r.status)).toEqual(["would-create", "would-create"]);
    expect(await allPlayers(t)).toEqual([]);
    const written = await players(t, rows);
    expect(written.results.map((r) => r.status)).toEqual(["created", "created"]);
    const again = await players(t, rows);
    expect(again.results.map((r) => r.playerId)).toEqual(written.results.map((r) => r.playerId));
    expect(await allPlayers(t)).toHaveLength(2);
  });

  test("two men of one name in one call are still a twin in the preview", async () => {
    const { t } = await world();
    const preview = await previewPlayers(t, [
      rowOf("men"),
      rowOf("men", { key: "men2", sourceId: { slot: "espnMcbbAthleteId", value: "9500002" } }),
    ]);
    expect(preview.results[1]).toMatchObject({ status: "ambiguous", reason: "created-this-run", twinOfKey: "men" });
  });
});

describe("readStintTeamFacts", () => {
  test("says who played only when asked; other callers see the facts they always did", async () => {
    const w = await world();
    const id = await seedPlayer(w.t, w.sportId, { stints: [{ teamId: w.school }, { teamId: w.wnba, role: "coach" }] });
    const read = (want?: { played?: boolean }) =>
      w.t.run(async (ctx) =>
        readStintTeamFacts(
          ctx,
          (await ctx.db.get(id)) as Doc<"players">,
          w.sportId,
          { teams: new Map(), leagueLevels: new Map() },
          () => undefined,
          want,
        ),
      );
    const plain = await read();
    expect(plain.every((f) => f !== null && !("played" in f))).toBe(true);
    expect(plain[0]).toMatchObject({ leagueLevel: "college", espnCollegeBasketballTeamId: "1" });
    const asked = await read({ played: true });
    expect(asked.map((f) => f?.played)).toEqual([true, false]);
    expect(playedInProLeague(asked, "espnWnbaTeamId")).toBe(false);
  });
});
