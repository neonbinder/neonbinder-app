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
      role?: "manager";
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
  test("runs daily at 10:00 UTC through mlbSync.nightly", () => {
    const job = crons.crons["sync MLB teams, rosters and people"];
    expect(job).toBeDefined();
    expect(job.schedule).toEqual({ type: "daily", hourUTC: 10, minuteUTC: 0 });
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
  test("a manager and an interim manager are created with a manager stint; coaches are skipped; a repeated row is one", async () => {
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
    // Bench coach, associate manager, pitching coach, hitting coach, coordinators: none.
    for (const coach of [910202, 910203, 910204, 910207, 910209, 910210]) {
      expect(await playerBy(t, coach)).toBeUndefined();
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
    // The plan counted them though: three managers would be created.
    expect((await state(t)).rosters.lastRun?.counts.created).toBe(3);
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
    // Two other managers (the interim, Sparks') are new; he is not duplicated.
    expect((await players(t)).length).toBe(before + 2);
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
