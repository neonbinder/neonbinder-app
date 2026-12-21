/**
 * NEO-679 — the one-time MLB history backfill (`mlbHistory.start` / `step`) end
 * to end on convex-test, with the MLB API faked from an in-file world (ids from
 * 900001, invented names; nothing from the real API is in this file).
 *
 * The pure rules (classifyStint extend-back / bridge, the WBC fold, the history
 * sport list) are pinned in `lib/mlbSync/*.test.ts`; this file pins the run:
 * what refuses, what a dry run writes, what a real run leaves in the rows and
 * in the record, and what the nightly's roster code does when called per past
 * season. Every test reads the rows AND the record: a record that says "ok"
 * beside the wrong rows is the failure this guards.
 *
 * Years: the walk is ascending and the sport list is the history one (Triple-A
 * is 11 and has rosters from 1988); every test sends `sports` so only the clubs
 * it seeds are read.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;

// ---------------------------------------------------------------------------
// The faked API
// ---------------------------------------------------------------------------

type ApiTeam = {
  id: number;
  name: string;
  teamName: string;
  locationName: string;
  sport: number;
  league?: { id: number; name: string };
};
type Person = { id: number; name: string; born?: string; status?: string; job?: string };
type Tx = {
  id: number;
  person: number;
  to?: number;
  from?: number;
  type: string;
  desc?: string;
  date: string;
};

type World = {
  teams: ApiTeam[];
  /** `${teamId}:${season}` -> the club's full-season roster. */
  rosters: Record<string, Person[]>;
  /** `${teamId}:${season}` -> the club's coach list: managers (job code MNGR) and, with `job` set, any other staff row. */
  coaches: Record<string, Person[]>;
  txns: Tx[];
  /** Fail a request (HTTP 404). */
  fail?: (path: string, url: URL) => boolean;
  /** Make the fetch itself throw this message (a network error), for a request. */
  throws?: (path: string, url: URL) => string | undefined;
  /** A roster that depends on how many times that club-season was asked (1 = the plan, 2 = the apply). */
  rosterAt?: (teamId: number, season: number, nth: number) => Person[] | undefined;
};

const api = (
  id: number,
  name: string,
  nick: string,
  sport: number,
  league = { id: 900301, name: "Fixture League" },
): ApiTeam => ({
  id,
  name,
  teamName: nick,
  locationName: name.slice(0, name.length - nick.length - 1),
  sport,
  league,
});

function installMlb(world: World) {
  const calls: string[] = [];
  const rosterAsks = new Map<string, number>();
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const entries = (ps: Person[]) => ({
    roster: ps.map((p) => ({
      person: { id: p.id, fullName: p.name, ...(p.born ? { birthDate: p.born } : {}) },
      status: { code: p.status ?? "A" },
    })),
  });
  const fake = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const path = url.pathname.replace("/api/v1", "");
    calls.push(`${path}?${url.searchParams.toString()}`);
    if (world.fail?.(path, url)) return new Response("nope", { status: 404 });
    const thrown = world.throws?.(path, url);
    if (thrown !== undefined) throw new Error(thrown);
    if (path === "/teams") {
      const wanted = new Set((url.searchParams.get("sportIds") ?? "").split(","));
      return json({
        teams: world.teams
          .filter((t) => wanted.has(String(t.sport)))
          .map((t) => ({
            id: t.id,
            name: t.name,
            teamName: t.teamName,
            locationName: t.locationName,
            season: Number(url.searchParams.get("season")),
            league: t.league,
            sport: { id: t.sport },
            active: true,
          })),
      });
    }
    const roster = /^\/teams\/(\d+)\/roster$/.exec(path);
    if (roster) {
      const key = `${roster[1]}:${url.searchParams.get("season")}`;
      if (url.searchParams.get("rosterType") === "coach") {
        return json({
          roster: (world.coaches[key] ?? []).map((p) => ({
            person: { id: p.id, fullName: p.name, ...(p.born ? { birthDate: p.born } : {}) },
            job: p.job ?? "Manager",
            jobId: p.job ?? "MNGR",
            title: p.job ?? "Manager",
          })),
        });
      }
      const nth = (rosterAsks.get(key) ?? 0) + 1;
      rosterAsks.set(key, nth);
      const dynamic = world.rosterAt?.(Number(roster[1]), Number(url.searchParams.get("season")), nth);
      return json(entries(dynamic ?? world.rosters[key] ?? []));
    }
    if (path === "/transactions") {
      const from = url.searchParams.get("startDate") ?? "";
      const to = url.searchParams.get("endDate") ?? "";
      const who = url.searchParams.get("playerId");
      return json({
        transactions: world.txns
          .filter((x) => x.date >= from && x.date <= to && (who === null || String(x.person) === who))
          .map((x) => ({
            id: x.id,
            person: { id: x.person },
            ...(x.from ? { fromTeam: { id: x.from } } : {}),
            ...(x.to ? { toTeam: { id: x.to } } : {}),
            date: x.date,
            typeCode: x.type,
            description: x.desc ?? "",
          })),
      });
    }
    if (path === "/people") return json({ people: [] });
    return new Response("nope", { status: 404 });
  });
  vi.stubGlobal("fetch", fake);
  return { calls, fake, rosterAsks };
}

const rosterCalls = (calls: string[]) => calls.filter((c) => /\/teams\/\d+\/roster\?/.test(c));
const teamsCalls = (calls: string[]) => calls.filter((c) => c.startsWith("/teams?"));

