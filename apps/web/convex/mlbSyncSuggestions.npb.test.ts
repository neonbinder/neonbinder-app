/**
 * NEO-827 — the npb.jp twin of `mlbSyncSuggestions.college.test.ts`: the `npb`
 * seeds, approve and dismiss on an NPB-keyed identity question (the label reads
 * "NPB"), the source-scoped sweep under `NPB_SYNC_ENABLED`, and Remove Sync
 * Links on a player holding an npb.jp id.
 *
 * Every test asserts the rows left behind. Ids are synthetic (start "99").
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId } from "./lib/playerSourceIds";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };
const S = new Date().getUTCFullYear();
type T = ReturnType<typeof convexTest>;

beforeEach(() => {
  vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
  vi.stubEnv("NPB_SYNC_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const team = await ctx.db.insert("teams", {
      name: "Fixture Owls",
      nameNormalized: normalizeTeamName("Fixture Owls"),
      sportId,
      externalIds: { npbTeamCode: "9900001" },
      lastUpdated: 1_700_000_000_000,
    });
    const player = (name: string, extra: Record<string, unknown> = {}) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalizePlayerName(name),
        sportId,
        lastUpdated: 1_700_000_000_000,
        ...extra,
      });
    const quill = await player("Quill Ferrent");
    const other = await player("Mara Ferrent");
    return { sportId, team, quill, other };
  });
}

const rows = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const slotsOf = (t: T, playerId: Id<"players">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("playerSourceIds").collect())
      .filter((r) => r.playerId === playerId)
      .map((r) => [r.slot, r.value]),
  );

describe("seedMyTestFootballSuggestion: npb", () => {
  test("plants a name question and an identity question as NPB's", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const admin = t.withIdentity(ADMIN);
    await admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      kind: "playerName",
      targetName: "Quill Ferrent",
      season: S,
      syncSource: "npb",
      sourceName: "Quill Ferrant",
    });
    await admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      kind: "playerIdentity",
      targetName: "Mara Ferrent",
      season: S,
      syncSource: "npb",
      sourceName: "Mara Ferrent",
      npbPlayerId: "99000007",
      rosterTeamName: "Fixture Owls",
    });
    const all = await rows(t);
    expect(all).toHaveLength(2);
    expect(all.find((r) => r.kind === "playerName")).toMatchObject({
      targetId: w.quill,
      syncSource: "npb",
      mlbName: "Quill Ferrant",
    });
    expect(all.find((r) => r.kind === "playerIdentity")).toMatchObject({
      targetId: w.other,
      syncSource: "npb",
      sourceId: { slot: "npbPlayerId", value: "99000007" },
      rosterTeamId: w.team,
    });
  });

  test("refuses ids outside the fixture range, football keys, weeks, and a missing id", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const admin = t.withIdentity(ADMIN);
    const base = {
      kind: "playerIdentity" as const,
      targetName: "Quill Ferrent",
      season: S,
      sourceName: "Q F",
      syncSource: "npb" as const,
    };
    const seed = (extra: object) => admin.mutation(api.testing.seedMyTestFootballSuggestion, { ...base, ...extra });
    await expect(seed({ npbPlayerId: "11033811" })).rejects.toThrow(/must start with 99/);
    await expect(seed({ npbPlayerId: "99000007", weeks: { first: 1, last: 2 } })).rejects.toThrow(/takes npbPlayerId only/);
    await expect(seed({ npbPlayerId: "99000007", gsisId: "00-0090001" })).rejects.toThrow(/takes npbPlayerId only/);
    await expect(seed({})).rejects.toThrow(/needs npbPlayerId/);
    await expect(
      admin.mutation(api.testing.seedMyTestFootballSuggestion, { ...base, syncSource: undefined, npbPlayerId: "99000001" }),
    ).rejects.toThrow(/needs syncSource npb/);
    expect(await rows(t)).toHaveLength(0);
  });
});

describe("seedMyTestFootballLinks: npb ids", () => {
  test("links a player's npb.jp id and a team's npb.jp code, fixture range only", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const admin = t.withIdentity(ADMIN);
    await admin.mutation(api.testing.seedMyTestFootballLinks, {
      player: { name: "Quill Ferrent", npbPlayerId: "99000011" },
      team: { name: "Fixture Owls", npbTeamCode: "9900002" },
    });
    expect(await slotsOf(t, w.quill)).toEqual([["npbPlayerId", "99000011"]]);
    const team = await t.run((ctx) => ctx.db.get(w.team));
    expect(team?.externalIds?.npbTeamCode).toBe("9900002");
    await expect(
      admin.mutation(api.testing.seedMyTestFootballLinks, { player: { name: "Quill Ferrent", npbPlayerId: "11033811" } }),
    ).rejects.toThrow(/must start with 99/);
    await expect(
      admin.mutation(api.testing.seedMyTestFootballLinks, { team: { name: "Fixture Owls", npbTeamCode: "1947001" } }),
    ).rejects.toThrow(/must start with 99/);
  });
});

describe("npb identity questions", () => {
  const plant = (t: T, npbPlayerId = "99000001") =>
    t.withIdentity(ADMIN).mutation(api.testing.seedMyTestFootballSuggestion, {
      kind: "playerIdentity",
      targetName: "Quill Ferrent",
      season: S,
      syncSource: "npb",
      sourceName: "Quill Ferrent",
      sourceBirthDate: "1999-03-14",
      npbPlayerId,
      otherPlayerNames: ["Mara Ferrent"],
      rosterTeamName: "Fixture Owls",
    });

  test("approving 'same as' links the npb.jp id and writes the roster stint", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t);
    const [row] = await rows(t);
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.quill });
    expect(res).toMatchObject({ status: "approved", playerId: w.quill });
    expect(await slotsOf(t, w.quill)).toEqual([["npbPlayerId", "99000001"]]);
    const quill = await t.run(async (ctx) => ctx.db.get(w.quill));
    expect(quill?.teamYears).toEqual([{ teamId: w.team, fromYear: S, toYear: S }]);
    expect(await rows(t)).toHaveLength(0);
  });

  test("a player already holding a different npb.jp id is refused, nothing written", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t);
    const [row] = await rows(t);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.quill, "npbPlayerId", "99000002");
    });
    await expect(
      t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.quill }),
    ).rejects.toThrow();
    expect(await slotsOf(t, w.quill)).toEqual([["npbPlayerId", "99000002"]]);
  });

  test("a holder outside baseball: 'same as' adds baseball to him, never football", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { hockey, football } = await t.run(async (ctx) => {
      const make = (value: string) =>
        ctx.db.insert("selectorOptions", {
          level: "sport",
          value,
          platformData: {},
          children: [],
          lastUpdated: 1_700_000_000_000,
        });
      // A football row exists too: a wrong pick would find it.
      return { hockey: await make("Hockey"), football: await make("Football") };
    });
    const holder = await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Quill Skater",
        nameNormalized: normalizePlayerName("Quill Skater"),
        sportId: hockey,
        lastUpdated: 1_700_000_000_000,
      }),
    );
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, holder, "npbPlayerId", "99000001");
    });
    await t.withIdentity(ADMIN).mutation(api.testing.seedMyTestFootballSuggestion, {
      kind: "playerIdentity",
      targetName: "Quill Skater",
      season: S,
      syncSource: "npb",
      reason: "holderOutsideSport",
      sourceName: "Quill Skater",
      npbPlayerId: "99000001",
    });
    const [row] = await rows(t);
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: holder });
    expect(res).toMatchObject({ status: "approved", playerId: holder });
    const sports = await t.run(async (ctx) =>
      (await ctx.db.query("playerSports").collect())
        .filter((r) => r.playerId === holder)
        .map((r) => r.sportId),
    );
    expect(sports).toContain(w.sportId);
    expect(sports).not.toContain(football);
    expect(await rows(t)).toHaveLength(0);
  });

  test("a question whose id another player now holds is stale; only the npb sweep clears it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t);
    const [row] = await rows(t);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.other, "npbPlayerId", "99000001");
    });
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.quill });
    expect(res.status).toBe("stale");

    vi.stubEnv("MLB_SYNC_ENABLED", "true");
    vi.stubEnv("FOOTBALL_SYNC_ENABLED", "true");
    vi.stubEnv("COLLEGE_SYNC_ENABLED", "true");
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, {});
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "nflverse" });
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "cfbd" });
    expect(await rows(t)).toHaveLength(1);
    const swept = await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "npb" });
    expect(swept.cleared).toBe(1);
    expect(await rows(t)).toHaveLength(0);
  });

  test("the npb sweep refuses without its flag, and no other flag stands in for it", async () => {
    vi.stubEnv("NPB_SYNC_ENABLED", "");
    vi.stubEnv("MLB_SYNC_ENABLED", "true");
    vi.stubEnv("FOOTBALL_SYNC_ENABLED", "true");
    vi.stubEnv("COLLEGE_SYNC_ENABLED", "true");
    const t = convexTest(schema, modules);
    await expect(t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "npb" })).rejects.toThrow(
      /NPB_SYNC_ENABLED/,
    );
  });

  test("dismissing removes the question and writes nothing else", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t);
    const [row] = await rows(t);
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: row._id });
    expect(res.status).toBe("dismissed");
    expect(await rows(t)).toHaveLength(0);
    expect(await slotsOf(t, w.quill)).toEqual([]);
  });
});

describe("removeSyncLinks: npb links (NEO-827)", () => {
  async function linked(t: T) {
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, {
        birthDate: "1999-03-14",
        birthYear: 1999,
        teamYears: [{ teamId: w.team, fromYear: S, toYear: S }],
      });
      await linkPlayerSourceId(ctx, w.quill, "npbPlayerId", "99000001");
    });
    return w;
  }

  test("the npb.jp id comes off with its season's stint and asks who the roster person is, in baseball", async () => {
    const t = convexTest(schema, modules);
    const w = await linked(t);
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.quill });
    expect(preview).toEqual({
      birthDate: "1999-03-14",
      birthYear: 1999,
      stints: [expect.objectContaining({ fromYear: S, toYear: S })],
    });
    expect(JSON.stringify(preview)).not.toContain("99000001");
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.team, fromYear: S, toYear: S }] },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect(await slotsOf(t, w.quill)).toEqual([]);
    const quill = await t.run(async (ctx) => ctx.db.get(w.quill));
    expect(quill?.teamYears).toBeUndefined();
    const [q] = await rows(t);
    expect(q).toMatchObject({
      kind: "playerIdentity",
      targetId: w.quill,
      syncSource: "npb",
      reason: "nameTie",
      sourceId: { slot: "npbPlayerId", value: "99000001" },
      rosterTeamId: w.team,
    });
    expect(q.otherPlayerIds).toEqual([]);
  });

  test("the question's choices are the baseball namesakes", async () => {
    const t = convexTest(schema, modules);
    const w = await linked(t);
    const namesake = await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Quill Ferrent",
        nameNormalized: normalizePlayerName("Quill Ferrent"),
        sportId: w.sportId,
        lastUpdated: 1_700_000_000_000,
      }),
    );
    await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.team, fromYear: S, toYear: S }] },
    });
    const [q] = await rows(t);
    expect(q.otherPlayerIds).toEqual([namesake]);
  });

  test("takes back the season the npb night last read", async () => {
    const t = convexTest(schema, modules);
    const w = await linked(t);
    const last = S - 1;
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, { teamYears: [{ teamId: w.team, fromYear: last, toYear: last }] });
      await ctx.db.insert("npbSyncState", {
        pass: "npbRosters",
        lastRun: {
          startedAt: 1,
          season: last,
          counts: { fetched: 0, created: 0, updated: 0, raised: 0, cleared: 0, failedFetches: 0 },
        },
      });
    });
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.quill });
    expect(preview?.stints).toEqual([expect.objectContaining({ fromYear: last, toYear: last })]);
  });

  test("a player with an NFL id and an npb.jp id loses both in one write and is asked both ways", async () => {
    const t = convexTest(schema, modules);
    const w = await linked(t);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.quill, "gsisId", "00-0090001");
    });
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.team, fromYear: S, toYear: S }] },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect(await slotsOf(t, w.quill)).toEqual([]);
    const questions = await rows(t);
    expect(questions.map((r) => [r.syncSource, r.sourceId?.slot, r.sourceId?.value]).sort()).toEqual([
      ["nflverse", "gsisId", "00-0090001"],
      ["npb", "npbPlayerId", "99000001"],
    ]);
  });
});
