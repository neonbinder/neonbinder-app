/**
 * NEO-834 — the armed bulk loader learns ESPN's basketball slots.
 *
 * Players and coaches: `espnNbaAthleteId`, `espnWnbaAthleteId`,
 * `espnNbaCoachId`, `espnWnbaCoachId` (player side table, one id per person).
 * Teams: `espnNbaTeamId`, `espnWnbaTeamId` (`teams.externalIds`, text). ESPN
 * reuses old athlete ids from one league to the next, so each id is scoped to
 * its league's slot: an id one league's player holds never finds the other
 * league's player. A team list (`sourceTeamIds`) in either slot is tested
 * against the pro basketball world, reading THAT league's team ids only.
 *
 * The team-slot cases below are the ones typecheck cannot see: a missed slot
 * is text too, so a `teamsHoldingLink` that forgot it queries the nflverse
 * index and finds nobody, a `rowTeamCareer` that forgot it skips the fit, and a
 * `ReadStintTeamFacts` that forgot the push makes every fit fail.
 *
 * Invented names and ids only (>= 9000000), bar the small team numbers that
 * show one number meaning two clubs in two leagues.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import type { PlayerSourceSlot } from "./lib/sourceSlots";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const CONFIRM = "BULK_LOAD" as const;
const SPORT = "Basketball";
type T = ReturnType<typeof convexTest>;
type LeagueLevel = "major" | "college";
type TeamIds = { espnNbaTeamId?: string; espnWnbaTeamId?: string };

afterEach(() => vi.unstubAllEnvs());

function armed() {
  vi.stubEnv("ALLOW_BULK_LOAD", "true");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function epoch(): Promise<number> {
  await sleep(5);
  const e = Date.now();
  await sleep(5);
  return e;
}

async function seedSport(t: T, value = SPORT) {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value,
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

async function seedLeague(t: T, sportId: Id<"selectorOptions">, name: string, level: LeagueLevel) {
  return t.run(async (ctx) =>
    ctx.db.insert("leagues", {
      name,
      nameNormalized: name.trim().toLowerCase(),
      sportId,
      level,
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

async function seedTeam(
  t: T,
  sportId: Id<"selectorOptions">,
  parts: {
    location?: string;
    name: string;
    years?: { from: number; to?: number };
    leagueId?: Id<"leagues">;
    ids?: TeamIds;
  },
) {
  const full = parts.location ? `${parts.location} ${parts.name}` : parts.name;
  return t.run(async (ctx) =>
    ctx.db.insert("teams", {
      name: parts.name,
      ...(parts.location ? { location: parts.location } : {}),
      nameNormalized: normalizeTeamName(full),
      sportId,
      ...(parts.years ? { yearsActive: parts.years } : {}),
      ...(parts.leagueId ? { leagueId: parts.leagueId } : {}),
      ...(parts.ids ? { externalIds: parts.ids } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

/** A player, with side-table slots attached the way the owner module stores them. */
async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: {
    birthYear?: number;
    slots?: Partial<Record<PlayerSourceSlot, string>>;
    teams?: Id<"teams">[];
  } = {},
) {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.birthYear !== undefined ? { birthYear: extra.birthYear } : {}),
      ...(extra.teams
        ? { teamYears: extra.teams.map((teamId) => ({ teamId, fromYear: 2019, toYear: 2019 })) }
        : {}),
      lastUpdated: 1_700_000_000_000,
    });
    for (const [slot, value] of Object.entries(extra.slots ?? {})) {
      await ctx.db.insert("playerSourceIds", {
        playerId: id,
        slot: slot as PlayerSourceSlot,
        value: value!,
      });
    }
    return id;
  });
}

