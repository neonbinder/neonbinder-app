/**
 * NEO-834 (A4) - the nightly NBA and WNBA sync end to end on convex-test, with
 * sportsdataverse's files and ESPN answered by a stubbed `fetch` (nothing
 * reaches the network). Every person, club and id is invented (athlete, coach
 * and team ids >= 9000000; the small ids 1 to 3 appear only to show an id
 * clash between the leagues). The roster CSVs are built here on the real
 * header, taken from the adapter fixtures.
 *
 * Every test asserts the rows left behind and the `basketballSyncState`
 * summary.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId, sourceIdsOfPlayer } from "./lib/playerSourceIds";
import { basketballSyncIo } from "./basketballSync";
import { CARRY_CAPS } from "./lib/mlbSync/carryCaps";
import { DEFAULT_SAFETY_THRESHOLDS } from "./lib/mlbSync/safetyStop";
import type { PlayerSourceSlot } from "./lib/sourceSlots";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
type League = "nba" | "wnba";
const ADMIN = { subject: "admin", role: "admin" };

/** NB's year for both leagues' current season: the NBA's `rosters_2027` is 2026-27. */
const S = 2026;
const NOW = Date.UTC(2026, 11, 14, 12, 0);
const WINDOW_NBA = { start: "2026-10-20T07:00Z", end: "2027-04-12T06:59Z" };
const WINDOW_WNBA = { start: "2026-05-16T07:00Z", end: "2026-09-20T06:59Z" };
/** An invented in-season window for the WNBA, so a night that tests coaches runs them. */
const WINDOW_WNBA_OPEN = { start: "2026-05-16T07:00Z", end: "2027-09-20T06:59Z" };

const fixtureDir = path.join(__dirname, "lib", "basketballSync", "__fixtures__");
const HEADER = fs.readFileSync(path.join(fixtureDir, "nba_rosters_2027.csv"), "utf8").split("\n")[0].split(",");

// ---------------------------------------------------------------------------
// The stubbed sportsdataverse and ESPN
// ---------------------------------------------------------------------------

type RosterRow = { team: string; id: string; name: string; dob?: string };
type CoachAnswer = Array<{ id: string; first: string; last: string }> | number;

type World = {
  /** The newest roster label each league's files carry; `null` = none (every HEAD is a 404). */
  labels: Record<League, number | null>;
  /** A league's roster file rows, or an HTTP status to refuse it with. */
  rosters: Record<League, RosterRow[] | number>;
  /** A team's site roster `coach` list, or an HTTP status; absent = no coach. */
  coaches: Record<string, CoachAnswer>;
  /** A league's regular season, or an HTTP status for the read. */
  windows: Record<League, { start: string; end: string } | number>;
};

function rosterCsv(label: number, rows: RosterRow[]): string {
  const lines = rows.map((r) => {
    const cell = (column: string): string =>
      ({
        season: String(label),
        team_id: r.team,
        athlete_id: r.id,
        full_name: r.name,
        date_of_birth: r.dob ?? "",
      })[column] ?? "";
    return HEADER.map(cell).join(",");
  });
  return [HEADER.join(","), ...lines].join("\n") + "\n";
}

function emptyWorld(): World {
  return {
    labels: { nba: 2027, wnba: 2026 },
    rosters: { nba: [], wnba: [] },
    coaches: {},
    windows: { nba: WINDOW_NBA, wnba: WINDOW_WNBA_OPEN },
  };
}

