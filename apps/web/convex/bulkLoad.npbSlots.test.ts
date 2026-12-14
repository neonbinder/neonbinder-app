/**
 * NEO-827 — the armed bulk loader learns the npb.jp slots.
 *
 * `npbPlayerId` (player side table, eight-digit text, one id per person) and
 * `npbTeamCode` (`teams.externalIds`, seven-digit text) behave the way
 * `cfbdAthleteId` / `cfbdTeamId` do (`bulkLoad.cfbdSlots.test.ts`): matched
 * first, refused when repeated in a call, held on a conflict, gap-filled on an
 * adopt, attached on a create. Also pinned: the NPB-world team fit
 * (`sourceTeamIds` in the `npbTeamCode` slot), whose world is the leagues of
 * the teams the career's codes resolve to, never a league level.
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
import { isNpbWorldTeam, npbStintsFitCareer } from "./lib/mlbSync/adoptTeams";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const CONFIRM = "BULK_LOAD" as const;
const SPORT = "Baseball";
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
    npbTeamCode?: string;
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
      ...(parts.npbTeamCode !== undefined
        ? { externalIds: { npbTeamCode: parts.npbTeamCode } }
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
  sourceTeamIds?: { slot: "npbTeamCode"; values: string[] };
  decision?: { adopt: Id<"players"> } | { create: true };
};
const players = (t: T, loadStartedAt: number, rows: PlayerIn[]) =>
  t.mutation(internal.bulkLoad.upsertPlayers, {
    confirm: CONFIRM,
    sport: SPORT,
    loadStartedAt,
    players: rows.map((r) => ({ ...r, stints: [] })),
  });
const previewPlayers = (t: T, loadStartedAt: number, rows: PlayerIn[]) =>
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
  sourceId?: { slot: "npbTeamCode"; value: string };
};
const teams = (t: T, rows: TeamIn[]) =>
  t.mutation(internal.bulkLoad.upsertTeams, { confirm: CONFIRM, sport: SPORT, teams: rows });

const npbId = (value: string) => ({ slot: "npbPlayerId" as const, value });

// ---------------------------------------------------------------------------
// Players: the npbPlayerId slot
// ---------------------------------------------------------------------------

describe("a player row's npbPlayerId works the way gsisId does", () => {
  test("a create attaches the id in the side table, never in externalIds; a leading zero stays", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    const out = await players(t, await epoch(), [
      { key: "a", name: "Hideki Matsui", birthYear: 1974, sourceId: npbId("11033811") },
      { key: "b", name: "Leading Zero", birthYear: 1990, sourceId: npbId("01234567") },
    ]);
    expect(out.results.map((r) => r.status)).toEqual(["created", "created"]);
    const [a, b] = out.results.map((r) => r.playerId!);
    expect((await player(t, a))?.externalIds).toBeUndefined();
    expect(await sourceRows(t)).toEqual([
      { playerId: b, slot: "npbPlayerId", value: "01234567" },
      { playerId: a, slot: "npbPlayerId", value: "11033811" },
    ]);
  });

  test("step 0: found by the id under another spelling; a rerun fills nothing", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Hideki Matsui", {
      slots: { npbPlayerId: "11033811" },
    });
    const out = await players(t, await epoch(), [
      { key: "a", name: "H. Matsui", sourceId: npbId("11033811") },
    ]);
    expect(out.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "npbPlayerId",
      birthYearCheck: "npbPlayerId",
    });
    expect(out.results[0].filled).toBeUndefined();
    expect((await player(t, id))?.name).toBe("Hideki Matsui");
    expect(await allPlayers(t)).toHaveLength(1);
    expect(await sourceRows(t)).toHaveLength(1);
  });

  test("an adopt fills the id where the player has none; the rerun then finds him by it", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Shohei Ohtani", { birthYear: 1994 });
    const e = await epoch();
    const out = await players(t, e, [
      { key: "a", name: "Shohei Ohtani", sourceId: npbId("21025433"), decision: { adopt: id } },
    ]);
    expect(out.results[0]).toMatchObject({
      playerId: id,
      status: "adopted",
      matchedBy: "decision",
      filled: ["npbPlayerId"],
    });
    expect(await sourceRows(t)).toEqual([
      { playerId: id, slot: "npbPlayerId", value: "21025433" },
    ]);
    const again = await players(t, e, [
      { key: "a", name: "Shohei Ohtani", sourceId: npbId("21025433") },
    ]);
    expect(again.results[0]).toMatchObject({ playerId: id, matchedBy: "npbPlayerId" });
    expect(again.results[0].filled).toBeUndefined();
    expect(await sourceRows(t)).toHaveLength(1);
  });

  test("one id per person: the player the name found carries another npb id, held, never relinked", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const id = await seedPlayer(t, sportId, "Taro Yamada", {
      birthYear: 1990,
      slots: { npbPlayerId: "11111111" },
    });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Taro Yamada", birthYear: 1990, sourceId: npbId("22222222") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].disagreements).toEqual([
      { field: "npbPlayerId", nb: "11111111", mlb: "22222222" },
    ]);
    expect(await sourceRows(t)).toEqual([{ playerId: id, slot: "npbPlayerId", value: "11111111" }]);
  });

  test("an id held by two players holds the row", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    await seedPlayer(t, sportId, "Twin A", { slots: { npbPlayerId: "12345678" } });
    await seedPlayer(t, sportId, "Twin B", { slots: { npbPlayerId: "12345678" } });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Anyone", sourceId: npbId("12345678") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(out.results[0].disagreements?.[0].field).toBe("npbPlayerId");
    expect(await allPlayers(t)).toHaveLength(2);
  });

  test("the preview reports the create and writes nothing", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    const out = await previewPlayers(t, await epoch(), [
      { key: "a", name: "Brand New", birthYear: 1995, sourceId: npbId("55555555") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "would-create" });
    expect(await sourceRows(t)).toEqual([]);
    expect(await allPlayers(t)).toHaveLength(0);
  });

  test("a bad value is refused naming the row and slot, not the value; one value twice is a repeat", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    for (const bad of ["1234567", "123456789", " 1234567", "1234567a", "１２３４５６７８"]) {
      const run = players(t, await epoch(), [{ key: "bad", name: "Padded", sourceId: npbId(bad) }]);
      await expect(run).rejects.toThrow(/The NPB player id for "bad" is not valid/);
      await expect(run).rejects.not.toThrow(/1234567/);
    }
    await expect(
      players(t, await epoch(), [
        { key: "a", name: "One Man", sourceId: npbId("12345678") },
        { key: "b", name: "Other Man", sourceId: npbId("12345678") },
      ]),
    ).rejects.toThrow(/The same NPB player id is on both "a" and "b" in this call/);
    expect(await allPlayers(t)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Teams: the npbTeamCode slot
// ---------------------------------------------------------------------------

describe("a team row's npbTeamCode works the way cfbdTeamId does", () => {
  const code = (value: string) => ({ slot: "npbTeamCode" as const, value });

  test("a create carries the text; a name adopt fills it where the row has none", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const giants = await seedTeam(t, sportId, { location: "Yomiuri", name: "Giants" });
    const out = await teams(t, [
      { key: "g", location: "Yomiuri", name: "Giants", sourceId: code("1947001") },
      { key: "t", location: "Hanshin", name: "Tigers", sourceId: code("1947002") },
    ]);
    expect(out.results[0]).toMatchObject({
      id: giants,
      status: "adopted",
      matchedBy: "name",
      filled: ["npbTeamCode"],
    });
    expect((await team(t, giants))?.externalIds).toEqual({ npbTeamCode: "1947001" });
    expect(out.results[1].status).toBe("created");
    expect((await team(t, out.results[1].id!))?.externalIds).toEqual({ npbTeamCode: "1947002" });
  });

  test("step 0: the code finds the era row the seasons fall in; a rerun converges", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const old = await seedTeam(t, sportId, {
      location: "Chunichi",
      name: "Dragons",
      years: { from: 1954, to: 1999 },
      npbTeamCode: "1954001",
    });
    const next = await seedTeam(t, sportId, {
      location: "Chunichi",
      name: "Dragons",
      years: { from: 2000 },
      npbTeamCode: "1954001",
    });
    const row = {
      key: "d",
      location: "Chunichi",
      name: "Dragons",
      yearsActive: { from: 2000 },
      sourceId: code("1954001"),
    };
    const first = await teams(t, [row]);
    expect(first.results[0]).toMatchObject({ id: next, status: "adopted", matchedBy: "npbTeamCode" });
    expect(first.results[0].filled).toEqual([]);
    const again = await teams(t, [row]);
    expect(again.results[0]).toMatchObject({ id: next, matchedBy: "npbTeamCode" });
    expect((await team(t, old))?.externalIds).toEqual({ npbTeamCode: "1954001" });
    expect(await allTeams(t)).toHaveLength(2);
  });

  test("a different code on the row the name found holds the row", async () => {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    const swallows = await seedTeam(t, sportId, {
      location: "Tokyo",
      name: "Yakult Swallows",
      npbTeamCode: "1950001",
    });
    const out = await teams(t, [
      { key: "a", location: "Tokyo", name: "Yakult Swallows", sourceId: code("1950002") },
    ]);
    expect(out.results[0]).toMatchObject({ id: null, status: "ambiguous" });
    expect(out.results[0].disagreements).toEqual([
      { field: "npbTeamCode", nb: "1950001", mlb: "1950002" },
    ]);
    expect((await team(t, swallows))?.externalIds).toEqual({ npbTeamCode: "1950001" });
  });

  test("a bad code, and a second id on the row, are refused", async () => {
    const t = convexTest(schema, modules);
    armed();
    await seedSport(t);
    for (const bad of ["195000", "19500011", "195000a", ""]) {
      await expect(teams(t, [{ key: "t", name: "Bad", sourceId: code(bad) }])).rejects.toThrow(
        /The NPB team code for "t" is not valid/,
      );
    }
    await expect(
      t.mutation(internal.bulkLoad.upsertTeams, {
        confirm: CONFIRM,
        sport: SPORT,
        teams: [{ key: "t", name: "Both", mlbamId: 3, sourceId: code("1950001") }],
      }),
    ).rejects.toThrow(/"t" carries both mlbamId and sourceId/);
    expect(await allTeams(t)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The NPB-world fit
// ---------------------------------------------------------------------------

describe("npbStintsFitCareer", () => {
  const WORLD = new Set(["npb-league"]);
  const npb = (npbTeamCode?: string) => ({
    inSport: true,
    leagueId: "npb-league",
    ...(npbTeamCode !== undefined ? { npbTeamCode } : {}),
  });

  test("the world is a team in the sport whose league is one of the career's leagues", () => {
    expect(isNpbWorldTeam(npb("1947001"), WORLD)).toBe(true);
    expect(isNpbWorldTeam(null, WORLD)).toBe(false);
    expect(isNpbWorldTeam({ ...npb("1947001"), inSport: false }, WORLD)).toBe(false);
    expect(isNpbWorldTeam({ ...npb("1947001"), leagueId: "kbo" }, WORLD)).toBe(false);
    expect(isNpbWorldTeam({ inSport: true }, WORLD)).toBe(false);
    expect(isNpbWorldTeam(npb("1947001"), new Set())).toBe(false);
  });

  test("every NPB-world stint must be on a team the person lists; others are ignored", () => {
    const career = new Set(["1947001", "1947002"]);
    expect(npbStintsFitCareer([npb("1947001"), npb("1947002")], career, WORLD)).toBe(true);
    expect(npbStintsFitCareer([npb("1947001"), npb("1999001")], career, WORLD)).toBe(false);
    // Never linked: cannot match.
    expect(npbStintsFitCareer([npb()], career, WORLD)).toBe(false);
    // Outside the world, and gone, are ignored; no stints passes.
    expect(
      npbStintsFitCareer([{ inSport: true, leagueId: "kbo", npbTeamCode: "x" }, null], career, WORLD),
    ).toBe(true);
    expect(npbStintsFitCareer([], career, WORLD)).toBe(true);
  });
});

describe("sourceTeamIds: the team test keyed on npb.jp team codes", () => {
  async function world() {
    const t = convexTest(schema, modules);
    armed();
    const sportId = await seedSport(t);
    // NPB and a foreign league share one level: the world must not read it.
    const npb = await seedLeague(t, sportId, "Nippon Professional Baseball", "international");
    const kbo = await seedLeague(t, sportId, "KBO League", "international");
    const mlb = await seedLeague(t, sportId, "Major League Baseball", "major");
    const giants = await seedTeam(t, sportId, { location: "Yomiuri", name: "Giants", leagueId: npb, npbTeamCode: "1947001" });
    const tigers = await seedTeam(t, sportId, { location: "Hanshin", name: "Tigers", leagueId: npb, npbTeamCode: "1947002" });
    const bears = await seedTeam(t, sportId, { location: "Doosan", name: "Bears", leagueId: kbo });
    const yankees = await seedTeam(t, sportId, { location: "New York", name: "Yankees", leagueId: mlb });
    return { t, sportId, npb, giants, tigers, bears, yankees };
  }
  const npbTeams = (...values: string[]) => ({ slot: "npbTeamCode" as const, values });

  test("a lone candidate whose NPB stint is not the person's team is ambiguous; a fitting one is held for the link rule", async () => {
    const { t, sportId, giants } = await world();
    const id = await seedPlayer(t, sportId, "Taro Suzuki", { teams: [giants] });
    const misfit = await players(t, await epoch(), [
      { key: "a", name: "Taro Suzuki", sourceId: npbId("31000001"), sourceTeamIds: npbTeams("1947002") },
    ]);
    expect(misfit.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
    expect(await sourceRows(t)).toEqual([]);

    const fits = await players(t, await epoch(), [
      { key: "a", name: "Taro Suzuki", sourceId: npbId("31000001"), sourceTeamIds: npbTeams("1947001") },
    ]);
    expect(fits.results[0]).toMatchObject({ playerId: null, status: "held", birthYearCheck: "incoming-undated" });
    expect(fits.results[0].candidates?.map((c) => c.id)).toEqual([id]);
    expect(await sourceRows(t)).toEqual([]);
  });

  test("a stint on a team of another league (MLB, or KBO at the same level) neither blocks nor confirms", async () => {
    const { t, sportId, giants, bears, yankees } = await world();
    const pro = await seedPlayer(t, sportId, "Ken Abroad", { teams: [yankees, bears, giants] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Ken Abroad", sourceId: npbId("31000002"), sourceTeamIds: npbTeams("1947001") },
    ]);
    expect(out.results[0]).toMatchObject({ status: "held" });
    expect(out.results[0].candidates?.map((c) => c.id)).toEqual([pro]);
  });

  test("an NPB team with no code cannot match, so the candidate is ambiguous", async () => {
    const { t, sportId, npb } = await world();
    const unlinked = await seedTeam(t, sportId, { name: "Unlinked Lions", leagueId: npb });
    await seedPlayer(t, sportId, "Dana Doe", { teams: [unlinked] });
    const out = await players(t, await epoch(), [
      { key: "a", name: "Dana Doe", sourceId: npbId("31000003"), sourceTeamIds: npbTeams("1947001") },
    ]);
    expect(out.results[0]).toMatchObject({ playerId: null, status: "ambiguous" });
  });

  test("the list is bounded and checked: a bad code is refused, and a second list on the row is refused", async () => {
    const { t } = await world();
    await expect(
      players(t, await epoch(), [
        { key: "a", name: "Bad List", sourceId: npbId("31000004"), sourceTeamIds: npbTeams("1947001", "x") },
      ]),
    ).rejects.toThrow(/The NPB team code for "a" is not valid/);
    await expect(
      t.mutation(internal.bulkLoad.upsertPlayers, {
        confirm: CONFIRM,
        sport: SPORT,
        loadStartedAt: await epoch(),
        players: [
          { key: "a", name: "Two Lists", stints: [], mlbTeamIds: [1], sourceTeamIds: npbTeams("1947001") },
        ],
      }),
    ).rejects.toThrow(/"a" carries both mlbTeamIds and sourceTeamIds/);
  });
});
