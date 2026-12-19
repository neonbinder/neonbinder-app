/**
 * NEO-907 (H6) - the nightly NHL sync end to end on convex-test, with the
 * sportsdataverse game-roster files and the NHL's own pages answered by a
 * stubbed `fetch` (nothing reaches the network). Every person, club and id is
 * invented (player ids 8999xxx, coach ids 9xx, team ids 91-93, franchise ids
 * 81-83). The roster CSVs are built here on the real header, taken from the
 * adapter fixture.
 *
 * Every test asserts the rows left behind and the `hockeySyncState` summary.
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
import { HOCKEY_LIMITS, hockeySyncIo } from "./hockeySync";
import { MAX_PLAYER_NAME_LENGTH } from "../lib/players/name-limits";
import { linkPlayerSourceId, sourceIdsOfPlayer } from "./lib/playerSourceIds";
import { CARRY_CAPS } from "./lib/mlbSync/carryCaps";
import { COUNT_KEYS } from "./lib/mlbSync/runCounts";
import { DEFAULT_SAFETY_THRESHOLDS } from "./lib/mlbSync/safetyStop";
import type { PlayerSourceSlot } from "./lib/sourceSlots";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

// A source READ that throws (a bug, not an HTTP refusal): `throwing` names the reads to make throw.
// Every other test leaves it empty and the real adapters answer.
const throwing = vi.hoisted(() => ({ reads: new Set<string>() }));
vi.mock("./adapters/nhl", async (importOriginal) => {
  const real = await importOriginal<typeof import("./adapters/nhl")>();
  const guard = <A extends unknown[], R>(name: string, fn: (...a: A) => Promise<R>) =>
    async (...a: A): Promise<R> => {
      if (throwing.reads.has(name)) throw new Error(`The ${name} read blew up.`);
      return fn(...a);
    };
  return {
    ...real,
    getDraft: guard("draft", real.getDraft),
    getCoachFranchiseRecords: guard("coach records", real.getCoachFranchiseRecords),
  };
});
vi.mock("./adapters/nhlGameRosters", async (importOriginal) => {
  const real = await importOriginal<typeof import("./adapters/nhlGameRosters")>();
  return {
    ...real,
    getNhlSeasonPlayers: async (...a: Parameters<typeof real.getNhlSeasonPlayers>) => {
      if (throwing.reads.has("roster file")) throw new Error("The roster file read blew up.");
      return real.getNhlSeasonPlayers(...a);
    },
  };
});

type T = ReturnType<typeof convexTest>;
const ADMIN = { subject: "admin", role: "admin" };

/** NB's year for the 2026-27 season; its file label is 2027. */
const S = 2026;
const NOW = Date.UTC(2026, 11, 14, 12, 0);
const PASSES = ["nhlRosters", "nhlDraft", "nhlCoaches"] as const;

const fixtureDir = path.join(__dirname, "adapters", "__fixtures__");
const HEADER = fs.readFileSync(path.join(fixtureDir, "nhl-game-rosters-2027.csv"), "utf8").split("\n")[0].split(",");

// ---------------------------------------------------------------------------
// The stubbed files and NHL
// ---------------------------------------------------------------------------

type RosterRow = { id: string; name: string; team: string; game?: string };
type DraftPick = { id: number | null; name: string; birth?: string | null; year?: number; pick?: number };
type CoachRecord = { coach: string; player?: string | null; name: string; franchise: string; end?: number };
type CoachListRow = { id: string; name: string; birth?: string | null; player?: string | null };
type Landing = string | null | number;

type World = {
  /** A label's file rows, or an HTTP status to refuse it with. A label absent from the record has no file (every HEAD is a 404). */
  files: Record<number, RosterRow[] | number>;
  /** A player's own page: his birth date, `null` for a page with none, or an HTTP status. Absent: 404. */
  landing: Record<string, Landing>;
  draft: DraftPick[] | number;
  coachRecords: CoachRecord[] | number;
  coachList: CoachListRow[] | number;
  franchiseTeams: Array<{ franchise: string; team: string; first?: number; last?: number | null }> | number;
};

const ABBR: Record<string, string> = { "91": "HFX", "92": "PWR", "93": "TWN" };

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
        game_date: "2026-12-10",
      })[column] ?? "";
    return HEADER.map(cell).join(",");
  });
  return [HEADER.join(","), ...lines].join("\n") + "\n";
}

const seasonId = (season: number) => season * 10000 + season + 1;

function emptyWorld(): World {
  return { files: { 2027: [] }, landing: {}, draft: [], coachRecords: [], coachList: [], franchiseTeams: [] };
}

type Stub = {
  calls: string[];
  fake: ReturnType<typeof vi.fn>;
  /** The most player pages in flight at once. */
  maxInFlight: () => number;
};