const player = (t: T, id: Id<"players">) => t.run(async (ctx) => ctx.db.get(id));
const team = (t: T, id: Id<"teams">) => t.run(async (ctx) => ctx.db.get(id));
const allPlayers = (t: T) => t.run(async (ctx) => ctx.db.query("players").collect());
const allTeams = (t: T) => t.run(async (ctx) => ctx.db.query("teams").collect());
const sourceRows = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query("playerSourceIds").collect())
      .map((r) => ({ playerId: r.playerId, slot: r.slot, value: r.value }))
      .sort((a, b) => `${a.slot}${a.value}`.localeCompare(`${b.slot}${b.value}`)),
  );

type PlayerIn = {
  key: string;
  name: string;
  birthYear?: number;
  sourceId?: { slot: PlayerSourceSlot; value: string };
  sourceTeamIds?: { slot: "espnNbaTeamId" | "espnWnbaTeamId"; values: string[] };
};
const players = (t: T, loadStartedAt: number, rows: PlayerIn[]) =>
  t.mutation(internal.bulkLoad.upsertPlayers, {
    confirm: CONFIRM,
    sport: SPORT,
    loadStartedAt,
    players: rows.map((r) => ({ ...r, stints: [] })),
  });

type TeamIn = {
  key: string;
  location?: string;
  name: string;
  yearsActive?: { from: number; to?: number };
  sourceId?: { slot: "espnNbaTeamId" | "espnWnbaTeamId"; value: string };
};
const teams = (t: T, rows: TeamIn[]) =>
  t.mutation(internal.bulkLoad.upsertTeams, { confirm: CONFIRM, sport: SPORT, teams: rows });

const nbaId = (value: string) => ({ slot: "espnNbaAthleteId" as const, value });
const wnbaId = (value: string) => ({ slot: "espnWnbaAthleteId" as const, value });
const nbaTeams = (...values: string[]) => ({ slot: "espnNbaTeamId" as const, values });
const wnbaTeams = (...values: string[]) => ({ slot: "espnWnbaTeamId" as const, values });

// ---------------------------------------------------------------------------
// Players: the four slots, scoped to their league
// ---------------------------------------------------------------------------

