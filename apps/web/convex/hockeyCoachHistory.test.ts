/**
 * NEO-907 (H7) - the one-time NHL coach history on convex-test, with the NHL's
 * records API (coach records, franchise coaching histories, franchise team ids,
 * the coach list), the roster-file label HEADs and the player pages answered by a
 * stubbed `fetch` (nothing reaches the network). Every person, club and id is
 * invented (coach ids 9xx, player ids 8999xxx, NHL team ids 91-94, franchise ids
 * 81-84). A season is NB's stint year (its start).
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
import { hockeySyncIo } from "./hockeySync";
import type { PlayerSourceSlot } from "./lib/sourceSlots";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

// The action keeps the env it started with while each mutation reads it fresh: `actionFlag` is what the
// history action sees (undefined = the real env). `afterApply` runs once a real (not plan) write of the
// history's own mutation has landed, so a test can cut the flag between two teams.
const flagView = vi.hoisted(() => ({
  actionFlag: undefined as boolean | undefined,
  afterApply: undefined as (() => void) | undefined,
}));
vi.mock("./hockeySyncWrites", async (importOriginal) => {
  const real = await importOriginal<typeof import("./hockeySyncWrites")>();
  return {
    ...real,
    hockeyFlagOn: () => flagView.actionFlag ?? real.hockeyFlagOn(),
    planOrApply: async (...a: Parameters<typeof real.planOrApply>) => {
      const out = await real.planOrApply(...a);
      if (a[0] === false) flagView.afterApply?.();
      return out;
    },
  };
});

type T = ReturnType<typeof convexTest>;

/** 2026-12-14: the newest roster file is label 2027 (the 2026-27 season), so the history ends at 2025. */
const NOW = Date.UTC(2026, 11, 14, 12, 0);
const LAST_UPDATED = 1_700_000_000_000;

const fixtureDir = path.join(__dirname, "adapters", "__fixtures__");
const HEADER = fs.readFileSync(path.join(fixtureDir, "nhl-game-rosters-2027.csv"), "utf8").split("\n")[0].split(",");

const seasonId = (season: number) => season * 10000 + season + 1;

type CoachRecord = {
  coach: string;
  player?: string | null;
  name: string;
  franchise: string;
  start: number;
  end: number;
  /** Defaults to every season of the span, the lockout aside. */
  seasons?: number;
};
type World = {
  coachRecords: CoachRecord[] | number;
  /** A franchise's coaching-history HTML. */
  histories: Record<string, string>;
  historiesStatus?: number;
  franchiseTeams: Array<{ franchise: string; team: string; first?: number; last?: number | null }> | number;
  coachList: Array<{ id: string; name: string; birth?: string | null; player?: string | null }> | number;
  /** The label files that exist (their rows are empty: the night's roster pass has nothing to write). */
  labels: number[];
  headStatus?: number;
  /** The coach records are served this many rows to a page (default: all in one). */
  recordsPageSize?: number;
  /** The coach records page that starts at this row is refused with a 500. */
  failRecordsFrom?: number;
};

const spanCount = (start: number, end: number): number => {
  let n = 0;
  for (let s = start; s <= end; s++) if (s !== 2004) n += 1;
  return n;
};

function rosterCsv(): string {
  return HEADER.join(",") + "\n";
}

