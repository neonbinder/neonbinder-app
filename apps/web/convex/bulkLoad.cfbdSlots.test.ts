/**
 * NEO-772 (C4a) — the armed bulk loader learns the CFBD slots.
 *
 * `cfbdAthleteId` / `cfbdCoachId` (player side table) and `cfbdTeamId`
 * (`teams.externalIds`, a number) behave exactly as `gsisId` / `nflverseTeam`
 * do (`bulkLoad.sourceSlots.test.ts`): matched first, refused when repeated in
 * a call, held on a conflict, gap-filled on an adopt, attached on a create.
 * Also pinned here: the college-world team fit (`sourceTeamIds` in the
 * `cfbdTeamId` slot) and the P6 `candidateDrop` row option, both branches.
 *
 * Every test asserts the outcome AND the rows left behind.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import type { PlayerSourceSlot } from "./lib/sourceSlots";
import {
  collegeStintsFitCareer,
  isCollegeWorldTeam,
  type CandidateDrop,
  type ReadStintTeamFacts,
} from "./bulkLoad";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const CONFIRM = "BULK_LOAD" as const;
const SPORT = "Football";
type T = ReturnType<typeof convexTest>;
type LeagueLevel = "major" | "college";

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

async function seedLeague(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  level: LeagueLevel,
) {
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
    cfbdTeamId?: number;
    nflverseTeam?: string;
  },
) {
  const full = parts.location ? `${parts.location} ${parts.name}` : parts.name;
  const externalIds = {
    ...(parts.cfbdTeamId !== undefined ? { cfbdTeamId: parts.cfbdTeamId } : {}),
    ...(parts.nflverseTeam !== undefined ? { nflverseTeam: parts.nflverseTeam } : {}),
  };
  return t.run(async (ctx) =>
    ctx.db.insert("teams", {
      name: parts.name,
      ...(parts.location ? { location: parts.location } : {}),
      nameNormalized: normalizeTeamName(full),
      sportId,
      ...(parts.years ? { yearsActive: parts.years } : {}),
      ...(parts.leagueId ? { leagueId: parts.leagueId } : {}),
      ...(Object.keys(externalIds).length > 0 ? { externalIds } : {}),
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
/** Every side row, sorted. */
const sourceRows = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query("playerSourceIds").collect())
      .map((r) => ({ playerId: r.playerId, slot: r.slot, value: r.value }))
      .sort((a, b) => `${a.slot}${a.value}`.localeCompare(`${b.slot}${b.value}`)),
  );

type Stint = { teamId: Id<"teams">; fromYear?: number; toYear?: number };
type PlayerIn = {
  key: string;
  name: string;
  birthYear?: number;
  sourceId?: { slot: PlayerSourceSlot; value: string };
  sourceTeamIds?: { slot: "cfbdTeamId"; values: number[] };
  candidateDrop?: CandidateDrop;
  decision?: { adopt: Id<"players"> } | { create: true };
  stints?: Stint[];
};
const players = (t: T, loadStartedAt: number, rows: PlayerIn[]) =>
  t.mutation(internal.bulkLoad.upsertPlayers, {
    confirm: CONFIRM,
    sport: SPORT,
    loadStartedAt,
    players: rows.map((r) => ({ ...r, stints: r.stints ?? [] })),
  });
const previewPlayers = (t: T, loadStartedAt: number, rows: PlayerIn[]) =>
  t.query(internal.bulkLoad.previewPlayers, {
    confirm: CONFIRM,
    sport: SPORT,
    loadStartedAt,
    players: rows.map((r) => ({ ...r, stints: r.stints ?? [] })),
  });

type TeamIn = {
  key: string;
  location?: string;
  name: string;
  league?: string;
  yearsActive?: { from: number; to?: number };
  sourceId?: { slot: "cfbdTeamId"; value: number } | { slot: "nflverseTeam"; value: string };
  decision?: { adopt: Id<"teams"> } | { create: true };
};
const teams = (t: T, rows: TeamIn[]) =>
  t.mutation(internal.bulkLoad.upsertTeams, { confirm: CONFIRM, sport: SPORT, teams: rows });

