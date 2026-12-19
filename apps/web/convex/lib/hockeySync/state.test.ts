/**
 * NEO-907 (H3) - `hockeySyncState`: one row per pass, the lease on the roster
 * row, and the two one-time histories' records, each with what a resume needs.
 * Every id, name and season here is invented.
 */
import { convexTest } from "convex-test";
import { getConvexSize } from "convex/values";
import { describe, expect, test } from "vitest";
import schema from "../../schema";
import { MLB_SYNC_ERROR_MAX } from "../mlbSyncSuggestion";
import { MAX_SOURCE_ID_LENGTH } from "../sourceSlots";
import {
  HOCKEY_HISTORY_FAILURES_MAX,
  HOCKEY_HISTORY_LISTED_MAX,
  HOCKEY_LEASE_PASS,
  type HockeyCoachHistory,
  type HockeyRosterHistory,
  type HockeySyncPass,
} from "./state";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../../**/*.*s");

const PASSES = ["nhlRosters", "nhlDraft", "nhlCoaches", "nhlRosterHistory", "nhlCoachHistory"] as const;

const head = { runId: "r", fromSeason: 2000, toSeason: 2002, dryRun: false, loadStartedAt: 1, done: false };

const rosterHistory: HockeyRosterHistory = {
  ...head,
  cursor: 2000,
  seasons: [
    { season: 2000, sourceSeason: 2001, outcome: "partial", rosterRows: 1200, teams: 30, counts: { failedFetches: 1 }, failures: ["x"] },
  ],
  waiting: [{ nhlTeamId: "901", team: "QFX", firstSeason: 2000, lastSeason: 2000, rows: 31 }],
  waitingTotal: 1,
};

const coachHistory: HockeyCoachHistory = {
  ...head,
  cursor: "24",
  teams: [{ nhlTeamId: "24", outcome: "ok", stints: 9, coachSeasons: 30, counts: {}, failures: [] }],
  skipped: [
    {
      nhlCoachId: "901",
      coach: "Quill Ferrent",
      franchiseId: "90",
      firstSeason: 2000,
      lastSeason: 2009,
      seasons: 7,
      reason: "season-count",
    },
    {
      nhlCoachId: "902",
      coach: "Marlo Vasquell",
      franchiseId: "90",
      firstSeason: 2000,
      lastSeason: 2001,
      seasons: 2,
      reason: "no-team",
      detail: "season 2001",
    },
  ],
  skippedTotal: 2,
  waiting: [{ nhlTeamId: "901", firstSeason: 2000, lastSeason: 2001, rows: 2 }],
  waitingTotal: 1,
};

describe("hockeySyncState", () => {
  test("each pass is its own row, read by by_pass; an unknown pass is refused", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (const pass of PASSES) await ctx.db.insert("hockeySyncState", { pass });
    });
    for (const pass of PASSES) {
      const found = await t.run(async (ctx) =>
        ctx.db
          .query("hockeySyncState")
          .withIndex("by_pass", (q) => q.eq("pass", pass))
          .collect(),
      );
      expect(found.map((r) => r.pass)).toEqual([pass]);
    }
    await expect(
      t.run(async (ctx) => ctx.db.insert("hockeySyncState", { pass: "nbaRosters" as unknown as HockeySyncPass })),
    ).rejects.toThrow();
  });

  test("the roster row holds the lease, and lastRun the stint year beside the file's own label", async () => {
    const t = convexTest(schema, modules);
    const lastRun = {
      startedAt: 1,
      finishedAt: 2,
      outcome: "ok" as const,
      counts: { fetched: 1, created: 0, updated: 0, raised: 0, cleared: 0, failedFetches: 0 },
      season: 2026,
      sourceSeason: 2027,
    };
    const id = await t.run(async (ctx) =>
      ctx.db.insert("hockeySyncState", {
        pass: HOCKEY_LEASE_PASS,
        lastSuccessStartedAt: 1,
        lastRun,
        lease: { runId: "r", expiresAt: 3 },
      }),
    );
    const row = await t.run(async (ctx) => ctx.db.get(id));
    expect(row).toMatchObject({ pass: "nhlRosters", lastRun, lease: { runId: "r", expiresAt: 3 } });
  });

  test("each history row holds its own record: rosters resume by season, coaches by NHL team id", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await ctx.db.insert("hockeySyncState", { pass: "nhlRosterHistory", rosterHistory });
      await ctx.db.insert("hockeySyncState", { pass: "nhlCoachHistory", coachHistory });
    });
    const read = (pass: HockeySyncPass) =>
      t.run(async (ctx) =>
        ctx.db.query("hockeySyncState").withIndex("by_pass", (q) => q.eq("pass", pass)).unique(),
      );
    expect((await read("nhlRosterHistory"))?.rosterHistory).toEqual(rosterHistory);
    expect((await read("nhlCoachHistory"))?.coachHistory).toEqual(coachHistory);
  });

  test("a coach record with every list full still fits one document", () => {
    const line = "x".repeat(MLB_SYNC_ERROR_MAX);
    const name = "é".repeat(MAX_SOURCE_ID_LENGTH);
    const counts = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`countOfSomething${i}`, i]));
    // One entry per NHL team id; the league has had about 60.
    const full: HockeyCoachHistory = {
      ...coachHistory,
      teams: Array.from({ length: 80 }, (_, i) => ({
        nhlTeamId: String(i + 1),
        outcome: "partial" as const,
        stints: 40,
        coachSeasons: 110,
        counts,
        failures: Array.from({ length: HOCKEY_HISTORY_FAILURES_MAX }, () => line),
      })),
      skipped: Array.from({ length: HOCKEY_HISTORY_LISTED_MAX }, () => ({
        ...coachHistory.skipped[1],
        coach: name,
      })),
      waiting: Array.from({ length: HOCKEY_HISTORY_LISTED_MAX }, () => ({ ...rosterHistory.waiting[0] })),
    };
    expect(getConvexSize(full)).toBeLessThan(1024 * 1024);
  });
});