function installEspn(world: World) {
  const calls: string[] = [];
  const fake = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.host}${url.pathname}`);
    const text = (body: string, type: string) =>
      new Response(method === "HEAD" ? null : body, { status: 200, headers: { "content-type": type } });

    const file = /\/espn_(nba|wnba)_rosters\/rosters_(\d+)\.csv$/.exec(url.pathname);
    if (file) {
      const league = file[1] as League;
      const label = Number(file[2]);
      if (world.labels[league] !== label) return new Response("nope", { status: 404 });
      const rows = world.rosters[league];
      // The label search (HEAD) finds the file; only the read of it is refused.
      if (method === "HEAD") return text("", "text/csv");
      if (typeof rows === "number") return new Response("nope", { status: rows });
      return text(rosterCsv(label, rows), "text/csv");
    }
    const site = /\/sports\/basketball\/(nba|wnba)\/teams\/(\d+)\/roster$/.exec(url.pathname);
    if (site) {
      const answer = world.coaches[`${site[1]}:${site[2]}`] ?? [];
      if (typeof answer === "number") return new Response("nope", { status: answer });
      const coach = answer.map((c) => ({ id: c.id, firstName: c.first, lastName: c.last }));
      return text(JSON.stringify({ athletes: [], coach }), "application/json");
    }
    const season = /\/leagues\/(nba|wnba)\/seasons\/(\d+)\/types\/2$/.exec(url.pathname);
    if (season) {
      const w = world.windows[season[1] as League];
      if (typeof w === "number") return new Response("nope", { status: w });
      return text(JSON.stringify({ id: "2", type: 2, startDate: w.start, endDate: w.end }), "application/json");
    }
    return new Response("nope", { status: 404 });
  });
  vi.stubGlobal("fetch", fake);
  return { calls, fake };
}

const siteCalls = (calls: string[]) => calls.filter((c) => c.includes("site.web.api.espn.com"));

beforeEach(() => {
  vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true");
  basketballSyncIo.now = () => NOW;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  basketballSyncIo.now = () => Date.now();
});

// ---------------------------------------------------------------------------
// Seeds and reads
// ---------------------------------------------------------------------------

type Slots = { nba?: Id<"teams">; wnba?: Id<"teams"> };

/**
 * The basketball sport and NB teams linked in each league's slot. The id 9000101
 * is in BOTH leagues, on two different NB teams (the Foxes and the Wrens), and
 * 9000102 / 9000103 are one club each.
 */
async function seedWorld(t: T, leaveOut: string[] = []) {
  return t.run(async (ctx) => {
    const sport = (value: string) =>
      ctx.db.insert("selectorOptions", { level: "sport", value, platformData: {}, children: [], lastUpdated: 1_700_000_000_000 });
    const sportId = await sport("Basketball");
    const team = async (key: string, name: string, externalIds: { espnNbaTeamId?: string; espnWnbaTeamId?: string }) =>
      leaveOut.includes(key)
        ? undefined
        : ctx.db.insert("teams", {
            name,
            nameNormalized: normalizeTeamName(name),
            sportId,
            externalIds,
            lastUpdated: 1_700_000_000_000,
          });
    return {
      sportId,
      foxes: await team("nba:9000101", "Harbor Foxes", { espnNbaTeamId: "9000101" }),
      herons: await team("nba:9000102", "Lakeview Herons", { espnNbaTeamId: "9000102" }),
      wrens: await team("wnba:9000101", "Prairie Wrens", { espnWnbaTeamId: "9000101" }),
      larks: await team("wnba:9000103", "Summit Larks", { espnWnbaTeamId: "9000103" }),
    } as {
      sportId: Id<"selectorOptions">;
      foxes: Id<"teams">;
      herons: Id<"teams">;
      wrens: Id<"teams">;
      larks: Id<"teams">;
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
    birthYear?: number;
    teamYears?: Array<{ teamId: Id<"teams">; fromYear?: number; toYear?: number; role?: "manager" }>;
  } = {},
) {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.birthDate !== undefined ? { birthDate: extra.birthDate } : {}),
      ...(extra.birthYear !== undefined ? { birthYear: extra.birthYear } : {}),
      ...(extra.teamYears ? { teamYears: extra.teamYears } : {}),
      lastUpdated: 1_700_000_000_000,
    });
    if (extra.slot) await linkPlayerSourceId(ctx, id, extra.slot[0], extra.slot[1]);
    return id;
  });
}

const scheduled = (t: T) => t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());

async function settle(t: T) {
  for (let i = 0; i < 200; i++) {
    await drainScheduled(t);
    const open = (await scheduled(t)).filter((s) => s.state.kind === "pending" || s.state.kind === "inProgress");
    if (open.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("The sync chain did not finish.");
}

async function night(t: T, args: { dryRun?: boolean; override?: boolean } = {}) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = await t.action(internal.basketballSync.runNow, args);
  await settle(t);
  return started;
}

const state = async (t: T) => {
  const rows = await t.query(internal.basketballSyncWrites.readState, {});
  return Object.fromEntries(rows.map((r) => [r.pass, r]));
};

/** Every row the night may write, as stored (minus `lastUpdated`). */
async function snapshot(t: T) {
  return t.run(async (ctx) => {
    const strip = <R extends { lastUpdated?: number }>(r: R) => {
      const { lastUpdated: _ignored, ...rest } = r;
      return rest;
    };
    return {
      players: (await ctx.db.query("players").collect()).map(strip),
      sourceIds: await ctx.db.query("playerSourceIds").collect(),
      suggestions: (await ctx.db.query("mlbSyncSuggestions").collect()).map((r) => {
        const { _creationTime: _c, ...rest } = r as typeof r & { lastSeenAt?: number };
        return rest;
      }),
      teams: (await ctx.db.query("teams").collect()).map(strip),
    };
  });
}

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

const questions = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());

/** A small two-league night: NBA Foxes + Herons, WNBA Wrens, and a coach on each of two clubs. */
function standardWorld(): World {
  const w = emptyWorld();
  w.rosters.nba = [
    { team: "9000101", id: "9000001", name: "Corwin Ashbell", dob: "2001-03-14T07:00Z" },
    { team: "9000101", id: "9000002", name: "Dalton Quillmere", dob: "1998-09-02T07:00Z" },
    { team: "9000102", id: "9000004", name: "Ewan Marlowe", dob: "2003-05-21T07:00Z" },
  ];
  w.rosters.wnba = [
    { team: "9000101", id: "9000101", name: "Juniper Kestrelby", dob: "2000-06-12T07:00Z" },
    { team: "9000103", id: "9000102", name: "Kestrel Vandermere", dob: "1997-12-25T08:00Z" },
  ];
  w.coaches["nba:9000101"] = [{ id: "9100001", first: "Rowena", last: "Thistledown" }];
  w.coaches["wnba:9000103"] = [{ id: "9100004", first: "Penrose", last: "Hallowell" }];
  return w;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("basketballSync: the flag", () => {
  test("flag off: the cron entry starts nothing and fetches nothing", async () => {
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installEspn(standardWorld());
    const started = await t.action(internal.basketballSync.nightly, {});
    expect(started).toEqual({ started: false, reason: "BASKETBALL_SYNC_ENABLED is not true." });
    await settle(t);
    expect(fake).not.toHaveBeenCalled();
    expect(await scheduled(t)).toHaveLength(0);
    const real = await t.action(internal.basketballSync.runNow, {});
    expect(real.started).toBe(false);
    expect(fake).not.toHaveBeenCalled();
    // Nothing was read or written: not even a state row.
    expect(await t.run(async (ctx) => ctx.db.query("basketballSyncState").collect())).toEqual([]);
  });
});

describe("basketballSync: a night", () => {
  test("a dry run writes nothing but its summary, flag or no flag, and makes no coach write", async () => {
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedPlayer(t, w.sportId, "Corwin Ashbell", {
      slot: ["espnNbaAthleteId", "9000001"],
      teamYears: [{ teamId: w.foxes, fromYear: 2024 }],
    });
    installEspn(standardWorld());
    const before = await snapshot(t);
    const started = await night(t, { dryRun: true });
    expect(started.started).toBe(true);
    expect(await snapshot(t)).toEqual(before);
    const s = await state(t);
    for (const pass of ["nbaRosters", "wnbaRosters", "nbaCoaches", "wnbaCoaches"] as const) {
      expect(s[pass].lastRun?.outcome).toBe("ok");
      expect(s[pass].lastRun?.detail?.dryRun).toBe(true);
      expect(s[pass].lastSuccessStartedAt).toBeUndefined();
    }
    // The plan saw the work it would do, in every pass.
    expect(s.nbaRosters.lastRun?.counts.created).toBeGreaterThan(0);
    expect(s.wnbaRosters.lastRun?.counts.created).toBeGreaterThan(0);
    expect(s.nbaCoaches.lastRun?.counts.created).toBe(1);
    expect(s.wnbaCoaches.lastRun?.counts.created).toBe(1);
  });

  test("first night: NBA label 2027 writes a 2026 stint, WNBA label 2026 writes 2026; a rerun writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    installEspn(standardWorld());
    expect((await night(t)).started).toBe(true);
    const s = await state(t);
    for (const pass of ["nbaRosters", "wnbaRosters", "nbaCoaches", "wnbaCoaches"] as const) {
      expect(s[pass].lastRun?.outcome).toBe("ok");
      expect(s[pass].lastSuccessStartedAt).toBeDefined();
      // The year the take-off undoes is NB's, never the file's label.
      expect(s[pass].lastRun?.season).toBe(S);
    }
    expect(s.nbaRosters.lastRun?.sourceSeason).toBe(2027);
    expect(s.nbaCoaches.lastRun?.sourceSeason).toBe(2027);
    expect(s.wnbaRosters.lastRun?.sourceSeason).toBe(2026);

    const corwin = await holderOf(t, "espnNbaAthleteId", "9000001");
    expect(corwin?.name).toBe("Corwin Ashbell");
    expect(corwin?.birthDate).toBe("2001-03-14");
    expect(corwin?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2026, toYear: 2026 }]);
    const juniper = await holderOf(t, "espnWnbaAthleteId", "9000101");
    expect(juniper?.name).toBe("Juniper Kestrelby");
    expect(juniper?.teamYears).toEqual([{ teamId: w.wrens, fromYear: 2026, toYear: 2026 }]);
    // Head coaches: a manager stint and the league's coach slot.
    expect((await holderOf(t, "espnNbaCoachId", "9100001"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: 2026, toYear: 2026, role: "manager" },
    ]);
    expect((await holderOf(t, "espnWnbaCoachId", "9100004"))?.teamYears).toEqual([
      { teamId: w.larks, fromYear: 2026, toYear: 2026, role: "manager" },
    ]);
    // No team was created.
    expect(await t.run(async (ctx) => (await ctx.db.query("teams").collect()).length)).toBe(4);

    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    const again = await state(t);
    for (const pass of ["nbaRosters", "wnbaRosters", "nbaCoaches", "wnbaCoaches"] as const) {
      const c = again[pass].lastRun?.counts;
      expect(again[pass].lastRun?.outcome).toBe("ok");
      expect(c?.created).toBe(0);
      expect(c?.updated).toBe(0);
      expect(c?.raised).toBe(0);
    }
  });

  test("one athlete id and one team id in both leagues reach two people and two teams", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = emptyWorld();
    // Athlete 9000001 and team 9000101 mean one person and one club in each league.
    world.rosters.nba = [{ team: "9000101", id: "9000001", name: "Corwin Ashbell", dob: "2001-03-14T07:00Z" }];
    world.rosters.wnba = [{ team: "9000101", id: "9000001", name: "Juniper Kestrelby", dob: "2000-06-12T07:00Z" }];
    world.coaches["nba:9000101"] = [{ id: "9100001", first: "Rowena", last: "Thistledown" }];
    world.coaches["wnba:9000101"] = [{ id: "9100001", first: "Penrose", last: "Hallowell" }];
    installEspn(world);
    // The plan's carried keys are scoped by slot: neither league reads the other's
    // as already planned, so a dry run counts both creates, in every pass.
    await night(t, { dryRun: true });
    const planned = await state(t);
    for (const pass of ["nbaRosters", "wnbaRosters", "nbaCoaches", "wnbaCoaches"] as const) {
      expect(planned[pass].lastRun?.counts.created).toBe(1);
    }
    await night(t);
    const s = await state(t);
    expect(s.nbaRosters.lastRun?.outcome).toBe("ok");
    expect(s.wnbaRosters.lastRun?.outcome).toBe("ok");
    expect(s.nbaRosters.lastRun?.counts.created).toBe(1);
    expect(s.wnbaRosters.lastRun?.counts.created).toBe(1);
    const nbaPerson = await holderOf(t, "espnNbaAthleteId", "9000001");
    const wnbaPerson = await holderOf(t, "espnWnbaAthleteId", "9000001");
    expect(nbaPerson?.name).toBe("Corwin Ashbell");
    expect(wnbaPerson?.name).toBe("Juniper Kestrelby");
    expect(nbaPerson?._id).not.toBe(wnbaPerson?._id);
    expect(nbaPerson?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2026, toYear: 2026 }]);
    expect(wnbaPerson?.teamYears).toEqual([{ teamId: w.wrens, fromYear: 2026, toYear: 2026 }]);
    // The same goes for the coach ids: two coaches, each on his league's club.
    const nbaCoach = await holderOf(t, "espnNbaCoachId", "9100001");
    const wnbaCoach = await holderOf(t, "espnWnbaCoachId", "9100001");
    expect(nbaCoach?.name).toBe("Rowena Thistledown");
    expect(wnbaCoach?.name).toBe("Penrose Hallowell");
    expect(nbaCoach?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2026, toYear: 2026, role: "manager" }]);
    expect(wnbaCoach?.teamYears).toEqual([{ teamId: w.wrens, fromYear: 2026, toYear: 2026, role: "manager" }]);
    expect(await t.run(async (ctx) => (await ctx.db.query("players").collect()).length)).toBe(4);
  });

  test("a WNBA row whose athlete id an NBA player holds is not him: his NBA id never matches in the other league", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // The NBA's athlete 9000001 is Corwin; in the WNBA the same number is somebody else.
    const corwin = await seedPlayer(t, w.sportId, "Corwin Ashbell", {
      slot: ["espnNbaAthleteId", "9000001"],
      birthDate: "2001-03-14",
      birthYear: 2001,
      teamYears: [{ teamId: w.foxes, fromYear: 2025, toYear: 2025 }],
    });
    const world = emptyWorld();
    world.rosters.wnba = [{ team: "9000101", id: "9000001", name: "Juniper Kestrelby", dob: "2000-06-12T07:00Z" }];
    installEspn(world);
    await night(t);
    expect((await holderOf(t, "espnNbaAthleteId", "9000001"))?._id).toBe(corwin);
    const juniper = await holderOf(t, "espnWnbaAthleteId", "9000001");
    expect(juniper?.name).toBe("Juniper Kestrelby");
    expect(juniper?._id).not.toBe(corwin);
    expect(juniper?.teamYears).toEqual([{ teamId: w.wrens, fromYear: 2026, toYear: 2026 }]);
    // Corwin is untouched: no WNBA link, no WNBA stint, no question.
    const row = await t.run(async (ctx) => ctx.db.get(corwin));
    expect(row?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2025, toYear: 2025 }]);
    expect((await questions(t)).filter((r) => r.targetId === corwin)).toEqual([]);
  });
});

describe("basketballSync: rosters on rows NB already holds", () => {
  test("no status closes a stint and a missing row closes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // Winslow is in no 2027 file: his open stint stays open.
    const winslow = await seedPlayer(t, w.sportId, "Winslow Gradley", {
      slot: ["espnNbaAthleteId", "9000011"],
      teamYears: [{ teamId: w.herons, fromYear: 2023 }],
    });
    // Marlo is in the file: an open stint on his club is extended to the season, never closed.
    const marlo = await seedPlayer(t, w.sportId, "Marlo Zinnwald", {
      slot: ["espnNbaAthleteId", "9000002"],
      birthDate: "1998-09-02",
      teamYears: [{ teamId: w.foxes, fromYear: 2024, toYear: 2025 }],
    });
    installEspn(standardWorld());
    await night(t);
    const [m, wi] = await t.run(async (ctx) => [await ctx.db.get(marlo), await ctx.db.get(winslow)]);
    expect(m?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2024, toYear: 2026 }]);
    expect(wi?.teamYears).toEqual([{ teamId: w.herons, fromYear: 2023 }]);
    expect((await state(t)).nbaRosters.lastRun?.detail?.counts.stintsEnded).toBe(0);
  });

  test("a held player's season extends his stint; a different birth date and name become hoopR questions", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const dex = await seedPlayer(t, w.sportId, "Dalt Quillmere", {
      slot: ["espnNbaAthleteId", "9000002"],
      birthDate: "1998-09-03",
      birthYear: 1998,
      teamYears: [{ teamId: w.foxes, fromYear: 2024, toYear: S - 1 }],
    });
    installEspn(standardWorld());
    await night(t);
    const row = await t.run(async (ctx) => ctx.db.get(dex));
    expect(row?.name).toBe("Dalt Quillmere");
    expect(row?.birthDate).toBe("1998-09-03");
    expect(row?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2024, toYear: S }]);
    const asked = (await questions(t)).filter((r) => r.targetId === dex);
    expect(asked.map((r) => [r.kind, r.syncSource]).sort()).toEqual([
      ["playerBirthDate", "hoopr"],
      ["playerName", "hoopr"],
    ]);
  });

  test("a WNBA player's different birth date is a wehoop question", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const jun = await seedPlayer(t, w.sportId, "Juniper Kestrelby", {
      slot: ["espnWnbaAthleteId", "9000101"],
      birthDate: "2000-06-13",
      birthYear: 2000,
    });
    installEspn(standardWorld());
    await night(t);
    const asked = (await questions(t)).filter((r) => r.targetId === jun);
    expect(asked.map((r) => [r.kind, r.syncSource])).toEqual([["playerBirthDate", "wehoop"]]);
  });

  test("a hoopR name and birth date question changes the player only when approved; the night does not re-ask once he agrees", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const dex = await seedPlayer(t, w.sportId, "Dalt Quillmere", {
      slot: ["espnNbaAthleteId", "9000002"],
      birthDate: "1998-09-03",
      birthYear: 1998,
      teamYears: [{ teamId: w.foxes, fromYear: 2024, toYear: S - 1 }],
    });
    installEspn(standardWorld());
    await night(t);
    const asked = (await questions(t)).filter((r) => r.targetId === dex);
    expect(asked.map((r) => [r.kind, r.syncSource, r.mlbName ?? r.mlbBirthDate])).toEqual(
      expect.arrayContaining([
        ["playerName", "hoopr", "Dalton Quillmere"],
        ["playerBirthDate", "hoopr", "1998-09-02"],
      ]),
    );
    // Asking changed nothing.
    expect(await t.run((ctx) => ctx.db.get(dex))).toMatchObject({ name: "Dalt Quillmere", birthDate: "1998-09-03" });

    const admin = t.withIdentity(ADMIN);
    const birth = asked.find((r) => r.kind === "playerBirthDate")!;
    expect(await admin.mutation(api.mlbSyncSuggestions.approve, { suggestionId: birth._id })).toEqual({ status: "approved" });
    expect(await t.run((ctx) => ctx.db.get(dex))).toMatchObject({ name: "Dalt Quillmere", birthDate: "1998-09-02", birthYear: 1998 });
    const name = asked.find((r) => r.kind === "playerName")!;
    expect(await admin.mutation(api.mlbSyncSuggestions.approve, { suggestionId: name._id })).toEqual({ status: "approved" });
    const after = await t.run((ctx) => ctx.db.get(dex));
    expect(after).toMatchObject({ name: "Dalton Quillmere", birthDate: "1998-09-02" });
    expect(after?.aliases).toEqual(["Dalt Quillmere"]);

    await night(t);
    expect((await questions(t)).filter((r) => r.targetId === dex)).toEqual([]);
  });

  test("dismissing a hoopR name question leaves the player alone and keeps the name as an alias, so it is not asked again; a dismissed birth date is asked again, as in football", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const dex = await seedPlayer(t, w.sportId, "Dalt Quillmere", {
      slot: ["espnNbaAthleteId", "9000002"],
      birthDate: "1998-09-03",
      birthYear: 1998,
      teamYears: [{ teamId: w.foxes, fromYear: 2024, toYear: S - 1 }],
    });
    installEspn(standardWorld());
    await night(t);
    const admin = t.withIdentity(ADMIN);
    for (const q of (await questions(t)).filter((r) => r.targetId === dex)) {
      expect(await admin.mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: q._id })).toEqual({ status: "dismissed" });
    }
    const kept = await t.run((ctx) => ctx.db.get(dex));
    expect(kept).toMatchObject({ name: "Dalt Quillmere", birthDate: "1998-09-03", birthYear: 1998 });
    expect(kept?.aliases).toEqual(["Dalton Quillmere"]);
    await night(t);
    expect((await questions(t)).filter((r) => r.targetId === dex).map((r) => [r.kind, r.syncSource])).toEqual([
      ["playerBirthDate", "hoopr"],
    ]);
    expect(await t.run((ctx) => ctx.db.get(dex))).toMatchObject({ name: "Dalt Quillmere", birthDate: "1998-09-03" });
  });

  test("a wehoop name question renames the WNBA player only when approved; dismissing leaves him alone, aliased, and the night does not ask again", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const approved = await seedPlayer(t, w.sportId, "Junie Kestrelby", {
      slot: ["espnWnbaAthleteId", "9000101"],
      birthDate: "2000-06-12",
      birthYear: 2000,
    });
    const dismissed = await seedPlayer(t, w.sportId, "Kes Vandermere", {
      slot: ["espnWnbaAthleteId", "9000102"],
      birthDate: "1997-12-25",
      birthYear: 1997,
    });
    installEspn(standardWorld());
    await night(t);
    const asked = (await questions(t)).filter((r) => r.targetId === approved || r.targetId === dismissed);
    expect(asked.map((r) => [r.kind, r.syncSource]).sort()).toEqual([
      ["playerName", "wehoop"],
      ["playerName", "wehoop"],
    ]);
    expect(await t.run((ctx) => ctx.db.get(approved))).toMatchObject({ name: "Junie Kestrelby" });
    const admin = t.withIdentity(ADMIN);
    const yes = asked.find((r) => r.targetId === approved)!;
    const no = asked.find((r) => r.targetId === dismissed)!;
    expect(await admin.mutation(api.mlbSyncSuggestions.approve, { suggestionId: yes._id })).toEqual({ status: "approved" });
    expect(await admin.mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: no._id })).toEqual({ status: "dismissed" });
    expect(await t.run((ctx) => ctx.db.get(approved))).toMatchObject({ name: "Juniper Kestrelby" });
    const left = await t.run((ctx) => ctx.db.get(dismissed));
    expect(left).toMatchObject({ name: "Kes Vandermere" });
    expect(left?.aliases).toEqual(["Kestrel Vandermere"]);
    await night(t);
    expect(await questions(t)).toEqual([]);
  });

  test("a player traded within the season gets both teams", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = emptyWorld();
    world.rosters.nba = [{ team: "9000101", id: "9000001", name: "Corwin Ashbell", dob: "2001-03-14T07:00Z" }];
    installEspn(world);
    await night(t);
    expect((await holderOf(t, "espnNbaAthleteId", "9000001"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: 2026, toYear: 2026 },
    ]);
    // Traded: the same season's file lists him on the Herons now.
    world.rosters.nba = [{ team: "9000102", id: "9000001", name: "Corwin Ashbell", dob: "2001-03-14T07:00Z" }];
    await night(t);
    const corwin = await holderOf(t, "espnNbaAthleteId", "9000001");
    expect(corwin?.teamYears).toEqual(
      expect.arrayContaining([
        { teamId: w.foxes, fromYear: 2026, toYear: 2026 },
        { teamId: w.herons, fromYear: 2026, toYear: 2026 },
      ]),
    );
    expect(corwin?.teamYears).toHaveLength(2);
    expect(await playersNamed(t, "Corwin Ashbell")).toHaveLength(1);
  });

  test("two people of one name and different birth dates are two rows", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = emptyWorld();
    world.rosters.nba = [
      { team: "9000101", id: "9000003", name: "Ewan Marlowe", dob: "1995-11-30T08:00Z" },
      { team: "9000102", id: "9000004", name: "Ewan Marlowe", dob: "2003-05-21T07:00Z" },
    ];
    installEspn(world);
    await night(t);
    expect(await playersNamed(t, "Ewan Marlowe")).toHaveLength(2);
    expect((await holderOf(t, "espnNbaAthleteId", "9000003"))?.birthDate).toBe("1995-11-30");
    expect((await holderOf(t, "espnNbaAthleteId", "9000004"))?.birthDate).toBe("2003-05-21");
  });

  test("an ESPN holder outside basketball is asked about as outside the sport, never adopted", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const baseball = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", { level: "sport", value: "Baseball", platformData: {}, children: [], lastUpdated: 1_700_000_000_000 }),
    );
    const corwin = await seedPlayer(t, baseball, "Corwin Ashbell", { slot: ["espnNbaAthleteId", "9000001"] });
    installEspn(standardWorld());
    await night(t);
    expect((await state(t)).nbaRosters.lastRun?.outcome).toBe("ok");
    expect((await t.run(async (ctx) => ctx.db.get(corwin)))?.teamYears).toBeUndefined();
    const asked = (await questions(t)).filter((r) => r.targetId === corwin);
    expect(asked).toEqual([
      expect.objectContaining({
        kind: "playerIdentity",
        syncSource: "hoopr",
        reason: "holderOutsideSport",
        sourceId: { slot: "espnNbaAthleteId", value: "9000001" },
      }),
    ]);
  });
});

describe("basketballSync: what waits and what fails", () => {
  test("a team id no NB team holds waits: nobody is created, no team is made, and the id is listed", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t, ["nba:9000102"]);
    const teamsBefore = await t.run(async (ctx) => (await ctx.db.query("teams").collect()).length);
    installEspn(standardWorld());
    await night(t);
    // Ewan is on the unlinked team 9000102: not written.
    expect(await holderOf(t, "espnNbaAthleteId", "9000004")).toBeNull();
    expect(await playersNamed(t, "Ewan Marlowe")).toHaveLength(0);
    expect((await holderOf(t, "espnNbaAthleteId", "9000001"))?.name).toBe("Corwin Ashbell");
    expect(await t.run(async (ctx) => (await ctx.db.query("teams").collect()).length)).toBe(teamsBefore);
    const r = (await state(t)).nbaRosters.lastRun;
    expect(r?.outcome).toBe("ok");
    expect(r?.detail?.counts.teamsWaiting).toBe(1);
    expect(r?.detail?.failures.join(" ")).toContain("Waiting: no single NB team holds ESPN NBA team id(s) 9000102");
    // The other league's pass does not list the NBA's id.
    expect((await state(t)).wnbaRosters.lastRun?.detail?.failures.join(" ") ?? "").not.toContain("Waiting");
  });

  test("an unlinked team's coach waits too: the coach pass asks ESPN only about linked teams", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t, ["nba:9000101"]);
    const { calls } = installEspn(standardWorld());
    await night(t);
    expect(await holderOf(t, "espnNbaCoachId", "9100001")).toBeNull();
    // 9000102 is linked (and has no coach); 9000101 is not linked, so it was never asked.
    expect(siteCalls(calls).some((c) => c.endsWith("/nba/teams/9000101/roster"))).toBe(false);
    expect(siteCalls(calls).some((c) => c.endsWith("/nba/teams/9000102/roster"))).toBe(true);
  });

  test("a club that folded years ago is not reported as waiting: the coach pass leaves it out, and asks about no one for it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("teams", {
        name: "Old Quay Gulls",
        nameNormalized: normalizeTeamName("Old Quay Gulls"),
        sportId: w.sportId,
        yearsActive: { from: 1990, to: 2000 },
        externalIds: { espnNbaTeamId: "9000170" },
        lastUpdated: 1_700_000_000_000,
      });
    });
    const world = standardWorld();
    world.coaches["nba:9000170"] = [{ id: "9100040", first: "Ansel", last: "Brightwater" }];
    const { calls } = installEspn(world);
    await night(t);
    expect(siteCalls(calls).some((c) => c.includes("/teams/9000170/"))).toBe(false);
    expect(await holderOf(t, "espnNbaCoachId", "9100040")).toBeNull();
    const r = (await state(t)).nbaCoaches.lastRun;
    expect(r?.detail?.counts.teamsWaiting ?? 0).toBe(0);
    expect((r?.detail?.failures ?? []).join(" ")).not.toContain("9000170");
    // The linked, active clubs are still read.
    expect((await holderOf(t, "espnNbaCoachId", "9100001"))?.name).toBe("Rowena Thistledown");
  });

  test("a club two NB rows cover that season still waits: the coach pass counts and lists it, and asks about no one for it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      for (const name of ["Twin Quay Gulls", "Quay Twin Gulls"]) {
        await ctx.db.insert("teams", {
          name,
          nameNormalized: normalizeTeamName(name),
          sportId: w.sportId,
          yearsActive: { from: 2010 },
          externalIds: { espnNbaTeamId: "9000171" },
          lastUpdated: 1_700_000_000_000,
        });
      }
    });
    const world = standardWorld();
    world.coaches["nba:9000171"] = [{ id: "9100041", first: "Ansel", last: "Brightwater" }];
    const { calls } = installEspn(world);
    await night(t);
    expect(siteCalls(calls).some((c) => c.includes("/teams/9000171/"))).toBe(false);
    expect(await holderOf(t, "espnNbaCoachId", "9100041")).toBeNull();
    const r = (await state(t)).nbaCoaches.lastRun;
    expect(r?.detail?.counts.teamsWaiting).toBe(1);
    expect((r?.detail?.failures ?? []).join(" ")).toContain("9000171");
  });

  test("one league's file failing leaves the other league applied", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.rosters.wnba = 404;
    installEspn(world);
    await night(t);
    const s = await state(t);
    // The label was read (fetched 1) and the file was refused (failed 1): partial, as football's.
    expect(s.wnbaRosters.lastRun?.outcome).toBe("partial");
    expect(s.wnbaRosters.lastRun?.counts.failedFetches).toBe(1);
    expect(s.wnbaRosters.lastSuccessStartedAt).toBeUndefined();
    expect(await holderOf(t, "espnWnbaAthleteId", "9000101")).toBeNull();
    // The NBA applied, and the WNBA's coaches (a different read) are untouched by the roster failure.
    expect(s.nbaRosters.lastRun?.outcome).toBe("ok");
    expect(s.nbaRosters.lastSuccessStartedAt).toBeDefined();
    expect((await holderOf(t, "espnNbaAthleteId", "9000001"))?.name).toBe("Corwin Ashbell");
    expect(s.nbaCoaches.lastRun?.outcome).toBe("ok");
    expect(s.wnbaCoaches.lastRun?.outcome).toBe("ok");
    expect((await holderOf(t, "espnWnbaCoachId", "9100004"))?.name).toBe("Penrose Hallowell");
  });

  test("a failed label read fails that league's rosters and coaches and writes nothing for it", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.labels.wnba = null;
    const { calls } = installEspn(world);
    await night(t);
    const s = await state(t);
    expect(s.wnbaRosters.lastRun?.outcome).toBe("failed");
    expect(s.wnbaCoaches.lastRun?.outcome).toBe("failed");
    expect(s.wnbaCoaches.lastRun?.detail?.failures.join(" ")).toContain("season read failed");
    expect(s.wnbaCoaches.lastSuccessStartedAt).toBeUndefined();
    expect(await holderOf(t, "espnWnbaAthleteId", "9000101")).toBeNull();
    expect(await holderOf(t, "espnWnbaCoachId", "9100004")).toBeNull();
    expect(siteCalls(calls).some((c) => c.includes("/wnba/"))).toBe(false);
    expect(s.nbaRosters.lastRun?.outcome).toBe("ok");
    expect(s.nbaCoaches.lastRun?.outcome).toBe("ok");
    expect((await holderOf(t, "espnNbaAthleteId", "9000001"))?.name).toBe("Corwin Ashbell");
  });

  test("a failed label read for both leagues writes nothing at all", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.labels = { nba: null, wnba: null };
    installEspn(world);
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    const s = await state(t);
    for (const pass of ["nbaRosters", "wnbaRosters", "nbaCoaches", "wnbaCoaches"] as const) {
      expect(s[pass].lastRun?.outcome).toBe("failed");
    }
  });
});

describe("basketballSync: team eras", () => {
  test("one ESPN team id on two era rows: the stint year picks the row (NBA label 2027 is the 2026 era)", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // The Herons' id on two eras: the 2013-2025 club and its successor from 2026.
    const [oldEra, newEra] = await t.run(async (ctx) => {
      const era = (name: string, from: number, to?: number) =>
        ctx.db.insert("teams", {
          name,
          nameNormalized: normalizeTeamName(name),
          sportId: w.sportId,
          yearsActive: { from, ...(to !== undefined ? { to } : {}) },
          externalIds: { espnNbaTeamId: "9000150" },
          lastUpdated: 1_700_000_000_000,
        });
      return [await era("Old Mill Rams", 2013, 2025), await era("Mill City Rams", 2026)];
    });
    const world = emptyWorld();
    world.rosters.nba = [{ team: "9000150", id: "9000031", name: "Brisk Haverley", dob: "2002-02-02T07:00Z" }];
    world.coaches["nba:9000150"] = [{ id: "9100031", first: "Maren", last: "Dovecote" }];
    installEspn(world);
    await night(t);
    // The file's label is 2027, the stint year 2026: the 2026 era row, never the 2027 label's.
    expect((await holderOf(t, "espnNbaAthleteId", "9000031"))?.teamYears).toEqual([
      { teamId: newEra, fromYear: 2026, toYear: 2026 },
    ]);
    expect((await holderOf(t, "espnNbaCoachId", "9100031"))?.teamYears).toEqual([
      { teamId: newEra, fromYear: 2026, toYear: 2026, role: "manager" },
    ]);
    expect(oldEra).not.toBe(newEra);
    expect((await state(t)).nbaRosters.lastRun?.detail?.counts.teamsWaiting).toBe(0);
  });

  test("two era rows the stint year cannot pick between wait: no stint is written", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      for (const name of ["Twin Hollow Rams", "Hollow Twin Rams"]) {
        await ctx.db.insert("teams", {
          name,
          nameNormalized: normalizeTeamName(name),
          sportId: w.sportId,
          yearsActive: { from: 2010 },
          externalIds: { espnNbaTeamId: "9000160" },
          lastUpdated: 1_700_000_000_000,
        });
      }
    });
    const world = emptyWorld();
    world.rosters.nba = [{ team: "9000160", id: "9000032", name: "Cobb Fenwick", dob: "2002-02-02T07:00Z" }];
    installEspn(world);
    await night(t);
    expect(await holderOf(t, "espnNbaAthleteId", "9000032")).toBeNull();
    const r = (await state(t)).nbaRosters.lastRun;
    expect(r?.detail?.counts.teamsWaiting).toBe(1);
    expect(r?.detail?.failures.join(" ")).toContain("9000160");
  });
});

describe("basketballSync: head coaches", () => {
  test("an off-season current coach writes nothing and the pass says so", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    // The WNBA's regular season ended in September: its site roster names next year's hire.
    world.windows.wnba = WINDOW_WNBA;
    const { calls } = installEspn(world);
    await night(t);
    expect(await holderOf(t, "espnWnbaCoachId", "9100004")).toBeNull();
    expect(siteCalls(calls).some((c) => c.includes("/wnba/"))).toBe(false);
    const r = (await state(t)).wnbaCoaches.lastRun;
    expect(r?.outcome).toBe("ok");
    expect(r?.detail?.failures.join(" ")).toContain("Off season");
    expect(r?.detail?.counts.created).toBeUndefined();
    expect(r?.counts.created).toBe(0);
    // The NBA is in season: its coach is written.
    expect((await holderOf(t, "espnNbaCoachId", "9100001"))?.name).toBe("Rowena Thistledown");
    // The roster pass of the off-season league still runs.
    expect((await holderOf(t, "espnWnbaAthleteId", "9000101"))?.name).toBe("Juniper Kestrelby");
  });

  test("before the season starts is off-season too", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    basketballSyncIo.now = () => Date.UTC(2026, 9, 1);
    const { calls } = installEspn(standardWorld());
    await night(t);
    expect(await holderOf(t, "espnNbaCoachId", "9100001")).toBeNull();
    expect(siteCalls(calls).some((c) => c.includes("/nba/"))).toBe(false);
    expect((await state(t)).nbaCoaches.lastRun?.outcome).toBe("ok");
  });

  test("a failed window read fails that coach pass and writes nothing", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.windows.nba = 404;
    const { calls } = installEspn(world);
    await night(t);
    const s = await state(t);
    expect(s.nbaCoaches.lastRun?.outcome).toBe("failed");
    expect(s.nbaCoaches.lastSuccessStartedAt).toBeUndefined();
    expect(await holderOf(t, "espnNbaCoachId", "9100001")).toBeNull();
    expect(siteCalls(calls).some((c) => c.includes("/nba/"))).toBe(false);
    // The league's rosters and the other league's coaches are untouched by it.
    expect(s.nbaRosters.lastRun?.outcome).toBe("ok");
    expect(s.wnbaCoaches.lastRun?.outcome).toBe("ok");
    expect((await holderOf(t, "espnWnbaCoachId", "9100004"))?.name).toBe("Penrose Hallowell");
  });

  test("a mid-season coach change gives both coaches the season", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    installEspn(world);
    await night(t);
    world.coaches["nba:9000101"] = [{ id: "9100002", first: "Aldous", last: "Wrenfield" }];
    await night(t);
    const first = await holderOf(t, "espnNbaCoachId", "9100001");
    const second = await holderOf(t, "espnNbaCoachId", "9100002");
    expect(first?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2026, toYear: 2026, role: "manager" }]);
    expect(second?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2026, toYear: 2026, role: "manager" }]);
    expect(first?._id).not.toBe(second?._id);
  });

  test("a coach named like an existing player is asked about once, never linked by name; approving links him", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const rowena = await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      teamYears: [{ teamId: w.herons, fromYear: 2004, toYear: 2010 }],
    });
    installEspn(standardWorld());
    await night(t);
    expect(await holderOf(t, "espnNbaCoachId", "9100001")).toBeNull();
    const q = (await questions(t)).find((r) => r.kind === "playerIdentity" && r.targetId === rowena);
    expect(q).toMatchObject({
      syncSource: "espnBasketball",
      source: "manager",
      sourceId: { slot: "espnNbaCoachId", value: "9100001" },
      rosterTeamId: w.foxes,
    });
    // The open question holds the coach back on the next night: no second question, no create.
    await night(t);
    expect(
      (await questions(t)).filter((r) => r.kind === "playerIdentity" && r.targetId === rowena),
    ).toHaveLength(1);
    expect(await playersNamed(t, "Rowena Thistledown")).toHaveLength(1);

    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: q!._id, choice: rowena });
    expect(res.status).toBe("approved");
    expect((await holderOf(t, "espnNbaCoachId", "9100001"))?._id).toBe(rowena);
    expect((await t.run(async (ctx) => ctx.db.get(rowena)))?.teamYears).toContainEqual({
      teamId: w.foxes,
      fromYear: 2026,
      toYear: 2026,
      role: "manager",
    });
    // Linked: the next night writes nothing for him.
    const before = await snapshot(t);
    await night(t);
    expect((await snapshot(t)).players).toEqual(before.players);
  });

  test("one failed ESPN team call skips that team only", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    world.coaches["nba:9000101"] = 404;
    world.coaches["nba:9000102"] = [{ id: "9100002", first: "Aldous", last: "Wrenfield" }];
    installEspn(world);
    await night(t);
    expect(await holderOf(t, "espnNbaCoachId", "9100001")).toBeNull();
    expect((await holderOf(t, "espnNbaCoachId", "9100002"))?.teamYears).toEqual([
      { teamId: w.herons, fromYear: 2026, toYear: 2026, role: "manager" },
    ]);
    const r = (await state(t)).nbaCoaches.lastRun;
    expect(r?.outcome).toBe("partial");
    expect(r?.counts.failedFetches).toBe(1);
    expect((await state(t)).nbaCoaches.lastSuccessStartedAt).toBeUndefined();
    // The WNBA is a different pass: unaffected.
    expect((await state(t)).wnbaCoaches.lastRun?.outcome).toBe("ok");
    expect((await holderOf(t, "espnWnbaCoachId", "9100004"))?.name).toBe("Penrose Hallowell");
  });

  test("a coach create carries no decision: the loader's own rule holds a second string for the same name", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const entry = (coachId: string, name: string) => ({ coachId, name });
    const res = await t.mutation(internal.basketballSyncWrites.applyCoaches, {
      plan: false,
      league: "nba",
      season: S,
      teamId: w.foxes,
      teamCode: "9000101",
      loadStartedAt: Date.now(),
      entries: [entry("9100010", "Hollis Tamberlane"), entry("9100011", "Hollis  Tamberlane")],
    });
    expect(await playersNamed(t, "Hollis Tamberlane")).toHaveLength(1);
    expect(res.counts.playersCreated).toBe(1);
    expect(res.counts.held).toBe(1);
  });
});

describe("basketballSync: the apply is held to its plan", () => {
  test("a night whose plan passes a safety threshold writes nothing until it is overridden", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const real = { ...DEFAULT_SAFETY_THRESHOLDS };
    Object.assign(DEFAULT_SAFETY_THRESHOLDS, { playersCreated: 2 });
    try {
      installEspn(standardWorld());
      const before = await snapshot(t);
      await night(t);
      expect(await snapshot(t)).toEqual(before);
      const s = await state(t);
      expect(s.nbaRosters.lastRun?.outcome).toBe("failed");
      expect(s.nbaRosters.lastRun?.error).toContain("Safety stop");
      expect(s.wnbaCoaches.lastRun?.outcome).toBe("failed");
      // Overridden: the same night is applied.
      await night(t, { override: true });
      expect((await state(t)).nbaRosters.lastRun?.outcome).toBe("ok");
      expect((await holderOf(t, "espnNbaAthleteId", "9000001"))?.name).toBe("Corwin Ashbell");
    } finally {
      Object.assign(DEFAULT_SAFETY_THRESHOLDS, real);
    }
  });

  test("a plan that lists more new people than one step can carry fails closed and writes nothing", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const real = { ...CARRY_CAPS };
    CARRY_CAPS.planned = 2;
    try {
      installEspn(standardWorld());
      const before = await snapshot(t);
      await night(t, { override: true });
      expect(await snapshot(t)).toEqual(before);
      const s = await state(t);
      expect(JSON.stringify(s)).toContain("more than one step can carry");
    } finally {
      Object.assign(CARRY_CAPS, real);
    }
  });

  test("a second run while one holds the lease is refused", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installEspn(standardWorld());
    const first = await t.action(internal.basketballSync.runNow, { dryRun: true });
    expect(first.started).toBe(true);
    const second = await t.action(internal.basketballSync.runNow, { dryRun: true });
    expect(second).toEqual({ started: false, reason: "Another basketball sync run holds the lease." });
    await settle(t);
    // The run's end released it.
    expect((await t.action(internal.basketballSync.runNow, { dryRun: true })).started).toBe(true);
    await settle(t);
  });
});

// ---------------------------------------------------------------------------
// NEO-817: a person whose ESPN id changed takes the newest id. ESPN gives a
// player or a coach a second id; NB's row holds the old one. The nightly takes
// the new id when the rule's every condition holds (`lib/newestId.ts`) and
// asks as before otherwise. Every person and id here is invented.
// ---------------------------------------------------------------------------

describe("basketballSync: the newest id (NEO-817)", () => {
  type Years = NonNullable<Parameters<typeof seedPlayer>[3]>["teamYears"];
  type Seeded = Awaited<ReturnType<typeof seedWorld>>;
  const identities = async (t: T) => (await questions(t)).filter((r) => r.kind === "playerIdentity");
  const getPlayer = (t: T, id: Id<"players">) => t.run((ctx) => ctx.db.get(id));
  const idsOf = (t: T, id: Id<"players">) => t.run((ctx) => sourceIdsOfPlayer(ctx, id));
  const setYears = (t: T, id: Id<"players">, teamYears: Years) =>
    t.run((ctx) => ctx.db.patch(id, { teamYears: teamYears as Doc<"players">["teamYears"] }));
  const swaps = async (t: T, pass: "nbaRosters" | "wnbaRosters" | "nbaCoaches" | "wnbaCoaches") => ({
    apply: (await state(t))[pass].lastRun?.detail?.counts.idsSwapped ?? 0,
    plan: (await state(t))[pass].lastRun?.detail?.planCounts?.idsSwapped ?? 0,
  });
  /** Filler people for a team: enough of them to push one id into a later chunk. */
  const fillers = (team: string): RosterRow[] =>
    Array.from({ length: 30 }, (_, i) => ({
      team,
      id: String(9005000 + i),
      name: `Filler ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`,
    }));

  // The WNBA player: the Larks, label 2026, season 2026.
  const WNBA_OLD = "9000201";
  const WNBA_NEW = "9000202";
  const WNBA_NAME = "Marnie Oakhollow";
  const wnbaRow = (id: string = WNBA_NEW): RosterRow => ({ team: "9000103", id, name: WNBA_NAME, dob: "1996-04-02T07:00Z" });
  const wnbaWorld = (rows: RosterRow[] = [wnbaRow()]) => {
    const w = emptyWorld();
    w.rosters.wnba = rows;
    return w;
  };
  async function seedWnba(t: T, years: (w: Seeded) => Years, extra: { birthYear?: number } = {}) {
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, WNBA_NAME, {
      slot: ["espnWnbaAthleteId", WNBA_OLD],
      birthDate: "1996-04-02",
      birthYear: extra.birthYear ?? 1996,
      teamYears: years(w),
    });
    await t.run((ctx) => ctx.db.patch(id, { aliases: ["Marnie O."] }));
    return { w, id };
  }
  const larksThrough2026 = (w: Seeded): Years => [{ teamId: w.larks, fromYear: 2025, toYear: 2026 }];
  const larksUntil2024 = (w: Seeded): Years => [{ teamId: w.larks, fromYear: 2023, toYear: 2024 }];

  // The NBA coach: the Foxes, label 2027, season 2026.
  const COACH_OLD = "9100050";
  const COACH_NEW = "9100051";
  const COACH_NAME = "Thaddeus Ironwell";
  const coachWorld = (
    coaches: Array<{ id: string; first: string; last: string }> = [{ id: COACH_NEW, first: "Thaddeus", last: "Ironwell" }],
  ) => {
    const w = emptyWorld();
    w.coaches["nba:9000101"] = coaches;
    return w;
  };
  async function seedCoach(t: T, years: (w: Seeded) => Years) {
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, COACH_NAME, {
      slot: ["espnNbaCoachId", COACH_OLD],
      birthYear: 1971,
      teamYears: years(w),
    });
    await t.run((ctx) => ctx.db.patch(id, { aliases: ["Thad Ironwell"] }));
    return { w, id };
  }
  const managerFrom2022 = (w: Seeded): Years => [{ teamId: w.foxes, fromYear: 2022, role: "manager" }];
  const managerUntil2019 = (w: Seeded): Years => [{ teamId: w.foxes, fromYear: 2018, toYear: 2019, role: "manager" }];

  describe("a WNBA player with a wehoop question already open", () => {
    test("takes the new id; the question is gone after one night; nothing else on him changes", async () => {
      const t = convexTest(schema, modules);
      // No stint covers 2026: the rule does not apply and the question is raised, as before.
      const { id } = await seedWnba(t, larksUntil2024);
      installEspn(wnbaWorld());
      await night(t);
      const open = (await identities(t)).filter((r) => r.targetId === id);
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ syncSource: "wehoop", sourceId: { slot: "espnWnbaAthleteId", value: WNBA_NEW } });
      expect((await idsOf(t, id)).espnWnbaAthleteId).toBe(WNBA_OLD);

      // His career now shows the playing stint 2025-2026 on the Larks; the question is still open.
      const w = (await t.run((ctx) => ctx.db.query("teams").collect())).find((x) => x.externalIds?.espnWnbaTeamId === "9000103")!;
      await setYears(t, id, [{ teamId: w._id, fromYear: 2025, toYear: 2026 }]);
      const before = (await getPlayer(t, id))!;
      const count = (await t.run((ctx) => ctx.db.query("players").collect())).length;
      installEspn(wnbaWorld());
      await night(t);

      expect((await idsOf(t, id)).espnWnbaAthleteId).toBe(WNBA_NEW);
      expect((await holderOf(t, "espnWnbaAthleteId", WNBA_OLD))).toBeNull();
      expect((await holderOf(t, "espnWnbaAthleteId", WNBA_NEW))?._id).toBe(id);
      expect(await identities(t)).toEqual([]);
      const after = (await getPlayer(t, id))!;
      const { lastUpdated: _a, ...was } = before;
      const { lastUpdated: _b, ...now } = after;
      expect(now).toEqual(was);
      expect((await t.run((ctx) => ctx.db.query("players").collect())).length).toBe(count);
      // One swap, counted by the apply and by the plan before it; the sweep cleared the question.
      expect(await swaps(t, "wnbaRosters")).toEqual({ apply: 1, plan: 1 });
      expect((await state(t)).wnbaRosters.lastRun?.counts.cleared).toBe(1);
    });

    test("a second night writes nothing and asks nothing", async () => {
      const t = convexTest(schema, modules);
      await seedWnba(t, larksThrough2026);
      installEspn(wnbaWorld());
      await night(t);
      const before = await snapshot(t);
      installEspn(wnbaWorld());
      await night(t);
      expect(await snapshot(t)).toEqual(before);
      expect(await identities(t)).toEqual([]);
      expect(await swaps(t, "wnbaRosters")).toEqual({ apply: 0, plan: 0 });
    });

    test("a dry run writes nothing and counts the swap it would make (a dry run's counts are its plan's)", async () => {
      const t = convexTest(schema, modules);
      await seedWnba(t, larksThrough2026);
      installEspn(wnbaWorld());
      const before = await snapshot(t);
      await night(t, { dryRun: true });
      expect(await snapshot(t)).toEqual(before);
      expect((await swaps(t, "wnbaRosters")).apply).toBe(1);
    });
  });

  describe("a roster person it does not swap: asks as before", () => {
    const WNBA_TEAM = "9000103";
    type Case = {
      title: string;
      years?: (w: Seeded) => Years;
      rows?: RosterRow[];
      birthYear?: number;
      /** Seeds more rows after the player. */
      extra?: (t: T, w: Seeded) => Promise<unknown>;
    };
    const cases: Case[] = [
      { title: "the old id is on the team the same night (same chunk)", rows: [wnbaRow(WNBA_NEW), wnbaRow(WNBA_OLD)] },
      {
        title: "the old id is on the team the same night (the new id first, the old one in a later chunk)",
        rows: [wnbaRow(WNBA_NEW), ...fillers(WNBA_TEAM), wnbaRow(WNBA_OLD)],
      },
      {
        title: "the old id is on the team the same night (the old id first, the new one in a later chunk)",
        rows: [wnbaRow(WNBA_OLD), ...fillers(WNBA_TEAM), wnbaRow(WNBA_NEW)],
      },
      { title: "his career has no stint on this team", years: (w) => [{ teamId: w.foxes, fromYear: 2025, toYear: 2026 }] },
      { title: "his stint ended before the season", years: larksUntil2024 },
      {
        title: "his stint on this team is a manager stint, not a playing one",
        years: (w) => [{ teamId: w.larks, fromYear: 2025, toYear: 2026, role: "manager" }],
      },
      { title: "birth years conflict", birthYear: 1990 },
      {
        title: "another player of his name exists",
        extra: async (t, w) => seedPlayer(t, w.sportId, WNBA_NAME, { birthYear: 1999 }),
      },
      {
        title: "the new id is held in a bridge slot by a different player",
        extra: async (t, w) => seedPlayer(t, w.sportId, "Ottilie Bramblecote", { slot: ["espnWcbbAthleteId", WNBA_NEW] }),
      },
    ];
    test.each(cases)("$title", async ({ years, rows, birthYear, extra }) => {
      const t = convexTest(schema, modules);
      const { w, id } = await seedWnba(t, years ?? larksThrough2026, birthYear !== undefined ? { birthYear } : {});
      if (extra) await extra(t, w);
      installEspn(wnbaWorld(rows));
      await night(t);
      expect((await idsOf(t, id)).espnWnbaAthleteId).toBe(WNBA_OLD);
      expect((await holderOf(t, "espnWnbaAthleteId", WNBA_NEW))?._id).not.toBe(id);
      expect(await swaps(t, "wnbaRosters")).toEqual({ apply: 0, plan: 0 });
    });
  });

  describe("two different ids with one name on the team (audit round 2)", () => {
    const WNBA_TEAM = "9000103";
    const askedIds = async (t: T) =>
      (await identities(t))
        .map((r) => (r.kind === "playerIdentity" && r.sourceId?.slot === "espnWnbaAthleteId" ? r.sourceId.value : undefined))
        .filter((v): v is string => v !== undefined)
        .sort();

    test("a player on the roster twice under different ids, in different chunks: neither is swapped in, on two nights", async () => {
      const t = convexTest(schema, modules);
      const { id } = await seedWnba(t, larksThrough2026);
      for (let night_ = 0; night_ < 2; night_++) {
        installEspn(wnbaWorld([wnbaRow("9000301"), ...fillers(WNBA_TEAM), wnbaRow("9000302")]));
        await night(t);
        expect((await idsOf(t, id)).espnWnbaAthleteId).toBe(WNBA_OLD);
        expect(await swaps(t, "wnbaRosters")).toEqual({ apply: 0, plan: 0 });
        expect(await askedIds(t)).toEqual(["9000301", "9000302"]);
      }
    });

    // The alias is another normalised name, so no tie holds the swap: only the team's whole list does.
    const aliasRow: RosterRow = { ...wnbaRow(WNBA_OLD), name: "Marnie O." };
    test.each([
      ["old id (alias) first, new id in a later chunk", () => [aliasRow, ...fillers(WNBA_TEAM), wnbaRow(WNBA_NEW)]],
      ["new id first, old id (alias) in a later chunk", () => [wnbaRow(WNBA_NEW), ...fillers(WNBA_TEAM), aliasRow]],
    ])("his old id on the team under his alias, %s: no swap, he is asked about, on two nights", async (_label, rows) => {
      const t = convexTest(schema, modules);
      const { id } = await seedWnba(t, larksThrough2026);
      for (let night_ = 0; night_ < 2; night_++) {
        installEspn(wnbaWorld(rows()));
        await night(t);
        expect((await idsOf(t, id)).espnWnbaAthleteId).toBe(WNBA_OLD);
        expect(await swaps(t, "wnbaRosters")).toEqual({ apply: 0, plan: 0 });
        expect(await askedIds(t)).toEqual([WNBA_NEW]);
      }
    });

    test("one person listed twice under ONE id is not a tie", async () => {
      const t = convexTest(schema, modules);
      const { id } = await seedWnba(t, larksThrough2026);
      installEspn(wnbaWorld([wnbaRow(), ...fillers(WNBA_TEAM), wnbaRow()]));
      await night(t);
      expect((await idsOf(t, id)).espnWnbaAthleteId).toBe(WNBA_NEW);
      expect(await swaps(t, "wnbaRosters")).toEqual({ apply: 1, plan: 1 });
    });

    // Another normalised name from the new id's, so no tie holds the swap: only the team's whole list does.
    const coachFillers = Array.from({ length: 30 }, (_, i) => ({
      id: String(9100100 + i),
      first: "Coachfill",
      last: `${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`,
    }));
    test.each([
      [
        "old id (alias) first, new id in a later chunk",
        () => [{ id: COACH_OLD, first: "Thad", last: "Ironwell" }, ...coachFillers, { id: COACH_NEW, first: "Thaddeus", last: "Ironwell" }],
      ],
      [
        "new id first, old id (alias) in a later chunk",
        () => [{ id: COACH_NEW, first: "Thaddeus", last: "Ironwell" }, ...coachFillers, { id: COACH_OLD, first: "Thad", last: "Ironwell" }],
      ],
    ])("an NBA coach's old id on the team's list under his alias, %s: no swap, he is asked about", async (_label, coaches) => {
      const t = convexTest(schema, modules);
      const { id } = await seedCoach(t, managerFrom2022);
      installEspn(coachWorld(coaches()));
      await night(t);
      expect((await idsOf(t, id)).espnNbaCoachId).toBe(COACH_OLD);
      expect(await swaps(t, "nbaCoaches")).toEqual({ apply: 0, plan: 0 });
      expect((await holderOf(t, "espnNbaCoachId", COACH_NEW))?._id).not.toBe(id);
      const questions = (await identities(t)).filter(
        (r) => r.kind === "playerIdentity" && r.sourceId?.slot === "espnNbaCoachId",
      );
      expect(questions.map((r) => r.sourceId?.value)).toEqual([COACH_NEW]);
    });

    test("an NBA coach listed under two ids: neither is swapped in", async () => {
      const t = convexTest(schema, modules);
      const { id } = await seedCoach(t, managerFrom2022);
      installEspn(
        coachWorld([
          { id: "9100061", first: "Thaddeus", last: "Ironwell" },
          { id: "9100062", first: "Thaddeus", last: "Ironwell" },
        ]),
      );
      await night(t);
      expect((await idsOf(t, id)).espnNbaCoachId).toBe(COACH_OLD);
      expect(await swaps(t, "nbaCoaches")).toEqual({ apply: 0, plan: 0 });
    });
  });

  test("a WNBA namesake too young at the season is not swapped onto: the loader's new player follows", async () => {
    const t = convexTest(schema, modules);
    const { id } = await seedWnba(t, larksThrough2026, { birthYear: S - 14 });
    // The row's birth date agrees with his (2012): only the loader's age rule stands in the way.
    installEspn(wnbaWorld([{ ...wnbaRow(), dob: `${S - 14}-04-02T07:00Z` }]));
    await night(t);
    expect((await idsOf(t, id)).espnWnbaAthleteId).toBe(WNBA_OLD);
    expect(await swaps(t, "wnbaRosters")).toEqual({ apply: 0, plan: 0 });
    // The loader's new player follows, created with the incoming id.
    const created = await holderOf(t, "espnWnbaAthleteId", WNBA_NEW);
    expect(created).not.toBeNull();
    expect(created?._id).not.toBe(id);
    // Control: the same row for a man born exactly 15 years before the season swaps.
    const t2 = convexTest(schema, modules);
    const control = await seedWnba(t2, larksThrough2026, { birthYear: S - 15 });
    installEspn(wnbaWorld([{ ...wnbaRow(), dob: `${S - 15}-04-02T07:00Z` }]));
    await night(t2);
    expect((await idsOf(t2, control.id)).espnWnbaAthleteId).toBe(WNBA_NEW);
  });

  describe("a roster person it swaps although a bridge id is on the row", () => {
    test("the new id is held in his own college slot: the same man, so he swaps", async () => {
      const t = convexTest(schema, modules);
      const { id } = await seedWnba(t, larksThrough2026);
      await t.run((ctx) => linkPlayerSourceId(ctx, id, "espnWcbbAthleteId", WNBA_NEW));
      installEspn(wnbaWorld());
      await night(t);
      expect((await idsOf(t, id)).espnWnbaAthleteId).toBe(WNBA_NEW);
      expect((await idsOf(t, id)).espnWcbbAthleteId).toEqual([WNBA_NEW]);
      expect(await swaps(t, "wnbaRosters")).toEqual({ apply: 1, plan: 1 });
    });
  });

  describe("an NBA player", () => {
    test("takes the new id on the Foxes (label 2027 is the 2026 stint year)", async () => {
      const t = convexTest(schema, modules);
      const w = await seedWorld(t);
      const id = await seedPlayer(t, w.sportId, "Corwin Ashbell", {
        slot: ["espnNbaAthleteId", "9000011"],
        birthYear: 2001,
        teamYears: [{ teamId: w.foxes, fromYear: 2026, toYear: 2026 }],
      });
      const world = emptyWorld();
      world.rosters.nba = [{ team: "9000101", id: "9000012", name: "Corwin Ashbell", dob: "2001-03-14T07:00Z" }];
      installEspn(world);
      await night(t);
      expect((await idsOf(t, id)).espnNbaAthleteId).toBe("9000012");
      expect(await swaps(t, "nbaRosters")).toEqual({ apply: 1, plan: 1 });
    });
  });

  describe("the writer's own list", () => {
    const call = (t: T, w: Seeded, fetchedIds?: string[]) =>
      t.mutation(internal.basketballSyncWrites.applyRoster, {
        plan: false,
        league: "wnba",
        season: S,
        teamId: w.larks,
        teamCode: "9000103",
        loadStartedAt: Date.now(),
        rows: [{ athleteId: WNBA_NEW, fullName: WNBA_NAME, birthDate: "1996-04-02" }],
        ...(fetchedIds !== undefined ? { fetchedIds } : {}),
      });

    test("a call with no list never swaps; the same call with the team's list does", async () => {
      const t = convexTest(schema, modules);
      const { w, id } = await seedWnba(t, larksThrough2026);
      const none = await call(t, w);
      expect(none.counts.idsSwapped).toBeUndefined();
      expect((await idsOf(t, id)).espnWnbaAthleteId).toBe(WNBA_OLD);
      const some = await call(t, w, [WNBA_NEW]);
      expect(some.counts.idsSwapped).toBe(1);
      expect((await idsOf(t, id)).espnWnbaAthleteId).toBe(WNBA_NEW);
    });
  });

  describe("an NBA coach with an espnBasketball question already open", () => {
    test("takes the new id; the question is gone after one night; nothing else on him changes", async () => {
      const t = convexTest(schema, modules);
      // His manager stint ended in 2019: the rule does not apply and the question is raised, as before.
      const { w, id } = await seedCoach(t, managerUntil2019);
      installEspn(coachWorld());
      await night(t);
      const open = (await identities(t)).filter((r) => r.targetId === id);
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ syncSource: "espnBasketball", sourceId: { slot: "espnNbaCoachId", value: COACH_NEW } });
      expect((await idsOf(t, id)).espnNbaCoachId).toBe(COACH_OLD);

      // He has been the Foxes' manager since 2022 with no end: the question is still open.
      await setYears(t, id, managerFrom2022(w));
      const before = (await getPlayer(t, id))!;
      const count = (await t.run((ctx) => ctx.db.query("players").collect())).length;
      installEspn(coachWorld());
      await night(t);

      expect((await idsOf(t, id)).espnNbaCoachId).toBe(COACH_NEW);
      expect(await holderOf(t, "espnNbaCoachId", COACH_OLD)).toBeNull();
      expect(await identities(t)).toEqual([]);
      const { lastUpdated: _a, ...was } = before;
      const { lastUpdated: _b, ...now } = (await getPlayer(t, id))!;
      expect(now).toEqual(was);
      expect((await t.run((ctx) => ctx.db.query("players").collect())).length).toBe(count);
      expect(await swaps(t, "nbaCoaches")).toEqual({ apply: 1, plan: 1 });
      expect((await state(t)).nbaCoaches.lastRun?.counts.cleared).toBe(1);
    });

    test("a second night writes nothing and asks nothing", async () => {
      const t = convexTest(schema, modules);
      await seedCoach(t, managerFrom2022);
      installEspn(coachWorld());
      await night(t);
      const before = await snapshot(t);
      installEspn(coachWorld());
      await night(t);
      expect(await snapshot(t)).toEqual(before);
      expect(await identities(t)).toEqual([]);
      expect(await swaps(t, "nbaCoaches")).toEqual({ apply: 0, plan: 0 });
    });

    test("a dry run writes nothing and counts the swap it would make (a dry run's counts are its plan's)", async () => {
      const t = convexTest(schema, modules);
      await seedCoach(t, managerFrom2022);
      installEspn(coachWorld());
      const before = await snapshot(t);
      await night(t, { dryRun: true });
      expect(await snapshot(t)).toEqual(before);
      expect((await swaps(t, "nbaCoaches")).apply).toBe(1);
    });
  });

  describe("a coach it does not swap: asks as before", () => {
    type Case = {
      title: string;
      years?: (w: Seeded) => Years;
      coaches?: Array<{ id: string; first: string; last: string }>;
      extra?: (t: T, w: Seeded) => Promise<unknown>;
    };
    const mine = { id: COACH_NEW, first: "Thaddeus", last: "Ironwell" };
    const old = { id: COACH_OLD, first: "Thaddeus", last: "Ironwell" };
    const cases: Case[] = [
      { title: "the old id is on the team's coach list the same night", coaches: [mine, old] },
      { title: "his manager stint is on another team", years: (w) => [{ teamId: w.herons, fromYear: 2022, role: "manager" }] },
      { title: "his manager stint ended before the season", years: managerUntil2019 },
      {
        title: "his stint on this team is a playing stint, not a manager one",
        years: (w) => [{ teamId: w.foxes, fromYear: 2022, toYear: 2026 }],
      },
      {
        title: "another player of his name exists",
        extra: async (t, w) => seedPlayer(t, w.sportId, COACH_NAME, { birthYear: 1980 }),
      },
    ];
    test.each(cases)("$title", async ({ years, coaches, extra }) => {
      const t = convexTest(schema, modules);
      const { w, id } = await seedCoach(t, years ?? managerFrom2022);
      if (extra) await extra(t, w);
      installEspn(coachWorld(coaches));
      await night(t);
      expect((await idsOf(t, id)).espnNbaCoachId).toBe(COACH_OLD);
      expect((await holderOf(t, "espnNbaCoachId", COACH_NEW))?._id).not.toBe(id);
      expect(await swaps(t, "nbaCoaches")).toEqual({ apply: 0, plan: 0 });
    });
  });

  describe("a WNBA coach", () => {
    test("takes the new id on the Larks", async () => {
      const t = convexTest(schema, modules);
      const w = await seedWorld(t);
      const id = await seedPlayer(t, w.sportId, "Penrose Hallowell", {
        slot: ["espnWnbaCoachId", "9100060"],
        teamYears: [{ teamId: w.larks, fromYear: 2024, role: "manager" }],
      });
      const world = emptyWorld();
      world.coaches["wnba:9000103"] = [{ id: "9100061", first: "Penrose", last: "Hallowell" }];
      installEspn(world);
      await night(t);
      expect((await idsOf(t, id)).espnWnbaCoachId).toBe("9100061");
      expect(await swaps(t, "wnbaCoaches")).toEqual({ apply: 1, plan: 1 });
    });
  });

  describe("the coach writer's own list", () => {
    const call = (t: T, w: Seeded, fetchedIds?: string[]) =>
      t.mutation(internal.basketballSyncWrites.applyCoaches, {
        plan: false,
        league: "nba",
        season: S,
        teamId: w.foxes,
        teamCode: "9000101",
        loadStartedAt: Date.now(),
        entries: [{ coachId: COACH_NEW, name: COACH_NAME }],
        ...(fetchedIds !== undefined ? { fetchedIds } : {}),
      });

    test("a call with no list never swaps; the same call with the team's list does", async () => {
      const t = convexTest(schema, modules);
      const { w, id } = await seedCoach(t, managerFrom2022);
      const none = await call(t, w);
      expect(none.counts.idsSwapped).toBeUndefined();
      expect((await idsOf(t, id)).espnNbaCoachId).toBe(COACH_OLD);
      const some = await call(t, w, [COACH_NEW]);
      expect(some.counts.idsSwapped).toBe(1);
      expect((await idsOf(t, id)).espnNbaCoachId).toBe(COACH_NEW);
    });
  });
});
