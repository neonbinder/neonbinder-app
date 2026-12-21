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
import { CARRY_CAPS } from "./lib/mlbSync/carryCaps";
import { haltPlan, type Carry } from "./mlbSync";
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
  /** A roster answer that depends on how many times that club's roster was asked (1 = the plan, 2 = the apply). */
  rosterAt?: (teamId: number, nth: number) => unknown;
  /** Hold every window read (not the per-person one) this long, so overlapping reads are visible. */
  txnDelayMs?: number;
  /** Fail the whole-window transactions reads (not the per-person one). */
  failTxns?: boolean;
  /** Answer every /seasons read with a season that names no start date. */
  seasonsWithoutStart?: boolean;
  /** `/people?hydrate=rosterEntries`: club ids per person; a person not listed is left out of the answer. */
  careers?: Record<number, number[]>;
  /** Fail every career read. */
  failCareers?: boolean;
  /** NEO-678: a team's COACH roster answer (default: none listed). */
  coaches?: Record<number, unknown>;
  /** NEO-678: the draft answer by year (default: an empty draft). */
  drafts?: Record<string, unknown>;
};

function installMlb(mock: Mock = {}) {
  const calls: string[] = [];
  const txnUrls: URL[] = [];
  const personUrls: URL[] = [];
  const careerUrls: URL[] = [];
  const rosterAsked = new Map<number, number>();
  let txnInFlight = 0;
  let txnMaxInFlight = 0;
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const path = url.pathname.replace("/api/v1", "");
      calls.push(path);
      if (path === "/seasons" && mock.seasonsWithoutStart) {
        return json({ seasons: [{ seasonId: String(S) }] });
      }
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
      if (rm && url.searchParams.get("rosterType") === "coach") {
        return json((mock.coaches ?? {})[Number(rm[1])] ?? {});
      }
      const dm = /^\/draft\/(\d+)$/.exec(path);
      if (dm) {
        return json((mock.drafts ?? {})[dm[1]] ?? { drafts: { draftYear: Number(dm[1]), rounds: [] } });
      }
      if (rm) {
        if (mock.failRoster?.includes(Number(rm[1]))) return new Response("nope", { status: 404 });
        const nth = (rosterAsked.get(Number(rm[1])) ?? 0) + 1;
        rosterAsked.set(Number(rm[1]), nth);
        if (mock.rosterAt) return json(mock.rosterAt(Number(rm[1]), nth));
        return json((mock.rosters ?? {})[Number(rm[1])] ?? {});
      }
      if (path === "/transactions") {
        const pid = url.searchParams.get("playerId");
        if (pid) personUrls.push(url);
        if (!pid) {
          txnUrls.push(url);
          txnInFlight += 1;
          txnMaxInFlight = Math.max(txnMaxInFlight, txnInFlight);
          if (mock.txnDelayMs) await new Promise((resolve) => setTimeout(resolve, mock.txnDelayMs));
          txnInFlight -= 1;
          if (mock.failTxns) return new Response("nope", { status: 404 });
        }
        const rows = pid ? (mock.personTxns?.(Number(pid)) ?? []) : (mock.txns ?? []);
        return json({ transactions: rows.map(txRow) });
      }
      if (path === "/people/changes") return json({ people: mock.people ?? [] });
      if (path === "/people" && url.searchParams.get("hydrate") === "rosterEntries") {
        careerUrls.push(url);
        if (mock.failCareers) return new Response("nope", { status: 404 });
        const ids = (url.searchParams.get("personIds") ?? "").split(",").map(Number);
        return json({
          people: ids
            .filter((id) => mock.careers?.[id] !== undefined)
            .map((id) => ({ id, rosterEntries: (mock.careers?.[id] ?? []).map((team) => ({ team: { id: team } })) })),
        });
      }
      return new Response("nope", { status: 404 });
    }),
  );
  return { calls, txnUrls, personUrls, careerUrls, maxTxnInFlight: () => txnMaxInFlight };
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
  lastRun?: {
    outcome?: string;
    error?: string;
    counts: Record<string, number>;
    detail?: { counts: Record<string, number>; failures: string[]; dryRun?: boolean };
  };
  leaseHeldUntil?: number;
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

  // A2: the shared-target guard sees the whole night. The plan phase reads every
  // roster, so an NB player two clubs' people both aim at is carried into the
  // apply, where each chunk sees one club only.
  test("on two clubs the same night: neither is adopted onto the one NB player, each is asked about", async () => {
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
    expect((await get(t, only))?.externalIds).toBeUndefined();
    expect(await playerBy(t, 900762)).toBeUndefined();
    expect(await playerBy(t, 900763)).toBeUndefined();
    expect((await players(t)).filter((p) => p.name === "Elowen Fairweather")).toHaveLength(1);
    const ask = (await suggestions(t)).filter((r) => r.kind === "playerIdentity");
    expect(ask.map((r) => (r.kind === "playerIdentity" ? r.mlbamId : 0)).sort()).toEqual([900762, 900763]);
    expect(ask.every((r) => r.reason === "nameTie" && r.targetId === only)).toBe(true);
    // Nobody was given a stint on the one player either.
    expect((await get(t, only))?.teamYears).toBeUndefined();
  });

  test("one person on two clubs' rosters is one person: he is adopted, nobody is asked", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const only = await seedPlayer(t, w.sportId, "Isolde Hartwell");
    installMlb({
      rosters: {
        900511: roster({ id: 900764, name: "Isolde Hartwell" }),
        900512: roster({ id: 900764, name: "Isolde Hartwell" }),
      },
    });
    await night(t);
    expect((await get(t, only))?.externalIds?.mlbamId).toBe(900764);
    expect((await suggestions(t)).filter((r) => r.kind === "playerIdentity")).toEqual([]);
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

  // A1: a lone matching era is asked whether it covers the season too.
  test("only the era that ended answers: the live era is renamed by a suggestion, no stint lands on the era that ended", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => ctx.db.delete(w.sparks));
    const { a, b } = await eras(t, w, false);
    const id = await seedPlayer(t, w.sportId, "Gwendolen Hart", { mlbamId: 900771 });
    installMlb({ rosters: { 900511: roster({ id: 900771, name: "Gwendolen Hart" }) } });
    await night(t);
    const asks = (await suggestions(t)).filter((r) => r.kind === "teamName");
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ targetId: b, mlbName: "Sparks" });
    // The roster waits for the answer (BC3): no stint anywhere, the era that ended untouched.
    expect(stintsAt(await get(t, id), a)).toEqual([]);
    expect(stintsAt(await get(t, id), b)).toEqual([]);
    expect(await get(t, a)).toMatchObject({ yearsActive: { from: 1990, to: 2019 } });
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
  test("an approved club rename: the next night fills the parent club once, the one after writes nothing", async () => {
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
    // The approval carries no parent club onto the new era (P24): the next
    // night's parent check fills it, once.
    const newEra = (await teams(t)).find((x) => x.name === "Sparks" && x.yearsActive?.to === undefined);
    expect(newEra?.parentClubs).toBeUndefined();
    await night(t);
    expect((await get<"teams">(t, newEra!._id))?.parentClubs).toEqual([
      { parentTeamId: w.lanterns, fromYear: S, toYear: S },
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

// ---------------------------------------------------------------------------
// The audit fixes (NEO-677)
// ---------------------------------------------------------------------------

const failedScheduled = async (t: T) =>
  (await scheduled(t)).filter((s) => s.state.kind === "failed").length;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const DAY = 86_400_000;

describe("the transactions window and floor (S3, S2)", () => {
  test("a night whose rosters partly failed leaves the rosters cursor, and the next night reads from the season start again", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    void w;
    const first = installMlb({ failRoster: [900512] });
    await night(t);
    let s = await state(t);
    // The rosters pass was partial: its cursor stayed, and there is no cursor of the read's own.
    expect(s.rosters.lastRun?.outcome).toBe("partial");
    expect(s.rosters.lastSuccessStartedAt).toBeUndefined();
    expect(s.rosters.lastRun?.detail).not.toHaveProperty("transactionsReadAt");
    // The first ever night read from the season start, in month windows.
    expect(first.txnUrls.length).toBeGreaterThan(2);

    const second = installMlb({ failRoster: [900512] });
    await night(t);
    s = await state(t);
    // With no cursor the same windows are read again (plan and apply each read them).
    expect(second.txnUrls.length).toBe(first.txnUrls.length);
    expect(second.txnUrls.map((u) => u.searchParams.get("startDate"))).toEqual(
      first.txnUrls.map((u) => u.searchParams.get("startDate")),
    );
    expect(s.rosters.lastRun?.detail).not.toHaveProperty("transactionsReadAt");
  });

  test("after a fully successful night the next one reads one short window from the day before the rosters cursor", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb();
    const startedBefore = Date.now();
    await night(t);
    const cursor = (await state(t)).rosters.lastSuccessStartedAt as number;
    expect(cursor).toBeGreaterThanOrEqual(startedBefore);
    const second = installMlb();
    await night(t);
    const starts = second.txnUrls.map((u) => u.searchParams.get("startDate"));
    expect(starts).toEqual([isoDay(cursor - DAY), isoDay(cursor - DAY)]);
  });

  test("a cursor older than the season start reads from the season start, never earlier", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    await seedCursors(t, Date.now() - 400 * DAY, ["teams", "rosters", "people"]);
    const mlb = installMlb();
    await night(t);
    const startDates = mlb.txnUrls.map((u) => u.searchParams.get("startDate") as string).sort();
    // The earliest season start of the fixture's sports.
    expect(startDates[0]).toBe("2026-03-25");
    expect(startDates.every((d) => d >= "2026-03-25")).toBe(true);
  });

  test("a failed read, a dry run and a stopped night leave the rosters cursor where it was", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const prior = Date.now() - 2 * DAY;
    await seedCursors(t, prior, ["teams", "rosters", "people"]);
    installMlb({ failTxns: true });
    await night(t);
    expect((await state(t)).rosters.lastSuccessStartedAt).toBe(prior);

    installMlb();
    await night(t, { dryRun: true });
    expect((await state(t)).rosters.lastSuccessStartedAt).toBe(prior);

    // Over a threshold with no override: stopped, nothing moves.
    const { teams: api } = await (async () => {
      const extra: ApiTeam[] = [];
      for (let i = 0; i < 4; i++) {
        extra.push(
          apiTeam(900520 + i, `Edge Town${i} Pennants`, "Pennants", 12, {
            league: { id: 900610 + i, name: `Edge League ${i}` },
          }),
        );
      }
      return { teams: [...WORLD_TEAMS, ...extra] };
    })();
    installMlb({ teams: api });
    await night(t, { override: false });
    expect((await state(t)).rosters.lastSuccessStartedAt).toBe(prior);
  });

  test("one month window is being read at a time", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const mlb = installMlb({ txnDelayMs: 15 });
    await night(t);
    expect(mlb.txnUrls.length).toBeGreaterThan(4);
    expect(mlb.maxTxnInFlight()).toBe(1);
  });

  test("a rehab assignment and a release read across windows still count (the reduction loses nothing)", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, "Ludovic Marchbanks", {
      mlbamId: 900810,
      teamYears: [{ teamId: w.sparks, fromYear: 2024 }],
    });
    // Rows are returned for EVERY window asked, so the reduction folds them many times over.
    installMlb({
      txns: [{ id: 900811, person: 900810, to: 900511, type: "REL" }],
      rosters: { 900511: roster({ id: 900811, name: "Somebody Else" }) },
    });
    await night(t);
    expect(stintsAt(await get(t, id), w.sparks)).toEqual([{ fromYear: 2024, toYear: S - 1 }]);
  });
});

