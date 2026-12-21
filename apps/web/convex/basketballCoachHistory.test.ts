/**
 * NEO-834 (A5) - the one-time NBA and WNBA head-coach history on convex-test,
 * with ESPN's core API and the roster-label HEADs answered by a stubbed `fetch`
 * (nothing reaches the network). Every person, club and id is invented (coach
 * and team ids >= 9000000). The NBA's stint year 2013 is ESPN's label 2014; the
 * WNBA's label is its year.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId, sourceIdsOfPlayer } from "./lib/playerSourceIds";
import { basketballSyncIo } from "./basketballSync";
import { CARRY_CAPS } from "./lib/mlbSync/carryCaps";
import { emptyCounts } from "./lib/mlbSync/runCounts";
import type { PlayerSourceSlot } from "./lib/sourceSlots";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

// The action keeps the env it started with while each mutation reads it fresh: `actionFlag`
// is what the history action sees (undefined = the real env), so a test can leave it ON while
// the apply mutations, which read process.env themselves, find it off.
// `afterApply` runs once a real (not plan) applyCoaches write has landed, so a test can cut the flag between two teams.
const flagView = vi.hoisted(() => ({
  actionFlag: undefined as boolean | undefined,
  afterApply: undefined as ((args: { season: number; teamCode: string }) => void) | undefined,
}));
vi.mock("./basketballSyncWrites", async (importOriginal) => {
  const real = await importOriginal<typeof import("./basketballSyncWrites")>();
  const applyCoaches = Object.assign(() => undefined, real.applyCoaches, {
    _handler: async (ctx: unknown, args: { plan: boolean; season: number; teamCode: string }) => {
      const out = await (real.applyCoaches as unknown as { _handler: (c: unknown, a: unknown) => Promise<unknown> })._handler(ctx, args);
      if (!args.plan) flagView.afterApply?.(args);
      return out;
    },
  });
  return { ...real, applyCoaches, basketballFlagOn: () => flagView.actionFlag ?? real.basketballFlagOn() };
});

type T = ReturnType<typeof convexTest>;
type League = "nba" | "wnba";

/** 2026-12-14: the NBA's newest label is 2027 (stint 2026), the WNBA's 2026. */
const NOW = Date.UTC(2026, 11, 14, 12, 0);

type CoachAnswer = string[] | number;
type World = {
  labels: Record<League, number | null>;
  windows: Record<League, { start: string; end: string } | number>;
  /** `league:label:team` -> the coach ids ESPN lists, or an HTTP status. */
  lists: Record<string, CoachAnswer>;
  /** Coach id -> the detail ESPN gives (any season's). */
  coaches: Record<string, { first: string; last: string; dob?: string }>;
};

const emptyWorld = (): World => ({
  labels: { nba: 2027, wnba: 2026 },
  windows: {
    nba: { start: "2026-10-20T07:00Z", end: "2027-04-12T06:59Z" },
    wnba: { start: "2026-05-16T07:00Z", end: "2026-09-20T06:59Z" },
  },
  lists: {},
  coaches: {},
});

function installEspn(world: World, onRequest?: (pathname: string) => void) {
  const calls: string[] = [];
  const fake = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.pathname}`);
    onRequest?.(url.pathname);
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

    const file = /\/espn_(nba|wnba)_rosters\/rosters_(\d+)\.csv$/.exec(url.pathname);
    if (file) {
      const ok = world.labels[file[1] as League] === Number(file[2]);
      return ok ? new Response(null, { status: 200 }) : new Response("nope", { status: 404 });
    }
    const season = /\/leagues\/(nba|wnba)\/seasons\/(\d+)\/types\/2$/.exec(url.pathname);
    if (season) {
      const w = world.windows[season[1] as League];
      if (typeof w === "number") return new Response("nope", { status: w });
      return json({ id: "2", type: 2, startDate: w.start, endDate: w.end });
    }
    const list = /\/leagues\/(nba|wnba)\/seasons\/(\d+)\/teams\/(\d+)\/coaches$/.exec(url.pathname);
    if (list) {
      const answer = world.lists[`${list[1]}:${list[2]}:${list[3]}`] ?? [];
      if (typeof answer === "number") return new Response("nope", { status: answer });
      return json({
        count: answer.length,
        items: answer.map((id) => ({
          $ref: `http://sports.core.api.espn.com/v2/sports/basketball/leagues/${list[1]}/seasons/${list[2]}/coaches/${id}?lang=en`,
        })),
      });
    }
    const detail = /\/leagues\/(nba|wnba)\/seasons\/(\d+)\/coaches\/(\d+)$/.exec(url.pathname);
    if (detail) {
      const c = world.coaches[detail[3]];
      if (!c) return new Response("nope", { status: 404 });
      return json({
        id: detail[3],
        firstName: c.first,
        lastName: c.last,
        ...(c.dob ? { dateOfBirth: c.dob } : {}),
      });
    }
    return new Response("nope", { status: 404 });
  });
  vi.stubGlobal("fetch", fake);
  return { calls, fake };
}

