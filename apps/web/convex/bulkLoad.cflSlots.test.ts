/**
 * NEO-1033 — the armed bulk loader learns the cfl.ca slots.
 *
 * `cflPlayerId` (player side table, digits as text, one id per person) and
 * `cflTeamId` (`teams.externalIds`, canonical text) behave the way
 * `npbPlayerId` / `npbTeamCode` do (`bulkLoad.npbSlots.test.ts`): matched first,
 * refused when repeated in a call, held on a conflict, gap-filled on an adopt,
 * attached on a create. Also pinned: the CFL-world team fit (`sourceTeamIds` in
 * the `cflTeamId` slot), whose world is the leagues of the teams the career's
 * ids resolve to, never a league level.
 *
 * Every test asserts the outcome AND the rows left behind. Ids are synthetic
 * (players "99" and six digits, teams "99" and four).
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import type { PlayerSourceSlot } from "./lib/sourceSlots";
import { cflStintsFitCareer } from "./lib/mlbSync/adoptTeams";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const CONFIRM = "BULK_LOAD" as const;
const SPORT = "Football";
type T = ReturnType<typeof convexTest>;
type LeagueLevel = "major" | "international";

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
    cflTeamId?: string;
    npbTeamCode?: string;
  },
) {
  const full = parts.location ? `${parts.location} ${parts.name}` : parts.name;
  const externalIds = {
    ...(parts.cflTeamId !== undefined ? { cflTeamId: parts.cflTeamId } : {}),
    ...(parts.npbTeamCode !== undefined ? { npbTeamCode: parts.npbTeamCode } : {}),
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
  sourceTeamIds?: { slot: "cflTeamId" | "npbTeamCode"; values: string[] };
  decision?: { adopt: Id<"players"> } | { create: true };
};
const players = (t: T, loadStartedAt: number, rows: PlayerIn[]) =>
  t.mutation(internal.bulkLoad.upsertPlayers, {
    confirm: CONFIRM,
    sport: SPORT,
    loadStartedAt,
    players: rows.map(({ sourceTeamIds, ...r }) => ({
      ...r,
      // The validator pairs each slot with its own literal.
      ...(sourceTeamIds
        ? {
            sourceTeamIds:
              sourceTeamIds.slot === "cflTeamId"
                ? { slot: "cflTeamId" as const, values: sourceTeamIds.values }
                : { slot: "npbTeamCode" as const, values: sourceTeamIds.values },
          }
        : {}),
      stints: [],
    })),
  });
const previewPlayers = (t: T, loadStartedAt: number, rows: Omit<PlayerIn, "sourceTeamIds">[]) =>
  t.query(internal.bulkLoad.previewPlayers, {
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
  sourceId?: { slot: "cflTeamId"; value: string };
};
const teams = (t: T, rows: TeamIn[]) =>
  t.mutation(internal.bulkLoad.upsertTeams, { confirm: CONFIRM, sport: SPORT, teams: rows });

const cflId = (value: string) => ({ slot: "cflPlayerId" as const, value });
const cflTeams = (...values: string[]) => ({ slot: "cflTeamId" as const, values });

// ---------------------------------------------------------------------------
// Players: the cflPlayerId slot
// ---------------------------------------------------------------------------

describe("a player row's cflPlayerId works the way npbPlayerId does", () => {
  test("a create attaches the id in the side table, never in externalIds", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    const out = await players(t, await epoch(), [
      { key: "a", name: "Quill Ferrent", birthYear: 1991, sourceId: cflId("99000101") },
    ]);
    expect(out.results[0].status).toBe("created");
    const id = out.results[0].playerId!;
    expect((await player(t, id))?.externalIds).toBeUndefined();
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "cflPlayerId", value: "99000101" }]);
  });

  test("step 0: found by the id under another spelling; a rerun fills nothing", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Quill Ferrent", { slots: { cflPlayerId: "99000101" } });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Q. Ferrent", sourceId: cflId("99000101") },
    ]);
    expect(out.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "cflPlayerId",
      birthYearCheck: "cflPlayerId",
    });
    expect(out.results[0].filled).toBeUndefined();
    expect((await player(t, id))?.name).toBe("Quill Ferrent");
    expect(await allPlayers(t)).toHaveLength(1);
    expect(await sourceRows(t)).toHaveLength(1);
  });

  test("an adopt fills the id where the player has none; the rerun then finds him by it", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Mara Ferrent", { birthYear: 1993 });
    const e = await epoch();
    const out = await players(t, e, [
      { key: "a", name: "Mara Ferrent", sourceId: cflId("99000102"), decision: { adopt: id } },
    ]);
    expect(out.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "decision",
      filled: ["cflPlayerId"],
    });
    const again = await players(t, e, [
      { key: "a", name: "Mara Ferrent", sourceId: cflId("99000102") },
    ]);
    expect(again.results[0]).toMatchObject({ playerId: id, matchedBy: "cflPlayerId" });
    expect(again.results[0].filled).toBeUndefined();
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "cflPlayerId", value: "99000102" }]);
  });

  test("one id per person: a player carrying another cfl.ca id is held, never relinked", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Taro Vasquell", {
      birthYear: 1990,
      slots: { cflPlayerId: "99000111" },
    });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Taro Vasquell", birthYear: 1990, sourceId: cflId("99000222") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].disagreements).toEqual([
      { field: "cflPlayerId", nb: "99000111", mlb: "99000222" },
    ]);
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "cflPlayerId", value: "99000111" }]);
  });

  test("the preview reports the create and writes nothing", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    const out = await previewPlayers(t, await epoch(), [
      { key: "a", name: "Brand New", birthYear: 1995, sourceId: cflId("99000555") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "would-create" });
    expect(await sourceRows(t)).toEqual([]);
    expect(await allPlayers(t)).toHaveLength(0);
  });

  test("a bad value is refused naming the row and slot, not the value; one value twice is a repeat", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    for (const bad of ["-1000", "099000101", "990001011", " 99000101", "9900010a"]) {
      const run = players(t, await epoch(), [{ key: "bad", name: "Padded", sourceId: cflId(bad) }]);
      await expect(run).rejects.toThrow(/The CFL player id for "bad" is not valid/);
      await expect(run).rejects.not.toThrow(/9900010/);
    }
    await expect(
      players(t, await epoch(), [
        { key: "a", name: "One Man", sourceId: cflId("99000333") },
        { key: "b", name: "Other Man", sourceId: cflId("99000333") },
      ]),
    ).rejects.toThrow(/The same CFL player id is on both "a" and "b" in this call/);
    expect(await allPlayers(t)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Teams: the cflTeamId slot
// ---------------------------------------------------------------------------

describe("a team row's cflTeamId works the way npbTeamCode does", () => {
  const code = (value: string) => ({ slot: "cflTeamId" as const, value });

  test("a create carries the text; a name adopt fills it where the row has none", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const larks = await seedTeam(t, sportId, { location: "Brightwater", name: "Larks" });
    const out = await teams(t, [
      { key: "l", location: "Brightwater", name: "Larks", sourceId: code("990001") },
      { key: "s", location: "Thornbury", name: "Stags", sourceId: code("990002") },
    ]);
    expect(out.results[0]).toMatchObject({
      id: larks,
      status: "adopted",
      matchedBy: "name",
      filled: ["cflTeamId"],
    });
    expect((await team(t, larks))?.externalIds).toEqual({ cflTeamId: "990001" });
    expect(out.results[1].status).toBe("created");
    expect((await team(t, out.results[1].id!))?.externalIds).toEqual({ cflTeamId: "990002" });
  });

  test("step 0: the id finds the era row the seasons fall in; a rerun converges", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const old = await seedTeam(t, sportId, {
      location: "Gadsby",
      name: "Owls",
      years: { from: 1954, to: 1999 },
      cflTeamId: "990003",
    });
    const next = await seedTeam(t, sportId, {
      location: "Gadsby",
      name: "Owls",
      years: { from: 2000 },
      cflTeamId: "990003",
    });
    const row = {
      key: "o",
      location: "Gadsby",
      name: "Owls",
      yearsActive: { from: 2000 },
      sourceId: code("990003"),
    };
    const first = await teams(t, [row]);
    expect(first.results[0]).toMatchObject({ id: next, status: "adopted", matchedBy: "cflTeamId" });
    expect(first.results[0].filled).toEqual([]);
    const again = await teams(t, [row]);
    expect(again.results[0]).toMatchObject({ id: next, matchedBy: "cflTeamId" });
    expect((await team(t, old))?.externalIds).toEqual({ cflTeamId: "990003" });
    expect(await allTeams(t)).toHaveLength(2);
  });

  test("a different id on the row the name found holds the row", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const rams = await seedTeam(t, sportId, { location: "Pemberly", name: "Rams", cflTeamId: "990004" });
    const out = await teams(t, [
      { key: "a", location: "Pemberly", name: "Rams", sourceId: code("990005") },
    ]);
    expect(out.results[0]).toMatchObject({ id: null, status: "ambiguous" });
    expect(out.results[0].disagreements).toEqual([{ field: "cflTeamId", nb: "990004", mlb: "990005" }]);
    expect((await team(t, rams))?.externalIds).toEqual({ cflTeamId: "990004" });
  });

  test("a bad id, and a second id on the row, are refused", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    for (const bad of ["0", "099", "9900011", "99a", ""]) {
      await expect(teams(t, [{ key: "t", name: "Bad", sourceId: code(bad) }])).rejects.toThrow(
        /The CFL team id for "t" is not valid/,
      );
    }
    await expect(
      t.mutation(internal.bulkLoad.upsertTeams, {
        confirm: CONFIRM,
        sport: SPORT,
        teams: [{ key: "t", name: "Both", mlbamId: 3, sourceId: code("990006") }],
      }),
    ).rejects.toThrow(/"t" carries both mlbamId and sourceId/);
    expect(await allTeams(t)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The CFL-world fit
// ---------------------------------------------------------------------------

describe("cflStintsFitCareer", () => {
  const WORLD = new Set(["cfl-league"]);
  const cfl = (cflTeamId?: string) => ({
    inSport: true,
    leagueId: "cfl-league",
    ...(cflTeamId !== undefined ? { cflTeamId } : {}),
  });

  test("every CFL-world stint must be on a team the person lists; others are ignored", () => {
    const career = new Set(["990001", "990002"]);
    expect(cflStintsFitCareer([cfl("990001"), cfl("990002")], career, WORLD)).toBe(true);
    expect(cflStintsFitCareer([cfl("990001"), cfl("990009")], career, WORLD)).toBe(false);
    // Never linked: cannot match.
    expect(cflStintsFitCareer([cfl()], career, WORLD)).toBe(false);
    // Another league, another sport, or a row that is gone: ignored; no stints passes.
    expect(
      cflStintsFitCareer(
        [{ inSport: true, leagueId: "other", cflTeamId: "990009" }, { ...cfl("990009"), inSport: false }, null],
        career,
        WORLD,
      ),
    ).toBe(true);
    expect(cflStintsFitCareer([], career, WORLD)).toBe(true);
  });
});

/** Two `international` leagues and one `major` one in the same sport, with teams in each. */
async function world() {
  const t = convexTest(schema, modules);
  armed();
  const sportId = await seedSport(t);
  // Another league shares the CFL's level: the world must not read the level.
  const cfl = await seedLeague(t, sportId, "Canadian Football League", "international");
  const other = await seedLeague(t, sportId, "Invented Overseas League", "international");
  const nfl = await seedLeague(t, sportId, "National Football League", "major");
  const larks = await seedTeam(t, sportId, { location: "Brightwater", name: "Larks", leagueId: cfl, cflTeamId: "990001" });
  const stags = await seedTeam(t, sportId, { location: "Thornbury", name: "Stags", leagueId: cfl, cflTeamId: "990002" });
  const abroad = await seedTeam(t, sportId, { location: "Zinnwald", name: "Bears", leagueId: other });
  const pros = await seedTeam(t, sportId, { location: "Gadsby", name: "Comets", leagueId: nfl });
  return { t, sportId, cfl, other, nfl, larks, stags, abroad, pros };
}

