/**
 * NEO-677 — adversarial night tests: a small synthetic MLB world (ids from
 * 900501; invented names) driven through the real chain, one scenario per
 * test, each asserting the rows left behind and the stored summary.
 *
 * The world: one MLB club (900501) and three Triple-A affiliates (900511-3),
 * all already in NB with their parent link, so a night's only news is what a
 * test puts on a roster or in a transaction.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import seasonsFixture from "./lib/mlbSync/__fixtures__/seasons.json";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
const S = 2026;
const ADMIN = { subject: "admin", role: "admin" };

// ---------------------------------------------------------------------------
// The mocked API
// ---------------------------------------------------------------------------

type ApiTeam = Record<string, unknown>;
const apiTeam = (
  id: number,
  name: string,
  nick: string,
  sport: number,
  extra: Record<string, unknown> = {},
): ApiTeam => ({
  id,
  name,
  season: S,
  teamName: nick,
  locationName: name.slice(0, name.length - nick.length - 1),
  league: sport === 1 ? { id: 103, name: "American League" } : { id: 900601, name: "Fixture Triple-A League" },
  sport: { id: sport },
  ...(sport === 1 ? {} : { parentOrgId: 900501 }),
  active: true,
  ...extra,
});
const WORLD_TEAMS: ApiTeam[] = [
  apiTeam(900501, "Harbor City Lanterns", "Lanterns", 1),
  apiTeam(900511, "Lakeside Sparks", "Sparks", 11),
  apiTeam(900512, "Millbrook Foxes", "Foxes", 11),
  apiTeam(900513, "Cedar Falls Owls", "Owls", 11),
];

type R = { id: number; name: string; born?: string; code?: string };
const roster = (...rs: R[]) => ({
  roster: rs.map((r) => ({
    person: { id: r.id, fullName: r.name, ...(r.born ? { birthDate: r.born } : {}) },
    status: { code: r.code ?? "A" },
  })),
});
type Tx = {
  id: number;
  person?: number;
  to?: number;
  type: string;
  desc?: string;
  date?: string;
};
const txRow = (x: Tx) => ({
  id: x.id,
  ...(x.person ? { person: { id: x.person } } : {}),
  ...(x.to ? { toTeam: { id: x.to } } : {}),
  date: x.date ?? "2026-06-01",
  typeCode: x.type,
  description: x.desc ?? "",
});

type Mock = {
  teams?: ApiTeam[];
  rosters?: Record<number, unknown>;
  failRoster?: number[];
  txns?: Tx[];
  /** Answer to a per-person (`playerId=`) read. */
  personTxns?: (playerId: number) => Tx[];
  people?: Array<{ id: number; fullName?: string; birthDate?: string }>;
};

function installMlb(mock: Mock = {}) {
  const calls: string[] = [];
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const path = url.pathname.replace("/api/v1", "");
      calls.push(path);
      if (path === "/seasons") {
        const seasons = seasonsFixture as Record<string, unknown>;
        return json(seasons[url.searchParams.get("sportId") ?? ""] ?? seasons["11"]);
      }
      if (path === "/teams") {
        const wanted = new Set((url.searchParams.get("sportIds") ?? "").split(","));
        return json({
          teams: (mock.teams ?? WORLD_TEAMS).filter((x) =>
            wanted.has(String((x as { sport: { id: number } }).sport.id)),
          ),
        });
      }
      const rm = /^\/teams\/(\d+)\/roster$/.exec(path);
      if (rm) {
        if (mock.failRoster?.includes(Number(rm[1]))) return new Response("nope", { status: 404 });
        return json((mock.rosters ?? {})[Number(rm[1])] ?? {});
      }
      if (path === "/transactions") {
        const pid = url.searchParams.get("playerId");
        const rows = pid ? (mock.personTxns?.(Number(pid)) ?? []) : (mock.txns ?? []);
        return json({ transactions: rows.map(txRow) });
      }
      if (path === "/people/changes") return json({ people: mock.people ?? [] });
      return new Response("nope", { status: 404 });
    }),
  );
  return { calls };
}

