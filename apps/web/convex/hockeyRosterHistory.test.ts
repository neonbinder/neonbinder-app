/**
 * NEO-907 (H7) - the one-time NHL roster history on convex-test, with the
 * sportsdataverse game-roster files, the label HEADs and the NHL's own player
 * pages answered by a stubbed `fetch` (nothing reaches the network). Every person,
 * club and id is invented (player ids 8999xxx, team ids 91-94). A season is NB's
 * stint year (its start): season 2023 reads `game_rosters_2024.csv`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import { HOCKEY_LIMITS, hockeySyncIo } from "./hockeySync";
import { HOCKEY_HISTORY_SEASON_ROWS_MAX } from "./hockeyRosterHistory";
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
vi.mock("./hockeySyncWrites", async (importOriginal) => {
  const real = await importOriginal<typeof import("./hockeySyncWrites")>();
  const applyRoster = Object.assign(() => undefined, real.applyRoster, {
    _handler: async (ctx: unknown, args: { plan: boolean; season: number; teamCode: string }) => {
      const out = await (real.applyRoster as unknown as { _handler: (c: unknown, a: unknown) => Promise<unknown> })._handler(ctx, args);
      if (!args.plan) flagView.afterApply?.(args);
      return out;
    },
  });
  return { ...real, applyRoster, hockeyFlagOn: () => flagView.actionFlag ?? real.hockeyFlagOn() };
});

type T = ReturnType<typeof convexTest>;

/** 2026-12-14: the newest roster file is label 2027 (the 2026-27 season), so the history ends at 2025. */
const NOW = Date.UTC(2026, 11, 14, 12, 0);
const LAST_UPDATED = 1_700_000_000_000;

const fixtureDir = path.join(__dirname, "adapters", "__fixtures__");
const HEADER = fs.readFileSync(path.join(fixtureDir, "nhl-game-rosters-2027.csv"), "utf8").split("\n")[0].split(",");

type RosterRow = { id: string; name: string; team: string; game?: string };
type World = {
  /** A label's file rows, or an HTTP status to refuse it with. A label absent from the record has no file (every HEAD is a 404). */
  files: Record<number, RosterRow[] | number>;
  /** A player's own page: his birth date, `null` for a page with none, or an HTTP status. Absent: 404. */
  landing: Record<string, string | null | number>;
  /** An HTTP status to refuse every label HEAD with. */
  headStatus?: number;
};

const ABBR: Record<string, string> = { "91": "HFX", "92": "PWR", "93": "GUL", "94": "NWC" };

function rosterCsv(label: number, rows: RosterRow[]): string {
  const lines = rows.map((r) => {
    const [first, ...rest] = r.name.split(" ");
    const cell = (column: string): string =>
      ({
        player_id: r.id,
        full_name: r.name,
        first_name: first,
        last_name: rest.join(" "),
        team_abbr: ABBR[r.team] ?? "TMA",
        team_id: r.team,
        game_id: r.game ?? `${label - 1}020001`,
        season: `${label - 1}${label}`,
        game_date: "2024-01-10",
      })[column] ?? "";
    return HEADER.map(cell).join(",");
  });
  return [HEADER.join(","), ...lines].join("\n") + "\n";
}

const emptyWorld = (): World => ({ files: { 2027: [] }, landing: {} });

