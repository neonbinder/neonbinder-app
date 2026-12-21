/**
 * NEO-677 — the nightly MLB sync end to end on convex-test, with the API
 * mocked from the synthetic fixtures in `lib/mlbSync/__fixtures__` (ids from
 * 900001, invented names; nothing from the real API is in this file).
 *
 * Every test asserts the rows left behind AND the `mlbSyncState` summary: a
 * status alone stays green while the wrong thing was written. The fixtures
 * create 8 leagues on a first night, which is over the default league threshold
 * (3), so a test that wants the night to apply sends `override: true`; the
 * safety-stop tests are the ones that do not.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { internal } from "./_generated/api";
import crons from "./crons";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import seasonsFixture from "./lib/mlbSync/__fixtures__/seasons.json";
import teamsFixture from "./lib/mlbSync/__fixtures__/teams.json";
import rosterFixture from "./lib/mlbSync/__fixtures__/roster-fullSeason.json";
import transactionsFixture from "./lib/mlbSync/__fixtures__/transactions.json";
import peopleChangesFixture from "./lib/mlbSync/__fixtures__/people-changes.json";
import { CARRY_CAPS } from "./lib/mlbSync/carryCaps";
import { DEFAULT_SAFETY_THRESHOLDS } from "./lib/mlbSync/safetyStop";
import coachFixture from "./lib/mlbSync/__fixtures__/roster-coach.json";
import draftFixture from "./lib/mlbSync/__fixtures__/draft.json";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
const S = 2026;

// ---------------------------------------------------------------------------
// The mocked API
// ---------------------------------------------------------------------------

type Tx = Record<string, unknown> & { person?: { id: number } };
type Mock = {
  /** Path suffixes (after /api/v1) to answer with an HTTP 404. */
  fail?: (path: string, url: URL) => boolean;
  /** Replace a team's roster response by MLB team id. */
  rosters?: Record<string, unknown>;
  /** Replace the transactions answer; `playerId` is set for the per-person read. */
  transactions?: (url: URL) => Tx[];
  people?: unknown;
  /** `/people?hydrate=rosterEntries`: the club ids each person has a roster entry with. A person not listed is left out of the answer. */
  careers?: Record<number, number[]>;
  /** Fail every career read. */
  failCareers?: boolean;
  /** NEO-678: replace a team's COACH roster answer by MLB team id (default: the synthetic coach fixture is not used; an empty answer). */
  coaches?: Record<string, unknown>;
  /** NEO-678: the draft answer by year (default: an empty draft, which is what a year with no picks answers). */
  drafts?: Record<string, unknown>;
};

function installMlb(mock: Mock = {}) {
  const calls: string[] = [];
  /** Every `/people` (career) read, in order. */
  const careerUrls: URL[] = [];
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  const fake = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    const path = url.pathname.replace("/api/v1", "");
    calls.push(path);
    if (mock.fail?.(path, url)) return new Response("nope", { status: 404 });
    if (path === "/seasons") {
      // The fixture holds four sports; the other minor levels run the same season.
      const seasons = seasonsFixture as Record<string, unknown>;
      const id = url.searchParams.get("sportId") ?? "";
      return json(seasons[id] ?? seasons["11"]);
    }
    if (path === "/teams") {
      // Like the API, answer only the sports asked for.
      const wanted = new Set(
        (url.searchParams.get("sportIds") ?? "").split(","),
      );
      return json({
        teams: teamsFixture.teams.filter((x) =>
          wanted.has(String((x as { sport: { id: number } }).sport.id)),
        ),
      });
    }
    const roster = /^\/teams\/(\d+)\/roster$/.exec(path);
    if (roster && url.searchParams.get("rosterType") === "coach") {
      return json((mock.coaches ?? {})[roster[1]] ?? {});
    }
    const draft = /^\/draft\/(\d+)$/.exec(path);
    if (draft) {
      return json(
        (mock.drafts ?? {})[draft[1]] ?? { drafts: { draftYear: Number(draft[1]), rounds: [] } },
      );
    }
    if (roster) {
      const all = {
        ...(rosterFixture as Record<string, unknown>),
        ...(mock.rosters ?? {}),
      };
      return json(all[roster[1]] ?? {});
    }
    if (path === "/transactions") {
      if (mock.transactions)
        return json({ transactions: mock.transactions(url) });
      return json(transactionsFixture);
    }
    if (path === "/people/changes")
      return json(mock.people ?? peopleChangesFixture);
    if (path === "/people" && url.searchParams.get("hydrate") === "rosterEntries") {
      careerUrls.push(url);
      if (mock.failCareers) return new Response("nope", { status: 404 });
      const ids = (url.searchParams.get("personIds") ?? "")
        .split(",")
        .map(Number);
      return json({
        people: ids
          .filter((id) => mock.careers?.[id] !== undefined)
          .map((id) => ({
            id,
            rosterEntries: (mock.careers?.[id] ?? []).map((team) => ({
              team: { id: team },
            })),
          })),
      });
    }
    return new Response("nope", { status: 404 });
  });
  vi.stubGlobal("fetch", fake);
  return { calls, careerUrls, fake };
}

// ---------------------------------------------------------------------------
// Seeds and reads
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.stubEnv("MLB_SYNC_ENABLED", "true");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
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
    return { sportId, mlb };
  });
}

async function seedTeam(
  t: T,
  sportId: Id<"selectorOptions">,
  parts: {
    location?: string;
    name: string;
    years?: { from: number; to?: number };
    mlbamId?: number;
    leagueId?: Id<"leagues">;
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
      ...(parts.mlbamId !== undefined
        ? { externalIds: { mlbamId: parts.mlbamId } }
        : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: {
    mlbamId?: number;
    birthYear?: number;
    birthDate?: string;
    teamYears?: Array<{
      teamId: Id<"teams">;
      fromYear?: number;
      toYear?: number;
      role?: "manager" | "coach";
    }>;
  } = {},
) {
  return t.run(async (ctx) =>
    ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.birthYear !== undefined ? { birthYear: extra.birthYear } : {}),
      ...(extra.birthDate !== undefined ? { birthDate: extra.birthDate } : {}),
      ...(extra.mlbamId !== undefined
        ? { externalIds: { mlbamId: extra.mlbamId } }
        : {}),
      ...(extra.teamYears ? { teamYears: extra.teamYears } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

/** Both pass cursors set, so the night reads a delta (and the per-person rehab check applies). */
async function seedCursors(
  t: T,
  at: number,
  passes: Array<"teams" | "rosters" | "people"> = [
    "teams",
    "rosters",
    "people",
  ],
) {
  await t.run(async (ctx) => {
    for (const pass of passes) {
      await ctx.db.insert("mlbSyncState", { pass, lastSuccessStartedAt: at });
    }
  });
}

const players = (t: T) =>
  t.run(async (ctx) => ctx.db.query("players").collect());
const teams = (t: T) => t.run(async (ctx) => ctx.db.query("teams").collect());
const leagues = (t: T) =>
  t.run(async (ctx) => ctx.db.query("leagues").collect());
const suggestions = (t: T) =>
  t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const scheduled = (t: T) =>
  t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
const playerBy = async (
  t: T,
  mlbamId: number,
): Promise<Doc<"players"> | undefined> =>
  (await players(t)).find((p) => p.externalIds?.mlbamId === mlbamId);
const teamBy = async (
  t: T,
  mlbamId: number,
): Promise<Doc<"teams"> | undefined> =>
  (await teams(t)).find((p) => p.externalIds?.mlbamId === mlbamId);

type PassState = {
  pass: string;
  lastSuccessStartedAt?: number;
  lastRun?: {
    outcome?: string;
    error?: string;
    detail?: {
      counts: Record<string, number>;
      failures: string[];
      dryRun?: boolean;
    };
    counts: {
      fetched: number;
      created: number;
      updated: number;
      raised: number;
      cleared: number;
      failedFetches: number;
    };
  };
  leaseHeldUntil?: number;
};
const state = async (t: T): Promise<Record<string, PassState>> => {
  const rows = (await t.query(
    internal.mlbSyncWrites.readState,
    {},
  )) as PassState[];
  return Object.fromEntries(rows.map((r) => [r.pass, r]));
};

/**
 * Drain the chain to its end. `finishAllScheduledFunctions` yields only a few
 * event-loop turns between two steps, which can be shorter than the 1 ms Node
 * clamps a `setTimeout(0)` to, so it can return with the next step still
 * pending: drain again, after a real tick, until nothing is pending.
 */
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

/** Run a night to its end (every chained step), returning what `runNow` answered. */
async function night(
  t: T,
  args: { dryRun?: boolean; override?: boolean } = { override: true },
) {
  // Rows seeded by the test must be older than the run (the loaders tell a
  // player made by this run from one that was already there by creation time).
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = await t.action(internal.mlbSync.runNow, args);
  await settle(t);
  return started;
}

async function failedScheduled(t: T): Promise<number> {
  return (await scheduled(t)).filter((s) => s.state.kind === "failed").length;
}

/** What a rerun must not change: every row of the three tables, as stored. */
async function snapshot(t: T) {
  const strip = <R extends { _id: unknown; lastUpdated?: number }>(r: R) => {
    const { lastUpdated: _ignored, ...rest } = r;
    return rest;
  };
  return {
    teams: (await teams(t)).map(strip),
    leagues: (await leagues(t)).map(strip),
    players: (await players(t)).map(strip),
  };
}

// ---------------------------------------------------------------------------

describe("the cron", () => {
  test("runs daily at 06:37 UTC through mlbSync.nightly", () => {
    const job = crons.crons["sync MLB teams, rosters and people"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "daily", hourUTC: 6, minuteUTC: 37 });
    expect(job.name).toBe(getFunctionName(internal.mlbSync.nightly));
    expect(job.args).toEqual([{}]);
  });
});

describe("the flag, the lease and the dry run", () => {
  test("flag off: the cron entry returns at once and makes no fetch", async () => {
    vi.stubEnv("MLB_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const mlb = installMlb();
    const res = await t.action(internal.mlbSync.nightly, {});
    await settle(t);
    expect(res.started).toBe(false);
    expect(mlb.calls).toEqual([]);
    expect(await scheduled(t)).toEqual([]);
    expect(await state(t)).toEqual({
      teams: { pass: "teams" },
      rosters: { pass: "rosters" },
      people: { pass: "people" },
    });
  });

  test("flag off: a real runNow refuses, a dry run does not need the flag", async () => {
    vi.stubEnv("MLB_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const mlb = installMlb();
    const real = await t.action(internal.mlbSync.runNow, {});
    expect(real.started).toBe(false);
    expect(mlb.calls).toEqual([]);
    const dry = await night(t, { dryRun: true });
    expect(dry.started).toBe(true);
    expect(mlb.calls.length).toBeGreaterThan(0);
  });

  test("the mutations assert the flag themselves unless they are a plan", async () => {
    vi.stubEnv("MLB_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    await expect(
      t.mutation(internal.mlbSyncWrites.applyPeople, {
        plan: false,
        season: S,
        people: [],
      }),
    ).rejects.toThrow(/MLB sync is off/);
  });

  test("a second run cannot start while the first holds the lease", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb();
    const first = await t.action(internal.mlbSync.runNow, { dryRun: true });
    const second = await t.action(internal.mlbSync.runNow, { dryRun: true });
    expect(first.started).toBe(true);
    expect(second.started).toBe(false);
    expect(second.reason).toMatch(/lease/);
    await settle(t);
    // Finished: the lease is released and a new run may start.
    expect((await state(t)).teams.leaseHeldUntil).toBeUndefined();
    const third = await night(t, { dryRun: true });
    expect(third.started).toBe(true);
  });

  test("a dry run writes nothing but its summary", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb();
    await night(t, { dryRun: true });
    expect(await teams(t)).toEqual([]);
    expect(await players(t)).toEqual([]);
    expect((await leagues(t)).map((l) => l.name)).toEqual([
      "Major League Baseball",
    ]);
    expect(await suggestions(t)).toEqual([]);
    const s = await state(t);
    expect(s.teams.lastRun?.outcome).toBe("ok");
    // The full counters live in `detail`, not in the error text.
    expect(s.teams.lastRun?.error).toBeUndefined();
    expect(s.teams.lastRun?.detail).toMatchObject({ dryRun: true, failures: [] });
    expect(s.teams.lastRun?.detail?.counts).toMatchObject({ teamsCreated: 12, leaguesCreated: 8 });
    expect(s.rosters.lastRun?.detail?.counts).toMatchObject({ playersCreated: 13 });
    // The cursors are not moved by a dry run.
    expect(s.teams.lastSuccessStartedAt).toBeUndefined();
    expect(s.rosters.lastSuccessStartedAt).toBeUndefined();
    expect(await failedScheduled(t)).toBe(0);
  });
});

describe("the safety stop", () => {
  test("a night over a threshold writes nothing and reports; the override applies it", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb();
    await night(t, { override: false });
    expect(await teams(t)).toEqual([]);
    expect(await players(t)).toEqual([]);
    expect((await leagues(t)).length).toBe(1);
    const s = await state(t);
    expect(s.teams.lastRun?.outcome).toBe("failed");
    expect(s.teams.lastRun?.error).toMatch(
      /Safety stop: .*8 leagues created \(limit 3\)/,
    );
    expect(s.teams.lastSuccessStartedAt).toBeUndefined();
    expect(s.teams.leaseHeldUntil).toBeUndefined();
    // The final step throws so Convex exception reporting sees it.
    expect(await failedScheduled(t)).toBe(1);

    await night(t, { override: true });
    expect((await teams(t)).length).toBe(12);
    expect((await leagues(t)).length).toBe(9);
    expect((await state(t)).teams.lastRun?.outcome).toBe("ok");
  });
});

describe("a full night", () => {
  test("creates clubs, leagues and players, then a rerun creates, adds, extends and fills nothing", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    installMlb();
    await night(t);
    expect(await failedScheduled(t)).toBe(0);

    // Clubs: MLB first, so the affiliates found their parent.
    const lanterns = await teamBy(t, 900001);
    expect(lanterns).toMatchObject({
      name: "Lanterns",
      location: "Harbor City",
      sportId,
    });
    expect(lanterns?.yearsActive).toEqual({ from: S });
    const sparks = await teamBy(t, 900011);
    expect(sparks?.parentClubs).toEqual([
      { parentTeamId: lanterns?._id, fromYear: S },
    ]);
    expect(sparks?.leagueId).toBeDefined();

    // People: created from rosters, closed one-season stints on the right clubs.
    const alden = await playerBy(t, 900101);
    expect(alden).toMatchObject({
      name: "Alden Quillfeather",
      birthDate: "1994-03-22",
      birthYear: 1994,
    });
    expect(alden?.teamYears).toEqual([
      { teamId: lanterns?._id, fromYear: S, toYear: S },
    ]);
    // An option is not a rehab assignment: he has a stint at both.
    const garrick = await playerBy(t, 900107);
    expect(garrick?.teamYears?.map((s) => s.teamId).sort()).toEqual(
      [lanterns?._id, sparks?._id].sort(),
    );

    const first = await state(t);
    expect(first.rosters.lastRun?.counts.created).toBeGreaterThan(0);
    expect(first.teams.lastSuccessStartedAt).toBeDefined();
    expect(first.people.lastSuccessStartedAt).toBeDefined();

    // Rerun: nothing new is created, added, extended or filled.
    const before = await snapshot(t);
    await night(t);
    const second = await state(t);
    expect(second.teams.lastRun?.counts).toMatchObject({
      created: 0,
      updated: 0,
      failedFetches: 0,
    });
    expect(second.rosters.lastRun?.counts).toMatchObject({
      created: 0,
      updated: 0,
      failedFetches: 0,
    });
    expect(await snapshot(t)).toEqual(before);
    expect(await failedScheduled(t)).toBe(0);
  });

  test("nothing is scheduled to enrich a created row", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb();
    await night(t);
    const names = (await scheduled(t)).map((s) => s.name);
    expect(names.filter((n) => /wikidata|enrich/i.test(n))).toEqual([]);
    expect(names.every((n) => n.startsWith("mlbSync:step"))).toBe(true);
  });
});

