/**
 * NEO-771 (S5, D18) — the one-time NFL head-coach history on convex-test, with
 * games.csv answered from the synthetic fixture (`fetch` stubbed; no network).
 * 2025 in the fixture: ARI changes coach mid-season (Barnaby Thistlewood weeks
 * 1-5, Cornelius Ashgrove from week 6 and the postseason), and BAL's coach
 * Hollis Tumbleweed shares his name with a player.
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
import { linkPlayerSourceId, sourceIdsOfPlayer } from "./lib/playerSourceIds";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
const CODES = ["ARI", "ATL", "BAL", "CHI", "DAL", "LA", "LV"];

function installGames(fail = false) {
  const body = fs.readFileSync(path.join(__dirname, "lib", "footballSync", "__fixtures__", "games.csv"), "utf8");
  const fake = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (!fail && url.pathname.endsWith("/games.csv")) {
      return new Response(body, { status: 200, headers: { "content-type": "text/csv" } });
    }
    return new Response("nope", { status: 404 });
  });
  vi.stubGlobal("fetch", fake);
  return fake;
}

beforeEach(() => {
  vi.stubEnv("FOOTBALL_SYNC_ENABLED", "true");
  vi.stubEnv("ALLOW_BULK_LOAD", "true");
  vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Football",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const teamOf: Record<string, Id<"teams">> = {};
    for (const code of CODES) {
      const name = `Fixture ${code}`;
      teamOf[code] = await ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        externalIds: { nflverseTeam: code },
        lastUpdated: 1_700_000_000_000,
      });
    }
    // Hollis Tumbleweed, the player: the coach of the same name is asked about.
    const hollis = await ctx.db.insert("players", {
      name: "Hollis Tumbleweed",
      nameNormalized: normalizePlayerName("Hollis Tumbleweed"),
      sportId,
      lastUpdated: 1_700_000_000_000,
    });
    return { sportId, teamOf, hollis };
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
  throw new Error("The history chain did not finish.");
}

async function run(
  t: T,
  args: { fromSeason: number; toSeason: number; dryRun?: boolean; loadStartedAt?: number },
) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = await t.action(internal.footballCoachHistory.start, { confirm: "BULK_LOAD", ...args });
  await settle(t);
  return started;
}

const record = (t: T) => t.query(internal.footballSyncWrites.readCoachHistory, {});

const coachOf = (t: T, coach: string) =>
  t.run(async (ctx) => {
    const rows = await ctx.db
      .query("playerSourceIds")
      .withIndex("by_slot_and_value", (q) => q.eq("slot", "nflverseCoach").eq("value", coach))
      .collect();
    return rows.length === 1 ? await ctx.db.get(rows[0].playerId) : null;
  });

const tables = (t: T) =>
  t.run(async (ctx) => ({
    players: await ctx.db.query("players").collect(),
    sourceIds: await ctx.db.query("playerSourceIds").collect(),
    suggestions: (await ctx.db.query("mlbSyncSuggestions").collect()).length,
  }));

describe("footballCoachHistory", () => {
  test("refuses unarmed, out-of-range seasons, and the current season", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installGames();
    await expect(
      t.action(internal.footballCoachHistory.start, { confirm: "nope", fromSeason: 2025, toSeason: 2025 }),
    ).rejects.toThrow();
    await expect(
      t.action(internal.footballCoachHistory.start, { confirm: "BULK_LOAD", fromSeason: 1998, toSeason: 2000 }),
    ).rejects.toThrow(/at least 1999/);
    const thisYear = new Date().getUTCFullYear();
    await expect(
      t.action(internal.footballCoachHistory.start, { confirm: "BULK_LOAD", fromSeason: 2025, toSeason: thisYear }),
    ).rejects.toThrow(/at most/);
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(
      t.action(internal.footballCoachHistory.start, { confirm: "BULK_LOAD", fromSeason: 2025, toSeason: 2025 }),
    ).rejects.toThrow(/FOOTBALL_HISTORY_PROD/);
  });

  test("a dry run writes nothing but its record", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installGames();
    const before = await tables(t);
    expect((await run(t, { fromSeason: 2025, toSeason: 2025, dryRun: true })).started).toBe(true);
    expect(await tables(t)).toEqual(before);
    const r = await record(t);
    expect(r?.history).toMatchObject({ done: true, cursor: 2025, dryRun: true });
    expect(r?.history?.seasons[0]).toMatchObject({ season: 2025, outcome: "ok", gamesRead: 8 });
    expect(r?.lastRun?.counts.created).toBeGreaterThan(0);
  });

  test("writes each season's coaches (an interim swap is two stints), asks about a shared name, and a rerun writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { teamOf, hollis } = await seedWorld(t);
    installGames();
    await run(t, { fromSeason: 2024, toSeason: 2025 });
    const barnaby = await coachOf(t, "Barnaby Thistlewood");
    const cornelius = await coachOf(t, "Cornelius Ashgrove");
    expect(barnaby?.teamYears).toEqual([{ teamId: teamOf.ARI, fromYear: 2025, toYear: 2025, role: "manager" }]);
    expect(cornelius?.teamYears).toEqual([{ teamId: teamOf.ARI, fromYear: 2025, toYear: 2025, role: "manager" }]);
    expect(barnaby?._id).not.toBe(cornelius?._id);
    // Never linked by name: a question, no stint on the player.
    expect(await coachOf(t, "Hollis Tumbleweed")).toBeNull();
    const question = await t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect()).find((r) => r.targetId === hollis),
    );
    expect(question).toMatchObject({
      kind: "playerIdentity",
      syncSource: "nflverse",
      source: "manager",
      rosterTeamId: teamOf.BAL,
      weeks: { first: 6, last: 19 },
    });
    const r = await record(t);
    expect(r?.history).toMatchObject({ done: true, cursor: 2025, dryRun: false });
    expect(r?.history?.seasons.map((s) => [s.season, s.outcome])).toEqual([
      [2024, "ok"],
      [2025, "ok"],
    ]);
    expect(r?.leaseHeldUntil).toBeUndefined();

    const before = await tables(t);
    await run(t, { fromSeason: 2025, toSeason: 2025 });
    expect(await tables(t)).toEqual(before);
    const again = await record(t);
    expect(again?.lastRun?.counts).toMatchObject({ created: 0, updated: 0, raised: 0 });
  });

  test("resumes at cursor + 1 with the first run's loadStartedAt", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installGames();
    await run(t, { fromSeason: 2023, toSeason: 2024 });
    const first = await record(t);
    expect(first?.history?.cursor).toBe(2024);
    const loadStartedAt = first!.history!.loadStartedAt;
    expect(await coachOf(t, "Barnaby Thistlewood")).toBeNull();

    await run(t, { fromSeason: first!.history!.cursor! + 1, toSeason: 2025, loadStartedAt });
    const resumed = await record(t);
    expect(resumed?.history).toMatchObject({ fromSeason: 2025, cursor: 2025, done: true, loadStartedAt });
    expect((await coachOf(t, "Barnaby Thistlewood"))?.name).toBe("Barnaby Thistlewood");
  });

  test("a failed games.csv read writes nothing and fails the run", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installGames(true);
    const before = await tables(t);
    await run(t, { fromSeason: 2025, toSeason: 2025 });
    expect(await tables(t)).toEqual(before);
    const r = await record(t);
    expect(r?.lastRun?.outcome).toBe("failed");
    expect(r?.history?.done).toBe(true);
    expect(r?.leaseHeldUntil).toBeUndefined();
  });
  // NEO-817: the history run never takes a newer id. Only the nightly sends the
  // team's fetched list, and without it a changed key is asked about as before.
  test("a coach NB holds under another spelling, with the season already covered, is asked about, never given the new key", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const mine = await t.run(async (ctx) => {
      const id = await ctx.db.insert("players", {
        name: "Barnaby Thistlewood",
        nameNormalized: normalizePlayerName("Barnaby Thistlewood"),
        sportId,
        birthYear: 1966,
        teamYears: [{ teamId: teamOf.ARI, fromYear: 2025, toYear: 2025, role: "manager" }],
        lastUpdated: 1_700_000_000_000,
      });
      await linkPlayerSourceId(ctx, id, "nflverseCoach", "B. Thistlewood");
      return id;
    });
    installGames();
    await run(t, { fromSeason: 2025, toSeason: 2025 });
    expect((await t.run((ctx) => sourceIdsOfPlayer(ctx, mine))).nflverseCoach).toBe("B. Thistlewood");
    expect(await coachOf(t, "Barnaby Thistlewood")).toBeNull();
    const asked = await t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => r.targetId === mine),
    );
    expect(asked).toHaveLength(1);
  });
});