describe("the apply stops when it runs past what the plan counted (N1)", () => {
  const people = (n: number, from: number): R[] =>
    Array.from({ length: n }, (_, i) => ({ id: from + i, name: `Fixture Person${i} Surname${String.fromCharCode(97 + (i % 26))}${i}` }));

  test("a roster that swells between the plan and the apply: no further chunk is written, the night reports the stop", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    // Plan sees one new person; the apply's read of the same roster finds 80.
    installMlb({
      rosterAt: (teamId, nth) =>
        teamId === 900511 ? roster(...people(nth === 1 ? 1 : 80, 901000)) : {},
    });
    await night(t, { override: true });
    const made = (await players(t)).length;
    expect(made).toBeGreaterThan(11); // past the plan's 1 + the margin of 10
    expect(made).toBeLessThan(80); // but not the whole flood
    const s = await state(t);
    for (const pass of ["teams", "rosters", "people"]) {
      expect(s[pass].lastRun?.outcome).toBe("failed");
      expect(s[pass].lastSuccessStartedAt).toBeUndefined();
    }
    expect(s.rosters.lastRun?.error).toMatch(/Safety stop: .*players created \(limit 11\).*No further chunk/);
    expect(await failedScheduled(t)).toBe(1);
    expect((await state(t)).teams.leaseHeldUntil).toBeUndefined();
  });

  test("a roster that grows by no more than the margin goes through whole", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb({
      rosterAt: (teamId, nth) =>
        teamId === 900511 ? roster(...people(nth === 1 ? 1 : 11, 901000)) : {},
    });
    await night(t, { override: true });
    expect((await players(t)).length).toBe(11);
    expect((await state(t)).rosters.lastRun?.outcome).toBe("ok");
    expect(await failedScheduled(t)).toBe(0);
  });
});

describe("a run's detail (the ops read)", () => {
  test("keeps every counter and the failure messages, each cut to the error length, at most 25", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const extra: ApiTeam[] = [];
    const down: number[] = [];
    for (let i = 0; i < 30; i++) {
      extra.push(apiTeam(900530 + i, `Detail Town${i} Pennants`, "Pennants", 11));
      down.push(900530 + i);
    }
    installMlb({ teams: [...WORLD_TEAMS, ...extra], failRoster: down });
    await night(t, { override: true });
    const s = await state(t);
    const detail = s.rosters.lastRun?.detail;
    expect(detail?.failures).toHaveLength(25);
    expect(detail?.failures.every((m) => m.length <= 500 && /roster/.test(m))).toBe(true);
    // The summary line names the first three only; the counters are not in it.
    expect(s.rosters.lastRun?.error).toMatch(/^30 failure\(s\): /);
    expect(s.rosters.lastRun?.error).not.toMatch(/stintsAdded/);
    expect(Object.keys(detail?.counts ?? {})).toEqual(
      expect.arrayContaining(["fetched", "failedFetches", "playersCreated", "stintsAdded", "held", "rehabSkipped"]),
    );
    expect(detail?.counts.failedFetches).toBeGreaterThanOrEqual(30);
    expect(detail?.dryRun).toBeUndefined();
  });
});