function installNhl(world: World) {
  const calls: string[] = [];
  const fake = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.host}${url.pathname}`);
    const body = (text: string, type: string) =>
      new Response(method === "HEAD" ? null : text, { status: 200, headers: { "content-type": type } });
    const refuse = (status: number) => new Response("nope", { status });
    const list = (rows: unknown[] | number) =>
      typeof rows === "number" ? refuse(rows) : body(JSON.stringify({ data: rows, total: rows.length }), "application/json");

    const file = /\/nhl_game_rosters\/game_rosters_(\d+)\.csv$/.exec(url.pathname);
    if (file) {
      if (method === "HEAD" && world.headStatus !== undefined) return refuse(world.headStatus);
      if (!world.labels.includes(Number(file[1]))) return refuse(404);
      return body(method === "HEAD" ? "" : rosterCsv(), "text/csv");
    }
    if (url.pathname === "/site/api/coach-franchise-records") {
      if (typeof world.coachRecords === "number") return refuse(world.coachRecords);
      // The night asks for the records ending in its season; the history asks for all.
      const only = /endSeason=(\d{8})/.exec(url.searchParams.get("cayenneExp") ?? "")?.[1];
      const from = Number(url.searchParams.get("start") ?? 0);
      if (world.failRecordsFrom !== undefined && from === world.failRecordsFrom) return refuse(500);
      const all = world.coachRecords.filter((r) => only === undefined || seasonId(r.end) === Number(only));
      const page = world.recordsPageSize === undefined ? all : all.slice(from, from + world.recordsPageSize);
      return body(
        JSON.stringify({
          total: all.length,
          data: page.map((r) => ({
            coach: { id: Number(r.coach), playerId: r.player === undefined || r.player === null ? null : Number(r.player) },
            coachName: r.name,
            franchiseId: Number(r.franchise),
            gameTypeId: 2,
            startSeason: seasonId(r.start),
            endSeason: seasonId(r.end),
            seasons: r.seasons ?? spanCount(r.start, r.end),
          })),
        }),
        "application/json",
      );
    }
    if (url.pathname === "/site/api/franchise-detail") {
      if (world.historiesStatus !== undefined) return refuse(world.historiesStatus);
      return list(Object.entries(world.histories).map(([id, html]) => ({ id: Number(id), coachingHistory: html })));
    }
    if (url.pathname === "/site/api/coach") {
      if (typeof world.coachList === "number") return refuse(world.coachList);
      return list(
        world.coachList.map((c) => ({
          id: Number(c.id),
          fullName: c.name,
          birthDate: c.birth ?? null,
          playerId: c.player === undefined || c.player === null ? null : Number(c.player),
        })),
      );
    }
    if (url.pathname === "/site/api/franchise-team-totals") {
      if (typeof world.franchiseTeams === "number") return refuse(world.franchiseTeams);
      return list(
        world.franchiseTeams.map((f) => ({
          franchiseId: Number(f.franchise),
          teamId: Number(f.team),
          gameTypeId: 2,
          triCode: "TMA",
          firstSeasonId: seasonId(f.first ?? 1917),
          lastSeasonId: f.last === undefined || f.last === null ? null : seasonId(f.last),
        })),
      );
    }
    if (/\/v1\/player\/\d+\/landing$/.test(url.pathname)) return refuse(404);
    return refuse(404);
  });
  vi.stubGlobal("fetch", fake);
  return { calls, fake };
}

const recordCalls = (calls: string[]) => calls.filter((c) => c.includes("records.nhl.com"));
const anyCalls = (calls: string[]) => calls.length;

beforeEach(() => {
  vi.stubEnv("HOCKEY_SYNC_ENABLED", "true");
  vi.stubEnv("ALLOW_BULK_LOAD", "true");
  vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
  hockeySyncIo.now = () => NOW;
});
afterEach(() => {
  flagView.actionFlag = undefined;
  flagView.afterApply = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  hockeySyncIo.now = () => Date.now();
});

/**
 * Hockey, a major league and the NB teams: Foxes (NHL id 91), Wrens (92), and
 * two era rows of id 93 (the Mighty Gulls to 2005, the Gulls from 2006).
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
      mighty: await team("Mighty Gulls", "93", { from: 1993, to: 2005 }),
      gulls: await team("Gale Gulls", "93", { from: 2006 }),
    } as {
      sportId: Id<"selectorOptions">;
      foxes: Id<"teams">;
      wrens: Id<"teams">;
      mighty: Id<"teams">;
      gulls: Id<"teams">;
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

type Args = { fromSeason: number; toSeason: number; dryRun?: boolean; loadStartedAt?: number; afterTeamId?: string };
async function run(t: T, args: Args) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = await t.action(internal.hockeyCoachHistory.start, { confirm: "BULK_LOAD", ...args });
  await settle(t);
  return started;
}
async function night(t: T) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = await t.action(internal.hockeySync.runNow, {});
  await settle(t);
  return started;
}

const record = (t: T) => t.query(internal.hockeyCoachHistory.readHistory, {});

const holderOf = (t: T, slot: PlayerSourceSlot, value: string) =>
  t.run(async (ctx) => {
    const rows = await ctx.db
      .query("playerSourceIds")
      .withIndex("by_slot_and_value", (q) => q.eq("slot", slot).eq("value", value))
      .collect();
    return rows.length === 1 ? await ctx.db.get(rows[0].playerId) : null;
  });

const playersNamed = (t: T, name: string) =>
  t.run(async (ctx) => (await ctx.db.query("players").collect()).filter((p) => p.name === name));

const tables = (t: T) =>
  t.run(async (ctx) => ({
    players: (await ctx.db.query("players").collect()).map(({ lastUpdated: _l, ...r }) => r),
    sourceIds: await ctx.db.query("playerSourceIds").collect(),
    suggestions: (await ctx.db.query("mlbSyncSuggestions").collect()).map(({ _creationTime: _c, ...r }) => r),
  }));

const li = (...lines: string[]) => `<ul>${lines.map((l) => `<li>${l}</li>`).join("")}</ul>`;

/** Two clubs and three coaches over the last years: a lockout-spanning stint, an interim, a two-stint coach. */
function standardWorld(): World {
  return {
    labels: [2027],
    coachRecords: [
      // 2000-2008 on one team: 8 seasons (2004 was never played), so one stint {2000, 2008}.
      { coach: "901", name: "Rowena Thistledown", franchise: "81", start: 2000, end: 2008 },
      // An interim: one season.
      { coach: "902", name: "Aldous Wrenfield", franchise: "82", start: 2010, end: 2010 },
    ],
    histories: {},
    franchiseTeams: [
      { franchise: "81", team: "91" },
      { franchise: "82", team: "92" },
    ],
    coachList: [
      { id: "901", name: "Rowena Thistledown", birth: "1960-01-01" },
      { id: "902", name: "Aldous Wrenfield", birth: "1965-02-02" },
    ],
  };
}

const manager = (teamId: Id<"teams">, fromYear: number, toYear: number) => ({ teamId, fromYear, toYear, role: "manager" as const });

describe("hockeyCoachHistory: the gates", () => {
  test("a real run needs the arming flag, the production phrase and the sync flag; nothing is fetched, leased or recorded", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installNhl(standardWorld());
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    await expect(
      t.action(internal.hockeyCoachHistory.start, { confirm: "BULK_LOAD", fromSeason: 1917, toSeason: 2025 }),
    ).rejects.toThrow(/not armed/);
    await expect(
      t.action(internal.hockeyCoachHistory.start, { confirm: "nope", fromSeason: 1917, toSeason: 2025, dryRun: true }),
    ).rejects.toThrow(/BULK_LOAD/);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(
      t.action(internal.hockeyCoachHistory.start, { confirm: "BULK_LOAD", fromSeason: 1917, toSeason: 2025 }),
    ).rejects.toThrow(/HOCKEY_COACH_HISTORY_PROD/);
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    vi.stubEnv("HOCKEY_SYNC_ENABLED", "");
    expect(
      await t.action(internal.hockeyCoachHistory.start, { confirm: "BULK_LOAD", fromSeason: 1917, toSeason: 2025 }),
    ).toEqual({ started: false, reason: "HOCKEY_SYNC_ENABLED is not true." });
    expect(anyCalls(fake.mock.calls)).toBe(0);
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
    const started = await t.action(internal.hockeyCoachHistory.start, {
      confirm: "BULK_LOAD",
      confirmProd: "HOCKEY_COACH_HISTORY_PROD",
      fromSeason: 2000,
      toSeason: 2025,
    });
    expect(started.started).toBe(true);
    await settle(t);
  });

  test("seasons before 1917, out of order, past the season before the newest file's, and a bad resume id are refused", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNhl(standardWorld());
    const start = (args: Args) => t.action(internal.hockeyCoachHistory.start, { confirm: "BULK_LOAD", dryRun: true, ...args });
    await expect(start({ fromSeason: 1916, toSeason: 2000 })).rejects.toThrow(/at least 1917/);
    await expect(start({ fromSeason: 2000, toSeason: 1999 })).rejects.toThrow(/in order/);
    await expect(start({ fromSeason: 1917, toSeason: 2026 })).rejects.toThrow(/at most 2025.*night owns that one/);
    await expect(start({ fromSeason: 1917, toSeason: 2025, afterTeamId: "ninety-one" })).rejects.toThrow(/afterTeamId/);
    await expect(start({ fromSeason: 1917, toSeason: 2025, loadStartedAt: NOW + 1e12 })).rejects.toThrow(/future/);
    expect((await run(t, { fromSeason: 1917, toSeason: 2025, dryRun: true })).started).toBe(true);
  });

  test("a failed label read, or no roster file for any year, starts nothing", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.headStatus = 500;
    const { fake } = installNhl(world);
    const args = { confirm: "BULK_LOAD", dryRun: true, fromSeason: 2000, toSeason: 2025 };
    expect((await t.action(internal.hockeyCoachHistory.start, args)).started).toBe(false);
    world.headStatus = undefined;
    world.labels = [];
    const none = await t.action(internal.hockeyCoachHistory.start, args);
    expect(none.started).toBe(false);
    expect(none.reason).toMatch(/No NHL roster file for any candidate year/);
    // Only label HEADs were asked: no coach source was read.
    expect(recordCalls(fake.mock.calls.map((c) => `${c[1]?.method ?? "GET"} ${new URL(String(c[0])).host}${new URL(String(c[0])).pathname}`))).toEqual([]);
    expect(await record(t)).toBeNull();
  });

  test("a lease held by the nightly refuses the start, and no coach source is read", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    await t.mutation(internal.hockeySyncWrites.takeLease, { runId: "night", now: Date.now() });
    const { calls } = installNhl(standardWorld());
    const started = await t.action(internal.hockeyCoachHistory.start, { confirm: "BULK_LOAD", fromSeason: 2000, toSeason: 2025 });
    expect(started).toEqual({ started: false, reason: "Another hockey sync run holds the lease." });
    expect(recordCalls(calls)).toEqual([]);
    expect(await record(t)).toBeNull();
  });

  test("a history run holds the lease the nightly takes: the night is refused while it runs, and the lease is released at its end", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNhl(standardWorld());
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await t.action(internal.hockeyCoachHistory.start, { confirm: "BULK_LOAD", fromSeason: 2000, toSeason: 2025 })).started).toBe(true);
    expect(await t.action(internal.hockeySync.runNow, { dryRun: true })).toEqual({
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

describe("hockeyCoachHistory: a run", () => {
  test("a coach of 2000 to 2008 across the lockout is one stint; an interim is a one-season stint; the coach slot is set", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { calls } = installNhl(standardWorld());
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    const rowena = await holderOf(t, "nhlCoachId", "901");
    expect(rowena?.name).toBe("Rowena Thistledown");
    expect(rowena?.teamYears).toEqual([manager(w.foxes, 2000, 2008)]);
    expect((await holderOf(t, "nhlCoachId", "902"))?.teamYears).toEqual([manager(w.wrens, 2010, 2010)]);
    // Four sources, once each (one page each here), and the label HEAD.
    expect(recordCalls(calls).map((c) => c.split("records.nhl.com")[1])).toEqual([
      "/site/api/coach-franchise-records",
      "/site/api/franchise-detail",
      "/site/api/franchise-team-totals",
      "/site/api/coach",
    ]);
    const r = await record(t);
    expect(r?.lastRun?.outcome).toBe("ok");
    expect(r?.history).toMatchObject({ done: true, cursor: "92", dryRun: false, skippedTotal: 0, waitingTotal: 0 });
    expect(r?.history?.teams.map((x) => [x.nhlTeamId, x.outcome, x.stints, x.coachSeasons])).toEqual([
      ["91", "ok", 1, 8],
      ["92", "ok", 1, 1],
    ]);
    expect(r?.leaseHeldUntil).toBeUndefined();
  });

  test("only the seasons asked for are written: a stint is cut at the range", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    installNhl(standardWorld());
    await run(t, { fromSeason: 2003, toSeason: 2005 });
    expect((await holderOf(t, "nhlCoachId", "901"))?.teamYears).toEqual([manager(w.foxes, 2003, 2005)]);
    expect(await holderOf(t, "nhlCoachId", "902")).toBeNull();
  });

  test("a team id with two era rows is split where the row changes: Mighty Gulls to Gulls", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    world.coachRecords = [{ coach: "911", name: "Sorrel Fenwick", franchise: "83", start: 2003, end: 2009 }];
    world.coachList = [{ id: "911", name: "Sorrel Fenwick" }];
    world.franchiseTeams = [{ franchise: "83", team: "93" }];
    installNhl(world);
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    const sorrel = await holderOf(t, "nhlCoachId", "911");
    expect(sorrel?.teamYears).toHaveLength(2);
    expect(sorrel?.teamYears).toEqual(expect.arrayContaining([manager(w.mighty, 2003, 2005), manager(w.gulls, 2006, 2009)]));
    const r = await record(t);
    // One NHL team id, two rows: one record row for the id.
    expect(r?.history?.teams.map((x) => [x.nhlTeamId, x.outcome])).toEqual([["93", "ok"]]);
    expect(r?.history?.cursor).toBe("93");
  });

  test("a coach who also played, held by his player id, ends as one player with both roles and both ids", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const played = { teamId: w.wrens, fromYear: 1985, toYear: 1995 };
    const id = await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      slot: ["nhlPlayerId", "8999201"],
      birthDate: "1965-05-05",
      teamYears: [played],
    });
    const world = standardWorld();
    world.coachRecords = [{ coach: "901", player: "8999201", name: "Rowena Thistledown", franchise: "81", start: 2000, end: 2002 }];
    installNhl(world);
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    expect(await playersNamed(t, "Rowena Thistledown")).toHaveLength(1);
    const row = await t.run((ctx) => ctx.db.get(id));
    expect(row?.teamYears).toHaveLength(2);
    expect(row?.teamYears).toEqual(expect.arrayContaining([played, manager(w.foxes, 2000, 2002)]));
    expect((await holderOf(t, "nhlCoachId", "901"))?._id).toBe(id);
    expect((await holderOf(t, "nhlPlayerId", "8999201"))?._id).toBe(id);
    expect((await record(t))?.lastRun?.counts.raised).toBe(0);
  });

  test("a coach named like an existing player, with no id to prove it, is asked about, not linked, and not written", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const rowena = await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      teamYears: [{ teamId: w.wrens, fromYear: 1985, toYear: 1995 }],
    });
    installNhl(standardWorld());
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    expect(await holderOf(t, "nhlCoachId", "901")).toBeNull();
    expect(await playersNamed(t, "Rowena Thistledown")).toHaveLength(1);
    expect((await t.run((ctx) => ctx.db.get(rowena)))?.teamYears).toHaveLength(1);
    const asked = (await t.run((ctx) => ctx.db.query("mlbSyncSuggestions").collect())).filter(
      (q) => q.kind === "playerIdentity" && q.targetId === rowena,
    );
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ syncSource: "nhl", sourceId: { slot: "nhlCoachId", value: "901" }, rosterTeamId: w.foxes });
    // The other coach, with no question, is written; and a rerun asks nothing new.
    expect((await holderOf(t, "nhlCoachId", "902"))?.name).toBe("Aldous Wrenfield");
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    expect((await t.run((ctx) => ctx.db.query("mlbSyncSuggestions").collect())).filter((q) => q.kind === "playerIdentity")).toHaveLength(1);
  });

  // NEO-817: a history run never takes the newest id (it sends no list of the club's ids).
  test("a coach NB holds under another id, with the stint already covering the record, is asked about, never given the new id", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const rowena = await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      slot: ["nhlCoachId", "895"],
      teamYears: [manager(w.foxes, 2000, 2008)],
    });
    installNhl(standardWorld());
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    expect((await holderOf(t, "nhlCoachId", "895"))?._id).toBe(rowena);
    expect(await holderOf(t, "nhlCoachId", "901")).toBeNull();
    const asked = (await t.run((ctx) => ctx.db.query("mlbSyncSuggestions").collect())).filter(
      (q) => q.kind === "playerIdentity" && q.targetId === rowena,
    );
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ sourceId: { slot: "nhlCoachId", value: "901" } });
  });

  test("a gap in the record is settled by the dated coaching history: two stints on one team, two calls", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    // Tamsin coached 4 of the 5 seasons of 2010-2014; the history says which.
    world.coachRecords = [
      { coach: "921", name: "Tamsin Rookwood", franchise: "81", start: 2010, end: 2014, seasons: 4 },
      { coach: "922", name: "Marlow Dunhill", franchise: "81", start: 2012, end: 2012 },
    ];
    world.coachList = [
      { id: "921", name: "Tamsin Rookwood" },
      { id: "922", name: "Marlow Dunhill" },
    ];
    world.histories = {
      "81": li(
        "Tamsin Rookwood: Oct. 1, 2010 - Apr. 30, 2012",
        "Marlow Dunhill: Oct. 1, 2012 - Apr. 30, 2013",
        "Tamsin Rookwood: Oct. 1, 2013 - Apr. 30, 2015",
      ),
    };
    installNhl(world);
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    const tamsin = await holderOf(t, "nhlCoachId", "921");
    expect(tamsin?.teamYears).toHaveLength(2);
    expect(tamsin?.teamYears).toEqual(expect.arrayContaining([manager(w.foxes, 2010, 2011), manager(w.foxes, 2013, 2014)]));
    expect((await holderOf(t, "nhlCoachId", "922"))?.teamYears).toEqual([manager(w.foxes, 2012, 2012)]);
    const r = await record(t);
    expect(r?.history?.teams).toHaveLength(1);
    expect(r?.history?.teams[0]).toMatchObject({ nhlTeamId: "91", outcome: "ok", stints: 3, coachSeasons: 5 });
    expect(r?.lastRun?.counts.fetched).toBeGreaterThan(0);
  });

  test("a record the rules cannot settle is skipped and listed with its reason; nothing is written for it", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    // Three of six seasons, no dated history: not guessed.
    world.coachRecords = [
      ...(world.coachRecords as CoachRecord[]),
      { coach: "931", name: "Edmund Gerrow", franchise: "81", start: 1925, end: 1930, seasons: 3 },
    ];
    world.coachList = [...(world.coachList as Array<{ id: string; name: string }>), { id: "931", name: "Edmund Gerrow" }];
    installNhl(world);
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    expect(await holderOf(t, "nhlCoachId", "931")).toBeNull();
    expect(await playersNamed(t, "Edmund Gerrow")).toHaveLength(0);
    const r = await record(t);
    expect(r?.history?.skippedTotal).toBe(1);
    expect(r?.history?.skipped).toEqual([
      { nhlCoachId: "931", coach: "Edmund Gerrow", franchiseId: "81", firstSeason: 1925, lastSeason: 1930, seasons: 3, reason: "season-count" },
    ]);
    expect(r?.lastRun?.outcome).toBe("ok");
    expect((await holderOf(t, "nhlCoachId", "901"))?.name).toBe("Rowena Thistledown");
  });

  test("a team id no NB team holds waits: its coaches are not written, and the id and seasons are listed", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.coachRecords = [
      ...(world.coachRecords as CoachRecord[]),
      { coach: "941", name: "Perrin Aldous", franchise: "84", start: 2012, end: 2014 },
    ];
    world.franchiseTeams = [...(world.franchiseTeams as Array<{ franchise: string; team: string }>), { franchise: "84", team: "94" }];
    world.coachList = [...(world.coachList as Array<{ id: string; name: string }>), { id: "941", name: "Perrin Aldous" }];
    installNhl(world);
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    expect(await holderOf(t, "nhlCoachId", "941")).toBeNull();
    const r = await record(t);
    expect(r?.history?.waitingTotal).toBe(1);
    expect(r?.history?.waiting).toEqual([{ nhlTeamId: "94", firstSeason: 2012, lastSeason: 2014, rows: 3 }]);
    expect(r?.history?.teams.map((x) => x.nhlTeamId)).toEqual(["91", "92"]);
    expect(r?.lastRun?.outcome).toBe("ok");
  });

  test("a dry run writes nothing but its record, flag or no flag, and lists the same skipped and waiting", async () => {
    vi.stubEnv("HOCKEY_SYNC_ENABLED", "");
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNhl(standardWorld());
    const before = await tables(t);
    expect((await run(t, { fromSeason: 1917, toSeason: 2025, dryRun: true })).started).toBe(true);
    expect(await tables(t)).toEqual(before);
    const r = await record(t);
    expect(r?.history).toMatchObject({ done: true, dryRun: true, cursor: "92" });
    expect(r?.history?.teams.map((x) => x.nhlTeamId)).toEqual(["91", "92"]);
    expect(r?.lastRun?.detail?.dryRun).toBe(true);
  });

  test("a dry run's counts equal the real run's, team by team, over the same rows", async () => {
    const world = standardWorld();
    world.coachRecords = [
      ...(world.coachRecords as CoachRecord[]),
      { coach: "921", name: "Tamsin Rookwood", franchise: "81", start: 2012, end: 2014 },
    ];
    world.coachList = [...(world.coachList as Array<{ id: string; name: string }>), { id: "921", name: "Tamsin Rookwood" }];
    const seed = async (t: T) => {
      const w = await seedWorld(t);
      // Aldous is already held with an older stint to extend.
      await seedPlayer(t, w.sportId, "Aldous Wrenfield", { slot: ["nhlCoachId", "902"], teamYears: [manager(w.wrens, 2008, 2009)] });
    };
    const dry = convexTest(schema, modules);
    await seed(dry);
    installNhl(world);
    await run(dry, { fromSeason: 1917, toSeason: 2025, dryRun: true });
    const planned = (await record(dry))?.history?.teams;

    const real = convexTest(schema, modules);
    await seed(real);
    await run(real, { fromSeason: 1917, toSeason: 2025 });
    const written = (await record(real))?.history?.teams;

    expect(planned?.map((x) => x.counts)).toEqual(written?.map((x) => x.counts));
    expect(planned?.length).toBe(2);
    // Something real was counted.
    expect(Object.values(written?.[0].counts ?? {}).some((n) => n > 0)).toBe(true);
  });

  test("a rerun writes nothing: no new people, no new stints, no new question", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNhl(standardWorld());
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    const before = await tables(t);
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    expect(await tables(t)).toEqual(before);
    const again = await record(t);
    expect(again?.lastRun?.outcome).toBe("ok");
    expect(again?.lastRun?.counts).toMatchObject({ created: 0, raised: 0 });
    expect(again?.history?.teams.every((x) => Object.keys(x.counts).every((k) => !/created|added|extended/i.test(k) || x.counts[k] === 0))).toBe(true);
  });

  test("a coach already held with a touching older stint on the same team has it extended, not doubled", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      slot: ["nhlCoachId", "901"],
      teamYears: [manager(w.foxes, 1998, 1999)],
    });
    installNhl(standardWorld());
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    expect((await t.run((ctx) => ctx.db.get(id)))?.teamYears).toEqual([manager(w.foxes, 1998, 2008)]);
  });
});

describe("hockeyCoachHistory: stopping and resuming", () => {
  test("a failed read of a coach source runs nothing: no write, the lease released, the record says why", async () => {
    for (const key of ["coachRecords", "franchiseTeams"] as const) {
      const t = convexTest(schema, modules);
      await seedWorld(t);
      const world = standardWorld();
      (world[key] as number | unknown[]) = 403;
      installNhl(world);
      const before = await tables(t);
      await run(t, { fromSeason: 1917, toSeason: 2025 });
      expect(await tables(t)).toEqual(before);
      const r = await record(t);
      expect(r?.lastRun?.outcome).toBe("failed");
      expect(r?.history).toMatchObject({ done: true });
      expect(r?.history?.cursor).toBeUndefined();
      expect(r?.history?.teams).toEqual([]);
      expect(r?.leaseHeldUntil).toBeUndefined();
    }
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.historiesStatus = 403;
    installNhl(world);
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    expect((await record(t))?.lastRun?.outcome).toBe("failed");
  });

  test("a coach list that cannot be read does not stop the run: the coaches are written without birth dates and the record says so", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    world.coachList = 403;
    installNhl(world);
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    const r = await record(t);
    expect(r?.lastRun?.outcome).toBe("ok");
    expect(r?.lastRun?.detail?.failures.join(" ")).toContain("coach list could not be read");
    expect(r?.lastRun?.counts.failedFetches).toBe(1);
    expect(r?.history?.teams.map((x) => [x.nhlTeamId, x.outcome])).toEqual([
      ["91", "ok"],
      ["92", "ok"],
    ]);
    expect((await holderOf(t, "nhlCoachId", "901"))?.teamYears).toEqual([manager(w.foxes, 2000, 2008)]);
    expect((await holderOf(t, "nhlCoachId", "902"))?.teamYears).toEqual([manager(w.wrens, 2010, 2010)]);
    expect(r?.leaseHeldUntil).toBeUndefined();
  });

  test("coach records over two pages are all consumed: the coach on the second page is written", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    world.recordsPageSize = 1; // two records, one to a page: the second coach is only on page 2
    const { calls } = installNhl(world);
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    const pages = calls.filter((c) => c.endsWith("/site/api/coach-franchise-records"));
    expect(pages).toHaveLength(2);
    expect((await holderOf(t, "nhlCoachId", "901"))?.teamYears).toEqual([manager(w.foxes, 2000, 2008)]);
    expect((await holderOf(t, "nhlCoachId", "902"))?.teamYears).toEqual([manager(w.wrens, 2010, 2010)]);
    const r = await record(t);
    expect(r?.lastRun?.outcome).toBe("ok");
    expect(r?.history?.teams.map((x) => x.nhlTeamId)).toEqual(["91", "92"]);
  });

  test("a failing second page of the coach records writes nothing, releases the lease and says why", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.recordsPageSize = 1;
    world.failRecordsFrom = 1;
    installNhl(world);
    const before = await tables(t);
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    // Not even the coach on page 1 is written: a part of the list is never used.
    expect(await tables(t)).toEqual(before);
    const r = await record(t);
    expect(r?.lastRun?.outcome).toBe("failed");
    expect(r?.lastRun?.error).toMatch(/coach records from row 1/);
    expect(r?.history).toMatchObject({ done: true });
    expect(r?.history?.teams).toEqual([]);
    expect(r?.leaseHeldUntil).toBeUndefined();
  });

  test("a skipped record keeps at most 80 characters of the coach's name", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    // Seven seasons of a ten-season span, with no dated history: nothing settles it.
    world.coachRecords = [{ coach: "903", name: "Q".repeat(200), franchise: "81", start: 2010, end: 2019, seasons: 7 }];
    world.coachList = [];
    installNhl(world);
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    const r = await record(t);
    expect(r?.history?.skippedTotal).toBe(1);
    expect(r?.history?.skipped).toHaveLength(1);
    expect(r?.history?.skipped[0].coach).toBe("Q".repeat(80));
  });

  test("the sync flag cut after the first team's write stops the run with the cursor at that team; a resume at the cursor writes the rest without doubling", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    installNhl(standardWorld());
    // The action keeps seeing the flag ON; the mutations read it as off once the first team's write has landed.
    flagView.actionFlag = true;
    flagView.afterApply = () => {
      flagView.afterApply = undefined;
      vi.stubEnv("HOCKEY_SYNC_ENABLED", "");
    };
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    const stopped = await record(t);
    expect(stopped?.lastRun?.outcome).toBe("failed");
    expect(stopped?.lastRun?.error).toMatch(/HOCKEY_SYNC_ENABLED is not true: the run was stopped/);
    expect(stopped?.history).toMatchObject({ done: true, cursor: "91" });
    expect(stopped?.history?.teams.map((x) => x.nhlTeamId)).toEqual(["91"]);
    expect(stopped?.leaseHeldUntil).toBeUndefined();
    expect((await holderOf(t, "nhlCoachId", "901"))?.teamYears).toEqual([manager(w.foxes, 2000, 2008)]);
    expect(await holderOf(t, "nhlCoachId", "902")).toBeNull();

    flagView.actionFlag = undefined;
    vi.stubEnv("HOCKEY_SYNC_ENABLED", "true");
    const loadStartedAt = stopped!.history!.loadStartedAt;
    await run(t, { fromSeason: 1917, toSeason: 2025, afterTeamId: stopped!.history!.cursor, loadStartedAt });
    const resumed = await record(t);
    expect(resumed?.lastRun?.outcome).toBe("ok");
    expect(resumed?.history).toMatchObject({ done: true, cursor: "92", loadStartedAt });
    expect(resumed?.history?.teams.map((x) => x.nhlTeamId)).toEqual(["92"]);
    expect((await holderOf(t, "nhlCoachId", "901"))?.teamYears).toEqual([manager(w.foxes, 2000, 2008)]);
    expect((await holderOf(t, "nhlCoachId", "902"))?.teamYears).toEqual([manager(w.wrens, 2010, 2010)]);
    expect(await playersNamed(t, "Rowena Thistledown")).toHaveLength(1);
  });

  test("the sync flag cleared before a step runs ends the chain at once: no source is read, no cursor", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { calls } = installNhl(standardWorld());
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await t.action(internal.hockeyCoachHistory.start, { confirm: "BULK_LOAD", fromSeason: 1917, toSeason: 2025 })).started).toBe(true);
    const asked = calls.length;
    vi.stubEnv("HOCKEY_SYNC_ENABLED", "");
    await settle(t);
    expect(calls).toHaveLength(asked);
    const r = await record(t);
    expect(r?.lastRun?.outcome).toBe("failed");
    expect(r?.history?.cursor).toBeUndefined();
    expect(r?.leaseHeldUntil).toBeUndefined();
    expect(await holderOf(t, "nhlCoachId", "901")).toBeNull();
  });
});

describe("hockeyCoachHistory: the current season belongs to the night", () => {
  test("a coach still coaching is written to the season before the newest file's; the night extends him by its own season, and the two never disagree", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    // Coaching 2020 to the present (2026): the history writes 2020-2025.
    world.coachRecords = [{ coach: "951", name: "Isolde Kerrigan", franchise: "81", start: 2020, end: 2026 }];
    world.coachList = [{ id: "951", name: "Isolde Kerrigan" }];
    installNhl(world);
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    const id = (await holderOf(t, "nhlCoachId", "951"))!._id;
    expect((await t.run((ctx) => ctx.db.get(id)))?.teamYears).toEqual([manager(w.foxes, 2020, 2025)]);

    // The night's coach pass reads the coaches of its season (2026) and extends the stint by one year.
    await night(t);
    expect((await t.run((ctx) => ctx.db.get(id)))?.teamYears).toEqual([manager(w.foxes, 2020, 2026)]);
    expect(await playersNamed(t, "Isolde Kerrigan")).toHaveLength(1);

    // A history run after the night finds the season already covered: it writes nothing.
    const before = await tables(t);
    await run(t, { fromSeason: 1917, toSeason: 2025 });
    expect(await tables(t)).toEqual(before);
    expect((await t.run((ctx) => ctx.db.get(id)))?.teamYears).toEqual([manager(w.foxes, 2020, 2026)]);
  });
});