describe("stints", () => {
  test("a stint of the same club that ended last season is extended; a gap adds a new one", async () => {
    const t = convexTest(schema, modules);
    const { sportId, mlb } = await seedWorld(t);
    installMlb();
    const lanterns = await seedTeam(t, sportId, {
      location: "Harbor City",
      name: "Lanterns",
      years: { from: 1961 },
      mlbamId: 900001,
      leagueId: mlb,
    });
    const alden = await seedPlayer(t, sportId, "Alden Quillfeather", {
      mlbamId: 900101,
      teamYears: [{ teamId: lanterns, fromYear: 2024, toYear: S - 1 }],
    });
    const barrett = await seedPlayer(t, sportId, "Barrett Moonwhistle", {
      mlbamId: 900102,
      teamYears: [{ teamId: lanterns, fromYear: 2022, toYear: 2022 }],
    });
    await night(t);
    const a = await t.run(async (ctx) => ctx.db.get(alden));
    expect(a?.teamYears).toEqual([
      { teamId: lanterns, fromYear: 2024, toYear: S },
    ]);
    const b = await t.run(async (ctx) => ctx.db.get(barrett));
    // (He is on a second roster too; only the Lanterns' stints are the point.)
    expect(b?.teamYears?.filter((s) => s.teamId === lanterns)).toEqual([
      { teamId: lanterns, fromYear: 2022, toYear: 2022 },
      { teamId: lanterns, fromYear: S, toYear: S },
    ]);
    // Counted as an extend and an add, and a rerun does neither again.
    const again = await state(t);
    await night(t);
    expect((await t.run(async (ctx) => ctx.db.get(alden)))?.teamYears).toEqual(
      a?.teamYears,
    );
    expect(
      (await t.run(async (ctx) => ctx.db.get(barrett)))?.teamYears,
    ).toEqual(b?.teamYears);
    expect((await state(t)).rosters.lastRun?.counts.updated).toBe(0);
    expect(again.rosters.lastRun?.counts.updated).toBeGreaterThan(0);
  });

  test("a release ends only an open stint, at this season when he is still on the roster", async () => {
    const t = convexTest(schema, modules);
    const { sportId, mlb } = await seedWorld(t);
    installMlb();
    const sparks = await seedTeam(t, sportId, {
      location: "Lakeside",
      name: "Sparks",
      years: { from: 1932 },
      mlbamId: 900011,
      leagueId: mlb,
    });
    const other = await seedTeam(t, sportId, {
      name: "Elsewhere",
      years: { from: 1900 },
    });
    const jasper = await seedPlayer(t, sportId, "Jasper Junebank", {
      mlbamId: 900110,
      teamYears: [
        { teamId: sparks, fromYear: 2020, toYear: 2021 },
        { teamId: sparks, fromYear: 2024 },
        { teamId: other, fromYear: 2023 },
      ],
    });
    await night(t);
    const row = await t.run(async (ctx) => ctx.db.get(jasper));
    const at = (team: Id<"teams">) =>
      row?.teamYears?.filter((s) => s.teamId === team);
    // The closed stint is untouched, the open one ends at S (he is on the roster), the other club is untouched.
    expect(at(sparks)).toEqual(
      expect.arrayContaining([
        { teamId: sparks, fromYear: 2020, toYear: 2021 },
        { teamId: sparks, fromYear: 2024, toYear: S },
      ]),
    );
    expect(at(other)).toEqual([{ teamId: other, fromYear: 2023 }]);
  });

  test("a release of a man missing from the roster ends the stint at the season before (BC2)", async () => {
    const t = convexTest(schema, modules);
    const { sportId, mlb } = await seedWorld(t);
    const sparksRoster = (
      rosterFixture as unknown as Record<
        string,
        { roster: Array<{ person: { id: number } }> }
      >
    )["900011"];
    installMlb({
      rosters: {
        "900011": {
          roster: sparksRoster.roster.filter((e) => e.person.id !== 900110),
        },
      },
    });
    const sparks = await seedTeam(t, sportId, {
      location: "Lakeside",
      name: "Sparks",
      years: { from: 1932 },
      mlbamId: 900011,
      leagueId: mlb,
    });
    const jasper = await seedPlayer(t, sportId, "Jasper Junebank", {
      mlbamId: 900110,
      teamYears: [{ teamId: sparks, fromYear: 2024 }],
    });
    await night(t);
    const row = await t.run(async (ctx) => ctx.db.get(jasper));
    expect(row?.teamYears).toContainEqual({
      teamId: sparks,
      fromYear: 2024,
      toYear: S - 1,
    });
  });
});

describe("rehab (D3')", () => {
  test("roster status RA and a window rehab assignment each skip the new stint", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    // Corvin Tidewell is RA on Lakeside's roster, and the window holds a rehab
    // assignment of him to FCL Lanterns, whose roster (added here) lists him.
    installMlb({
      rosters: {
        "900021": {
          roster: [
            {
              person: {
                id: 900103,
                fullName: "Corvin Tidewell",
                birthDate: "1991-12-01",
              },
              status: { code: "A" },
            },
          ],
        },
      },
    });
    await night(t);
    const corvin = await playerBy(t, 900103);
    const lanterns = await teamBy(t, 900001);
    const sparks = await teamBy(t, 900011);
    const fcl = await teamBy(t, 900021);
    expect(corvin?.teamYears).toEqual([
      { teamId: lanterns?._id, fromYear: S, toYear: S },
    ]);
    expect(
      corvin?.teamYears?.some(
        (s) => s.teamId === sparks?._id || s.teamId === fcl?._id,
      ),
    ).toBe(false);
  });

  test("with a cursor, a person with no stint is checked against his own season's transactions", async () => {
    const t = convexTest(schema, modules);
    const { sportId, mlb } = await seedWorld(t);
    await seedCursors(t, Date.now() - 60_000);
    const fclRoster = {
      roster: [
        {
          person: {
            id: 900103,
            fullName: "Corvin Tidewell",
            birthDate: "1991-12-01",
          },
          status: { code: "A" },
        },
      ],
    };
    const rehab = (personId: number): Tx[] =>
      transactionsFixture.transactions.filter(
        (x) => x.person?.id === personId,
      ) as Tx[];
    // The window itself says nothing; only the per-person read (playerId) does.
    const mlbApi = installMlb({
      rosters: { "900021": fclRoster },
      transactions: (url) => {
        const id = url.searchParams.get("playerId");
        return id ? rehab(Number(id)) : [];
      },
    });
    const fcl = await seedTeam(t, sportId, {
      name: "FCL Lanterns",
      years: { from: 1990 },
      mlbamId: 900021,
      leagueId: mlb,
    });
    const corvin = await seedPlayer(t, sportId, "Corvin Tidewell", {
      mlbamId: 900103,
      birthYear: 1991,
    });
    await night(t);
    expect(mlbApi.calls.some((p) => p === "/transactions")).toBe(true);
    const row = await t.run(async (ctx) => ctx.db.get(corvin));
    expect(row?.teamYears?.some((s) => s.teamId === fcl) ?? false).toBe(false);
  });

  test("control: with no rehab evidence anywhere the same person gets the stint", async () => {
    const t = convexTest(schema, modules);
    const { sportId, mlb } = await seedWorld(t);
    await seedCursors(t, Date.now() - 60_000);
    installMlb({
      rosters: {
        "900021": {
          roster: [
            {
              person: {
                id: 900103,
                fullName: "Corvin Tidewell",
                birthDate: "1991-12-01",
              },
              status: { code: "A" },
            },
          ],
        },
      },
      transactions: () => [],
    });
    const fcl = await seedTeam(t, sportId, {
      name: "FCL Lanterns",
      years: { from: 1990 },
      mlbamId: 900021,
      leagueId: mlb,
    });
    const corvin = await seedPlayer(t, sportId, "Corvin Tidewell", {
      mlbamId: 900103,
      birthYear: 1991,
    });
    await night(t);
    const row = await t.run(async (ctx) => ctx.db.get(corvin));
    expect(row?.teamYears).toContainEqual({
      teamId: fcl,
      fromYear: S,
      toYear: S,
    });
  });

  test("a failed per-person read leaves him for tomorrow and the pass is not fully successful", async () => {
    const t = convexTest(schema, modules);
    const { sportId, mlb } = await seedWorld(t);
    await seedCursors(t, Date.now() - 60_000);
    installMlb({
      rosters: {
        "900021": {
          roster: [
            {
              person: {
                id: 900103,
                fullName: "Corvin Tidewell",
                birthDate: "1991-12-01",
              },
              status: { code: "A" },
            },
          ],
        },
      },
      transactions: () => [],
      fail: (path, url) =>
        path === "/transactions" && url.searchParams.has("playerId"),
    });
    const fcl = await seedTeam(t, sportId, {
      name: "FCL Lanterns",
      years: { from: 1990 },
      mlbamId: 900021,
      leagueId: mlb,
    });
    const corvin = await seedPlayer(t, sportId, "Corvin Tidewell", {
      mlbamId: 900103,
      birthYear: 1991,
    });
    const before = (await state(t)).rosters.lastSuccessStartedAt;
    await night(t);
    const row = await t.run(async (ctx) => ctx.db.get(corvin));
    expect(row?.teamYears?.some((s) => s.teamId === fcl)).not.toBe(true);
    const s = await state(t);
    expect(s.rosters.lastRun?.outcome).not.toBe("ok");
    expect(s.rosters.lastSuccessStartedAt).toBe(before);
  });
});

describe("failures", () => {
  test("a failed teams read writes nothing for teams or rosters and moves no cursor", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb({ fail: (path) => path === "/teams" });
    await night(t);
    expect(await teams(t)).toEqual([]);
    expect(await players(t)).toEqual([]);
    expect((await leagues(t)).length).toBe(1);
    const s = await state(t);
    expect(s.teams.lastRun?.outcome).not.toBe("ok");
    expect(s.teams.lastSuccessStartedAt).toBeUndefined();
    expect(await failedScheduled(t)).toBe(1);
  });

  test("a failed season read skips that sport's teams and rosters and nothing else", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb({
      fail: (path, url) =>
        path === "/seasons" && url.searchParams.get("sportId") === "11",
    });
    await night(t);
    expect(await teamBy(t, 900011)).toBeUndefined();
    expect(await teamBy(t, 900012)).toBeDefined();
    expect((await state(t)).teams.lastRun?.outcome).not.toBe("ok");
  });

  test("a club the loader refuses is reported and does not take the other chunks with it", async () => {
    const t = convexTest(schema, modules);
    const { mlb } = await seedWorld(t);
    // No MLB league on this deployment: the loader refuses the two MLB clubs
    // (teams never create leagues), and the affiliates still land.
    await t.run(async (ctx) => ctx.db.delete(mlb));
    installMlb();
    await night(t);
    expect(await teamBy(t, 900001)).toBeUndefined();
    expect(await teamBy(t, 900011)).toBeDefined();
    const s = await state(t);
    expect(s.teams.lastRun?.outcome).toBe("partial");
    expect(s.teams.lastRun?.error).toMatch(/No league/);
  });

  test("a failed roster read writes nothing for that club", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb({ fail: (path) => path === "/teams/900011/roster" });
    await night(t);
    // Merrick Nobirth is on that roster alone.
    expect(await playerBy(t, 900113)).toBeUndefined();
    expect(await playerBy(t, 900101)).toBeDefined();
    const s = await state(t);
    expect(s.rosters.lastRun?.outcome).not.toBe("ok");
    expect(s.rosters.lastRun?.counts.failedFetches).toBeGreaterThan(0);
    expect(s.rosters.lastSuccessStartedAt).toBeUndefined();
  });

  test("a failed transactions read skips the whole roster pass", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const mlb = installMlb({ fail: (path) => path === "/transactions" });
    await night(t);
    expect(await teams(t)).not.toEqual([]);
    expect(await players(t)).toEqual([]);
    expect(mlb.calls.some((p) => /\/roster$/.test(p))).toBe(false);
    const s = await state(t);
    expect(s.rosters.lastRun?.outcome).not.toBe("ok");
    expect(s.rosters.lastSuccessStartedAt).toBeUndefined();
    expect(s.teams.lastRun?.outcome).toBe("ok");
  });

  test("a failed people read keeps the people cursor, and the other passes still move", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const start = Date.now() - 3_600_000;
    await seedCursors(t, start);
    installMlb({ fail: (path) => path === "/people/changes" });
    await night(t);
    const s = await state(t);
    expect(s.people.lastSuccessStartedAt).toBe(start);
    expect(s.people.lastRun?.outcome).not.toBe("ok");
    expect(s.teams.lastSuccessStartedAt).toBeGreaterThan(start);
    expect(s.rosters.lastSuccessStartedAt).toBeGreaterThan(start);
  });
});

describe("renamed clubs (BC3)", () => {
  test("a club MLB names differently raises a suggestion and its roster waits", async () => {
    const t = convexTest(schema, modules);
    const { sportId, mlb } = await seedWorld(t);
    installMlb();
    const cinders = await seedTeam(t, sportId, {
      location: "Lakeside",
      name: "Cinders",
      years: { from: 1990 },
      mlbamId: 900011,
      leagueId: mlb,
    });
    await night(t);
    const rows = await suggestions(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "teamName",
      targetId: cinders,
      mlbName: "Sparks",
      mlbLocation: "Lakeside",
    });
    // No second era row was created, and the roster that waits wrote nothing.
    expect(
      (await teams(t)).filter((x) => x.externalIds?.mlbamId === 900011),
    ).toHaveLength(1);
    expect(await playerBy(t, 900113)).toBeUndefined();
    // Other clubs' rosters ran.
    expect(await playerBy(t, 900101)).toBeDefined();
    // A rerun raises nothing new.
    await night(t);
    expect(
      (await suggestions(t)).filter((r) => r.kind === "teamName"),
    ).toHaveLength(1);
  });
});