describe("one-candidate holds are questions (P19)", () => {
  const identityRows = async (t: T) =>
    (await suggestions(t)).filter((r) => r.kind === "playerIdentity");

  test("two NB players hold the incoming id: idHeldTwice, both are the choices", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const a = await seedPlayer(t, w.sportId, "Corwin Ashgrove", { mlbamId: 900820 });
    const b = await seedPlayer(t, w.sportId, "Corwin Ashgrove Jr", { mlbamId: 900820 });
    installMlb({ rosters: { 900511: roster({ id: 900820, name: "Corwin Ashgrove" }) } });
    await night(t);
    const rows = await identityRows(t);
    expect(rows).toHaveLength(1);
    const [lo, hi] = [a, b].sort();
    expect(rows[0]).toMatchObject({
      kind: "playerIdentity",
      reason: "idHeldTwice",
      mlbamId: 900820,
      targetId: lo,
      otherPlayerIds: [hi],
      rosterTeamId: w.sparks,
    });
    expect((await players(t)).filter((p) => p.name.startsWith("Corwin"))).toHaveLength(2);
  });

  test("the name finds a player linked to another MLB person: holdsOtherId, nothing relinked", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const linked = await seedPlayer(t, w.sportId, "Thaddeus Wrenfield", { mlbamId: 900821 });
    installMlb({ rosters: { 900511: roster({ id: 900822, name: "Thaddeus Wrenfield" }) } });
    await night(t);
    const rows = await identityRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: "holdsOtherId", targetId: linked, mlbamId: 900822, otherPlayerIds: [] });
    expect((await get(t, linked))?.externalIds?.mlbamId).toBe(900821);
    expect(await playerBy(t, 900822)).toBeUndefined();
    // And the sweep that ends the night does not clear it: the reason still holds.
    expect(await suggestions(t)).toHaveLength(1);
  });

  const hockeySport = (t: T) =>
    t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Hockey",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      }),
    );

  test("an id held outside baseball: a holderOutsideSport row on the holder alone, nobody created, rerun quiet", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const hockey = await hockeySport(t);
    const holder = await seedPlayer(t, hockey, "Rutherford Oakhallow", { mlbamId: 900823 });
    installMlb({ rosters: { 900511: roster({ id: 900823, name: "Rutherford Oakhallow" }) } });
    await night(t);
    const rows = await identityRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "playerIdentity",
      reason: "holderOutsideSport",
      targetId: holder,
      mlbamId: 900823,
      otherPlayerIds: [],
      rosterTeamId: w.sparks,
    });
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId === 900823)).toHaveLength(1);
    // He is not moved, and the sweep that ends the night keeps the row (he is still outside baseball).
    expect(await get(t, holder)).toMatchObject({ sportId: hockey });
    // Counted as held, so the operator's numbers show him.
    expect((await state(t)).rosters.lastRun?.detail?.counts.held).toBeGreaterThanOrEqual(1);
    const before = await suggestions(t);
    installMlb({ rosters: { 900511: roster({ id: 900823, name: "Rutherford Oakhallow" }) } });
    await night(t);
    expect(await suggestions(t)).toEqual(before);
  });

  test("an id held by one player whose birth year contradicts MLB's: the existing playerBirthDate kind on him, with MLB's date", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const holder = await seedPlayer(t, w.sportId, "Percival Dunmore", { mlbamId: 900824, birthYear: 1980 });
    installMlb({ rosters: { 900511: roster({ id: 900824, name: "Percival Dunmore", born: "1990-05-05" }) } });
    await night(t);
    expect(await identityRows(t)).toEqual([]);
    const rows = (await suggestions(t)).filter((r) => r.kind === "playerBirthDate");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetId: holder, mlbBirthDate: "1990-05-05" });
    // Nobody is created or changed: the holder keeps his year and his id.
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId === 900824)).toHaveLength(1);
    expect(await get(t, holder)).toMatchObject({ birthYear: 1980, name: "Percival Dunmore" });
    expect((await state(t)).rosters.lastRun?.detail?.counts.held).toBeGreaterThanOrEqual(1);
  });

  test("an id held outside baseball by a player whose birth year contradicts MLB's raises both questions (G2)", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const hockey = await hockeySport(t);
    const holder = await seedPlayer(t, hockey, "Rutherford Oakhallow", { mlbamId: 900825, birthYear: 1980 });
    installMlb({ rosters: { 900511: roster({ id: 900825, name: "Rutherford Oakhallow", born: "1990-05-05" }) } });
    await night(t);
    const identity = await identityRows(t);
    expect(identity).toHaveLength(1);
    expect(identity[0]).toMatchObject({ reason: "holderOutsideSport", targetId: holder, mlbamId: 900825 });
    const dates = (await suggestions(t)).filter((r) => r.kind === "playerBirthDate");
    expect(dates).toHaveLength(1);
    expect(dates[0]).toMatchObject({ targetId: holder, mlbBirthDate: "1990-05-05" });
    expect(await get(t, holder)).toMatchObject({ sportId: hockey, birthYear: 1980 });
  });

  test("a birth year that agrees with MLB's, or MLB with no usable date, raises nothing on the holder", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedPlayer(t, w.sportId, "Percival Dunmore", { mlbamId: 900824, birthYear: 1990 });
    installMlb({ rosters: { 900511: roster({ id: 900824, name: "Percival Dunmore", born: "1990-05-05" }) } });
    await night(t);
    expect(await suggestions(t)).toEqual([]);
  });
});

describe("a rehab appearance creates no one (P23)", () => {
  test("a rehabber NB holds no row for is neither created nor adopted by name; one it holds by id is untouched", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const named = await seedPlayer(t, w.sportId, "Lysander Greywater");
    const held = await seedPlayer(t, w.sportId, "Octavia Pennywhistle", { mlbamId: 900831 });
    installMlb({
      rosters: {
        900511: roster(
          { id: 900830, name: "Fenwick Brightwater", code: "RA" },
          { id: 900832, name: "Lysander Greywater", code: "RA" },
          { id: 900831, name: "Octavia Pennywhistle", code: "RA" },
        ),
      },
    });
    await night(t);
    expect(await playerBy(t, 900830)).toBeUndefined();
    expect((await players(t)).filter((p) => p.name === "Fenwick Brightwater")).toEqual([]);
    expect((await get(t, named))?.externalIds).toBeUndefined();
    expect((await get(t, held))?.teamYears).toBeUndefined();
    expect((await state(t)).rosters.lastRun?.detail?.counts.rehabSkipped).toBeGreaterThanOrEqual(3);
    // The next night he is on the roster for real: he is created then.
    installMlb({ rosters: { 900511: roster({ id: 900830, name: "Fenwick Brightwater" }) } });
    await night(t);
    expect(await playerBy(t, 900830)).toMatchObject({ name: "Fenwick Brightwater" });
  });
});

describe("a parent MLB names but the response does not carry (P22)", () => {
  test("is no opinion: no parent suggestion, nothing filled; a team MLB names no parent for still asks", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // Sparks' parent is a club the response does not list; Foxes' record names none.
    installMlb({
      teams: [
        apiTeam(900501, "Harbor City Lanterns", "Lanterns", 1),
        apiTeam(900511, "Lakeside Sparks", "Sparks", 11, { parentOrgId: 900999 }),
        apiTeam(900512, "Millbrook Foxes", "Foxes", 11, { parentOrgId: 11 }),
        apiTeam(900513, "Cedar Falls Owls", "Owls", 11),
      ],
    });
    await night(t);
    const asks = (await suggestions(t)).filter((r) => r.kind === "teamParentClub");
    expect(asks.map((r) => r.targetId).sort()).toEqual([w.foxes].sort());
    expect(await get(t, w.sparks)).toMatchObject({ parentClubs: [{ parentTeamId: w.lanterns, fromYear: 2000 }] });
  });
});

describe("a new league seen in two classes (P25)", () => {
  test("gets a range for each class seen this season", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb({
      teams: [
        ...WORLD_TEAMS,
        apiTeam(900540, "Pine Ridge Cubs", "Cubs", 12, { league: { id: 900650, name: "Fixture Crossover League" }, parentOrgId: 900501 }),
        apiTeam(900541, "Dune Harbor Gulls", "Gulls", 11, { league: { id: 900650, name: "Fixture Crossover League" } }),
      ],
    });
    await night(t);
    const league = (await leagues(t)).find((l) => l.externalIds?.mlbamId === 900650);
    expect(league).toMatchObject({ name: "Fixture Crossover League", level: "minor" });
    expect(
      [...(league?.minorLeagueClasses ?? [])].map((c: { class: string }) => c.class).sort(),
    ).toEqual(["aa", "aaa"]);
    expect(league?.minorLeagueClasses?.every((c: { fromYear: number }) => c.fromYear === S)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Round-2 delta fixes
// ---------------------------------------------------------------------------

/** The widest object and the longest array anywhere in a value (Convex caps them at 1024 keys and 8192 entries). */
function widest(value: unknown): { keys: number; items: number } {
  let keys = 0;
  let items = 0;
  const walk = (x: unknown) => {
    if (Array.isArray(x)) {
      items = Math.max(items, x.length);
      x.forEach(walk);
    } else if (x !== null && typeof x === "object") {
      const own = Object.values(x as object);
      keys = Math.max(keys, own.length);
      own.forEach(walk);
    }
  };
  walk(value);
  return { keys, items };
}

describe("people on a night-wide shared target are counted as suggestions by the plan (D1)", () => {
  /** `n` NB players, each named on both clubs' rosters by a different MLB person. */
  async function sharedWorld(t: T, n: number) {
    const w = await seedWorld(t);
    const names = Array.from({ length: n }, (_, i) => `Fixture Shared${i} Surname${i}`);
    await t.run(async (ctx) => {
      for (const name of names) {
        await ctx.db.insert("players", {
          name,
          nameNormalized: normalizePlayerName(name),
          sportId: w.sportId,
          lastUpdated: 1_700_000_000_000,
        });
      }
    });
    return {
      w,
      mock: {
        rosters: {
          900511: roster(...names.map((name, i) => ({ id: 902000 + i, name }))),
          900512: roster(...names.map((name, i) => ({ id: 903000 + i, name }))),
        },
      },
    };
  }
  const identityOf = async (t: T) => (await suggestions(t)).filter((r) => r.kind === "playerIdentity");

  test("a two-club night with six shared targets runs to the end: twelve people are asked, nobody adopted", async () => {
    const t = convexTest(schema, modules);
    const { mock } = await sharedWorld(t, 6);
    installMlb(mock);
    await night(t);
    const s = await state(t);
    for (const pass of ["teams", "rosters", "people"]) expect(s[pass].lastRun?.outcome).toBe("ok");
    expect(await failedScheduled(t)).toBe(0);
    expect(await identityOf(t)).toHaveLength(12);
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId !== undefined)).toEqual([]);
    expect((await state(t)).teams.leaseHeldUntil).toBeUndefined();
  });

  test("a dry run reports them as suggestions and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { mock } = await sharedWorld(t, 6);
    installMlb(mock);
    await night(t, { dryRun: true });
    const s = await state(t);
    expect(s.rosters.lastRun?.detail?.counts.suggestionsRaised).toBe(12);
    expect(await suggestions(t)).toEqual([]);
  });

  test("the safety stop sees them: past its limit without the override, nothing is written", async () => {
    const t = convexTest(schema, modules);
    const { mock } = await sharedWorld(t, 151);
    installMlb(mock);
    await night(t, { override: false });
    const s = await state(t);
    expect(s.rosters.lastRun?.outcome).toBe("failed");
    expect(s.rosters.lastRun?.error).toMatch(/Safety stop: .*302 suggestions raised \(limit 300\)/);
    expect(await suggestions(t)).toEqual([]);
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId !== undefined)).toEqual([]);
  });
});