beforeEach(() => {
  vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true");
  vi.stubEnv("ALLOW_BULK_LOAD", "true");
  // Dev and previews carry this; production does not (and then needs `confirmProd`).
  vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
  basketballSyncIo.now = () => NOW;
});
afterEach(() => {
  flagView.actionFlag = undefined;
  flagView.afterApply = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  basketballSyncIo.now = () => Date.now();
});

async function seedWorld(t: T, extra: { eraFrom?: number } = {}) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Basketball",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const team = (name: string, externalIds: { espnNbaTeamId?: string; espnWnbaTeamId?: string }, from?: number) =>
      ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        externalIds,
        ...(from !== undefined ? { yearsActive: { from } } : {}),
        lastUpdated: 1_700_000_000_000,
      });
    return {
      sportId,
      foxes: await team("Harbor Foxes", { espnNbaTeamId: "9000101" }),
      herons: await team("Lakeview Herons", { espnNbaTeamId: "9000102" }),
      // A club the NB row says began in 2020: no era row holds its id for an earlier season.
      newcomers: await team("Gale Newcomers", { espnNbaTeamId: "9000104" }, extra.eraFrom ?? 2020),
      wrens: await team("Prairie Wrens", { espnWnbaTeamId: "9000101" }),
      larks: await team("Summit Larks", { espnWnbaTeamId: "9000103" }),
    } as {
      sportId: Id<"selectorOptions">;
      foxes: Id<"teams">;
      herons: Id<"teams">;
      newcomers: Id<"teams">;
      wrens: Id<"teams">;
      larks: Id<"teams">;
    };
  });
}

const scheduled = (t: T) => t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());