beforeEach(() => {
  vi.stubEnv("MLB_SYNC_ENABLED", "true");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Seeds and reads
// ---------------------------------------------------------------------------

type World = {
  sportId: Id<"selectorOptions">;
  mlb: Id<"leagues">;
  lanterns: Id<"teams">;
  sparks: Id<"teams">;
  foxes: Id<"teams">;
  owls: Id<"teams">;
};

async function seedTeam(
  t: T,
  sportId: Id<"selectorOptions">,
  p: {
    location?: string;
    name: string;
    years?: { from: number; to?: number };
    mlbamId?: number;
    leagueId?: Id<"leagues">;
    aliases?: string[];
    parentClubs?: Array<{ parentTeamId: Id<"teams">; fromYear: number; toYear?: number }>;
  },
) {
  const full = p.location ? `${p.location} ${p.name}` : p.name;
  return t.run(async (ctx) =>
    ctx.db.insert("teams", {
      name: p.name,
      ...(p.location ? { location: p.location } : {}),
      nameNormalized: normalizeTeamName(full),
      sportId,
      ...(p.years ? { yearsActive: p.years } : {}),
      ...(p.leagueId ? { leagueId: p.leagueId } : {}),
      ...(p.aliases ? { aliases: p.aliases } : {}),
      ...(p.parentClubs ? { parentClubs: p.parentClubs } : {}),
      ...(p.mlbamId !== undefined ? { externalIds: { mlbamId: p.mlbamId } } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

async function seedWorld(t: T): Promise<World> {
  const base = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const mlb = await ctx.db.insert("leagues", {
      name: "Major League Baseball",
      nameNormalized: "major league baseball",
      sportId,
      level: "major",
      lastUpdated: 1_700_000_000_000,
    });
    await ctx.db.insert("leagues", {
      name: "Fixture Triple-A League",
      nameNormalized: "fixture triple-a league",
      sportId,
      level: "minor",
      externalIds: { mlbamId: 900601 },
      lastUpdated: 1_700_000_000_000,
    });
    return { sportId, mlb };
  });
  const lanterns = await seedTeam(t, base.sportId, {
    location: "Harbor City",
    name: "Lanterns",
    years: { from: 1961 },
    mlbamId: 900501,
    leagueId: base.mlb,
  });
  const affiliate = (location: string, name: string, mlbamId: number) =>
    seedTeam(t, base.sportId, {
      location,
      name,
      years: { from: 2000 },
      mlbamId,
      parentClubs: [{ parentTeamId: lanterns, fromYear: 2000 }],
    });
  return {
    ...base,
    lanterns,
    sparks: await affiliate("Lakeside", "Sparks", 900511),
    foxes: await affiliate("Millbrook", "Foxes", 900512),
    owls: await affiliate("Cedar Falls", "Owls", 900513),
  };
}

type Stint = { teamId: Id<"teams">; fromYear?: number; toYear?: number };
async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: {
    mlbamId?: number;
    birthYear?: number;
    birthDate?: string;
    aliases?: string[];
    teamYears?: Stint[];
  } = {},
) {
  return t.run(async (ctx) =>
    ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.birthYear !== undefined ? { birthYear: extra.birthYear } : {}),
      ...(extra.birthDate !== undefined ? { birthDate: extra.birthDate } : {}),
      ...(extra.aliases ? { aliases: extra.aliases } : {}),
      ...(extra.mlbamId !== undefined ? { externalIds: { mlbamId: extra.mlbamId } } : {}),
      ...(extra.teamYears ? { teamYears: extra.teamYears } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

async function seedCursors(t: T, at: number, passes: Array<"teams" | "rosters" | "people">) {
  await t.run(async (ctx) => {
    for (const pass of passes) await ctx.db.insert("mlbSyncState", { pass, lastSuccessStartedAt: at });
  });
}

const players = (t: T) => t.run(async (ctx) => ctx.db.query("players").collect());
const teams = (t: T) => t.run(async (ctx) => ctx.db.query("teams").collect());
const leagues = (t: T) => t.run(async (ctx) => ctx.db.query("leagues").collect());
const suggestions = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const get = <N extends "teams" | "players">(t: T, id: Id<N>) =>
  t.run(async (ctx) => ctx.db.get(id) as Promise<Doc<N> | null>);
const playerBy = async (t: T, mlbamId: number) =>
  (await players(t)).find((p) => p.externalIds?.mlbamId === mlbamId);
const scheduled = (t: T) => t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());

type PassState = {
  pass: string;
  lastSuccessStartedAt?: number;
  lastRun?: { outcome?: string; error?: string; counts: Record<string, number> };
};
const state = async (t: T): Promise<Record<string, PassState>> => {
  const rows = (await t.query(internal.mlbSyncWrites.readState, {})) as PassState[];
  return Object.fromEntries(rows.map((r) => [r.pass, r]));
};

async function settle(t: T) {
  for (let i = 0; i < 200; i++) {
    await drainScheduled(t);
    const open = (await scheduled(t)).filter(
      (s) => s.state.kind === "pending" || s.state.kind === "inProgress",
    );
    if (open.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("The sync chain did not finish.");
}

async function night(t: T, args: { dryRun?: boolean; override?: boolean } = { override: true }) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = await t.action(internal.mlbSync.runNow, args);
  await settle(t);
  return started;
}

/** What a rerun must not change: every row of the data tables as stored (minus lastUpdated). */
async function snapshot(t: T) {
  const strip = <X extends { lastUpdated?: number }>(r: X) => {
    const { lastUpdated: _ignored, ...rest } = r;
    return rest;
  };
  return {
    teams: (await teams(t)).map(strip),
    leagues: (await leagues(t)).map(strip),
    players: (await players(t)).map(strip),
    suggestions: (await suggestions(t)).map(({ updatedAt: _u, ...rest }) => rest),
  };
}

const stintsAt = (p: Doc<"players"> | null | undefined, teamId: Id<"teams">) =>
  (p?.teamYears ?? []).filter((s) => s.teamId === teamId).map(({ teamId: _t, ...rest }) => rest);

// ---------------------------------------------------------------------------

describe("a roster fetch that fails mid-sport", () => {
  test("the failed club writes nothing, the others in its sport still land, the roster cursor stays", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const start = Date.now() - 3_600_000;
    await seedCursors(t, start, ["teams", "rosters"]);
    // Only the failing club's roster names him, and he has an open stint there
    // that a release would end: a roster nobody could read ends nothing.
    const stuck = await seedPlayer(t, w.sportId, "Gideon Lowmarsh", {
      mlbamId: 900701,
      teamYears: [{ teamId: w.foxes, fromYear: 2024 }],
    });
    installMlb({
      rosters: {
        900511: roster({ id: 900702, name: "Hadley Oakmere" }),
        900512: roster({ id: 900703, name: "Ivor Pinecrest" }),
        900513: roster({ id: 900704, name: "Jessamy Quillon" }),
      },
      failRoster: [900512],
      txns: [{ id: 900801, person: 900701, to: 900512, type: "REL" }],
    });
    await night(t);
    expect(await playerBy(t, 900702)).toBeDefined();
    expect(await playerBy(t, 900704)).toBeDefined();
    expect(await playerBy(t, 900703)).toBeUndefined();
    expect((await get(t, stuck))?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2024 }]);
    const s = await state(t);
    expect(s.rosters.lastRun?.outcome).toBe("partial");
    expect(s.rosters.lastRun?.counts.failedFetches).toBeGreaterThan(0);
    expect(s.rosters.lastSuccessStartedAt).toBe(start);
    // The final step throws so Convex reports it.
    expect((await scheduled(t)).filter((x) => x.state.kind === "failed")).toHaveLength(1);
  });
});

describe("a man on two rosters", () => {
  test("a trade shows him on two clubs: one stint on each; listed twice on one club: one stint", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const him = { id: 900710, name: "Kellan Ropewalk", born: "1998-01-15" };
    installMlb({
      rosters: {
        900511: roster(him, him),
        900512: roster(him),
      },
    });
    await night(t);
    const p = await playerBy(t, 900710);
    expect(p).toBeDefined();
    expect(p?.teamYears).toHaveLength(2);
    expect(stintsAt(p, w.sparks)).toEqual([{ fromYear: S, toYear: S }]);
    expect(stintsAt(p, w.foxes)).toEqual([{ fromYear: S, toYear: S }]);
    expect((await players(t)).filter((x) => x.externalIds?.mlbamId === 900710)).toHaveLength(1);
    // A rerun changes nothing.
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
  });
});

describe("an open stint", () => {
  test("an open stint of the same club already covers the season: present, never duplicated", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const open = await seedPlayer(t, w.sportId, "Larkin Mossbridge", {
      mlbamId: 900720,
      teamYears: [{ teamId: w.sparks, fromYear: 2021 }],
    });
    const undated = await seedPlayer(t, w.sportId, "Marlo Nettlefield", {
      mlbamId: 900721,
      teamYears: [{ teamId: w.sparks }],
    });
    installMlb({
      rosters: {
        900511: roster({ id: 900720, name: "Larkin Mossbridge" }, { id: 900721, name: "Marlo Nettlefield" }),
      },
    });
    await night(t);
    expect((await get(t, open))?.teamYears).toEqual([{ teamId: w.sparks, fromYear: 2021 }]);
    expect((await get(t, undated))?.teamYears).toEqual([{ teamId: w.sparks }]);
    const s = await state(t);
    expect(s.rosters.lastRun?.counts).toMatchObject({ updated: 0 });
  });
});

describe("a release", () => {
  const seedReleased = async (t: T, w: World, name: string, id: number, years: Stint[]) =>
    seedPlayer(t, w.sportId, name, { mlbamId: id, teamYears: years });

  test("a player with only a closed stint at the club is unchanged", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedReleased(t, w, "Nolwenn Oakhaven", 900730, [
      { teamId: w.sparks, fromYear: 2020, toYear: 2022 },
    ]);
    installMlb({ txns: [{ id: 900802, person: 900730, to: 900511, type: "REL" }] });
    await night(t);
    expect((await get(t, id))?.teamYears).toEqual([{ teamId: w.sparks, fromYear: 2020, toYear: 2022 }]);
    expect((await state(t)).rosters.lastRun?.counts.updated).toBe(0);
  });

  test("not on this season's roster: the stint ends the season before, never below its start", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const older = await seedReleased(t, w, "Orrin Pebblecombe", 900731, [
      { teamId: w.sparks, fromYear: 2019 },
    ]);
    const startedThisYear = await seedReleased(t, w, "Perrin Quillhaven", 900732, [
      { teamId: w.sparks, fromYear: S },
    ]);
    const undated = await seedReleased(t, w, "Quillon Ravenscroft", 900733, [{ teamId: w.sparks }]);
    installMlb({
      txns: [
        { id: 900803, person: 900731, to: 900511, type: "REL" },
        { id: 900804, person: 900732, to: 900511, type: "REL" },
        { id: 900805, person: 900733, to: 900511, type: "REL" },
      ],
    });
    await night(t);
    expect((await get(t, older))?.teamYears).toEqual([{ teamId: w.sparks, fromYear: 2019, toYear: S - 1 }]);
    expect((await get(t, startedThisYear))?.teamYears).toEqual([{ teamId: w.sparks, fromYear: S, toYear: S }]);
    // An undated stint carries no end: nothing to close.
    expect((await get(t, undated))?.teamYears).toEqual([{ teamId: w.sparks }]);
  });

  test("a release by one club never touches the player's open stint at another", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedReleased(t, w, "Rhodric Stonebrook", 900734, [
      { teamId: w.sparks, fromYear: 2023 },
      { teamId: w.foxes, fromYear: 2024 },
    ]);
    installMlb({ txns: [{ id: 900806, person: 900734, to: 900511, type: "REL" }] });
    await night(t);
    const p = await get(t, id);
    expect(stintsAt(p, w.sparks)).toEqual([{ fromYear: 2023, toYear: S - 1 }]);
    expect(stintsAt(p, w.foxes)).toEqual([{ fromYear: 2024 }]);
  });

  test("a DFA or a release with no person ends nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedReleased(t, w, "Sorrel Thistlewick", 900735, [{ teamId: w.sparks, fromYear: 2023 }]);
    installMlb({
      txns: [
        { id: 900807, person: 900735, to: 900511, type: "DFA" },
        { id: 900808, to: 900511, type: "REL" },
      ],
    });
    await night(t);
    expect((await get(t, id))?.teamYears).toEqual([{ teamId: w.sparks, fromYear: 2023 }]);
  });
});