describe("ESPN basketball player and coach slots", () => {
  test("a create attaches each slot's id in the side table, never in externalIds", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    const out = await players(t, await epoch(), [
      { key: "a", name: "Zed Quillfeather", birthYear: 1991, sourceId: nbaId("9100001") },
      { key: "b", name: "Orin Vasquell", birthYear: 1992, sourceId: wnbaId("9100002") },
      { key: "c", name: "Tam Brightwater", sourceId: { slot: "espnNbaCoachId", value: "9100003" } },
      { key: "d", name: "Ula Moonridge", sourceId: { slot: "espnWnbaCoachId", value: "9100004" } },
    ]);
    expect(out.results.map((r) => r.status)).toEqual(["created", "created", "created", "created"]);
    const [a, b, c, d] = out.results.map((r) => r.playerId!);
    expect((await player(t, a))?.externalIds).toBeUndefined();
    expect(await sourceRows(t)).toEqual([
      { playerId: a, slot: "espnNbaAthleteId", value: "9100001" },
      { playerId: c, slot: "espnNbaCoachId", value: "9100003" },
      { playerId: b, slot: "espnWnbaAthleteId", value: "9100002" },
      { playerId: d, slot: "espnWnbaCoachId", value: "9100004" },
    ]);
  });

  test("step 0: found by the id under another spelling, in its own slot", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Zed Quillfeather", {
      slots: { espnNbaAthleteId: "9100001" },
    });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Z. Quillfeather", sourceId: nbaId("9100001") },
    ]);
    expect(out.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "espnNbaAthleteId",
      birthYearCheck: "espnNbaAthleteId",
    });
    expect(out.results[0].filled).toBeUndefined();
    expect(await allPlayers(t)).toHaveLength(1);
    expect(await sourceRows(t)).toHaveLength(1);
  });

  test("a WNBA row whose id an NBA player holds does not match him: it creates its own player", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    // One small number, two people: ESPN reuses an old id in the other league.
    const nbaPlayer = await seedPlayer(t, sportId, "Zed Quillfeather", {
      slots: { espnNbaAthleteId: "91" },
    });
    const out = await players(t, await epoch(), [
      { key: "w", name: "Orin Vasquell", birthYear: 1990, sourceId: wnbaId("91") },
    ]);
    expect(out.results[0]).toMatchObject({ status: "created" });
    const wnbaPlayer = out.results[0].playerId!;
    expect(wnbaPlayer).not.toBe(nbaPlayer);
    expect(await allPlayers(t)).toHaveLength(2);
    expect(await sourceRows(t)).toEqual([
      { playerId: nbaPlayer, slot: "espnNbaAthleteId", value: "91" },
      { playerId: wnbaPlayer, slot: "espnWnbaAthleteId", value: "91" },
    ]);
  });

  test("one id per person per league: the player the name found carries another NBA id, held, never relinked", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Zed Quillfeather", {
      birthYear: 1990,
      slots: { espnNbaAthleteId: "9100001" },
    });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Zed Quillfeather", birthYear: 1990, sourceId: nbaId("9100002") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].disagreements).toEqual([
      { field: "espnNbaAthleteId", nb: "9100001", mlb: "9100002" },
    ]);
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "espnNbaAthleteId", value: "9100001" }]);
  });

  test("a bad value is refused naming the row and the league's slot, not the value", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    for (const bad of ["0", "09100001", "9100001.0", " 91", ""]) {
      const run = players(t, await epoch(), [{ key: "bad", name: "Padded", sourceId: wnbaId(bad) }]);
      await expect(run).rejects.toThrow(/The ESPN WNBA athlete id for "bad" is not valid/);
    }
    expect(await allPlayers(t)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Teams: the two team slots
// ---------------------------------------------------------------------------

describe("ESPN basketball team slots", () => {
  test("a create carries the text in its slot; a name adopt fills it where the row has none", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const quill = await seedTeam(t, sportId, { location: "Brightwater", name: "Quillfeathers" });
    const out = await teams(t, [
      { key: "q", location: "Brightwater", name: "Quillfeathers", sourceId: { slot: "espnNbaTeamId", value: "9100003" } },
      { key: "v", location: "Moonridge", name: "Vasquells", sourceId: { slot: "espnWnbaTeamId", value: "9200003" } },
    ]);
    expect(out.results[0]).toMatchObject({
      id: quill,
      status: "adopted",
      matchedBy: "name",
      filled: ["espnNbaTeamId"],
    });
    expect((await team(t, quill))?.externalIds).toEqual({ espnNbaTeamId: "9100003" });
    expect(out.results[1].status).toBe("created");
    expect((await team(t, out.results[1].id!))?.externalIds).toEqual({ espnWnbaTeamId: "9200003" });
  });

  test("step 0: each slot's id finds its own league's era row by index; a rerun converges", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    // NBA 3 and WNBA 3 are different clubs.
    const nbaOld = await seedTeam(t, sportId, {
      location: "Brightwater",
      name: "Quillfeathers",
      years: { from: 1990, to: 1999 },
      ids: { espnNbaTeamId: "3" },
    });
    const nbaNew = await seedTeam(t, sportId, {
      location: "Brightwater",
      name: "Quillfeathers",
      years: { from: 2000 },
      ids: { espnNbaTeamId: "3" },
    });
    const wnba = await seedTeam(t, sportId, {
      location: "Moonridge",
      name: "Vasquells",
      years: { from: 1997 },
      ids: { espnWnbaTeamId: "3" },
    });
    const nbaRow: TeamIn = {
      key: "n",
      location: "Brightwater",
      name: "Quillfeathers",
      yearsActive: { from: 2000 },
      sourceId: { slot: "espnNbaTeamId", value: "3" },
    };
    const wnbaRow: TeamIn = {
      key: "w",
      location: "Moonridge",
      name: "Vasquells",
      yearsActive: { from: 1997 },
      sourceId: { slot: "espnWnbaTeamId", value: "3" },
    };
    const first = await teams(t, [nbaRow, wnbaRow]);
    expect(first.results[0]).toMatchObject({ id: nbaNew, status: "adopted", matchedBy: "espnNbaTeamId" });
    expect(first.results[1]).toMatchObject({ id: wnba, status: "adopted", matchedBy: "espnWnbaTeamId" });
    const again = await teams(t, [nbaRow, wnbaRow]);
    expect(again.results.map((r) => r.id)).toEqual([nbaNew, wnba]);
    expect((await team(t, nbaOld))?.externalIds).toEqual({ espnNbaTeamId: "3" });
    expect(await allTeams(t)).toHaveLength(3);
  });

  test("a different id on the row the name found holds the row; a bad id and a second id are refused", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const quill = await seedTeam(t, sportId, {
      location: "Brightwater",
      name: "Quillfeathers",
      ids: { espnNbaTeamId: "9100003" },
    });
    const out = await teams(t, [
      { key: "a", location: "Brightwater", name: "Quillfeathers", sourceId: { slot: "espnNbaTeamId", value: "9100004" } },
    ]);
    expect(out.results[0]).toMatchObject({ id: null, status: "ambiguous" });
    expect(out.results[0].disagreements).toEqual([
      { field: "espnNbaTeamId", nb: "9100003", mlb: "9100004" },
    ]);
    expect((await team(t, quill))?.externalIds).toEqual({ espnNbaTeamId: "9100003" });
    for (const bad of ["0", "03", "3.0", ""]) {
      await expect(
        teams(t, [{ key: "t", name: "Bad", sourceId: { slot: "espnWnbaTeamId", value: bad } }]),
      ).rejects.toThrow(/The ESPN WNBA team id for "t" is not valid/);
    }
    await expect(
      t.mutation(internal.bulkLoad.upsertTeams, {
        confirm: CONFIRM,
        sport: SPORT,
        teams: [{ key: "t", name: "Both", mlbamId: 3, sourceId: { slot: "espnNbaTeamId", value: "3" } }],
      }),
    ).rejects.toThrow(/"t" carries both mlbamId and sourceId/);
  });
});

