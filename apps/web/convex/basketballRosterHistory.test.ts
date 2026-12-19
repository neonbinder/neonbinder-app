/**
 * NEO-834 (A5) - the one-time WNBA roster history on convex-test, with wehoop's
 * `game_rosters` and `player_core` files and the roster-label HEAD answered by a
 * stubbed `fetch` (nothing reaches the network). Every person, club and id is
 * invented (athlete and team ids >= 9000000). The WNBA's label is NB's stint
 * year, so a season writes its own year.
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
import { WNBA_HISTORY_SEASON_ROWS_MAX } from "./basketballRosterHistory";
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
// `afterApply` runs once a real (not plan) applyRoster write has landed, so a test can cut the flag between two teams.
const flagView = vi.hoisted(() => ({
  actionFlag: undefined as boolean | undefined,
  afterApply: undefined as ((args: { season: number; teamCode: string }) => void) | undefined,
}));
vi.mock("./basketballSyncWrites", async (importOriginal) => {
  const real = await importOriginal<typeof import("./basketballSyncWrites")>();
  const applyRoster = Object.assign(() => undefined, real.applyRoster, {
    _handler: async (ctx: unknown, args: { plan: boolean; season: number; teamCode: string }) => {
      const out = await (real.applyRoster as unknown as { _handler: (c: unknown, a: unknown) => Promise<unknown> })._handler(ctx, args);
      if (!args.plan) flagView.afterApply?.(args);
      return out;
    },
  });
  return { ...real, applyRoster, basketballFlagOn: () => flagView.actionFlag ?? real.basketballFlagOn() };
});

type T = ReturnType<typeof convexTest>;

/** 2026-12-14: the WNBA's newest roster label is 2026, so the history ends at 2025. */
const NOW = Date.UTC(2026, 11, 14, 12, 0);

type GameRow = { team: string; id: string; name: string; dnp?: boolean };
type CoreRow = { id: string; name: string; dob?: string };
type World = {
  label: number | null;
  /** A season's game rosters, or an HTTP status to refuse them with. */
  games: Record<number, GameRow[] | number>;
  core: Record<number, CoreRow[] | number>;
};

const emptyWorld = (): World => ({ label: 2026, games: {}, core: {} });

const gamesCsv = (season: number, rows: GameRow[]) =>
  [
    "season,game_id,team_id,athlete_id,athlete_display_name,did_not_play",
    ...rows.map((r, i) => `${season},${9500000 + i},${r.team},${r.id},${r.name},${r.dnp ? "TRUE" : "FALSE"}`),
  ].join("\n") + "\n";

const coreCsv = (season: number, rows: CoreRow[]) =>
  [
    "season,athlete_id,full_name,date_of_birth,college_id,draft_year",
    ...rows.map((r) => `${season},${r.id},${r.name},${r.dob ?? ""},,`),
  ].join("\n") + "\n";