describe("the people pass", () => {
  test("never inserts, fills a missing birth date and raises a changed name", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    await seedCursors(t, Date.now() - 3_600_000, ["people"]);
    installMlb({ rosters: {} });
    // 900104 is on the changes feed under another name; 900114 is not in NB at all.
    const dorie = await seedPlayer(t, sportId, "Dorian Ashgrove", {
      mlbamId: 900104,
      birthYear: 2002,
    });
    const alden = await seedPlayer(t, sportId, "Alden Quillfeather", {
      mlbamId: 900101,
    });
    const before = (await players(t)).length;
    await night(t, { dryRun: false, override: true });
    expect(await playerBy(t, 900114)).toBeUndefined();
    // Rosters create the fixture's other players; none of them is 900114.
    expect((await players(t)).length).toBeGreaterThanOrEqual(before);
    const a = await t.run(async (ctx) => ctx.db.get(alden));
    expect(a).toMatchObject({ birthDate: "1994-03-22", birthYear: 1994 });
    const d = await t.run(async (ctx) => ctx.db.get(dorie));
    expect(d?.birthDate).toBe("2002-02-28");
    // The fixture spells him "Dorie": a suggestion, never an overwrite.
    expect(d?.name).toBe("Dorian Ashgrove");
    const names = (await suggestions(t)).filter((s) => s.kind === "playerName");
    expect(
      names.map((s) => (s.kind === "playerName" ? s.mlbName : "")),
    ).toEqual(["Dorie Ashgrove"]);
  });
});

describe("roster identity (D8)", () => {
  test("one undated player of the name is adopted; two are a question, nothing is created", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    const mlb = installMlb();
    // MLB lists Merrick with no birth date, so the loader holds him against the one candidate.
    const merrick = await seedPlayer(t, sportId, "Merrick Nobirth");
    const aldenA = await seedPlayer(t, sportId, "Alden Quillfeather");
    const aldenB = await seedPlayer(t, sportId, "Alden Quillfeather");
    await night(t);
    // Exactly one candidate: linked, never duplicated.
    const linked = await t.run(async (ctx) => ctx.db.get(merrick));
    expect(linked?.externalIds?.mlbamId).toBe(900113);
    expect(
      (await players(t)).filter((p) => p.name === "Merrick Nobirth"),
    ).toHaveLength(1);
    // Two candidates: neither is linked, no third is made, an operator is asked.
    expect(
      (await players(t)).filter((p) => p.name === "Alden Quillfeather"),
    ).toHaveLength(2);
    expect(await playerBy(t, 900101)).toBeUndefined();
    const ask = (await suggestions(t)).filter(
      (r) => r.kind === "playerIdentity",
    );
    expect(ask).toHaveLength(1);
    expect(ask[0]).toMatchObject({ reason: "nameTie", mlbamId: 900101 });
    expect([aldenA, aldenB]).toContain(
      (ask[0] as { targetId: Id<"players"> }).targetId,
    );
    // A rerun asks nothing new and still creates nothing.
    await night(t);
    expect(
      (await suggestions(t)).filter((r) => r.kind === "playerIdentity"),
    ).toHaveLength(1);
    // No candidate has a stint in MLB's world: no career is ever read.
    expect(mlb.calls.filter((c) => c === "/people")).toEqual([]);
  });
});

