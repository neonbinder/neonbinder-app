/**
 * NEO-772 (C4b) — the college history backfill on convex-test, CFBD answered
 * from the synthetic fixtures in `lib/collegeSync/__fixtures__` (2024 and 2025;
 * invented schools, names and ids). `fetch` is stubbed; no test reaches the
 * network and no real key is used.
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
import { CFBD_BASE } from "./adapters/cfbd";
import { CARRY_CAPS } from "./lib/mlbSync/carryCaps";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
const KEY = "test-key-NOT-A-REAL-KEY-0123456789";
const CONFIRM = "BULK_LOAD";

const fixture = (name: string): unknown[] =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "lib", "collegeSync", "__fixtures__", name), "utf8"));

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Mock = { fail?: (path: string) => boolean; bodies?: Record<string, unknown> };

function installCfbd(mock: Mock = {}) {
  const paths: string[] = [];
  const fake = vi.fn(async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    const p = url.slice(CFBD_BASE.length);
    paths.push(p);
    if (mock.fail?.(p)) return json({}, 404);
    if (mock.bodies && p in mock.bodies) return json(mock.bodies[p]);
    if (p === "/info") return json({ remainingCalls: 900 });
    const year = Number(new URL(url).searchParams.get("year"));
    const file = year === 2024 ? "2024" : "2025";
    if (p.startsWith("/roster")) return json(fixture(`roster_${file}.json`));
    if (p.startsWith("/teams")) return json(fixture(`teams_${file}.json`));
    if (p.startsWith("/coaches")) {
      const coaches = fixture(`coaches_${file}.json`) as Array<{ seasons: Array<{ year: number }> }>;
      return json(coaches.map((c) => ({ ...c, seasons: c.seasons.map((x) => ({ ...x, year })) })));
    }
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fake);
  return { paths, fake };
}

beforeEach(() => {
  vi.stubEnv("COLLEGE_SYNC_ENABLED", "true");
  vi.stubEnv("CFBD_API_KEY", KEY);
  vi.stubEnv("ALLOW_BULK_LOAD", "true");
  // Dev and previews carry this; production does not (and then needs `confirmProd`).
  vi.stubEnv("TESTING_RESET_SECRET", "test-secret");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const LINKED: Record<number, string> = {
  9000101: "Northern Plinth",
  9000102: "Pemberly Mesa",
  9000103: "Cragmoor State",
  9000104: "Mossgate",
  9000105: "Gadsby Union",
  9000111: "Lower Brambleton",
  9000112: "Old Thornbury",
};

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Football",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const leagueId = await ctx.db.insert("leagues", {
      name: "NCAA Fixture",
      nameNormalized: "ncaa fixture",
      sportId,
      level: "college",
      lastUpdated: 1_700_000_000_000,
    });
    const teamOf: Record<number, Id<"teams">> = {};
    for (const [id, name] of Object.entries(LINKED)) {
      teamOf[Number(id)] = await ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        leagueId,
        externalIds: { cfbdTeamId: Number(id) },
        lastUpdated: 1_700_000_000_000,
      });
    }
    return { sportId, teamOf };
  });
}

const scheduled = (t: T) => t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());

async function settle(t: T) {
  for (let i = 0; i < 600; i++) {
    await drainScheduled(t);
    const open = (await scheduled(t)).filter((s) => s.state.kind === "pending" || s.state.kind === "inProgress");
    if (open.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("The history chain did not finish.");
}

type Args = { fromSeason: number; toSeason: number; dryRun?: boolean; loadStartedAt?: number };
async function history(t: T, args: Args) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = await t.action(internal.collegeHistory.start, { confirm: CONFIRM, ...args });
  await settle(t);
  return started;
}

const record = async (t: T) => {
  const row = await t.query(internal.collegeSyncWrites.readHistory, {});
  return row;
};
const storedFiles = (t: T) => t.run(async (ctx) => ctx.db.system.query("_storage").collect());

const holderOf = (t: T, slot: "cfbdAthleteId" | "cfbdCoachId", value: string) =>
  t.run(async (ctx) => {
    const rows = await ctx.db
      .query("playerSourceIds")
      .withIndex("by_slot_and_value", (q) => q.eq("slot", slot).eq("value", value))
      .collect();
    return rows.length === 1 ? await ctx.db.get(rows[0].playerId) : null;
  });

async function snapshot(t: T) {
  return t.run(async (ctx) => ({
    players: (await ctx.db.query("players").collect()).map(({ lastUpdated: _l, ...r }) => r),
    sourceIds: await ctx.db.query("playerSourceIds").collect(),
    suggestions: (await ctx.db.query("mlbSyncSuggestions").collect()).map(({ _creationTime: _c, ...r }) => r),
  }));
}

describe("collegeHistory: the gates", () => {
  test("a real run needs the arming flag; nothing is fetched or leased", async () => {
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installCfbd();
    await expect(
      t.action(internal.collegeHistory.start, { confirm: CONFIRM, fromSeason: 2024, toSeason: 2024 }),
    ).rejects.toThrow(/not armed/);
    expect(fake).not.toHaveBeenCalled();
    expect(await record(t)).toBeNull();
  });

  test("production (no testing secret) also needs the production phrase", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installCfbd();
    await expect(
      t.action(internal.collegeHistory.start, { confirm: CONFIRM, fromSeason: 2024, toSeason: 2024 }),
    ).rejects.toThrow(/COLLEGE_HISTORY_PROD/);
    expect(fake).not.toHaveBeenCalled();
  });

  test("the flag off starts nothing; seasons before 2004 are refused", async () => {
    vi.stubEnv("COLLEGE_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installCfbd();
    const off = await t.action(internal.collegeHistory.start, { confirm: CONFIRM, fromSeason: 2024, toSeason: 2024 });
    expect(off).toEqual({ started: false, reason: "COLLEGE_SYNC_ENABLED is not true." });
    vi.stubEnv("COLLEGE_SYNC_ENABLED", "true");
    await expect(
      t.action(internal.collegeHistory.start, { confirm: CONFIRM, fromSeason: 2003, toSeason: 2024 }),
    ).rejects.toThrow(/at least 2004/);
    expect(fake).not.toHaveBeenCalled();
  });

  test("the current season is accepted; the year after it is refused", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installCfbd();
    const thisYear = new Date().getUTCFullYear();
    const started = await history(t, { fromSeason: thisYear, toSeason: thisYear, dryRun: true });
    expect(started.started).toBe(true);
    const calls = fake.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    await expect(
      t.action(internal.collegeHistory.start, {
        confirm: CONFIRM,
        fromSeason: thisYear,
        toSeason: thisYear + 1,
        dryRun: true,
      }),
    ).rejects.toThrow(new RegExp(`at most ${thisYear}\\.`));
    expect(fake.mock.calls.length).toBe(calls);
  });

  test("a second run is refused while the lease is held", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("footballSyncState", { pass: "collegeRosters", lease: { runId: "other", expiresAt: Date.now() + 60_000 } }),
    );
    const { fake } = installCfbd();
    const started = await t.action(internal.collegeHistory.start, { confirm: CONFIRM, fromSeason: 2024, toSeason: 2024 });
    expect(started).toEqual({ started: false, reason: "Another college sync run holds the lease." });
    expect(fake).not.toHaveBeenCalled();
  });
});

describe("collegeHistory: a run", () => {
  test("a dry run plans every season and writes nothing but its record", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { paths } = installCfbd();
    const before = await snapshot(t);
    const started = await history(t, { fromSeason: 2024, toSeason: 2025, dryRun: true });
    expect(started.started).toBe(true);
    expect(await snapshot(t)).toEqual(before);
    const r = await record(t);
    expect(r?.history?.dryRun).toBe(true);
    expect(r?.history?.done).toBe(true);
    expect(r?.history?.seasons.map((s) => s.season)).toEqual([2024, 2025]);
    expect(r?.history?.seasons[1].counts.playersCreated).toBeGreaterThan(0);
    expect(r?.leaseHeldUntil).toBeUndefined();
    expect(await storedFiles(t)).toHaveLength(0);
    // Three reads a season, once each.
    expect(paths.filter((p) => p.startsWith("/roster"))).toEqual(["/roster?year=2024", "/roster?year=2025"].map((p) => expect.stringContaining(p)));
  });

  test("a roster team string of any length is kept at 80 characters, and two seasons with the same long name merge in the record", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const long = `Ghost ${"x".repeat(10_000)}`;
    const withGhost = (file: string, id: string) => [
      ...fixture(file),
      { id, firstName: "Gus", lastName: "Hollowell", team: long, year: 2025, position: "QB" },
    ];
    installCfbd({
      bodies: {
        "/roster?year=2024": withGhost("roster_2024.json", "9400001"),
        "/roster?year=2025": withGhost("roster_2025.json", "9400002"),
      },
    });
    await history(t, { fromSeason: 2024, toSeason: 2025, dryRun: true });
    const r = await record(t);
    const ghosts = (r?.history?.unmatched ?? []).filter((u) => u.team.startsWith("Ghost "));
    expect(ghosts).toHaveLength(1);
    expect(ghosts[0].team).toBe(long.slice(0, 80));
    expect(ghosts[0]).toMatchObject({ firstSeason: 2024, lastSeason: 2025, rows: 2 });
  });

  test("per-team phases: each linked team is planned and applied in turn; the record keeps the unlinked schools", async () => {
    const t = convexTest(schema, modules);
    const { teamOf } = await seedWorld(t);
    installCfbd();
    await history(t, { fromSeason: 2025, toSeason: 2025 });
    const r = await record(t);
    expect(r?.history?.done).toBe(true);
    expect(r?.history?.cursor).toBe(2025);
    expect(r?.lastRun?.outcome).toBe("ok");
    const season = r?.history?.seasons[0];
    expect(season?.teams).toBe(Object.keys(LINKED).length);
    expect(season?.counts.playersCreated).toBeGreaterThan(0);
    expect(r?.history?.waiting.map((w) => w.school)).toContain("Westmarrow Tech");
    expect(r?.history?.unmatched.map((u) => u.team)).toContain("Vanished State");

    const dexter = await holderOf(t, "cfbdAthleteId", "9000001");
    expect(dexter?.teamYears).toEqual([{ teamId: teamOf[9000101], fromYear: 2025, toYear: 2025 }]);
    const barnaby = await holderOf(t, "cfbdCoachId", "9200001");
    expect(barnaby?.teamYears).toEqual([{ teamId: teamOf[9000101], fromYear: 2025, toYear: 2025, role: "manager" }]);
    expect(await holderOf(t, "cfbdCoachId", "9200006")).toBeNull();
    expect(await holderOf(t, "cfbdAthleteId", "9100030")).toBeNull();
    expect(await storedFiles(t)).toHaveLength(0);
    expect(r?.leaseHeldUntil).toBeUndefined();
  });

  test("resumes from the cursor: season 2 of a run picks up where the record stopped, and a rerun writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { teamOf } = await seedWorld(t);
    const { paths } = installCfbd();
    await history(t, { fromSeason: 2024, toSeason: 2024 });
    const first = await record(t);
    expect(first?.history?.cursor).toBe(2024);
    expect(paths.some((p) => p.includes("year=2025"))).toBe(false);
    const dexterAfter2024 = await holderOf(t, "cfbdAthleteId", "9000001");
    expect(dexterAfter2024?.teamYears).toEqual([{ teamId: teamOf[9000101], fromYear: 2024, toYear: 2024 }]);

    await history(t, { fromSeason: (first?.history?.cursor ?? 0) + 1, toSeason: 2025, loadStartedAt: first?.history?.loadStartedAt });
    const second = await record(t);
    expect(second?.history?.cursor).toBe(2025);
    expect(second?.history?.seasons.map((s) => s.season)).toEqual([2025]);
    // His 2025 season is a new year beside 2024 (two adjoining years merge to one stint).
    const dexter = await holderOf(t, "cfbdAthleteId", "9000001");
    expect(dexter?.teamYears).toEqual([{ teamId: teamOf[9000101], fromYear: 2024, toYear: 2025 }]);

    const before = await snapshot(t);
    await history(t, { fromSeason: 2024, toSeason: 2025 });
    expect(await snapshot(t)).toEqual(before);
  });

  test("a step resumed at a team offset walks only the teams from there", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installCfbd();
    const now = Date.now();
    const runId = "cl-resume-test";
    expect((await t.mutation(internal.collegeSyncWrites.takeLease, { runId, now })).ok).toBe(true);
    await t.action(internal.collegeHistory.step, {
      run: { runId, startedAt: now, loadStartedAt: now, dryRun: false, fromSeason: 2025, toSeason: 2025 },
      pos: { season: 2025, offset: 1 },
      state: { seasons: [], waiting: [], unmatched: [], totals: {}, failures: [] },
    });
    await settle(t);
    // Team 9000101 is the first unit: skipped. Team 9000102 onward is walked.
    expect(await holderOf(t, "cfbdAthleteId", "9000001")).toBeNull();
    expect(await holderOf(t, "cfbdAthleteId", "9000007")).not.toBeNull();
    expect(await storedFiles(t)).toHaveLength(0);
  });

  test("a season of many creates does not halt: the cap holds per team, not per season", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const real = { ...CARRY_CAPS };
    CARRY_CAPS.planned = 6;
    try {
      const teams = ["Northern Plinth", "Pemberly Mesa", "Cragmoor State", "Mossgate", "Gadsby Union"];
      const many = teams.flatMap((team, ti) =>
        Array.from({ length: 4 }, (_, i) => ({
          id: String(9400000 + ti * 10 + i),
          firstName: `Many${"abcd"[i]}${"abcde"[ti]}`,
          lastName: "Fixture",
          team,
          year: 2025,
        })),
      );
      installCfbd({ bodies: { "/roster?year=2025": many } });
      await history(t, { fromSeason: 2025, toSeason: 2025 });
      const r = await record(t);
      expect(r?.history?.seasons[0].outcome).not.toBe("failed");
      // 20 players and 7 head coaches: past the lowered cap of 6, in one season.
      expect(r?.history?.seasons[0].counts.playersCreated).toBe(27);
      expect(await holderOf(t, "cfbdAthleteId", "9400043")).not.toBeNull();
    } finally {
      Object.assign(CARRY_CAPS, real);
    }
  });

  test("NEO-846: a player linked to both CFBD ids on one roster raises no question, and each season is on file once", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const zed = await t.run(async (ctx) => {
      const id = await ctx.db.insert("players", {
        name: "Zed Yarrowby",
        nameNormalized: "yarrowby zed",
        sportId,
        lastUpdated: 1_700_000_000_000,
      });
      for (const value of ["9500010", "9500011"]) {
        await ctx.db.insert("playerSourceIds", { playerId: id, slot: "cfbdAthleteId", value });
      }
      return id;
    });
    const twice = ["9500010", "9500011"].map((id) => ({
      id,
      firstName: "Zed",
      lastName: "Yarrowby",
      team: "Northern Plinth",
    }));
    installCfbd({ bodies: { "/roster?year=2024": twice, "/roster?year=2025": twice } });
    await history(t, { fromSeason: 2024, toSeason: 2025 });
    const asked = await t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => r.targetId === zed),
    );
    expect(asked).toEqual([]);
    expect((await t.run(async (ctx) => ctx.db.get(zed)))?.teamYears).toEqual([
      { teamId: teamOf[9000101], fromYear: 2024, toYear: 2025 },
    ]);
    const seasons = (await record(t))?.history?.seasons ?? [];
    expect(seasons).toHaveLength(2);
    for (const s of seasons) {
      expect(s.counts.suggestionsRaised ?? 0).toBe(0);
      expect(s.counts.held ?? 0).toBe(0);
    }
  });

  test("NEO-846: beside his two linked rows, a third row that reaches him only by name is the only one asked about", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const zed = await t.run(async (ctx) => {
      const id = await ctx.db.insert("players", {
        name: "Zed Yarrowby",
        nameNormalized: "yarrowby zed",
        sportId,
        teamYears: [{ teamId: teamOf[9000101], fromYear: 2023, toYear: 2023 }],
        lastUpdated: 1_700_000_000_000,
      });
      for (const value of ["9500010", "9500011"]) {
        await ctx.db.insert("playerSourceIds", { playerId: id, slot: "cfbdAthleteId", value });
      }
      return id;
    });
    const rows = ["9500010", "9500011", "9500012"].map((id) => ({
      id,
      firstName: "Zed",
      lastName: "Yarrowby",
      team: "Northern Plinth",
    }));
    installCfbd({ bodies: { "/roster?year=2024": rows } });
    await history(t, { fromSeason: 2024, toSeason: 2024 });
    const asked = await t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => r.targetId === zed),
    );
    expect(asked.map((r) => (r.kind === "playerIdentity" ? r.sourceId?.value : r.kind))).toEqual(["9500012"]);
    expect((await t.run(async (ctx) => ctx.db.get(zed)))?.teamYears).toEqual([
      { teamId: teamOf[9000101], fromYear: 2023, toYear: 2024 },
    ]);
  });

  test("a failed season read stops the run and leaves the cursor at the last good season", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installCfbd({ fail: (p) => p.startsWith("/roster?year=2025") });
    await history(t, { fromSeason: 2024, toSeason: 2025 });
    const r = await record(t);
    expect(r?.lastRun?.outcome).toBe("failed");
    expect(r?.history?.cursor).toBe(2024);
    expect(r?.history?.done).toBe(true);
    expect(await storedFiles(t)).toHaveLength(0);
    expect(r?.leaseHeldUntil).toBeUndefined();
  });
  test("NEO-817: a coach CFBD lists under a new id never takes it in a history run (only the nightly swaps)", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    // The state the nightly swaps on: one namesake holding another coach id, a manager stint covering the season, the old id off the team's list.
    const mavis = await t.run(async (ctx) => {
      const id = await ctx.db.insert("players", {
        name: "Mavis Stonebrook",
        nameNormalized: "mavis stonebrook",
        sportId,
        teamYears: [{ teamId: teamOf[9000104], fromYear: 2024, toYear: 2025, role: "manager" }],
        lastUpdated: 1_700_000_000_000,
      });
      await ctx.db.insert("playerSourceIds", { playerId: id, slot: "cfbdCoachId", value: "9200050" });
      return id;
    });
    installCfbd();
    await history(t, { fromSeason: 2025, toSeason: 2025 });
    expect(await holderOf(t, "cfbdCoachId", "9200005")).toBeNull();
    expect((await holderOf(t, "cfbdCoachId", "9200050"))?._id).toBe(mavis);
    for (const s of (await record(t))?.history?.seasons ?? []) expect(s.counts.idsSwapped ?? 0).toBe(0);
  });
});
