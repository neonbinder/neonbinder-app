/**
 * NEO-834 — `basketballSyncState` stores one pass of one league per row, with
 * its history records where they belong, and the basketball sport row is found
 * the way the other nights find theirs.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../../schema";
import { basketballSportId, findBasketballSportId } from "./sportRow";
import { COLLEGE_BASKETBALL_LEASE_PASS } from "./state";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../../**/*.*s");

const PASSES = [
  "nbaRosters",
  "wnbaRosters",
  "nbaCoaches",
  "wnbaCoaches",
  "nbaCoachHistory",
  "wnbaCoachHistory",
  "wnbaRosterHistory",
  "mcbbRosters",
  "wcbbRosters",
  "mcbbCoaches",
  "wcbbCoaches",
  "mcbbRosterHistory",
  "wcbbRosterHistory",
] as const;

describe("basketballSyncState", () => {
  test("each pass is its own row, read by by_pass; an unknown pass is refused", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (const pass of PASSES) await ctx.db.insert("basketballSyncState", { pass });
    });
    const found = await t.run(async (ctx) =>
      ctx.db
        .query("basketballSyncState")
        .withIndex("by_pass", (q) => q.eq("pass", "wnbaCoaches"))
        .collect(),
    );
    expect(found.map((r) => r.pass)).toEqual(["wnbaCoaches"]);
    await expect(
      t.run(async (ctx) =>
        ctx.db.insert("basketballSyncState", { pass: "nflRosters" as unknown as "nbaRosters" }),
      ),
    ).rejects.toThrow();
  });

  test("lastRun carries the stint year and ESPN's own season label, the lease and both histories fit", async () => {
    const t = convexTest(schema, modules);
    const id = await t.run(async (ctx) =>
      ctx.db.insert("basketballSyncState", {
        pass: "nbaRosters",
        lastSuccessStartedAt: 1,
        lastRun: {
          startedAt: 1,
          finishedAt: 2,
          outcome: "ok",
          counts: { fetched: 1, created: 0, updated: 0, raised: 0, cleared: 0, failedFetches: 0 },
          season: 2026,
          sourceSeason: 2027,
        },
        lease: { runId: "r", expiresAt: 3 },
      }),
    );
    expect((await t.run(async (ctx) => ctx.db.get(id)))?.lastRun).toMatchObject({
      season: 2026,
      sourceSeason: 2027,
    });
    const head = { runId: "r", fromSeason: 2000, toSeason: 2001, dryRun: true, loadStartedAt: 1, done: false };
    await t.run(async (ctx) => {
      await ctx.db.insert("basketballSyncState", {
        pass: "nbaCoachHistory",
        coachHistory: {
          ...head,
          cursor: 2000,
          seasons: [
            { season: 2000, sourceSeason: 2001, outcome: "ok", teamsRead: 29, coachTeamSeasons: 30, counts: {}, failures: [] },
          ],
          skipped: [{ season: 2000, espnTeamId: "9100003", coach: "Quill Ferrent", reason: "no team row" }],
          skippedTotal: 1,
        },
      });
      await ctx.db.insert("basketballSyncState", {
        pass: "wnbaRosterHistory",
        wnbaRosterHistory: {
          ...head,
          seasons: [{ season: 2000, outcome: "partial", rosterRows: 180, teams: 16, counts: {}, failures: ["x"] }],
          waiting: [{ espnTeamId: "9200003", team: "Fixture Vasquells", firstSeason: 2000, lastSeason: 2001, rows: 12 }],
          waitingTotal: 1,
        },
      });
    });
    expect(await t.run(async (ctx) => ctx.db.query("basketballSyncState").collect())).toHaveLength(3);
  });
});

describe("basketballSyncState: the college rows (NEO-835)", () => {
  test("the lease row stores the label in both season fields, the college lease and the staged blob", async () => {
    const t = convexTest(schema, modules);
    const { id, storageId } = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["rows"]));
      const id = await ctx.db.insert("basketballSyncState", {
        pass: COLLEGE_BASKETBALL_LEASE_PASS,
        lastRun: {
          startedAt: 1,
          finishedAt: 2,
          outcome: "ok",
          counts: { fetched: 1, created: 0, updated: 0, raised: 0, cleared: 0, failedFetches: 0 },
          season: 2027,
          sourceSeason: 2027,
        },
        lease: { runId: "r", expiresAt: 3 },
        stagedBlob: { runId: "r", storageId },
      });
      return { id, storageId };
    });
    const row = await t.run(async (ctx) => ctx.db.get(id));
    expect(row?.pass).toBe("mcbbRosters");
    expect(row?.lastRun?.season).toBe(2027);
    expect(row?.lastRun?.sourceSeason).toBe(row?.lastRun?.season);
    expect(row?.lease).toEqual({ runId: "r", expiresAt: 3 });
    expect(row?.stagedBlob).toEqual({ runId: "r", storageId });
  });

  test("each college history row holds its own record", async () => {
    const t = convexTest(schema, modules);
    const record = (rosterRows: number) => ({
      runId: "r",
      fromSeason: 2003,
      toSeason: 2026,
      dryRun: false,
      loadStartedAt: 1,
      cursor: 2003,
      done: false,
      seasons: [{ season: 2003, outcome: "ok" as const, rosterRows, teams: 330, counts: {}, failures: [] }],
      waiting: [{ espnTeamId: "9300003", team: "Fixture State Herons", firstSeason: 2003, lastSeason: 2004, rows: 12 }],
      waitingTotal: 1,
    });
    await t.run(async (ctx) => {
      await ctx.db.insert("basketballSyncState", { pass: "mcbbRosterHistory", collegeRosterHistory: record(4800) });
      await ctx.db.insert("basketballSyncState", { pass: "wcbbRosterHistory", collegeRosterHistory: record(4500) });
    });
    const read = (pass: "mcbbRosterHistory" | "wcbbRosterHistory") =>
      t.run(async (ctx) =>
        ctx.db.query("basketballSyncState").withIndex("by_pass", (q) => q.eq("pass", pass)).unique(),
      );
    expect((await read("mcbbRosterHistory"))?.collegeRosterHistory).toEqual(record(4800));
    expect((await read("wcbbRosterHistory"))?.collegeRosterHistory).toEqual(record(4500));
  });
});

describe("basketball sport row", () => {
  test("found case-insensitively among other sports; none is null for the read and a refusal for the write", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      expect(await findBasketballSportId(ctx)).toBeNull();
      await expect(basketballSportId(ctx)).rejects.toThrow(/No "basketball" sport row/);
    });
    const ids = await t.run(async (ctx) => {
      const make = (value: string) =>
        ctx.db.insert("selectorOptions", {
          level: "sport",
          value,
          platformData: {},
          children: [],
          lastUpdated: 1,
        });
      return { football: await make("Football"), basketball: await make(" Basketball ") };
    });
    await t.run(async (ctx) => {
      expect(await findBasketballSportId(ctx)).toBe(ids.basketball);
      expect(await basketballSportId(ctx)).toBe(ids.basketball);
    });
  });
});