/**
 * A CFBD row has no birth year, so the identity rule's one fitting candidate comes back
 * `held` (`incoming-undated`) with that candidate listed, for the engine's link rule to
 * adopt by decision. Nothing is written.
 */
const expectHeldOn = (
  result: { status: string; playerId: Id<"players"> | null; birthYearCheck?: string; candidates?: Array<{ id: Id<"players"> }> },
  id: Id<"players">,
) => {
  expect(result).toMatchObject({ playerId: null, status: "held", birthYearCheck: "incoming-undated" });
  expect(result.candidates?.map((c) => c.id)).toEqual([id]);
};

const athlete = (value: string) => ({ slot: "cfbdAthleteId" as const, value });
const coach = (value: string) => ({ slot: "cfbdCoachId" as const, value });

// ---------------------------------------------------------------------------
// Players: the cfbd slots
// ---------------------------------------------------------------------------

describe("a player row's cfbd slots work the way gsisId does", () => {
  test("a create attaches the id in the side table, never in externalIds", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    const out = await players(t, await epoch(), [
      { key: "a", name: "Caleb Williams", sourceId: athlete("4431611") },
      { key: "b", name: "Lane Kiffin", sourceId: coach("4528") },
    ]);
    expect(out.results.map((r) => r.status)).toEqual(["created", "created"]);
    const [a, b] = out.results.map((r) => r.playerId!);
    expect((await player(t, a))?.externalIds).toBeUndefined();
    expect(await sourceRows(t)).toEqual([
      { playerId: a, slot: "cfbdAthleteId", value: "4431611" },
      { playerId: b, slot: "cfbdCoachId", value: "4528" },
    ]);
  });

  test("step 0: found by the id under another spelling; a rerun fills nothing", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Caleb Williams", {
      slots: { cfbdAthleteId: "4431611" },
    });
    const e = await epoch();
    const out = await players(t, e, [
      { key: "a", name: "C. Williams", sourceId: athlete("4431611") },
    ]);
    expect(out.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "cfbdAthleteId",
      birthYearCheck: "cfbdAthleteId",
    });
    expect(out.results[0].filled).toBeUndefined();
    expect((await player(t, id))?.name).toBe("Caleb Williams");
    expect(await allPlayers(t)).toHaveLength(1);
    expect(await sourceRows(t)).toHaveLength(1);
  });

  test("an adopt fills the id where the player has none; the rerun then finds him by it", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Justin Fields", { birthYear: 1999 });
    const e = await epoch();
    const out = await players(t, e, [
      { key: "a", name: "Justin Fields", sourceId: athlete("4362887"), decision: { adopt: id } },
    ]);
    expect(out.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "decision",
      filled: ["cfbdAthleteId"],
    });
    expect(await sourceRows(t)).toEqual([
      { playerId: id, slot: "cfbdAthleteId", value: "4362887" },
    ]);
    const again = await players(t, e, [
      { key: "a", name: "Justin Fields", sourceId: athlete("4362887") },
    ]);
    expect(again.results[0]).toMatchObject({ playerId: id, matchedBy: "cfbdAthleteId" });
    expect(again.results[0].filled).toBeUndefined();
    expect(await sourceRows(t)).toHaveLength(1);
  });

  test("NEO-822: the player the name found already carries a cfbd id: he takes the second id too, never loses the first", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Mike Johnson", {
      birthYear: 1999,
      slots: { cfbdAthleteId: "111" },
    });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Mike Johnson", birthYear: 1999, sourceId: athlete("222") },
    ]);
    expect(out.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "name",
      filled: ["cfbdAthleteId"],
    });
    expect(out.results[0].disagreements ?? []).toEqual([]);
    expect(await sourceRows(t)).toEqual([
      { playerId: id, slot: "cfbdAthleteId", value: "111" },
      { playerId: id, slot: "cfbdAthleteId", value: "222" },
    ]);
    // The rerun finds him by either id and fills nothing.
    const again = await players(t, await epoch(), [
      { key: "a", name: "Mike Johnson", birthYear: 1999, sourceId: athlete("222") },
    ]);
    expect(again.results[0]).toMatchObject({ playerId: id, matchedBy: "cfbdAthleteId" });
    expect(again.results[0].filled).toBeUndefined();
    expect(await sourceRows(t)).toHaveLength(2);
  });

  test("NEO-822: a decision adopt of a player who holds a cfbd id attaches the second id", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Mike Johnson", { slots: { cfbdAthleteId: "111" } });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Mike Johnson", sourceId: athlete("222"), decision: { adopt: id } },
    ]);
    expect(out.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "decision",
      filled: ["cfbdAthleteId"],
    });
    expect(out.results[0].disagreements ?? []).toEqual([]);
    expect(await sourceRows(t)).toEqual([
      { playerId: id, slot: "cfbdAthleteId", value: "111" },
      { playerId: id, slot: "cfbdAthleteId", value: "222" },
    ]);
    expect(await allPlayers(t)).toHaveLength(1);
  });

  test("a one-value slot is unchanged: the player the name found carries another coach id, held, never relinked", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Mike Johnson", {
      slots: { cfbdCoachId: "111" },
    });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Mike Johnson", sourceId: coach("222") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].disagreements).toEqual([
      { field: "cfbdCoachId", nb: "111", mlb: "222" },
    ]);
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "cfbdCoachId", value: "111" }]);
  });

  test("an id held by two rows, or by a player outside this sport, holds the row", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const baseball = await seedSport(t, "Baseball");
    await seedPlayer(t, sportId, "Twin A", { slots: { cfbdAthleteId: "9" } });
    await seedPlayer(t, sportId, "Twin B", { slots: { cfbdAthleteId: "9" } });
    const elsewhere = await seedPlayer(t, baseball, "Deion Sanders", {
      slots: { cfbdAthleteId: "77" },
    });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Anyone", sourceId: athlete("9") },
      { key: "b", name: "Deion Sanders", sourceId: athlete("77") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].disagreements?.[0].field).toBe("cfbdAthleteId");
    expect(out.results[1]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[1].candidates?.map((c) => c.id)).toEqual([elsewhere]);
    expect(await allPlayers(t)).toHaveLength(3);
  });

  test("the preview reports the fill and writes nothing", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Justin Fields");
    const out = await previewPlayers(t, await epoch(), [
      { key: "a", name: "Justin Fields", sourceId: athlete("4362887") },
      { key: "b", name: "Brand New", sourceId: athlete("5") },
    ]);
    // A CFBD row has no birth year, so a bare name match is held for the engine's link rule.
    expect(out.results[0]).toMatchObject({
      playerId: null,
      status: "held",
      birthYearCheck: "incoming-undated",
    });
    expect(out.results[0].candidates?.map((c) => c.id)).toEqual([id]);
    expect(out.results[1]).toMatchObject({ playerId: null, status: "would-create" });
    expect(await sourceRows(t)).toEqual([]);
    expect(await allPlayers(t)).toHaveLength(1);
  });

  test("a bad value is refused naming the row and slot, not the value; one value twice is a repeat; two slots are not", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    const bad = players(t, await epoch(), [
      { key: "ok", name: "Fine Player", sourceId: athlete("1") },
      { key: "bad", name: "Padded", sourceId: coach(" 4528") },
    ]);
    await expect(bad).rejects.toThrow(/The CFBD coach id for "bad" is not valid/);
    await expect(bad).rejects.not.toThrow(/4528/);
    await expect(
      players(t, await epoch(), [
        { key: "a", name: "One Man", sourceId: athlete("12") },
        { key: "b", name: "Other Man", sourceId: athlete("12") },
      ]),
    ).rejects.toThrow(/The same CFBD athlete id is on both "a" and "b" in this call/);
    expect(await allPlayers(t)).toEqual([]);

    const out = await players(t, await epoch(), [
      { key: "a", name: "One Man", sourceId: athlete("12") },
      { key: "b", name: "Other Man", sourceId: coach("12") },
    ]);
    expect(out.summary.created).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Teams: the cfbdTeamId slot
// ---------------------------------------------------------------------------

describe("a team row's cfbdTeamId works the way mlbamId does", () => {
  const id = (value: number) => ({ slot: "cfbdTeamId" as const, value });

  test("a create carries the number; a name adopt fills it where the row has none", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const sooners = await seedTeam(t, sportId, { location: "Oklahoma", name: "Sooners" });
    const out = await teams(t, [
      { key: "ou", location: "Oklahoma", name: "Sooners", sourceId: id(201) },
      { key: "tx", location: "Texas", name: "Longhorns", sourceId: id(251) },
    ]);
    expect(out.results[0]).toMatchObject({
      id: sooners,
      status: "adopted",
      matchedBy: "name",
      filled: ["cfbdTeamId"],
    });
    expect((await team(t, sooners))?.externalIds).toEqual({ cfbdTeamId: 201 });
    expect(out.results[1].status).toBe("created");
    expect((await team(t, out.results[1].id!))?.externalIds).toEqual({ cfbdTeamId: 251 });
  });

  test("step 0: the id finds the era row the seasons fall in; a rerun converges", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const old = await seedTeam(t, sportId, {
      location: "Texas A&M",
      name: "Aggies",
      years: { from: 1990, to: 2011 },
      cfbdTeamId: 245,
    });
    const next = await seedTeam(t, sportId, {
      location: "Texas A&M",
      name: "Aggies",
      years: { from: 2012 },
      cfbdTeamId: 245,
    });
    const row = {
      key: "tamu",
      location: "Texas A&M",
      name: "Aggies",
      yearsActive: { from: 2012 },
      sourceId: id(245),
    };
    const first = await teams(t, [row]);
    expect(first.results[0]).toMatchObject({ id: next, status: "adopted", matchedBy: "cfbdTeamId" });
    expect(first.results[0].filled).toEqual([]);
    const again = await teams(t, [row]);
    expect(again.results[0]).toMatchObject({ id: next, matchedBy: "cfbdTeamId" });
    expect((await team(t, old))?.externalIds).toEqual({ cfbdTeamId: 245 });
    expect(await allTeams(t)).toHaveLength(2);
  });

  test("a different number on the row the name found holds the row", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const miami = await seedTeam(t, sportId, {
      location: "Miami",
      name: "Hurricanes",
      cfbdTeamId: 2390,
    });
    const out = await teams(t, [
      { key: "a", location: "Miami", name: "Hurricanes", sourceId: id(2391) },
    ]);
    expect(out.results[0]).toMatchObject({ id: null, status: "ambiguous" });
    expect(out.results[0].disagreements).toEqual([
      { field: "cfbdTeamId", nb: "2390", mlb: "2391" },
    ]);
    expect((await team(t, miami))?.externalIds).toEqual({ cfbdTeamId: 2390 });
  });

  test("a non-positive or fractional number, and a second id on the row, are refused", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    await expect(teams(t, [{ key: "t", name: "Zero", sourceId: id(0) }])).rejects.toThrow(
      /The CFBD team id for "t" is not valid/,
    );
    await expect(teams(t, [{ key: "t", name: "Half", sourceId: id(1.5) }])).rejects.toThrow(
      /The CFBD team id for "t" is not valid/,
    );
    await expect(
      t.mutation(internal.bulkLoad.upsertTeams, {
        confirm: CONFIRM,
        sport: SPORT,
        teams: [{ key: "t", name: "Both", mlbamId: 3, sourceId: id(5) }],
      }),
    ).rejects.toThrow(/"t" carries both mlbamId and sourceId/);
    expect(await allTeams(t)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The college-world fit
// ---------------------------------------------------------------------------

describe("collegeStintsFitCareer", () => {
  const college = (cfbdTeamId?: number): ReadStintTeamFacts => ({
    inSport: true,
    leagueLevel: "college",
    hasParentClub: false,
    ...(cfbdTeamId !== undefined ? { cfbdTeamId } : {}),
  });

  test("college world is a team in the sport whose league level is college", () => {
    expect(isCollegeWorldTeam(college(1))).toBe(true);
    expect(isCollegeWorldTeam(null)).toBe(false);
    expect(isCollegeWorldTeam({ ...college(1), inSport: false })).toBe(false);
    expect(isCollegeWorldTeam({ ...college(1), leagueLevel: "major" })).toBe(false);
    expect(isCollegeWorldTeam({ inSport: true, hasParentClub: false })).toBe(false);
  });

  test("every college-world stint must be on a team the person lists; others are ignored", () => {
    const career = new Set([201, 251]);
    expect(collegeStintsFitCareer([college(201), college(251)], career)).toBe(true);
    expect(collegeStintsFitCareer([college(201), college(99)], career)).toBe(false);
    // Never linked: cannot match.
    expect(collegeStintsFitCareer([college()], career)).toBe(false);
    // Outside the world, and gone, are ignored; no stints passes.
    expect(
      collegeStintsFitCareer(
        [{ inSport: true, leagueLevel: "major", hasParentClub: false, cfbdTeamId: 99 }, null],
        career,
      ),
    ).toBe(true);
    expect(collegeStintsFitCareer([], career)).toBe(true);
  });
});

describe("sourceTeamIds: the team test keyed on CFBD team ids", () => {
  async function world() {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const ncaa = await seedLeague(t, sportId, "NCAA FBS", "college");
    const nfl = await seedLeague(t, sportId, "National Football League", "major");
    const ou = await seedTeam(t, sportId, { location: "Oklahoma", name: "Sooners", leagueId: ncaa, cfbdTeamId: 201 });
    const tx = await seedTeam(t, sportId, { location: "Texas", name: "Longhorns", leagueId: ncaa, cfbdTeamId: 251 });
    const bears = await seedTeam(t, sportId, { name: "Bears", leagueId: nfl, nflverseTeam: "CHI" });
    return { t, sportId, ncaa, ou, tx, bears };
  }
  const cfbdTeams = (...values: number[]) => ({ slot: "cfbdTeamId" as const, values });

  test("a lone candidate whose college stint is not the person's team is ambiguous; a fitting one is held for the link rule", async () => {
    const { t, sportId, ou } = await world();
    const id = await seedPlayer(t, sportId, "Mike Davis", { teams: [ou] });
    const misfit = await players(t, await epoch(), [
      { key: "a", name: "Mike Davis", sourceId: athlete("501"), sourceTeamIds: cfbdTeams(251) },
    ]);
    expect(misfit.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(await sourceRows(t)).toEqual([]);

    const fits = await players(t, await epoch(), [
      { key: "a", name: "Mike Davis", sourceId: athlete("501"), sourceTeamIds: cfbdTeams(201) },
    ]);
    expectHeldOn(fits.results[0], id);
    expect(await sourceRows(t)).toEqual([]);
  });

  test("NEO-822: a candidate who holds a cfbd id still takes the team fit: a fit is held for the link rule, a misfit is a question", async () => {
    const { t, sportId, ou } = await world();
    const id = await seedPlayer(t, sportId, "Mike Davis", { teams: [ou], slots: { cfbdAthleteId: "500" } });
    const misfit = await players(t, await epoch(), [
      { key: "a", name: "Mike Davis", sourceId: athlete("501"), sourceTeamIds: cfbdTeams(251) },
    ]);
    expect(misfit.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(misfit.results[0].disagreements).toBeUndefined();
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "cfbdAthleteId", value: "500" }]);

    const fits = await players(t, await epoch(), [
      { key: "a", name: "Mike Davis", sourceId: athlete("501"), sourceTeamIds: cfbdTeams(201) },
    ]);
    expectHeldOn(fits.results[0], id);
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "cfbdAthleteId", value: "500" }]);

    // Dated on both sides, the fitting name adopt attaches the second id.
    const dated = await seedPlayer(t, sportId, "Ray Dated", { birthYear: 2000, teams: [ou], slots: { cfbdAthleteId: "600" } });
    const adopted = await players(t, await epoch(), [
      { key: "b", name: "Ray Dated", birthYear: 2000, sourceId: athlete("601"), sourceTeamIds: cfbdTeams(201) },
    ]);
    expect(adopted.results[0]).toMatchObject({ playerId: dated, status: "adopted", matchedBy: "name", filled: ["cfbdAthleteId"] });
    expect((await sourceRows(t)).filter((r) => r.playerId === dated).map((r) => r.value)).toEqual(["600", "601"]);
  });

  test("an NFL-team stint neither blocks nor confirms; a candidate with no stints fits", async () => {
    const { t, sportId, bears, ou } = await world();
    const pro = await seedPlayer(t, sportId, "Pat Pro", { teams: [bears, ou] });
    const none = await seedPlayer(t, sportId, "Nobody Stints");
    const out = await players(t, await epoch(), [
      { key: "a", name: "Pat Pro", sourceId: athlete("1"), sourceTeamIds: cfbdTeams(201) },
      { key: "b", name: "Nobody Stints", sourceId: athlete("2"), sourceTeamIds: cfbdTeams(201) },
    ]);
    expectHeldOn(out.results[0], pro);
    expectHeldOn(out.results[1], none);
  });

  test("a college team with no CFBD id cannot match, so the candidate is ambiguous", async () => {
    const { t, sportId, ncaa } = await world();
    const unlinked = await seedTeam(t, sportId, { name: "Unlinked State", leagueId: ncaa });
    await seedPlayer(t, sportId, "Dana Doe", { teams: [unlinked] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Dana Doe", sourceId: athlete("3"), sourceTeamIds: cfbdTeams(201) },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
  });

  test("a college team in another sport is outside the world", async () => {
    const { t, sportId } = await world();
    const baseball = await seedSport(t, "Baseball");
    const bbLeague = await seedLeague(t, baseball, "NCAA Baseball", "college");
    const bbTeam = await seedTeam(t, baseball, { name: "Diamond Dogs", leagueId: bbLeague, cfbdTeamId: 999 });
    const id = await seedPlayer(t, sportId, "Two Sport", { teams: [bbTeam] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Two Sport", sourceId: athlete("4"), sourceTeamIds: cfbdTeams(201) },
    ]);
    expectHeldOn(out.results[0], id);
  });

  test("two same-name candidates with no birth year stay ambiguous, as production's identity rule has them", async () => {
    const { t, sportId, ou, tx } = await world();
    await seedPlayer(t, sportId, "Chris Jones", { teams: [ou] });
    await seedPlayer(t, sportId, "Chris Jones", { teams: [tx] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Chris Jones", sourceId: athlete("5"), sourceTeamIds: cfbdTeams(201) },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].candidates).toHaveLength(2);
  });

  test("the list is bounded and checked: a bad id is refused, and a second list on the row is refused", async () => {
    const { t } = await world();
    await expect(
      players(t, await epoch(), [
        { key: "a", name: "Bad List", sourceId: athlete("6"), sourceTeamIds: cfbdTeams(201, 0) },
      ]),
    ).rejects.toThrow(/The CFBD team id for "a" is not valid/);
    await expect(
      t.mutation(internal.bulkLoad.upsertPlayers, {
        confirm: CONFIRM,
        sport: SPORT,
        loadStartedAt: await epoch(),
        players: [
          {
            key: "a",
            name: "Two Lists",
            stints: [],
            mlbTeamIds: [1],
            sourceTeamIds: cfbdTeams(201),
          },
        ],
      }),
    ).rejects.toThrow(/"a" carries both mlbTeamIds and sourceTeamIds/);
  });
});

// ---------------------------------------------------------------------------
// P6: the candidate-drop option
// ---------------------------------------------------------------------------

describe("candidateDrop sets same-name candidates holding an outside id aside", () => {
  async function world() {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const ncaa = await seedLeague(t, sportId, "NCAA FBS", "college");
    const ou = await seedTeam(t, sportId, { location: "Oklahoma", name: "Sooners", leagueId: ncaa, cfbdTeamId: 201 });
    return { t, sportId, ou };
  }
  const cfbdTeams = (...values: number[]) => ({ slot: "cfbdTeamId" as const, values });

  test.each([
    ["gsisEspnCfbd", "gsisId", "00-0036945"],
    ["gsisEspnCfbd", "espnAthleteId", "4362887"],
    ["gsisEspnCfbd", "cfbdAthleteId", "111"],
    ["cfbd", "cfbdAthleteId", "111"],
  ] as const)("%s: a holder of %s is not a candidate, so the row creates", async (drop, slot, value) => {
    const { t, sportId, ou } = await world();
    const holder = await seedPlayer(t, sportId, "Caleb Williams", {
      teams: [ou],
      slots: { [slot]: value },
    });
    const out = await players(t, await epoch(), [
      {
        key: "a",
        name: "Caleb Williams",
        sourceId: athlete("4431611"),
        sourceTeamIds: cfbdTeams(201),
        candidateDrop: drop,
      },
    ]);
    expect(out.results[0].status).toBe("created");
    expect(out.results[0].playerId).not.toBe(holder);
    expect(await allPlayers(t)).toHaveLength(2);
    expect(await sourceRows(t)).toContainEqual({
      playerId: out.results[0].playerId,
      slot: "cfbdAthleteId",
      value: "4431611",
    });
  });

  test("the cfbd branch leaves gsis and ESPN holders to the fit test: a fit is held for the link rule, a misfit is a question", async () => {
    const { t, sportId, ou } = await world();
    const fits = await seedPlayer(t, sportId, "Caleb Williams", {
      teams: [ou],
      slots: { gsisId: "00-0036945", espnAthleteId: "4362887" },
    });
    const adopted = await players(t, await epoch(), [
      {
        key: "a",
        name: "Caleb Williams",
        sourceId: athlete("4431611"),
        sourceTeamIds: cfbdTeams(201),
        candidateDrop: "cfbd",
      },
    ]);
    expectHeldOn(adopted.results[0], fits);

    const misfit = await players(t, await epoch(), [
      {
        key: "b",
        name: "Caleb Williams",
        sourceId: athlete("777"),
        sourceTeamIds: cfbdTeams(999),
        candidateDrop: "cfbd",
      },
    ]);
    // gsis / ESPN holders stay candidates on this branch, and this one misfits: a question.
    expect(misfit.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(misfit.results[0].candidates?.map((c) => c.id)).toEqual([fits]);
  });

  test("the cfbd branch: a gsis holder whose college team is not the person's is ambiguous, not dropped", async () => {
    const { t, sportId, ou } = await world();
    await seedPlayer(t, sportId, "Caleb Williams", {
      teams: [ou],
      slots: { gsisId: "00-0036945" },
    });
    const out = await players(t, await epoch(), [
      {
        key: "a",
        name: "Caleb Williams",
        sourceId: athlete("4431611"),
        sourceTeamIds: cfbdTeams(999),
        candidateDrop: "cfbd",
      },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].candidates).toHaveLength(1);
    expect(await allPlayers(t)).toHaveLength(1);
  });

  test("the five-way tie: four id holders are dropped, the id-less one is the only candidate", async () => {
    const { t, sportId, ou } = await world();
    for (const [i, slot] of (["gsisId", "espnAthleteId", "cfbdAthleteId", "gsisId"] as const).entries()) {
      await seedPlayer(t, sportId, "Caleb Williams", {
        teams: [ou],
        slots: { [slot]: slot === "gsisId" ? `00-003694${i}` : `${100 + i}` },
      });
    }
    const idless = await seedPlayer(t, sportId, "Caleb Williams", { teams: [ou] });
    const out = await players(t, await epoch(), [
      {
        key: "a",
        name: "Caleb Williams",
        sourceId: athlete("4431611"),
        sourceTeamIds: cfbdTeams(201),
        candidateDrop: "gsisEspnCfbd",
      },
    ]);
    expectHeldOn(out.results[0], idless);
    expect(await allPlayers(t)).toHaveLength(5);
  });

  test("absent, nobody is dropped: a gsis holder is a candidate and the five-way tie stays ambiguous", async () => {
    const { t, sportId, ou } = await world();
    await seedPlayer(t, sportId, "Caleb Williams", { teams: [ou], slots: { gsisId: "00-0036945" } });
    await seedPlayer(t, sportId, "Caleb Williams", { teams: [ou] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Caleb Williams", sourceId: athlete("4431611"), sourceTeamIds: cfbdTeams(201) },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].candidates).toHaveLength(2);
  });

  test("the preview drops the same candidates and writes nothing", async () => {
    const { t, sportId, ou } = await world();
    await seedPlayer(t, sportId, "Caleb Williams", { teams: [ou], slots: { espnAthleteId: "4362887" } });
    const out = await previewPlayers(t, await epoch(), [
      {
        key: "a",
        name: "Caleb Williams",
        sourceId: athlete("4431611"),
        sourceTeamIds: cfbdTeams(201),
        candidateDrop: "gsisEspnCfbd",
      },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "would-create" });
    expect(await allPlayers(t)).toHaveLength(1);
    expect(await sourceRows(t)).toHaveLength(1);
  });
});