describe("swapped ids count toward the safety stop's suggestions limit (NEO-817)", () => {
  const COUNT = 301;
  const nameOf = (i: number) => `Fixture Swapped${i} Surname${i}`;

  test("a night whose questions plus swaps pass the limit writes nothing; the override applies every swap", { timeout: 60_000 }, async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    for (let i = 0; i < COUNT; i++) {
      await seedPlayer(t, w.sportId, nameOf(i), {
        mlbamId: 910000 + i,
        teamYears: [{ teamId: w.sparks, fromYear: S, toYear: S }],
      });
    }
    const mock = {
      rosters: { 900511: roster(...Array.from({ length: COUNT }, (_, i) => ({ id: 920000 + i, name: nameOf(i) }))) },
    };
    installMlb(mock);
    await night(t, { override: false });
    const s = await state(t);
    expect(s.rosters.lastRun?.outcome).toBe("failed");
    // Each swap is a question the night used to raise: the sum is judged against the one limit, and says so.
    expect(s.rosters.lastRun?.error).toMatch(/Safety stop: .*301 suggestions raised \(limit 300\)\. Suggestions count the ids swapped/);
    expect(await suggestions(t)).toEqual([]);
    const held = (await players(t)).map((p) => p.externalIds?.mlbamId);
    expect(held.filter((id) => id !== undefined && id >= 920000)).toEqual([]);
    expect(held.filter((id) => id !== undefined && id < 920000)).toHaveLength(COUNT);

    installMlb(mock);
    await night(t, { override: true });
    const after = (await players(t)).map((p) => p.externalIds?.mlbamId);
    expect(after.filter((id) => id !== undefined && id >= 920000)).toHaveLength(COUNT);
    expect(await suggestions(t)).toEqual([]);
    // The stored and shown counts keep the two apart: swaps are not suggestions.
    expect((await state(t)).rosters.lastRun?.detail?.counts).toMatchObject({ idsSwapped: COUNT, suggestionsRaised: 0 });
  });
});

describe("the plan's carry is bounded arrays (D2)", () => {
  test("more than 1024 newly linked players: the night applies whole and no step argument holds a wide object", { timeout: 60_000 }, async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const n = 1030;
    const names = Array.from({ length: n }, (_, i) => `Fixture Linked${i} Surname${i}`);
    await t.run(async (ctx) => {
      for (const name of names) {
        await ctx.db.insert("players", {
          name,
          nameNormalized: normalizePlayerName(name),
          sportId: w.sportId,
          lastUpdated: 1_700_000_000_000,
        });
      }
    });
    installMlb({ rosters: { 900511: roster(...names.map((name, i) => ({ id: 904000 + i, name }))) } });
    await night(t);
    const s = await state(t);
    expect(s.rosters.lastRun?.outcome).toBe("ok");
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId !== undefined)).toHaveLength(n);
    const steps = (await scheduled(t)).filter((f) => f.name.endsWith("mlbSync:step"));
    expect(steps.length).toBeGreaterThan(5);
    for (const f of steps) {
      const { keys, items } = widest(f.args);
      expect(keys).toBeLessThanOrEqual(1024);
      expect(items).toBeLessThanOrEqual(8192);
    }
    // The plan really did carry every pair (an array, not a record).
    const mostPairs = Math.max(
      ...steps.map((f) => ((f.args[0] as { carry: { targets?: unknown[] } }).carry.targets ?? []).length),
    );
    expect(mostPairs).toBe(n);
  });
});

describe("a plan past the carry cap fails closed (D2)", () => {
  const realCaps = { ...CARRY_CAPS };
  beforeEach(() => {
    CARRY_CAPS.targets = 30;
    CARRY_CAPS.planned = 30;
  });
  afterEach(() => Object.assign(CARRY_CAPS, realCaps));

  async function linkable(t: T, n: number, base: number) {
    const w = await seedWorld(t);
    const names = Array.from({ length: n }, (_, i) => `Fixture Capped${i} Surname${i}`);
    await t.run(async (ctx) => {
      for (const name of names) {
        await ctx.db.insert("players", {
          name,
          nameNormalized: normalizePlayerName(name),
          sportId: w.sportId,
          lastUpdated: 1_700_000_000_000,
        });
      }
    });
    return { 900511: roster(...names.map((name, i) => ({ id: base + i, name }))) };
  }

  test("more newly linked players than the cap: the plan records a failure and the night writes nothing", async () => {
    const t = convexTest(schema, modules);
    installMlb({ rosters: await linkable(t, 31, 910000) });
    await night(t, { override: true });
    const s = await state(t);
    for (const pass of ["teams", "rosters", "people"]) {
      expect(s[pass].lastRun?.outcome).toBe("failed");
      expect(s[pass].lastSuccessStartedAt).toBeUndefined();
    }
    expect(s.rosters.lastRun?.error).toMatch(/links more than 30 players/);
    expect(s.rosters.lastRun?.detail?.failures.join(" ")).toMatch(/more than one step can carry/);
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId !== undefined)).toEqual([]);
    expect(s.teams.leaseHeldUntil).toBeUndefined();
    // The only failed scheduled function is the final step's throw (Sentry hears of it).
    expect(await failedScheduled(t)).toBe(1);
  });

  test("exactly the cap goes through", async () => {
    const t = convexTest(schema, modules);
    installMlb({ rosters: await linkable(t, 30, 910000) });
    await night(t, { override: true });
    expect((await state(t)).rosters.lastRun?.outcome).toBe("ok");
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId !== undefined)).toHaveLength(30);
  });

  test("more new players than the planned cap: the same failure", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const names = Array.from({ length: 31 }, (_, i) => `Fixture Newcomer${i} Surname${i}`);
    installMlb({ rosters: { 900511: roster(...names.map((name, i) => ({ id: 911000 + i, name }))) } });
    await night(t, { override: true });
    const s = await state(t);
    expect(s.rosters.lastRun?.outcome).toBe("failed");
    expect(s.rosters.lastRun?.error).toMatch(/lists more than 30 new players/);
    expect(await players(t)).toEqual([]);
  });

  test("a dry run that hits the cap reports the failure and does not throw", async () => {
    const t = convexTest(schema, modules);
    installMlb({ rosters: await linkable(t, 31, 910000) });
    await night(t, { dryRun: true });
    expect((await state(t)).rosters.lastRun?.outcome).toBe("failed");
    expect(await failedScheduled(t)).toBe(0);
    expect(await suggestions(t)).toEqual([]);
  });
});