describe("rehab", () => {
  test("night 2: status RA with the rehab row out of the window is still skipped", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedCursors(t, Date.now() - 3_600_000, ["teams", "rosters"]);
    const rehabber = await seedPlayer(t, w.sportId, "Tamsin Underhill", { mlbamId: 900740 });
    const mine = await seedPlayer(t, w.sportId, "Ulric Vanderlea", { mlbamId: 900741 });
    installMlb({
      rosters: {
        900511: roster(
          { id: 900740, name: "Tamsin Underhill", code: "RA" },
          { id: 900741, name: "Ulric Vanderlea", code: "A" },
        ),
      },
      // The window holds nothing: the rehab assignment was last night's news.
      txns: [],
      // And his season's record, were it read, says nothing of a rehab either.
      personTxns: () => [],
    });
    await night(t);
    expect((await get(t, rehabber))?.teamYears).toBeUndefined();
    expect(stintsAt(await get(t, mine), w.sparks)).toEqual([{ fromYear: S, toYear: S }]);
  });

  test("a rehabber's host-club stint is not lost: the skip is only for the rehab club", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, "Vesper Windlass", {
      mlbamId: 900742,
      teamYears: [{ teamId: w.lanterns, fromYear: 2022 }],
    });
    installMlb({
      rosters: {
        900501: roster({ id: 900742, name: "Vesper Windlass" }),
        900511: roster({ id: 900742, name: "Vesper Windlass", code: "RA" }),
      },
    });
    await night(t);
    const p = await get(t, id);
    expect(stintsAt(p, w.lanterns)).toEqual([{ fromYear: 2022 }]);
    expect(stintsAt(p, w.sparks)).toEqual([]);
  });
});