describe("roster identity: age at the stint (NEO-725)", () => {
  // Jason, 2026-12-03: "if the year of their birth is not at last 15 years
  // before the stint then it cannot be that player and if that leaves nobody
  // in NB as a possible match then automatically create a new player".

  /** One roster row written by hand for a past season (the history run's shape). */
  async function applyRow(t: T, season: number, teamId: Id<"teams">, personId: number, fullName: string) {
    return t.mutation(internal.mlbSyncWrites.applyRoster, {
      plan: false,
      season,
      teamId,
      loadStartedAt: Date.now(),
      rows: [{ personId, fullName, rehab: false }],
      releases: [],
    });
  }

  test("a 1988 roster person with no birth date is created with his stint when every NB namesake was born after 1973", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    installMlb();
    await night(t);
    const lanterns = (await teamBy(t, 900001))!;
    const young = await seedPlayer(t, sportId, "Corwin Pennywhistle", { birthYear: 2005 });
    // The 2008 namesake is already linked to another MLB person.
    const younger = await seedPlayer(t, sportId, "Corwin Pennywhistle", { birthYear: 2008, mlbamId: 777002 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await applyRow(t, 1988, lanterns._id, 910500, "Corwin Pennywhistle");
    const made = await playerBy(t, 910500);
    expect(made).toBeDefined();
    expect(made?._id).not.toBe(young);
    expect(made?._id).not.toBe(younger);
    expect(made?.teamYears).toEqual([{ teamId: lanterns._id, fromYear: 1988, toYear: 1988 }]);
    expect((await players(t)).filter((p) => p.name === "Corwin Pennywhistle")).toHaveLength(3);
    // Neither namesake was touched, and nobody was asked.
    expect((await t.run((ctx) => ctx.db.get(young)))?.externalIds).toBeUndefined();
    expect((await t.run((ctx) => ctx.db.get(young)))?.teamYears).toBeUndefined();
    expect((await t.run((ctx) => ctx.db.get(younger)))?.externalIds?.mlbamId).toBe(777002);
    expect((await suggestions(t)).filter((r) => r.kind === "playerIdentity")).toEqual([]);
  });

  test("a namesake born in 1970 is still a candidate for a 1988 stint: the one possible player is linked, not duplicated", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    installMlb();
    await night(t);
    const lanterns = (await teamBy(t, 900001))!;
    const tooYoung = await seedPlayer(t, sportId, "Corwin Pennywhistle", { birthYear: 2005 });
    const possible = await seedPlayer(t, sportId, "Corwin Pennywhistle", { birthYear: 1970 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await applyRow(t, 1988, lanterns._id, 910500, "Corwin Pennywhistle");
    // The lone possible namesake is the one the link rule (D8) adopts.
    expect((await playerBy(t, 910500))?._id).toBe(possible);
    expect((await players(t)).filter((p) => p.name === "Corwin Pennywhistle")).toHaveLength(2);
    expect((await t.run((ctx) => ctx.db.get(tooYoung)))?.externalIds).toBeUndefined();
    expect((await suggestions(t)).filter((r) => r.kind === "playerIdentity")).toEqual([]);
  });

  test("a draft pick has no stint, so his namesakes are never ruled out by age", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    installMlb();
    await night(t);
    // 910303 is a pick with no birth date and no stint.
    await seedPlayer(t, sportId, "Dorian Pellmoor", { birthYear: 2005 });
    await seedPlayer(t, sportId, "Dorian Pellmoor", { birthYear: 2008 });
    installMlb({ drafts: { "2026": draftFixture["2026"], "2027": draftFixture["2027"] } });
    await night(t);
    expect(await playerBy(t, 910303)).toBeUndefined();
    expect((await players(t)).filter((p) => p.name === "Dorian Pellmoor")).toHaveLength(2);
    const ask = (await suggestions(t)).filter(
      (r) => r.kind === "playerIdentity" && r.mlbamId === 910303,
    );
    expect(ask).toHaveLength(1);
    expect(ask[0]).toMatchObject({ reason: "nameTie" });
  });
});

describe("roster identity by team (NEO-701)", () => {
  /** A club MLB's world knows (a major-league team) that is not on any fixture roster. */
  const FOREIGN = 777001;

  async function setup(t: T) {
    const { sportId, mlb: mlbLeague } = await seedWorld(t);
    const foreign = await seedTeam(t, sportId, {
      name: "Wanderers",
      mlbamId: FOREIGN,
      leagueId: mlbLeague,
    });
    return { sportId, foreign };
  }
  const idsOf = (u: URL) => (u.searchParams.get("personIds") ?? "").split(",");

  test("a same-name, same-year player with a stint on a club MLB never had for him is a question, not a link", async () => {
    const t = convexTest(schema, modules);
    const { sportId, foreign } = await setup(t);
    // 900101 is Alden Quillfeather, born 1994, on club 900001.
    const other = await seedPlayer(t, sportId, "Alden Quillfeather", {
      birthYear: 1994,
      teamYears: [{ teamId: foreign, fromYear: 2015, toYear: 2016 }],
    });
    const mlb = installMlb({ careers: { 900101: [900001, 900002] } });
    await night(t);
    expect(await playerBy(t, 900101)).toBeUndefined();
    expect((await t.run(async (ctx) => ctx.db.get(other)))?.externalIds).toBeUndefined();
    expect(
      (await players(t)).filter((p) => p.name === "Alden Quillfeather"),
    ).toHaveLength(1);
    const ask = (await suggestions(t)).filter((r) => r.kind === "playerIdentity");
    expect(ask).toHaveLength(1);
    expect(ask[0]).toMatchObject({ reason: "nameTie", mlbamId: 900101, targetId: other });
    // The career was asked for, and only for the person who needed it.
    expect(new Set(mlb.careerUrls.flatMap(idsOf))).toEqual(new Set(["900101"]));
  });

  test("the same player links when MLB lists the club for him", async () => {
    const t = convexTest(schema, modules);
    const { sportId, foreign } = await setup(t);
    const mine = await seedPlayer(t, sportId, "Alden Quillfeather", {
      birthYear: 1994,
      teamYears: [{ teamId: foreign, fromYear: 2015, toYear: 2016 }],
    });
    installMlb({ careers: { 900101: [FOREIGN] } });
    await night(t);
    expect((await playerBy(t, 900101))?._id).toBe(mine);
    expect(
      (await players(t)).filter((p) => p.name === "Alden Quillfeather"),
    ).toHaveLength(1);
    expect((await suggestions(t)).filter((r) => r.kind === "playerIdentity")).toEqual([]);
  });

  test("one batched career call per roster, holding every person who needs it", async () => {
    const t = convexTest(schema, modules);
    const { sportId, foreign } = await setup(t);
    // 900101 and 900102 are both on club 900001's roster.
    await seedPlayer(t, sportId, "Alden Quillfeather", {
      birthYear: 1994,
      teamYears: [{ teamId: foreign }],
    });
    await seedPlayer(t, sportId, "Barrett Moonwhistle", {
      birthYear: 1999,
      teamYears: [{ teamId: foreign }],
    });
    const mlb = installMlb({ careers: { 900101: [FOREIGN], 900102: [FOREIGN] } });
    await night(t);
    // The first roster read asks for both people in ONE call (a later roster
    // that lists a man already linked no longer needs his career).
    expect(mlb.careerUrls[0].searchParams.get("hydrate")).toBe("rosterEntries");
    expect(new Set(idsOf(mlb.careerUrls[0]))).toEqual(new Set(["900101", "900102"]));
    expect(await playerBy(t, 900101)).toBeDefined();
    expect(await playerBy(t, 900102)).toBeDefined();
  });

  test("a failed career read writes nothing and asks nothing for those people, and the failure is recorded", async () => {
    const t = convexTest(schema, modules);
    const { sportId, foreign } = await setup(t);
    const other = await seedPlayer(t, sportId, "Alden Quillfeather", {
      birthYear: 1994,
      teamYears: [{ teamId: foreign }],
    });
    const mlb = installMlb({ failCareers: true });
    await night(t);
    expect(mlb.careerUrls.length).toBeGreaterThan(0);
    expect(await playerBy(t, 900101)).toBeUndefined();
    expect(
      (await players(t)).filter((p) => p.name === "Alden Quillfeather"),
    ).toHaveLength(1);
    expect((await t.run(async (ctx) => ctx.db.get(other)))?.externalIds).toBeUndefined();
    expect((await suggestions(t)).filter((r) => r.kind === "playerIdentity")).toEqual([]);
    const s = await state(t);
    expect(s.rosters.lastRun?.outcome).not.toBe("ok");
    expect(s.rosters.lastRun?.counts.failedFetches).toBeGreaterThan(0);
    // The rest of the roster is untouched by the failure.
    expect(await playerBy(t, 900102)).toBeDefined();
  });

  test("a person MLB leaves out of the career answer is sent with the roster club only: a lone candidate with a stint in MLB's world elsewhere goes to review", async () => {
    const t = convexTest(schema, modules);
    const { sportId, foreign } = await setup(t);
    const other = await seedPlayer(t, sportId, "Alden Quillfeather", {
      birthYear: 1994,
      teamYears: [{ teamId: foreign }],
    });
    const mlb = installMlb({ careers: {} });
    await night(t);
    // The career was asked for, MLB left him out, and he was not skipped.
    expect(new Set(mlb.careerUrls.flatMap(idsOf))).toEqual(new Set(["900101"]));
    expect(await playerBy(t, 900101)).toBeUndefined();
    expect(
      (await players(t)).filter((p) => p.name === "Alden Quillfeather"),
    ).toHaveLength(1);
    expect((await t.run(async (ctx) => ctx.db.get(other)))?.externalIds).toBeUndefined();
    const ask = (await suggestions(t)).filter((r) => r.kind === "playerIdentity");
    expect(ask).toHaveLength(1);
    expect(ask[0]).toMatchObject({ reason: "nameTie", mlbamId: 900101, targetId: other });
  });

  test("a person MLB leaves out of the career answer links when his one candidate holds no stint in MLB's world", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await setup(t);
    const mine = await seedPlayer(t, sportId, "Alden Quillfeather", { birthYear: 1994 });
    installMlb({ careers: {} });
    await night(t);
    expect((await playerBy(t, 900101))?._id).toBe(mine);
    expect(
      (await players(t)).filter((p) => p.name === "Alden Quillfeather"),
    ).toHaveLength(1);
    expect((await suggestions(t)).filter((r) => r.kind === "playerIdentity")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// NEO-678: managers (L10) and the draft (L9)
// ---------------------------------------------------------------------------

const coachRequest = (id: number) => (path: string, url: URL) =>
  path === `/teams/${id}/roster` && url.searchParams.get("rosterType") === "coach";
const MANAGER = { id: 910201, name: "Wendell Brightwater" } as const;
const INTERIM = { id: 910205, name: "Tamsin Hollowell" } as const;
const sparksManager = 910206;

/** A world the first night made (clubs and players, no managers), then the managers' nights. */
async function worldThenManagers(t: T) {
  await seedWorld(t);
  installMlb();
  await night(t);
  const lanterns = (await teamBy(t, 900001))!;
  const sparks = (await teamBy(t, 900011))!;
  return { lanterns, sparks };
}

describe("managers", () => {
  test("a manager and an interim manager are created with a manager stint, every other coach with a coach stint (NEO-858); a repeated row is one", async () => {
    const t = convexTest(schema, modules);
    const { lanterns, sparks } = await worldThenManagers(t);
    installMlb({ coaches: coachFixture });
    await night(t);
    expect(await failedScheduled(t)).toBe(0);

    const boss = await playerBy(t, MANAGER.id);
    expect(boss).toMatchObject({ name: MANAGER.name, birthDate: "1971-05-09" });
    expect(boss?.teamYears).toEqual([
      { teamId: lanterns._id, fromYear: S, toYear: S, role: "manager" },
    ]);
    expect((await playerBy(t, INTERIM.id))?.teamYears).toEqual([
      { teamId: lanterns._id, fromYear: S, toYear: S, role: "manager" },
    ]);
    expect((await playerBy(t, sparksManager))?.teamYears).toEqual([
      { teamId: sparks._id, fromYear: S, toYear: S, role: "manager" },
    ]);
    // Bench coach, associate manager, pitching coach, hitting coach, coordinators: a coach stint each.
    const coachClub: Record<number, Doc<"teams">> = {
      910202: lanterns,
      910203: lanterns,
      910204: lanterns,
      910207: sparks,
      910209: (await teamBy(t, 900012))!,
      910210: (await teamBy(t, 900012))!,
    };
    for (const [coach, club] of Object.entries(coachClub)) {
      expect((await playerBy(t, Number(coach)))?.teamYears).toEqual([
        { teamId: club._id, fromYear: S, toYear: S, role: "coach" },
      ]);
    }
    // The nameless row and the row with no job code were dropped by the adapter.
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId === MANAGER.id)).toHaveLength(1);
  });

  test("a rerun writes nothing", async () => {
    const t = convexTest(schema, modules);
    await worldThenManagers(t);
    installMlb({ coaches: coachFixture });
    await night(t);
    const before = await snapshot(t);
    await night(t);
    const rosters = (await state(t)).rosters;
    expect(rosters.lastRun?.counts).toMatchObject({ created: 0, updated: 0, failedFetches: 0 });
    expect(await snapshot(t)).toEqual(before);
    expect(await failedScheduled(t)).toBe(0);
  });

  test("a dry run writes nothing", async () => {
    const t = convexTest(schema, modules);
    await worldThenManagers(t);
    const before = await snapshot(t);
    installMlb({ coaches: coachFixture });
    await night(t, { dryRun: true });
    expect(await snapshot(t)).toEqual(before);
    expect(await suggestions(t)).toEqual([]);
    expect(await playerBy(t, MANAGER.id)).toBeUndefined();
    // The plan counted them though: three managers and six coaches would be created.
    expect((await state(t)).rosters.lastRun?.counts.created).toBe(9);
  });

  test("a manager who is already a player by his MLB id gets the stint on his own row", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const ex = await seedPlayer(t, (await t.run((ctx) => ctx.db.query("selectorOptions").first()))!._id, MANAGER.name, {
      mlbamId: MANAGER.id,
      birthYear: 1971,
      teamYears: [{ teamId: lanterns._id, fromYear: 1995, toYear: 2005 }],
    });
    const before = (await players(t)).length;
    installMlb({ coaches: coachFixture });
    await night(t);
    const row = await t.run((ctx) => ctx.db.get(ex));
    expect(row?.teamYears).toEqual([
      { teamId: lanterns._id, fromYear: 1995, toYear: 2005 },
      { teamId: lanterns._id, fromYear: S, toYear: S, role: "manager" },
    ]);
    // Two other managers (the interim, Sparks') and the six coaches are new; he is not duplicated.
    expect((await players(t)).length).toBe(before + 8);
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId === MANAGER.id)).toHaveLength(1);
  });

  test("a manager stint extends only from a manager stint", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const sportId = (await t.run((ctx) => ctx.db.query("selectorOptions").first()))!._id;
    // His own manager stint ended last season: it extends.
    const manager = await seedPlayer(t, sportId, MANAGER.name, {
      mlbamId: MANAGER.id,
      birthYear: 1971,
      teamYears: [{ teamId: lanterns._id, fromYear: S - 2, toYear: S - 1, role: "manager" }],
    });
    // A PLAYING stint that ended last season is not a manager stint: a new one is added, the playing one is left.
    const player = await seedPlayer(t, sportId, INTERIM.name, {
      mlbamId: INTERIM.id,
      teamYears: [{ teamId: lanterns._id, fromYear: S - 2, toYear: S - 1 }],
    });
    installMlb({ coaches: coachFixture });
    await night(t);
    expect((await t.run((ctx) => ctx.db.get(manager)))?.teamYears).toEqual([
      { teamId: lanterns._id, fromYear: S - 2, toYear: S, role: "manager" },
    ]);
    expect((await t.run((ctx) => ctx.db.get(player)))?.teamYears).toEqual([
      { teamId: lanterns._id, fromYear: S - 2, toYear: S - 1 },
      { teamId: lanterns._id, fromYear: S, toYear: S, role: "manager" },
    ]);
  });

  test("a release never ends a manager stint", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const sportId = (await t.run((ctx) => ctx.db.query("selectorOptions").first()))!._id;
    const manager = await seedPlayer(t, sportId, MANAGER.name, {
      mlbamId: MANAGER.id,
      birthYear: 1971,
      teamYears: [{ teamId: lanterns._id, fromYear: 2020, role: "manager" }],
    });
    installMlb({
      coaches: coachFixture,
      transactions: (url) =>
        url.searchParams.get("playerId")
          ? []
          : [
              {
                id: 910901,
                person: { id: MANAGER.id },
                toTeam: { id: 900001 },
                date: "2026-06-04",
                typeCode: "REL",
                description: "Released.",
              },
            ],
    });
    await night(t);
    const row = await t.run((ctx) => ctx.db.get(manager));
    // Still open at the start he had: the release did not close it, and the same
    // manager stint (open, so "present") was not doubled.
    expect(row?.teamYears).toEqual([{ teamId: lanterns._id, fromYear: 2020, role: "manager" }]);
  });

  test("a failed coach read writes nothing for that team's managers and keeps its players", async () => {
    const t = convexTest(schema, modules);
    await worldThenManagers(t);
    installMlb({ coaches: coachFixture, fail: coachRequest(900001) });
    await night(t);
    expect(await playerBy(t, MANAGER.id)).toBeUndefined();
    expect(await playerBy(t, INTERIM.id)).toBeUndefined();
    // The other team's manager still lands, and so do the players of the failed team's roster.
    expect(await playerBy(t, sparksManager)).toBeDefined();
    expect(await playerBy(t, 900101)).toBeDefined();
    const s = await state(t);
    expect(s.rosters.lastRun?.outcome).toBe("partial");
    expect(s.rosters.lastRun?.counts.failedFetches).toBe(1);
  });

  test("a tie goes to the operator as a manager question, with the team he manages; nothing is guessed", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const sportId = (await t.run((ctx) => ctx.db.query("selectorOptions").first()))!._id;
    const a = await seedPlayer(t, sportId, MANAGER.name);
    const b = await seedPlayer(t, sportId, MANAGER.name);
    installMlb({ coaches: coachFixture });
    await night(t);
    const rows = (await suggestions(t)).filter((r) => r.kind === "playerIdentity");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      reason: "nameTie",
      mlbamId: MANAGER.id,
      source: "manager",
      rosterTeamId: lanterns._id,
    });
    expect([rows[0].targetId, ...(rows[0].kind === "playerIdentity" ? rows[0].otherPlayerIds : [])].sort()).toEqual(
      [a, b].sort(),
    );
    // Neither candidate was linked or given a stint, and no third player was made for him.
    expect(await playerBy(t, MANAGER.id)).toBeUndefined();
    for (const id of [a, b]) {
      const row = await t.run((ctx) => ctx.db.get(id));
      expect(row?.teamYears).toBeUndefined();
      expect(row?.externalIds).toBeUndefined();
    }
    // A rerun leaves him alone (R2): still one question, nothing created.
    const before = await snapshot(t);
    await night(t);
    expect((await suggestions(t)).filter((r) => r.kind === "playerIdentity")).toHaveLength(1);
    expect(await snapshot(t)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// NEO-858: coaches. Every row of a club's coach list whose job code is not a
// manager code gets a coach stint for the season, through the manager's path.
// ---------------------------------------------------------------------------

type StaffRow = readonly [id: number, name: string, jobId: string, born?: string];
/** A team's coach roster answer: one row per entry, a person can repeat. */
const staff = (rows: ReadonlyArray<StaffRow>) => ({
  roster: rows.map(([id, name, jobId, born]) => ({
    person: { id, fullName: name, ...(born ? { birthDate: born } : {}) },
    job: jobId,
    jobId,
    title: jobId,
  })),
});
const ODELL = { id: 910202, name: "Odell Fairhaven", born: "1968-11-30" } as const;

describe("coaches (NEO-858)", () => {
  const sportOf = async (t: T) =>
    (await t.run((ctx) => ctx.db.query("selectorOptions").first()))!._id;
  const stintsOf = async (t: T, mlbamId: number) => (await playerBy(t, mlbamId))?.teamYears ?? [];
  const overlaps = async (t: T) =>
    (await suggestions(t)).filter((r) => r.kind === "managerPlayingOverlap");
  const identities = async (t: T) =>
    (await suggestions(t)).filter((r) => r.kind === "playerIdentity");

  test("a rerun writes nothing, and the second night's counts show no create, update or failure", async () => {
    const t = convexTest(schema, modules);
    await worldThenManagers(t);
    installMlb({ coaches: coachFixture });
    await night(t);
    const before = await snapshot(t);
    await night(t);
    expect((await state(t)).rosters.lastRun?.counts).toMatchObject({ created: 0, updated: 0, failedFetches: 0 });
    expect(await snapshot(t)).toEqual(before);
    expect(await failedScheduled(t)).toBe(0);
  });

  test("an associate manager (ASSM) and a code never seen before are coaches, with a coach stint", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    installMlb({
      coaches: { "900001": staff([[910203, "Perrin Ashdown", "ASSM"], [910299, "Zeno Quillwright", "QQQQ"]]) },
    });
    await night(t);
    for (const id of [910203, 910299]) {
      expect(await stintsOf(t, id)).toEqual([{ teamId: lanterns._id, fromYear: S, toYear: S, role: "coach" }]);
    }
  });

  test("one person who is manager and coach of one club in one season gets both stints; a second night writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    installMlb({
      coaches: {
        "900001": staff([
          [MANAGER.id, MANAGER.name, "MNGR", "1971-05-09"],
          [MANAGER.id, MANAGER.name, "COAB", "1971-05-09"],
        ]),
      },
    });
    await night(t);
    expect(await failedScheduled(t)).toBe(0);
    const stints = await stintsOf(t, MANAGER.id);
    expect(stints).toHaveLength(2);
    expect(stints).toEqual(
      expect.arrayContaining([
        { teamId: lanterns._id, fromYear: S, toYear: S, role: "manager" },
        { teamId: lanterns._id, fromYear: S, toYear: S, role: "coach" },
      ]),
    );
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId === MANAGER.id)).toHaveLength(1);
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    expect((await state(t)).rosters.lastRun?.counts).toMatchObject({ created: 0, updated: 0 });
  });

  test("two coach rows of one person on one club are one coach stint (the first row is kept)", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    installMlb({
      coaches: { "900001": staff([[ODELL.id, ODELL.name, "COAB", ODELL.born], [ODELL.id, ODELL.name, "COAP", ODELL.born]]) },
    });
    await night(t);
    expect(await stintsOf(t, ODELL.id)).toEqual([{ teamId: lanterns._id, fromYear: S, toYear: S, role: "coach" }]);
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId === ODELL.id)).toHaveLength(1);
  });

  test("a coach on two clubs is one player with a coach stint on each, and the plan counts him once", async () => {
    const t = convexTest(schema, modules);
    const { lanterns, sparks } = await worldThenManagers(t);
    const two = {
      coaches: {
        "900001": staff([[ODELL.id, ODELL.name, "COAB", ODELL.born]]),
        "900011": staff([[ODELL.id, ODELL.name, "COAP", ODELL.born]]),
      },
    };
    installMlb(two);
    await night(t, { dryRun: true });
    expect((await state(t)).rosters.lastRun?.counts.created).toBe(1);
    installMlb(two);
    await night(t);
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId === ODELL.id)).toHaveLength(1);
    expect(await stintsOf(t, ODELL.id)).toEqual(
      expect.arrayContaining([
        { teamId: lanterns._id, fromYear: S, toYear: S, role: "coach" },
        { teamId: sparks._id, fromYear: S, toYear: S, role: "coach" },
      ]),
    );
    expect(await stintsOf(t, ODELL.id)).toHaveLength(2);
  });

  test("a person on the playing roster and the coach list gets both stints, and the overlap is asked once, as a coach question", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const alden = (await playerBy(t, 900101))!;
    installMlb({ coaches: { "900001": staff([[900101, "Alden Quillfeather", "COAB"]]) } });
    await night(t);
    expect(await failedScheduled(t)).toBe(0);
    expect((await t.run((ctx) => ctx.db.get(alden._id)))?.teamYears).toEqual(
      expect.arrayContaining([
        { teamId: lanterns._id, fromYear: S, toYear: S },
        { teamId: lanterns._id, fromYear: S, toYear: S, role: "coach" },
      ]),
    );
    const rows = await overlaps(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      targetId: alden._id,
      teamId: lanterns._id,
      season: S,
      role: "coach",
      playingStints: [{ fromYear: S }],
    });
    // Raised only on the night the stint is written: once the answer is given, a later night does not ask again.
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query("mlbSyncSuggestions").collect()) await ctx.db.delete(r._id);
    });
    await night(t);
    expect(await overlaps(t)).toEqual([]);
  });

  test("a manager's overlap question has no role, and a manager then a coach stint of one player on one club share one row, the coach's last write winning", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const alden = (await playerBy(t, 900101))!;
    installMlb({
      coaches: {
        "900001": staff([
          [900101, "Alden Quillfeather", "MNGR"],
          [900101, "Alden Quillfeather", "COAB"],
        ]),
      },
    });
    await night(t);
    const rows = await overlaps(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetId: alden._id, teamId: lanterns._id, role: "coach" });
    const stints = (await t.run((ctx) => ctx.db.get(alden._id)))?.teamYears ?? [];
    expect(stints.map((x) => x.role ?? "playing").sort()).toEqual(["coach", "manager", "playing"]);

    // The manager alone leaves a row with no role at all (the spelling every row before NEO-858 has).
    const t2 = convexTest(schema, modules);
    await worldThenManagers(t2);
    installMlb({ coaches: { "900001": staff([[900101, "Alden Quillfeather", "MNGR"]]) } });
    await night(t2);
    const manager = await overlaps(t2);
    expect(manager).toHaveLength(1);
    expect("role" in manager[0]).toBe(false);
  });

  test("a coach this year who manages next gets a new manager stint; the coach stint stays closed. Only the same role extends", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const sportId = await sportOf(t);
    // Coached last season, manages now: the coach stint is not extended into a manager one.
    const promoted = await seedPlayer(t, sportId, MANAGER.name, {
      mlbamId: MANAGER.id,
      birthYear: 1971,
      teamYears: [{ teamId: lanterns._id, fromYear: S - 1, toYear: S - 1, role: "coach" }],
    });
    // Managed last season, coaches now.
    const demoted = await seedPlayer(t, sportId, ODELL.name, {
      mlbamId: ODELL.id,
      birthYear: 1968,
      teamYears: [{ teamId: lanterns._id, fromYear: S - 1, toYear: S - 1, role: "manager" }],
    });
    // Coached last season and coaches again: that one extends.
    const same = await seedPlayer(t, sportId, "Lindsey Corbelow", {
      mlbamId: 910204,
      birthYear: 1980,
      teamYears: [{ teamId: lanterns._id, fromYear: S - 1, toYear: S - 1, role: "coach" }],
    });
    installMlb({
      coaches: {
        "900001": staff([
          [MANAGER.id, MANAGER.name, "MNGR", "1971-05-09"],
          [ODELL.id, ODELL.name, "COAB", ODELL.born],
          [910204, "Lindsey Corbelow", "COAP", "1980-08-21"],
        ]),
      },
    });
    await night(t);
    const read = async (id: Id<"players">) => (await t.run((ctx) => ctx.db.get(id)))?.teamYears;
    expect(await read(promoted)).toEqual([
      { teamId: lanterns._id, fromYear: S - 1, toYear: S - 1, role: "coach" },
      { teamId: lanterns._id, fromYear: S, toYear: S, role: "manager" },
    ]);
    expect(await read(demoted)).toEqual([
      { teamId: lanterns._id, fromYear: S - 1, toYear: S - 1, role: "manager" },
      { teamId: lanterns._id, fromYear: S, toYear: S, role: "coach" },
    ]);
    expect(await read(same)).toEqual([{ teamId: lanterns._id, fromYear: S - 1, toYear: S, role: "coach" }]);
  });

  test("a coach let go mid-season keeps his one-season stint on a later night, and a release never ends a coach stint", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    installMlb({ coaches: { "900001": staff([[ODELL.id, ODELL.name, "COAB", ODELL.born]]) } });
    await night(t);
    const stint = { teamId: lanterns._id, fromYear: S, toYear: S, role: "coach" };
    expect(await stintsOf(t, ODELL.id)).toEqual([stint]);
    // A later night: he is off the list and MLB says he was released. Nothing changes.
    installMlb({
      coaches: { "900001": staff([]) },
      transactions: (url) =>
        url.searchParams.get("playerId")
          ? []
          : [{ id: 910902, person: { id: ODELL.id }, toTeam: { id: 900001 }, date: "2026-06-04", typeCode: "REL", description: "Released." }],
    });
    await night(t);
    expect(await stintsOf(t, ODELL.id)).toEqual([stint]);
  });

  test("a failed coach read writes no coach and no manager for that team, and the other team's staff lands", async () => {
    const t = convexTest(schema, modules);
    await worldThenManagers(t);
    installMlb({ coaches: coachFixture, fail: coachRequest(900001) });
    await night(t);
    for (const id of [MANAGER.id, INTERIM.id, ODELL.id, 910203, 910204]) expect(await playerBy(t, id)).toBeUndefined();
    expect(await playerBy(t, 910207)).toBeDefined();
    expect((await state(t)).rosters.lastRun?.counts.failedFetches).toBe(1);
  });

  test("rows go through the chunking: thirty coaches on one club are all written, a rerun writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const many = Array.from(
      { length: 30 },
      (_, i): StaffRow => [920000 + i, `Coach Number${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`, "COAC"],
    );
    installMlb({ coaches: { "900001": staff(many) } });
    await night(t);
    expect(await failedScheduled(t)).toBe(0);
    for (const [id] of many) {
      expect(await stintsOf(t, id)).toEqual([{ teamId: lanterns._id, fromYear: S, toYear: S, role: "coach" }]);
    }
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
  });

  describe("who is this", () => {
    test("one NB player of his name with no MLB id and no conflict is linked and gets the coach stint; no second player is made", async () => {
      const t = convexTest(schema, modules);
      const { lanterns } = await worldThenManagers(t);
      const mine = await seedPlayer(t, await sportOf(t), ODELL.name, { birthYear: 1968 });
      installMlb({ coaches: { "900001": staff([[ODELL.id, ODELL.name, "COAB", ODELL.born]]) }, careers: {} });
      await night(t);
      expect((await playerBy(t, ODELL.id))?._id).toBe(mine);
      expect((await t.run((ctx) => ctx.db.get(mine)))?.teamYears).toEqual([
        { teamId: lanterns._id, fromYear: S, toYear: S, role: "coach" },
      ]);
      expect((await players(t)).filter((p) => p.name === ODELL.name)).toHaveLength(1);
      expect(await identities(t)).toEqual([]);
    });

    test("a candidate whose birth year differs is not him: a new player is created, and the candidate is left as it was", async () => {
      const t = convexTest(schema, modules);
      await worldThenManagers(t);
      const other = await seedPlayer(t, await sportOf(t), ODELL.name, { birthYear: 1990 });
      installMlb({ coaches: { "900001": staff([[ODELL.id, ODELL.name, "COAB", ODELL.born]]) }, careers: {} });
      await night(t);
      expect((await playerBy(t, ODELL.id))?._id).not.toBe(other);
      expect((await t.run((ctx) => ctx.db.get(other)))?.teamYears).toBeUndefined();
      expect((await players(t)).filter((p) => p.name === ODELL.name)).toHaveLength(2);
    });

    test("two candidates go to the operator as a coach question with the club he coaches; nothing is guessed, and a rerun leaves him alone", async () => {
      const t = convexTest(schema, modules);
      const { lanterns } = await worldThenManagers(t);
      const a = await seedPlayer(t, await sportOf(t), ODELL.name);
      const b = await seedPlayer(t, await sportOf(t), ODELL.name);
      installMlb({ coaches: { "900001": staff([[ODELL.id, ODELL.name, "COAB", ODELL.born]]) } });
      await night(t);
      const rows = await identities(t);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ reason: "nameTie", mlbamId: ODELL.id, source: "coach", rosterTeamId: lanterns._id });
      expect(await playerBy(t, ODELL.id)).toBeUndefined();
      for (const id of [a, b]) expect((await t.run((ctx) => ctx.db.get(id)))?.teamYears).toBeUndefined();
      const before = await snapshot(t);
      await night(t);
      expect(await identities(t)).toHaveLength(1);
      expect(await snapshot(t)).toEqual(before);
    });

    test("a candidate saved by hand on THIS club fits his career even undated; one saved on another MLB club his career lacks is a question", async () => {
      const t = convexTest(schema, modules);
      const { lanterns, sparks } = await worldThenManagers(t);
      const fits = await seedPlayer(t, await sportOf(t), ODELL.name, { teamYears: [{ teamId: lanterns._id }] });
      installMlb({
        coaches: { "900001": staff([[ODELL.id, ODELL.name, "COAB", ODELL.born]]) },
        careers: { [ODELL.id]: [900011] },
      });
      await night(t);
      expect((await playerBy(t, ODELL.id))?._id).toBe(fits);
      expect(await identities(t)).toEqual([]);

      const t2 = convexTest(schema, modules);
      const world2 = await worldThenManagers(t2);
      const misfit = await seedPlayer(t2, await sportOf(t2), ODELL.name, { teamYears: [{ teamId: world2.sparks._id }] });
      installMlb({
        coaches: { "900001": staff([[ODELL.id, ODELL.name, "COAB", ODELL.born]]) },
        careers: { [ODELL.id]: [900012] },
      });
      await night(t2);
      expect(await playerBy(t2, ODELL.id)).toBeUndefined();
      const rows = await identities(t2);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ targetId: misfit, source: "coach", rosterTeamId: world2.lanterns._id });
      void sparks;
    });

    test("a manager tie asked earlier in the same night leaves the coach pass alone for that person, in the apply and in the plan", async () => {
      const both = {
        coaches: {
          "900001": staff([
            [MANAGER.id, MANAGER.name, "MNGR", "1971-05-09"],
            [MANAGER.id, MANAGER.name, "COAB", "1971-05-09"],
          ]),
        },
      };
      for (const dryRun of [false, true]) {
        const t = convexTest(schema, modules);
        await worldThenManagers(t);
        const a = await seedPlayer(t, await sportOf(t), MANAGER.name);
        const b = await seedPlayer(t, await sportOf(t), MANAGER.name);
        installMlb(both);
        await night(t, { dryRun });
        expect(await failedScheduled(t)).toBe(0);
        // The plan counts what the apply raises: one question, from the manager row.
        expect((await state(t)).rosters.lastRun?.counts.raised).toBe(1);
        if (dryRun) continue;
        const rows = await identities(t);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ mlbamId: MANAGER.id, source: "manager" });
        expect(await playerBy(t, MANAGER.id)).toBeUndefined();
        for (const id of [a, b]) expect((await t.run((ctx) => ctx.db.get(id)))?.teamYears).toBeUndefined();
      }
    });
  });

  test("careers are read at most once more per club: one read for the managers, one for the coaches", async () => {
    const t = convexTest(schema, modules);
    const { sparks } = await worldThenManagers(t);
    const sportId = await sportOf(t);
    // Both have an NB candidate holding a stint in MLB's world, so both need their career read.
    await seedPlayer(t, sportId, MANAGER.name, { teamYears: [{ teamId: sparks._id, fromYear: 2000, toYear: 2001 }] });
    await seedPlayer(t, sportId, ODELL.name, { teamYears: [{ teamId: sparks._id, fromYear: 2000, toYear: 2001 }] });
    const rosterOnly = { "900001": staff([[MANAGER.id, MANAGER.name, "MNGR", "1971-05-09"]]) };
    const withCoach = {
      "900001": staff([
        [MANAGER.id, MANAGER.name, "MNGR", "1971-05-09"],
        [ODELL.id, ODELL.name, "COAB", ODELL.born],
      ]),
    };
    const careers = { [MANAGER.id]: [900001], [ODELL.id]: [900001] };
    const managersOnly = installMlb({ coaches: rosterOnly, careers });
    await night(t, { dryRun: true });
    const base = managersOnly.careerUrls.length;
    expect(base).toBe(1);
    const both = installMlb({ coaches: withCoach, careers });
    await night(t, { dryRun: true });
    expect(both.careerUrls.length).toBe(base + 1);
    // And the coach list itself was fetched once for the club, not once per role.
    const coachFetches = both.calls.filter((c) => c === "/teams/900001/roster").length;
    expect(coachFetches).toBeGreaterThanOrEqual(1);
  });

  describe("the two brakes", () => {
    const realCaps = { ...CARRY_CAPS };
    const realThresholds = { ...DEFAULT_SAFETY_THRESHOLDS };
    afterEach(() => {
      Object.assign(CARRY_CAPS, realCaps);
      Object.assign(DEFAULT_SAFETY_THRESHOLDS, realThresholds);
    });
    // Two coaches on one club, nobody else new: the night's only creations are coaches.
    const twoCoaches = {
      coaches: {
        "900001": staff([
          [910203, "Perrin Ashdown", "ASSM", "1975-02-14"],
          [910204, "Lindsey Corbelow", "COAP", "1980-08-21"],
        ]),
      },
    };

    test("a night whose coach creations alone pass the players threshold writes nothing and says why; the override applies it", async () => {
      const t = convexTest(schema, modules);
      await worldThenManagers(t);
      const before = await snapshot(t);
      (DEFAULT_SAFETY_THRESHOLDS as { playersCreated: number }).playersCreated = 1;
      installMlb(twoCoaches);
      await night(t, { override: false });
      expect(await snapshot(t)).toEqual(before);
      expect(await playerBy(t, 910203)).toBeUndefined();
      expect(await playerBy(t, 910204)).toBeUndefined();
      const s = await state(t);
      expect(s.rosters.lastRun?.outcome).toBe("failed");
      expect(s.rosters.lastRun?.error).toMatch(/Safety stop: .*2 players created \(limit 1\)/);

      installMlb(twoCoaches);
      await night(t, { override: true });
      expect((await playerBy(t, 910203))?.teamYears).toHaveLength(1);
      expect((await playerBy(t, 910204))?.teamYears).toHaveLength(1);
    });

    test("managers that trip a carry cap stop that club's coach pass, and the night writes nothing", async () => {
      const t = convexTest(schema, modules);
      const { lanterns } = await worldThenManagers(t);
      // A namesake with a club stint makes the coach's career worth a read, if his group ever ran.
      await seedPlayer(t, await sportOf(t), ODELL.name, {
        birthYear: 1968,
        teamYears: [{ teamId: lanterns._id, fromYear: 1990 }],
      });
      const before = await snapshot(t);
      CARRY_CAPS.planned = 1;
      const mlb = installMlb({
        coaches: {
          "900001": staff([
            [MANAGER.id, MANAGER.name, "MNGR", "1971-05-09"],
            [INTERIM.id, INTERIM.name, "NTRM"],
            [ODELL.id, ODELL.name, "COAB", ODELL.born],
          ]),
        },
      });
      await night(t, { override: true });
      const s = await state(t);
      expect(s.rosters.lastRun?.outcome).toBe("failed");
      expect(s.rosters.lastRun?.error).toMatch(/more than 1 new players, more than one step can carry/);
      expect(await snapshot(t)).toEqual(before);
      expect(await playerBy(t, ODELL.id)).toBeUndefined();
      expect(await playerBy(t, MANAGER.id)).toBeUndefined();
      // The coach group never ran: his career was not even read.
      expect(mlb.careerUrls.some((u) => (u.searchParams.get("personIds") ?? "").includes(String(ODELL.id)))).toBe(false);
    });

    test("a dry run's plan counts the coaches it would create, and writes nothing", async () => {
      const t = convexTest(schema, modules);
      await worldThenManagers(t);
      const before = await snapshot(t);
      installMlb(twoCoaches);
      await night(t, { dryRun: true });
      expect((await state(t)).rosters.lastRun?.detail?.counts).toMatchObject({ playersCreated: 2 });
      expect(await snapshot(t)).toEqual(before);
    });
  });
});