describe("the clubs, releases and rehab pairs a plan carries are capped too (NEO-677)", () => {
  const realCaps = { ...CARRY_CAPS };
  afterEach(() => Object.assign(CARRY_CAPS, realCaps));

  const failedClosed = async (t: T, message: RegExp) => {
    const s = await state(t);
    for (const pass of ["teams", "rosters", "people"]) {
      expect(s[pass].lastRun?.outcome).toBe("failed");
      expect(s[pass].lastSuccessStartedAt).toBeUndefined();
    }
    expect(s.rosters.lastRun?.error).toMatch(message);
    expect(s.rosters.lastRun?.detail?.failures.join(" ")).toMatch(/more than one step can carry/);
    expect(s.teams.leaseHeldUntil).toBeUndefined();
  };

  test("more clubs than the cap: the night records a failure and writes nothing", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    CARRY_CAPS.teams = 1;
    installMlb();
    await night(t, { override: true });
    await failedClosed(t, /lists more than 1 clubs/);
    expect(await players(t)).toEqual([]);
  });

  test("more releases than the cap: the same failure, and no stint is closed", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, "Ludovic Marchbanks", {
      mlbamId: 900810,
      teamYears: [{ teamId: w.sparks, fromYear: 2024 }],
    });
    CARRY_CAPS.releases = 1;
    installMlb({
      txns: [
        { id: 900811, person: 900810, to: 900511, type: "REL" },
        { id: 900812, person: 900813, to: 900511, type: "REL" },
      ],
    });
    await night(t, { override: true });
    await failedClosed(t, /more than 1 releases/);
    expect(stintsAt(await get(t, id), w.sparks)).toEqual([{ fromYear: 2024 }]);
  });

  test("more rehab pairs than the cap: the same failure", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    CARRY_CAPS.rehabPairs = 1;
    installMlb({
      txns: [
        { id: 900821, person: 900823, to: 900511, type: "ASG", desc: "assigned on a rehab assignment" },
        { id: 900822, person: 900824, to: 900511, type: "ASG", desc: "assigned on a rehab assignment" },
      ],
    });
    await night(t, { override: true });
    await failedClosed(t, /more than 1 rehab assignments/);
  });

  test("more new clubs than the cap: the plan stops before it keeps the list, nothing written (N1)", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    // A club NB does not hold yet, so the plan counts it as created.
    installMlb({
      teams: [...WORLD_TEAMS, apiTeam(900530, "Nowhere Brand Pennants", "Pennants", 11)],
    });
    // The clubs list's own check reads the cap first; every read after that (the
    // new-club tally) sees a cap of 0, so the first chunk's created id passes it.
    let reads = 0;
    Object.defineProperty(CARRY_CAPS, "teams", {
      configurable: true,
      enumerable: true,
      get: () => (++reads === 1 ? 100 : 0),
    });
    try {
      await night(t, { override: true });
    } finally {
      Object.defineProperty(CARRY_CAPS, "teams", {
        configurable: true,
        enumerable: true,
        writable: true,
        value: realCaps.teams,
      });
    }
    await failedClosed(t, /more than 0 new clubs/);
    expect(await players(t)).toEqual([]);
  });

  test("the plan's stop says nothing was written; an apply's stop only says it stopped (G3)", () => {
    const carryOf = (phase: Carry["phase"]): Carry => ({
      phase,
      seasons: {},
      teams: [],
      planned: [],
      skipRosters: false,
      counts: {} as Carry["counts"],
      failures: [],
    });
    const plan = carryOf("plan");
    haltPlan(plan, "MLB lists more than 1 releases in the window, more than one step can carry.");
    expect(plan.halted).toMatch(/Nothing was written\.$/);
    expect(plan.failures[0].message).toBe(plan.halted);

    const apply = carryOf("apply");
    haltPlan(apply, "MLB lists more than 1 releases in the window, more than one step can carry.");
    expect(apply.halted).not.toMatch(/Nothing was written/);
    expect(apply.halted).toMatch(/stopped here; what it had already written stays/);
    // The first stop stands.
    haltPlan(apply, "another");
    expect(apply.failures).toHaveLength(1);
  });

  test("exactly the cap goes through", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    CARRY_CAPS.rehabPairs = 2;
    CARRY_CAPS.releases = 2;
    installMlb({
      txns: [
        { id: 900821, person: 900823, to: 900511, type: "ASG", desc: "assigned on a rehab assignment" },
        { id: 900822, person: 900824, to: 900511, type: "ASG", desc: "assigned on a rehab assignment" },
        { id: 900825, person: 900826, to: 900511, type: "REL" },
        { id: 900827, person: 900828, to: 900511, type: "REL" },
      ],
    });
    await night(t, { override: true });
    expect((await state(t)).rosters.lastRun?.outcome).toBe("ok");
  });
});

describe("a parent MLB did not name clears nothing (F1)", () => {
  test("a pending parent-club suggestion survives a night whose response carries no usable parent", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // MLB listed no parent for Sparks earlier; NB still has one, so the question holds.
    await t.run(async (ctx) =>
      ctx.db.insert("mlbSyncSuggestions", {
        kind: "teamParentClub",
        targetId: w.sparks,
        season: S,
        updatedAt: 1_700_000_000_000,
      }),
    );
    installMlb({
      teams: [
        apiTeam(900501, "Harbor City Lanterns", "Lanterns", 1),
        apiTeam(900511, "Lakeside Sparks", "Sparks", 11, { parentOrgId: 900999 }),
        apiTeam(900512, "Millbrook Foxes", "Foxes", 11, { parentOrgId: 900501 }),
        apiTeam(900513, "Cedar Falls Owls", "Owls", 11, { parentOrgId: 900501 }),
      ],
    });
    await night(t);
    const asks = (await suggestions(t)).filter((r) => r.kind === "teamParentClub");
    expect(asks.map((r) => r.targetId)).toEqual([w.sparks]);
  });
});

// ---------------------------------------------------------------------------
// Round 6 (rehearsal rulings): rehab, identity, plan and apply, same-name clubs
// ---------------------------------------------------------------------------

const ASG_REHAB = "assigned on a rehab assignment";