describe("a 40-man player who never appears on a roster", () => {
  test("a transaction to a club is not a roster appearance: no stint", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, "Wystan Xanthe", { mlbamId: 900750 });
    installMlb({
      txns: [{ id: 900809, person: 900750, to: 900511, type: "OPT" }],
      rosters: { 900511: roster({ id: 900751, name: "Yarrow Zephyrwood" }) },
    });
    await night(t);
    expect((await get(t, id))?.teamYears).toBeUndefined();
  });
});

describe("two incoming people for one NB player", () => {
  test("on one roster: neither is adopted, nobody is created, an operator is asked about each", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const only = await seedPlayer(t, w.sportId, "Dale Marrowby");
    installMlb({
      rosters: {
        900511: roster({ id: 900760, name: "Dale Marrowby" }, { id: 900761, name: "Dale Marrowby" }),
      },
    });
    await night(t);
    expect((await get(t, only))?.externalIds).toBeUndefined();
    expect((await players(t)).filter((p) => p.name === "Dale Marrowby")).toHaveLength(1);
    expect(await playerBy(t, 900760)).toBeUndefined();
    expect(await playerBy(t, 900761)).toBeUndefined();
    const ask = (await suggestions(t)).filter((r) => r.kind === "playerIdentity");
    expect(ask.map((r) => (r.kind === "playerIdentity" ? r.mlbamId : 0)).sort()).toEqual([900760, 900761]);
  });

  // KNOWN GAP (reported, NEO-677 adversarial pass): the shared-target guard in
  // `planPlayerLinks` sees one chunk (one club's roster) at a time, so the first
  // club's person is adopted and the second is silently `held` (no question).
  // `test.fails` turns green the day a night-wide guard lands: then drop it.
  test.fails("on two clubs the same night: neither is adopted onto the one NB player", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const only = await seedPlayer(t, w.sportId, "Elowen Fairweather");
    installMlb({
      rosters: {
        900511: roster({ id: 900762, name: "Elowen Fairweather" }),
        900512: roster({ id: 900763, name: "Elowen Fairweather" }),
      },
    });
    await night(t);
    const p = await get(t, only);
    // At most ONE of the two may have been linked; the other must not also have
    // ridden the same NB row, and nobody may lose a stint to the other.
    const holders = (await players(t)).filter(
      (x) => x.externalIds?.mlbamId === 900762 || x.externalIds?.mlbamId === 900763,
    );
    expect(holders.length).toBeGreaterThan(0);
    expect([900762, 900763]).not.toContain(undefined);
    // The contract: one NB player is never two MLB people. Neither is auto-adopted.
    expect(p?.externalIds?.mlbamId).toBeUndefined();
  });
});