function installFiles(world: World, onRequest?: (pathname: string) => void) {
  const calls: string[] = [];
  const fake = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.pathname}`);
    onRequest?.(url.pathname);
    const csv = (body: string) => new Response(body, { status: 200, headers: { "content-type": "text/csv" } });

    const file = /\/espn_wnba_rosters\/rosters_(\d+)\.csv$/.exec(url.pathname);
    if (file) {
      return world.label === Number(file[1]) ? new Response(null, { status: 200 }) : new Response("nope", { status: 404 });
    }
    const games = /\/espn_wnba_game_rosters\/game_rosters_(\d+)\.csv$/.exec(url.pathname);
    if (games) {
      const season = Number(games[1]);
      const rows = world.games[season];
      if (rows === undefined) return new Response("nope", { status: 404 });
      return typeof rows === "number" ? new Response("nope", { status: rows }) : csv(gamesCsv(season, rows));
    }
    const core = /\/espn_wnba_player_core\/player_core_(\d+)\.csv$/.exec(url.pathname);
    if (core) {
      const season = Number(core[1]);
      const rows = world.core[season];
      if (rows === undefined) return new Response("nope", { status: 404 });
      return typeof rows === "number" ? new Response("nope", { status: rows }) : csv(coreCsv(season, rows));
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

/** The WNBA's Wrens and Larks, and the NBA's Foxes, whose ESPN team id is the Wrens'. */
async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Basketball",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const team = (name: string, externalIds: { espnNbaTeamId?: string; espnWnbaTeamId?: string }) =>
      ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        externalIds,
        lastUpdated: 1_700_000_000_000,
      });
    return {
      sportId,
      foxes: await team("Harbor Foxes", { espnNbaTeamId: "9000101" }),
      wrens: await team("Prairie Wrens", { espnWnbaTeamId: "9000101" }),
      larks: await team("Summit Larks", { espnWnbaTeamId: "9000103" }),
    } as { sportId: Id<"selectorOptions">; foxes: Id<"teams">; wrens: Id<"teams">; larks: Id<"teams"> };
  });
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: { slot?: [PlayerSourceSlot, string]; teamYears?: Array<{ teamId: Id<"teams">; fromYear?: number; toYear?: number }> } = {},
) {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.teamYears ? { teamYears: extra.teamYears } : {}),
      lastUpdated: 1_700_000_000_000,
    });
    if (extra.slot) await linkPlayerSourceId(ctx, id, extra.slot[0], extra.slot[1]);
    return id;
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

type Args = { fromSeason: number; toSeason: number; dryRun?: boolean; loadStartedAt?: number };
async function run(t: T, args: Args) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = await t.action(internal.basketballRosterHistory.start, { confirm: "BULK_LOAD", ...args });
  await settle(t);
  return started;
}

const record = (t: T) => t.query(internal.basketballRosterHistory.readHistory, {});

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

/**
 * 2003: Juniper (9000101) plays for the Wrens; Kestrel (9000102) is traded, so he is in both clubs'
 * games; Nell (9000103) never played (did_not_play) for the Larks. 2004: Juniper again.
 */
function wnbaWorld(): World {
  const w = emptyWorld();
  w.games[2003] = [
    { team: "9000101", id: "9000101", name: "Juniper Kestrelby" },
    { team: "9000101", id: "9000101", name: "Juniper Kestrelby" },
    { team: "9000101", id: "9000102", name: "Kestrel Vandermere" },
    { team: "9000103", id: "9000102", name: "Kestrel Vandermere" },
    { team: "9000103", id: "9000103", name: "Nell Ostrander", dnp: true },
  ];
  w.core[2003] = [
    { id: "9000101", name: "Juniper Kestrelby", dob: "1980-06-12T07:00Z" },
    { id: "9000102", name: "Kestrel Vandermere", dob: "1979-12-25T08:00Z" },
  ];
  w.games[2004] = [{ team: "9000101", id: "9000101", name: "Juniper Kestrelby" }];
  w.core[2004] = [{ id: "9000101", name: "Juniper Kestrelby", dob: "1980-06-12T07:00Z" }];
  return w;
}

describe("basketballRosterHistory: the gates", () => {
  test("a real run needs the arming flag, the production phrase and the sync flag; nothing is fetched or leased", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installFiles(wnbaWorld());
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    await expect(
      t.action(internal.basketballRosterHistory.start, { confirm: "BULK_LOAD", fromSeason: 2003, toSeason: 2003 }),
    ).rejects.toThrow(/not armed/);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(
      t.action(internal.basketballRosterHistory.start, { confirm: "BULK_LOAD", fromSeason: 2003, toSeason: 2003 }),
    ).rejects.toThrow(/BASKETBALL_ROSTER_HISTORY_PROD/);
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
    expect(
      await t.action(internal.basketballRosterHistory.start, { confirm: "BULK_LOAD", fromSeason: 2003, toSeason: 2003 }),
    ).toEqual({ started: false, reason: "BASKETBALL_SYNC_ENABLED is not true." });
    expect(fake).not.toHaveBeenCalled();
    expect(await record(t)).toBeNull();
  });

  test("seasons before 2003 and from the newest label on are refused; the season before it is allowed", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installFiles(wnbaWorld());
    const start = (args: Args) =>
      t.action(internal.basketballRosterHistory.start, { confirm: "BULK_LOAD", dryRun: true, ...args });
    await expect(start({ fromSeason: 2002, toSeason: 2004 })).rejects.toThrow(/at least 2003/);
    await expect(start({ fromSeason: 2004, toSeason: 2003 })).rejects.toThrow(/in order/);
    await expect(start({ fromSeason: 2003, toSeason: 2026 })).rejects.toThrow(/at most 2025/);
    expect((await run(t, { fromSeason: 2025, toSeason: 2025, dryRun: true })).started).toBe(true);
  });

  test("a failed label read starts nothing", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = wnbaWorld();
    world.label = null;
    installFiles(world);
    const started = await t.action(internal.basketballRosterHistory.start, { confirm: "BULK_LOAD", dryRun: true, fromSeason: 2003, toSeason: 2003 });
    expect(started.started).toBe(false);
    expect(await record(t)).toBeNull();
  });

  test("a lease held by the nightly refuses the start, and no season file is read", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("basketballSyncState", { pass: "nbaRosters", lease: { runId: "night", expiresAt: Date.now() + 60_000 } }),
    );
    const { calls } = installFiles(wnbaWorld());
    const started = await t.action(internal.basketballRosterHistory.start, { confirm: "BULK_LOAD", fromSeason: 2003, toSeason: 2003 });
    expect(started).toEqual({ started: false, reason: "Another basketball sync run holds the lease." });
    expect(calls.some((c) => c.includes("game_rosters") || c.includes("player_core"))).toBe(false);
    expect(await record(t)).toBeNull();
  });
});

describe("basketballRosterHistory: a run", () => {
  test("a season writes its own year; a traded player gets both teams; did_not_play pairs are absent", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { calls } = installFiles(wnbaWorld());
    await run(t, { fromSeason: 2003, toSeason: 2003 });
    expect(calls).toContain("GET /sportsdataverse/sportsdataverse-data/releases/download/espn_wnba_game_rosters/game_rosters_2003.csv");
    expect(calls).toContain("GET /sportsdataverse/sportsdataverse-data/releases/download/espn_wnba_player_core/player_core_2003.csv");

    const juniper = await holderOf(t, "espnWnbaAthleteId", "9000101");
    expect(juniper?.name).toBe("Juniper Kestrelby");
    expect(juniper?.teamYears).toEqual([{ teamId: w.wrens, fromYear: 2003, toYear: 2003 }]);
    const kestrel = await holderOf(t, "espnWnbaAthleteId", "9000102");
    expect(kestrel?.teamYears).toHaveLength(2);
    expect(kestrel?.teamYears).toEqual(
      expect.arrayContaining([
        { teamId: w.wrens, fromYear: 2003, toYear: 2003 },
        { teamId: w.larks, fromYear: 2003, toYear: 2003 },
      ]),
    );
    // Nell only ever sat out: no person, no stint.
    expect(await holderOf(t, "espnWnbaAthleteId", "9000103")).toBeNull();
    expect(await t.run(async (ctx) => (await ctx.db.query("players").collect()).length)).toBe(2);

    const r = await record(t);
    expect(r?.history).toMatchObject({ done: true, cursor: 2003, dryRun: false, fromSeason: 2003, toSeason: 2003 });
    // Distinct (athlete, team) pairs after dropping did_not_play: Juniper once, Kestrel twice.
    expect(r?.history?.seasons[0]).toMatchObject({ season: 2003, outcome: "ok", rosterRows: 3, teams: 2 });
    expect(r?.history?.seasons[0].counts).toMatchObject({ playersCreated: 2, didNotPlayRows: 1, fetched: 2 });
    expect(r?.lastRun?.outcome).toBe("ok");
    expect(r?.leaseHeldUntil).toBeUndefined();
  });

  // NEO-817: the history run never takes a newer id. Only the nightly sends the
  // team's fetched list, and without it a changed id is asked about as before.
  test("a player NB holds under another id, with the season already covered, is asked about, never given the new id", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const juniper = await seedPlayer(t, w.sportId, "Juniper Kestrelby", {
      slot: ["espnWnbaAthleteId", "9000199"],
      teamYears: [{ teamId: w.wrens, fromYear: 2003, toYear: 2003 }],
    });
    installFiles(wnbaWorld());
    await run(t, { fromSeason: 2003, toSeason: 2003 });
    expect((await t.run((ctx) => sourceIdsOfPlayer(ctx, juniper))).espnWnbaAthleteId).toBe("9000199");
    expect(await holderOf(t, "espnWnbaAthleteId", "9000101")).toBeNull();
    const asked = await t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => r.targetId === juniper),
    );
    expect(asked.map((r) => r.kind)).toEqual(["playerIdentity"]);
  });

  test("the birth date comes from player_core and separates two same-named players; a person absent from it goes in without one", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = emptyWorld();
    world.games[2010] = [
      { team: "9000101", id: "9000201", name: "Ewan Marlowe" },
      { team: "9000103", id: "9000202", name: "Ewan Marlowe" },
      { team: "9000103", id: "9000203", name: "Briar Tolliver" },
    ];
    world.core[2010] = [
      { id: "9000201", name: "Ewan Marlowe", dob: "1985-05-05T07:00Z" },
      { id: "9000202", name: "Ewan Marlowe", dob: "1990-09-09T07:00Z" },
    ];
    installFiles(world);
    await run(t, { fromSeason: 2010, toSeason: 2010 });
    const first = await holderOf(t, "espnWnbaAthleteId", "9000201");
    const second = await holderOf(t, "espnWnbaAthleteId", "9000202");
    expect(first?.birthDate).toBe("1985-05-05");
    expect(second?.birthDate).toBe("1990-09-09");
    expect(first?._id).not.toBe(second?._id);
    const briar = await holderOf(t, "espnWnbaAthleteId", "9000203");
    expect(briar?.name).toBe("Briar Tolliver");
    expect(briar?.birthDate).toBeUndefined();
    expect((await record(t))?.history?.seasons[0].outcome).toBe("ok");
  });

  test("a team no NB team holds waits: nobody is created for it and the record lists it", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = wnbaWorld();
    world.games[2003] = [
      ...(world.games[2003] as GameRow[]),
      { team: "9000199", id: "9000301", name: "Lone Wanderer" },
      { team: "9000199", id: "9000302", name: "Other Wanderer" },
    ];
    world.games[2004] = [...(world.games[2004] as GameRow[]), { team: "9000199", id: "9000301", name: "Lone Wanderer" }];
    installFiles(world);
    await run(t, { fromSeason: 2003, toSeason: 2004 });
    expect(await holderOf(t, "espnWnbaAthleteId", "9000301")).toBeNull();
    expect(await holderOf(t, "espnWnbaAthleteId", "9000302")).toBeNull();
    const r = await record(t);
    expect(r?.history?.waitingTotal).toBe(1);
    expect(r?.history?.waiting).toEqual([
      { espnTeamId: "9000199", team: "ESPN WNBA team 9000199", firstSeason: 2003, lastSeason: 2004, rows: 3 },
    ]);
    expect(r?.history?.seasons[0].counts.teamsWaiting).toBe(1);
    expect(r?.history?.seasons.map((s) => s.outcome)).toEqual(["ok", "ok"]);
  });

  test("a dry run writes nothing but its record, flag or no flag", async () => {
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installFiles(wnbaWorld());
    const before = await tables(t);
    expect((await run(t, { fromSeason: 2003, toSeason: 2004, dryRun: true })).started).toBe(true);
    expect(await tables(t)).toEqual(before);
    const r = await record(t);
    expect(r?.history).toMatchObject({ done: true, cursor: 2004, dryRun: true });
    expect(r?.lastRun?.counts.created).toBeGreaterThan(0);
    expect(r?.lastRun?.detail?.dryRun).toBe(true);
  });

  test("a rerun writes nothing, and a person in two seasons has one extended stint", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    installFiles(wnbaWorld());
    await run(t, { fromSeason: 2003, toSeason: 2004 });
    expect((await holderOf(t, "espnWnbaAthleteId", "9000101"))?.teamYears).toEqual([
      { teamId: w.wrens, fromYear: 2003, toYear: 2004 },
    ]);
    const before = await tables(t);
    await run(t, { fromSeason: 2003, toSeason: 2004 });
    expect(await tables(t)).toEqual(before);
    const again = await record(t);
    expect(again?.lastRun?.counts).toMatchObject({ created: 0, updated: 0, raised: 0 });
    expect(again?.lastRun?.outcome).toBe("ok");
  });

  test("the WNBA run never touches an NBA person with the same id number", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // The NBA's athlete 9000101 is somebody else: the WNBA's 9000101 is Juniper.
    const corwin = await seedPlayer(t, w.sportId, "Corwin Ashbell", {
      slot: ["espnNbaAthleteId", "9000101"],
      teamYears: [{ teamId: w.foxes, fromYear: 2003, toYear: 2003 }],
    });
    installFiles(wnbaWorld());
    await run(t, { fromSeason: 2003, toSeason: 2003 });
    expect((await holderOf(t, "espnNbaAthleteId", "9000101"))?._id).toBe(corwin);
    const juniper = await holderOf(t, "espnWnbaAthleteId", "9000101");
    expect(juniper?.name).toBe("Juniper Kestrelby");
    expect(juniper?._id).not.toBe(corwin);
    const row = await t.run(async (ctx) => ctx.db.get(corwin));
    expect(row?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2003, toYear: 2003 }]);
    const asked = await t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => r.targetId === corwin),
    );
    expect(asked).toEqual([]);
  });

  test("a failed read of either file stops the run at that season; resuming at cursor + 1 continues without doubling", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = wnbaWorld();
    // 2004's player_core is refused: a season written without birth dates cannot be told apart afterwards.
    world.core[2004] = 403;
    installFiles(world);
    await run(t, { fromSeason: 2003, toSeason: 2004 });
    const stopped = await record(t);
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.history).toMatchObject({ done: true, cursor: 2003 });
    expect(stopped?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2003, "ok"], [2004, "failed"]]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    expect((await holderOf(t, "espnWnbaAthleteId", "9000101"))?.teamYears).toEqual([
      { teamId: w.wrens, fromYear: 2003, toYear: 2003 },
    ]);

    world.core[2004] = [{ id: "9000101", name: "Juniper Kestrelby", dob: "1980-06-12T07:00Z" }];
    const loadStartedAt = stopped!.history!.loadStartedAt;
    await run(t, { fromSeason: stopped!.history!.cursor! + 1, toSeason: 2004, loadStartedAt });
    const resumed = await record(t);
    expect(resumed?.history).toMatchObject({ fromSeason: 2004, cursor: 2004, done: true, loadStartedAt });
    expect(resumed?.lastRun?.outcome).toBe("ok");
    expect((await holderOf(t, "espnWnbaAthleteId", "9000101"))?.teamYears).toEqual([
      { teamId: w.wrens, fromYear: 2003, toYear: 2004 },
    ]);
    expect(await t.run(async (ctx) => (await ctx.db.query("players").collect()).length)).toBe(2);
  });

  test("a failed game_rosters read stops the run too, and a missing season file is a failed read", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = wnbaWorld();
    delete world.games[2004];
    installFiles(world);
    await run(t, { fromSeason: 2003, toSeason: 2004 });
    const r = await record(t);
    expect(r?.lastRun?.outcome).toBe("failed");
    expect(r?.history?.cursor).toBe(2003);
    expect(r?.history?.seasons[1]).toMatchObject({ season: 2004, outcome: "failed", rosterRows: 0 });
  });

  test("a season past the rows one step carries is refused, not staged", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = emptyWorld();
    world.games[2003] = Array.from({ length: WNBA_HISTORY_SEASON_ROWS_MAX + 1 }, (_, i) => ({
      team: "9000101",
      id: String(9100000 + i),
      name: `Player${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + (Math.floor(i / 26) % 26))} Fixture`,
    }));
    world.core[2003] = [];
    installFiles(world);
    await run(t, { fromSeason: 2003, toSeason: 2003 });
    const r = await record(t);
    expect(r?.lastRun?.outcome).toBe("failed");
    expect(r?.history?.seasons[0].failures[0]).toContain("more than one step's arguments carry");
    expect(await t.run(async (ctx) => (await ctx.db.query("players").collect()).length)).toBe(0);
  });

  test("the sync flag cleared in the middle of a season stops the run: that season does not close, the cursor stays, and a resume writes the missed seasons", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = wnbaWorld();
    world.games[2005] = [{ team: "9000101", id: "9000101", name: "Juniper Kestrelby" }];
    world.core[2005] = [{ id: "9000101", name: "Juniper Kestrelby", dob: "1980-06-12T07:00Z" }];
    // The flag goes off while season 2004's files are being read.
    let cut = false;
    const { calls } = installFiles(world, (path) => {
      if (!cut && path.includes("_2004.csv")) {
        cut = true;
        vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
      }
    });
    await run(t, { fromSeason: 2003, toSeason: 2005 });
    const stopped = await record(t);
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.lastRun?.error).toMatch(/BASKETBALL_SYNC_ENABLED is not true/);
    expect(stopped?.history).toMatchObject({ done: true, cursor: 2003 });
    expect(stopped?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2003, "ok"]]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    expect(calls.some((c) => c.includes("_2005.csv"))).toBe(false);
    expect((await holderOf(t, "espnWnbaAthleteId", "9000101"))?.teamYears).toEqual([
      { teamId: w.wrens, fromYear: 2003, toYear: 2003 },
    ]);

    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true");
    const loadStartedAt = stopped!.history!.loadStartedAt;
    await run(t, { fromSeason: stopped!.history!.cursor! + 1, toSeason: 2005, loadStartedAt });
    const resumed = await record(t);
    expect(resumed?.history).toMatchObject({ fromSeason: 2004, cursor: 2005, done: true, loadStartedAt });
    expect(resumed?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2004, "ok"], [2005, "ok"]]);
    expect((await holderOf(t, "espnWnbaAthleteId", "9000101"))?.teamYears).toEqual([
      { teamId: w.wrens, fromYear: 2003, toYear: 2005 },
    ]);
  });

  test("an apply refused because the flag went off after the action read it stops the run: that season is not recorded, the cursor stays, the lease is released, and a resume writes every team once", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = wnbaWorld();
    world.games[2005] = [{ team: "9000101", id: "9000101", name: "Juniper Kestrelby" }];
    world.core[2005] = [{ id: "9000101", name: "Juniper Kestrelby", dob: "1980-06-12T07:00Z" }];
    // The action still sees the flag ON; only the mutations read it as off once season 2004's files are read.
    flagView.actionFlag = true;
    let cut = false;
    installFiles(world, (path) => {
      if (!cut && path.includes("_2004.csv")) {
        cut = true;
        vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
      }
    });
    await run(t, { fromSeason: 2003, toSeason: 2005 });
    const stopped = await record(t);
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.lastRun?.error).toMatch(/BASKETBALL_SYNC_ENABLED is not true: the run was stopped/);
    expect(stopped?.history).toMatchObject({ done: true, cursor: 2003 });
    expect(stopped?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2003, "ok"]]);
    expect(stopped?.history?.failures ?? []).toEqual([]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    expect((await holderOf(t, "espnWnbaAthleteId", "9000101"))?.teamYears).toEqual([
      { teamId: w.wrens, fromYear: 2003, toYear: 2003 },
    ]);

    flagView.actionFlag = undefined;
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true");
    const loadStartedAt = stopped!.history!.loadStartedAt;
    await run(t, { fromSeason: stopped!.history!.cursor! + 1, toSeason: 2005, loadStartedAt });
    const resumed = await record(t);
    expect(resumed?.history).toMatchObject({ fromSeason: 2004, cursor: 2005, done: true, loadStartedAt });
    expect(resumed?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2004, "ok"], [2005, "ok"]]);
    expect((await holderOf(t, "espnWnbaAthleteId", "9000101"))?.teamYears).toEqual([
      { teamId: w.wrens, fromYear: 2003, toYear: 2005 },
    ]);
  });

  test("an apply refused on a later team of a season, after the first team's write landed, stops the run: that write stays, the season is not recorded, the cursor stays, and a resume writes the rest without doubling it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = wnbaWorld();
    // Season 2004 has two teams: the Wrens (first by id) and the Larks.
    world.games[2004] = [
      { team: "9000101", id: "9000101", name: "Juniper Kestrelby" },
      { team: "9000103", id: "9000104", name: "Marlo Ashgrove" },
    ];
    world.core[2004] = [
      { id: "9000101", name: "Juniper Kestrelby", dob: "1980-06-12T07:00Z" },
      { id: "9000104", name: "Marlo Ashgrove", dob: "1981-03-04T08:00Z" },
    ];
    world.games[2005] = [{ team: "9000101", id: "9000101", name: "Juniper Kestrelby" }];
    world.core[2005] = [{ id: "9000101", name: "Juniper Kestrelby", dob: "1980-06-12T07:00Z" }];
    installFiles(world);
    // The action keeps seeing the flag ON; the Wrens' season-2004 write lands, then the mutations read it as off.
    flagView.actionFlag = true;
    flagView.afterApply = ({ season, teamCode }) => {
      if (season === 2004 && teamCode === "9000101") vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
    };
    await run(t, { fromSeason: 2003, toSeason: 2005 });
    const stopped = await record(t);
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.lastRun?.error).toMatch(/BASKETBALL_SYNC_ENABLED is not true: the run was stopped/);
    expect(stopped?.history).toMatchObject({ done: true, cursor: 2003 });
    expect(stopped?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2003, "ok"]]);
    expect(stopped?.history?.failures ?? []).toEqual([]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    // Team 1's write is there (2003-2004 on the Wrens); team 2's is not.
    expect((await holderOf(t, "espnWnbaAthleteId", "9000101"))?.teamYears).toEqual([
      { teamId: w.wrens, fromYear: 2003, toYear: 2004 },
    ]);
    expect(await holderOf(t, "espnWnbaAthleteId", "9000104")).toBeNull();

    flagView.actionFlag = undefined;
    flagView.afterApply = undefined;
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true");
    const loadStartedAt = stopped!.history!.loadStartedAt;
    await run(t, { fromSeason: stopped!.history!.cursor! + 1, toSeason: 2005, loadStartedAt });
    const resumed = await record(t);
    expect(resumed?.history).toMatchObject({ cursor: 2005, done: true, loadStartedAt });
    expect(resumed?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2004, "ok"], [2005, "ok"]]);
    // One stint, not two.
    expect((await holderOf(t, "espnWnbaAthleteId", "9000101"))?.teamYears).toEqual([
      { teamId: w.wrens, fromYear: 2003, toYear: 2005 },
    ]);
    expect((await holderOf(t, "espnWnbaAthleteId", "9000104"))?.teamYears).toEqual([
      { teamId: w.larks, fromYear: 2004, toYear: 2004 },
    ]);
  });

  test("the sync flag cleared before a step runs ends the chain at once: no season file is read, no cursor, and a resume starts from the beginning", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { calls } = installFiles(wnbaWorld());
    await new Promise((resolve) => setTimeout(resolve, 5));
    const started = await t.action(internal.basketballRosterHistory.start, { confirm: "BULK_LOAD", fromSeason: 2003, toSeason: 2004 });
    expect(started.started).toBe(true);
    const askedAtStart = calls.length;
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
    await settle(t);
    expect(calls).toHaveLength(askedAtStart);
    const stopped = await record(t);
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.history?.done).toBe(true);
    expect(stopped?.history?.cursor).toBeUndefined();
    expect(stopped?.history?.seasons).toEqual([]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    expect(await holderOf(t, "espnWnbaAthleteId", "9000101")).toBeNull();

    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true");
    await run(t, { fromSeason: 2003, toSeason: 2004, loadStartedAt: stopped!.history!.loadStartedAt });
    expect((await holderOf(t, "espnWnbaAthleteId", "9000101"))?.teamYears).toEqual([
      { teamId: w.wrens, fromYear: 2003, toYear: 2004 },
    ]);
  });

  test("a step resumed at a team offset walks only the teams from there", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    installFiles(wnbaWorld());
    const now = Date.now();
    const runId = "brh-resume-test";
    expect((await t.mutation(internal.basketballSyncWrites.takeLease, { runId, now })).ok).toBe(true);
    await t.action(internal.basketballRosterHistory.step, {
      run: { runId, startedAt: now, loadStartedAt: now, dryRun: false, fromSeason: 2003, toSeason: 2003 },
      pos: { season: 2003, offset: 1 },
      state: {
        seasons: [],
        waiting: [],
        totals: {},
        failures: [],
        current: {
          season: 2003,
          eligible: [
            { code: "9000101", teamId: w.wrens, rows: [{ athleteId: "9000101", fullName: "Juniper Kestrelby" }] },
            { code: "9000103", teamId: w.larks, rows: [{ athleteId: "9000102", fullName: "Kestrel Vandermere" }] },
          ],
          counts: { ...emptyCounts() },
          failures: [],
          rosterRows: 2,
          teams: 2,
        },
      },
    });
    await settle(t);
    expect(await holderOf(t, "espnWnbaAthleteId", "9000101")).toBeNull();
    expect((await holderOf(t, "espnWnbaAthleteId", "9000102"))?.teamYears).toEqual([
      { teamId: w.larks, fromYear: 2003, toYear: 2003 },
    ]);
  });
});