describe("rehab: status RA is a reason to check, not a verdict (A)", () => {
  test("night 2: RA with an earlier option to the club is on the club: the stint is written", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedCursors(t, Date.now() - 3_600_000, ["teams", "rosters"]);
    const id = await seedPlayer(t, w.sportId, "Odalys Brightmoor", { mlbamId: 900901 });
    installMlb({
      rosters: { 900511: roster({ id: 900901, name: "Odalys Brightmoor", code: "RA" }) },
      txns: [],
      personTxns: () => [
        { id: 900911, person: 900901, to: 900511, type: "OPT", date: "2026-04-02" },
        { id: 900912, person: 900901, to: 900511, type: "ASG", desc: ASG_REHAB, date: "2026-07-01" },
      ],
    });
    await night(t);
    expect(stintsAt(await get(t, id), w.sparks)).toEqual([{ fromYear: S, toYear: S }]);
    expect((await state(t)).rosters.lastRun?.detail?.counts.rehabSkipped ?? 0).toBe(0);
  });

  test("night 2: RA whose season holds only rehab assignments to the club is still skipped", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedCursors(t, Date.now() - 3_600_000, ["teams", "rosters"]);
    const id = await seedPlayer(t, w.sportId, "Perpetua Quillhaven", { mlbamId: 900902 });
    installMlb({
      rosters: { 900511: roster({ id: 900902, name: "Perpetua Quillhaven", code: "RA" }) },
      // The window holds the rehab row too; the season's read is what decides.
      txns: [{ id: 900913, person: 900902, to: 900511, type: "ASG", desc: ASG_REHAB, date: new Date().toISOString().slice(0, 10) }],
      personTxns: () => [{ id: 900914, person: 900902, to: 900511, type: "ASG", desc: ASG_REHAB, date: "2026-07-01" }],
    });
    await night(t);
    expect((await get(t, id))?.teamYears).toBeUndefined();
    expect((await state(t)).rosters.lastRun?.detail?.counts.rehabSkipped).toBeGreaterThanOrEqual(1);
  });

  test("night 2: RA whose window says rehab-only but whose season has an option is not skipped", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedCursors(t, Date.now() - 3_600_000, ["teams", "rosters"]);
    const id = await seedPlayer(t, w.sportId, "Rosalind Thistledown", { mlbamId: 900903 });
    installMlb({
      rosters: { 900511: roster({ id: 900903, name: "Rosalind Thistledown", code: "RA" }) },
      txns: [{ id: 900915, person: 900903, to: 900511, type: "ASG", desc: ASG_REHAB, date: new Date().toISOString().slice(0, 10) }],
      personTxns: () => [{ id: 900916, person: 900903, to: 900511, type: "OPT", date: "2026-04-02" }],
    });
    await night(t);
    expect(stintsAt(await get(t, id), w.sparks)).toEqual([{ fromYear: S, toYear: S }]);
  });

  test("the first night (no cursor): RA with an option in the season gets the stint; RA with only rehab rows does not", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const optioned = await seedPlayer(t, w.sportId, "Sorrel Wintergreen", { mlbamId: 900904 });
    const rehabber = await seedPlayer(t, w.sportId, "Tobias Underwood", { mlbamId: 900905 });
    const txns: Tx[] = [
      { id: 900917, person: 900904, to: 900511, type: "OPT", date: "2026-04-02" },
      { id: 900918, person: 900904, to: 900511, type: "ASG", desc: ASG_REHAB, date: "2026-07-01" },
      { id: 900919, person: 900905, to: 900511, type: "ASG", desc: ASG_REHAB, date: "2026-07-01" },
    ];
    installMlb({
      rosters: {
        900511: roster(
          { id: 900904, name: "Sorrel Wintergreen", code: "RA" },
          { id: 900905, name: "Tobias Underwood", code: "RA" },
        ),
      },
      txns,
      personTxns: (pid) => txns.filter((x) => x.person === pid),
    });
    await night(t);
    expect(stintsAt(await get(t, optioned), w.sparks)).toEqual([{ fromYear: S, toYear: S }]);
    expect((await get(t, rehabber))?.teamYears).toBeUndefined();
  });
});

describe("the per-person rehab read starts at the earliest season start (B)", () => {
  test("a rehab dated before the host sport's season began is read", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedCursors(t, Date.now() - 3_600_000, ["teams", "rosters"]);
    const id = await seedPlayer(t, w.sportId, "Ulrika Dunmore", { mlbamId: 900906 });
    const api = installMlb({
      rosters: { 900511: roster({ id: 900906, name: "Ulrika Dunmore", code: "A" }) },
      txns: [],
      personTxns: () => [{ id: 900920, person: 900906, to: 900511, type: "ASG", desc: ASG_REHAB, date: "2026-03-26" }],
    });
    await night(t);
    // Sport 1 opens 2026-03-25; the host sport (11) opens 2026-03-27.
    expect(api.personUrls.length).toBeGreaterThan(0);
    for (const url of api.personUrls) expect(url.searchParams.get("startDate")).toBe("2026-03-25");
    // The 03-26 rehab is inside that read, so he is a rehabber and gets no stint.
    expect((await get(t, id))?.teamYears).toBeUndefined();
  });
});

describe("no season start is known (fail closed)", () => {
  test("night 2: an RA person stays skipped when the season cannot be read; a person on the active roster is unaffected", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedCursors(t, Date.now() - 3_600_000, ["teams", "rosters"]);
    const ra = await seedPlayer(t, w.sportId, "Ottoline Fairweather", { mlbamId: 900930 });
    const active = await seedPlayer(t, w.sportId, "Peregrine Ashdown", { mlbamId: 900931 });
    const api = installMlb({
      seasonsWithoutStart: true,
      rosters: {
        900511: roster(
          { id: 900930, name: "Ottoline Fairweather", code: "RA" },
          { id: 900931, name: "Peregrine Ashdown", code: "A" },
        ),
      },
      txns: [],
      personTxns: () => [],
    });
    await night(t);
    // No person read was possible, and the RA person got no stint.
    expect(api.personUrls).toEqual([]);
    expect((await get(t, ra))?.teamYears).toBeUndefined();
    expect((await state(t)).rosters.lastRun?.detail?.counts.rehabSkipped).toBeGreaterThanOrEqual(1);
    expect(stintsAt(await get(t, active), w.sparks)).toEqual([{ fromYear: S, toYear: S }]);
  });
});

describe("an MLB person with an open identity question is left alone (D, R2)", () => {
  const identityRows = async (t: T) =>
    (await suggestions(t)).filter((r) => r.kind === "playerIdentity");

  test("night 2 with the competing player gone from the name match: nobody is created, adopted or given a stint; the question stays; the rerun is quiet", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const a = await seedPlayer(t, w.sportId, "Marlowe Kettering");
    const b = await seedPlayer(t, w.sportId, "Marlowe Kettering");
    installMlb({ rosters: { 900511: roster({ id: 900930, name: "Marlowe Kettering", born: "1990-05-05" }) } });
    await night(t);
    const [first] = await identityRows(t);
    expect(first).toMatchObject({ reason: "nameTie", mlbamId: 900930 });
    expect(await playerBy(t, 900930)).toBeUndefined();

    // One of the two leaves the near-name search: alone, the other would now be
    // adopted (or, with none, a new player made). The open question forbids both.
    await t.run(async (ctx) =>
      ctx.db.patch(b, { name: "Someone Entirely Else", nameNormalized: normalizePlayerName("Someone Entirely Else") }),
    );
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    expect(await playerBy(t, 900930)).toBeUndefined();
    expect((await get(t, a))?.externalIds).toBeUndefined();
    expect((await get(t, a))?.teamYears).toBeUndefined();
    expect((await players(t)).filter((p) => p.name === "Marlowe Kettering")).toHaveLength(1);
    const c = (await state(t)).rosters.lastRun?.detail?.counts ?? {};
    expect([c.playersCreated, c.stintsAdded, c.birthDatesFilled, c.suggestionsRaised]).toEqual([0, 0, 0, 0]);
    // A third night is as quiet.
    await night(t);
    expect(await snapshot(t)).toEqual(before);
  });

  test("an answered question (dismissed) lets the next night read the person as usual", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedPlayer(t, w.sportId, "Nolan Fairbrook");
    await seedPlayer(t, w.sportId, "Nolan Fairbrook");
    installMlb({ rosters: { 900511: roster({ id: 900931, name: "Nolan Fairbrook" }) } });
    await night(t);
    const [row] = await identityRows(t);
    await admin(t).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: row._id });
    expect(await identityRows(t)).toEqual([]);
    await night(t);
    // Not left alone any more: the same tie is asked again (nobody is guessed).
    expect(await identityRows(t)).toHaveLength(1);
  });

  test("a holder outside baseball with an open question gets no birth date from the people feed", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const hockey = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Hockey",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      }),
    );
    void w;
    const holder = await seedPlayer(t, hockey, "Quentin Ashdown", { mlbamId: 900932 });
    installMlb({
      rosters: { 900511: roster({ id: 900932, name: "Quentin Ashdown" }) },
      people: [{ id: 900932, fullName: "Quentin Ashdown", birthDate: "1991-02-03" }],
    });
    await night(t);
    expect(await identityRows(t)).toHaveLength(1);
    await night(t);
    expect((await get(t, holder))?.birthDate).toBeUndefined();
    expect(await identityRows(t)).toHaveLength(1);
  });
});