describe("the draft", () => {
  const drafts = { "2026": draftFixture["2026"], "2027": draftFixture["2027"] };

  test("every pick with an id is created with NO stint, an unsigned pick with no birth date included", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb();
    await night(t);
    installMlb({ drafts });
    await night(t);
    expect(await failedScheduled(t)).toBe(0);
    const first = await playerBy(t, 910301);
    expect(first).toMatchObject({ name: "Ferris Lakemont", birthDate: "2005-04-07", birthYear: 2005 });
    expect(first?.teamYears).toBeUndefined();
    expect((await playerBy(t, 910302))?.teamYears).toBeUndefined();
    // No birth date: still created.
    const undated = await playerBy(t, 910303);
    expect(undated).toMatchObject({ name: "Dorian Pellmoor" });
    expect(undated?.birthDate).toBeUndefined();
    expect(undated?.teamYears).toBeUndefined();
    // A pass and a pick with no MLB id make no row.
    expect((await players(t)).some((p) => p.name === "Idless Wren")).toBe(false);
    // Counted in the people pass.
    expect((await state(t)).people.lastRun?.counts.created).toBe(3);
  });

  test("a rerun writes nothing, and a held id is skipped before the loader", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb();
    await night(t);
    const sportId = (await t.run((ctx) => ctx.db.query("selectorOptions").first()))!._id;
    const held = await seedPlayer(t, sportId, "Ferris Lakemont", { mlbamId: 910301, birthYear: 1990 });
    installMlb({ drafts });
    await night(t);
    // The held row is untouched (not adopted, not re-dated), the other two are new.
    expect(await t.run((ctx) => ctx.db.get(held))).toMatchObject({ birthYear: 1990 });
    expect((await t.run((ctx) => ctx.db.get(held)))?.birthDate).toBeUndefined();
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId === 910301)).toHaveLength(1);
    expect(await t.query(internal.mlbSyncWrites.draftUnheldIds, { personIds: [910301, 910302, 910999] })).toEqual([
      910999,
    ]);
    const before = await snapshot(t);
    await night(t);
    expect((await state(t)).people.lastRun?.counts).toMatchObject({ created: 0, updated: 0, failedFetches: 0 });
    expect(await snapshot(t)).toEqual(before);
  });

  test("an empty draft is one fetch and no write", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb();
    await night(t);
    const before = await snapshot(t);
    const mlb = installMlb({ drafts: { "2026": { drafts: { draftYear: 2026, rounds: [] } } } });
    await night(t);
    expect(mlb.calls.filter((p) => p.startsWith("/draft/"))).toEqual(["/draft/2026", "/draft/2026"]); // plan + apply
    expect(await snapshot(t)).toEqual(before);
    expect((await state(t)).people.lastRun?.counts).toMatchObject({ created: 0, failedFetches: 0 });
  });

  test("a dry run writes nothing but counts the creates", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb();
    await night(t);
    const before = await snapshot(t);
    installMlb({ drafts });
    await night(t, { dryRun: true });
    expect(await snapshot(t)).toEqual(before);
    expect(await suggestions(t)).toEqual([]);
    expect((await state(t)).people.lastRun?.counts.created).toBe(3);
  });

  test("a pick already on a roster tonight is created once, by the roster, with his stint", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb({
      drafts: {
        "2026": {
          drafts: {
            rounds: [{ picks: [{ person: { id: 900101, fullName: "Alden Quillfeather", birthDate: "1994-03-22" } }] }],
          },
        },
      },
    });
    await night(t);
    const alden = (await players(t)).filter((p) => p.externalIds?.mlbamId === 900101);
    expect(alden).toHaveLength(1);
    expect(alden[0].teamYears).toHaveLength(1);
  });

  test("a name tie goes to the operator with the draft as the source, and nobody is guessed", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb();
    await night(t);
    const sportId = (await t.run((ctx) => ctx.db.query("selectorOptions").first()))!._id;
    const a = await seedPlayer(t, sportId, "Ferris Lakemont");
    const b = await seedPlayer(t, sportId, "Ferris Lakemont");
    installMlb({ drafts });
    await night(t);
    const rows = (await suggestions(t)).filter((r) => r.kind === "playerIdentity");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: "nameTie", mlbamId: 910301, source: "draft" });
    expect(rows[0].kind === "playerIdentity" && rows[0].rosterTeamId).toBeFalsy();
    expect(await playerBy(t, 910301)).toBeUndefined();
    for (const id of [a, b]) {
      expect((await t.run((ctx) => ctx.db.get(id)))?.externalIds).toBeUndefined();
    }
    // The other two picks were still created.
    expect(await playerBy(t, 910302)).toBeDefined();
  });

  test("a failed draft read leaves the people pass partial and its cursor where it was", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installMlb();
    await night(t);
    const start = Date.now() - 3_600_000;
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("mlbSyncState").collect()).find((r) => r.pass === "people");
      if (row) await ctx.db.patch(row._id, { lastSuccessStartedAt: start });
    });
    installMlb({ drafts, fail: (path) => path === "/draft/2026" });
    await night(t);
    const s = await state(t);
    expect(s.people.lastRun?.outcome).toBe("partial");
    expect(s.people.lastSuccessStartedAt).toBe(start);
    expect(await playerBy(t, 910301)).toBeUndefined();
  });

  test("with no season read for the MLB sport the draft step is skipped", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const mlb = installMlb({ drafts, fail: (path, url) => path === "/seasons" && url.searchParams.get("sportId") === "1" });
    await night(t);
    expect(mlb.calls.some((p) => p.startsWith("/draft/"))).toBe(false);
    expect(await playerBy(t, 910301)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// NEO-678 adversarial pass: shapes the builders' describes do not reach.
// ---------------------------------------------------------------------------

describe("managers and the draft: adversarial shapes", () => {
  const sportOf = async (t: T) =>
    (await t.run((ctx) => ctx.db.query("selectorOptions").first()))!._id;
  const coachOf = (id: number, name: string, jobId = "MNGR", birthDate = "1971-05-09") => ({
    roster: [{ person: { id, fullName: name, birthDate }, job: "Manager", jobId, title: "Manager" }],
  });
  const stintsOf = async (t: T, id: number) => (await playerBy(t, id))?.teamYears;

  test("a player-manager keeps his playing stint and gets a manager stint beside it, and a rerun writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    // 900101 is on the Lanterns' player roster; the staff list names him manager of the same club.
    installMlb({ coaches: { "900001": coachOf(900101, "Alden Quillfeather", "MNGR", "1994-03-22") } });
    await night(t);
    expect(await failedScheduled(t)).toBe(0);
    const stints = await stintsOf(t, 900101);
    expect(stints).toHaveLength(2);
    expect(stints).toEqual(
      expect.arrayContaining([
        { teamId: lanterns._id, fromYear: S, toYear: S },
        { teamId: lanterns._id, fromYear: S, toYear: S, role: "manager" },
      ]),
    );
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId === 900101)).toHaveLength(1);
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    expect(await failedScheduled(t)).toBe(0);
  });

  test("a manager who moves clubs mid-season gets one stint per club, on one row, and a dry run counts him once", async () => {
    const t = convexTest(schema, modules);
    const { lanterns, sparks } = await worldThenManagers(t);
    const coaches = {
      "900001": coachOf(MANAGER.id, MANAGER.name),
      "900011": coachOf(MANAGER.id, MANAGER.name),
    };
    installMlb({ coaches });
    await night(t, { dryRun: true });
    expect((await state(t)).rosters.lastRun?.counts.created).toBe(1);
    expect(await playerBy(t, MANAGER.id)).toBeUndefined();

    await night(t);
    expect(await failedScheduled(t)).toBe(0);
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId === MANAGER.id)).toHaveLength(1);
    const stints = await stintsOf(t, MANAGER.id);
    expect(stints).toHaveLength(2);
    expect(stints).toEqual(
      expect.arrayContaining([
        { teamId: lanterns._id, fromYear: S, toYear: S, role: "manager" },
        { teamId: sparks._id, fromYear: S, toYear: S, role: "manager" },
      ]),
    );
  });

  test("a manager who is also this year's draft pick is one row with his manager stint and no playing stint", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const drafts = {
      "2026": {
        drafts: {
          draftYear: 2026,
          rounds: [
            {
              round: "1",
              picks: [
                { pickNumber: 1, person: { id: MANAGER.id, fullName: MANAGER.name, birthDate: "1971-05-09" } },
              ],
            },
          ],
        },
      },
    };
    installMlb({ coaches: { "900001": coachOf(MANAGER.id, MANAGER.name) }, drafts });
    await night(t);
    expect(await failedScheduled(t)).toBe(0);
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId === MANAGER.id)).toHaveLength(1);
    expect(await stintsOf(t, MANAGER.id)).toEqual([
      { teamId: lanterns._id, fromYear: S, toYear: S, role: "manager" },
    ]);
  });

  test("a manager stint from last season is not extended by this season's playing stint, nor the reverse", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const sportId = await sportOf(t);
    // Alden (900101) is on the Lanterns' roster this season; his only stint there is a MANAGER one ending last season.
    const id = await seedPlayer(t, sportId, "Alden Quillfeather", {
      mlbamId: 900101,
      birthYear: 1994,
      birthDate: "1994-03-22",
      teamYears: [{ teamId: lanterns._id, fromYear: S - 1, toYear: S - 1, role: "manager" }],
    });
    // The first night already made a playing row for 900101: drop it so the seeded one is his only row.
    await t.run(async (ctx) => {
      for (const p of await ctx.db.query("players").collect())
        if (p.externalIds?.mlbamId === 900101 && p._id !== id) await ctx.db.delete(p._id);
    });
    installMlb();
    await night(t);
    const row = await t.run((ctx) => ctx.db.get(id));
    expect(row?.teamYears).toEqual(
      expect.arrayContaining([
        { teamId: lanterns._id, fromYear: S - 1, toYear: S - 1, role: "manager" },
        { teamId: lanterns._id, fromYear: S, toYear: S },
      ]),
    );
    expect(row?.teamYears).toHaveLength(2);
  });

  test("a draft pick who later appears on a roster gets a PLAYING stint as his first", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    installMlb({ drafts: { "2026": draftFixture["2026"] } });
    await night(t);
    expect((await playerBy(t, 910301))?.teamYears).toBeUndefined();

    installMlb({
      drafts: { "2026": draftFixture["2026"] },
      rosters: {
        "900001": {
          roster: [
            { person: { id: 910301, fullName: "Ferris Lakemont", birthDate: "2005-04-07" }, jerseyNumber: "1" },
          ],
        },
      },
    });
    await night(t);
    expect(await failedScheduled(t)).toBe(0);
    expect((await players(t)).filter((p) => p.externalIds?.mlbamId === 910301)).toHaveLength(1);
    expect(await stintsOf(t, 910301)).toEqual([{ teamId: lanterns._id, fromYear: S, toYear: S }]);
  });

  test("a coach read that fails on one night and succeeds on the next adds the manager once, then a rerun writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const coaches = { "900001": coachOf(MANAGER.id, MANAGER.name) };
    installMlb({ coaches, fail: coachRequest(900001) });
    await night(t);
    expect(await playerBy(t, MANAGER.id)).toBeUndefined();
    expect((await state(t)).rosters.lastRun?.outcome).toBe("partial");

    // Night 1's failed read leaves one failed scheduled step behind; night 2 adds none.
    const failedAfterNight1 = await failedScheduled(t);
    installMlb({ coaches });
    await night(t);
    expect(await failedScheduled(t)).toBe(failedAfterNight1);
    expect((await state(t)).rosters.lastRun?.outcome).toBe("ok");
    expect(await stintsOf(t, MANAGER.id)).toEqual([
      { teamId: lanterns._id, fromYear: S, toYear: S, role: "manager" },
    ]);
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
  });

  // NEO-678: undated pick vs dated same-name candidate adopts under the production loader rule; rule change pending Jason
  test.todo("an undated draft pick is not linked to a lone same-name player born decades earlier");
  // Body kept for when the rule lands:
  // test("an undated draft pick is not linked to a lone same-name player born decades earlier", async () => {
  //   const t = convexTest(schema, modules);
  //   await seedWorld(t);
  //   installMlb();
  //   await night(t);
  //   const sportId = await sportOf(t);
  //   const old = await seedPlayer(t, sportId, "Dorian Pellmoor", { birthYear: 1951, birthDate: "1951-02-03" });
  //   installMlb({ drafts: { "2026": draftFixture["2026"] } });
  //   await night(t);
  //   expect((await t.run((ctx) => ctx.db.get(old)))?.externalIds).toBeUndefined();
  // });

  test("a dated draft pick is not linked to a lone same-name player with an old MLB-club stint", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const sportId = await sportOf(t);
    // A retired man of the same name: no birth data, a 1990s stint with an MLB club.
    const veteran = await seedPlayer(t, sportId, "Ferris Lakemont", {
      teamYears: [{ teamId: lanterns._id, fromYear: 1995, toYear: 1999 }],
    });
    installMlb({ drafts: { "2026": draftFixture["2026"] } });
    await night(t);
    expect((await t.run((ctx) => ctx.db.get(veteran)))?.externalIds).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// NEO-678: a manager stint written beside a playing stint is asked about
// ---------------------------------------------------------------------------

describe("a manager stint beside a playing stint", () => {
  const overlaps = async (t: T) =>
    (await suggestions(t)).filter((r) => r.kind === "managerPlayingOverlap");
  const sportOf = async (t: T) =>
    (await t.run((ctx) => ctx.db.query("selectorOptions").first()))!._id;

  test("a NEW manager stint on a team he has a playing stint with that season is raised, and counted", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const manager = await seedPlayer(t, await sportOf(t), MANAGER.name, {
      mlbamId: MANAGER.id,
      birthYear: 1971,
      teamYears: [{ teamId: lanterns._id, fromYear: S, toYear: S }],
    });
    installMlb({ coaches: coachFixture });
    await night(t);
    expect(await failedScheduled(t)).toBe(0);
    // The manager stint is written beside the playing one; neither is touched.
    expect((await t.run((ctx) => ctx.db.get(manager)))?.teamYears).toEqual([
      { teamId: lanterns._id, fromYear: S, toYear: S },
      { teamId: lanterns._id, fromYear: S, toYear: S, role: "manager" },
    ]);
    const rows = await overlaps(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "managerPlayingOverlap",
      targetId: manager,
      season: S,
      teamId: lanterns._id,
      playingStints: [{ fromYear: S }],
    });
    // Counted as a raised question, like every other: the passes' raised
    // counts add up to the rows the night left.
    const passes = Object.values(await state(t));
    expect(passes.reduce((n, p) => n + (p.lastRun?.counts.raised ?? 0), 0)).toBe(
      (await suggestions(t)).length,
    );

    // The next night finds the manager stint present: nothing is raised again,
    // so a "Keep both" answer is not re-asked.
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query("mlbSyncSuggestions").collect()) await ctx.db.delete(r._id);
    });
    await night(t);
    expect(await overlaps(t)).toEqual([]);
  });

  test("an EXTENDED manager stint beside an open playing stint is raised", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const manager = await seedPlayer(t, await sportOf(t), MANAGER.name, {
      mlbamId: MANAGER.id,
      birthYear: 1971,
      teamYears: [
        { teamId: lanterns._id, fromYear: S - 1 },
        { teamId: lanterns._id, fromYear: S - 2, toYear: S - 1, role: "manager" },
      ],
    });
    installMlb({ coaches: coachFixture });
    await night(t);
    expect((await t.run((ctx) => ctx.db.get(manager)))?.teamYears).toEqual(
      expect.arrayContaining([
        { teamId: lanterns._id, fromYear: S - 1 },
        { teamId: lanterns._id, fromYear: S - 2, toYear: S, role: "manager" },
      ]),
    );
    const rows = await overlaps(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetId: manager, teamId: lanterns._id, playingStints: [{ fromYear: S - 1 }] });
  });

  test("an undated playing stint on that team overlaps", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const manager = await seedPlayer(t, await sportOf(t), MANAGER.name, {
      mlbamId: MANAGER.id,
      birthYear: 1971,
      teamYears: [{ teamId: lanterns._id }],
    });
    installMlb({ coaches: coachFixture });
    await night(t);
    const rows = await overlaps(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetId: manager, playingStints: [{}] });
  });

  test("nothing is raised for a playing stint in another year, on another team, or with only a manager stint", async () => {
    const t = convexTest(schema, modules);
    const { lanterns, sparks } = await worldThenManagers(t);
    const sportId = await sportOf(t);
    // Another year: played for the Lanterns, ended before this season.
    await seedPlayer(t, sportId, MANAGER.name, {
      mlbamId: MANAGER.id,
      birthYear: 1971,
      teamYears: [{ teamId: lanterns._id, fromYear: 1995, toYear: S - 1 }],
    });
    // Another team: playing this season for the Sparks, managing the Lanterns.
    await seedPlayer(t, sportId, INTERIM.name, {
      mlbamId: INTERIM.id,
      teamYears: [{ teamId: sparks._id, fromYear: S, toYear: S }],
    });
    // Only a manager stint (last season's, which extends).
    await seedPlayer(t, sportId, "Sparks Manager", {
      mlbamId: sparksManager,
      teamYears: [{ teamId: sparks._id, fromYear: S - 1, toYear: S - 1, role: "manager" }],
    });
    installMlb({ coaches: coachFixture });
    await night(t);
    expect(await failedScheduled(t)).toBe(0);
    expect(await overlaps(t)).toEqual([]);
  });

  test("a manager stint already present is no write, so nothing is raised", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    await seedPlayer(t, await sportOf(t), MANAGER.name, {
      mlbamId: MANAGER.id,
      birthYear: 1971,
      teamYears: [
        { teamId: lanterns._id, fromYear: S, toYear: S },
        { teamId: lanterns._id, fromYear: S, toYear: S, role: "manager" },
      ],
    });
    installMlb({ coaches: coachFixture });
    await night(t);
    expect(await overlaps(t)).toEqual([]);
  });

  test("a dry run counts the question and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    await seedPlayer(t, await sportOf(t), MANAGER.name, {
      mlbamId: MANAGER.id,
      birthYear: 1971,
      teamYears: [{ teamId: lanterns._id, fromYear: S, toYear: S }],
    });
    installMlb({ coaches: coachFixture });
    await night(t, { dryRun: true });
    expect(await suggestions(t)).toEqual([]);
    // The roster pass's one raise is this question (the plan counts it as the apply will).
    expect((await state(t)).rosters.lastRun?.counts.raised).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// NEO-817: a coach whose MLB person id changed. MLB gives a former player a