async function settle(t: T) {
  for (let i = 0; i < 400; i++) {
    await drainScheduled(t);
    const open = (await scheduled(t)).filter((s) => s.state.kind === "pending" || s.state.kind === "inProgress");
    if (open.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("The history chain did not finish.");
}

type Args = { league: League; fromSeason: number; toSeason: number; dryRun?: boolean; loadStartedAt?: number };
async function run(t: T, args: Args) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = await t.action(internal.basketballCoachHistory.start, { confirm: "BULK_LOAD", ...args });
  await settle(t);
  return started;
}

const record = (t: T, league: League) => t.query(internal.basketballCoachHistory.readHistory, { league });

const holderOf = (t: T, slot: PlayerSourceSlot, value: string) =>
  t.run(async (ctx) => {
    const rows = await ctx.db
      .query("playerSourceIds")
      .withIndex("by_slot_and_value", (q) => q.eq("slot", slot).eq("value", value))
      .collect();
    return rows.length === 1 ? await ctx.db.get(rows[0].playerId) : null;
  });

const tables = (t: T) =>
  t.run(async (ctx) => ({
    players: (await ctx.db.query("players").collect()).map(({ lastUpdated: _l, ...r }) => r),
    sourceIds: await ctx.db.query("playerSourceIds").collect(),
    suggestions: (await ctx.db.query("mlbSyncSuggestions").collect()).map(({ _creationTime: _c, ...r }) => r),
    teams: (await ctx.db.query("teams").collect()).map(({ lastUpdated: _l, ...r }) => r),
  }));

/** The NBA: Rowena coaches the Foxes in 2013-14 and 2014-15, Ewan the Herons in 2014-15; 2013-14 lists none for the Herons. */
function nbaWorld(): World {
  const w = emptyWorld();
  w.lists["nba:2014:9000101"] = ["9100001"];
  w.lists["nba:2015:9000101"] = ["9100001"];
  w.lists["nba:2015:9000102"] = ["9100002"];
  w.coaches["9100001"] = { first: "Rowena", last: "Thistledown", dob: "1970-02-03T08:00Z" };
  w.coaches["9100002"] = { first: "Ewan", last: "Marlowe" };
  return w;
}

describe("basketballCoachHistory: the gates", () => {
  test("a real run needs the arming flag, the production phrase and the sync flag; nothing is fetched or leased", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installEspn(nbaWorld());
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    await expect(
      t.action(internal.basketballCoachHistory.start, { confirm: "BULK_LOAD", league: "nba", fromSeason: 2013, toSeason: 2013 }),
    ).rejects.toThrow(/not armed/);
    await expect(
      t.action(internal.basketballCoachHistory.start, { confirm: "nope", league: "nba", fromSeason: 2013, toSeason: 2013, dryRun: true }),
    ).rejects.toThrow(/BULK_LOAD/);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(
      t.action(internal.basketballCoachHistory.start, { confirm: "BULK_LOAD", league: "nba", fromSeason: 2013, toSeason: 2013 }),
    ).rejects.toThrow(/BASKETBALL_COACH_HISTORY_PROD/);
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
    expect(
      await t.action(internal.basketballCoachHistory.start, { confirm: "BULK_LOAD", league: "nba", fromSeason: 2013, toSeason: 2013 }),
    ).toEqual({ started: false, reason: "BASKETBALL_SYNC_ENABLED is not true." });
    expect(fake).not.toHaveBeenCalled();
    expect(await record(t, "nba")).toBeNull();
  });

  test("the production phrase lets a production run through", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installEspn(nbaWorld());
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const started = await t.action(internal.basketballCoachHistory.start, {
      confirm: "BULK_LOAD",
      confirmProd: "BASKETBALL_COACH_HISTORY_PROD",
      league: "nba",
      fromSeason: 2013,
      toSeason: 2013,
    });
    expect(started.started).toBe(true);
    await settle(t);
  });

  test("seasons before the league's first, out of order, and after the current one are refused", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installEspn(nbaWorld());
    const start = (args: Args) =>
      t.action(internal.basketballCoachHistory.start, { confirm: "BULK_LOAD", dryRun: true, ...args });
    await expect(start({ league: "nba", fromSeason: 1945, toSeason: 1950 })).rejects.toThrow(/at least 1946/);
    await expect(start({ league: "wnba", fromSeason: 1996, toSeason: 2000 })).rejects.toThrow(/at least 1997/);
    await expect(start({ league: "nba", fromSeason: 2014, toSeason: 2013 })).rejects.toThrow(/in order/);
    // The NBA's newest label is 2027 (stint year 2026): 2027 is the next season.
    await expect(start({ league: "nba", fromSeason: 2013, toSeason: 2027 })).rejects.toThrow(/at most 2026/);
    await expect(start({ league: "wnba", fromSeason: 2012, toSeason: 2027 })).rejects.toThrow(/at most 2026/);
  });

  test("the current season is refused until its regular season has started, and allowed after", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = nbaWorld();
    // The newest NBA label's regular season starts in 2027, after now.
    world.windows.nba = { start: "2027-10-20T07:00Z", end: "2028-04-12T06:59Z" };
    const { calls } = installEspn(world);
    await expect(
      t.action(internal.basketballCoachHistory.start, { confirm: "BULK_LOAD", dryRun: true, league: "nba", fromSeason: 2025, toSeason: 2026 }),
    ).rejects.toThrow(/regular season starts 2027-10-20T07:00Z.*Use toSeason 2025/);
    expect(calls.some((c) => c.includes("/teams/"))).toBe(false);
    // The previous season is allowed; so is the current one once its window has opened.
    expect((await run(t, { league: "nba", fromSeason: 2025, toSeason: 2025, dryRun: true })).started).toBe(true);
    world.windows.nba = { start: "2026-10-20T07:00Z", end: "2027-04-12T06:59Z" };
    expect((await run(t, { league: "nba", fromSeason: 2026, toSeason: 2026, dryRun: true })).started).toBe(true);
  });

  test("a failed window read, or a failed label read, starts nothing", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = nbaWorld();
    world.windows.nba = 404;
    installEspn(world);
    const first = await t.action(internal.basketballCoachHistory.start, { confirm: "BULK_LOAD", dryRun: true, league: "nba", fromSeason: 2026, toSeason: 2026 });
    expect(first.started).toBe(false);
    world.labels.wnba = null;
    const second = await t.action(internal.basketballCoachHistory.start, { confirm: "BULK_LOAD", dryRun: true, league: "wnba", fromSeason: 2012, toSeason: 2012 });
    expect(second.started).toBe(false);
    expect(await record(t, "nba")).toBeNull();
  });

  test("a lease held by the nightly refuses the start, and nothing is asked of ESPN for a season", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("basketballSyncState", { pass: "nbaRosters", lease: { runId: "night", expiresAt: Date.now() + 60_000 } }),
    );
    const { calls } = installEspn(nbaWorld());
    const started = await t.action(internal.basketballCoachHistory.start, { confirm: "BULK_LOAD", league: "nba", fromSeason: 2013, toSeason: 2013 });
    expect(started).toEqual({ started: false, reason: "Another basketball sync run holds the lease." });
    expect(calls.some((c) => c.includes("/coaches"))).toBe(false);
    expect(await record(t, "nba")).toBeNull();
  });
});

