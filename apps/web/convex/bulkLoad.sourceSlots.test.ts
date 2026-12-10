/**
 * NEO-771 — the armed bulk loader's id handling through the slot registry.
 *
 * A player row's `sourceId` (gsisId, espnAthleteId, nflverseCoach, stored in
 * `playerSourceIds`) and a team row's `sourceId` (nflverseTeam, on
 * `teams.externalIds`) behave exactly as `mlbamId` does: matched first,
 * refused when repeated in a call, held on a conflict, gap-filled on an adopt,
 * attached on a create. `mlbamId` stays as the MLB slot's synonym; the MLB
 * suites (`bulkLoad.mlb*.test.ts`) pin that it is unchanged.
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

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const CONFIRM = "BULK_LOAD" as const;
const SPORT = "Football";
type T = ReturnType<typeof convexTest>;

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

async function seedLeague(t: T, sportId: Id<"selectorOptions">, name: string) {
  return t.run(async (ctx) =>
    ctx.db.insert("leagues", {
      name,
      nameNormalized: name.trim().toLowerCase(),
      sportId,
      level: "major",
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
    nflverseTeam?: string;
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
      ...(parts.nflverseTeam !== undefined
        ? { externalIds: { nflverseTeam: parts.nflverseTeam } }
        : {}),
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
        ? { teamYears: extra.teams.map((teamId) => ({ teamId, fromYear: 1999, toYear: 2000 })) }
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
/** Every side row, as `slot:value` per player, sorted. */
const sourceRows = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query("playerSourceIds").collect())
      .map((r) => ({ playerId: r.playerId, slot: r.slot, value: r.value }))
      .sort((a, b) => `${a.slot}${a.value}`.localeCompare(`${b.slot}${b.value}`)),
  );

type Stint = { teamId: Id<"teams">; fromYear?: number; toYear?: number; role?: "manager" };
type PlayerIn = {
  key: string;
  name: string;
  birthYear?: number;
  birthDate?: string;
  mlbamId?: number;
  sourceId?: { slot: PlayerSourceSlot; value: string };
  sourceTeamIds?: { slot: "nflverseTeam"; values: string[] };
  mlbTeamIds?: number[];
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
  mlbamId?: number;
  sourceId?: { slot: "nflverseTeam"; value: string };
  decision?: { adopt: Id<"teams"> } | { create: true };
};
const teams = (t: T, rows: TeamIn[]) =>
  t.mutation(internal.bulkLoad.upsertTeams, { confirm: CONFIRM, sport: SPORT, teams: rows });

const gsis = (value: string) => ({ slot: "gsisId" as const, value });

// ---------------------------------------------------------------------------
// Players: the gsis slot
// ---------------------------------------------------------------------------

