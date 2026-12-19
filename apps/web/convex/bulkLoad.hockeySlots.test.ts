/**
 * NEO-907 — the armed bulk loader learns the NHL's slots.
 *
 * Players and coaches: `nhlPlayerId`, `nhlCoachId` (player side table, one id
 * per person, text). Teams: `nhlTeamId` (`teams.externalIds`, text). The NHL's
 * team id is not unique on NB's side: one id can sit on two era rows of one club
 * (a renamed franchise), so `by_nhl_team_id` returns a list and the row's years
 * pick among them. A team list (`sourceTeamIds`) in the slot is tested against
 * the hockey world: a team in the synced sport whose league level is major.
 *
 * The team-slot cases below are the ones typecheck cannot see: a missed slot
 * is text too, so a `teamsHoldingLink` that forgot it queries the nflverse
 * index and finds nobody (or the wrong row), a `rowTeamCareer` that forgot it
 * skips the fit, a `stintsFitTeamCareer` that forgot it runs the nflverse test,
 * and a `ReadStintTeamFacts` that forgot the push makes every fit fail.
 *
 * A draftee arrives with an empty team list and no stint. The empty list still
 * switches the team test on, exactly as MLB's empty `mlbTeamIds` does (NEO-701).
 *
 * Invented names and ids only (>= 8999000 for players), bar the small team
 * numbers that show one number meaning two era rows.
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
const SPORT = "Hockey";
type T = ReturnType<typeof convexTest>;
type LeagueLevel = "major" | "minor" | "college";
type TeamIds = { nhlTeamId?: string; nflverseTeam?: string };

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
  sourceTeamIds?: { slot: "nhlTeamId"; values: string[] };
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
  sourceId?: { slot: "nhlTeamId"; value: string };
};
const teams = (t: T, rows: TeamIn[]) =>
  t.mutation(internal.bulkLoad.upsertTeams, { confirm: CONFIRM, sport: SPORT, teams: rows });

const playerId = (value: string) => ({ slot: "nhlPlayerId" as const, value });
const coachId = (value: string) => ({ slot: "nhlCoachId" as const, value });
const nhlTeams = (...values: string[]) => ({ slot: "nhlTeamId" as const, values });
const nhlTeam = (value: string) => ({ slot: "nhlTeamId" as const, value });

// ---------------------------------------------------------------------------
// Players and coaches: the two slots
// ---------------------------------------------------------------------------

describe("NHL player and coach slots", () => {
  test("a create attaches each slot's id in the side table, never in externalIds", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    const out = await players(t, await epoch(), [
      { key: "a", name: "Zed Quillfeather", birthYear: 1991, sourceId: playerId("8999001") },
      { key: "c", name: "Tam Brightwater", sourceId: coachId("9001") },
    ]);
    expect(out.results.map((r) => r.status)).toEqual(["created", "created"]);
    const [a, c] = out.results.map((r) => r.playerId!);
    expect((await player(t, a))?.externalIds).toBeUndefined();
    expect(await sourceRows(t)).toEqual([
      { playerId: c, slot: "nhlCoachId", value: "9001" },
      { playerId: a, slot: "nhlPlayerId", value: "8999001" },
    ]);
  });

  test("step 0: found by the id under another spelling, in its own slot", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Zed Quillfeather", {
      slots: { nhlPlayerId: "8999001" },
    });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Z. Quillfeather", sourceId: playerId("8999001") },
    ]);
    expect(out.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "nhlPlayerId",
      birthYearCheck: "nhlPlayerId",
    });
    expect(out.results[0].filled).toBeUndefined();
    expect(await allPlayers(t)).toHaveLength(1);
    expect(await sourceRows(t)).toHaveLength(1);
  });

  test("a coach id never finds the player slot's holder, nor the reverse: the slots are scoped", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    // One small number, two people: a coach key and a player id never share a slot.
    const skater = await seedPlayer(t, sportId, "Zed Quillfeather", {
      slots: { nhlPlayerId: "8999001", nhlCoachId: "9001" },
    });
    const out = await players(t, await epoch(), [
      { key: "c", name: "Orin Vasquell", birthYear: 1960, sourceId: coachId("9002") },
    ]);
    expect(out.results[0]).toMatchObject({ status: "created" });
    expect(out.results[0].playerId).not.toBe(skater);
    expect(await allPlayers(t)).toHaveLength(2);
  });

  test("one id per person per slot: the player the name found carries another NHL id, held, never relinked", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Zed Quillfeather", {
      birthYear: 1990,
      slots: { nhlPlayerId: "8999001" },
    });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Zed Quillfeather", birthYear: 1990, sourceId: playerId("8999002") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].disagreements).toEqual([
      { field: "nhlPlayerId", nb: "8999001", mlb: "8999002" },
    ]);
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "nhlPlayerId", value: "8999001" }]);
  });

  test("a bad value is refused naming the row and the slot, not the value", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    for (const bad of ["0", "9999001", "899900", "89990011", "08999001", "8999001.0", " 8999001", ""]) {
      const run = players(t, await epoch(), [{ key: "bad", name: "Padded", sourceId: playerId(bad) }]);
      await expect(run).rejects.toThrow(/The NHL player id for "bad" is not valid/);
    }
    for (const bad of ["0", "09", "1234567", "9.0", ""]) {
      const run = players(t, await epoch(), [{ key: "bad", name: "Padded", sourceId: coachId(bad) }]);
      await expect(run).rejects.toThrow(/The NHL coach id for "bad" is not valid/);
    }
    expect(await allPlayers(t)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Teams: the team slot, one id on two era rows
// ---------------------------------------------------------------------------

describe("NHL team slot", () => {
  test("a create carries the text in its slot; a name adopt fills it where the row has none", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const quill = await seedTeam(t, sportId, { location: "Brightwater", name: "Quillfeathers" });
    const out = await teams(t, [
      { key: "q", location: "Brightwater", name: "Quillfeathers", sourceId: nhlTeam("9") },
      { key: "v", location: "Moonridge", name: "Vasquells", sourceId: nhlTeam("101") },
    ]);
    expect(out.results[0]).toMatchObject({
      id: quill,
      status: "adopted",
      matchedBy: "name",
      filled: ["nhlTeamId"],
    });
    expect((await team(t, quill))?.externalIds).toEqual({ nhlTeamId: "9" });
    expect(out.results[1].status).toBe("created");
    expect((await team(t, out.results[1].id!))?.externalIds).toEqual({ nhlTeamId: "101" });
  });

  test("step 0: one id on two era rows, the row's years pick the era; a rerun converges and the other row is untouched", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    // Two era rows of one club hold id 24.
    const older = await seedTeam(t, sportId, {
      location: "Brightwater",
      name: "Quillfeathers",
      years: { from: 1993, to: 2005 },
      ids: { nhlTeamId: "24" },
    });
    const newer = await seedTeam(t, sportId, {
      location: "Brightwater",
      name: "Quillfeathers",
      years: { from: 2006 },
      ids: { nhlTeamId: "24" },
    });
    const row: TeamIn = {
      key: "n",
      location: "Brightwater",
      name: "Quillfeathers",
      yearsActive: { from: 2006 },
      sourceId: nhlTeam("24"),
    };
    const first = await teams(t, [row]);
    expect(first.results[0]).toMatchObject({ id: newer, status: "adopted", matchedBy: "nhlTeamId" });
    const again = await teams(t, [row]);
    expect(again.results.map((r) => r.id)).toEqual([newer]);
    const earlier = await teams(t, [{ ...row, key: "o", yearsActive: { from: 1993, to: 2005 } }]);
    expect(earlier.results[0]).toMatchObject({ id: older, status: "adopted", matchedBy: "nhlTeamId" });
    expect((await team(t, older))?.externalIds).toEqual({ nhlTeamId: "24" });
    expect((await team(t, newer))?.externalIds).toEqual({ nhlTeamId: "24" });
    expect(await allTeams(t)).toHaveLength(2);
  });

  test("a row with no id never reads the NHL index: the name finds its row and the two-era rows are left alone", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const older = await seedTeam(t, sportId, {
      location: "Brightwater",
      name: "Quillfeathers",
      years: { from: 1993, to: 2005 },
      ids: { nhlTeamId: "24" },
    });
    const newer = await seedTeam(t, sportId, {
      location: "Brightwater",
      name: "Quillfeathers",
      years: { from: 2006 },
      ids: { nhlTeamId: "24" },
    });
    const bare = await seedTeam(t, sportId, { location: "Moonridge", name: "Vasquells" });
    const out = await teams(t, [{ key: "v", location: "Moonridge", name: "Vasquells" }]);
    expect(out.results[0]).toMatchObject({ id: bare, status: "adopted", matchedBy: "name" });
    expect((await team(t, bare))?.externalIds).toBeUndefined();
    expect((await team(t, older))?.externalIds).toEqual({ nhlTeamId: "24" });
    expect((await team(t, newer))?.externalIds).toEqual({ nhlTeamId: "24" });
  });

  test("a different id on the row the name found holds the row; a bad id and a second id are refused", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const quill = await seedTeam(t, sportId, {
      location: "Brightwater",
      name: "Quillfeathers",
      ids: { nhlTeamId: "9" },
    });
    const out = await teams(t, [
      { key: "a", location: "Brightwater", name: "Quillfeathers", sourceId: nhlTeam("10") },
    ]);
    expect(out.results[0]).toMatchObject({ id: null, status: "ambiguous" });
    expect(out.results[0].disagreements).toEqual([{ field: "nhlTeamId", nb: "9", mlb: "10" }]);
    expect((await team(t, quill))?.externalIds).toEqual({ nhlTeamId: "9" });
    for (const bad of ["0", "09", "1000", "3.0", ""]) {
      await expect(teams(t, [{ key: "t", name: "Bad", sourceId: nhlTeam(bad) }])).rejects.toThrow(
        /The NHL team id for "t" is not valid/,
      );
    }
    await expect(
      t.mutation(internal.bulkLoad.upsertTeams, {
        confirm: CONFIRM,
        sport: SPORT,
        teams: [{ key: "t", name: "Both", mlbamId: 3, sourceId: nhlTeam("3") }],
      }),
    ).rejects.toThrow(/"t" carries both mlbamId and sourceId/);
  });

  test("an nhl id never reaches the nflverse index: a row holding the same text there is found by its name, not by the id", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    // The nflverse slot happens to hold the same text, on a row answering to the
    // incoming name. A lookup that fell through to `by_nflverse_team` would
    // adopt it by the id; the NHL index holds nothing, so the name does.
    const decoy = await seedTeam(t, sportId, {
      location: "Brightwater",
      name: "Quillfeathers",
      ids: { nflverseTeam: "24" },
    });
    const out = await teams(t, [
      { key: "q", location: "Brightwater", name: "Quillfeathers", sourceId: nhlTeam("24") },
    ]);
    expect(out.results[0]).toMatchObject({
      id: decoy,
      status: "adopted",
      matchedBy: "name",
      filled: ["nhlTeamId"],
    });
    expect((await team(t, decoy))?.externalIds).toEqual({ nflverseTeam: "24", nhlTeamId: "24" });
  });
});

// ---------------------------------------------------------------------------
// The hockey world fit
// ---------------------------------------------------------------------------

describe("sourceTeamIds: the team test keyed on the NHL's team id", () => {
  async function world() {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const nhl = await seedLeague(t, sportId, "National Hockey League", "major");
    const farm = await seedLeague(t, sportId, "Invented Minor League", "minor");
    const collegeLeague = await seedLeague(t, sportId, "Invented College Conference", "college");
    const nhl3 = await seedTeam(t, sportId, { location: "Brightwater", name: "Quillfeathers", leagueId: nhl, ids: { nhlTeamId: "3" } });
    const nhl4 = await seedTeam(t, sportId, { location: "Stonehollow", name: "Marlins", leagueId: nhl, ids: { nhlTeamId: "4" } });
    const farmTeam = await seedTeam(t, sportId, { location: "Moonridge", name: "Vasquells", leagueId: farm });
    const school = await seedTeam(t, sportId, { location: "Hollow State", name: "Ravens", leagueId: collegeLeague });
    return { t, sportId, nhl, nhl3, nhl4, farmTeam, school };
  }

  test("a namesake with a stint on another NHL team does not fit; his own team does (held for the link rule)", async () => {
    const { t, sportId, nhl3 } = await world();
    const id = await seedPlayer(t, sportId, "Zed Quillfeather", { teams: [nhl3] });
    const misfit = await players(t, await epoch(), [
      { key: "a", name: "Zed Quillfeather", sourceId: playerId("8999001"), sourceTeamIds: nhlTeams("4") },
    ]);
    expect(misfit.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(await sourceRows(t)).toEqual([]);

    const fits = await players(t, await epoch(), [
      { key: "a", name: "Zed Quillfeather", sourceId: playerId("8999001"), sourceTeamIds: nhlTeams("3", "4") },
    ]);
    expect(fits.results[0]).toMatchObject({ playerId: null, status: "held", birthYearCheck: "incoming-undated" });
    expect(fits.results[0].candidates?.map((c) => c.id)).toEqual([id]);
    expect(await sourceRows(t)).toEqual([]);
  });

  test("a minor-league stint, a college stint and a team in another sport neither block nor confirm", async () => {
    const { t, sportId, nhl3, farmTeam, school } = await world();
    const otherSport = await seedSport(t, "Baseball");
    const otherLeague = await seedLeague(t, otherSport, "Invented Major Baseball League", "major");
    const abroad = await seedTeam(t, otherSport, { name: "Elsewhere Owls", leagueId: otherLeague, ids: { nhlTeamId: "77" } });
    const id = await seedPlayer(t, sportId, "Ken Abroad", { teams: [farmTeam, school, abroad, nhl3] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Ken Abroad", sourceId: playerId("8999004"), sourceTeamIds: nhlTeams("3") },
    ]);
    expect(out.results[0]).toMatchObject({ status: "held" });
    expect(out.results[0].candidates?.map((c) => c.id)).toEqual([id]);
  });

  test("a major-league team with no NHL id cannot match, so the candidate is ambiguous", async () => {
    const { t, sportId, nhl } = await world();
    const unlinked = await seedTeam(t, sportId, { name: "Unlinked Lions", leagueId: nhl });
    await seedPlayer(t, sportId, "Dana Doe", { teams: [unlinked] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Dana Doe", sourceId: playerId("8999005"), sourceTeamIds: nhlTeams("3") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
  });

  test("the list is read from the NHL slot only: a team holding the same text in the nflverse slot does not fit", async () => {
    const { t, sportId, nhl } = await world();
    const decoy = await seedTeam(t, sportId, {
      location: "Pinecrest",
      name: "Herons",
      leagueId: nhl,
      ids: { nflverseTeam: "3" },
    });
    await seedPlayer(t, sportId, "Ann Decoy", { teams: [decoy] });
    // The nflverse test would fit this (its code "3" is in the list); the hockey test does not.
    const out = await players(t, await epoch(), [
      { key: "a", name: "Ann Decoy", sourceId: playerId("8999006"), sourceTeamIds: nhlTeams("3") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
  });

  test("the list is bounded and checked: a bad id is refused, and a second list on the row is refused", async () => {
    const { t } = await world();
    await expect(
      players(t, await epoch(), [
        { key: "a", name: "Bad List", sourceId: playerId("8999007"), sourceTeamIds: nhlTeams("3", "x") },
      ]),
    ).rejects.toThrow(/The NHL team id for "a" is not valid/);
    await expect(
      t.mutation(internal.bulkLoad.upsertPlayers, {
        confirm: CONFIRM,
        sport: SPORT,
        loadStartedAt: await epoch(),
        players: [
          { key: "a", name: "Two Lists", stints: [], mlbTeamIds: [1], sourceTeamIds: nhlTeams("3") },
        ],
      }),
    ).rejects.toThrow(/"a" carries both mlbTeamIds and sourceTeamIds/);
  });
});

// ---------------------------------------------------------------------------
// A draftee: an empty team list switches the team test on
// ---------------------------------------------------------------------------

describe("a draftee: an empty NHL team list", () => {
  test("a same-name player with a major-league stint is a question, never an adopt", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const nhl = await seedLeague(t, sportId, "National Hockey League", "major");
    const nhl3 = await seedTeam(t, sportId, { location: "Brightwater", name: "Quillfeathers", leagueId: nhl, ids: { nhlTeamId: "3" } });
    await seedPlayer(t, sportId, "Zed Quillfeather", { birthYear: 1990, teams: [nhl3] });
    const out = await players(t, await epoch(), [
      { key: "d", name: "Zed Quillfeather", birthYear: 1990, sourceId: playerId("8999010"), sourceTeamIds: nhlTeams() },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(await allPlayers(t)).toHaveLength(1);
    expect(await sourceRows(t)).toEqual([]);
  });

  test("the same row with no team list at all is adopted: the empty list is what turns the test on", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const nhl = await seedLeague(t, sportId, "National Hockey League", "major");
    const nhl3 = await seedTeam(t, sportId, { location: "Brightwater", name: "Quillfeathers", leagueId: nhl, ids: { nhlTeamId: "3" } });
    const id = await seedPlayer(t, sportId, "Zed Quillfeather", { birthYear: 1990, teams: [nhl3] });
    const out = await players(t, await epoch(), [
      { key: "d", name: "Zed Quillfeather", birthYear: 1990, sourceId: playerId("8999010") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: id, status: "adopted" });
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "nhlPlayerId", value: "8999010" }]);
  });

  test("a same-name player with no stint in the world fits the empty list and is adopted", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const farm = await seedLeague(t, sportId, "Invented Minor League", "minor");
    const farmTeam = await seedTeam(t, sportId, { location: "Moonridge", name: "Vasquells", leagueId: farm });
    const bare = await seedPlayer(t, sportId, "Ula Moonridge", { birthYear: 2006 });
    const farmhand = await seedPlayer(t, sportId, "Tam Brightwater", { birthYear: 2006, teams: [farmTeam] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Ula Moonridge", birthYear: 2006, sourceId: playerId("8999011"), sourceTeamIds: nhlTeams() },
      { key: "b", name: "Tam Brightwater", birthYear: 2006, sourceId: playerId("8999012"), sourceTeamIds: nhlTeams() },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: bare, status: "adopted" });
    expect(out.results[1]).toMatchObject({ playerId: farmhand, status: "adopted" });
    expect(await allPlayers(t)).toHaveLength(2);
  });

  test("a draftee with no same-name player is created", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    const out = await players(t, await epoch(), [
      { key: "d", name: "Fresh Prospect", birthYear: 2008, sourceId: playerId("8999013"), sourceTeamIds: nhlTeams() },
    ]);
    expect(out.results[0]).toMatchObject({ status: "created" });
    expect(await sourceRows(t)).toEqual([
      { playerId: out.results[0].playerId, slot: "nhlPlayerId", value: "8999013" },
    ]);
  });
});