function installNhl(world: World, onRequest?: (pathname: string) => void) {
  const calls: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fake = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.host}${url.pathname}`);
    onRequest?.(url.pathname);
    const body = (text: string, type: string) =>
      new Response(method === "HEAD" ? null : text, { status: 200, headers: { "content-type": type } });
    const refuse = (status: number) => new Response("nope", { status });

    const file = /\/nhl_game_rosters\/game_rosters_(\d+)\.csv$/.exec(url.pathname);
    if (file) {
      const label = Number(file[1]);
      if (method === "HEAD" && world.headStatus !== undefined) return refuse(world.headStatus);
      const rows = world.files[label];
      if (rows === undefined) return refuse(404);
      if (method === "HEAD") return body("", "text/csv");
      if (typeof rows === "number") return refuse(rows);
      return body(rosterCsv(label, rows), "text/csv");
    }
    const landing = /\/v1\/player\/(\d+)\/landing$/.exec(url.pathname);
    if (landing) {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      const id = landing[1];
      const answer = world.landing[id];
      if (answer === undefined) return refuse(404);
      if (typeof answer === "number") return refuse(answer);
      return body(
        JSON.stringify({
          playerId: Number(id),
          firstName: { default: "Given" },
          lastName: { default: "Name" },
          birthDate: answer,
        }),
        "application/json",
      );
    }
    return refuse(404);
  });
  vi.stubGlobal("fetch", fake);
  return { calls, fake, maxInFlight: () => maxInFlight };
}

const landingCalls = (calls: string[]) => calls.filter((c) => c.includes("api-web.nhle.com"));
const fileCalls = (calls: string[]) => calls.filter((c) => c.includes("game_rosters") && c.startsWith("GET"));

const savedLimits = { ...HOCKEY_LIMITS };
beforeEach(() => {
  vi.stubEnv("HOCKEY_SYNC_ENABLED", "true");
  vi.stubEnv("ALLOW_BULK_LOAD", "true");
  // Dev and previews carry this; production does not (and then needs `confirmProd`).
  vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
  hockeySyncIo.now = () => NOW;
});
afterEach(() => {
  flagView.actionFlag = undefined;
  flagView.afterApply = undefined;
  Object.assign(HOCKEY_LIMITS, savedLimits);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  hockeySyncIo.now = () => Date.now();
});

/**
 * Hockey, a major league and the NB teams: Foxes (NHL id 91), Wrens (92), and two
 * era rows of id 93 (the Gulls to 2023, the Reborn Gulls from 2024).
 */
async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Hockey",
      platformData: {},
      children: [],
      lastUpdated: LAST_UPDATED,
    });
    const leagueId = await ctx.db.insert("leagues", {
      name: "Invented Pros",
      nameNormalized: "invented pros",
      sportId,
      level: "major",
      lastUpdated: LAST_UPDATED,
    });
    const team = (name: string, nhlTeamId: string, yearsActive?: { from: number; to?: number }) =>
      ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        leagueId,
        externalIds: { nhlTeamId },
        ...(yearsActive ? { yearsActive } : {}),
        lastUpdated: LAST_UPDATED,
      });
    return {
      sportId,
      foxes: await team("Harbor Foxes", "91"),
      wrens: await team("Prairie Wrens", "92"),
      gulls: await team("Gale Gulls", "93", { from: 1990, to: 2023 }),
      reborn: await team("Gale Reborn Gulls", "93", { from: 2024 }),
    } as {
      sportId: Id<"selectorOptions">;
      foxes: Id<"teams">;
      wrens: Id<"teams">;
      gulls: Id<"teams">;
      reborn: Id<"teams">;
    };
  });
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: {
    slot?: [PlayerSourceSlot, string];
    birthDate?: string;
    teamYears?: Array<{ teamId: Id<"teams">; fromYear?: number; toYear?: number; role?: "manager" }>;
  } = {},
) {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.birthDate !== undefined ? { birthDate: extra.birthDate } : {}),
      ...(extra.teamYears ? { teamYears: extra.teamYears } : {}),
      lastUpdated: LAST_UPDATED,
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
  const started = await t.action(internal.hockeyRosterHistory.start, { confirm: "BULK_LOAD", ...args });
  await settle(t);
  return started;
}

const record = (t: T) => t.query(internal.hockeyRosterHistory.readHistory, {});

const holderOf = (t: T, slot: PlayerSourceSlot, value: string) =>
  t.run(async (ctx) => {
    const rows = await ctx.db
      .query("playerSourceIds")
      .withIndex("by_slot_and_value", (q) => q.eq("slot", slot).eq("value", value))
      .collect();
    return rows.length === 1 ? await ctx.db.get(rows[0].playerId) : null;
  });

const playerCount = (t: T) => t.run(async (ctx) => (await ctx.db.query("players").collect()).length);

/** Every row a run may write, as stored (minus `lastUpdated`). */
const tables = (t: T) =>
  t.run(async (ctx) => ({
    players: (await ctx.db.query("players").collect()).map(({ lastUpdated: _l, ...r }) => r),
    sourceIds: await ctx.db.query("playerSourceIds").collect(),
    suggestions: (await ctx.db.query("mlbSyncSuggestions").collect()).map(({ _creationTime: _c, ...r }) => r),
    teams: (await ctx.db.query("teams").collect()).map(({ lastUpdated: _l, ...r }) => r),
  }));

/**
 * 2023-24 (label 2024): Corwin (8999001) plays for the Foxes; Dalton (8999002) is traded, so he is
 * on both the Foxes and the Wrens; Ewan (8999004) is a Wren. 2024-25 (label 2025): Corwin again.
 * A player in two games of one team is one pair.
 */
function standardWorld(): World {
  const w = emptyWorld();
  w.files[2024] = [
    { id: "8999001", name: "Corwin Ashbell", team: "91" },
    { id: "8999001", name: "Corwin Ashbell", team: "91", game: "2023020002" },
    { id: "8999002", name: "Dalton Quillmere", team: "91" },
    { id: "8999002", name: "Dalton Quillmere", team: "92" },
    { id: "8999004", name: "Ewan Marlowe", team: "92" },
  ];
  w.files[2025] = [{ id: "8999001", name: "Corwin Ashbell", team: "91" }];
  w.landing = { "8999001": "2001-03-14", "8999002": "1998-09-02", "8999004": "2003-05-21" };
  return w;
}

describe("hockeyRosterHistory: the gates", () => {
  test("a real run needs the arming flag, the production phrase and the sync flag; nothing is fetched or leased", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installNhl(standardWorld());
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    await expect(
      t.action(internal.hockeyRosterHistory.start, { confirm: "BULK_LOAD", fromSeason: 2023, toSeason: 2023 }),
    ).rejects.toThrow(/not armed/);
    await expect(
      t.action(internal.hockeyRosterHistory.start, { confirm: "nope", fromSeason: 2023, toSeason: 2023, dryRun: true }),
    ).rejects.toThrow(/BULK_LOAD/);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(
      t.action(internal.hockeyRosterHistory.start, { confirm: "BULK_LOAD", fromSeason: 2023, toSeason: 2023 }),
    ).rejects.toThrow(/HOCKEY_ROSTER_HISTORY_PROD/);
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    vi.stubEnv("HOCKEY_SYNC_ENABLED", "");
    expect(
      await t.action(internal.hockeyRosterHistory.start, { confirm: "BULK_LOAD", fromSeason: 2023, toSeason: 2023 }),
    ).toEqual({ started: false, reason: "HOCKEY_SYNC_ENABLED is not true." });
    // Not armed, no flag: nothing was asked of any host, leased or recorded.
    expect(fake).not.toHaveBeenCalled();
    expect(await record(t)).toBeNull();
    expect(await scheduled(t)).toHaveLength(0);
    expect(await t.run(async (ctx) => ctx.db.query("hockeySyncState").collect())).toEqual([]);
  });

  test("the production phrase lets a production run through", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNhl(standardWorld());
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const started = await t.action(internal.hockeyRosterHistory.start, {
      confirm: "BULK_LOAD",
      confirmProd: "HOCKEY_ROSTER_HISTORY_PROD",
      fromSeason: 2023,
      toSeason: 2023,
    });
    expect(started.started).toBe(true);
    await settle(t);
  });

  test("seasons before 2010 and from the newest file's season on are refused; the season before it is allowed", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNhl(standardWorld());
    const start = (args: Args) =>
      t.action(internal.hockeyRosterHistory.start, { confirm: "BULK_LOAD", dryRun: true, ...args });
    await expect(start({ fromSeason: 2009, toSeason: 2012 })).rejects.toThrow(/at least 2010/);
    await expect(start({ fromSeason: 2024, toSeason: 2023 })).rejects.toThrow(/in order/);
    // The newest file is label 2027 (season 2026): the night owns 2026.
    await expect(start({ fromSeason: 2023, toSeason: 2026 })).rejects.toThrow(/at most 2025.*night owns that one/);
    expect((await run(t, { fromSeason: 2025, toSeason: 2025, dryRun: true })).started).toBe(true);
  });

  test("in the weeks before the new season's file exists the newest file is last season's, and the history ends a season earlier", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    delete world.files[2027];
    world.files[2026] = [];
    installNhl(world);
    const start = (args: Args) =>
      t.action(internal.hockeyRosterHistory.start, { confirm: "BULK_LOAD", dryRun: true, ...args });
    await expect(start({ fromSeason: 2023, toSeason: 2025 })).rejects.toThrow(/at most 2024/);
    expect((await run(t, { fromSeason: 2024, toSeason: 2024, dryRun: true })).started).toBe(true);
  });

  test("a failed label read, or no file for any year, starts nothing", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.headStatus = 500;
    installNhl(world);
    const failed = await t.action(internal.hockeyRosterHistory.start, { confirm: "BULK_LOAD", dryRun: true, fromSeason: 2023, toSeason: 2023 });
    expect(failed.started).toBe(false);
    world.headStatus = undefined;
    world.files = {};
    const none = await t.action(internal.hockeyRosterHistory.start, { confirm: "BULK_LOAD", dryRun: true, fromSeason: 2023, toSeason: 2023 });
    expect(none.started).toBe(false);
    expect(none.reason).toMatch(/No NHL roster file for any candidate year/);
    expect(await record(t)).toBeNull();
    expect(await scheduled(t)).toHaveLength(0);
  });

  test("a lease held by the nightly refuses the start, and no season file is read", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    await t.mutation(internal.hockeySyncWrites.takeLease, { runId: "night", now: Date.now() });
    const { calls } = installNhl(standardWorld());
    const started = await t.action(internal.hockeyRosterHistory.start, { confirm: "BULK_LOAD", fromSeason: 2023, toSeason: 2023 });
    expect(started).toEqual({ started: false, reason: "Another hockey sync run holds the lease." });
    expect(fileCalls(calls)).toEqual([]);
    expect(landingCalls(calls)).toEqual([]);
    expect(await record(t)).toBeNull();
  });

  test("a history run holds the lease the nightly takes: the night is refused while it runs, and the lease is released at its end", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNhl(standardWorld());
    await new Promise((resolve) => setTimeout(resolve, 5));
    const started = await t.action(internal.hockeyRosterHistory.start, { confirm: "BULK_LOAD", fromSeason: 2023, toSeason: 2023 });
    expect(started.started).toBe(true);
    expect(await t.action(internal.hockeySync.runNow, { dryRun: true })).toEqual({
      started: false,
      reason: "Another hockey sync run holds the lease.",
    });
    expect(await t.action(internal.hockeySync.nightly, {})).toEqual({
      started: false,
      reason: "Another hockey sync run holds the lease.",
    });
    expect((await record(t))?.leaseHeldUntil).toBeGreaterThan(Date.now());
    await settle(t);
    expect((await record(t))?.leaseHeldUntil).toBeUndefined();
    expect((await t.action(internal.hockeySync.runNow, { dryRun: true })).started).toBe(true);
    await settle(t);
  });
});

describe("hockeyRosterHistory: a run", () => {
  test("a season writes its own year from its own file; a traded player gets both teams; a repeat pair is one", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { calls } = installNhl(standardWorld());
    await run(t, { fromSeason: 2023, toSeason: 2023 });
    expect(fileCalls(calls)).toEqual([
      "GET github.com/sportsdataverse/sportsdataverse-data/releases/download/nhl_game_rosters/game_rosters_2024.csv",
    ]);

    const corwin = await holderOf(t, "nhlPlayerId", "8999001");
    expect(corwin?.name).toBe("Corwin Ashbell");
    expect(corwin?.birthDate).toBe("2001-03-14");
    expect(corwin?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2023, toYear: 2023 }]);
    const dalton = await holderOf(t, "nhlPlayerId", "8999002");
    expect(dalton?.teamYears).toHaveLength(2);
    expect(dalton?.teamYears).toEqual(
      expect.arrayContaining([
        { teamId: w.foxes, fromYear: 2023, toYear: 2023 },
        { teamId: w.wrens, fromYear: 2023, toYear: 2023 },
      ]),
    );
    expect(await playerCount(t)).toBe(3);

    const r = await record(t);
    expect(r?.history).toMatchObject({ done: true, cursor: 2023, dryRun: false, fromSeason: 2023, toSeason: 2023 });
    // Distinct (player, team) pairs: Corwin once, Dalton twice, Ewan once.
    expect(r?.history?.seasons[0]).toMatchObject({ season: 2023, sourceSeason: 2024, outcome: "ok", rosterRows: 4, teams: 2 });
    expect(r?.history?.seasons[0].counts).toMatchObject({ playersCreated: 3, fetched: 4 });
    expect(r?.lastRun?.outcome).toBe("ok");
    expect(r?.leaseHeldUntil).toBeUndefined();
  });

  // NEO-817: a history run never takes the newest id (it sends no list of the club's ids).
  test("a player NB holds under another id, with the stint already covering the season, is asked about, never given the new id", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const corwin = await seedPlayer(t, w.sportId, "Corwin Ashbell", {
      slot: ["nhlPlayerId", "8999995"],
      birthDate: "2001-03-14",
      teamYears: [{ teamId: w.foxes, fromYear: 2023, toYear: 2023 }],
    });
    const world = emptyWorld();
    world.files[2024] = [{ id: "8999001", name: "Corwin Ashbell", team: "91" }];
    world.landing = { "8999001": "2001-03-14" };
    installNhl(world);
    await run(t, { fromSeason: 2023, toSeason: 2023 });
    expect((await holderOf(t, "nhlPlayerId", "8999995"))?._id).toBe(corwin);
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?._id).not.toBe(corwin);
    expect((await t.run((ctx) => ctx.db.query("mlbSyncSuggestions").collect())).filter((q) => q.kind === "playerIdentity")).toHaveLength(1);
  });

  test("two seasons are two files: a player in both has one stint extended through them", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { calls } = installNhl(standardWorld());
    await run(t, { fromSeason: 2023, toSeason: 2024 });
    expect(fileCalls(calls).map((c) => c.slice(-8))).toEqual(["2024.csv", "2025.csv"]);
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: 2023, toYear: 2024 },
    ]);
    const r = await record(t);
    expect(r?.history?.seasons.map((s) => [s.season, s.sourceSeason, s.outcome])).toEqual([
      [2023, 2024, "ok"],
      [2024, 2025, "ok"],
    ]);
    // Corwin is held by his id with a date when 2024 is read: no second page for him.
    expect(landingCalls(calls).filter((c) => c.includes("/8999001/"))).toHaveLength(1);
  });

  test("the team row is the one the season picks among the rows holding the NHL team id", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = emptyWorld();
    world.files[2024] = [{ id: "8999010", name: "Ivo Greenbough", team: "93" }];
    world.files[2025] = [{ id: "8999010", name: "Ivo Greenbough", team: "93" }];
    world.landing = { "8999010": "1999-01-01" };
    installNhl(world);
    await run(t, { fromSeason: 2023, toSeason: 2024 });
    // 2023 is the Gulls' last year; 2024 is the Reborn Gulls' first: two rows, two stints.
    expect((await holderOf(t, "nhlPlayerId", "8999010"))?.teamYears).toEqual(
      expect.arrayContaining([
        { teamId: w.gulls, fromYear: 2023, toYear: 2023 },
        { teamId: w.reborn, fromYear: 2024, toYear: 2024 },
      ]),
    );
  });

  test("nothing is closed or deleted: an open stint elsewhere and an older stint stay as they were", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const before = [
      { teamId: w.wrens, fromYear: 2015 },
      { teamId: w.gulls, fromYear: 2010, toYear: 2012 },
    ];
    const id = await seedPlayer(t, w.sportId, "Corwin Ashbell", {
      slot: ["nhlPlayerId", "8999001"],
      birthDate: "2001-03-14",
      teamYears: before,
    });
    installNhl(standardWorld());
    await run(t, { fromSeason: 2023, toSeason: 2023 });
    const row = await t.run((ctx) => ctx.db.get(id));
    expect(row?.teamYears).toHaveLength(3);
    expect(row?.teamYears).toEqual(expect.arrayContaining([...before, { teamId: w.foxes, fromYear: 2023, toYear: 2023 }]));
    // The player was held by his id with a date: no page read for him.
  });

  test("a player held by his id with a birth date needs no page; one held without a date is read and filled", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedPlayer(t, w.sportId, "Corwin Ashbell", { slot: ["nhlPlayerId", "8999001"], birthDate: "2001-03-14" });
    const dalton = await seedPlayer(t, w.sportId, "Dalton Quillmere", { slot: ["nhlPlayerId", "8999002"] });
    const { calls } = installNhl(standardWorld());
    await run(t, { fromSeason: 2023, toSeason: 2023 });
    expect(landingCalls(calls).sort()).toEqual([
      "GET api-web.nhle.com/v1/player/8999002/landing",
      "GET api-web.nhle.com/v1/player/8999004/landing",
    ]);
    expect((await t.run((ctx) => ctx.db.get(dalton)))?.birthDate).toBe("1998-09-02");
    expect(await playerCount(t)).toBe(3);
  });

  test("a page with no birth date is a read that worked: the player is written without one", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.landing["8999004"] = null;
    installNhl(world);
    await run(t, { fromSeason: 2023, toSeason: 2023 });
    const ewan = await holderOf(t, "nhlPlayerId", "8999004");
    expect(ewan?.name).toBe("Ewan Marlowe");
    expect(ewan?.birthDate).toBeUndefined();
    expect((await record(t))?.history?.seasons[0]).toMatchObject({ outcome: "ok" });
  });

  test("pages are read at most four at a time and at most readsPerAction a step, and the chain goes on until every page is read", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = emptyWorld();
    const rows: RosterRow[] = [];
    for (let i = 0; i < 9; i++) {
      const id = `89990${20 + i}`;
      rows.push({ id, name: `Skater${String.fromCharCode(97 + i)} Fixture`, team: "91" });
      world.landing[id] = `199${i}-05-05`;
    }
    world.files[2024] = rows;
    HOCKEY_LIMITS.readsPerAction = 3;
    const { maxInFlight, calls } = installNhl(world);
    await run(t, { fromSeason: 2023, toSeason: 2023 });
    expect(landingCalls(calls)).toHaveLength(9);
    expect(maxInFlight()).toBeLessThanOrEqual(4);
    // 9 pages at 3 a step: three steps, each its own scheduled step.
    const steps = await scheduled(t);
    expect(steps.filter((s) => s.name.includes("hockeyRosterHistory")).length).toBeGreaterThanOrEqual(3);
    expect(await playerCount(t)).toBe(9);
    expect((await holderOf(t, "nhlPlayerId", "8999020"))?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2023, toYear: 2023 }]);
    expect((await record(t))?.history?.seasons[0]).toMatchObject({ outcome: "ok", counts: { fetched: 10, playersCreated: 9 } });
  });

  test("a page that could not be read skips only that player, counted; a rerun picks him up and writes nothing else", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    world.landing["8999004"] = 403;
    installNhl(world);
    await run(t, { fromSeason: 2023, toSeason: 2023 });
    expect(await holderOf(t, "nhlPlayerId", "8999004")).toBeNull();
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.name).toBe("Corwin Ashbell");
    expect((await holderOf(t, "nhlPlayerId", "8999002"))?.teamYears).toHaveLength(2);
    const first = await record(t);
    expect(first?.history?.seasons[0].counts).toMatchObject({ failedFetches: 1, held: 1, playersNotRead: 1, playersCreated: 2 });
    // A page that could not be read is a failure of the season and of the run, not a quiet count.
    expect(first?.history?.seasons[0].outcome).toBe("partial");
    expect(first?.history?.seasons[0].failures).toEqual([
      "1 player page could not be read, so those players wait for the next run.",
    ]);
    expect(first?.lastRun?.outcome).toBe("partial");
    expect(first?.lastRun?.detail?.failures.join(" ")).toContain("1 player page could not be read");
    expect(first?.leaseHeldUntil).toBeUndefined();

    world.landing["8999004"] = "2003-05-21";
    const before = await tables(t);
    await run(t, { fromSeason: 2023, toSeason: 2023 });
    const ewan = await holderOf(t, "nhlPlayerId", "8999004");
    expect(ewan?.teamYears).toEqual([{ teamId: w.wrens, fromYear: 2023, toYear: 2023 }]);
    const after = await tables(t);
    // Only Ewan was added.
    expect(after.players).toHaveLength(before.players.length + 1);
    expect(after.players.filter((p) => before.players.some((b) => b._id === p._id))).toEqual(before.players);
    const again = await record(t);
    expect(again?.history?.seasons[0].counts).toMatchObject({ playersCreated: 1 });
    expect(again?.history?.seasons[0].outcome).toBe("ok");
    expect(again?.lastRun?.outcome).toBe("ok");
  });

  test("a team no NB team holds waits: nobody is created for it, no page is read for them, and the record lists it", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.files[2024] = [
      ...(world.files[2024] as RosterRow[]),
      { id: "8999301", name: "Lone Wanderer", team: "94" },
      { id: "8999302", name: "Other Wanderer", team: "94" },
    ];
    world.files[2025] = [...(world.files[2025] as RosterRow[]), { id: "8999301", name: "Lone Wanderer", team: "94" }];
    world.landing["8999301"] = "1990-01-01";
    const { calls } = installNhl(world);
    await run(t, { fromSeason: 2023, toSeason: 2024 });
    expect(await holderOf(t, "nhlPlayerId", "8999301")).toBeNull();
    expect(await holderOf(t, "nhlPlayerId", "8999302")).toBeNull();
    expect(landingCalls(calls).some((c) => c.includes("8999301") || c.includes("8999302"))).toBe(false);
    const r = await record(t);
    expect(r?.history?.waitingTotal).toBe(1);
    expect(r?.history?.waiting).toEqual([{ nhlTeamId: "94", team: "NWC", firstSeason: 2023, lastSeason: 2024, rows: 3 }]);
    expect(r?.history?.seasons[0].counts.teamsWaiting).toBe(1);
    expect(r?.history?.seasons.map((s) => s.outcome)).toEqual(["ok", "ok"]);
  });

  test("a dry run writes nothing but its record, flag or no flag", async () => {
    vi.stubEnv("HOCKEY_SYNC_ENABLED", "");
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNhl(standardWorld());
    const before = await tables(t);
    expect((await run(t, { fromSeason: 2023, toSeason: 2024, dryRun: true })).started).toBe(true);
    expect(await tables(t)).toEqual(before);
    const r = await record(t);
    expect(r?.history).toMatchObject({ done: true, cursor: 2024, dryRun: true });
    expect(r?.lastRun?.counts.created).toBeGreaterThan(0);
    expect(r?.lastRun?.detail?.dryRun).toBe(true);
  });

  test("a dry run's counts equal the real run's, season by season, over the same rows", async () => {
    const seed = async (t: T) => {
      const w = await seedWorld(t);
      await seedPlayer(t, w.sportId, "Corwin Ashbell", { slot: ["nhlPlayerId", "8999001"], birthDate: "2001-03-14" });
      // Dalton is on two teams: a dry run cannot see the first team's write, so he is held already.
      await seedPlayer(t, w.sportId, "Dalton Quillmere", { slot: ["nhlPlayerId", "8999002"], birthDate: "1998-09-02" });
      await seedPlayer(t, w.sportId, "Ewan Marlowe", {
        slot: ["nhlPlayerId", "8999004"],
        birthDate: "2003-05-21",
        teamYears: [{ teamId: w.wrens, fromYear: 2020, toYear: 2022 }],
      });
      return w;
    };
    const world = standardWorld();
    world.files[2024] = [
      ...(world.files[2024] as RosterRow[]),
      { id: "8999006", name: "Fenn Alderwick", team: "92" },
    ];
    world.landing["8999006"] = "2000-02-02";

    const dry = convexTest(schema, modules);
    await seed(dry);
    installNhl(world);
    await run(dry, { fromSeason: 2023, toSeason: 2023, dryRun: true });
    const planned = (await record(dry))?.history?.seasons[0];

    const real = convexTest(schema, modules);
    await seed(real);
    await run(real, { fromSeason: 2023, toSeason: 2023 });
    const written = (await record(real))?.history?.seasons[0];

    expect(planned?.counts).toEqual(written?.counts);
    expect(planned?.counts.playersCreated).toBe(1);
    expect(planned?.counts.stintsAdded).toBeGreaterThan(0);
    expect(planned?.rosterRows).toBe(written?.rosterRows);
  });

  test("a rerun writes nothing: 0 created, 0 added, 0 extended, and no new question", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNhl(standardWorld());
    await run(t, { fromSeason: 2023, toSeason: 2024 });
    const before = await tables(t);
    await run(t, { fromSeason: 2023, toSeason: 2024 });
    expect(await tables(t)).toEqual(before);
    const again = await record(t);
    expect(again?.lastRun?.counts).toMatchObject({ created: 0, updated: 0, raised: 0 });
    expect(again?.history?.seasons.map((s) => s.counts.playersCreated ?? 0)).toEqual([0, 0]);
    expect(again?.lastRun?.outcome).toBe("ok");
  });

  test("a rerun writes nothing even when the first run was cut at a season and resumed", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNhl(standardWorld());
    await run(t, { fromSeason: 2023, toSeason: 2023 });
    await run(t, { fromSeason: 2024, toSeason: 2024 });
    const before = await tables(t);
    await run(t, { fromSeason: 2023, toSeason: 2024 });
    expect(await tables(t)).toEqual(before);
  });
});

describe("hockeyRosterHistory: stopping and resuming", () => {
  test("a failed read of a season's file stops the run at that season; resuming at cursor + 1 continues without doubling", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    world.files[2025] = 403;
    installNhl(world);
    await run(t, { fromSeason: 2023, toSeason: 2024 });
    const stopped = await record(t);
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.history).toMatchObject({ done: true, cursor: 2023 });
    expect(stopped?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2023, "ok"], [2024, "failed"]]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2023, toYear: 2023 }]);

    world.files[2025] = [{ id: "8999001", name: "Corwin Ashbell", team: "91" }];
    const loadStartedAt = stopped!.history!.loadStartedAt;
    await run(t, { fromSeason: stopped!.history!.cursor! + 1, toSeason: 2024, loadStartedAt });
    const resumed = await record(t);
    expect(resumed?.history).toMatchObject({ fromSeason: 2024, cursor: 2024, done: true, loadStartedAt });
    expect(resumed?.lastRun?.outcome).toBe("ok");
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2023, toYear: 2024 }]);
    expect(await playerCount(t)).toBe(3);
  });

  test("a season absent from the file list is a failed read, not an empty season: nothing is written for it", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    delete world.files[2025];
    installNhl(world);
    await run(t, { fromSeason: 2023, toSeason: 2024 });
    const r = await record(t);
    expect(r?.lastRun?.outcome).toBe("failed");
    expect(r?.history?.cursor).toBe(2023);
    expect(r?.history?.seasons[1]).toMatchObject({ season: 2024, outcome: "failed", rosterRows: 0 });
  });

  test("a season past the rows one step carries is refused, not staged", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = emptyWorld();
    world.files[2024] = Array.from({ length: HOCKEY_HISTORY_SEASON_ROWS_MAX + 1 }, (_, i) => ({
      id: String(8100000 + i),
      name: `Player${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + (Math.floor(i / 26) % 26))} Fixture`,
      team: "91",
    }));
    installNhl(world);
    await run(t, { fromSeason: 2023, toSeason: 2023 });
    const r = await record(t);
    expect(r?.lastRun?.outcome).toBe("failed");
    expect(r?.history?.seasons[0].failures[0]).toContain("more than one step's arguments carry");
    expect(await playerCount(t)).toBe(0);
  });

  test("the cap sits above a season's real size (about 1,200 pairs)", () => {
    expect(HOCKEY_HISTORY_SEASON_ROWS_MAX).toBeGreaterThan(1200 * 2);
  });

  test("the sync flag cleared in the middle of a season stops the run: that season does not close, the cursor stays, and a resume writes the missed seasons", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    world.files[2026] = [{ id: "8999001", name: "Corwin Ashbell", team: "91" }];
    // The flag goes off while season 2024's file (label 2025) is being read.
    let cut = false;
    const { calls } = installNhl(world, (p) => {
      if (!cut && p.includes("game_rosters_2025.csv")) {
        cut = true;
        vi.stubEnv("HOCKEY_SYNC_ENABLED", "");
      }
    });
    await run(t, { fromSeason: 2023, toSeason: 2025 });
    const stopped = await record(t);
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.lastRun?.error).toMatch(/HOCKEY_SYNC_ENABLED is not true/);
    expect(stopped?.history).toMatchObject({ done: true, cursor: 2023 });
    expect(stopped?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2023, "ok"]]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    expect(calls.some((c) => c.includes("game_rosters_2026.csv"))).toBe(false);
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2023, toYear: 2023 }]);

    vi.stubEnv("HOCKEY_SYNC_ENABLED", "true");
    const loadStartedAt = stopped!.history!.loadStartedAt;
    await run(t, { fromSeason: stopped!.history!.cursor! + 1, toSeason: 2025, loadStartedAt });
    const resumed = await record(t);
    expect(resumed?.history).toMatchObject({ fromSeason: 2024, cursor: 2025, done: true, loadStartedAt });
    expect(resumed?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2024, "ok"], [2025, "ok"]]);
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2023, toYear: 2025 }]);
  });

  test("an apply refused because the flag went off after the action read it stops the run: that season is not recorded, the cursor stays, the lease is released, and a resume writes every team once", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    world.files[2026] = [{ id: "8999001", name: "Corwin Ashbell", team: "91" }];
    // The action still sees the flag ON; only the mutations read it as off once season 2024's file is read.
    flagView.actionFlag = true;
    let cut = false;
    installNhl(world, (p) => {
      if (!cut && p.includes("game_rosters_2025.csv")) {
        cut = true;
        vi.stubEnv("HOCKEY_SYNC_ENABLED", "");
      }
    });
    await run(t, { fromSeason: 2023, toSeason: 2025 });
    const stopped = await record(t);
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.lastRun?.error).toMatch(/HOCKEY_SYNC_ENABLED is not true: the run was stopped/);
    expect(stopped?.history).toMatchObject({ done: true, cursor: 2023 });
    expect(stopped?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2023, "ok"]]);
    expect(stopped?.history?.failures ?? []).toEqual([]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2023, toYear: 2023 }]);

    flagView.actionFlag = undefined;
    vi.stubEnv("HOCKEY_SYNC_ENABLED", "true");
    const loadStartedAt = stopped!.history!.loadStartedAt;
    await run(t, { fromSeason: stopped!.history!.cursor! + 1, toSeason: 2025, loadStartedAt });
    const resumed = await record(t);
    expect(resumed?.history).toMatchObject({ fromSeason: 2024, cursor: 2025, done: true, loadStartedAt });
    expect(resumed?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([[2024, "ok"], [2025, "ok"]]);
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2023, toYear: 2025 }]);
  });

  test("an apply refused on a later team of a season, after the first team's write landed, stops the run: that write stays, the season is not recorded, and a resume writes the rest without doubling it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    installNhl(world);
    // The action keeps seeing the flag ON; the Foxes' (first team by id) season-2023 write lands, then the mutations read it as off.
    flagView.actionFlag = true;
    flagView.afterApply = ({ season, teamCode }) => {
      if (season === 2023 && teamCode === "91") vi.stubEnv("HOCKEY_SYNC_ENABLED", "");
    };
    await run(t, { fromSeason: 2023, toSeason: 2023 });
    const stopped = await record(t);
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.lastRun?.error).toMatch(/HOCKEY_SYNC_ENABLED is not true: the run was stopped/);
    expect(stopped?.history).toMatchObject({ done: true });
    expect(stopped?.history?.cursor).toBeUndefined();
    expect(stopped?.history?.seasons).toEqual([]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    // The Foxes' write is there; the Wrens' is not.
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2023, toYear: 2023 }]);
    expect(await holderOf(t, "nhlPlayerId", "8999004")).toBeNull();

    flagView.actionFlag = undefined;
    flagView.afterApply = undefined;
    vi.stubEnv("HOCKEY_SYNC_ENABLED", "true");
    await run(t, { fromSeason: 2023, toSeason: 2023, loadStartedAt: stopped!.history!.loadStartedAt });
    expect((await record(t))?.lastRun?.outcome).toBe("ok");
    // One stint on the Foxes, not two, and the Wrens' players are written.
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2023, toYear: 2023 }]);
    expect((await holderOf(t, "nhlPlayerId", "8999002"))?.teamYears).toHaveLength(2);
    expect((await holderOf(t, "nhlPlayerId", "8999004"))?.teamYears).toEqual([{ teamId: w.wrens, fromYear: 2023, toYear: 2023 }]);
    expect(await playerCount(t)).toBe(3);
  });

  test("the sync flag cleared before a step runs ends the chain at once: no file is read, no cursor, and a resume starts from the beginning", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { calls } = installNhl(standardWorld());
    await new Promise((resolve) => setTimeout(resolve, 5));
    const started = await t.action(internal.hockeyRosterHistory.start, { confirm: "BULK_LOAD", fromSeason: 2023, toSeason: 2024 });
    expect(started.started).toBe(true);
    const askedAtStart = calls.length;
    vi.stubEnv("HOCKEY_SYNC_ENABLED", "");
    await settle(t);
    expect(calls).toHaveLength(askedAtStart);
    const stopped = await record(t);
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.history?.done).toBe(true);
    expect(stopped?.history?.cursor).toBeUndefined();
    expect(stopped?.history?.seasons).toEqual([]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    expect(await holderOf(t, "nhlPlayerId", "8999001")).toBeNull();

    vi.stubEnv("HOCKEY_SYNC_ENABLED", "true");
    await run(t, { fromSeason: 2023, toSeason: 2024, loadStartedAt: stopped!.history!.loadStartedAt });
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2023, toYear: 2024 }]);
  });

  test("a step resumed at a team offset walks only the teams from there", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    installNhl(standardWorld());
    const now = Date.now();
    const runId = "hrh-resume-test";
    expect((await t.mutation(internal.hockeySyncWrites.takeLease, { runId, now })).ok).toBe(true);
    await t.action(internal.hockeyRosterHistory.step, {
      run: { runId, startedAt: now, loadStartedAt: now, dryRun: false, fromSeason: 2023, toSeason: 2023 },
      pos: { season: 2023, offset: 1 },
      state: {
        seasons: [],
        waiting: [],
        totals: {},
        failures: [],
        current: {
          season: 2023,
          eligible: [
            { code: "91", teamId: w.foxes, rows: [{ nhlPlayerId: "8999001", fullName: "Corwin Ashbell" }] },
            { code: "92", teamId: w.wrens, rows: [{ nhlPlayerId: "8999004", fullName: "Ewan Marlowe" }] },
          ],
          pending: [],
          dates: [],
          failed: [],
          counts: { ...emptyCounts() },
          failures: [],
          rosterRows: 2,
          teams: 2,
        },
      },
    });
    await settle(t);
    expect(await holderOf(t, "nhlPlayerId", "8999001")).toBeNull();
    expect((await holderOf(t, "nhlPlayerId", "8999004"))?.teamYears).toEqual([{ teamId: w.wrens, fromYear: 2023, toYear: 2023 }]);
  });
});