describe("the plan counts what the apply does (E)", () => {
  /** The counters the two phases must agree on. */
  const KEYS = [
    "playersCreated",
    "teamsCreated",
    "leaguesCreated",
    "stintsAdded",
    "stintsExtended",
    "birthDatesFilled",
    "rehabSkipped",
    "held",
    "suggestionsRaised",
  ];
  const pick = (c: Record<string, number> | undefined) =>
    Object.fromEntries(KEYS.map((k) => [k, c?.[k] ?? 0]));

  async function fixture(t: T) {
    const w = await seedWorld(t);
    // A man adopted on his first club and found by his id on the second.
    await seedPlayer(t, w.sportId, "Isolde Hartwell");
    // A twin: two people of one name met in a night, nobody on file.
    // A near-name tie: two NB players of one name, one incoming person, on two clubs.
    await seedPlayer(t, w.sportId, "Marlowe Kettering");
    await seedPlayer(t, w.sportId, "Marlowe Kettering");
    installMlb({
      rosters: {
        900511: roster(
          { id: 900764, name: "Isolde Hartwell", born: "1988-08-08" },
          { id: 900770, name: "Twain Brightwater", born: "1995-01-01" },
          { id: 900930, name: "Marlowe Kettering", born: "1990-05-05" },
        ),
        900512: roster(
          { id: 900764, name: "Isolde Hartwell", born: "1988-08-08" },
          { id: 900771, name: "Twain Brightwater", born: "1996-02-02" },
          { id: 900930, name: "Marlowe Kettering", born: "1990-05-05" },
        ),
      },
    });
    return w;
  }

  test("a dry run's counts equal the apply's, and the real night stores both", async () => {
    const t = convexTest(schema, modules);
    await fixture(t);
    await night(t, { dryRun: true });
    const dry = (await state(t)).rosters.lastRun?.detail;
    expect(dry?.dryRun).toBe(true);
    const planned = pick(dry?.counts);
    // Sanity: the fixture exercises what it is named for.
    expect(planned.playersCreated).toBe(2);
    expect(planned.birthDatesFilled).toBe(1);
    expect(planned.suggestionsRaised).toBe(1);

    await night(t);
    const real = (await state(t)).rosters.lastRun?.detail;
    expect(pick(real?.counts)).toEqual(planned);
    // The plan phase's counts ride beside the apply's on a real night.
    expect(pick(real?.planCounts)).toEqual(planned);
    expect(real?.dryRun).toBeUndefined();
    const players1 = (await players(t)).filter((p) => p.name === "Twain Brightwater");
    expect(players1).toHaveLength(2);
  });

  test("a new club the teams step would not create has no roster counted", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // NB has a club of this name that already carries another MLB id: the loader
    // holds the new club, so the apply phase has no club to read a roster of.
    await seedTeam(t, w.sportId, {
      location: "Ironbridge",
      name: "Kestrels",
      years: { from: 1990 },
      mlbamId: 900999,
      leagueId: w.mlb,
    });
    const teamsApi = [
      ...WORLD_TEAMS,
      apiTeam(900540, "Ironbridge Kestrels", "Kestrels", 11),
    ];
    installMlb({
      teams: teamsApi,
      rosters: { 900540: roster({ id: 900940, name: "Fenwick Almsbury" }) },
    });
    await night(t, { dryRun: true });
    const dry = (await state(t)).rosters.lastRun?.detail?.counts;
    expect(dry?.playersCreated ?? 0).toBe(0);
    await night(t);
    expect(await playerBy(t, 900940)).toBeUndefined();
    expect(pick((await state(t)).rosters.lastRun?.detail?.counts)).toEqual(pick(dry));
  });
});

describe("same-name clubs in two leagues are told apart by league (F, R1a)", () => {
  async function twoLeagues(t: T) {
    const w = await seedWorld(t);
    const [one, two] = await t.run(async (ctx) => {
      const mk = (name: string, mlbamId: number) =>
        ctx.db.insert("leagues", {
          name,
          nameNormalized: name.toLowerCase(),
          sportId: w.sportId,
          level: "independent",
          externalIds: { mlbamId },
          lastUpdated: 1_700_000_000_000,
        });
      return [await mk("Fixture League One", 900611), await mk("Fixture League Two", 900612)];
    });
    const inOne = await seedTeam(t, w.sportId, { location: "Ironbridge", name: "Kestrels", leagueId: one });
    const inTwo = await seedTeam(t, w.sportId, { location: "Ironbridge", name: "Kestrels", leagueId: two });
    return { w, inOne, inTwo };
  }
  const kestrels = (leagueId: number, leagueName: string) =>
    apiTeam(900541, "Ironbridge Kestrels", "Kestrels", 11, { league: { id: leagueId, name: leagueName } });

  test("exactly one of them is in MLB's league: it is the row, linked", async () => {
    const t = convexTest(schema, modules);
    const { inOne, inTwo } = await twoLeagues(t);
    installMlb({
      teams: [...WORLD_TEAMS, kestrels(900612, "Fixture League Two")],
      rosters: { 900541: roster({ id: 900941, name: "Gwendolyn Pellam" }) },
    });
    await night(t);
    expect((await get(t, inTwo))?.externalIds?.mlbamId).toBe(900541);
    expect((await get(t, inOne))?.externalIds).toBeUndefined();
    expect((await teams(t)).filter((x) => x.name === "Kestrels")).toHaveLength(2);
    // Its roster ran that night.
    expect(stintsAt(await playerBy(t, 900941), inTwo)).toEqual([{ fromYear: S, toYear: S }]);
    expect((await state(t)).teams.lastRun?.detail?.counts.teamsLinked).toBe(1);
  });

  test("MLB's league is neither of them: nothing is guessed", async () => {
    const t = convexTest(schema, modules);
    const { inOne, inTwo } = await twoLeagues(t);
    installMlb({ teams: [...WORLD_TEAMS, kestrels(900613, "Fixture League Three")] });
    await night(t);
    expect((await get(t, inOne))?.externalIds).toBeUndefined();
    expect((await get(t, inTwo))?.externalIds).toBeUndefined();
  });
});

describe("a club whose years ended before the season is extended (G, R1b)", () => {
  test("same name, no other row covers the season: its years open, it is counted, its roster syncs that night; the rerun is quiet", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => ctx.db.patch(w.sparks, { yearsActive: { from: 2000, to: 2019 } }));
    installMlb({ rosters: { 900511: roster({ id: 900950, name: "Hildegard Marchbanks" }) } });
    await night(t, { dryRun: true });
    expect((await get(t, w.sparks))?.yearsActive).toEqual({ from: 2000, to: 2019 });
    expect((await state(t)).teams.lastRun?.detail?.counts.teamsExtended).toBe(1);
    await night(t);
    expect((await get(t, w.sparks))?.yearsActive).toEqual({ from: 2000 });
    const s = await state(t);
    expect(s.teams.lastRun?.detail?.counts.teamsExtended).toBe(1);
    expect(stintsAt(await playerBy(t, 950 + 900000), w.sparks)).toEqual([{ fromYear: S, toYear: S }]);
    expect((await suggestions(t)).filter((r) => r.kind === "teamName")).toEqual([]);
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    expect((await state(t)).teams.lastRun?.detail?.counts.teamsExtended ?? 0).toBe(0);
  });

  test("a different name is still the teamName suggestion; the years are untouched", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) =>
      ctx.db.patch(w.sparks, {
        name: "Cinders",
        location: "Lakeside",
        nameNormalized: normalizeTeamName("Lakeside Cinders"),
        yearsActive: { from: 2000, to: 2019 },
      }),
    );
    installMlb();
    await night(t);
    expect((await get(t, w.sparks))?.yearsActive).toEqual({ from: 2000, to: 2019 });
    const rows = (await suggestions(t)).filter((r) => r.kind === "teamName");
    expect(rows).toHaveLength(1);
    expect(rows[0].targetId).toBe(w.sparks);
    expect((await state(t)).teams.lastRun?.detail?.counts.teamsExtended ?? 0).toBe(0);
  });

  test("another row of the id covers the season: no extension, the live row is asked about", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => ctx.db.patch(w.sparks, { yearsActive: { from: 2000, to: 2019 } }));
    const live = await seedTeam(t, w.sportId, { name: "Embers", years: { from: 2020 }, mlbamId: 900511 });
    installMlb();
    await night(t);
    expect((await get(t, w.sparks))?.yearsActive).toEqual({ from: 2000, to: 2019 });
    expect((await get(t, live))?.yearsActive).toEqual({ from: 2020 });
    expect((await state(t)).teams.lastRun?.detail?.counts.teamsExtended ?? 0).toBe(0);
    expect((await suggestions(t)).filter((r) => r.kind === "teamName").map((r) => r.targetId)).toEqual([live]);
  });
});