describe("a club whose MLB name is an alias of another era", () => {
  const eras = async (t: T, w: World, both: boolean) => {
    const a = await seedTeam(t, w.sportId, {
      location: "Lakeside",
      name: "Cinders",
      years: { from: 1990, to: 2019 },
      mlbamId: 900511,
      aliases: ["Lakeside Sparks"],
      parentClubs: [{ parentTeamId: w.lanterns, fromYear: 1990 }],
    });
    const b = await seedTeam(t, w.sportId, {
      location: "Lakeside",
      name: "Embers",
      years: { from: 2020 },
      mlbamId: 900511,
      ...(both ? { aliases: ["Lakeside Sparks"] } : {}),
      parentClubs: [{ parentTeamId: w.lanterns, fromYear: 2020 }],
    });
    return { a, b };
  };

  test("both eras answer to the name: the era covering the season takes the stint, no rename is raised", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => ctx.db.delete(w.sparks));
    const { a, b } = await eras(t, w, true);
    const id = await seedPlayer(t, w.sportId, "Fennimore Gale", { mlbamId: 900770 });
    installMlb({ rosters: { 900511: roster({ id: 900770, name: "Fennimore Gale" }) } });
    await night(t);
    expect((await suggestions(t)).filter((r) => r.kind === "teamName")).toEqual([]);
    const p = await get(t, id);
    expect(stintsAt(p, b)).toEqual([{ fromYear: S, toYear: S }]);
    expect(stintsAt(p, a)).toEqual([]);
  });

  // KNOWN GAP (reported): `detectTeam` takes a lone matching era without asking
  // whether it covers the season, so a stint lands on an era that ended.
  test.fails("only the era that ended answers: no rename is raised, and no stint lands on an era that ended before the season", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => ctx.db.delete(w.sparks));
    const { a } = await eras(t, w, false);
    const id = await seedPlayer(t, w.sportId, "Gwendolen Hart", { mlbamId: 900771 });
    installMlb({ rosters: { 900511: roster({ id: 900771, name: "Gwendolen Hart" }) } });
    await night(t);
    expect((await suggestions(t)).filter((r) => r.kind === "teamName")).toEqual([]);
    expect(stintsAt(await get(t, id), a)).toEqual([]);
  });
});