// ---------------------------------------------------------------------------
// The pro basketball world fit
// ---------------------------------------------------------------------------

describe("sourceTeamIds: the team test keyed on ESPN's NBA and WNBA team ids", () => {
  async function world() {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const nbaLeague = await seedLeague(t, sportId, "National Basketball Association", "major");
    const wnbaLeague = await seedLeague(t, sportId, "Women's National Basketball Association", "major");
    const collegeLeague = await seedLeague(t, sportId, "Invented College Conference", "college");
    // NBA 3 and WNBA 3 are different clubs; the NBA 4 club is a third.
    const nba3 = await seedTeam(t, sportId, { location: "Brightwater", name: "Quillfeathers", leagueId: nbaLeague, ids: { espnNbaTeamId: "3" } });
    const nba4 = await seedTeam(t, sportId, { location: "Stonehollow", name: "Marlins", leagueId: nbaLeague, ids: { espnNbaTeamId: "4" } });
    const wnba3 = await seedTeam(t, sportId, { location: "Moonridge", name: "Vasquells", leagueId: wnbaLeague, ids: { espnWnbaTeamId: "3" } });
    const school = await seedTeam(t, sportId, { location: "Hollow State", name: "Ravens", leagueId: collegeLeague });
    return { t, sportId, nbaLeague, nba3, nba4, wnba3, school };
  }

  test("an NBA row: a namesake with a stint on another NBA team does not fit; his own team does (held for the link rule)", async () => {
    const { t, sportId, nba3, nba4 } = await world();
    const id = await seedPlayer(t, sportId, "Zed Quillfeather", { teams: [nba3] });
    const misfit = await players(t, await epoch(), [
      { key: "a", name: "Zed Quillfeather", sourceId: nbaId("9100001"), sourceTeamIds: nbaTeams("4") },
    ]);
    expect(misfit.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(await sourceRows(t)).toEqual([]);

    const fits = await players(t, await epoch(), [
      { key: "a", name: "Zed Quillfeather", sourceId: nbaId("9100001"), sourceTeamIds: nbaTeams("3", "4") },
    ]);
    expect(fits.results[0]).toMatchObject({ playerId: null, status: "held", birthYearCheck: "incoming-undated" });
    expect(fits.results[0].candidates?.map((c) => c.id)).toEqual([id]);
    expect(await sourceRows(t)).toEqual([]);
    expect(nba4).toBeDefined();
  });

  test("an NBA row never fits a candidate with a WNBA stint, even when the numbers agree", async () => {
    const { t, sportId, wnba3 } = await world();
    await seedPlayer(t, sportId, "Orin Vasquell", { teams: [wnba3] });
    // The WNBA club holds WNBA id 3; the NBA row lists NBA id 3 (another club).
    const nbaRow = await players(t, await epoch(), [
      { key: "a", name: "Orin Vasquell", sourceId: nbaId("9100002"), sourceTeamIds: nbaTeams("3") },
    ]);
    expect(nbaRow.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
  });

  test("a WNBA row fits the candidate on the WNBA club it lists, and not one on an NBA club that shares the number", async () => {
    const { t, sportId, nba3, wnba3 } = await world();
    const wnbaPlayer = await seedPlayer(t, sportId, "Orin Vasquell", { teams: [wnba3] });
    const fits = await players(t, await epoch(), [
      { key: "a", name: "Orin Vasquell", sourceId: wnbaId("9100002"), sourceTeamIds: wnbaTeams("3") },
    ]);
    expect(fits.results[0]).toMatchObject({ playerId: null, status: "held" });
    expect(fits.results[0].candidates?.map((c) => c.id)).toEqual([wnbaPlayer]);

    await seedPlayer(t, sportId, "Tam Brightwater", { teams: [nba3] });
    const misfit = await players(t, await epoch(), [
      { key: "b", name: "Tam Brightwater", sourceId: wnbaId("9100003"), sourceTeamIds: wnbaTeams("3") },
    ]);
    expect(misfit.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
  });

  test("a college stint and a team outside the sport neither block nor confirm", async () => {
    const { t, sportId, nba3, school } = await world();
    const id = await seedPlayer(t, sportId, "Ken Abroad", { teams: [school, nba3] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Ken Abroad", sourceId: nbaId("9100004"), sourceTeamIds: nbaTeams("3") },
    ]);
    expect(out.results[0]).toMatchObject({ status: "held" });
    expect(out.results[0].candidates?.map((c) => c.id)).toEqual([id]);
  });

  test("a pro team with no id in the league's slot cannot match, so the candidate is ambiguous", async () => {
    const { t, sportId, nbaLeague } = await world();
    const unlinked = await seedTeam(t, sportId, { name: "Unlinked Lions", leagueId: nbaLeague });
    await seedPlayer(t, sportId, "Dana Doe", { teams: [unlinked] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Dana Doe", sourceId: nbaId("9100005"), sourceTeamIds: nbaTeams("3") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
  });

  test("the list is bounded and checked: a bad id is refused, and a second list on the row is refused", async () => {
    const { t } = await world();
    await expect(
      players(t, await epoch(), [
        { key: "a", name: "Bad List", sourceId: nbaId("9100006"), sourceTeamIds: nbaTeams("3", "x") },
      ]),
    ).rejects.toThrow(/The ESPN NBA team id for "a" is not valid/);
    await expect(
      t.mutation(internal.bulkLoad.upsertPlayers, {
        confirm: CONFIRM,
        sport: SPORT,
        loadStartedAt: await epoch(),
        players: [
          { key: "a", name: "Two Lists", stints: [], mlbTeamIds: [1], sourceTeamIds: wnbaTeams("3") },
        ],
      }),
    ).rejects.toThrow(/"a" carries both mlbTeamIds and sourceTeamIds/);
  });
});