function installNhl(world: World): Stub {
  const calls: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fake = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.host}${url.pathname}`);
    const body = (text: string, type: string) =>
      new Response(method === "HEAD" ? null : text, { status: 200, headers: { "content-type": type } });
    const refuse = (status: number) => new Response("nope", { status });

    const file = /\/nhl_game_rosters\/game_rosters_(\d+)\.csv$/.exec(url.pathname);
    if (file) {
      const label = Number(file[1]);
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
    const list = (rows: unknown[] | number) => {
      if (typeof rows === "number") return refuse(rows);
      return body(JSON.stringify({ data: rows, total: rows.length }), "application/json");
    };
    if (url.pathname === "/site/api/draft") {
      if (typeof world.draft === "number") return refuse(world.draft);
      return list(
        world.draft.map((p) => ({
          playerId: p.id,
          playerName: p.name,
          birthDate: p.birth ?? null,
          draftYear: p.year ?? 2026,
          overallPickNumber: p.pick ?? 1,
        })),
      );
    }
    if (url.pathname === "/site/api/coach-franchise-records") {
      if (typeof world.coachRecords === "number") return refuse(world.coachRecords);
      return list(
        world.coachRecords.map((r) => ({
          coach: { id: Number(r.coach), playerId: r.player === undefined || r.player === null ? null : Number(r.player) },
          coachName: r.name,
          franchiseId: Number(r.franchise),
          gameTypeId: 2,
          startSeason: seasonId(r.end ?? S),
          endSeason: seasonId(r.end ?? S),
          seasons: 1,
        })),
      );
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
          firstSeasonId: seasonId(f.first ?? 1990),
          lastSeasonId: f.last === undefined || f.last === null ? null : seasonId(f.last),
        })),
      );
    }
    return refuse(404);
  });
  vi.stubGlobal("fetch", fake);
  return { calls, fake, maxInFlight: () => maxInFlight };
}

const landingCalls = (calls: string[]) => calls.filter((c) => c.includes("api-web.nhle.com"));
const recordCalls = (calls: string[]) => calls.filter((c) => c.includes("records.nhl.com"));

beforeEach(() => {
  vi.stubEnv("HOCKEY_SYNC_ENABLED", "true");
  hockeySyncIo.now = () => NOW;
});
afterEach(() => {
  throwing.reads.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  hockeySyncIo.now = () => Date.now();
});

// ---------------------------------------------------------------------------
// Seeds and reads
// ---------------------------------------------------------------------------

const LAST_UPDATED = 1_700_000_000_000;

/**
 * The hockey sport, a major league and three NB teams (NHL team ids 91, 92, 93).
 * `leaveOut` leaves a team out by its NHL id.
 */
async function seedWorld(t: T, leaveOut: string[] = []) {
  return t.run(async (ctx) => {
    const sport = (value: string) =>
      ctx.db.insert("selectorOptions", { level: "sport", value, platformData: {}, children: [], lastUpdated: LAST_UPDATED });
    const sportId = await sport("Hockey");
    const leagueId = await ctx.db.insert("leagues", {
      name: "Invented Pros",
      nameNormalized: "invented pros",
      sportId,
      level: "major",
      lastUpdated: LAST_UPDATED,
    });
    const team = async (nhlTeamId: string, name: string) =>
      leaveOut.includes(nhlTeamId)
        ? undefined
        : ctx.db.insert("teams", {
            name,
            nameNormalized: normalizeTeamName(name),
            sportId,
            leagueId,
            externalIds: { nhlTeamId },
            lastUpdated: LAST_UPDATED,
          });
    return {
      sportId,
      leagueId,
      foxes: (await team("91", "Harbor Foxes")) as Id<"teams">,
      wrens: (await team("92", "Prairie Wrens")) as Id<"teams">,
    };
  });
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: {
    slot?: [PlayerSourceSlot, string];
    slots?: Array<[PlayerSourceSlot, string]>;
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
      lastUpdated: LAST_UPDATED,
    });
    for (const [slot, value] of [...(extra.slot ? [extra.slot] : []), ...(extra.slots ?? [])]) {
      await linkPlayerSourceId(ctx, id, slot, value);
    }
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
  throw new Error("The sync chain did not finish.");
}

async function night(t: T, args: { dryRun?: boolean; override?: boolean } = {}) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = await t.action(internal.hockeySync.runNow, args);
  await settle(t);
  return started;
}

const state = async (t: T) => {
  const rows = await t.query(internal.hockeySyncWrites.readState, {});
  return Object.fromEntries(rows.map((r) => [r.pass, r])) as Record<
    (typeof PASSES)[number],
    (typeof rows)[number]
  >;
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

/** How many `facts` steps the night's plan ran: each reads at most `readsPerAction` pages. */
const factsSteps = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => {
      const arg = f.args[0] as { step?: { kind?: string }; carry?: { phase?: string } };
      return f.name.includes("hockeySync") && arg?.step?.kind === "facts" && arg.carry?.phase === "plan";
    }).length,
  );

const questions = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());

/** What a run did to NB, by counter: the numbers a dry run and the real run must agree on. */
const writeCounts = (counts: Record<string, number> | undefined) =>
  Object.fromEntries(
    COUNT_KEYS.filter((k) => !["fetched", "failedFetches", "suggestionsCleared"].includes(k)).map((k) => [k, counts?.[k] ?? 0]),
  );

/** A small night: two teams, three players, two coaches, one draftee. */
function standardWorld(): World {
  const w = emptyWorld();
  w.files[2027] = [
    { id: "8999001", name: "Corwin Ashbell", team: "91" },
    { id: "8999002", name: "Dalton Quillmere", team: "91" },
    { id: "8999004", name: "Ewan Marlowe", team: "92" },
  ];
  w.landing = { "8999001": "2001-03-14", "8999002": "1998-09-02", "8999004": "2003-05-21" };
  w.draft = [
    { id: 8999101, name: "Alder Quill", birth: "2008-01-02", pick: 1 },
    { id: null, name: "Forfeited Pick", pick: 2 },
  ];
  w.franchiseTeams = [
    { franchise: "81", team: "91" },
    { franchise: "82", team: "92" },
  ];
  w.coachRecords = [
    { coach: "901", name: "Rowena Thistledown", franchise: "81" },
    { coach: "902", name: "Aldous Wrenfield", franchise: "82" },
  ];
  w.coachList = [
    { id: "901", name: "Rowena Thistledown", birth: "1970-05-05" },
    { id: "902", name: "Aldous Wrenfield", birth: "1965-11-11" },
  ];
  return w;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("hockeySync: the flag", () => {
  test("flag off: the cron entry and a real run start nothing: 0 fetches, 0 reads, 0 writes", async () => {
    vi.stubEnv("HOCKEY_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installNhl(standardWorld());
    const before = await snapshot(t);
    const started = await t.action(internal.hockeySync.nightly, {});
    expect(started).toEqual({ started: false, reason: "HOCKEY_SYNC_ENABLED is not true." });
    const real = await t.action(internal.hockeySync.runNow, {});
    expect(real).toEqual({ started: false, reason: "HOCKEY_SYNC_ENABLED is not true." });
    await settle(t);
    expect(fake).not.toHaveBeenCalled();
    expect(await scheduled(t)).toHaveLength(0);
    expect(await snapshot(t)).toEqual(before);
    // Nothing was read or written: not even a state row.
    expect(await t.run(async (ctx) => ctx.db.query("hockeySyncState").collect())).toEqual([]);
  });

  test("an apply mutation refuses on its own when the flag is off", async () => {
    vi.stubEnv("HOCKEY_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await expect(
      t.mutation(internal.hockeySyncWrites.applyRoster, {
        plan: false,
        season: S,
        teamId: w.foxes,
        teamCode: "91",
        loadStartedAt: Date.now(),
        rows: [{ nhlPlayerId: "8999001", fullName: "Corwin Ashbell" }],
      }),
    ).rejects.toThrow(/HOCKEY_SYNC_ENABLED/);
    expect(await playersNamed(t, "Corwin Ashbell")).toHaveLength(0);
  });
});

describe("hockeySync: a night", () => {
  test("a dry run writes nothing but its summary, flag or no flag", async () => {
    vi.stubEnv("HOCKEY_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedPlayer(t, w.sportId, "Corwin Ashbell", {
      slot: ["nhlPlayerId", "8999001"],
      teamYears: [{ teamId: w.foxes, fromYear: 2024 }],
    });
    installNhl(standardWorld());
    const before = await snapshot(t);
    expect((await night(t, { dryRun: true })).started).toBe(true);
    expect(await snapshot(t)).toEqual(before);
    const s = await state(t);
    for (const pass of PASSES) {
      expect(s[pass].lastRun?.outcome).toBe("ok");
      expect(s[pass].lastRun?.detail?.dryRun).toBe(true);
      expect(s[pass].lastSuccessStartedAt).toBeUndefined();
    }
    // The plan saw the work it would do, in every pass.
    expect(s.nhlRosters.lastRun?.counts.created).toBeGreaterThan(0);
    expect(s.nhlDraft.lastRun?.counts.created).toBe(1);
    expect(s.nhlCoaches.lastRun?.counts.created).toBe(2);
    expect(s.nhlRosters.lastRun?.detail?.planCounts).toBeUndefined();
  });

  test("a dry run's counts equal the real run's, pass by pass", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // One held player with a stint to extend, one coach beside a same-name player: more than creates.
    await seedPlayer(t, w.sportId, "Corwin Ashbell", {
      slot: ["nhlPlayerId", "8999001"],
      birthDate: "2001-03-14",
      teamYears: [{ teamId: w.foxes, fromYear: 2024, toYear: S - 1 }],
    });
    await seedPlayer(t, w.sportId, "Rowena Thistledown", { teamYears: [{ teamId: w.wrens, fromYear: 2004, toYear: 2010 }] });
    installNhl(standardWorld());
    await night(t, { dryRun: true });
    const dry = await state(t);
    await night(t);
    const real = await state(t);
    for (const pass of PASSES) {
      expect(real[pass].lastRun?.outcome).toBe("ok");
      expect(real[pass].lastRun?.detail?.dryRun).toBeUndefined();
      expect(writeCounts(real[pass].lastRun?.detail?.counts)).toEqual(writeCounts(dry[pass].lastRun?.detail?.counts));
      // The real run keeps the plan's numbers beside its own.
      expect(writeCounts(real[pass].lastRun?.detail?.planCounts)).toEqual(writeCounts(dry[pass].lastRun?.detail?.counts));
    }
    expect(dry.nhlRosters.lastRun?.counts.created).toBeGreaterThan(0);
    expect(dry.nhlCoaches.lastRun?.counts.raised).toBe(1);
  });

  test("first night: the 2027 file writes a 2026 stint, draftees get none, coaches get a manager stint; a second night writes 0", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    installNhl(standardWorld());
    expect((await night(t)).started).toBe(true);
    const s = await state(t);
    for (const pass of PASSES) {
      expect(s[pass].lastRun?.outcome).toBe("ok");
      expect(s[pass].lastSuccessStartedAt).toBeDefined();
    }
    // The year the take-off undoes is NB's, never the file's label.
    expect(s.nhlRosters.lastRun?.season).toBe(S);
    expect(s.nhlRosters.lastRun?.sourceSeason).toBe(2027);
    expect(s.nhlCoaches.lastRun?.season).toBe(S);
    expect(s.nhlCoaches.lastRun?.sourceSeason).toBe(2027);
    // The draft pass's season is the calendar year; no stint comes from it.
    expect(s.nhlDraft.lastRun?.season).toBe(2026);
    expect(s.nhlDraft.lastRun?.sourceSeason).toBeUndefined();

    const corwin = await holderOf(t, "nhlPlayerId", "8999001");
    expect(corwin?.name).toBe("Corwin Ashbell");
    expect(corwin?.birthDate).toBe("2001-03-14");
    expect(corwin?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2026, toYear: 2026 }]);
    expect((await holderOf(t, "nhlPlayerId", "8999004"))?.teamYears).toEqual([
      { teamId: w.wrens, fromYear: 2026, toYear: 2026 },
    ]);
    // The draftee: created, dated, no stint.
    const alder = await holderOf(t, "nhlPlayerId", "8999101");
    expect(alder?.name).toBe("Alder Quill");
    expect(alder?.birthDate).toBe("2008-01-02");
    expect(alder?.teamYears ?? []).toEqual([]);
    expect(s.nhlDraft.lastRun?.detail?.failures.join(" ")).toContain("1 pick has no NHL id yet");
    // Head coaches: a manager stint and the coach slot.
    expect((await holderOf(t, "nhlCoachId", "901"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: 2026, toYear: 2026, role: "manager" },
    ]);
    expect((await holderOf(t, "nhlCoachId", "902"))?.teamYears).toEqual([
      { teamId: w.wrens, fromYear: 2026, toYear: 2026, role: "manager" },
    ]);
    // No team was created.
    expect(await t.run(async (ctx) => (await ctx.db.query("teams").collect()).length)).toBe(2);

    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    const again = await state(t);
    for (const pass of PASSES) {
      expect(again[pass].lastRun?.outcome).toBe("ok");
      expect(writeCounts(again[pass].lastRun?.detail?.counts)).toEqual(writeCounts({}));
    }
  });

  test("the cron path (nightly) runs the same night", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNhl(standardWorld());
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await t.action(internal.hockeySync.nightly, {})).started).toBe(true);
    await settle(t);
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.name).toBe("Corwin Ashbell");
  });

  test("a playoff game counts: a player who dressed only in one still gets the season", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = emptyWorld();
    world.files[2027] = [
      { id: "8999001", name: "Corwin Ashbell", team: "91", game: "2026030111" },
      { id: "8999001", name: "Corwin Ashbell", team: "91", game: "2026020005" },
    ];
    world.landing = { "8999001": "2001-03-14" };
    installNhl(world);
    await night(t);
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2026, toYear: 2026 }]);
  });
});

describe("hockeySync: rosters on rows NB already holds", () => {
  test("no read, no close: a held player with a date needs no page, his season extends, and a missing row closes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const winslow = await seedPlayer(t, w.sportId, "Winslow Gradley", {
      slot: ["nhlPlayerId", "8999011"],
      birthDate: "1999-01-01",
      teamYears: [{ teamId: w.wrens, fromYear: 2023 }],
    });
    const marlo = await seedPlayer(t, w.sportId, "Corwin Ashbell", {
      slot: ["nhlPlayerId", "8999001"],
      birthDate: "2001-03-14",
      teamYears: [{ teamId: w.foxes, fromYear: 2024, toYear: S - 1 }],
    });
    const world = standardWorld();
    world.files[2027] = [{ id: "8999001", name: "Corwin Ashbell", team: "91" }];
    const { calls } = installNhl(world);
    await night(t);
    const [m, wi] = await t.run(async (ctx) => [await ctx.db.get(marlo), await ctx.db.get(winslow)]);
    expect(m?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2024, toYear: S }]);
    expect(wi?.teamYears).toEqual([{ teamId: w.wrens, fromYear: 2023 }]);
    expect(landingCalls(calls)).toEqual([]);
    expect((await state(t)).nhlRosters.lastRun?.detail?.counts.stintsEnded).toBe(0);
  });

  test("a held player with no birth date is read, and his date is filled", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, "Corwin Ashbell", {
      slot: ["nhlPlayerId", "8999001"],
      teamYears: [{ teamId: w.foxes, fromYear: 2025, toYear: S - 1 }],
    });
    const world = standardWorld();
    world.files[2027] = [{ id: "8999001", name: "Corwin Ashbell", team: "91" }];
    const { calls } = installNhl(world);
    await night(t);
    expect(landingCalls(calls)).toEqual(["GET api-web.nhle.com/v1/player/8999001/landing"]);
    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ birthDate: "2001-03-14" });
    expect((await state(t)).nhlRosters.lastRun?.counts.updated).toBeGreaterThan(0);
  });

  test("a different name becomes a question, never a rename; approving it renames and a rerun is quiet", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const dex = await seedPlayer(t, w.sportId, "Dalt Quillmere", {
      slot: ["nhlPlayerId", "8999002"],
      birthDate: "1998-09-02",
      birthYear: 1998,
      teamYears: [{ teamId: w.foxes, fromYear: 2024, toYear: S - 1 }],
    });
    installNhl(standardWorld());
    await night(t);
    const asked = (await questions(t)).filter((r) => r.targetId === dex);
    expect(asked.map((r) => [r.kind, r.syncSource, r.mlbName])).toEqual([["playerName", "nhl", "Dalton Quillmere"]]);
    expect(await t.run((ctx) => ctx.db.get(dex))).toMatchObject({ name: "Dalt Quillmere" });
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: asked[0]._id });
    expect(res).toEqual({ status: "approved" });
    expect(await t.run((ctx) => ctx.db.get(dex))).toMatchObject({ name: "Dalton Quillmere" });
    await night(t);
    expect((await questions(t)).filter((r) => r.targetId === dex)).toEqual([]);
  });

  test("a player traded within the season has two rows: both teams get the season, one player", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = emptyWorld();
    world.files[2027] = [
      { id: "8999001", name: "Corwin Ashbell", team: "91" },
      { id: "8999001", name: "Corwin Ashbell", team: "92" },
    ];
    world.landing = { "8999001": "2001-03-14" };
    const { calls } = installNhl(world);
    await night(t);
    const corwin = await holderOf(t, "nhlPlayerId", "8999001");
    expect(corwin?.teamYears).toHaveLength(2);
    expect(corwin?.teamYears).toEqual(
      expect.arrayContaining([
        { teamId: w.foxes, fromYear: 2026, toYear: 2026 },
        { teamId: w.wrens, fromYear: 2026, toYear: 2026 },
      ]),
    );
    expect(await playersNamed(t, "Corwin Ashbell")).toHaveLength(1);
    // One page for him, however many teams.
    expect(landingCalls(calls)).toHaveLength(1);
    const r = (await state(t)).nhlRosters.lastRun?.counts;
    expect(r?.created).toBe(1);
    // A rerun, with the plan and the apply agreeing, writes nothing.
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
  });

  test("two people of one name and different birth dates are two rows", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = emptyWorld();
    world.files[2027] = [
      { id: "8999003", name: "Ewan Marlowe", team: "91" },
      { id: "8999004", name: "Ewan Marlowe", team: "92" },
    ];
    world.landing = { "8999003": "1995-11-30", "8999004": "2003-05-21" };
    installNhl(world);
    await night(t);
    expect(await playersNamed(t, "Ewan Marlowe")).toHaveLength(2);
    expect((await holderOf(t, "nhlPlayerId", "8999003"))?.birthDate).toBe("1995-11-30");
    expect((await holderOf(t, "nhlPlayerId", "8999004"))?.birthDate).toBe("2003-05-21");
  });

  test("two ids that would reach one NB player are questions, never links, and nothing is created", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const ewan = await seedPlayer(t, w.sportId, "Ewan Marlowe", { birthDate: "2003-05-21", birthYear: 2003 });
    const world = emptyWorld();
    world.files[2027] = [
      { id: "8999003", name: "Ewan Marlowe", team: "91" },
      { id: "8999004", name: "Ewan Marlowe", team: "92" },
    ];
    world.landing = { "8999003": "2003-05-21", "8999004": "2003-05-21" };
    installNhl(world);
    await night(t);
    expect(await playersNamed(t, "Ewan Marlowe")).toHaveLength(1);
    expect(await holderOf(t, "nhlPlayerId", "8999003")).toBeNull();
    expect(await holderOf(t, "nhlPlayerId", "8999004")).toBeNull();
    const asked = (await questions(t)).filter((r) => r.targetId === ewan);
    expect(asked.map((r) => r.kind)).toEqual(["playerIdentity", "playerIdentity"]);
    expect((await state(t)).nhlRosters.lastRun?.outcome).toBe("ok");
  });

  test("an NHL holder outside hockey is asked about as outside the sport, never adopted", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const baseball = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", { level: "sport", value: "Baseball", platformData: {}, children: [], lastUpdated: LAST_UPDATED }),
    );
    const corwin = await seedPlayer(t, baseball, "Corwin Ashbell", { slot: ["nhlPlayerId", "8999001"], birthDate: "2001-03-14" });
    installNhl(standardWorld());
    await night(t);
    expect((await state(t)).nhlRosters.lastRun?.outcome).toBe("ok");
    expect((await t.run(async (ctx) => ctx.db.get(corwin)))?.teamYears).toBeUndefined();
    const asked = (await questions(t)).filter((r) => r.targetId === corwin);
    expect(asked).toEqual([
      expect.objectContaining({
        kind: "playerIdentity",
        syncSource: "nhl",
        reason: "holderOutsideSport",
        sourceId: { slot: "nhlPlayerId", value: "8999001" },
      }),
    ]);
  });
});

describe("hockeySync: birth dates (D3)", () => {
  test("a page that fails skips that player only, tonight, and is counted; the others are written", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    delete world.landing["8999002"]; // a 404 for him
    installNhl(world);
    await night(t);
    expect(await holderOf(t, "nhlPlayerId", "8999002")).toBeNull();
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.name).toBe("Corwin Ashbell");
    expect((await holderOf(t, "nhlPlayerId", "8999004"))?.name).toBe("Ewan Marlowe");
    const r = (await state(t)).nhlRosters;
    expect(r.lastRun?.outcome).toBe("partial");
    expect(r.lastRun?.counts.failedFetches).toBe(1);
    expect(r.lastRun?.detail?.counts.held).toBe(1);
    expect(r.lastSuccessStartedAt).toBeUndefined();
    const lines = (r.lastRun?.detail?.failures ?? []).join(" ");
    expect(lines).toContain("1 player page could not be read");
    expect(lines).toContain("1 player not written");
    // The other passes are untouched by it.
    expect((await state(t)).nhlCoaches.lastRun?.outcome).toBe("ok");
    // Tomorrow the page answers and he is written.
    world.landing["8999002"] = "1998-09-02";
    await night(t);
    expect((await holderOf(t, "nhlPlayerId", "8999002"))?.birthDate).toBe("1998-09-02");
    expect((await state(t)).nhlRosters.lastRun?.outcome).toBe("ok");
  });

  test("a page with no birth date is a read that worked: he is written without one", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.landing["8999002"] = null;
    installNhl(world);
    await night(t);
    const dalton = await holderOf(t, "nhlPlayerId", "8999002");
    expect(dalton?.name).toBe("Dalton Quillmere");
    expect(dalton?.birthDate).toBeUndefined();
    expect((await state(t)).nhlRosters.lastRun?.outcome).toBe("ok");
  });

  test("4 pages at a time, one per player, only for a player NB lacks or holds without a date", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedPlayer(t, w.sportId, "Corwin Ashbell", { slot: ["nhlPlayerId", "8999001"], birthDate: "2001-03-14" });
    const world = emptyWorld();
    world.files[2027] = Array.from({ length: 12 }, (_, i) => ({
      id: String(8999001 + i),
      name: `Skater Number${String.fromCharCode(65 + i)}${i % 2 ? "ton" : "ford"}`,
      team: "91",
    }));
    world.files[2027][0] = { id: "8999001", name: "Corwin Ashbell", team: "91" };
    for (const r of world.files[2027]) world.landing[r.id] = "2000-01-01";
    const stub = installNhl(world);
    await night(t);
    // 11 pages: the held, dated player needs none. In flight 4 at most, and more than 1.
    expect(landingCalls(stub.calls)).toHaveLength(11);
    expect(stub.maxInFlight()).toBeLessThanOrEqual(4);
    expect(stub.maxInFlight()).toBeGreaterThan(1);
  });

  test("the reads are bounded per action and per night: the rest wait for the next night, which resumes where this one stopped", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = emptyWorld();
    world.files[2027] = Array.from({ length: 8 }, (_, i) => ({
      id: String(8999001 + i),
      name: `Skater Number${String.fromCharCode(65 + i)}${i % 2 ? "ton" : "ford"}`,
      team: "91",
    }));
    for (const r of world.files[2027]) world.landing[r.id] = "2000-01-01";
    const stub = installNhl(world);
    const real = { ...HOCKEY_LIMITS };
    HOCKEY_LIMITS.readsPerAction = 3;
    HOCKEY_LIMITS.readsPerNight = 5;
    try {
      await night(t);
      // 5 pages in two steps (3, then 2); 3 players wait.
      expect(landingCalls(stub.calls)).toHaveLength(5);
      expect(await factsSteps(t)).toBe(2);
      expect(await t.run(async (ctx) => (await ctx.db.query("players").collect()).length)).toBe(5);
      const first = await state(t);
      expect(first.nhlRosters.lastRun?.outcome).toBe("ok");
      expect(first.nhlRosters.lastRun?.detail?.counts.held).toBe(3);
      const lines = (first.nhlRosters.lastRun?.detail?.failures ?? []).join(" ");
      expect(lines).toContain("3 players not written");
      expect(lines).toContain("3 player pages past the night's read limit");
      // The real run reports the pages its plan read.
      expect(first.nhlRosters.lastRun?.counts.fetched).toBeGreaterThanOrEqual(5);

      // The next night: the five are held with dates (no page); the other three are read.
      stub.calls.length = 0;
      await night(t);
      expect(landingCalls(stub.calls)).toHaveLength(3);
      expect(await t.run(async (ctx) => (await ctx.db.query("players").collect()).length)).toBe(8);
      // And the one after writes nothing.
      const before = await snapshot(t);
      stub.calls.length = 0;
      await night(t);
      expect(landingCalls(stub.calls)).toHaveLength(0);
      expect(await snapshot(t)).toEqual(before);
    } finally {
      Object.assign(HOCKEY_LIMITS, real);
    }
  });

  test("no page is started once the action's read budget is spent; the chain carries on in the next step", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = emptyWorld();
    world.files[2027] = Array.from({ length: 6 }, (_, i) => ({
      id: String(8999001 + i),
      name: `Skater Number${String.fromCharCode(65 + i)}${i % 2 ? "ton" : "ford"}`,
      team: "91",
    }));
    for (const r of world.files[2027]) world.landing[r.id] = "2000-01-01";
    const stub = installNhl(world);
    const real = { ...HOCKEY_LIMITS };
    // Each clock read ticks 5 s; a 12 s budget lets a few pages start per step.
    let clock = NOW;
    hockeySyncIo.now = () => (clock += 5_000);
    HOCKEY_LIMITS.readBudgetMs = 12_000;
    try {
      await night(t);
      // Every player was read once, over several steps, none twice.
      expect(landingCalls(stub.calls)).toHaveLength(6);
      expect(await t.run(async (ctx) => (await ctx.db.query("players").collect()).length)).toBe(6);
    } finally {
      Object.assign(HOCKEY_LIMITS, real);
    }
  });
});

describe("hockeySync: the season file", () => {
  test("a new season's file that does not exist yet: last season's file is read, writes nothing new, and nothing is blocked", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // 2027-09-15: the 2027-28 file (label 2028) does not exist; label 2027 is last season's.
    hockeySyncIo.now = () => Date.UTC(2027, 8, 15, 12, 0);
    const corwin = await seedPlayer(t, w.sportId, "Corwin Ashbell", {
      slot: ["nhlPlayerId", "8999001"],
      birthDate: "2001-03-14",
      teamYears: [{ teamId: w.foxes, fromYear: 2025, toYear: S }],
    });
    const world = standardWorld();
    world.files[2027] = [{ id: "8999001", name: "Corwin Ashbell", team: "91" }];
    world.draft = []; // the 2027 draft has not happened
    world.coachRecords = []; // nobody has coached a game of 2027-28
    const { calls } = installNhl(world);
    await night(t);
    const before = await t.run((ctx) => ctx.db.get(corwin));
    expect(before?.teamYears).toEqual([{ teamId: w.foxes, fromYear: 2025, toYear: S }]);
    const s = await state(t);
    for (const pass of PASSES) expect(s[pass].lastRun?.outcome).toBe("ok");
    expect(s.nhlRosters.lastRun?.season).toBe(S);
    expect(s.nhlRosters.lastRun?.sourceSeason).toBe(2027);
    // Draft year is the calendar year; an empty list is valid.
    expect(s.nhlDraft.lastRun?.season).toBe(2027);
    // The new label was looked for first and not found.
    const heads = calls.filter((c) => c.startsWith("HEAD"));
    expect(heads.slice(0, 2)).toEqual([
      "HEAD github.com/sportsdataverse/sportsdataverse-data/releases/download/nhl_game_rosters/game_rosters_2028.csv",
      "HEAD github.com/sportsdataverse/sportsdataverse-data/releases/download/nhl_game_rosters/game_rosters_2027.csv",
    ]);
    expect((await questions(t)).length).toBe(0);
    // The records were asked for last season's coaches only.
    expect(recordCalls(calls).some((c) => c.endsWith("/coach-franchise-records"))).toBe(true);
  });

  test("no roster file for any candidate year fails the roster and coach passes, as production does; the draft still runs", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.files = {};
    const { calls } = installNhl(world);
    const before = await snapshot(t);
    await night(t);
    const s = await state(t);
    expect(s.nhlRosters.lastRun?.outcome).toBe("failed");
    expect(s.nhlCoaches.lastRun?.outcome).toBe("failed");
    expect(s.nhlRosters.lastSuccessStartedAt).toBeUndefined();
    expect(s.nhlCoaches.lastSuccessStartedAt).toBeUndefined();
    expect(s.nhlRosters.lastRun?.detail?.failures.join(" ")).toContain("No NHL roster file for any candidate year");
    expect(s.nhlCoaches.lastRun?.detail?.failures.join(" ")).toContain("season read failed");
    expect(s.nhlRosters.lastRun?.season).toBeUndefined();
    // The draft was read and written by the calendar year, file or no file.
    expect(s.nhlDraft.lastRun?.outcome).toBe("ok");
    expect((await holderOf(t, "nhlPlayerId", "8999101"))?.name).toBe("Alder Quill");
    // Nothing the file or the records carry was written.
    expect((await snapshot(t)).players.map((p) => p.name)).toEqual(["Alder Quill"]);
    expect(before.players).toEqual([]);
    expect(calls.some((c) => c.includes("game_rosters") && c.startsWith("GET"))).toBe(false);
    expect(recordCalls(calls).some((c) => c.endsWith("/coach-franchise-records"))).toBe(false);
  });

  test("a label read that fails (not a 404) fails the roster and coach passes and leaves the draft alone", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.files[2027] = 403;
    // A 403 on the HEAD is not "no file": the search stops there and says so.
    const fake = installNhl(world);
    const realFetch = fake.fake.getMockImplementation()!;
    fake.fake.mockImplementation(async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (init?.method === "HEAD" && url.pathname.includes("game_rosters_")) return new Response("no", { status: 403 });
      return realFetch(input, init);
    });
    const before = await snapshot(t);
    await night(t);
    const s = await state(t);
    expect(s.nhlRosters.lastRun?.outcome).toBe("failed");
    expect(s.nhlCoaches.lastRun?.outcome).toBe("failed");
    expect(s.nhlCoaches.lastRun?.detail?.failures.join(" ")).toContain("season read failed");
    expect(s.nhlDraft.lastRun?.outcome).toBe("ok");
    expect(s.nhlRosters.lastSuccessStartedAt).toBeUndefined();
    // Nothing the file or the records carry was written; the draft was.
    const after = await snapshot(t);
    expect(after.players.map((p) => p.name)).toEqual(["Alder Quill"]);
    expect(before.players).toEqual([]);
  });
});

describe("hockeySync: each source failing alone", () => {
  test("the roster file failing leaves the draft and the coaches applied", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    world.files[2027] = 404;
    installNhl(world);
    await night(t);
    const s = await state(t);
    // The label was read (fetched 1) and the file was refused (failed 1): partial, as basketball's.
    expect(s.nhlRosters.lastRun?.outcome).toBe("partial");
    expect(s.nhlRosters.lastRun?.counts.failedFetches).toBeGreaterThan(0);
    expect(s.nhlRosters.lastSuccessStartedAt).toBeUndefined();
    expect(await holderOf(t, "nhlPlayerId", "8999001")).toBeNull();
    expect(s.nhlDraft.lastRun?.outcome).toBe("ok");
    expect(s.nhlCoaches.lastRun?.outcome).toBe("ok");
    expect((await holderOf(t, "nhlPlayerId", "8999101"))?.name).toBe("Alder Quill");
    expect((await holderOf(t, "nhlCoachId", "901"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: S, toYear: S, role: "manager" },
    ]);
  });

  test("the draft failing leaves the rosters and the coaches applied", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.draft = 403; // not retried
    installNhl(world);
    await night(t);
    const s = await state(t);
    expect(s.nhlDraft.lastRun?.outcome).toBe("failed");
    expect(s.nhlDraft.lastRun?.counts.failedFetches).toBe(1);
    expect(s.nhlDraft.lastSuccessStartedAt).toBeUndefined();
    expect(await holderOf(t, "nhlPlayerId", "8999101")).toBeNull();
    expect(s.nhlRosters.lastRun?.outcome).toBe("ok");
    expect(s.nhlCoaches.lastRun?.outcome).toBe("ok");
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.name).toBe("Corwin Ashbell");
    expect((await holderOf(t, "nhlCoachId", "902"))?.name).toBe("Aldous Wrenfield");
  });

  test.each([
    ["the season's coach records", "coachRecords", "failed"],
    ["the franchise teams", "franchiseTeams", "partial"],
  ] as const)("%s failing fails the coach pass, writes no coach, and leaves the others applied", async (_label, key, outcome) => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    (world[key] as number | unknown[]) = 403;
    installNhl(world);
    await night(t);
    const s = await state(t);
    // "partial" when an earlier read of the pass worked (the records), "failed" when the first one did not.
    expect(s.nhlCoaches.lastRun?.outcome).toBe(outcome);
    expect(s.nhlCoaches.lastRun?.counts.failedFetches).toBe(1);
    expect(s.nhlCoaches.lastSuccessStartedAt).toBeUndefined();
    expect(await holderOf(t, "nhlCoachId", "901")).toBeNull();
    expect(await holderOf(t, "nhlCoachId", "902")).toBeNull();
    expect(s.nhlRosters.lastRun?.outcome).toBe("ok");
    expect(s.nhlDraft.lastRun?.outcome).toBe("ok");
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.name).toBe("Corwin Ashbell");
    expect((await holderOf(t, "nhlPlayerId", "8999101"))?.name).toBe("Alder Quill");
  });
});

describe("hockeySync: the coach list is only a birth date for a question", () => {
  test("a coach list that cannot be read: the coach pass carries on, writes the coaches and says so", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    world.coachList = 403;
    installNhl(world);
    await night(t);
    const s = await state(t);
    expect(s.nhlCoaches.lastRun?.outcome).toBe("ok");
    expect(s.nhlCoaches.lastSuccessStartedAt).toBeDefined();
    expect(s.nhlCoaches.lastRun?.counts.failedFetches).toBe(1);
    expect(s.nhlCoaches.lastRun?.detail?.failures.join(" ")).toContain("coach list could not be read");
    expect(s.nhlRosters.lastRun?.outcome).toBe("ok");
    expect((await holderOf(t, "nhlCoachId", "901"))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: S, toYear: S, role: "manager" },
    ]);
    expect((await holderOf(t, "nhlCoachId", "902"))?.name).toBe("Aldous Wrenfield");
  });
});

describe("hockeySync: a source read that throws", () => {
  test.each([
    ["the roster file", "roster file", "nhlRosters"],
    ["the draft", "draft", "nhlDraft"],
    ["the coach records", "coach records", "nhlCoaches"],
  ] as const)("%s throwing fails its own pass only: the other passes still run and write, and the lease is released", async (_label, read, failedPass) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    installNhl(standardWorld());
    throwing.reads.add(read);
    await night(t);
    const s = await state(t);
    for (const pass of PASSES) {
      if (pass === failedPass) {
        expect(s[pass].lastRun?.outcome).not.toBe("ok");
        expect(s[pass].lastSuccessStartedAt).toBeUndefined();
        expect(s[pass].lastRun?.detail?.failures.join(" ")).toContain("blew up");
      } else {
        expect(s[pass].lastRun?.outcome).toBe("ok");
      }
    }
    // What the other passes write is there; what the failed one would have written is not.
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.name === "Corwin Ashbell").toBe(failedPass !== "nhlRosters");
    expect((await holderOf(t, "nhlPlayerId", "8999101"))?.name === "Alder Quill").toBe(failedPass !== "nhlDraft");
    expect((await holderOf(t, "nhlCoachId", "901"))?.teamYears?.[0]?.teamId === w.foxes).toBe(failedPass !== "nhlCoaches");
    expect((await t.query(internal.hockeyRosterHistory.readHistory, {}))?.leaseHeldUntil).toBeUndefined();
    // The lease is free again: a second night starts.
    throwing.reads.clear();
    expect((await night(t)).started).toBe(true);
  });
});

describe("hockeySync: what waits", () => {
  test("a team id no NB team holds waits: nobody on it is created, no page is read for him, and the id is listed", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t, ["92"]);
    const teamsBefore = await t.run(async (ctx) => (await ctx.db.query("teams").collect()).length);
    const { calls } = installNhl(standardWorld());
    await night(t);
    // Ewan is on the unlinked team 92: not written, and his page is never read.
    expect(await holderOf(t, "nhlPlayerId", "8999004")).toBeNull();
    expect(landingCalls(calls).some((c) => c.includes("8999004"))).toBe(false);
    expect((await holderOf(t, "nhlPlayerId", "8999001"))?.name).toBe("Corwin Ashbell");
    expect(await t.run(async (ctx) => (await ctx.db.query("teams").collect()).length)).toBe(teamsBefore);
    const r = (await state(t)).nhlRosters.lastRun;
    expect(r?.outcome).toBe("ok");
    expect(r?.detail?.counts.teamsWaiting).toBe(1);
    expect(r?.detail?.failures.join(" ")).toContain("Waiting: no single NB team holds NHL team id(s) 92");
    // The coach of that team waits too, and is listed in his pass.
    expect(await holderOf(t, "nhlCoachId", "902")).toBeNull();
    expect((await state(t)).nhlCoaches.lastRun?.detail?.failures.join(" ")).toContain("92");
    expect((await holderOf(t, "nhlCoachId", "901"))?.name).toBe("Rowena Thistledown");
  });

  test("two NB teams of one name holding NHL team ids 33 and 52: each player lands only on his own team", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const [first, second] = await t.run(async (ctx) => {
      const same = async (nhlTeamId: string) =>
        ctx.db.insert("teams", {
          name: "Northern Gannets",
          nameNormalized: normalizeTeamName("Northern Gannets"),
          sportId: w.sportId,
          leagueId: w.leagueId,
          externalIds: { nhlTeamId },
          lastUpdated: LAST_UPDATED,
        });
      return [await same("33"), await same("52")];
    });
    const world = emptyWorld();
    world.files[2027] = [
      { id: "8999041", name: "Tarn Wickersham", team: "33" },
      { id: "8999042", name: "Odell Fairweather", team: "52" },
    ];
    world.landing = { "8999041": "2000-01-01", "8999042": "2001-02-02" };
    installNhl(world);
    await night(t);
    expect((await holderOf(t, "nhlPlayerId", "8999041"))?.teamYears).toEqual([{ teamId: first, fromYear: S, toYear: S }]);
    expect((await holderOf(t, "nhlPlayerId", "8999042"))?.teamYears).toEqual([{ teamId: second, fromYear: S, toYear: S }]);
    expect(await playersNamed(t, "Tarn Wickersham")).toHaveLength(1);
    expect(await playersNamed(t, "Odell Fairweather")).toHaveLength(1);
    const r = (await state(t)).nhlRosters.lastRun;
    expect(r?.outcome).toBe("ok");
    expect(r?.detail?.counts.teamsWaiting).toBe(0);
  });

  test("one NHL team id on two era rows: the stint year picks the row", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const [oldEra, newEra] = await t.run(async (ctx) => {
      const era = (name: string, from: number, to?: number) =>
        ctx.db.insert("teams", {
          name,
          nameNormalized: normalizeTeamName(name),
          sportId: w.sportId,
          leagueId: w.leagueId,
          yearsActive: { from, ...(to !== undefined ? { to } : {}) },
          externalIds: { nhlTeamId: "93" },
          lastUpdated: LAST_UPDATED,
        });
      return [await era("Old Mill Rams", 2013, 2025), await era("Mill City Rams", 2026)];
    });
    const world = emptyWorld();
    world.files[2027] = [{ id: "8999031", name: "Brisk Haverley", team: "93" }];
    world.landing = { "8999031": "2002-02-02" };
    world.franchiseTeams = [{ franchise: "83", team: "93", first: 2013 }];
    world.coachRecords = [{ coach: "931", name: "Maren Dovecote", franchise: "83" }];
    world.coachList = [{ id: "931", name: "Maren Dovecote" }];
    installNhl(world);
    await night(t);
    // The file's label is 2027, the stint year 2026: the 2026 era row.
    expect((await holderOf(t, "nhlPlayerId", "8999031"))?.teamYears).toEqual([{ teamId: newEra, fromYear: 2026, toYear: 2026 }]);
    expect((await holderOf(t, "nhlCoachId", "931"))?.teamYears).toEqual([
      { teamId: newEra, fromYear: 2026, toYear: 2026, role: "manager" },
    ]);
    expect(oldEra).not.toBe(newEra);
    expect((await state(t)).nhlRosters.lastRun?.detail?.counts.teamsWaiting).toBe(0);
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
          leagueId: w.leagueId,
          yearsActive: { from: 2010 },
          externalIds: { nhlTeamId: "93" },
          lastUpdated: LAST_UPDATED,
        });
      }
    });
    const world = emptyWorld();
    world.files[2027] = [{ id: "8999032", name: "Cobb Fenwick", team: "93" }];
    world.landing = { "8999032": "2002-02-02" };
    installNhl(world);
    await night(t);
    expect(await holderOf(t, "nhlPlayerId", "8999032")).toBeNull();
    const r = (await state(t)).nhlRosters.lastRun;
    expect(r?.detail?.counts.teamsWaiting).toBe(1);
    expect(r?.detail?.failures.join(" ")).toContain("93");
  });

  test("a franchise with no team id for the season waits: its coach is not written and the franchise is listed", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.franchiseTeams = [{ franchise: "81", team: "91" }];
    installNhl(world);
    await night(t);
    expect(await holderOf(t, "nhlCoachId", "902")).toBeNull();
    expect((await holderOf(t, "nhlCoachId", "901"))?.name).toBe("Rowena Thistledown");
    const r = (await state(t)).nhlCoaches.lastRun;
    expect(r?.outcome).toBe("ok");
    expect(r?.detail?.counts.teamsWaiting).toBe(1);
    expect(r?.detail?.failures.join(" ")).toContain("franchise(s) 82");
  });
});

describe("hockeySync: the draft (D6)", () => {
  const pick = (over: Partial<DraftPick> = {}): DraftPick => ({
    id: 8999101,
    name: "Alder Quill",
    birth: "2008-01-02",
    ...over,
  });

  test("a draftee is created with his date and no stint; a pick with no id is skipped; the rest of the list still goes through", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = emptyWorld();
    world.draft = [pick(), pick({ id: null, name: "Forfeited Pick" }), pick({ id: 8999102, name: "Wren Calloway", birth: null, pick: 3 })];
    installNhl(world);
    await night(t);
    const alder = await holderOf(t, "nhlPlayerId", "8999101");
    expect(alder).toMatchObject({ name: "Alder Quill", birthDate: "2008-01-02" });
    expect(alder?.teamYears ?? []).toEqual([]);
    expect((await holderOf(t, "nhlPlayerId", "8999102"))?.name).toBe("Wren Calloway");
    expect(await playersNamed(t, "Forfeited Pick")).toHaveLength(0);
    const r = (await state(t)).nhlDraft.lastRun;
    expect(r?.outcome).toBe("ok");
    expect(r?.counts.created).toBe(2);
    expect(r?.detail?.failures.join(" ")).toContain("1 pick has no NHL id yet");
  });

  test("an empty list is valid: one fetch, no write, no error", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = emptyWorld();
    installNhl(world);
    await night(t);
    const r = (await state(t)).nhlDraft.lastRun;
    expect(r?.outcome).toBe("ok");
    expect(r?.counts).toMatchObject({ fetched: 1, created: 0, failedFetches: 0 });
  });

  test("a name the loader would refuse is held, and counted", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = emptyWorld();
    world.draft = [pick(), pick({ id: 8999103, name: `Overlong ${"Name".repeat(80)}` })];
    installNhl(world);
    await night(t);
    expect((await holderOf(t, "nhlPlayerId", "8999101"))?.name).toBe("Alder Quill");
    expect(await holderOf(t, "nhlPlayerId", "8999103")).toBeNull();
    const r = (await state(t)).nhlDraft.lastRun;
    expect(r?.counts.created).toBe(1);
    expect(r?.detail?.counts.held).toBeGreaterThanOrEqual(1);
  });

  test("a same-name veteran with a major-league stint makes the draftee a question, never an adopt", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const vet = await seedPlayer(t, w.sportId, "Alder Quill", {
      birthYear: 2008,
      teamYears: [{ teamId: w.foxes, fromYear: 2018, toYear: 2020 }],
    });
    const world = emptyWorld();
    world.draft = [pick()];
    installNhl(world);
    await night(t);
    expect(await holderOf(t, "nhlPlayerId", "8999101")).toBeNull();
    expect(await playersNamed(t, "Alder Quill")).toHaveLength(1);
    const asked = (await questions(t)).filter((r) => r.targetId === vet);
    expect(asked).toEqual([
      expect.objectContaining({ kind: "playerIdentity", syncSource: "nhl", source: "draft", sourceId: { slot: "nhlPlayerId", value: "8999101" } }),
    ]);
    // Asked once: the open question holds him back the next night.
    await night(t);
    expect((await questions(t)).filter((r) => r.targetId === vet)).toHaveLength(1);
    expect(await playersNamed(t, "Alder Quill")).toHaveLength(1);
  });

  test("a draftee NB already holds is not sent again: the second night writes 0", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = emptyWorld();
    world.draft = [pick()];
    installNhl(world);
    await night(t);
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    expect((await state(t)).nhlDraft.lastRun?.counts.created).toBe(0);
  });

  test("one person in the roster and the draft on the same night is one player, with his stint", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = emptyWorld();
    world.files[2027] = [{ id: "8999101", name: "Alder Quill", team: "91" }];
    world.landing = { "8999101": "2008-01-02" };
    world.draft = [pick()];
    installNhl(world);
    await night(t, { dryRun: true });
    const dry = await state(t);
    // The plan counts him once, in the roster pass.
    expect(dry.nhlRosters.lastRun?.counts.created).toBe(1);
    expect(dry.nhlDraft.lastRun?.counts.created).toBe(0);
    await night(t);
    expect(await playersNamed(t, "Alder Quill")).toHaveLength(1);
    expect((await holderOf(t, "nhlPlayerId", "8999101"))?.teamYears).toEqual([{ teamId: w.foxes, fromYear: S, toYear: S }]);
    const real = await state(t);
    expect(real.nhlRosters.lastRun?.counts.created).toBe(1);
    expect(real.nhlDraft.lastRun?.counts.created).toBe(0);
  });
});

describe("hockeySync: head coaches", () => {
  test("a mid-season coaching change gives both coaches the season", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    world.coachRecords = [
      { coach: "901", name: "Rowena Thistledown", franchise: "81" },
      { coach: "903", name: "Hollis Tamberlane", franchise: "81" },
    ];
    world.coachList = [
      { id: "901", name: "Rowena Thistledown" },
      { id: "903", name: "Hollis Tamberlane" },
    ];
    installNhl(world);
    await night(t);
    const first = await holderOf(t, "nhlCoachId", "901");
    const second = await holderOf(t, "nhlCoachId", "903");
    expect(first?.teamYears).toEqual([{ teamId: w.foxes, fromYear: S, toYear: S, role: "manager" }]);
    expect(second?.teamYears).toEqual([{ teamId: w.foxes, fromYear: S, toYear: S, role: "manager" }]);
    expect(first?._id).not.toBe(second?._id);
    expect((await state(t)).nhlCoaches.lastRun?.counts.created).toBe(2);
  });

  test("a coach who also played, already held by his player id, is that one player with both roles and both ids", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const played = { teamId: w.wrens, fromYear: 1995, toYear: 2002 };
    const id = await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      slot: ["nhlPlayerId", "8999201"],
      birthDate: "1970-05-05",
      teamYears: [played],
    });
    const world = standardWorld();
    world.files[2027] = [];
    world.draft = [];
    world.coachRecords = [{ coach: "901", player: "8999201", name: "Rowena Thistledown", franchise: "81" }];
    installNhl(world);
    await night(t);
    expect(await playersNamed(t, "Rowena Thistledown")).toHaveLength(1);
    const row = await t.run((ctx) => ctx.db.get(id));
    expect(row?.teamYears).toEqual(
      expect.arrayContaining([played, { teamId: w.foxes, fromYear: S, toYear: S, role: "manager" }]),
    );
    expect(row?.teamYears).toHaveLength(2);
    expect((await holderOf(t, "nhlCoachId", "901"))?._id).toBe(id);
    expect((await state(t)).nhlCoaches.lastRun?.counts.raised).toBe(0);
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
  });

  test("a coach who also played and is on tonight's roster, new to NB, becomes one person", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = emptyWorld();
    world.files[2027] = [{ id: "8999201", name: "Rowena Thistledown", team: "92" }];
    world.landing = { "8999201": "1990-05-05" };
    world.franchiseTeams = [{ franchise: "81", team: "91" }];
    world.coachRecords = [{ coach: "901", player: "8999201", name: "Rowena Thistledown", franchise: "81" }];
    world.coachList = [{ id: "901", name: "Rowena Thistledown", birth: "1990-05-05", player: "8999201" }];
    installNhl(world);
    await night(t);
    expect(await playersNamed(t, "Rowena Thistledown")).toHaveLength(1);
    const row = await holderOf(t, "nhlPlayerId", "8999201");
    expect((await holderOf(t, "nhlCoachId", "901"))?._id).toBe(row?._id);
    expect(row?.teamYears).toEqual(
      expect.arrayContaining([
        { teamId: w.wrens, fromYear: S, toYear: S },
        { teamId: w.foxes, fromYear: S, toYear: S, role: "manager" },
      ]),
    );
    expect((await questions(t)).length).toBe(0);
  });

  test("a coach whose player id's holder has another name is a question on that holder, nothing linked", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const holder = await seedPlayer(t, w.sportId, "Tobias Fennimore", { slot: ["nhlPlayerId", "8999201"], birthDate: "1970-05-05" });
    const world = standardWorld();
    world.files[2027] = [];
    world.draft = [];
    world.coachRecords = [{ coach: "901", player: "8999201", name: "Rowena Thistledown", franchise: "81" }];
    installNhl(world);
    await night(t);
    expect(await holderOf(t, "nhlCoachId", "901")).toBeNull();
    expect(await playersNamed(t, "Rowena Thistledown")).toHaveLength(0);
    const asked = (await questions(t)).filter((r) => r.targetId === holder);
    expect(asked).toEqual([
      expect.objectContaining({ kind: "playerIdentity", syncSource: "nhl", source: "manager", sourceId: { slot: "nhlCoachId", value: "901" } }),
    ]);
  });

  test("a coach named like an existing player is asked about once, never linked by name; approving links him", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const rowena = await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      teamYears: [{ teamId: w.wrens, fromYear: 2004, toYear: 2010 }],
    });
    installNhl(standardWorld());
    await night(t);
    expect(await holderOf(t, "nhlCoachId", "901")).toBeNull();
    const q = (await questions(t)).find((r) => r.kind === "playerIdentity" && r.targetId === rowena);
    expect(q).toMatchObject({
      syncSource: "nhl",
      source: "manager",
      sourceId: { slot: "nhlCoachId", value: "901" },
      rosterTeamId: w.foxes,
    });
    await night(t);
    expect((await questions(t)).filter((r) => r.kind === "playerIdentity" && r.targetId === rowena)).toHaveLength(1);
    expect(await playersNamed(t, "Rowena Thistledown")).toHaveLength(1);
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: q!._id, choice: rowena });
    expect(res.status).toBe("approved");
    expect((await holderOf(t, "nhlCoachId", "901"))?._id).toBe(rowena);
    expect((await t.run(async (ctx) => ctx.db.get(rowena)))?.teamYears).toContainEqual({
      teamId: w.foxes,
      fromYear: S,
      toYear: S,
      role: "manager",
    });
    const before = await snapshot(t);
    await night(t);
    expect((await snapshot(t)).players).toEqual(before.players);
  });

  test("a coach's season extends his manager stint on the same team", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      slot: ["nhlCoachId", "901"],
      teamYears: [{ teamId: w.foxes, fromYear: 2023, toYear: S - 1, role: "manager" }],
    });
    installNhl(standardWorld());
    await night(t);
    expect((await t.run((ctx) => ctx.db.get(id)))?.teamYears).toEqual([
      { teamId: w.foxes, fromYear: 2023, toYear: S, role: "manager" },
    ]);
  });
});

describe("hockeySync: the sweep", () => {
  test("a question the data has since answered is cleared, only the NHL's own, and counted", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const a = await seedPlayer(t, w.sportId, "Quill Ferrent");
    const other = await seedPlayer(t, w.sportId, "Orin Ferrent", { slot: ["nhlPlayerId", "8999301"] });
    const stale = (syncSource: "nhl" | "hoopr", slot: PlayerSourceSlot, value: string) =>
      t.run(async (ctx) =>
        ctx.db.insert("mlbSyncSuggestions", {
          kind: "playerIdentity",
          targetId: a,
          season: S,
          syncSource,
          reason: "nameTie",
          sourceId: { slot, value },
          mlbName: "Quill Ferrent",
          otherPlayerIds: [],
          updatedAt: Date.now(),
        }),
      );
    // Another player holds the id the question asks to link: it is stale.
    await stale("nhl", "nhlPlayerId", "8999301");
    // Another source's stale question is not the NHL night's to judge.
    await t.run(async (ctx) => linkPlayerSourceId(ctx, other, "espnNbaAthleteId", "9100001"));
    await stale("hoopr", "espnNbaAthleteId", "9100001");
    installNhl(standardWorld());
    await night(t);
    const left = await questions(t);
    expect(left.map((r) => r.syncSource)).toEqual(["hoopr"]);
    expect((await state(t)).nhlRosters.lastRun?.counts.cleared).toBe(1);
  });

  test("a dry run clears nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const a = await seedPlayer(t, w.sportId, "Quill Ferrent");
    await seedPlayer(t, w.sportId, "Orin Ferrent", { slot: ["nhlPlayerId", "8999301"] });
    await t.run(async (ctx) =>
      ctx.db.insert("mlbSyncSuggestions", {
        kind: "playerIdentity",
        targetId: a,
        season: S,
        syncSource: "nhl",
        reason: "nameTie",
        sourceId: { slot: "nhlPlayerId", value: "8999301" },
        mlbName: "Quill Ferrent",
        otherPlayerIds: [],
        updatedAt: Date.now(),
      }),
    );
    installNhl(standardWorld());
    await night(t, { dryRun: true });
    expect(await questions(t)).toHaveLength(1);
  });
});

describe("hockeySync: the apply is held to its plan", () => {
  test("a night whose plan passes a safety threshold writes nothing until it is overridden", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const real = { ...DEFAULT_SAFETY_THRESHOLDS };
    Object.assign(DEFAULT_SAFETY_THRESHOLDS, { playersCreated: 2 });
    try {
      installNhl(standardWorld());
      const before = await snapshot(t);
      await night(t);
      expect(await snapshot(t)).toEqual(before);
      const s = await state(t);
      expect(s.nhlRosters.lastRun?.outcome).toBe("failed");
      expect(s.nhlRosters.lastRun?.error).toContain("Safety stop");
      expect(s.nhlCoaches.lastRun?.outcome).toBe("failed");
      expect(s.nhlDraft.lastRun?.outcome).toBe("failed");
      // Overridden: the same night is applied.
      await night(t, { override: true });
      expect((await state(t)).nhlRosters.lastRun?.outcome).toBe("ok");
      expect((await holderOf(t, "nhlPlayerId", "8999001"))?.name).toBe("Corwin Ashbell");
    } finally {
      Object.assign(DEFAULT_SAFETY_THRESHOLDS, real);
    }
  });

  test("a plan that would raise more questions than the limit writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedPlayer(t, w.sportId, "Rowena Thistledown", { teamYears: [{ teamId: w.wrens, fromYear: 2004, toYear: 2010 }] });
    await seedPlayer(t, w.sportId, "Aldous Wrenfield", { teamYears: [{ teamId: w.wrens, fromYear: 2004, toYear: 2010 }] });
    const real = { ...DEFAULT_SAFETY_THRESHOLDS };
    Object.assign(DEFAULT_SAFETY_THRESHOLDS, { suggestionsRaised: 1 });
    try {
      installNhl(standardWorld());
      const before = await snapshot(t);
      await night(t);
      expect(await snapshot(t)).toEqual(before);
      expect((await state(t)).nhlCoaches.lastRun?.error).toContain("suggestions raised");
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
      installNhl(standardWorld());
      const before = await snapshot(t);
      await night(t, { override: true });
      expect(await snapshot(t)).toEqual(before);
      expect(JSON.stringify(await state(t))).toContain("more than one step can carry");
    } finally {
      Object.assign(CARRY_CAPS, real);
    }
  });

  test("the safety stop's default limits are 1,500 new players and 300 questions", () => {
    expect(DEFAULT_SAFETY_THRESHOLDS.playersCreated).toBe(1500);
    expect(DEFAULT_SAFETY_THRESHOLDS.suggestionsRaised).toBe(300);
  });
});

describe("hockeySync: the lease", () => {
  test("a second run while one holds the lease is refused, and the run's end releases it", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNhl(standardWorld());
    const first = await t.action(internal.hockeySync.runNow, { dryRun: true });
    expect(first.started).toBe(true);
    const second = await t.action(internal.hockeySync.runNow, { dryRun: true });
    expect(second).toEqual({ started: false, reason: "Another hockey sync run holds the lease." });
    await settle(t);
    expect((await t.action(internal.hockeySync.runNow, { dryRun: true })).started).toBe(true);
    await settle(t);
    const s = await state(t);
    expect(s.nhlRosters.leaseHeldUntil).toBeUndefined();
  });

  test("a lease another run holds also refuses the cron entry, and a chain that lost its lease stops without writing", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNhl(standardWorld());
    await t.mutation(internal.hockeySyncWrites.takeLease, { runId: "other-run", now: Date.now() });
    expect(await t.action(internal.hockeySync.nightly, {})).toEqual({
      started: false,
      reason: "Another hockey sync run holds the lease.",
    });
    // A step of a run that is not the holder does nothing and schedules nothing.
    const before = await snapshot(t);
    await t.action(internal.hockeySync.step, {
      run: { runId: "stale-run", startedAt: Date.now(), dryRun: false, override: false },
      step: { kind: "rosters" },
      carry: { phase: "apply", planned: [], counts: {}, failures: [] },
    });
    await settle(t);
    expect(await snapshot(t)).toEqual(before);
    expect((await state(t)).nhlRosters.leaseHeldUntil).toBeGreaterThan(Date.now());
  });

  test("an expired lease is taken over", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNhl(standardWorld());
    await t.mutation(internal.hockeySyncWrites.takeLease, { runId: "old-run", now: Date.now() - 3 * 60 * 60 * 1000 });
    expect((await night(t, { dryRun: true })).started).toBe(true);
    expect((await state(t)).nhlRosters.lastRun?.outcome).toBe("ok");
  });
});

// ---------------------------------------------------------------------------
// NEO-817: a person whose NHL id changed takes the newest id. The NHL gives a
// player or a coach a second id; NB's row holds the old one. The nightly takes
// the new id when the rule's every condition holds (`lib/newestId.ts`) and asks
// as before otherwise. Every person and id here is invented. The player slot
// (`nhlPlayerId`) and the coach slot (`nhlCoachId`) are separate id spaces, each
// holding one value, and each is checked against its own list only.
// ---------------------------------------------------------------------------

describe("hockeySync: the newest id (NEO-817)", () => {
  type Years = NonNullable<Parameters<typeof seedPlayer>[2]["teamYears"]>;
  type Seeded = Awaited<ReturnType<typeof seedWorld>>;
  type NightPass = "nhlRosters" | "nhlDraft" | "nhlCoaches";
  const identities = async (t: T) => (await questions(t)).filter((r) => r.kind === "playerIdentity");
  const getPlayer = (t: T, id: Id<"players">) => t.run((ctx) => ctx.db.get(id));
  const idsOf = (t: T, id: Id<"players">) => t.run((ctx) => sourceIdsOfPlayer(ctx, id));
  const setYears = (t: T, id: Id<"players">, teamYears: Years) =>
    t.run((ctx) => ctx.db.patch(id, { teamYears: teamYears as Doc<"players">["teamYears"] }));
  const swaps = async (t: T, pass: NightPass) => ({
    apply: (await state(t))[pass].lastRun?.detail?.counts.idsSwapped ?? 0,
    plan: (await state(t))[pass].lastRun?.detail?.planCounts?.idsSwapped ?? 0,
  });
  const askedIds = async (t: T, slot: PlayerSourceSlot) =>
    (await identities(t))
      .map((r) => (r.kind === "playerIdentity" && r.sourceId?.slot === slot ? r.sourceId.value : undefined))
      .filter((v): v is string => v !== undefined)
      .sort();

  // The roster player: the Foxes (team 91), label 2027, stint year 2026.
  const P_OLD = "8999501";
  const P_NEW = "8999502";
  const P_NAME = "Lysander Pembrook";
  const P_BORN = "1999-06-07";
  const rosterRow = (id: string = P_NEW): RosterRow => ({ id, name: P_NAME, team: "91" });
  /** Filler people for the Foxes: enough of them to push one id into a later write chunk (25 rows a call). */
  const fillers = (): RosterRow[] =>
    Array.from({ length: 30 }, (_, i) => ({
      id: String(8999600 + i),
      name: `Filler ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`,
      team: "91",
    }));
  const rosterWorld = (rows: RosterRow[] = [rosterRow()]): World => {
    const w = emptyWorld();
    w.files[2027] = rows;
    w.landing = Object.fromEntries(rows.map((r) => [r.id, P_BORN]));
    for (const f of fillers()) w.landing[f.id] = "2000-01-01";
    return w;
  };
  async function seedHeld(t: T, years: (w: Seeded) => Years, extra: { birthYear?: number } = {}) {
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, P_NAME, {
      slot: ["nhlPlayerId", P_OLD],
      birthDate: P_BORN,
      birthYear: extra.birthYear ?? 1999,
      teamYears: years(w),
    });
    await t.run((ctx) => ctx.db.patch(id, { aliases: ["Lys Pembrook"] }));
    return { w, id };
  }
  const foxesThrough2026 = (w: Seeded): Years => [{ teamId: w.foxes, fromYear: 2025, toYear: 2026 }];
  const foxesUntil2024 = (w: Seeded): Years => [{ teamId: w.foxes, fromYear: 2023, toYear: 2024 }];

  // The coach: the Foxes' franchise 81, stint year 2026.
  const C_OLD = "931";
  const C_NEW = "932";
  const C_NAME = "Thaddeus Ironwell";
  const coachRecord = (id: string = C_NEW, extra: { player?: string | null } = {}): CoachRecord => ({
    coach: id,
    name: C_NAME,
    franchise: "81",
    ...extra,
  });
  /** Thirty filler coaches with consecutive ids from `first` (coaches are written in id order, 25 a call). */
  const coachFillers = (first = 940): CoachRecord[] =>
    Array.from({ length: 30 }, (_, i) => ({
      coach: String(first + i),
      name: `Coachfill ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`,
      franchise: "81",
    }));
  /** Which write chunk (25 a call, id order) a coach id lands in. */
  const coachChunkOf = (records: CoachRecord[], id: string): number =>
    Math.floor(
      records
        .map((r) => r.coach)
        .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
        .indexOf(id) / 25,
    );
  const coachWorld = (records: CoachRecord[] = [coachRecord()]): World => {
    const w = emptyWorld();
    w.franchiseTeams = [{ franchise: "81", team: "91" }];
    w.coachRecords = records;
    w.coachList = records.map((r) => ({ id: r.coach, name: r.name, player: r.player ?? null }));
    return w;
  };
  async function seedCoach(t: T, years: (w: Seeded) => Years, extra: { playerSlot?: string } = {}) {
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, C_NAME, {
      slots: [["nhlCoachId", C_OLD], ...(extra.playerSlot ? ([["nhlPlayerId", extra.playerSlot]] as Array<[PlayerSourceSlot, string]>) : [])],
      birthYear: 1971,
      teamYears: years(w),
    });
    await t.run((ctx) => ctx.db.patch(id, { aliases: ["Thad Ironwell"] }));
    return { w, id };
  }
  const managerFrom2022 = (w: Seeded): Years => [{ teamId: w.foxes, fromYear: 2022, role: "manager" }];
  const managerUntil2019 = (w: Seeded): Years => [{ teamId: w.foxes, fromYear: 2018, toYear: 2019, role: "manager" }];

  describe("a roster player", () => {
    test("with a question already open: takes the new id, the question is gone after one night, nothing else on him changes", async () => {
      const t = convexTest(schema, modules);
      // No stint covers 2026: the rule does not apply and the question is raised, as before.
      const { w, id } = await seedHeld(t, foxesUntil2024);
      installNhl(rosterWorld());
      await night(t);
      const open = (await identities(t)).filter((r) => r.targetId === id);
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ syncSource: "nhl", sourceId: { slot: "nhlPlayerId", value: P_NEW } });
      expect((await idsOf(t, id)).nhlPlayerId).toBe(P_OLD);

      // His career now shows the playing stint on the Foxes; the question is still open.
      await setYears(t, id, foxesThrough2026(w));
      const before = (await getPlayer(t, id))!;
      const count = (await t.run((ctx) => ctx.db.query("players").collect())).length;
      installNhl(rosterWorld());
      await night(t);

      expect((await idsOf(t, id)).nhlPlayerId).toBe(P_NEW);
      expect(await holderOf(t, "nhlPlayerId", P_OLD)).toBeNull();
      expect((await holderOf(t, "nhlPlayerId", P_NEW))?._id).toBe(id);
      expect(await identities(t)).toEqual([]);
      const { lastUpdated: _a, ...was } = before;
      const { lastUpdated: _b, ...now } = (await getPlayer(t, id))!;
      expect(now).toEqual(was);
      expect((await t.run((ctx) => ctx.db.query("players").collect())).length).toBe(count);
      // One swap, counted by the apply and by the plan before it; the sweep cleared the question.
      expect(await swaps(t, "nhlRosters")).toEqual({ apply: 1, plan: 1 });
      expect((await state(t)).nhlRosters.lastRun?.counts.cleared).toBe(1);
    });

    test("a second night writes nothing, asks nothing and counts no swap", async () => {
      const t = convexTest(schema, modules);
      await seedHeld(t, foxesThrough2026);
      installNhl(rosterWorld());
      await night(t);
      expect(await swaps(t, "nhlRosters")).toEqual({ apply: 1, plan: 1 });
      const before = await snapshot(t);
      installNhl(rosterWorld());
      await night(t);
      expect(await snapshot(t)).toEqual(before);
      expect(await identities(t)).toEqual([]);
      expect(await swaps(t, "nhlRosters")).toEqual({ apply: 0, plan: 0 });
    });

    test("a dry run writes nothing and counts the swap it would make (a dry run's counts are its plan's)", async () => {
      const t = convexTest(schema, modules);
      await seedHeld(t, foxesThrough2026);
      installNhl(rosterWorld());
      const before = await snapshot(t);
      await night(t, { dryRun: true });
      expect(await snapshot(t)).toEqual(before);
      expect((await swaps(t, "nhlRosters")).apply).toBe(1);
    });

    test("an undated stint on the team counts as covering the season", async () => {
      const t = convexTest(schema, modules);
      const { id } = await seedHeld(t, (w) => [{ teamId: w.foxes }]);
      installNhl(rosterWorld());
      await night(t);
      expect((await idsOf(t, id)).nhlPlayerId).toBe(P_NEW);
      expect(await swaps(t, "nhlRosters")).toEqual({ apply: 1, plan: 1 });
    });

    test("swaps count toward the safety stop: a plan over the suggestions limit writes nothing", async () => {
      const t = convexTest(schema, modules);
      const { w } = await seedHeld(t, foxesThrough2026);
      const second = await seedPlayer(t, w.sportId, "Ottoline Brackenfield", {
        slot: ["nhlPlayerId", "8999511"],
        birthDate: "1998-02-02",
        birthYear: 1998,
        teamYears: foxesThrough2026(w),
      });
      const world = rosterWorld([rosterRow(), { id: "8999512", name: "Ottoline Brackenfield", team: "91" }]);
      world.landing["8999512"] = "1998-02-02";
      const real = { ...DEFAULT_SAFETY_THRESHOLDS };
      Object.assign(DEFAULT_SAFETY_THRESHOLDS, { suggestionsRaised: 1 });
      try {
        installNhl(world);
        const before = await snapshot(t);
        await night(t);
        // Two swaps and no suggestion: over the limit of 1 only because the swaps count with them.
        expect(await snapshot(t)).toEqual(before);
        const s = await state(t);
        expect(s.nhlRosters.lastRun?.error).toContain("suggestions raised");
        expect(s.nhlRosters.lastRun?.error).toContain("ids swapped");
        expect((await idsOf(t, second)).nhlPlayerId).toBe("8999511");
        // Overridden: the same night is applied, both swapped.
        installNhl(world);
        await night(t, { override: true });
        expect((await idsOf(t, second)).nhlPlayerId).toBe("8999512");
        expect((await state(t)).nhlRosters.lastRun?.detail?.counts.idsSwapped).toBe(2);
      } finally {
        Object.assign(DEFAULT_SAFETY_THRESHOLDS, real);
      }
    });
  });

  describe("a roster person it does not swap: asks as before", () => {
    type Case = {
      title: string;
      years?: (w: Seeded) => Years;
      rows?: RosterRow[];
      birthYear?: number;
      /** The new id's page says this birth date (default: his own). */
      born?: string;
      /** Edits the stubbed NHL before the night. */
      world?: (w: World) => void;
      extra?: (t: T, w: Seeded, id: Id<"players">) => Promise<unknown>;
      /** The player ids the night asks about, as before (the open questions in the NHL player slot). */
      asks: string[];
    };
    /** His alias on the club's roster: another normalised name, so no tie with his own. */
    const aliasRow = (id: string): RosterRow => ({ id, name: "Lys Pembrook", team: "91" });
    const cases: Case[] = [
      {
        title: "the old id is on the club the same night (same chunk)",
        rows: [rosterRow(P_NEW), rosterRow(P_OLD)],
        asks: [P_NEW],
      },
      {
        title: "the old id is on the club the same night (the new id first, the old one in a later write chunk)",
        rows: [rosterRow(P_NEW), ...fillers(), rosterRow(P_OLD)],
        asks: [P_NEW],
      },
      {
        title: "the old id is on the club the same night (the old id first, the new one in a later write chunk)",
        rows: [rosterRow(P_OLD), ...fillers(), rosterRow(P_NEW)],
        asks: [P_NEW],
      },
      {
        // Another name from the new id's, so the tie rule is not what holds the swap: only the club's whole list is.
        title: "the old id is on the club under his alias, in an earlier write chunk than the new id",
        rows: [aliasRow(P_OLD), ...fillers(), rosterRow(P_NEW)],
        asks: [P_NEW],
      },
      {
        title: "the old id is on the club under his alias, in a later write chunk than the new id",
        rows: [rosterRow(P_NEW), ...fillers(), aliasRow(P_OLD)],
        asks: [P_NEW],
      },
      {
        // The unusable-name filter drops the old id's row before any write, but it is still on the club's list.
        title: "the old id is on the club under a name too long to write: still on the club, no swap",
        rows: [{ id: P_OLD, name: "Q".repeat(MAX_PLAYER_NAME_LENGTH + 1), team: "91" }, rosterRow(P_NEW)],
        asks: [P_NEW],
      },
      {
        // The unread-birth-date filter drops the old id's row (his page fails and NB holds no date), but he is still on the club's list.
        title: "the old id is on the club but his birth date was not read tonight: still on the club, no swap",
        rows: [aliasRow(P_OLD), rosterRow(P_NEW)],
        world: (w) => delete w.landing[P_OLD],
        extra: (t, _w, id) => t.run((ctx) => ctx.db.patch(id, { birthDate: undefined })),
        asks: [P_NEW],
      },
      {
        title: "his career has no stint on this club",
        years: (w) => [{ teamId: w.wrens, fromYear: 2025, toYear: 2026 }],
        asks: [P_NEW],
      },
      { title: "his stint ended before the season", years: foxesUntil2024, asks: [P_NEW] },
      {
        title: "his stint on this club is a manager stint, not a playing one",
        years: (w) => [{ teamId: w.foxes, fromYear: 2025, toYear: 2026, role: "manager" }],
        asks: [P_NEW],
      },
      // Names agree, birth years do not: the loader makes a new player with the incoming id and asks nothing.
      { title: "birth years conflict (nothing is asked: a new player takes the incoming id)", born: "1990-06-07", asks: [] },
      {
        title: "another player of his name exists",
        extra: async (t, w) => seedPlayer(t, w.sportId, P_NAME, { birthYear: 2003 }),
        asks: [P_NEW],
      },
    ];
    test.each(cases)("$title", async ({ years, rows, born, world: edit, extra, asks }) => {
      const t = convexTest(schema, modules);
      const { w, id } = await seedHeld(t, years ?? foxesThrough2026);
      if (extra) await extra(t, w, id);
      const world = rosterWorld(rows);
      if (born !== undefined) world.landing[P_NEW] = born;
      if (edit) edit(world);
      installNhl(world);
      await night(t);
      expect((await idsOf(t, id)).nhlPlayerId).toBe(P_OLD);
      expect((await holderOf(t, "nhlPlayerId", P_NEW))?._id).not.toBe(id);
      expect(await swaps(t, "nhlRosters")).toEqual({ apply: 0, plan: 0 });
      expect(await askedIds(t, "nhlPlayerId")).toEqual(asks);
    });
  });

  describe("two different ids with one name on the club", () => {
    test("a player on the roster twice under different ids, in different write chunks: neither is swapped in, on two nights", async () => {
      const t = convexTest(schema, modules);
      const { id } = await seedHeld(t, foxesThrough2026);
      for (let n = 0; n < 2; n++) {
        installNhl(rosterWorld([rosterRow("8999701"), ...fillers(), rosterRow("8999702")]));
        await night(t);
        expect((await idsOf(t, id)).nhlPlayerId).toBe(P_OLD);
        expect(await swaps(t, "nhlRosters")).toEqual({ apply: 0, plan: 0 });
        expect(await askedIds(t, "nhlPlayerId")).toEqual(["8999701", "8999702"]);
      }
    });

    test("one person listed twice under ONE id is not a tie", async () => {
      const t = convexTest(schema, modules);
      const { id } = await seedHeld(t, foxesThrough2026);
      installNhl(rosterWorld([rosterRow(), ...fillers(), rosterRow()]));
      await night(t);
      expect((await idsOf(t, id)).nhlPlayerId).toBe(P_NEW);
      expect(await swaps(t, "nhlRosters")).toEqual({ apply: 1, plan: 1 });
    });
  });

  test("a namesake too young at the season is not swapped onto: the loader's new player follows", async () => {
    const t = convexTest(schema, modules);
    const { id } = await seedHeld(t, foxesThrough2026, { birthYear: S - 14 });
    const young = `${S - 14}-06-07`;
    const world = rosterWorld();
    world.landing[P_NEW] = young;
    installNhl(world);
    await night(t);
    expect((await idsOf(t, id)).nhlPlayerId).toBe(P_OLD);
    expect(await swaps(t, "nhlRosters")).toEqual({ apply: 0, plan: 0 });
    // The loader's new player follows, created with the incoming id.
    const created = await holderOf(t, "nhlPlayerId", P_NEW);
    expect(created).not.toBeNull();
    expect(created?._id).not.toBe(id);
    // Control: the same row for a man born exactly 15 years before the season swaps.
    const t2 = convexTest(schema, modules);
    const control = await seedHeld(t2, foxesThrough2026, { birthYear: S - 15 });
    const world2 = rosterWorld();
    world2.landing[P_NEW] = `${S - 15}-06-07`;
    installNhl(world2);
    await night(t2);
    expect((await idsOf(t2, control.id)).nhlPlayerId).toBe(P_NEW);
  });

  describe("the draft and the history runs never swap", () => {
    test("a draft pick whose name a held player carries under another id: the id stays, a question is asked", async () => {
      const t = convexTest(schema, modules);
      const { id } = await seedHeld(t, foxesThrough2026);
      const world = emptyWorld();
      world.draft = [{ id: Number(P_NEW), name: P_NAME, birth: P_BORN, year: S, pick: 1 }];
      installNhl(world);
      await night(t);
      expect((await idsOf(t, id)).nhlPlayerId).toBe(P_OLD);
      expect(await swaps(t, "nhlDraft")).toEqual({ apply: 0, plan: 0 });
      expect((await identities(t)).some((r) => r.targetId === id && r.sourceId?.value === P_NEW)).toBe(true);
    });

    test("the draft writer takes no list: a call that carries one is refused", async () => {
      const t = convexTest(schema, modules);
      await seedHeld(t, foxesThrough2026);
      await expect(
        t.mutation(internal.hockeySyncWrites.applyDraft, {
          plan: false,
          season: S,
          loadStartedAt: Date.now(),
          rows: [{ nhlPlayerId: P_NEW, fullName: P_NAME, birthDate: P_BORN }],
          fetchedIds: [P_NEW],
        } as never),
      ).rejects.toThrow();
    });
  });

  describe("the writers' own lists", () => {
    const rosterCall = (t: T, w: Seeded, lists?: { fetchedIds: string[]; tiedIds?: string[] }) =>
      t.mutation(internal.hockeySyncWrites.applyRoster, {
        plan: false,
        season: S,
        teamId: w.foxes,
        teamCode: "91",
        loadStartedAt: Date.now(),
        rows: [{ nhlPlayerId: P_NEW, fullName: P_NAME, birthDate: P_BORN }],
        ...(lists ?? {}),
      });

    test("a call with no list never swaps; the same call with the club's list does", async () => {
      const t = convexTest(schema, modules);
      const { w, id } = await seedHeld(t, foxesThrough2026);
      const none = await rosterCall(t, w);
      expect(none.counts.idsSwapped).toBeUndefined();
      expect((await idsOf(t, id)).nhlPlayerId).toBe(P_OLD);
      const some = await rosterCall(t, w, { fetchedIds: [P_NEW] });
      expect(some.counts.idsSwapped).toBe(1);
      expect((await idsOf(t, id)).nhlPlayerId).toBe(P_NEW);
    });

    test("a tied id on the list is never swapped in, even when it is in this call alone", async () => {
      const t = convexTest(schema, modules);
      const { w, id } = await seedHeld(t, foxesThrough2026);
      const out = await rosterCall(t, w, { fetchedIds: [P_NEW, "8999799"], tiedIds: [P_NEW, "8999799"] });
      expect(out.counts.idsSwapped).toBeUndefined();
      expect((await idsOf(t, id)).nhlPlayerId).toBe(P_OLD);
    });

    const coachCall = (t: T, w: Seeded, fetchedIds?: string[]) =>
      t.mutation(internal.hockeySyncWrites.applyCoaches, {
        plan: false,
        season: S,
        teamId: w.foxes,
        teamCode: "91",
        loadStartedAt: Date.now(),
        entries: [{ coachId: C_NEW, name: C_NAME }],
        ...(fetchedIds !== undefined ? { fetchedIds } : {}),
      });

    test("a coach call with no list never swaps; the same call with the club's list does", async () => {
      const t = convexTest(schema, modules);
      const { w, id } = await seedCoach(t, managerFrom2022);
      const none = await coachCall(t, w);
      expect(none.counts.idsSwapped).toBeUndefined();
      expect((await idsOf(t, id)).nhlCoachId).toBe(C_OLD);
      const some = await coachCall(t, w, [C_NEW]);
      expect(some.counts.idsSwapped).toBe(1);
      expect((await idsOf(t, id)).nhlCoachId).toBe(C_NEW);
    });
  });

  describe("a head coach", () => {
    test("with a question already open: takes the new id, the question is gone after one night, nothing else on him changes", async () => {
      const t = convexTest(schema, modules);
      // His manager stint ended in 2019: the rule does not apply and the question is raised, as before.
      const { w, id } = await seedCoach(t, managerUntil2019);
      installNhl(coachWorld());
      await night(t);
      const open = (await identities(t)).filter((r) => r.targetId === id);
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ syncSource: "nhl", sourceId: { slot: "nhlCoachId", value: C_NEW } });
      expect((await idsOf(t, id)).nhlCoachId).toBe(C_OLD);

      // He has been the Foxes' manager since 2022 with no end: the question is still open.
      await setYears(t, id, managerFrom2022(w));
      const before = (await getPlayer(t, id))!;
      const count = (await t.run((ctx) => ctx.db.query("players").collect())).length;
      installNhl(coachWorld());
      await night(t);

      expect((await idsOf(t, id)).nhlCoachId).toBe(C_NEW);
      expect(await holderOf(t, "nhlCoachId", C_OLD)).toBeNull();
      expect(await identities(t)).toEqual([]);
      const { lastUpdated: _a, ...was } = before;
      const { lastUpdated: _b, ...now } = (await getPlayer(t, id))!;
      expect(now).toEqual(was);
      expect((await t.run((ctx) => ctx.db.query("players").collect())).length).toBe(count);
      expect(await swaps(t, "nhlCoaches")).toEqual({ apply: 1, plan: 1 });
      // The NHL's one sweep reports under the roster pass.
      expect((await state(t)).nhlRosters.lastRun?.counts.cleared).toBe(1);
    });

    test("a second night writes nothing, asks nothing and counts no swap", async () => {
      const t = convexTest(schema, modules);
      await seedCoach(t, managerFrom2022);
      installNhl(coachWorld());
      await night(t);
      const before = await snapshot(t);
      installNhl(coachWorld());
      await night(t);
      expect(await snapshot(t)).toEqual(before);
      expect(await identities(t)).toEqual([]);
      expect(await swaps(t, "nhlCoaches")).toEqual({ apply: 0, plan: 0 });
    });

    test("a dry run writes nothing and counts the swap it would make", async () => {
      const t = convexTest(schema, modules);
      await seedCoach(t, managerFrom2022);
      installNhl(coachWorld());
      const before = await snapshot(t);
      await night(t, { dryRun: true });
      expect(await snapshot(t)).toEqual(before);
      expect((await swaps(t, "nhlCoaches")).apply).toBe(1);
    });

    test("his own player id on tonight's roster is no reason to hold the swap: each id is read against its own list", async () => {
      const t = convexTest(schema, modules);
      const { id } = await seedCoach(t, managerFrom2022, { playerSlot: "8999801" });
      const world = coachWorld([coachRecord(C_NEW, { player: "8999801" })]);
      world.files[2027] = [{ id: "8999801", name: C_NAME, team: "92" }];
      installNhl(world);
      await night(t);
      expect((await idsOf(t, id)).nhlCoachId).toBe(C_NEW);
      expect((await idsOf(t, id)).nhlPlayerId).toBe("8999801");
      expect(await swaps(t, "nhlCoaches")).toEqual({ apply: 1, plan: 1 });
      expect(await swaps(t, "nhlRosters")).toEqual({ apply: 0, plan: 0 });
    });

    describe("a coach it does not swap: asks as before", () => {
      type Case = {
        title: string;
        years?: (w: Seeded) => Years;
        records?: CoachRecord[];
        /** The birth date the coach list gives him. */
        born?: string;
        /** Two ids that must land in different write chunks. */
        apart?: [string, string];
        extra?: (t: T, w: Seeded) => Promise<unknown>;
        /** The coach ids the night asks about, as before (the open questions in the NHL coach slot). */
        asks: string[];
      };
      /** His alias on the club's coach list: another normalised name, so no tie with his own. */
      const aliasRecord = (id: string): CoachRecord => ({ ...coachRecord(id), name: "Thad Ironwell" });
      const cases: Case[] = [
        {
          title: "the old id is on the club's coach list the same night (same chunk)",
          records: [coachRecord(C_NEW), coachRecord(C_OLD)],
          asks: [C_NEW],
        },
        {
          // Coaches are written in id order: 931 first, then the fillers, then 990.
          title: "the old id is on the club's coach list the same night (the old id first, the new one in a later write chunk)",
          records: [coachRecord(C_OLD), ...coachFillers(), coachRecord("990")],
          apart: [C_OLD, "990"],
          asks: ["990"],
        },
        {
          // 899, then the fillers 900 to 929, then 931: the old id is the one in the later chunk.
          title: "the old id is on the club's coach list the same night (the new id first, the old one in a later write chunk)",
          records: [coachRecord("899"), ...coachFillers(900), coachRecord(C_OLD)],
          apart: ["899", C_OLD],
          asks: ["899"],
        },
        {
          // Another name from the new id's, so the tie rule is not what holds the swap: only the club's whole list is.
          title: "the old id is on the club's coach list under his alias, in an earlier write chunk than the new id",
          records: [aliasRecord(C_OLD), ...coachFillers(), coachRecord("990")],
          apart: [C_OLD, "990"],
          asks: ["990"],
        },
        {
          title: "the old id is on the club's coach list under his alias, in a later write chunk than the new id",
          records: [coachRecord("899"), ...coachFillers(900), aliasRecord(C_OLD)],
          apart: ["899", C_OLD],
          asks: ["899"],
        },
        {
          title: "his manager stint is on another club",
          years: (w) => [{ teamId: w.wrens, fromYear: 2022, role: "manager" }],
          asks: [C_NEW],
        },
        { title: "his manager stint ended before the season", years: managerUntil2019, asks: [C_NEW] },
        {
          title: "his stint on this club is a playing stint, not a manager one",
          years: (w) => [{ teamId: w.foxes, fromYear: 2022, toYear: 2026 }],
          asks: [C_NEW],
        },
        {
          // The coach list's birth date is read (his NB birth year is 1971).
          title: "birth years conflict",
          born: "1980-03-03",
          asks: [C_NEW],
        },
        {
          title: "another player of his name exists",
          extra: async (t, w) => seedPlayer(t, w.sportId, C_NAME, { birthYear: 1980 }),
          asks: [C_NEW],
        },
      ];
      test.each(cases)("$title", async ({ years, records, born, apart, extra, asks }) => {
        const t = convexTest(schema, modules);
        const { w, id } = await seedCoach(t, years ?? managerFrom2022);
        if (extra) await extra(t, w);
        const list = records ?? [coachRecord()];
        if (apart) expect(coachChunkOf(list, apart[0])).not.toBe(coachChunkOf(list, apart[1]));
        const world = coachWorld(list);
        if (born !== undefined && typeof world.coachList !== "number") {
          for (const c of world.coachList) c.birth = born;
        }
        installNhl(world);
        await night(t);
        expect((await idsOf(t, id)).nhlCoachId).toBe(C_OLD);
        expect(await swaps(t, "nhlCoaches")).toEqual({ apply: 0, plan: 0 });
        expect(await askedIds(t, "nhlCoachId")).toEqual(asks);
      });

      test("control: a birth year that agrees with his swaps", async () => {
        const t = convexTest(schema, modules);
        const { id } = await seedCoach(t, managerFrom2022);
        const world = coachWorld();
        if (typeof world.coachList !== "number") for (const c of world.coachList) c.birth = "1971-03-03";
        installNhl(world);
        await night(t);
        expect((await idsOf(t, id)).nhlCoachId).toBe(C_NEW);
        expect(await swaps(t, "nhlCoaches")).toEqual({ apply: 1, plan: 1 });
      });
    });

    test("a coach listed under two ids on one club: neither is swapped in, in different write chunks too", async () => {
      const t = convexTest(schema, modules);
      const { id } = await seedCoach(t, managerFrom2022);
      // Id order: 930, the fillers 940 to 969, then 990.
      const records = [coachRecord("930"), ...coachFillers(), coachRecord("990")];
      expect(coachChunkOf(records, "930")).not.toBe(coachChunkOf(records, "990"));
      installNhl(coachWorld(records));
      await night(t);
      expect((await idsOf(t, id)).nhlCoachId).toBe(C_OLD);
      expect(await swaps(t, "nhlCoaches")).toEqual({ apply: 0, plan: 0 });
      expect(await askedIds(t, "nhlCoachId")).toEqual(["930", "990"]);
    });

    test("a namesake too young at the season is not swapped onto", async () => {
      const t = convexTest(schema, modules);
      const w = await seedWorld(t);
      const id = await seedPlayer(t, w.sportId, C_NAME, {
        slot: ["nhlCoachId", C_OLD],
        birthYear: S - 14,
        teamYears: managerFrom2022(w),
      });
      installNhl(coachWorld());
      await night(t);
      expect((await idsOf(t, id)).nhlCoachId).toBe(C_OLD);
      expect(await swaps(t, "nhlCoaches")).toEqual({ apply: 0, plan: 0 });
    });

    describe("his player id (the bridge id) on the record", () => {
      const BRIDGE = "8999801";
      test("held by the same man: he swaps, and keeps both ids", async () => {
        const t = convexTest(schema, modules);
        const { id } = await seedCoach(t, managerFrom2022, { playerSlot: BRIDGE });
        installNhl(coachWorld([coachRecord(C_NEW, { player: BRIDGE })]));
        await night(t);
        expect((await idsOf(t, id)).nhlCoachId).toBe(C_NEW);
        expect((await idsOf(t, id)).nhlPlayerId).toBe(BRIDGE);
        expect(await swaps(t, "nhlCoaches")).toEqual({ apply: 1, plan: 1 });
        expect(await identities(t)).toEqual([]);
      });

      test("held by nobody: he swaps", async () => {
        const t = convexTest(schema, modules);
        const { id } = await seedCoach(t, managerFrom2022);
        installNhl(coachWorld([coachRecord(C_NEW, { player: BRIDGE })]));
        await night(t);
        expect((await idsOf(t, id)).nhlCoachId).toBe(C_NEW);
        expect(await swaps(t, "nhlCoaches")).toEqual({ apply: 1, plan: 1 });
      });

      test("held by a different player: no swap, today's bridge question runs", async () => {
        const t = convexTest(schema, modules);
        const { w, id } = await seedCoach(t, managerFrom2022);
        const other = await seedPlayer(t, w.sportId, "Tobias Fennimore", {
          slot: ["nhlPlayerId", BRIDGE],
          birthDate: "1970-05-05",
        });
        installNhl(coachWorld([coachRecord(C_NEW, { player: BRIDGE })]));
        await night(t);
        expect((await idsOf(t, id)).nhlCoachId).toBe(C_OLD);
        expect(await holderOf(t, "nhlCoachId", C_NEW)).toBeNull();
        expect(await swaps(t, "nhlCoaches")).toEqual({ apply: 0, plan: 0 });
        expect((await identities(t)).some((r) => r.targetId === other)).toBe(true);
      });
    });

    test("a failed roster read does not stop a coach swap: each list comes from its own read", async () => {
      const t = convexTest(schema, modules);
      const { id } = await seedCoach(t, managerFrom2022);
      const world = coachWorld();
      world.files[2027] = 500;
      installNhl(world);
      await night(t);
      expect((await idsOf(t, id)).nhlCoachId).toBe(C_NEW);
      expect((await state(t)).nhlRosters.lastRun?.outcome).not.toBe("ok");
    });
  });

  test("a failed roster file sends no list and swaps nobody: the player keeps his id", async () => {
    const t = convexTest(schema, modules);
    const { id } = await seedHeld(t, foxesThrough2026);
    const world = rosterWorld();
    world.files[2027] = 500;
    installNhl(world);
    await night(t);
    expect((await idsOf(t, id)).nhlPlayerId).toBe(P_OLD);
    expect(await swaps(t, "nhlRosters")).toEqual({ apply: 0, plan: 0 });
    expect((await state(t)).nhlRosters.lastRun?.outcome).not.toBe("ok");
  });
});