describe("a name link is tested against the teams NB holds (NEO-701)", () => {
  const identityRows = async (t: T) =>
    (await suggestions(t)).filter((r) => r.kind === "playerIdentity");
  const born = "1990-04-02";

  test("Jose Alvarez: two same-year players that both fit MLB's career stay a nameTie, nothing linked or created", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const a = await seedPlayer(t, w.sportId, "Jose Alvarez", {
      birthYear: 1990,
      teamYears: [{ teamId: w.lanterns, fromYear: 2015, toYear: 2016 }],
    });
    const b = await seedPlayer(t, w.sportId, "Jose Alvarez", {
      birthYear: 1990,
      teamYears: [{ teamId: w.lanterns, fromYear: 2019, toYear: 2020 }],
    });
    const mlb = installMlb({
      rosters: { 900511: roster({ id: 900840, name: "Jose Alvarez", born }) },
      careers: { 900840: [900501] },
    });
    await night(t);
    const rows = await identityRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: "nameTie", mlbamId: 900840 });
    expect([a, b]).toContain((rows[0] as { targetId: Id<"players"> }).targetId);
    expect(await playerBy(t, 900840)).toBeUndefined();
    expect((await players(t)).filter((p) => p.name === "Jose Alvarez")).toHaveLength(2);
    expect(mlb.careerUrls.length).toBeGreaterThan(0);
  });

  test("two same-year players are settled by the one whose teams fit", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const mine = await seedPlayer(t, w.sportId, "Jose Alvarez", {
      birthYear: 1990,
      teamYears: [{ teamId: w.lanterns }],
    });
    await seedPlayer(t, w.sportId, "Jose Alvarez", {
      birthYear: 1990,
      teamYears: [{ teamId: w.owls }],
    });
    installMlb({
      rosters: { 900511: roster({ id: 900840, name: "Jose Alvarez", born }) },
      careers: { 900840: [900501] },
    });
    await night(t);
    expect((await playerBy(t, 900840))?._id).toBe(mine);
    expect(await identityRows(t)).toEqual([]);
    expect((await players(t)).filter((p) => p.name === "Jose Alvarez")).toHaveLength(2);
  });

  test("no candidate has a stint in MLB's world: no career is read, and he links as before", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const school = await seedTeam(t, w.sportId, { name: "Wolverines", leagueId: undefined });
    const mine = await seedPlayer(t, w.sportId, "Jose Alvarez", {
      birthYear: 1990,
      teamYears: [{ teamId: school }],
    });
    const mlb = installMlb({
      rosters: { 900511: roster({ id: 900840, name: "Jose Alvarez", born }) },
    });
    await night(t);
    expect(mlb.careerUrls).toEqual([]);
    expect(mlb.calls.filter((c) => c === "/people")).toEqual([]);
    expect((await playerBy(t, 900840))?._id).toBe(mine);
  });

  test("a failed career read: no write, no question, the failure is recorded, the rest of the roster lands", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const other = await seedPlayer(t, w.sportId, "Jose Alvarez", {
      birthYear: 1990,
      teamYears: [{ teamId: w.lanterns }],
    });
    const mlb = installMlb({
      rosters: {
        900511: roster(
          { id: 900840, name: "Jose Alvarez", born },
          { id: 900841, name: "Newcomer Fieldstone", born: "1999-01-01" },
        ),
      },
      failCareers: true,
    });
    await night(t);
    expect(mlb.careerUrls.length).toBeGreaterThan(0);
    expect(await playerBy(t, 900840)).toBeUndefined();
    expect((await get(t, other))?.externalIds).toBeUndefined();
    expect(await identityRows(t)).toEqual([]);
    expect((await players(t)).filter((p) => p.name === "Jose Alvarez")).toHaveLength(1);
    expect(await playerBy(t, 900841)).toBeDefined();
    const s = await state(t);
    expect(s.rosters.lastRun?.outcome).not.toBe("ok");
    expect(s.rosters.lastRun?.counts.failedFetches).toBeGreaterThan(0);
    expect((s.rosters.lastRun?.detail?.failures ?? []).length).toBeGreaterThan(0);
  });
});

describe("the career-read gate (NEO-701)", () => {
  test("lists a person only when an adoptable same-name candidate has a stint in MLB's world", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const school = await seedTeam(t, w.sportId, { name: "Wolverines" });
    const gate = (rows: Array<{ personId: number; fullName: string; birthDate?: string }>) =>
      t.query(internal.mlbSyncWrites.careerReadsNeeded, { rows });

    // 1: an adoptable candidate with a major-league stint.
    await seedPlayer(t, w.sportId, "Ada Gated", { birthYear: 1990, teamYears: [{ teamId: w.lanterns }] });
    // 2: only a college stint, so nothing to test.
    await seedPlayer(t, w.sportId, "Bo Gated", { birthYear: 1990, teamYears: [{ teamId: school }] });
    // 3: the one candidate is linked to another MLB person.
    await seedPlayer(t, w.sportId, "Cy Gated", { mlbamId: 33, teamYears: [{ teamId: w.lanterns }] });
    // 4: the one candidate is born in another year.
    await seedPlayer(t, w.sportId, "Di Gated", { birthYear: 1985, teamYears: [{ teamId: w.lanterns }] });
    // 5: an undated candidate with an affiliate stint (a parent club counts).
    await seedPlayer(t, w.sportId, "Ed Gated", { teamYears: [{ teamId: w.sparks }] });
    // 6: NB already holds his MLB id.
    await seedPlayer(t, w.sportId, "Flo Gated", { mlbamId: 6, birthYear: 1990, teamYears: [{ teamId: w.lanterns }] });

    const born = "1990-01-01";
    const out = await gate([
      { personId: 1, fullName: "Ada Gated", birthDate: born },
      { personId: 2, fullName: "Bo Gated", birthDate: born },
      { personId: 3, fullName: "Cy Gated", birthDate: born },
      { personId: 4, fullName: "Di Gated", birthDate: born },
      { personId: 5, fullName: "Ed Gated", birthDate: born },
      { personId: 6, fullName: "Flo Gated", birthDate: born },
      { personId: 7, fullName: "Nobody Atall", birthDate: born },
    ]);
    expect(out.sort((a, b) => a - b)).toEqual([1, 5]);
  });

  test("over its read budget the gate stops reading and lists every person still to come", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const school = await seedTeam(t, w.sportId, { name: "Wolverines" });
    // Would not be listed if read: a college stint is no stint in MLB's world.
    await seedPlayer(t, w.sportId, "Bo Gated", { birthYear: 1990, teamYears: [{ teamId: school }] });
    const letters = (n: number) =>
      String.fromCharCode(97 + Math.floor(n / 26) % 26) + String.fromCharCode(97 + (n % 26));
    const born = "1990-01-01";
    const COUNT = 300;
    const rows = Array.from({ length: COUNT }, (_, i) => ({
      personId: 1000 + i,
      fullName: `Pat Nobody${letters(i)}`,
      birthDate: born,
    }));
    rows[COUNT - 1] = { personId: 1000 + COUNT - 1, fullName: "Bo Gated", birthDate: born };
    const out = (await t.query(internal.mlbSyncWrites.careerReadsNeeded, { rows })).sort(
      (a, b) => a - b,
    );
    // The first rows were read and need nothing; once the budget is spent every
    // later row is listed, Bo Gated included though a read would have cleared him.
    expect(out.length).toBeGreaterThan(0);
    expect(out.length).toBeLessThan(COUNT);
    const first = out[0] - 1000;
    expect(first).toBeGreaterThan(0);
    expect(out).toEqual(Array.from({ length: COUNT - first }, (_, i) => 1000 + first + i));
    expect(out).toContain(1000 + COUNT - 1);
  });

  test("a person with an open identity question is not listed", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedPlayer(t, w.sportId, "Gil Asked", { teamYears: [{ teamId: w.lanterns }] });
    await seedPlayer(t, w.sportId, "Gil Asked", { teamYears: [{ teamId: w.lanterns }] });
    installMlb({
      rosters: { 900511: roster({ id: 900850, name: "Gil Asked" }) },
      careers: { 900850: [900501] },
    });
    await night(t);
    expect(await playerBy(t, 900850)).toBeUndefined();
    expect((await suggestions(t)).filter((r) => r.kind === "playerIdentity")).toHaveLength(1);
    const out = await t.query(internal.mlbSyncWrites.careerReadsNeeded, {
      rows: [{ personId: 900850, fullName: "Gil Asked" }],
    });
    expect(out).toEqual([]);
  });
});