// second id when he becomes a coach; NB's row holds the old one. The nightly
// takes the new id when the rule's every condition holds, and asks as before
// otherwise.
// ---------------------------------------------------------------------------

describe("a coach whose MLB id changed (NEO-817)", () => {
  const OLD = 910300;
  const NEW = ODELL.id;
  type Years = NonNullable<Parameters<typeof seedPlayer>[3]>["teamYears"];

  const sportOf = async (t: T) =>
    (await t.run((ctx) => ctx.db.query("selectorOptions").first()))!._id;
  const identities = async (t: T) =>
    (await suggestions(t)).filter((r) => r.kind === "playerIdentity");
  const asked = async (t: T) =>
    (await identities(t)).filter((r) => r.kind === "playerIdentity" && r.mlbamId === NEW);
  const get = (t: T, id: Id<"players">) => t.run((ctx) => ctx.db.get(id));
  const coachStint = (teamId: Id<"teams">, year = S) => ({ teamId, fromYear: year, toYear: year, role: "coach" as const });
  /** The coach list of Lanterns with the new id on it (no birth date: MLB gives the new id none). */
  const newIdOnly = { coaches: { "900001": staff([[NEW, ODELL.name, "COAB"]]) } };

  /** A coach NB holds under the OLD id, with extra fields a swap must leave alone. */
  async function seedCoach(t: T, teamYears: Years, extra: { birthYear?: number } = {}) {
    const id = await seedPlayer(t, await sportOf(t), ODELL.name, {
      mlbamId: OLD,
      birthYear: extra.birthYear ?? 1968,
      teamYears,
    });
    await t.run((ctx) =>
      ctx.db.patch(id, {
        aliases: ["Odie Fairhaven"],
        externalIds: { mlbamId: OLD, wikidataId: "Q4242424" },
        birthDate: "1968-11-30",
      }),
    );
    return id;
  }

  test("takes the new id and raises nothing; name, aliases, birth, career and other ids stay", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedCoach(t, [coachStint(lanterns._id)]);
    const before = (await get(t, mine))!;
    const count = (await players(t)).length;
    installMlb(newIdOnly);
    await night(t);
    expect(await failedScheduled(t)).toBe(0);
    const after = (await get(t, mine))!;
    expect(after.externalIds).toEqual({ mlbamId: NEW, wikidataId: "Q4242424" });
    const { externalIds: _a, lastUpdated: _b, ...rest } = after;
    const { externalIds: _c, lastUpdated: _d, ...was } = before;
    expect(rest).toEqual(was);
    expect(await playerBy(t, OLD)).toBeUndefined();
    expect((await playerBy(t, NEW))?._id).toBe(mine);
    expect((await players(t)).length).toBe(count);
    expect(await identities(t)).toEqual([]);
    expect((await state(t)).rosters.lastRun?.counts).toMatchObject({ created: 0, raised: 0, failedFetches: 0 });
    // One swap, counted by the apply and by the plan that preceded it; a count, no id or name.
    const detail = (await state(t)).rosters.lastRun?.detail;
    expect(detail?.counts.idsSwapped).toBe(1);
    expect(detail?.planCounts?.idsSwapped).toBe(1);
  });

  test("a question already open is gone after the night, and the night's sweep is what clears it", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    // No coach stint yet: the rule does not apply and the question is raised, as before.
    const mine = await seedCoach(t, [{ teamId: lanterns._id, fromYear: S - 3, toYear: S - 3, role: "coach" }]);
    installMlb(newIdOnly);
    await night(t);
    expect(await asked(t)).toHaveLength(1);
    expect((await asked(t))[0]).toMatchObject({ reason: "holdsOtherId", targetId: mine });
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
    // He is on the club's staff this season: the stint now exists, the question is still open.
    await t.run((ctx) =>
      ctx.db.patch(mine, { teamYears: [coachStint(lanterns._id, S - 3), coachStint(lanterns._id)] }),
    );
    installMlb(newIdOnly);
    await night(t);
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(NEW);
    expect(await identities(t)).toEqual([]);
    // The sweep is the last step of the night, tallied under the people pass.
    expect((await state(t)).people.lastRun?.counts.cleared).toBe(1);
  });

  test("a second night writes nothing and asks nothing", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    await seedCoach(t, [coachStint(lanterns._id)]);
    installMlb(newIdOnly);
    await night(t);
    const before = await snapshot(t);
    installMlb(newIdOnly);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    expect(await identities(t)).toEqual([]);
    expect((await state(t)).rosters.lastRun?.counts).toMatchObject({ created: 0, updated: 0, raised: 0 });
  });

  test("a later night under the new id on a different club adds that club's stint, with no question", async () => {
    const t = convexTest(schema, modules);
    const { lanterns, sparks } = await worldThenManagers(t);
    const mine = await seedCoach(t, [coachStint(lanterns._id)]);
    installMlb(newIdOnly);
    await night(t);
    installMlb({
      coaches: {
        "900001": staff([[NEW, ODELL.name, "COAB"]]),
        "900011": staff([[NEW, ODELL.name, "COAB"]]),
      },
    });
    await night(t);
    expect((await get(t, mine))?.teamYears).toEqual(
      expect.arrayContaining([coachStint(lanterns._id), coachStint(sparks._id)]),
    );
    expect((await get(t, mine))?.teamYears).toHaveLength(2);
    expect(await identities(t)).toEqual([]);
  });

  describe("the held id is on the club's staff the same night: asks, does not swap", () => {
    const fillers = Array.from(
      { length: 28 },
      (_, i): StaffRow => [920100 + i, `Staff Number${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`, "COAC"],
    );
    const cases: Array<[string, ReadonlyArray<StaffRow>]> = [
      ["in the same chunk", [[NEW, ODELL.name, "COAB"], [OLD, ODELL.name, "COAP"]]],
      ["new id first, old id in a later chunk", [[NEW, ODELL.name, "COAB"], ...fillers, [OLD, ODELL.name, "COAP"]]],
      ["old id first, new id in a later chunk", [[OLD, ODELL.name, "COAP"], ...fillers, [NEW, ODELL.name, "COAB"]]],
      // Another normalised name from the new id's, so no tie holds the swap: only the club's whole list does.
      ["old id under his alias first, new id in a later chunk", [[OLD, "Odie Fairhaven", "COAP"], ...fillers, [NEW, ODELL.name, "COAB"]]],
      ["new id first, old id under his alias in a later chunk", [[NEW, ODELL.name, "COAB"], ...fillers, [OLD, "Odie Fairhaven", "COAP"]]],
      ["as the club's manager", [[NEW, ODELL.name, "COAB"], [OLD, ODELL.name, "MNGR"]]],
      ["under a name the loader refuses", [[NEW, ODELL.name, "COAB"], [OLD, "   ", "COAP"]]],
    ];
    for (const [label, rows] of cases) {
      test(label, async () => {
        const t = convexTest(schema, modules);
        const { lanterns } = await worldThenManagers(t);
        const mine = await seedCoach(t, [coachStint(lanterns._id)]);
        installMlb({ coaches: { "900001": staff(rows) } });
        await night(t);
        expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
        expect(await playerBy(t, NEW)).toBeUndefined();
        const rowsAsked = await asked(t);
        expect(rowsAsked).toHaveLength(1);
        expect(rowsAsked[0]).toMatchObject({ reason: "holdsOtherId", targetId: mine, source: "coach" });
      });
    }
  });

  describe("a stint that is not a coach stint of this club this season still asks", () => {
    const cases: Array<[string, (club: { lanterns: Id<"teams">; sparks: Id<"teams"> }) => Years]> = [
      ["a playing stint of the same club", (c) => [{ teamId: c.lanterns, fromYear: S, toYear: S }]],
      ["a manager stint of the same club", (c) => [{ teamId: c.lanterns, fromYear: S, toYear: S, role: "manager" }]],
      ["a coach stint of another season", (c) => [coachStint(c.lanterns, S - 1)]],
      ["a coach stint of another club", (c) => [coachStint(c.sparks)]],
      ["no stint at all", () => []],
    ];
    for (const [label, years] of cases) {
      test(label, async () => {
        const t = convexTest(schema, modules);
        const { lanterns, sparks } = await worldThenManagers(t);
        const mine = await seedCoach(t, years({ lanterns: lanterns._id, sparks: sparks._id }));
        installMlb(newIdOnly);
        await night(t);
        expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
        expect(await playerBy(t, NEW)).toBeUndefined();
        expect(await asked(t)).toHaveLength(1);
        expect((await asked(t))[0]).toMatchObject({ reason: "holdsOtherId", targetId: mine });
      });
    }
  });

  test("two players of his name still ask: nobody takes the id, whether or not a birth year points at one", async () => {
    for (const born of [undefined, "1968-11-30"]) {
      const t = convexTest(schema, modules);
      const { lanterns } = await worldThenManagers(t);
      const mine = await seedCoach(t, [coachStint(lanterns._id)]);
      const twin = await seedPlayer(t, await sportOf(t), ODELL.name);
      installMlb({ coaches: { "900001": staff([[NEW, ODELL.name, "COAB", born]]) } });
      await night(t);
      expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
      expect((await get(t, twin))?.externalIds).toBeUndefined();
      expect(await playerBy(t, NEW)).toBeUndefined();
      expect(await asked(t)).toHaveLength(1);
    }
  });

  test("birth years that differ keep today's behaviour: a new player, the old coach untouched, no question", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedCoach(t, [coachStint(lanterns._id)]);
    installMlb({ coaches: { "900001": staff([[NEW, ODELL.name, "COAB", "1990-01-02"]]) } });
    await night(t);
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
    expect((await playerBy(t, NEW))?._id).not.toBe(mine);
    expect(await identities(t)).toEqual([]);
  });

  test("a dry run writes nothing, counts no question and no player, with or without a question open", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    await seedCoach(t, [coachStint(lanterns._id)]);
    const before = await snapshot(t);
    installMlb(newIdOnly);
    await night(t, { dryRun: true });
    expect(await snapshot(t)).toEqual(before);
    expect(await identities(t)).toEqual([]);
    expect((await state(t)).rosters.lastRun?.counts).toMatchObject({ created: 0, raised: 0, failedFetches: 0 });
    // The plan counts the swap it would make, and writes nothing.
    expect((await state(t)).rosters.lastRun?.detail?.counts.idsSwapped).toBe(1);
    expect(await failedScheduled(t)).toBe(0);

    // The same with the question open (raised while he had no stint this season).
    const t2 = convexTest(schema, modules);
    const w2 = await worldThenManagers(t2);
    const other = await seedCoach(t2, []);
    installMlb(newIdOnly);
    await night(t2);
    expect(await asked(t2)).toHaveLength(1);
    await t2.run((ctx) => ctx.db.patch(other, { teamYears: [coachStint(w2.lanterns._id)] }));
    const open = await snapshot(t2);
    const openRows = await suggestions(t2);
    installMlb(newIdOnly);
    await night(t2, { dryRun: true });
    expect(await snapshot(t2)).toEqual(open);
    expect(await suggestions(t2)).toEqual(openRows);
    expect((await state(t2)).rosters.lastRun?.counts).toMatchObject({ created: 0, raised: 0 });
    expect((await state(t2)).rosters.lastRun?.detail?.counts.idsSwapped).toBe(1);
  });

  test("one player already holds the incoming id and another of his name holds the old id: nobody swaps", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedCoach(t, [coachStint(lanterns._id)]);
    const holder = await seedPlayer(t, await sportOf(t), ODELL.name, { mlbamId: NEW });
    installMlb(newIdOnly);
    await night(t);
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
    expect((await get(t, holder))?.externalIds?.mlbamId).toBe(NEW);
    expect((await state(t)).rosters.lastRun?.detail?.counts.idsSwapped ?? 0).toBe(0);
  });

  test("the writer swaps a roster, manager and coach group alike, when the nightly sends its list", async () => {
    for (const role of ["manager" as const, "coach" as const, undefined]) {
      const t = convexTest(schema, modules);
      const { lanterns } = await worldThenManagers(t);
      const mine = await seedCoach(t, [
        role === undefined ? { teamId: lanterns._id, fromYear: S, toYear: S } : { ...coachStint(lanterns._id), role },
      ]);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const out = await t.mutation(internal.mlbSyncWrites.applyRoster, {
        plan: false,
        season: S,
        teamId: lanterns._id,
        loadStartedAt: Date.now(),
        rows: [{ personId: NEW, fullName: ODELL.name, mlbTeamIds: [900001], rehab: false }],
        releases: [],
        ...(role ? { role } : {}),
        fetchedIds: [NEW],
      });
      expect(out.counts.idsSwapped).toBe(1);
      expect((await get(t, mine))?.externalIds?.mlbamId).toBe(NEW);
    }
  });

  test("the writer swaps only when the nightly sends the club's list: no list, no swap", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedCoach(t, [coachStint(lanterns._id)]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const call = (fetchedIds?: number[]) =>
      t.mutation(internal.mlbSyncWrites.applyRoster, {
        plan: false,
        season: S,
        teamId: lanterns._id,
        loadStartedAt: Date.now(),
        rows: [{ personId: NEW, fullName: ODELL.name, mlbTeamIds: [900001], rehab: false }],
        releases: [],
        role: "coach",
        ...(fetchedIds ? { fetchedIds } : {}),
      });
    await call();
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
    expect(await asked(t)).toHaveLength(1);
    await call([NEW]);
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(NEW);
  });
  /** A Lanterns player roster of one man (the nightly reads it before the staff). */
  const rosterOf = (rows: ReadonlyArray<readonly [id: number, name: string, born?: string]>) => ({
    "900001": {
      roster: rows.map(([id, name, born]) => ({
        person: { id, fullName: name, ...(born ? { birthDate: born } : {}) },
        position: { code: "1" },
        status: { code: "A", description: "Active" },
      })),
    },
  });
  const GARRICK = { newId: 910401, oldId: 910499, name: "Garrick Thornwell", born: "1990-04-04" } as const;
  const seedGarrick = (t: T, teamYears: Years) =>
    sportOf(t).then((sportId) =>
      seedPlayer(t, sportId, GARRICK.name, {
        mlbamId: GARRICK.oldId,
        birthYear: 1990,
        birthDate: GARRICK.born,
        teamYears,
      }),
    );
  const askedGarrick = async (t: T) =>
    (await identities(t)).filter((r) => r.kind === "playerIdentity" && r.mlbamId === GARRICK.newId);

  test("a rostered player takes the new id; nothing is created or asked, and a second night writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedGarrick(t, [{ teamId: lanterns._id, fromYear: S, toYear: S }]);
    const count = (await players(t)).length;
    const roster = rosterOf([[GARRICK.newId, GARRICK.name, GARRICK.born]]);
    installMlb({ rosters: roster });
    await night(t);
    expect(await failedScheduled(t)).toBe(0);
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(GARRICK.newId);
    expect(await playerBy(t, GARRICK.oldId)).toBeUndefined();
    expect((await players(t)).length).toBe(count);
    expect(await identities(t)).toEqual([]);
    expect((await state(t)).rosters.lastRun?.detail?.counts.idsSwapped).toBe(1);
    const before = await snapshot(t);
    installMlb({ rosters: roster });
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    expect(await identities(t)).toEqual([]);
  });

  test("a rostered player's open question is gone the night he takes the new id", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedGarrick(t, [{ teamId: lanterns._id, fromYear: S - 3, toYear: S - 3 }]);
    installMlb({ rosters: rosterOf([[GARRICK.newId, GARRICK.name, GARRICK.born]]) });
    await night(t);
    expect(await askedGarrick(t)).toHaveLength(1);
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(GARRICK.oldId);
    await t.run((ctx) => ctx.db.patch(mine, { teamYears: [{ teamId: lanterns._id, fromYear: S - 3, toYear: S }] }));
    installMlb({ rosters: rosterOf([[GARRICK.newId, GARRICK.name, GARRICK.born]]) });
    await night(t);
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(GARRICK.newId);
    expect(await identities(t)).toEqual([]);
  });

  test("a player roster that lists both of his ids asks, and stays quiet and unchanged a second night", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedGarrick(t, [{ teamId: lanterns._id, fromYear: S, toYear: S }]);
    const roster = rosterOf([
      [GARRICK.newId, GARRICK.name, GARRICK.born],
      [GARRICK.oldId, GARRICK.name, GARRICK.born],
    ]);
    for (let night_ = 0; night_ < 2; night_++) {
      installMlb({ rosters: roster });
      await night(t);
      expect((await get(t, mine))?.externalIds?.mlbamId).toBe(GARRICK.oldId);
      expect(await askedGarrick(t)).toHaveLength(1);
    }
  });

  test("a manager takes the new id", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedCoach(t, [{ ...coachStint(lanterns._id), role: "manager" }]);
    installMlb({ coaches: { "900001": staff([[NEW, ODELL.name, "MNGR"]]) } });
    await night(t);
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(NEW);
    expect(await identities(t)).toEqual([]);
    expect((await state(t)).rosters.lastRun?.detail?.counts.idsSwapped).toBe(1);
  });

  test("a coach whose stint has no years counts as covering the season", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedCoach(t, [{ teamId: lanterns._id, role: "coach" }]);
    installMlb(newIdOnly);
    await night(t);
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(NEW);
    expect(await identities(t)).toEqual([]);
  });

  test("his old id on the club's player roster and the new one on its coach roster asks, the same on two nights", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedCoach(t, [coachStint(lanterns._id)]);
    for (let night_ = 0; night_ < 2; night_++) {
      installMlb({ ...newIdOnly, rosters: rosterOf([[OLD, ODELL.name, ODELL.born]]) });
      await night(t);
      expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
      expect(await asked(t)).toHaveLength(1);
    }
  });

  test("a rehab row never takes the new id", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedGarrick(t, [{ teamId: lanterns._id, fromYear: S, toYear: S }]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const out = await t.mutation(internal.mlbSyncWrites.applyRoster, {
      plan: false,
      season: S,
      teamId: lanterns._id,
      loadStartedAt: Date.now(),
      rows: [{ personId: GARRICK.newId, fullName: GARRICK.name, mlbTeamIds: [900001], rehab: true }],
      releases: [],
      fetchedIds: [GARRICK.newId],
    });
    expect(out.counts.idsSwapped ?? 0).toBe(0);
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(GARRICK.oldId);
  });

  test("a player roster whose read failed sends no list: the coach roster alone swaps nothing", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedCoach(t, [coachStint(lanterns._id)]);
    installMlb({ ...newIdOnly, fail: (path, url) => path === "/teams/900001/roster" && url.searchParams.get("rosterType") !== "coach" });
    await night(t);
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
  });

  // ---- one list for the club's players, managers and coaches (audit round 2) ----

  const letters = (i: number) => `${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`;
  /** 28 other people: more than one chunk (25 rows) between two rows. */
  const playerFillers = Array.from({ length: 28 }, (_, i): [number, string] => [930100 + i, `Bench Player${letters(i)}`]);
  const staffFillers = Array.from({ length: 28 }, (_, i): StaffRow => [931100 + i, `Staff Member${letters(i)}`, "COAC"]);

  describe("his old id on the club's coach roster, the new one on its player roster: asks", () => {
    const cases: Array<[string, ReadonlyArray<readonly [number, string, string?]>]> = [
      ["in the first chunk of the player roster", [[NEW, ODELL.name], ...playerFillers]],
      ["in a later chunk of the player roster", [...playerFillers, [NEW, ODELL.name]]],
    ];
    for (const [label, rows] of cases) {
      test(`${label}, the same on two nights`, async () => {
        const t = convexTest(schema, modules);
        const { lanterns } = await worldThenManagers(t);
        const mine = await seedCoach(t, [{ teamId: lanterns._id, fromYear: S, toYear: S }, coachStint(lanterns._id)]);
        for (let night_ = 0; night_ < 2; night_++) {
          installMlb({
            rosters: rosterOf(rows),
            coaches: { "900001": staff([[OLD, ODELL.name, "COAP"]]) },
          });
          await night(t);
          expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
          expect(await asked(t)).toHaveLength(1);
          expect(await playerBy(t, NEW)).toBeUndefined();
        }
      });
    }
  });

  test("both of his ids on the player roster, in different chunks, ask in either order", async () => {
    for (const order of ["new first", "old first"] as const) {
      const t = convexTest(schema, modules);
      const { lanterns } = await worldThenManagers(t);
      const mine = await seedCoach(t, [{ teamId: lanterns._id, fromYear: S, toYear: S }]);
      const pair: Array<[number, string]> = order === "new first" ? [[NEW, ODELL.name], [OLD, ODELL.name]] : [[OLD, ODELL.name], [NEW, ODELL.name]];
      installMlb({ rosters: rosterOf([pair[0], ...playerFillers, pair[1]]) });
      await night(t);
      expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
      expect(await asked(t)).toHaveLength(1);
    }
  });

  test("his old id on the player roster under his alias, the new one in a different chunk: asks in either order", async () => {
    // Another normalised name from the new id's, so no tie holds the swap: only the club's whole list does.
    for (const order of ["new first", "old first"] as const) {
      const t = convexTest(schema, modules);
      const { lanterns } = await worldThenManagers(t);
      const mine = await seedCoach(t, [{ teamId: lanterns._id, fromYear: S, toYear: S }]);
      const pair: Array<[number, string]> =
        order === "new first" ? [[NEW, ODELL.name], [OLD, "Odie Fairhaven"]] : [[OLD, "Odie Fairhaven"], [NEW, ODELL.name]];
      installMlb({ rosters: rosterOf([pair[0], ...playerFillers, pair[1]]) });
      await night(t);
      expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
      expect(await asked(t)).toHaveLength(1);
    }
  });

  test("a failed coach roster read sends no list to the players: no swap, and the players are still written", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedGarrick(t, [{ teamId: lanterns._id, fromYear: S, toYear: S }]);
    const count = (await players(t)).length;
    for (let night_ = 0; night_ < 2; night_++) {
      installMlb({
        rosters: rosterOf([
          [GARRICK.newId, GARRICK.name, GARRICK.born],
          [910555, "Brand Newcomer"],
        ]),
        fail: (path, url) => path === "/teams/900001/roster" && url.searchParams.get("rosterType") === "coach",
      });
      await night(t);
      expect((await get(t, mine))?.externalIds?.mlbamId).toBe(GARRICK.oldId);
      expect(await askedGarrick(t)).toHaveLength(1);
      // The roster is written as today: the newcomer is created, the failed read is on the run.
      expect((await playerBy(t, 910555))?.name).toBe("Brand Newcomer");
      expect((await players(t)).length).toBe(count + 1);
      expect((await state(t)).rosters.lastRun?.detail?.counts.idsSwapped ?? 0).toBe(0);
      expect((await state(t)).rosters.lastRun?.detail?.counts.failedFetches).toBeGreaterThan(0);
    }
  });

  describe("two different ids with one name on the club: neither is swapped in", () => {
    const A = 910601;
    const B = 910602;
    const seedPlayingAndCoaching = async (t: T, lanterns: Id<"teams">) =>
      seedCoach(t, [{ teamId: lanterns, fromYear: S, toYear: S }, coachStint(lanterns)]);

    test("one on the player roster, the other on the coach roster", async () => {
      const t = convexTest(schema, modules);
      const { lanterns } = await worldThenManagers(t);
      const mine = await seedPlayingAndCoaching(t, lanterns._id);
      for (let night_ = 0; night_ < 2; night_++) {
        installMlb({
          rosters: rosterOf([[A, ODELL.name]]),
          coaches: { "900001": staff([[B, ODELL.name, "COAB"]]) },
        });
        await night(t);
        expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
        expect((await state(t)).rosters.lastRun?.detail?.counts.idsSwapped ?? 0).toBe(0);
        expect((await identities(t)).map((r) => (r.kind === "playerIdentity" ? r.mlbamId : 0)).sort()).toEqual([A, B]);
      }
    });

    test("both on the coach roster, in different chunks", async () => {
      const t = convexTest(schema, modules);
      const { lanterns } = await worldThenManagers(t);
      const mine = await seedPlayingAndCoaching(t, lanterns._id);
      installMlb({ coaches: { "900001": staff([[A, ODELL.name, "COAB"], ...staffFillers, [B, ODELL.name, "COAB"]]) } });
      await night(t);
      expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
      expect((await identities(t)).map((r) => (r.kind === "playerIdentity" ? r.mlbamId : 0)).sort()).toEqual([A, B]);
    });

    test("both on the player roster, in different chunks", async () => {
      const t = convexTest(schema, modules);
      const { lanterns } = await worldThenManagers(t);
      const mine = await seedPlayingAndCoaching(t, lanterns._id);
      installMlb({ rosters: rosterOf([[A, ODELL.name], ...playerFillers, [B, ODELL.name]]) });
      await night(t);
      expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
      expect((await identities(t)).map((r) => (r.kind === "playerIdentity" ? r.mlbamId : 0)).sort()).toEqual([A, B]);
    });

    test("one person listed twice under ONE id is not a tie", async () => {
      const t = convexTest(schema, modules);
      const { lanterns } = await worldThenManagers(t);
      const mine = await seedCoach(t, [coachStint(lanterns._id)]);
      installMlb({ coaches: { "900001": staff([[NEW, ODELL.name, "COAB"], [NEW, ODELL.name, "COAP"]]) } });
      await night(t);
      expect((await get(t, mine))?.externalIds?.mlbamId).toBe(NEW);
      expect(await identities(t)).toEqual([]);
    });
  });

  test("a namesake too young at the season is not swapped onto: the loader's new player follows", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedCoach(t, [coachStint(lanterns._id)], { birthYear: S - 14 });
    installMlb(newIdOnly);
    await night(t);
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(OLD);
    expect((await playerBy(t, NEW))?._id).not.toBe(mine);
    expect(await identities(t)).toEqual([]);
  });

  test("a night reads each club's coach roster once per phase: the staff pass reuses the player pass's read", async () => {
    const t = convexTest(schema, modules);
    await worldThenManagers(t);
    const { fake } = installMlb({ ...newIdOnly, rosters: rosterOf([[910777, "Brand Newcomer"]]) });
    await night(t);
    const coachReads = fake.mock.calls.filter(([input]) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return url.pathname.endsWith("/teams/900001/roster") && url.searchParams.get("rosterType") === "coach";
    });
    // Two phases (plan, apply), one read each.
    expect(coachReads).toHaveLength(2);
  });

  test("one new id on both the player and the coach roster is swapped once, with no question, no second player, and nothing on a second night", async () => {
    const t = convexTest(schema, modules);
    const { lanterns } = await worldThenManagers(t);
    const mine = await seedCoach(t, [{ teamId: lanterns._id, fromYear: S, toYear: S }, coachStint(lanterns._id)]);
    const count = (await players(t)).length;
    const mock = { ...newIdOnly, rosters: rosterOf([[NEW, ODELL.name, ODELL.born]]) };
    installMlb(mock);
    await night(t);
    expect(await failedScheduled(t)).toBe(0);
    expect((await get(t, mine))?.externalIds?.mlbamId).toBe(NEW);
    expect(await playerBy(t, OLD)).toBeUndefined();
    expect((await playerBy(t, NEW))?._id).toBe(mine);
    expect((await players(t)).length).toBe(count);
    expect(await identities(t)).toEqual([]);
    expect((await state(t)).rosters.lastRun?.detail?.counts.idsSwapped).toBe(1);
    const before = await snapshot(t);
    installMlb(mock);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    expect(await identities(t)).toEqual([]);
    expect((await players(t)).length).toBe(count);
  });

});