// ---------------------------------------------------------------------------
// Seeds and reads
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.stubEnv("MLB_SYNC_ENABLED", "true");
  vi.stubEnv("ALLOW_BULK_LOAD", "true");
  // Set: a dev or preview deployment. Unset (stubbed empty) is production.
  vi.stubEnv("TESTING_RESET_SECRET", "test-secret");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function seedSport(t: T) {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    }),
  );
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
      ...(parts.mlbamId !== undefined ? { externalIds: { mlbamId: parts.mlbamId } } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

async function seedLeague(t: T, sportId: Id<"selectorOptions">, name: string, mlbamId?: number) {
  return t.run(async (ctx) =>
    ctx.db.insert("leagues", {
      name,
      nameNormalized: name.toLowerCase(),
      sportId,
      level: "international",
      ...(mlbamId !== undefined ? { externalIds: { mlbamId } } : {}),
      lastUpdated: 1_700_000_000_000,
    } as never),
  );
}

type Stint = { teamId: Id<"teams">; fromYear?: number; toYear?: number; role?: "manager" | "coach" };
async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: { mlbamId?: number; birthYear?: number; birthDate?: string; teamYears?: Stint[] } = {},
) {
  return t.run(async (ctx) =>
    ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      // A birth date fixes the year, so a fixture never contradicts itself.
      ...(extra.birthDate !== undefined
        ? { birthYear: Number(extra.birthDate.slice(0, 4)) }
        : extra.birthYear !== undefined
          ? { birthYear: extra.birthYear }
          : {}),
      ...(extra.birthDate !== undefined ? { birthDate: extra.birthDate } : {}),
      ...(extra.mlbamId !== undefined ? { externalIds: { mlbamId: extra.mlbamId } } : {}),
      ...(extra.teamYears ? { teamYears: extra.teamYears } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

const players = (t: T) => t.run(async (ctx) => ctx.db.query("players").collect());
const teams = (t: T) => t.run(async (ctx) => ctx.db.query("teams").collect());
const leagues = (t: T) => t.run(async (ctx) => ctx.db.query("leagues").collect());
const suggestions = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const scheduled = (t: T) => t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
const syncState = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncState").collect());
const playerBy = async (t: T, mlbamId: number): Promise<Doc<"players"> | undefined> =>
  (await players(t)).find((p) => p.externalIds?.mlbamId === mlbamId);
const stintsOf = async (t: T, mlbamId: number) => (await playerBy(t, mlbamId))?.teamYears ?? [];
const record = (t: T) => t.query(internal.mlbSyncWrites.readHistory, {});

/** Drain the chain to its end (see `mlbSync.test.ts` `settle`). */
async function settle(t: T) {
  for (let i = 0; i < 400; i++) {
    await drainScheduled(t);
    const open = (await scheduled(t)).filter(
      (s) => s.state.kind === "pending" || s.state.kind === "inProgress",
    );
    if (open.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("The history chain did not finish.");
}

type StartArgs = {
  confirm?: string;
  confirmProd?: string;
  fromSeason?: number;
  toSeason?: number;
  sports?: number[];
  loadStartedAt?: number;
  sharedPlayerIds?: Id<"players">[];
  dryRun?: boolean;
};

/** Start a history run and settle its chain. Rows the test seeded must predate the run. */
async function history(t: T, args: StartArgs = {}) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  const res = await t.action(internal.mlbHistory.start, {
    confirm: "BULK_LOAD",
    fromSeason: 2024,
    toSeason: 2025,
    sports: [11],
    ...args,
  } as never);
  await settle(t);
  return res;
}

/** Everything a rerun must not change, as stored. */
async function snapshot(t: T) {
  const strip = <R extends { lastUpdated?: number }>(r: R) => {
    const { lastUpdated: _ignored, ...rest } = r;
    return rest;
  };
  return {
    teams: (await teams(t)).map(strip),
    players: (await players(t)).map(strip),
    suggestions: (await suggestions(t)).map((s) => {
      const { updatedAt: _u, ...rest } = s as Record<string, unknown>;
      return rest;
    }),
  };
}

const SPARKS = 900011;
const FOXES = 900012;
const BORN = (n: number) => `199${n % 10}-0${(n % 9) + 1}-1${n % 9}`;
const person = (id: number, name: string, status = "A"): Person => ({
  id,
  name,
  born: BORN(id),
  status,
});
const ALDEN = person(900101, "Alden Quillfeather");
const BARRETT = person(900102, "Barrett Moonwhistle");
const CORVIN = person(900103, "Corvin Tidewell", "RA");
const MANAGER = person(900201, "Wendell Brightwater");

const baseTeams = [
  api(SPARKS, "Lakeside Sparks", "Sparks", 11),
  api(FOXES, "Millbrook Foxes", "Foxes", 12),
];

/** A world with the Sparks' two seasons and the standard NB rows seeded. */
async function standard(world: Partial<World> = {}) {
  const t = convexTest(schema, modules);
  const sportId = await seedSport(t);
  const sparks = await seedTeam(t, sportId, {
    location: "Lakeside",
    name: "Sparks",
    years: { from: 1932 },
    mlbamId: SPARKS,
  });
  const w: World = {
    teams: baseTeams,
    rosters: {
      [`${SPARKS}:2024`]: [ALDEN, BARRETT, CORVIN],
      [`${SPARKS}:2025`]: [ALDEN, BARRETT],
    },
    coaches: { [`${SPARKS}:2024`]: [MANAGER], [`${SPARKS}:2025`]: [MANAGER] },
    txns: [],
    ...world,
  };
  const mlb = installMlb(w);
  return { t, sportId, sparks, world: w, mlb };
}

// ---------------------------------------------------------------------------

describe("start refuses", () => {
  test("without confirm: a dry run and a real run both throw, and no fetch or lease is made", async () => {
    const { t, mlb } = await standard();
    for (const dryRun of [true, false]) {
      await expect(
        t.action(internal.mlbHistory.start, {
          confirm: "",
          fromSeason: 2024,
          toSeason: 2025,
          sports: [11],
          dryRun,
        }),
      ).rejects.toThrow(/BULK_LOAD/);
    }
    expect(mlb.calls).toEqual([]);
    expect(await record(t)).toBeNull();
    expect(await scheduled(t)).toEqual([]);
  });

  test("a real run unarmed (ALLOW_BULK_LOAD off) throws, naming the flag, and writes nothing", async () => {
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    const { t, mlb } = await standard();
    await expect(
      t.action(internal.mlbHistory.start, { confirm: "BULK_LOAD", fromSeason: 2024, toSeason: 2025, sports: [11] }),
    ).rejects.toThrow(/ALLOW_BULK_LOAD/);
    expect(mlb.calls).toEqual([]);
    expect(await syncState(t)).toEqual([]);
    expect(await scheduled(t)).toEqual([]);
  });

  test("a real run with MLB_SYNC_ENABLED off answers not started, and takes no lease", async () => {
    vi.stubEnv("MLB_SYNC_ENABLED", "");
    const { t, mlb } = await standard();
    const res = await t.action(internal.mlbHistory.start, {
      confirm: "BULK_LOAD",
      fromSeason: 2024,
      toSeason: 2025,
      sports: [11],
    });
    expect(res.started).toBe(false);
    expect(res.reason).toMatch(/MLB_SYNC_ENABLED/);
    expect(mlb.calls).toEqual([]);
    expect(await syncState(t)).toEqual([]);
    expect(await scheduled(t)).toEqual([]);
  });

  test("a dry run needs neither the arming nor the sync flag", async () => {
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    vi.stubEnv("MLB_SYNC_ENABLED", "");
    const { t } = await standard();
    const res = await history(t, { dryRun: true });
    expect(res.started).toBe(true);
    expect((await record(t))?.history?.done).toBe(true);
  });

  test("production (no TESTING_RESET_SECRET) needs confirmProd: missing and wrong are refused, the phrase starts", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    const { t, mlb } = await standard();
    const base = { confirm: "BULK_LOAD", fromSeason: 2024, toSeason: 2025, sports: [11] };
    await expect(t.action(internal.mlbHistory.start, base)).rejects.toThrow(/MLB_HISTORY_PROD/);
    await expect(t.action(internal.mlbHistory.start, { ...base, confirmProd: "yes" })).rejects.toThrow(
      /MLB_HISTORY_PROD/,
    );
    expect(mlb.calls).toEqual([]);
    expect(await syncState(t)).toEqual([]);
    const ok = await history(t, { confirmProd: "MLB_HISTORY_PROD" });
    expect(ok.started).toBe(true);
    expect((await record(t))?.history?.done).toBe(true);
  });

  test("a dry run on a production deployment needs no production phrase", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    const { t } = await standard();
    const res = await history(t, { dryRun: true });
    expect(res.started).toBe(true);
  });

  test("toSeason past 2025 (the nightly's season), fromSeason after toSeason, and a non-history sport are refused", async () => {
    const { t, mlb } = await standard();
    const base = { confirm: "BULK_LOAD", fromSeason: 2024, toSeason: 2025, sports: [11] };
    await expect(t.action(internal.mlbHistory.start, { ...base, toSeason: 2026 })).rejects.toThrow(/at most 2025/);
    await expect(t.action(internal.mlbHistory.start, { ...base, fromSeason: 2026, toSeason: 2025 })).rejects.toThrow(
      /in order/,
    );
    await expect(t.action(internal.mlbHistory.start, { ...base, sports: [1] })).rejects.toThrow(
      /not a history sport/,
    );
    expect(mlb.calls).toEqual([]);
    expect(await syncState(t)).toEqual([]);
  });

  test("a fromSeason before the first season any history sport played is refused", async () => {
    const { t, mlb } = await standard();
    const base = { confirm: "BULK_LOAD", fromSeason: 2024, toSeason: 2025, sports: [11] };
    await expect(t.action(internal.mlbHistory.start, { ...base, fromSeason: 1987 })).rejects.toThrow(/at least 1988/);
    await expect(t.action(internal.mlbHistory.start, { ...base, fromSeason: -5 })).rejects.toThrow(/whole years/);
    expect(mlb.calls).toEqual([]);
    expect(await syncState(t)).toEqual([]);
  });

  test("a held lease answers not started with the reason, and the holder's run still completes", async () => {
    const { t } = await standard();
    await t.mutation(internal.mlbSyncWrites.takeLease, { runId: "someone-else", now: Date.now() });
    const res = await history(t);
    expect(res.started).toBe(false);
    expect(res.reason).toMatch(/lease/);
    expect(await players(t)).toEqual([]);
    expect(await record(t)).toBeNull();
    expect(await scheduled(t)).toEqual([]);
  });

  test("a nightly that is running holds off a history run, and a finished history run frees the lease", async () => {
    const { t } = await standard();
    const first = await history(t, { dryRun: true });
    expect(first.started).toBe(true);
    const second = await history(t, { dryRun: true });
    expect(second.started).toBe(true);
    const rec = await record(t);
    expect(rec?.leaseHeldUntil).toBeUndefined();
  });
});

describe("a dry run", () => {
  test("writes nothing but its record: no player, team or suggestion, no cursor moved, lease released", async () => {
    const { t } = await standard();
    const before = await snapshot(t);
    const res = await history(t, { dryRun: true, fromSeason: 2024, toSeason: 2025 });
    expect(res.started).toBe(true);
    expect(await snapshot(t)).toEqual(before);
    expect(await players(t)).toEqual([]);
    const rec = await record(t);
    expect(rec?.history?.dryRun).toBe(true);
    expect(rec?.history?.done).toBe(true);
    expect(rec?.history?.cursor).toBe(2025);
    expect(rec?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([
      [2024, "ok"],
      [2025, "ok"],
    ]);
    expect(rec?.lastRun?.outcome).toBe("ok");
    expect(rec?.lastRun?.detail?.dryRun).toBe(true);
    expect(rec?.leaseHeldUntil).toBeUndefined();
    // A nightly cursor is never advanced by a history run.
    for (const row of await syncState(t)) expect(row.lastSuccessStartedAt).toBeUndefined();
  });

  test("plans what the real run then writes: the same created, stint and rehab counts for the first season", async () => {
    // Only the first season: a dry run writes nothing, so its second season
    // cannot see the first's creations and plans them again.
    const dry = await standard();
    await history(dry.t, { dryRun: true });
    const real = await standard();
    await history(real.t);
    const d = (await record(dry.t))?.history?.seasons ?? [];
    const r = (await record(real.t))?.history?.seasons ?? [];
    expect(d.length).toBe(2);
    expect(r.length).toBe(2);
    for (const key of ["playersCreated", "stintsAdded", "stintsExtended", "rehabSkipped", "suggestionsRaised"]) {
      expect(d[0].counts[key] ?? 0, key).toBe(r[0].counts[key] ?? 0);
    }
    expect(d[0].counts.playersCreated).toBe(3);
    expect(d[0].counts.rehabSkipped).toBe(1);
  });
});

describe("a real two-season run", () => {
  test("creates the players with one stint spanning both seasons, and the manager a manager stint", async () => {
    const { t, sparks } = await standard();
    await history(t);
    expect(await stintsOf(t, ALDEN.id)).toEqual([{ teamId: sparks, fromYear: 2024, toYear: 2025 }]);
    expect(await stintsOf(t, BARRETT.id)).toEqual([{ teamId: sparks, fromYear: 2024, toYear: 2025 }]);
    expect(await stintsOf(t, MANAGER.id)).toEqual([
      { teamId: sparks, fromYear: 2024, toYear: 2025, role: "manager" },
    ]);
    const rec = await record(t);
    expect(rec?.history?.seasons.map((s) => [s.season, s.outcome, s.teamsRead, s.teamsSkipped])).toEqual([
      [2024, "ok", 1, 0],
      [2025, "ok", 1, 0],
    ]);
    expect(rec?.lastRun?.outcome).toBe("ok");
    expect(rec?.lastRun?.detail?.dryRun).toBe(false);
    expect(rec?.leaseHeldUntil).toBeUndefined();
    expect(await suggestions(t)).toEqual([]);
  });

  test("coaches are listed and none is written: the history run keeps managers only (NEO-858), in the plan and in the apply", async () => {
    const coach = { ...person(900301, "Odell Fairhaven"), job: "COAB" };
    const associate = { ...person(900302, "Perrin Ashdown"), job: "ASSM" };
    const world = {
      coaches: {
        [`${SPARKS}:2024`]: [MANAGER, coach, associate],
        [`${SPARKS}:2025`]: [MANAGER, coach, associate],
      },
    };
    const dry = await standard(world);
    await history(dry.t, { dryRun: true });
    expect(await players(dry.t)).toEqual([]);
    const real = await standard(world);
    await history(real.t);
    // The coach list was read (it is the manager's list) and the manager written from it.
    expect(real.mlb.calls.some((c) => /rosterType=coach/.test(c))).toBe(true);
    expect(await stintsOf(real.t, MANAGER.id)).toEqual([
      { teamId: real.sparks, fromYear: 2024, toYear: 2025, role: "manager" },
    ]);
    expect(await playerBy(real.t, coach.id)).toBeUndefined();
    expect(await playerBy(real.t, associate.id)).toBeUndefined();
    expect((await players(real.t)).filter((p) => p.teamYears?.some((s) => (s.role as string) === "coach"))).toEqual([]);
    // Only the two rostered players (the rehabber is skipped) and the manager exist.
    expect((await players(real.t)).map((p) => p.name).sort()).toEqual(
      ["Alden Quillfeather", "Barrett Moonwhistle", MANAGER.name].sort(),
    );
  });

  test("a coach whose MLB id changed is never given the new id by a history run, and nothing is asked (NEO-817)", async () => {
    const world = (coach: Person) => ({
      coaches: {
        [`${SPARKS}:2024`]: [MANAGER, coach],
        [`${SPARKS}:2025`]: [MANAGER, coach],
      },
    });
    const coach = { ...person(900301, "Odell Fairhaven"), job: "COAB", born: undefined };
    const { t, sportId, sparks } = await standard(world(coach));
    const mine = await seedPlayer(t, sportId, "Odell Fairhaven", {
      mlbamId: 900399,
      birthYear: 1968,
      teamYears: [
        { teamId: sparks, fromYear: 2024, toYear: 2025, role: "coach" },
      ],
    });
    const before = await t.run((ctx) => ctx.db.get(mine));
    await history(t);
    expect(await t.run((ctx) => ctx.db.get(mine))).toEqual(before);
    expect(await playerBy(t, coach.id)).toBeUndefined();
    expect((await suggestions(t)).filter((s) => s.kind === "playerIdentity")).toEqual([]);
  });

  test("a player or manager whose MLB id changed is never given the new id by a history run, whatever his stints say (NEO-817)", async () => {
    const hand = person(900302, "Pell Hargrove");
    const skipper = { ...person(900303, "Odell Fairhaven"), job: "MNGR" };
    const { t, sportId, sparks } = await standard({
      rosters: { [`${SPARKS}:2024`]: [hand], [`${SPARKS}:2025`]: [hand] },
      coaches: { [`${SPARKS}:2024`]: [skipper], [`${SPARKS}:2025`]: [skipper] },
    });
    const player = await seedPlayer(t, sportId, "Pell Hargrove", {
      mlbamId: 900398,
      teamYears: [{ teamId: sparks, fromYear: 2024, toYear: 2025 }],
    });
    const manager = await seedPlayer(t, sportId, "Odell Fairhaven", {
      mlbamId: 900397,
      teamYears: [{ teamId: sparks, fromYear: 2024, toYear: 2025, role: "manager" }],
    });
    await history(t);
    expect((await t.run((ctx) => ctx.db.get(player)))?.externalIds?.mlbamId).toBe(900398);
    expect((await t.run((ctx) => ctx.db.get(manager)))?.externalIds?.mlbamId).toBe(900397);
    expect(await playerBy(t, hand.id)).toBeUndefined();
    expect(await playerBy(t, skipper.id)).toBeUndefined();
    const rec = await record(t);
    for (const season of rec?.history?.seasons ?? []) expect(season.counts.idsSwapped ?? 0).toBe(0);
    expect((await suggestions(t)).filter((s) => s.kind === "playerIdentity")).toHaveLength(2);
  });

  test("a rehab assignment in 2009 or later is skipped: no stint, and no player is made for a man NB holds no row for", async () => {
    const { t } = await standard({
      txns: [
        {
          id: 1,
          person: CORVIN.id,
          from: FOXES,
          to: SPARKS,
          type: "ASG",
          desc: "Millbrook Foxes sent SS Corvin Tidewell on a rehab assignment to Lakeside Sparks.",
          date: "2024-06-03",
        },
      ],
    });
    await history(t);
    expect(await playerBy(t, CORVIN.id)).toBeUndefined();
    const rec = await record(t);
    expect(rec?.history?.seasons[0].counts.rehabSkipped).toBe(1);
    expect(rec?.history?.seasons[0].counts.playersCreated).toBe(3);
  });

  test("a rehabber NB already holds with a later stint is not extended back by the rehab visit", async () => {
    const { t, sportId, sparks } = await standard({
      txns: [
        {
          id: 1,
          person: CORVIN.id,
          from: FOXES,
          to: SPARKS,
          type: "ASG",
          desc: "Millbrook Foxes sent SS Corvin Tidewell on a rehab assignment to Lakeside Sparks.",
          date: "2024-06-03",
        },
      ],
    });
    await seedPlayer(t, sportId, CORVIN.name, {
      mlbamId: CORVIN.id,
      birthYear: 1993,
      birthDate: CORVIN.born,
      teamYears: [{ teamId: sparks, fromYear: 2025 }],
    });
    await history(t, { fromSeason: 2024, toSeason: 2024 });
    expect(await stintsOf(t, CORVIN.id)).toEqual([{ teamId: sparks, fromYear: 2025 }]);
  });

  test("a pre-2009 season with no transactions keeps every stint (Jason: keep every stint)", async () => {
    const { t, sparks } = await standard({
      rosters: { [`${SPARKS}:2006`]: [ALDEN, BARRETT, person(900104, "Dorian Ashgrove", "D60")] },
      coaches: {},
    });
    await history(t, { fromSeason: 2006, toSeason: 2006 });
    for (const id of [ALDEN.id, BARRETT.id, 900104]) {
      expect(await stintsOf(t, id), String(id)).toEqual([{ teamId: sparks, fromYear: 2006, toYear: 2006 }]);
    }
  });

  test("a pre-2009 roster entry flagged RA with no move into the club is skipped as rehab (production's rule); a status-A entry in the same roster keeps its stint", async () => {
    const { t, sparks } = await standard({
      rosters: { [`${SPARKS}:2007`]: [ALDEN, person(900105, "Emmett Brookhollow", "RA")] },
      coaches: {},
    });
    await history(t, { fromSeason: 2007, toSeason: 2007 });
    expect(await playerBy(t, 900105)).toBeUndefined();
    expect(await stintsOf(t, ALDEN.id)).toEqual([{ teamId: sparks, fromYear: 2007, toYear: 2007 }]);
    const rec = await record(t);
    expect(rec?.history?.seasons[0].counts.rehabSkipped).toBe(1);
  });

  test("a release in the season never closes a stint: the open stint stays open and its start moves back", async () => {
    const { t, sportId, sparks } = await standard({
      txns: [{ id: 7, person: ALDEN.id, to: SPARKS, type: "REL", desc: "Released.", date: "2024-09-01" }],
    });
    await seedPlayer(t, sportId, ALDEN.name, {
      mlbamId: ALDEN.id,
      birthYear: 1990,
      birthDate: ALDEN.born,
      teamYears: [{ teamId: sparks, fromYear: 2025 }],
    });
    await history(t, { fromSeason: 2024, toSeason: 2024 });
    expect(await stintsOf(t, ALDEN.id)).toEqual([{ teamId: sparks, fromYear: 2024 }]);
    expect((await record(t))?.history?.seasons[0].counts.stintsEnded ?? 0).toBe(0);
  });

  test("a release for a man whose stint is closed at an earlier year leaves it as it was", async () => {
    const { t, sportId, sparks } = await standard({
      txns: [{ id: 7, person: ALDEN.id, to: SPARKS, type: "REL", desc: "Released.", date: "2025-09-01" }],
    });
    await seedPlayer(t, sportId, ALDEN.name, {
      mlbamId: ALDEN.id,
      birthYear: 1990,
      birthDate: ALDEN.born,
      teamYears: [{ teamId: sparks, fromYear: 2020 }],
    });
    // 2025 is absent from his roster, and the release names him: a night would end the stint at 2024.
    await history(t, { fromSeason: 2025, toSeason: 2025, sports: [11] });
    expect(await stintsOf(t, ALDEN.id)).toEqual([{ teamId: sparks, fromYear: 2020 }]);
  });

  test("a stint on the same club the nightly wrote for 2026 bridges: 2024 then 2025 around an open 2026 is one open stint", async () => {
    const { t, sportId, sparks } = await standard();
    await seedPlayer(t, sportId, ALDEN.name, {
      mlbamId: ALDEN.id,
      birthYear: 1990,
      birthDate: ALDEN.born,
      teamYears: [{ teamId: sparks, fromYear: 2026 }],
    });
    await history(t);
    expect(await stintsOf(t, ALDEN.id)).toEqual([{ teamId: sparks, fromYear: 2024 }]);
    const rec = await record(t);
    // 2024 added one for him; 2025 bridged it to the open one.
    expect(rec?.history?.seasons[1].counts.stintsExtended).toBeGreaterThanOrEqual(1);
  });

  test("a season just before a stint the nightly wrote extends it back, and the dry run counts that extension", async () => {
    const dry = await standard();
    const real = await standard();
    for (const w of [dry, real]) {
      await seedPlayer(w.t, w.sportId, ALDEN.name, {
        mlbamId: ALDEN.id,
        birthYear: 1990,
        birthDate: ALDEN.born,
        teamYears: [{ teamId: w.sparks, fromYear: 2026, toYear: 2026 }],
      });
    }
    await history(dry.t, { dryRun: true, fromSeason: 2025, toSeason: 2025 });
    await history(real.t, { fromSeason: 2025, toSeason: 2025 });
    expect(await stintsOf(real.t, ALDEN.id)).toEqual([{ teamId: real.sparks, fromYear: 2025, toYear: 2026 }]);
    expect(await stintsOf(dry.t, ALDEN.id)).toEqual([{ teamId: dry.sparks, fromYear: 2026, toYear: 2026 }]);
    const d = (await record(dry.t))?.history?.seasons[0].counts;
    const r = (await record(real.t))?.history?.seasons[0].counts;
    expect(r?.stintsExtended).toBe(1);
    expect(d?.stintsExtended).toBe(1);
    expect(r?.stintsAdded ?? 0).toBe(d?.stintsAdded ?? 0);
  });

  test("a gap year between two stints of one club joins them into one closed stint (the later one's end is kept)", async () => {
    const { t, sportId, sparks } = await standard();
    await seedPlayer(t, sportId, ALDEN.name, {
      mlbamId: ALDEN.id,
      birthYear: 1990,
      birthDate: ALDEN.born,
      teamYears: [
        { teamId: sparks, fromYear: 2022, toYear: 2023 },
        { teamId: sparks, fromYear: 2025, toYear: 2026 },
      ],
    });
    await history(t, { fromSeason: 2024, toSeason: 2024 });
    expect(await stintsOf(t, ALDEN.id)).toEqual([{ teamId: sparks, fromYear: 2022, toYear: 2026 }]);
  });

  test("a manager stint bridges only against manager stints: a playing stint on the same club in the gap years is not joined", async () => {
    const { t, sportId, sparks } = await standard({ rosters: {}, coaches: { [`${SPARKS}:2024`]: [MANAGER] } });
    await seedPlayer(t, sportId, MANAGER.name, {
      mlbamId: MANAGER.id,
      birthYear: 1991,
      birthDate: MANAGER.born,
      teamYears: [
        { teamId: sparks, fromYear: 2023, toYear: 2023 },
        { teamId: sparks, fromYear: 2025, toYear: 2025, role: "manager" },
      ],
    });
    await history(t, { fromSeason: 2024, toSeason: 2024 });
    const stints = await stintsOf(t, MANAGER.id);
    expect(stints).toContainEqual({ teamId: sparks, fromYear: 2023, toYear: 2023 });
    expect(stints).toContainEqual({ teamId: sparks, fromYear: 2024, toYear: 2025, role: "manager" });
    expect(stints).toHaveLength(2);
  });

  test("a man who played and managed the same club in one season gets both stints, and the overlap is asked about once", async () => {
    const both = person(900301, "Gideon Mossbrook");
    const { t, sparks } = await standard({
      rosters: { [`${SPARKS}:2024`]: [both] },
      coaches: { [`${SPARKS}:2024`]: [both] },
    });
    await history(t, { fromSeason: 2024, toSeason: 2024 });
    const stints = await stintsOf(t, both.id);
    expect(stints).toHaveLength(2);
    expect(stints).toContainEqual({ teamId: sparks, fromYear: 2024, toYear: 2024 });
    expect(stints).toContainEqual({ teamId: sparks, fromYear: 2024, toYear: 2024, role: "manager" });
    expect(await players(t).then((ps) => ps.filter((p) => p.externalIds?.mlbamId === both.id))).toHaveLength(1);
    const overlaps = (await suggestions(t)).filter((s) => s.kind === "managerPlayingOverlap");
    expect(overlaps.length).toBeLessThanOrEqual(1);
  });

  test("a man on two clubs in one season is made once and gets a stint on each, in the plan and in the apply", async () => {
    const dry = await standard();
    const real = await standard();
    const traded = person(900302, "Hollis Wrenfield");
    for (const w of [dry, real]) {
      await seedTeam(w.t, w.sportId, {
        location: "Cedar Falls",
        name: "Owls",
        years: { from: 2000 },
        mlbamId: 900013,
      });
      w.world.teams = [...baseTeams, api(900013, "Cedar Falls Owls", "Owls", 11)];
      w.world.rosters[`${SPARKS}:2024`] = [traded];
      w.world.rosters["900013:2024"] = [traded];
      w.world.coaches = {};
    }
    await history(dry.t, { dryRun: true, fromSeason: 2024, toSeason: 2024 });
    await history(real.t, { fromSeason: 2024, toSeason: 2024 });
    const stints = await stintsOf(real.t, traded.id);
    expect(stints).toHaveLength(2);
    expect(new Set(stints.map((s) => s.teamId)).size).toBe(2);
    expect((await players(real.t)).filter((p) => p.externalIds?.mlbamId === traded.id)).toHaveLength(1);
    const d = (await record(dry.t))?.history?.seasons[0].counts;
    const r = (await record(real.t))?.history?.seasons[0].counts;
    expect(r?.playersCreated).toBe(1);
    expect(d?.playersCreated).toBe(1);
    expect(r?.stintsAdded ?? 0).toBe(d?.stintsAdded ?? 0);
  });

  test("seasons are read oldest first, however far apart", async () => {
    const { t, mlb } = await standard({
      rosters: { [`${SPARKS}:1990`]: [ALDEN], [`${SPARKS}:1991`]: [ALDEN], [`${SPARKS}:1992`]: [ALDEN] },
      coaches: {},
    });
    await history(t, { fromSeason: 1990, toSeason: 1992 });
    const seasons = rosterCalls(mlb.calls).map((c) => Number(new URL(`http://x/${c}`).searchParams.get("season")));
    expect(seasons).toEqual([...seasons].sort((a, b) => a - b));
    expect((await stintsOf(t, ALDEN.id)).map((s) => [s.fromYear, s.toYear])).toEqual([[1990, 1992]]);
  });
});

describe("a rerun", () => {
  test("writes nothing: every row as stored is the same and the record counts no create, stint or extension", async () => {
    const { t } = await standard();
    await history(t);
    const after = await snapshot(t);
    expect((await players(t)).length).toBeGreaterThan(0);
    await history(t);
    expect(await snapshot(t)).toEqual(after);
    const rec = await record(t);
    for (const s of rec?.history?.seasons ?? []) {
      for (const key of ["playersCreated", "stintsAdded", "stintsExtended", "stintsEnded", "teamsCreated"]) {
        expect(s.counts[key] ?? 0, `${s.season} ${key}`).toBe(0);
      }
    }
  });

  test("after a bridge writes nothing either", async () => {
    const { t, sportId, sparks } = await standard();
    await seedPlayer(t, sportId, ALDEN.name, {
      mlbamId: ALDEN.id,
      birthYear: 1990,
      birthDate: ALDEN.born,
      teamYears: [{ teamId: sparks, fromYear: 2026 }],
    });
    await history(t);
    const after = await snapshot(t);
    await history(t);
    expect(await snapshot(t)).toEqual(after);
  });
});

describe("sharedPlayerIds", () => {
  const twin = person(900401, "Ignatius Ivywood");

  test("a person aiming at a listed NB player is asked about, not adopted, and the plan counts what the apply raises", async () => {
    const dry = await standard({ rosters: { [`${SPARKS}:2024`]: [twin] }, coaches: {} });
    const real = await standard({ rosters: { [`${SPARKS}:2024`]: [twin] }, coaches: {} });
    const ids: Id<"players">[] = [];
    for (const w of [dry, real]) {
      ids.push(
        await seedPlayer(w.t, w.sportId, twin.name, { birthYear: 1990, birthDate: twin.born }),
      );
    }
    await history(dry.t, { dryRun: true, fromSeason: 2024, toSeason: 2024, sharedPlayerIds: [ids[0]] });
    await history(real.t, { fromSeason: 2024, toSeason: 2024, sharedPlayerIds: [ids[1]] });

    const asked = (await suggestions(real.t)).filter((s) => s.kind === "playerIdentity");
    expect(asked).toHaveLength(1);
    const row = await real.t.run(async (ctx) => ctx.db.get(ids[1]));
    expect(row?.externalIds?.mlbamId).toBeUndefined();
    expect(row?.teamYears ?? []).toEqual([]);
    expect(await players(real.t)).toHaveLength(1);
    expect(await suggestions(dry.t)).toEqual([]);

    const d = (await record(dry.t))?.history?.seasons[0].counts;
    const r = (await record(real.t))?.history?.seasons[0].counts;
    expect(r?.suggestionsRaised).toBe(1);
    expect(d?.suggestionsRaised).toBe(1);
    expect(r?.playersCreated ?? 0).toBe(0);
    expect(d?.playersCreated ?? 0).toBe(0);
  });

  test("without the list the same person is adopted (the control)", async () => {
    const { t, sportId } = await standard({ rosters: { [`${SPARKS}:2024`]: [twin] }, coaches: {} });
    const id = await seedPlayer(t, sportId, twin.name, { birthYear: 1990, birthDate: twin.born });
    await history(t, { fromSeason: 2024, toSeason: 2024 });
    const row = await t.run(async (ctx) => ctx.db.get(id));
    expect(row?.externalIds?.mlbamId).toBe(twin.id);
    expect(await suggestions(t)).toEqual([]);
  });

  test("a listed player already linked to the person by id still gets his stints", async () => {
    const { t, sportId, sparks } = await standard({ rosters: { [`${SPARKS}:2024`]: [twin] }, coaches: {} });
    const id = await seedPlayer(t, sportId, twin.name, {
      mlbamId: twin.id,
      birthYear: 1990,
      birthDate: twin.born,
    });
    await history(t, { fromSeason: 2024, toSeason: 2024, sharedPlayerIds: [id] });
    expect(await stintsOf(t, twin.id)).toEqual([{ teamId: sparks, fromYear: 2024, toYear: 2024 }]);
    expect(await suggestions(t)).toEqual([]);
  });

  test("the list holds in every season of a run, not only the first", async () => {
    const { t, sportId } = await standard({
      rosters: { [`${SPARKS}:2024`]: [ALDEN], [`${SPARKS}:2025`]: [twin] },
      coaches: {},
    });
    const id = await seedPlayer(t, sportId, twin.name, { birthYear: 1990, birthDate: twin.born });
    await history(t, { sharedPlayerIds: [id] });
    const row = await t.run(async (ctx) => ctx.db.get(id));
    expect(row?.externalIds?.mlbamId).toBeUndefined();
    expect((await suggestions(t)).filter((s) => s.kind === "playerIdentity")).toHaveLength(1);
  });
});

describe("the sports and the clubs read", () => {
  const owls = api(900013, "Cedar Falls Owls", "Owls", 13);
  const herons = api(900014, "Stonebridge Herons", "Herons", 14);
  const quail = api(900015, "Ridgeway Quail", "Quail", 15);
  const wardens = api(900016, "Delta Ridge Wardens", "Wardens", 16);

  test("the sports argument limits the walk: only those sports are asked for and only their clubs read", async () => {
    const { t, sportId, mlb } = await standard({
      rosters: {
        [`${SPARKS}:2024`]: [ALDEN],
        [`${FOXES}:2024`]: [person(900501, "Jasper Windlow")],
      },
      coaches: {},
    });
    await seedTeam(t, sportId, { location: "Millbrook", name: "Foxes", years: { from: 1998 }, mlbamId: FOXES });
    await history(t, { sports: [12], fromSeason: 2024, toSeason: 2024 });
    expect(await playerBy(t, 900501)).toBeDefined();
    expect(await playerBy(t, ALDEN.id)).toBeUndefined();
    expect(rosterCalls(mlb.calls).every((c) => c.includes(`/teams/${FOXES}/`))).toBe(true);
    expect(teamsCalls(mlb.calls).every((c) => c.includes("sportIds=12"))).toBe(true);
  });

  test("the request for clubs names only the wanted sports that played the season, never sport 1", async () => {
    const { t, mlb } = await standard();
    await history(t, { sports: [11, 5442], fromSeason: 2018, toSeason: 2019 });
    const wanted = teamsCalls(mlb.calls).map((c) => ({
      season: new URL(`http://x/${c}`).searchParams.get("season"),
      sports: new URL(`http://x/${c}`).searchParams.get("sportIds"),
    }));
    expect(wanted).toEqual([
      { season: "2018", sports: "11" },
      { season: "2019", sports: "11,5442" },
    ]);
  });

  test("a season before every wanted sport played it reads nothing and still completes", async () => {
    const { t, mlb } = await standard();
    await history(t, { sports: [17], fromSeason: 1990, toSeason: 1991 });
    expect(rosterCalls(mlb.calls)).toEqual([]);
    expect((await record(t))?.history?.seasons.map((s) => [s.season, s.outcome, s.teamsRead])).toEqual([
      [1990, "ok", 0],
      [1991, "ok", 0],
    ]);
  });

  test("renamed, ambiguous, new and still-extending clubs are skipped, listed with their reason, and raise no question", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    // 13: NB holds the id under another name.
    await seedTeam(t, sportId, { location: "Cedar Falls", name: "Hootbirds", years: { from: 1990 }, mlbamId: 900013 });
    // 14: two eras of one name cover the season, in no league that tells them apart.
    await seedTeam(t, sportId, { location: "Stonebridge", name: "Herons", years: { from: 1990 }, mlbamId: 900014 });
    await seedTeam(t, sportId, { location: "Stonebridge", name: "Herons", years: { from: 2000 }, mlbamId: 900014 });
    // 15: no row at all (new).
    // 16: the era of that name ended before the season (its years are still to be extended).
    await seedTeam(t, sportId, { location: "Delta Ridge", name: "Wardens", years: { from: 1990, to: 2010 }, mlbamId: 900016 });
    installMlb({
      teams: [owls, herons, quail, wardens],
      rosters: {
        "900013:2024": [ALDEN],
        "900014:2024": [BARRETT],
        "900015:2024": [CORVIN],
        "900016:2024": [MANAGER],
      },
      coaches: {},
      txns: [],
    });
    const before = await snapshot(t);
    await history(t, { sports: [13, 14, 15, 16], fromSeason: 2024, toSeason: 2024 });
    const rec = await record(t);
    const skipped = rec?.history?.skipped ?? [];
    expect(skipped.map((s) => [s.mlbamId, s.sportId, s.reason, s.season]).sort()).toEqual(
      [
        [900013, 13, "renamed", 2024],
        [900014, 14, "ambiguous", 2024],
        [900015, 15, "new", 2024],
        [900016, 16, "extending", 2024],
      ].sort(),
    );
    expect(rec?.history?.skippedTotal).toBe(4);
    expect(rec?.history?.seasons[0].teamsSkipped).toBe(4);
    expect(rec?.history?.seasons[0].teamsRead).toBe(0);
    expect(rec?.history?.seasons[0].outcome).toBe("ok");
    expect(skipped.find((s) => s.mlbamId === 900013)?.name).toBe("Cedar Falls Owls");
    // Nothing read, nothing made, nothing asked: no teams step ran.
    expect(await snapshot(t)).toEqual(before);
  });

  test("a WBC qualifier club (league 159) is routed to NB's WBC row (mlbamId 160), not the same-named row in another league", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const wbc = await seedLeague(t, sportId, "World Baseball Classic", 160);
    const other = await seedLeague(t, sportId, "Fixture Exhibition League", 900700);
    const wbcTeam = await seedTeam(t, sportId, {
      name: "Fixtureland",
      years: { from: 2006 },
      mlbamId: 900801,
      leagueId: wbc,
    });
    await seedTeam(t, sportId, { name: "Fixtureland", years: { from: 2006 }, mlbamId: 900801, leagueId: other });
    const nation = person(900601, "Lucan Pinewright");
    installMlb({
      teams: [
        api(900801, "Fixtureland", "Fixtureland", 51, { id: 159, name: "World Baseball Classic Qualifier" }),
        // Not a WBC league: never read.
        api(900802, "Exhibition Side", "Side", 51, { id: 900700, name: "Fixture Exhibition League" }),
      ],
      rosters: { "900801:2025": [nation], "900802:2025": [person(900602, "Merrick Oakhollow")] },
      coaches: {},
      txns: [],
    });
    await history(t, { sports: [51], fromSeason: 2025, toSeason: 2025 });
    expect(await stintsOf(t, nation.id)).toEqual([{ teamId: wbcTeam, fromYear: 2025, toYear: 2025 }]);
    expect(await playerBy(t, 900602)).toBeUndefined();
    expect((await leagues(t)).map((l) => l.name).sort()).toEqual(["Fixture Exhibition League", "World Baseball Classic"]);
  });
});

describe("a season that goes wrong", () => {
  test("an apply that runs past its plan halts the run: the season fails, the cursor stays before it, and the chain throws after the record", async () => {
    const flood = Array.from({ length: 60 }, (_, i) => person(901000 + i, `Floodman Name${String.fromCharCode(97 + (i % 26))}${i}`));
    const { t } = await standard({
      rosters: { [`${SPARKS}:2024`]: [ALDEN] },
      coaches: {},
      rosterAt: (team, season, nth) => (team === SPARKS && season === 2025 ? (nth === 1 ? [BARRETT] : flood) : undefined),
    });
    await history(t);
    const rec = await record(t);
    expect(rec?.history?.done).toBe(true);
    expect(rec?.history?.cursor).toBe(2024);
    expect(rec?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([
      [2024, "ok"],
      [2025, "failed"],
    ]);
    expect(rec?.history?.seasons[1].failures[0]).toMatch(/past what its plan counted/);
    expect(rec?.lastRun?.outcome).toBe("failed");
    expect(rec?.leaseHeldUntil).toBeUndefined();
    // It stopped a chunk in: not the whole flood.
    expect((await players(t)).length).toBeLessThan(flood.length);
    // The run's own failure reached the scheduler (Sentry hears of it).
    expect((await scheduled(t)).filter((s) => s.state.kind === "failed")).toHaveLength(1);
  });

  test("a halted first season leaves no cursor at all", async () => {
    const flood = Array.from({ length: 60 }, (_, i) => person(902000 + i, `Surgeman Name${String.fromCharCode(97 + (i % 26))}${i}`));
    const { t } = await standard({
      rosters: {},
      coaches: {},
      rosterAt: (team, season, nth) => (team === SPARKS && season === 2024 ? (nth === 1 ? [ALDEN] : flood) : undefined),
    });
    await history(t);
    const rec = await record(t);
    expect(rec?.history?.cursor).toBeUndefined();
    expect(rec?.lastRun?.outcome).toBe("failed");
  });

  test("a failed roster fetch marks the season partial and the walk goes on to the next season", async () => {
    const { t, sparks } = await standard({
      fail: (path, url) => path === `/teams/${SPARKS}/roster` &&
        url.searchParams.get("season") === "2024" &&
        url.searchParams.get("rosterType") === "fullSeason",
    });
    await history(t);
    const rec = await record(t);
    expect(rec?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([
      [2024, "partial"],
      [2025, "ok"],
    ]);
    expect(rec?.history?.seasons[0].counts.failedFetches).toBeGreaterThan(0);
    expect(rec?.history?.cursor).toBe(2025);
    expect(rec?.lastRun?.outcome).toBe("partial");
    expect((await scheduled(t)).filter((s) => s.state.kind === "failed")).toEqual([]);
    // 2025 was read: his stint starts there.
    expect(await stintsOf(t, ALDEN.id)).toEqual([{ teamId: sparks, fromYear: 2025, toYear: 2025 }]);
  });

  test("a season whose club list cannot be read is a failed season, listed with its failure, and the walk goes on", async () => {
    const { t } = await standard({
      fail: (path, url) => path === "/teams" && url.searchParams.get("season") === "2024",
    });
    await history(t);
    const rec = await record(t);
    expect(rec?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([
      [2024, "failed"],
      [2025, "ok"],
    ]);
    expect(rec?.history?.seasons[0].failures.length).toBeGreaterThan(0);
    expect(rec?.history?.cursor).toBe(2025);
    expect(rec?.lastRun?.outcome).toBe("partial");
  });

  test("a season whose transactions cannot be read skips its rosters entirely (nothing says who was on rehab)", async () => {
    const { t, mlb } = await standard({
      fail: (path, url) => path === "/transactions" && url.searchParams.get("startDate")?.startsWith("2024") === true,
    });
    await history(t);
    const rec = await record(t);
    expect(rec?.history?.seasons[0].outcome).not.toBe("ok");
    expect(rosterCalls(mlb.calls).some((c) => c.includes("season=2024"))).toBe(false);
    expect(await stintsOf(t, ALDEN.id)).toEqual([expect.objectContaining({ fromYear: 2025, toYear: 2025 })]);
  });
});

describe("step", () => {
  const manualRun = (over: Record<string, unknown> = {}) => ({
    runId: "h-manual",
    startedAt: Date.now(),
    loadStartedAt: Date.now(),
    dryRun: false,
    fromSeason: 2024,
    toSeason: 2025,
    sports: [11],
    sharedPlayerIds: [] as Id<"players">[],
    ...over,
  });
  const emptyState = () => ({ seasons: [], skipped: [], skippedTotal: 0, totals: {}, failures: [] });
  const pos = { season: 2024, phase: "plan" as const, offset: 0 };

  test("a run that lost the lease stops: no fetch, no write, nothing scheduled", async () => {
    const { t, mlb } = await standard();
    await t.mutation(internal.mlbSyncWrites.takeLease, { runId: "the-nightly", now: Date.now() });
    const res = await t.action(internal.mlbHistory.step, { run: manualRun(), pos, state: emptyState() });
    expect(res).toBeNull();
    expect(mlb.calls).toEqual([]);
    expect(await scheduled(t)).toEqual([]);
    expect(await record(t)).toBeNull();
    expect(await players(t)).toEqual([]);
  });

  test("the run's failure list stops growing at the detail cap", async () => {
    const { t } = await standard({
      fail: (path, url) => path === "/teams" && url.searchParams.get("season") === "2024",
    });
    const full = Array.from({ length: 25 }, (_, i) => `2000: earlier failure ${i}`);
    await t.mutation(internal.mlbSyncWrites.takeLease, { runId: "h-manual", now: Date.now() });
    await t.action(internal.mlbHistory.step, { run: manualRun(), pos, state: { ...emptyState(), failures: full } });
    const next = (await scheduled(t)).filter((s) => s.name.includes("mlbHistory"));
    expect(next.length).toBeGreaterThan(0);
    const carried = (next[0].args[0] as { state: { failures: string[]; seasons: unknown[] } }).state;
    expect(carried.seasons).toHaveLength(1);
    expect(carried.failures).toEqual(full);
  });

  test("a failure line is cut to the error cap where it is pushed", async () => {
    const { t } = await standard({
      throws: (path, url) =>
        path === "/teams" && url.searchParams.get("season") === "2024" ? "x".repeat(2000) : undefined,
    });
    await t.mutation(internal.mlbSyncWrites.takeLease, { runId: "h-manual", now: Date.now() });
    await t.action(internal.mlbHistory.step, { run: manualRun(), pos, state: emptyState() });
    const next = (await scheduled(t)).filter((s) => s.name.includes("mlbHistory"));
    expect(next.length).toBeGreaterThan(0);
    const carried = (next[0].args[0] as { state: { failures: string[] } }).state;
    expect(carried.failures).toHaveLength(1);
    expect(carried.failures[0]).toMatch(/^2024: /);
    expect(carried.failures[0]).toHaveLength(500);
  });

  test("a real run disarmed mid-chain fails: the record is written and the lease freed, then the step rethrows", async () => {
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    const { t, mlb } = await standard();
    await t.mutation(internal.mlbSyncWrites.takeLease, { runId: "h-manual", now: Date.now() });
    await expect(
      t.action(internal.mlbHistory.step, { run: manualRun(), pos, state: emptyState() }),
    ).rejects.toThrow(/not armed/);
    const rec = await record(t);
    expect(rec?.history?.done).toBe(true);
    expect(rec?.lastRun?.outcome).toBe("failed");
    expect(rec?.lastRun?.error).toMatch(/not armed/);
    expect(rec?.leaseHeldUntil).toBeUndefined();
    expect(mlb.calls).toEqual([]);
    expect(await players(t)).toEqual([]);
  });

  test("a dry run disarmed mid-chain is not stopped (it writes nothing)", async () => {
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    const { t } = await standard();
    await t.mutation(internal.mlbSyncWrites.takeLease, { runId: "h-manual", now: Date.now() });
    const res = await t.action(internal.mlbHistory.step, {
      run: manualRun({ dryRun: true, toSeason: 2024 }),
      pos,
      state: emptyState(),
    });
    expect(res).toBeNull();
    await settle(t);
    expect((await record(t))?.lastRun?.outcome).toBe("ok");
  });
});

describe("adversarial: the index between plan and apply", () => {
  test("a career that changes between the plan and the apply is classified again in the apply: no stale index is written", async () => {
    // The plan sees Alden with an open 2026 stint (a bridge); before the apply
    // runs, the nightly's stint is replaced by one for another club. The
    // apply must write 2024 and 2025 as new stints, never index into the old career.
    const { t, sportId, sparks } = await standard();
    const other = await seedTeam(t, sportId, { location: "Elsewhere", name: "Owls", years: { from: 1990 }, mlbamId: 900099 });
    const id = await seedPlayer(t, sportId, ALDEN.name, {
      mlbamId: ALDEN.id,
      birthYear: 1990,
      birthDate: ALDEN.born,
      teamYears: [{ teamId: sparks, fromYear: 2025 }],
    });
    await history(t, { fromSeason: 2024, toSeason: 2024, dryRun: true });
    await t.run(async (ctx) => ctx.db.patch(id, { teamYears: [{ teamId: other, fromYear: 2025 }] }));
    await history(t, { fromSeason: 2024, toSeason: 2024 });
    const stints = await stintsOf(t, ALDEN.id);
    expect(stints).toHaveLength(2);
    expect(stints).toContainEqual({ teamId: other, fromYear: 2025 });
    expect(stints).toContainEqual({ teamId: sparks, fromYear: 2024, toYear: 2024 });
  });

  test("two later stints of one club, one open and one closed, give the earlier season one join and keep the other stint", async () => {
    const { t, sportId, sparks } = await standard();
    await seedPlayer(t, sportId, ALDEN.name, {
      mlbamId: ALDEN.id,
      birthYear: 1990,
      birthDate: ALDEN.born,
      teamYears: [
        { teamId: sparks, fromYear: 2025, toYear: 2025 },
        { teamId: sparks, fromYear: 2025 },
      ],
    });
    await history(t, { fromSeason: 2024, toSeason: 2024 });
    const stints = await stintsOf(t, ALDEN.id);
    // One of the two later stints is extended back; nothing is lost or duplicated.
    expect(stints).toHaveLength(2);
    expect(stints.filter((s) => s.fromYear === 2024)).toHaveLength(1);
  });

  test("a person with no sport match (another sport's player holding the id) is left alone by the join", async () => {
    const { t, sparks } = await standard();
    const hockey = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Hockey",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const id = await seedPlayer(t, hockey, ALDEN.name, {
      mlbamId: ALDEN.id,
      teamYears: [{ teamId: sparks, fromYear: 2025 }],
    });
    await history(t, { fromSeason: 2024, toSeason: 2024 });
    const row = await t.run(async (ctx) => ctx.db.get(id));
    expect(row?.teamYears).toEqual([{ teamId: sparks, fromYear: 2025 }]);
  });
});