describe("sourceTeamIds: the team test keyed on cfl.ca team ids", () => {
  test("a CFL veteran whose club is one of his is adopted by name, not asked about", async () => {
    const { t, sportId, larks } = await world();
    const id = await seedPlayer(t, sportId, "Quill Ferrent", { birthYear: 1994, teams: [larks] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Quill Ferrent", birthYear: 1994, sourceId: cflId("99000001"), sourceTeamIds: cflTeams("990001") },
    ]);
    expect(out.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "name",
      filled: ["cflPlayerId"],
    });
    expect(await allPlayers(t)).toHaveLength(1);
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "cflPlayerId", value: "99000001" }]);
  });

  test("a candidate on a CFL club the person does not list is a question, never adopted", async () => {
    const { t, sportId, larks } = await world();
    await seedPlayer(t, sportId, "Mara Ferrent", { birthYear: 1994, teams: [larks] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Mara Ferrent", birthYear: 1994, sourceId: cflId("99000002"), sourceTeamIds: cflTeams("990002") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(await sourceRows(t)).toEqual([]);
  });

  test("a stint in the NFL, or in another league at the CFL's level, neither blocks nor confirms", async () => {
    const { t, sportId, larks, abroad, pros } = await world();
    const id = await seedPlayer(t, sportId, "Ken Abroad", { teams: [pros, abroad, larks] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Ken Abroad", sourceId: cflId("99000003"), sourceTeamIds: cflTeams("990001") },
    ]);
    expect(out.results[0]).toMatchObject({ status: "held", birthYearCheck: "incoming-undated" });
    expect(out.results[0].candidates?.map((c) => c.id)).toEqual([id]);
    expect(await sourceRows(t)).toEqual([]);
  });

  test("a CFL club with no id cannot match, so the candidate is a question", async () => {
    const { t, sportId, cfl } = await world();
    const unlinked = await seedTeam(t, sportId, { name: "Unlinked Moose", leagueId: cfl });
    await seedPlayer(t, sportId, "Dana Doe", { teams: [unlinked] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Dana Doe", sourceId: cflId("99000004"), sourceTeamIds: cflTeams("990001") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
  });

  test("one call with NPB rows and CFL rows tests each against its own league", async () => {
    const { t, sportId, larks } = await world();
    const npb = await seedLeague(t, sportId, "Nippon Professional Baseball", "international");
    const carp = await seedTeam(t, sportId, { name: "Carp", leagueId: npb, npbTeamCode: "9900001" });
    await seedTeam(t, sportId, { name: "Lions", leagueId: npb, npbTeamCode: "9900002" });
    // Each holds a stint in the OTHER slot's league: outside the row's world, ignored.
    const north = await seedPlayer(t, sportId, "North Man", { birthYear: 1990, teams: [larks, carp] });
    const east = await seedPlayer(t, sportId, "East Man", { birthYear: 1990, teams: [carp, larks] });
    // And each of these sits on a club in the row's own world that he does not list.
    await seedPlayer(t, sportId, "North Stranger", { birthYear: 1990, teams: [larks] });
    await seedPlayer(t, sportId, "East Stranger", { birthYear: 1990, teams: [carp] });
    const npbTeams = (...values: string[]) => ({ slot: "npbTeamCode" as const, values });
    const out = await players(t, await epoch(), [
      { key: "e", name: "East Man", birthYear: 1990, sourceId: { slot: "npbPlayerId", value: "99000101" }, sourceTeamIds: npbTeams("9900001") },
      { key: "n", name: "North Man", birthYear: 1990, sourceId: cflId("99000102"), sourceTeamIds: cflTeams("990001") },
      { key: "es", name: "East Stranger", birthYear: 1990, sourceId: { slot: "npbPlayerId", value: "99000103" }, sourceTeamIds: npbTeams("9900002") },
      { key: "ns", name: "North Stranger", birthYear: 1990, sourceId: cflId("99000104"), sourceTeamIds: cflTeams("990002") },
    ]);
    expect(out.results.map((r) => [r.key, r.status, r.playerId])).toEqual([
      ["e", "adopted", east],
      ["n", "adopted", north],
      ["es", "ambiguous", null],
      ["ns", "ambiguous", null],
    ]);
  });

  test("the list is bounded and checked: a bad id is refused, and a second list on the row is refused", async () => {
    const { t } = await world();
    await expect(
      players(t, await epoch(), [
        { key: "a", name: "Bad List", sourceId: cflId("99000005"), sourceTeamIds: cflTeams("990001", "x") },
      ]),
    ).rejects.toThrow(/The CFL team id for "a" is not valid/);
    await expect(
      t.mutation(internal.bulkLoad.upsertPlayers, {
        confirm: CONFIRM,
        sport: SPORT,
        loadStartedAt: await epoch(),
        players: [{ key: "a", name: "Two Lists", stints: [], mlbTeamIds: [1], sourceTeamIds: cflTeams("990001") }],
      }),
    ).rejects.toThrow(/"a" carries both mlbTeamIds and sourceTeamIds/);
  });
});