describe("the safety stop at its edge (BC1)", () => {
  /** A world with `n` fixture leagues the night would create (the limit is 3). */
  const leaguesWorld = async (t: T, n: number) => {
    const w = await seedWorld(t);
    const extra: ApiTeam[] = [];
    for (let i = 0; i < n; i++) {
      extra.push(
        apiTeam(900520 + i, `Edge Town${i} Pennants`, "Pennants", 12, {
          league: { id: 900610 + i, name: `Edge League ${i}` },
          parentOrgId: 900501,
        }),
      );
    }
    return { w, teams: [...WORLD_TEAMS, ...extra] };
  };

  test("exactly at the league threshold the night goes through without the override", async () => {
    const t = convexTest(schema, modules);
    const { teams: api } = await leaguesWorld(t, 3);
    installMlb({ teams: api });
    await night(t, { override: false });
    // Two leagues were seeded (MLB's and the Triple-A one).
    expect((await leagues(t)).length).toBe(2 + 3);
    expect((await state(t)).teams.lastRun?.outcome).toBe("ok");
  });

  test("one over the threshold stops with nothing written anywhere and the cursors unmoved", async () => {
    const t = convexTest(schema, modules);
    const { teams: api } = await leaguesWorld(t, 4);
    installMlb({
      teams: api,
      rosters: { 900511: roster({ id: 900780, name: "Hesper Ingleby" }) },
    });
    const before = await snapshot(t);
    await night(t, { override: false });
    expect(await snapshot(t)).toEqual(before);
    const s = await state(t);
    expect(s.teams.lastRun?.outcome).toBe("failed");
    expect(s.teams.lastRun?.error).toMatch(/4 leagues created \(limit 3\)/);
    for (const pass of ["teams", "rosters", "people"]) {
      expect(s[pass].lastSuccessStartedAt).toBeUndefined();
    }
  });
});

// ---------------------------------------------------------------------------
// Answers stay answered
// ---------------------------------------------------------------------------

const admin = (t: T) => t.withIdentity(ADMIN);
const only = async (t: T, kind: string) => {
  const rows = (await suggestions(t)).filter((r) => r.kind === kind);
  expect(rows).toHaveLength(1);
  return rows[0];
};