describe("a player row's gsisId works the way mlbamId does", () => {
  test("a create attaches the id in the side table, never in externalIds", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    const out = await players(t, await epoch(), [
      { key: "a", name: "Justin Fields", sourceId: gsis("00-0036945"), birthDate: "1999-03-05" },
    ]);
    expect(out.results[0].status).toBe("created");
    const id = out.results[0].playerId!;
    const row = await player(t, id);
    expect(row).toMatchObject({ birthDate: "1999-03-05", birthYear: 1999 });
    expect(row?.externalIds).toBeUndefined();
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "gsisId", value: "00-0036945" }]);
  });

  test("step 0: found by id under another spelling; the date fills with its year, a rerun fills nothing", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Patrick Mahomes II", {
      slots: { gsisId: "00-0033873" },
    });
    const e = await epoch();
    const first = await players(t, e, [
      { key: "a", name: "Pat Mahomes", sourceId: gsis("00-0033873"), birthDate: "1995-09-17" },
    ]);
    expect(first.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "gsisId",
      birthYearCheck: "gsisId",
      filled: ["birthDate", "birthYear"],
    });
    expect(first.results[0].disagreements).toBeUndefined();
    expect(await player(t, id)).toMatchObject({
      name: "Patrick Mahomes II",
      birthDate: "1995-09-17",
      birthYear: 1995,
    });

    const again = await players(t, e, [
      { key: "a", name: "Pat Mahomes", sourceId: gsis("00-0033873"), birthDate: "1995-09-17" },
    ]);
    expect(again.results[0]).toMatchObject({ playerId: id, status: "adopted", matchedBy: "gsisId" });
    expect(again.results[0].filled).toBeUndefined();
    expect(await allPlayers(t)).toHaveLength(1);
    expect(await sourceRows(t)).toHaveLength(1);
  });

  test("a name adopt fills the id where the player has none; the rerun then finds him by it", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Justin Jefferson", { birthYear: 1999 });
    const e = await epoch();
    const out = await players(t, e, [
      { key: "a", name: "Justin Jefferson", birthYear: 1999, sourceId: gsis("00-0036322") },
    ]);
    expect(out.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "name",
      filled: ["gsisId"],
    });
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "gsisId", value: "00-0036322" }]);
    expect((await player(t, id))?.externalIds).toBeUndefined();

    const again = await players(t, e, [
      { key: "a", name: "Justin Jefferson", birthYear: 1999, sourceId: gsis("00-0036322") },
    ]);
    expect(again.results[0]).toMatchObject({ playerId: id, matchedBy: "gsisId" });
    expect(again.results[0].filled).toBeUndefined();
    expect(await sourceRows(t)).toHaveLength(1);
  });

  test("the preview reports the fill and writes nothing", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Justin Jefferson", { birthYear: 1999 });
    const out = await previewPlayers(t, await epoch(), [
      { key: "a", name: "Justin Jefferson", birthYear: 1999, sourceId: gsis("00-0036322") },
      { key: "b", name: "Brand New", sourceId: gsis("00-0099999") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: id, status: "would-adopt", filled: ["gsisId"] });
    expect(out.results[1]).toMatchObject({ playerId: null, status: "would-create" });
    expect(await sourceRows(t)).toEqual([]);
    expect(await allPlayers(t)).toHaveLength(1);
  });

  test("the player the name found already carries another gsis id: held, never relinked", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Mike Williams", {
      birthYear: 1994,
      slots: { gsisId: "00-0033536" },
    });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Mike Williams", birthYear: 1994, sourceId: gsis("00-0027000") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].disagreements).toEqual([
      { field: "gsisId", nb: "00-0033536", mlb: "00-0027000" },
    ]);
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "gsisId", value: "00-0033536" }]);
  });

  test("an id held by another row, or by two, holds the row; a decision cannot take it", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const holder = await seedPlayer(t, sportId, "Josh Allen", {
      birthYear: 1996,
      slots: { gsisId: "00-0034857" },
    });
    const namesake = await seedPlayer(t, sportId, "Joshua Allen", { birthYear: 1996 });
    await seedPlayer(t, sportId, "Twin A", { slots: { gsisId: "00-0000008" } });
    await seedPlayer(t, sportId, "Twin B", { slots: { gsisId: "00-0000008" } });
    const out = await players(t, await epoch(), [
      {
        key: "a",
        name: "Joshua Allen",
        birthYear: 1996,
        sourceId: gsis("00-0034857"),
        decision: { adopt: namesake },
      },
      { key: "b", name: "Anyone", sourceId: gsis("00-0000008") },
    ]);
    const created = await players(t, await epoch(), [
      { key: "c", name: "Josh Allen", sourceId: gsis("00-0034857"), decision: { create: true } },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].disagreements?.[0]).toMatchObject({ field: "gsisId", mlb: "00-0034857" });
    expect(out.results[0].candidates?.map((c) => c.id)).toEqual([namesake, holder]);
    expect(out.results[1]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[1].disagreements?.[0].field).toBe("gsisId");
    // `create` is "none of those is him"; the id says one is.
    expect(created.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(created.results[0].candidates?.map((c) => c.id)).toEqual([holder]);
    expect(await allPlayers(t)).toHaveLength(4);
    expect(await sourceRows(t)).toHaveLength(3);
  });

  test("an id held by a player outside this sport holds the row", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    const baseball = await seedSport(t, "Baseball");
    const elsewhere = await seedPlayer(t, baseball, "Deion Sanders", {
      slots: { gsisId: "00-0014567" },
    });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Deion Sanders", sourceId: gsis("00-0014567") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].disagreements?.[0]).toMatchObject({ field: "gsisId" });
    expect(out.results[0].candidates?.map((c) => c.id)).toEqual([elsewhere]);
    expect(await allPlayers(t)).toHaveLength(1);
  });

  test("a probable duplicate holds the create, as for an MLB row", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    await seedPlayer(t, sportId, "Odell Beckham Jr", { birthYear: 1992 });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Odell Beckham", birthYear: 1992, sourceId: gsis("00-0031235") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].disagreements?.[0].field).toBe("name");
    expect(await sourceRows(t)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

describe("refusals", () => {
  test("an ESB-shaped gsis value is refused naming the row and slot, not the value; nothing written", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    const call = players(t, await epoch(), [
      { key: "ok", name: "Fine Player", sourceId: gsis("00-0036945") },
      { key: "old", name: "Walter Payton", sourceId: gsis("PAY471720") },
    ]);
    await expect(call).rejects.toThrow(/The NFL player id for "old" is not valid/);
    await expect(call).rejects.not.toThrow(/PAY471720/);
    expect(await allPlayers(t)).toEqual([]);
    expect(await sourceRows(t)).toEqual([]);
  });

  test("one value twice in a call is refused naming both rows; the same text in two slots is not a repeat", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    await expect(
      players(t, await epoch(), [
        { key: "a", name: "One Man", sourceId: gsis("00-0036945") },
        { key: "b", name: "Other Man", sourceId: gsis("00-0036945") },
      ]),
    ).rejects.toThrow(/The same NFL player id is on both "a" and "b" in this call/);
    // The MLB synonym keeps its own message.
    await expect(
      players(t, await epoch(), [
        { key: "a", name: "One Man", mlbamId: 5 },
        { key: "b", name: "Other Man", mlbamId: 5 },
      ]),
    ).rejects.toThrow(/The MLB id 5 is on both "a" and "b" in this call/);
    expect(await allPlayers(t)).toEqual([]);

    const out = await players(t, await epoch(), [
      { key: "a", name: "One Man", sourceId: gsis("00-0036945") },
      { key: "b", name: "Other Man", sourceId: { slot: "nflverseCoach", value: "00-0036945" } },
    ]);
    expect(out.summary.created).toBe(2);
  });

  test("mlbamId beside a sourceId, or mlbTeamIds beside sourceTeamIds, is refused", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    await expect(
      players(t, await epoch(), [
        { key: "a", name: "Two Ids", mlbamId: 5, sourceId: gsis("00-0036945") },
      ]),
    ).rejects.toThrow(/"a" carries both mlbamId and sourceId/);
    await expect(
      players(t, await epoch(), [
        {
          key: "a",
          name: "Two Lists",
          sourceId: gsis("00-0036945"),
          mlbTeamIds: [1],
          sourceTeamIds: { slot: "nflverseTeam", values: ["CHI"] },
        },
      ]),
    ).rejects.toThrow(/"a" carries both mlbTeamIds and sourceTeamIds/);
    await expect(
      teams(t, [{ key: "t", name: "Bears", mlbamId: 3, sourceId: { slot: "nflverseTeam", value: "CHI" } }]),
    ).rejects.toThrow(/"t" carries both mlbamId and sourceId/);
    await expect(
      teams(t, [{ key: "t", name: "Bears", sourceId: { slot: "nflverseTeam", value: "chi" } }]),
    ).rejects.toThrow(/The nflverse team code for "t" is not valid/);
    expect(await allPlayers(t)).toEqual([]);
    expect(await allTeams(t)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The manager path with the coach slot
// ---------------------------------------------------------------------------

describe("a coach row keyed on nflverseCoach (the manager path)", () => {
  const coach = (value: string) => ({ slot: "nflverseCoach" as const, value });

  test("a create keeps the manager role and the coach key; a rerun under another spelling adopts by the key and adds the season once", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const teamId = await seedTeam(t, sportId, { location: "New England", name: "Patriots" });
    const e = await epoch();
    const first = await players(t, e, [
      {
        key: "c",
        name: "Bill Belichick",
        sourceId: coach("Bill Belichick"),
        stints: [{ teamId, fromYear: 2000, toYear: 2000, role: "manager" }],
      },
    ]);
    expect(first.results[0].status).toBe("created");
    const id = first.results[0].playerId!;
    expect((await player(t, id))?.teamYears).toEqual([
      { teamId, fromYear: 2000, toYear: 2000, role: "manager" },
    ]);
    expect(await sourceRows(t)).toEqual([
      { playerId: id, slot: "nflverseCoach", value: "Bill Belichick" },
    ]);

    const next = await players(t, e, [
      {
        key: "c",
        name: "William Belichick",
        sourceId: coach("Bill Belichick"),
        stints: [{ teamId, fromYear: 2001, toYear: 2001, role: "manager" }],
      },
    ]);
    expect(next.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "nflverseCoach",
      birthYearCheck: "nflverseCoach",
    });
    expect(next.summary.stintsAdded).toBe(1);
    const again = await players(t, e, [
      {
        key: "c",
        name: "William Belichick",
        sourceId: coach("Bill Belichick"),
        stints: [{ teamId, fromYear: 2001, toYear: 2001, role: "manager" }],
      },
    ]);
    expect(again.summary.stintsAdded).toBe(0);
    const row = await player(t, id);
    expect(row?.name).toBe("Bill Belichick");
    expect(row?.teamYears?.map((s: { role?: string }) => s.role)).toEqual(["manager", "manager"]);
    expect(await allPlayers(t)).toHaveLength(1);
    expect(await sourceRows(t)).toHaveLength(1);
  });

  test("a coach key already on another coach holds the row", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const teamId = await seedTeam(t, sportId, { name: "Bears" });
    const holder = await seedPlayer(t, sportId, "Matt Nagy", { slots: { nflverseCoach: "Matt Nagy" } });
    const other = await seedPlayer(t, sportId, "Matthew Nagy");
    const out = await players(t, await epoch(), [
      {
        key: "c",
        name: "Matthew Nagy",
        sourceId: coach("Matt Nagy"),
        decision: { adopt: other },
        stints: [{ teamId, fromYear: 2018, toYear: 2018, role: "manager" }],
      },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].disagreements?.[0]).toMatchObject({ field: "nflverseCoach" });
    expect(out.results[0].candidates?.map((c) => c.id)).toEqual([other, holder]);
    expect((await player(t, other))?.teamYears).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// The team career test in the nflverseTeam slot
// ---------------------------------------------------------------------------

describe("sourceTeamIds: the team test keyed on nflverse team codes", () => {
  async function world() {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const nfl = await seedLeague(t, sportId, "National Football League");
    const bears = await seedTeam(t, sportId, { name: "Bears", leagueId: nfl, nflverseTeam: "CHI" });
    return { t, sportId, bears };
  }

  test("a lone same-year candidate whose NFL stint is not on his teams is ambiguous; a fitting one adopts and fills", async () => {
    const { t, sportId, bears } = await world();
    const id = await seedPlayer(t, sportId, "Mike Davis", { birthYear: 1993, teams: [bears] });
    const misfit = await players(t, await epoch(), [
      {
        key: "a",
        name: "Mike Davis",
        birthYear: 1993,
        sourceId: gsis("00-0032209"),
        sourceTeamIds: { slot: "nflverseTeam", values: ["GB"] },
      },
    ]);
    expect(misfit.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(await sourceRows(t)).toEqual([]);

    const fits = await players(t, await epoch(), [
      {
        key: "a",
        name: "Mike Davis",
        birthYear: 1993,
        sourceId: gsis("00-0032209"),
        sourceTeamIds: { slot: "nflverseTeam", values: ["CHI", "GB"] },
      },
    ]);
    expect(fits.results[0]).toMatchObject({ playerId: id, status: "adopted", filled: ["gsisId"] });
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "gsisId", value: "00-0032209" }]);
  });

  test("a same-year tie is settled by the one candidate whose teams fit; one holding another gsis is left out", async () => {
    const { t, sportId, bears } = await world();
    const packers = await seedTeam(t, sportId, {
      name: "Packers",
      leagueId: (await team(t, bears))!.leagueId!,
      nflverseTeam: "GB",
    });
    const onBears = await seedPlayer(t, sportId, "Chris Jones", { birthYear: 1994, teams: [bears] });
    await seedPlayer(t, sportId, "Chris Jones", { birthYear: 1994, teams: [packers] });
    await seedPlayer(t, sportId, "Chris Jones", {
      birthYear: 1994,
      teams: [bears],
      slots: { gsisId: "00-0031111" },
    });
    const out = await players(t, await epoch(), [
      {
        key: "a",
        name: "Chris Jones",
        birthYear: 1994,
        sourceId: gsis("00-0032222"),
        sourceTeamIds: { slot: "nflverseTeam", values: ["CHI"] },
      },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: onBears, status: "adopted", matchedBy: "name" });
  });
});

// ---------------------------------------------------------------------------
// Teams: the nflverseTeam slot
// ---------------------------------------------------------------------------

describe("a team row's nflverseTeam works the way mlbamId does", () => {
  const code = (value: string) => ({ slot: "nflverseTeam" as const, value });

  test("a create carries the code; a name adopt fills it where the row has none", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const bears = await seedTeam(t, sportId, { location: "Chicago", name: "Bears" });
    const out = await teams(t, [
      { key: "chi", location: "Chicago", name: "Bears", sourceId: code("CHI") },
      { key: "jax", location: "Jacksonville", name: "Jaguars", sourceId: code("JAX") },
    ]);
    expect(out.results[0]).toMatchObject({
      id: bears,
      status: "adopted",
      matchedBy: "name",
      filled: ["nflverseTeam"],
    });
    expect((await team(t, bears))?.externalIds).toEqual({ nflverseTeam: "CHI" });
    expect(out.results[1].status).toBe("created");
    expect((await team(t, out.results[1].id!))?.externalIds).toEqual({ nflverseTeam: "JAX" });
  });

  test("step 0: the code finds the era row the seasons fall in, under a new name by alias; a rerun converges", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const oakland = await seedTeam(t, sportId, {
      location: "Oakland",
      name: "Raiders",
      years: { from: 1995, to: 2019 },
      nflverseTeam: "LV",
    });
    const vegas = await seedTeam(t, sportId, {
      location: "Las Vegas",
      name: "Raiders",
      years: { from: 2020 },
      nflverseTeam: "LV",
    });
    const out = await teams(t, [
      { key: "lv", location: "Las Vegas", name: "Raiders", yearsActive: { from: 2020 }, sourceId: code("LV") },
    ]);
    expect(out.results[0]).toMatchObject({ id: vegas, status: "adopted", matchedBy: "nflverseTeam" });
    expect(out.results[0].filled).toEqual([]);
    expect((await team(t, oakland))?.externalIds).toEqual({ nflverseTeam: "LV" });
    expect(await allTeams(t)).toHaveLength(2);
  });

  test("a different code on the row the name found holds the row; two eras on one season are a tie", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const rams = await seedTeam(t, sportId, { location: "Los Angeles", name: "Rams", nflverseTeam: "LA" });
    await seedTeam(t, sportId, { location: "St Louis", name: "Rams", years: { from: 1995, to: 2015 }, nflverseTeam: "STL" });
    await seedTeam(t, sportId, { location: "St Louis", name: "Rams", years: { from: 2000, to: 2010 }, nflverseTeam: "STL" });
    const out = await teams(t, [
      { key: "a", location: "Los Angeles", name: "Rams", sourceId: code("LAR") },
      { key: "b", location: "St Louis", name: "Rams", yearsActive: { from: 2005, to: 2005 }, sourceId: code("STL") },
    ]);
    expect(out.results[0]).toMatchObject({ id: null, status: "ambiguous" });
    expect(out.results[0].disagreements).toEqual([
      { field: "nflverseTeam", nb: "LA", mlb: "LAR" },
    ]);
    expect((await team(t, rams))?.externalIds).toEqual({ nflverseTeam: "LA" });
    expect(out.results[1]).toMatchObject({ id: null, status: "ambiguous" });
    expect(out.results[1].disagreements?.[0].field).toBe("nflverseTeam");
    expect(await allTeams(t)).toHaveLength(3);
  });
});