describe("basketballCoachHistory: a run", () => {
  test("the NBA's stint year 2013 asks ESPN for label 2014 and writes 2013", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { calls } = installEspn(nbaWorld());
    await run(t, { league: "nba", fromSeason: 2013, toSeason: 2013 });
    expect(calls).toContain("GET /v2/sports/basketball/leagues/nba/seasons/2014/teams/9000101/coaches");
    expect(calls).toContain("GET /v2/sports/basketball/leagues/nba/seasons/2014/coaches/9100001");
    expect(calls.some((c) => c.includes("/seasons/2013/"))).toBe(false);
    const rowena = await holderOf(t, "espnNbaCoachId", "9100001");
    expect(rowena?.name).toBe("Rowena Thistledown");
    expect(rowena?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2013, toYear: 2013, role: "manager" }]);
    // The detail's birth date is not passed on: the shared coach path takes none.
    expect(rowena?.birthDate).toBeUndefined();
    const r = await record(t, "nba");
    expect(r?.history).toMatchObject({ done: true, cursor: 2013, dryRun: false, fromSeason: 2013, toSeason: 2013 });
    expect(r?.history?.seasons[0]).toMatchObject({ season: 2013, sourceSeason: 2014, outcome: "ok", coachTeamSeasons: 1 });
    expect(r?.lastRun?.outcome).toBe("ok");
    expect(r?.leaseHeldUntil).toBeUndefined();
    // The WNBA's record is its own row.
    expect(await record(t, "wnba")).toBeNull();
  });

  test("a WNBA season writes its own year and asks ESPN for the same label", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = emptyWorld();
    world.lists["wnba:2013:9000103"] = ["9100004"];
    world.coaches["9100004"] = { first: "Penrose", last: "Hallowell" };
    const { calls } = installEspn(world);
    await run(t, { league: "wnba", fromSeason: 2013, toSeason: 2013 });
    expect(calls).toContain("GET /v2/sports/basketball/leagues/wnba/seasons/2013/teams/9000103/coaches");
    expect((await holderOf(t, "espnWnbaCoachId", "9100004"))?.teamYears).toEqual([
      { teamId: w.larks, fromYear: 2013, toYear: 2013, role: "manager" },
    ]);
    expect((await record(t, "wnba"))?.history?.seasons[0]).toMatchObject({ season: 2013, sourceSeason: 2013 });
    expect(await record(t, "nba")).toBeNull();
  });

  test("a dry run writes nothing but its record, flag or no flag", async () => {
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installEspn(nbaWorld());
    const before = await tables(t);
    expect((await run(t, { league: "nba", fromSeason: 2013, toSeason: 2014, dryRun: true })).started).toBe(true);
    expect(await tables(t)).toEqual(before);
    const r = await record(t, "nba");
    expect(r?.history).toMatchObject({ done: true, cursor: 2014, dryRun: true });
    expect(r?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2013, "ok"], [2014, "ok"]]);
    expect(r?.lastRun?.counts.created).toBeGreaterThan(0);
    expect(r?.lastRun?.detail?.dryRun).toBe(true);
  });

  test("a coach in two seasons becomes one extended stint, his detail is read once, and a rerun writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { calls } = installEspn(nbaWorld());
    await run(t, { league: "nba", fromSeason: 2013, toSeason: 2014 });
    const rowena = await holderOf(t, "espnNbaCoachId", "9100001");
    expect(rowena?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2013, toYear: 2014, role: "manager" }]);
    expect((await holderOf(t, "espnNbaCoachId", "9100002"))?.teamYears).toEqual([
      { teamId: w.herons, fromYear: 2014, toYear: 2014, role: "manager" },
    ]);
    // Cached per coach id within the run: one detail read for two seasons.
    expect(calls.filter((c) => c.endsWith("/coaches/9100001"))).toHaveLength(1);
    const r = await record(t, "nba");
    expect(r?.history?.seasons.map((s) => [s.season, s.sourceSeason, s.outcome])).toEqual([
      [2013, 2014, "ok"],
      [2014, 2015, "ok"],
    ]);

    const before = await tables(t);
    await run(t, { league: "nba", fromSeason: 2013, toSeason: 2014 });
    expect(await tables(t)).toEqual(before);
    const again = await record(t, "nba");
    expect(again?.lastRun?.counts).toMatchObject({ created: 0, updated: 0, raised: 0 });
  });

  test("a team ESPN lists no coach for is listed as skipped, never guessed", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    installEspn(nbaWorld());
    await run(t, { league: "nba", fromSeason: 2013, toSeason: 2013 });
    const r = await record(t, "nba");
    // 2013-14 (label 2014): the Herons have none.
    expect(r?.history?.skipped).toEqual([{ season: 2013, espnTeamId: "9000102", coach: "", reason: "no coach" }]);
    expect(r?.history?.skippedTotal).toBe(1);
    const herons = await t.run(async (ctx) =>
      (await ctx.db.query("players").collect()).filter((p) => p.teamYears?.some((s) => s.teamId === w.herons)),
    );
    expect(herons).toEqual([]);
  });

  test("a club none of whose rows is active that season is not a linked team that year: not asked, not waiting, not listed", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = nbaWorld();
    // ESPN has a coach under the 2020 club's id in 2014, but NB's row says it began in 2020.
    world.lists["nba:2014:9000104"] = ["9100003"];
    world.coaches["9100003"] = { first: "Dara", last: "Quillfeather" };
    const { calls } = installEspn(world);
    await run(t, { league: "nba", fromSeason: 2013, toSeason: 2013 });
    expect(calls.some((c) => c.includes("/teams/9000104/"))).toBe(false);
    expect(await holderOf(t, "espnNbaCoachId", "9100003")).toBeNull();
    const r = await record(t, "nba");
    const season = r?.history?.seasons[0];
    expect(season?.counts.teamsWaiting ?? 0).toBe(0);
    expect(season?.teamsRead).toBe(2);
    expect(r?.history?.skipped.map((s) => s.espnTeamId)).toEqual(["9000102"]);
  });

  test("an id two NB rows cover that season still waits: not asked, counted as waiting, listed as skipped", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      for (const [name, yearsActive] of [
        ["Ridge Twins A", { from: 2005 }],
        ["Ridge Twins B", { from: 2010 }],
      ] as const) {
        await ctx.db.insert("teams", {
          name,
          nameNormalized: normalizeTeamName(name),
          sportId: w.sportId,
          externalIds: { espnNbaTeamId: "9000105" },
          yearsActive,
          lastUpdated: 1_700_000_000_000,
        });
      }
    });
    const world = nbaWorld();
    world.lists["nba:2014:9000105"] = ["9100003"];
    world.coaches["9100003"] = { first: "Dara", last: "Quillfeather" };
    const { calls } = installEspn(world);
    await run(t, { league: "nba", fromSeason: 2013, toSeason: 2013 });
    expect(calls.some((c) => c.includes("/teams/9000105/"))).toBe(false);
    expect(await holderOf(t, "espnNbaCoachId", "9100003")).toBeNull();
    const r = await record(t, "nba");
    expect(r?.history?.seasons[0].counts.teamsWaiting).toBe(1);
    expect(r?.history?.skipped).toEqual([
      { season: 2013, espnTeamId: "9000105", coach: "", reason: "ambiguous" },
      { season: 2013, espnTeamId: "9000102", coach: "", reason: "no coach" },
    ]);
    expect(r?.history?.skippedTotal).toBe(2);
  });

  test("a coach named like an existing player is asked about, never linked by name", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const ewan = await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Ewan Marlowe",
        nameNormalized: normalizePlayerName("Ewan Marlowe"),
        sportId: w.sportId,
        birthDate: "1971-01-01",
        birthYear: 1971,
        lastUpdated: 1_700_000_000_000,
      }),
    );
    installEspn(nbaWorld());
    await run(t, { league: "nba", fromSeason: 2014, toSeason: 2014 });
    expect(await holderOf(t, "espnNbaCoachId", "9100002")).toBeNull();
    const asked = await t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => r.targetId === ewan),
    );
    expect(asked.map((r) => [r.kind, r.syncSource])).toEqual([["playerIdentity", "espnBasketball"]]);
    const row = await t.run(async (ctx) => ctx.db.get(ewan));
    expect(row?.teamYears).toBeUndefined();
  });

  // NEO-817: the history run never takes a newer id. Only the nightly sends the
  // team's fetched list, and without it a changed id is asked about as before.
  test("a coach NB holds under another id, with the season already covered, is asked about, never given the new id", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const rowena = await t.run(async (ctx) => {
      const id = await ctx.db.insert("players", {
        name: "Rowena Thistledown",
        nameNormalized: normalizePlayerName("Rowena Thistledown"),
        sportId: w.sportId,
        birthYear: 1970,
        teamYears: [{ teamId: w.foxes, fromYear: 2013, toYear: 2013, role: "manager" }],
        lastUpdated: 1_700_000_000_000,
      });
      await linkPlayerSourceId(ctx, id, "espnNbaCoachId", "9100099");
      return id;
    });
    installEspn(nbaWorld());
    await run(t, { league: "nba", fromSeason: 2013, toSeason: 2013 });
    expect((await t.run((ctx) => sourceIdsOfPlayer(ctx, rowena))).espnNbaCoachId).toBe("9100099");
    expect(await holderOf(t, "espnNbaCoachId", "9100001")).toBeNull();
    const asked = await t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => r.targetId === rowena),
    );
    expect(asked.map((r) => [r.kind, r.syncSource])).toEqual([["playerIdentity", "espnBasketball"]]);
  });

  test("a failed team read fails that team only; the others are written and the season is partial", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = nbaWorld();
    world.lists["nba:2015:9000101"] = 403;
    installEspn(world);
    await run(t, { league: "nba", fromSeason: 2014, toSeason: 2014 });
    expect(await holderOf(t, "espnNbaCoachId", "9100001")).toBeNull();
    expect((await holderOf(t, "espnNbaCoachId", "9100002"))?.teamYears).toEqual([
      { teamId: w.herons, fromYear: 2014, toYear: 2014, role: "manager" },
    ]);
    const r = await record(t, "nba");
    expect(r?.history?.seasons[0].outcome).toBe("partial");
    expect(r?.history?.seasons[0].failures[0]).toContain("9000101");
    expect(r?.lastRun?.outcome).toBe("partial");
  });

  test("a stopped run resumes at cursor + 1 with the first run's loadStartedAt, and nothing doubles", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = nbaWorld();
    // 2014 (label 2015) names two new coaches (one mid-season change on the Foxes, one on the Herons);
    // the plan's cap is lowered to one, so that season stops.
    world.lists["nba:2015:9000101"] = ["9100001", "9100005"];
    world.coaches["9100005"] = { first: "Mara", last: "Quillfeather" };
    installEspn(world);
    const real = { ...CARRY_CAPS };
    CARRY_CAPS.planned = 1;
    try {
      await run(t, { league: "nba", fromSeason: 2013, toSeason: 2014 });
    } finally {
      Object.assign(CARRY_CAPS, real);
    }
    const stopped = await record(t, "nba");
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.history).toMatchObject({ done: true, cursor: 2013 });
    expect(stopped?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2013, "ok"], [2014, "failed"]]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    expect((await holderOf(t, "espnNbaCoachId", "9100001"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: 2013, toYear: 2013, role: "manager" },
    ]);
    expect(await holderOf(t, "espnNbaCoachId", "9100002")).toBeNull();
    expect(await holderOf(t, "espnNbaCoachId", "9100005")).toBeNull();

    const loadStartedAt = stopped!.history!.loadStartedAt;
    await run(t, { league: "nba", fromSeason: stopped!.history!.cursor! + 1, toSeason: 2014, loadStartedAt });
    const resumed = await record(t, "nba");
    expect(resumed?.history).toMatchObject({ fromSeason: 2014, cursor: 2014, done: true, loadStartedAt });
    expect(resumed?.lastRun?.outcome).toBe("ok");
    expect((await holderOf(t, "espnNbaCoachId", "9100001"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: 2013, toYear: 2014, role: "manager" },
    ]);
    const coaches = await t.run(async (ctx) =>
      (await ctx.db.query("playerSourceIds").collect()).filter((r) => r.slot === "espnNbaCoachId"),
    );
    expect(coaches).toHaveLength(3);
  });

  test("the sync flag cleared in the middle of a season stops the run: that season does not close, the cursor stays, and a resume writes the missed seasons", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = nbaWorld();
    world.lists["nba:2016:9000101"] = ["9100001"];
    // The flag goes off when season 2014 (label 2015) is first asked about.
    let cut = false;
    const { calls } = installEspn(world, (path) => {
      if (!cut && path.includes("/seasons/2015/")) {
        cut = true;
        vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
      }
    });
    await run(t, { league: "nba", fromSeason: 2013, toSeason: 2015 });
    const stopped = await record(t, "nba");
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.lastRun?.error).toMatch(/BASKETBALL_SYNC_ENABLED is not true/);
    expect(stopped?.history).toMatchObject({ done: true, cursor: 2013 });
    expect(stopped?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2013, "ok"]]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    // Nothing of the cut-short season was written, and no season after it was asked about.
    expect(calls.some((c) => c.includes("/seasons/2016/"))).toBe(false);
    expect(await holderOf(t, "espnNbaCoachId", "9100002")).toBeNull();
    expect((await holderOf(t, "espnNbaCoachId", "9100001"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: 2013, toYear: 2013, role: "manager" },
    ]);

    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true");
    const loadStartedAt = stopped!.history!.loadStartedAt;
    await run(t, { league: "nba", fromSeason: stopped!.history!.cursor! + 1, toSeason: 2015, loadStartedAt });
    const resumed = await record(t, "nba");
    expect(resumed?.history).toMatchObject({ fromSeason: 2014, cursor: 2015, done: true, loadStartedAt });
    expect(resumed?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2014, "ok"], [2015, "ok"]]);
    expect((await holderOf(t, "espnNbaCoachId", "9100001"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: 2013, toYear: 2015, role: "manager" },
    ]);
    expect((await holderOf(t, "espnNbaCoachId", "9100002"))?.teamYears).toEqual([
      { teamId: w.herons, fromYear: 2014, toYear: 2014, role: "manager" },
    ]);
  });

  test("an apply refused because the flag went off after the action read it stops the run: that season is not recorded, the cursor stays, the lease is released, and a resume writes every team once", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = nbaWorld();
    world.lists["nba:2016:9000101"] = ["9100001"];
    // The action still sees the flag ON; only the mutations read it as off once season 2014 is asked about.
    flagView.actionFlag = true;
    let cut = false;
    installEspn(world, (path) => {
      if (!cut && path.includes("/seasons/2015/")) {
        cut = true;
        vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
      }
    });
    await run(t, { league: "nba", fromSeason: 2013, toSeason: 2015 });
    const stopped = await record(t, "nba");
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.lastRun?.error).toMatch(/BASKETBALL_SYNC_ENABLED is not true: the run was stopped/);
    expect(stopped?.history).toMatchObject({ done: true, cursor: 2013 });
    expect(stopped?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2013, "ok"]]);
    expect(stopped?.history?.failures ?? []).toEqual([]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    expect(await holderOf(t, "espnNbaCoachId", "9100002")).toBeNull();
    expect((await holderOf(t, "espnNbaCoachId", "9100001"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: 2013, toYear: 2013, role: "manager" },
    ]);

    flagView.actionFlag = undefined;
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true");
    const loadStartedAt = stopped!.history!.loadStartedAt;
    await run(t, { league: "nba", fromSeason: stopped!.history!.cursor! + 1, toSeason: 2015, loadStartedAt });
    const resumed = await record(t, "nba");
    expect(resumed?.history).toMatchObject({ fromSeason: 2014, cursor: 2015, done: true, loadStartedAt });
    expect(resumed?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2014, "ok"], [2015, "ok"]]);
    expect((await holderOf(t, "espnNbaCoachId", "9100001"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: 2013, toYear: 2015, role: "manager" },
    ]);
    expect((await holderOf(t, "espnNbaCoachId", "9100002"))?.teamYears).toEqual([
      { teamId: w.herons, fromYear: 2014, toYear: 2014, role: "manager" },
    ]);
  });

  test("an apply refused on a later team of a season, after the first team's write landed, stops the run: that write stays, the season is not recorded, the cursor stays, and a resume writes the rest without doubling it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = nbaWorld();
    world.lists["nba:2016:9000101"] = ["9100001"];
    installEspn(world);
    // The action keeps seeing the flag ON; the Foxes' (first team) season-2014 write lands, then the mutations read it as off.
    flagView.actionFlag = true;
    flagView.afterApply = ({ season, teamCode }) => {
      if (season === 2014 && teamCode === "9000101") vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
    };
    await run(t, { league: "nba", fromSeason: 2013, toSeason: 2015 });
    const stopped = await record(t, "nba");
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.lastRun?.error).toMatch(/BASKETBALL_SYNC_ENABLED is not true: the run was stopped/);
    expect(stopped?.history).toMatchObject({ done: true, cursor: 2013 });
    expect(stopped?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2013, "ok"]]);
    expect(stopped?.history?.failures ?? []).toEqual([]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    // Team 1's write is there (2013-2014 on the Foxes); team 2's is not.
    expect((await holderOf(t, "espnNbaCoachId", "9100001"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: 2013, toYear: 2014, role: "manager" },
    ]);
    expect(await holderOf(t, "espnNbaCoachId", "9100002")).toBeNull();

    flagView.actionFlag = undefined;
    flagView.afterApply = undefined;
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true");
    const loadStartedAt = stopped!.history!.loadStartedAt;
    await run(t, { league: "nba", fromSeason: stopped!.history!.cursor! + 1, toSeason: 2015, loadStartedAt });
    const resumed = await record(t, "nba");
    expect(resumed?.history).toMatchObject({ cursor: 2015, done: true, loadStartedAt });
    expect(resumed?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2014, "ok"], [2015, "ok"]]);
    // One stint, not two.
    expect((await holderOf(t, "espnNbaCoachId", "9100001"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: 2013, toYear: 2015, role: "manager" },
    ]);
    expect((await holderOf(t, "espnNbaCoachId", "9100002"))?.teamYears).toEqual([
      { teamId: w.herons, fromYear: 2014, toYear: 2014, role: "manager" },
    ]);
  });

  test("the sync flag cleared before a step runs ends the chain at once: no fetch, no cursor, and a resume starts from the beginning", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { calls } = installEspn(nbaWorld());
    await new Promise((resolve) => setTimeout(resolve, 5));
    const started = await t.action(internal.basketballCoachHistory.start, { confirm: "BULK_LOAD", league: "nba", fromSeason: 2013, toSeason: 2014 });
    expect(started.started).toBe(true);
    const askedAtStart = calls.length;
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
    await settle(t);
    expect(calls).toHaveLength(askedAtStart);
    const stopped = await record(t, "nba");
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.history?.done).toBe(true);
    expect(stopped?.history?.cursor).toBeUndefined();
    expect(stopped?.history?.seasons).toEqual([]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    expect(await holderOf(t, "espnNbaCoachId", "9100001")).toBeNull();

    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true");
    await run(t, { league: "nba", fromSeason: 2013, toSeason: 2014, loadStartedAt: stopped!.history!.loadStartedAt });
    expect((await holderOf(t, "espnNbaCoachId", "9100001"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: 2013, toYear: 2014, role: "manager" },
    ]);
    expect((await record(t, "nba"))?.history).toMatchObject({ cursor: 2014, done: true });
  });

  test("a step resumed at a team offset walks only the teams from there", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    installEspn(nbaWorld());
    const now = Date.now();
    const runId = "bch-resume-test";
    expect((await t.mutation(internal.basketballSyncWrites.takeLease, { runId, now })).ok).toBe(true);
    await t.action(internal.basketballCoachHistory.step, {
      run: { runId, startedAt: now, loadStartedAt: now, dryRun: false, league: "nba", fromSeason: 2014, toSeason: 2014 },
      pos: { season: 2014, phase: "apply", offset: 1 },
      state: {
        seasons: [],
        skipped: [],
        skippedTotal: 0,
        totals: {},
        failures: [],
        names: {},
        current: {
          teamsRead: 2,
          prep: {},
          failures: [],
          eligible: [
            { code: "9000101", teamId: w.foxes, entries: [{ coachId: "9100001", name: "Rowena Thistledown" }] },
            { code: "9000102", teamId: w.herons, entries: [{ coachId: "9100002", name: "Ewan Marlowe" }] },
          ],
          carry: { phase: "apply", planned: [], counts: { nbaCoaches: emptyCounts() }, failures: [] },
        },
      },
    });
    await settle(t);
    expect(await holderOf(t, "espnNbaCoachId", "9100001")).toBeNull();
    expect(await holderOf(t, "espnNbaCoachId", "9100002")).not.toBeNull();
  });
});