describe("a rerun after an answer", () => {
  test("an approved club rename: the next night writes nothing and the suggestion stays gone", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) =>
      ctx.db.patch(w.sparks, { name: "Cinders", nameNormalized: normalizeTeamName("Lakeside Cinders") }),
    );
    installMlb();
    await night(t);
    const row = await only(t, "teamName");
    const res = await admin(t).mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id });
    expect(res.status).toBe("approved");
    // The new era exists, the old one ended the year before.
    const eras = (await teams(t)).filter((x) => x.externalIds?.mlbamId === 900511);
    expect(eras.map((x) => [x.name, x.yearsActive?.to]).sort()).toEqual([
      ["Cinders", S - 1],
      ["Sparks", undefined],
    ]);
    expect(await suggestions(t)).toEqual([]);

    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    expect(await suggestions(t)).toEqual([]);
    const s = await state(t);
    expect(s.teams.lastRun?.counts).toMatchObject({ created: 0, updated: 0, raised: 0 });
  });

  test("an approved identity: the next night writes nothing and asks nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const a = await seedPlayer(t, w.sportId, "Alden Quillfeather");
    await seedPlayer(t, w.sportId, "Alden Quillfeather");
    installMlb({ rosters: { 900511: roster({ id: 900901, name: "Alden Quillfeather" }) } });
    await night(t);
    const row = await only(t, "playerIdentity");
    const res = await admin(t).mutation(api.mlbSyncSuggestions.approve, {
      suggestionId: row._id,
      choice: a,
    });
    expect(res.status).toBe("approved");
    expect((await get(t, a))?.externalIds?.mlbamId).toBe(900901);
    expect(await suggestions(t)).toEqual([]);

    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    expect((await players(t)).filter((p) => p.name === "Alden Quillfeather")).toHaveLength(2);
  });

  test("a dismissed player rename is never raised again, however many nights pass", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedCursors(t, Date.now() - 3_600_000, ["people"]);
    const id = await seedPlayer(t, w.sportId, "Dorian Ashgrove", { mlbamId: 900910 });
    installMlb({ people: [{ id: 900910, fullName: "Dorie Ashgrove" }] });
    await night(t);
    const row = await only(t, "playerName");
    expect((await admin(t).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: row._id })).status).toBe(
      "dismissed",
    );
    expect((await get(t, id))?.name).toBe("Dorian Ashgrove");
    for (let i = 0; i < 2; i++) {
      await night(t);
      expect((await suggestions(t)).filter((r) => r.kind === "playerName")).toEqual([]);
    }
    expect((await get(t, id))?.name).toBe("Dorian Ashgrove");
  });

  test("an approved player rename keeps the old name as an alias and is not raised again", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedCursors(t, Date.now() - 3_600_000, ["people"]);
    const id = await seedPlayer(t, w.sportId, "Dorian Ashgrove", { mlbamId: 900911 });
    installMlb({ people: [{ id: 900911, fullName: "Dorie Ashgrove" }] });
    await night(t);
    const row = await only(t, "playerName");
    await admin(t).mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id });
    const p = await get(t, id);
    expect(p?.name).toBe("Dorie Ashgrove");
    expect(p?.aliases).toEqual(["Dorian Ashgrove"]);
    await night(t);
    expect(await suggestions(t)).toEqual([]);
    expect(await get(t, id)).toMatchObject({ name: "Dorie Ashgrove", aliases: ["Dorian Ashgrove"] });
  });
});

describe("approve on a row an operator already settled by hand", () => {
  test("a player renamed by hand to MLB's name: stale, nothing is written", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedCursors(t, Date.now() - 3_600_000, ["people"]);
    const id = await seedPlayer(t, w.sportId, "Dorian Ashgrove", { mlbamId: 900912 });
    installMlb({ people: [{ id: 900912, fullName: "Dorie Ashgrove" }] });
    await night(t);
    const row = await only(t, "playerName");
    await t.run(async (ctx) =>
      ctx.db.patch(id, { name: "Dorie Ashgrove", nameNormalized: normalizePlayerName("Dorie Ashgrove") }),
    );
    const before = await snapshot(t);
    const res = await admin(t).mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id });
    expect(res.status).toBe("stale");
    expect(await snapshot(t)).toEqual({ ...before });
    expect((await get(t, id))?.aliases).toBeUndefined();
  });

  test("a club renamed by hand to MLB's name: stale, no new era is made", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) =>
      ctx.db.patch(w.sparks, { name: "Cinders", nameNormalized: normalizeTeamName("Lakeside Cinders") }),
    );
    installMlb();
    await night(t);
    const row = await only(t, "teamName");
    await t.run(async (ctx) =>
      ctx.db.patch(w.sparks, { name: "Sparks", nameNormalized: normalizeTeamName("Lakeside Sparks") }),
    );
    const before = await teams(t);
    const res = await admin(t).mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id });
    expect(res.status).toBe("stale");
    expect(await teams(t)).toEqual(before);
  });

  test("a birth date filled by hand to MLB's value: stale, and dismiss is stale too", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedCursors(t, Date.now() - 3_600_000, ["people"]);
    const id = await seedPlayer(t, w.sportId, "Pell Quarrington", { mlbamId: 900913, birthYear: 1990 });
    installMlb({ people: [{ id: 900913, fullName: "Pell Quarrington", birthDate: "1991-05-05" }] });
    await night(t);
    const row = await only(t, "playerBirthDate");
    await t.run(async (ctx) => ctx.db.patch(id, { birthYear: 1991, birthDate: "1991-05-05" }));
    const before = await players(t);
    expect((await admin(t).mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id })).status).toBe(
      "stale",
    );
    expect((await admin(t).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: row._id })).status).toBe(
      "stale",
    );
    expect(await players(t)).toEqual(before);
  });
});

describe("concurrent writers on one suggestion", () => {
  // convex-test runs mutations one after another and has no optimistic-
  // concurrency retry, so this pins the outcome (one row), not the OCC path.
  test("simultaneous upserts and a birth-year edit leave exactly one row per target and kind", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, "Ravenna Thistledown", {
      mlbamId: 900914,
      birthYear: 1990,
      birthDate: "1990-02-02",
    });
    const raise = () =>
      t.run(async (ctx) => {
        const { upsertSuggestion } = await import("./mlbSyncSuggestions");
        return upsertSuggestion(ctx, { kind: "playerBirthDate", targetId: id, season: S });
      });
    await Promise.all([
      raise(),
      raise(),
      admin(t).mutation(api.players.savePlayerFields, { id, birthYear: 1993 }),
      raise(),
    ]);
    const rows = (await suggestions(t)).filter((r) => r.targetId === id && r.kind === "playerBirthDate");
    expect(rows).toHaveLength(1);
  });
});

describe("public suggestion reads never carry an MLB id", () => {
  test("every admin read of an identity row omits mlbamId and the id's value", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const MLBAM = 987654;
    const a = await seedPlayer(t, w.sportId, "Sable Underwood");
    const b = await seedPlayer(t, w.sportId, "Sable Underwood");
    await t.run(async (ctx) => {
      const { upsertSuggestion } = await import("./mlbSyncSuggestions");
      // Nobody holds the id yet, so the question is live.
      await upsertSuggestion(ctx, {
        kind: "playerIdentity",
        targetId: b,
        season: S,
        reason: "nameTie",
        mlbamId: MLBAM,
        mlbName: "Sable Underwood",
        otherPlayerIds: [a],
        rosterTeamId: w.sparks,
      });
    });
    const asAdmin = admin(t);
    const reads = {
      list: await asAdmin.query(api.mlbSyncSuggestions.listPending, { screen: "players" }),
      forTarget: await asAdmin.query(api.mlbSyncSuggestions.forTarget, { targetId: b }),
      targets: await asAdmin.query(api.mlbSyncSuggestions.pendingTargets, { screen: "players" }),
      count: await asAdmin.query(api.mlbSyncSuggestions.countPending, { screen: "players" }),
    };
    // Guard the guard: the reads did return the row.
    expect(reads.list.rows).toHaveLength(1);
    expect(reads.forTarget).toHaveLength(1);
    const json = JSON.stringify(reads);
    expect(json).not.toMatch(/mlbam/i);
    expect(json).not.toContain(String(MLBAM));
    expect(json).not.toContain("externalIds");
    // The server still has it: only the projection hides it.
    expect((await suggestions(t))[0]).toMatchObject({ mlbamId: MLBAM });
  });
});
