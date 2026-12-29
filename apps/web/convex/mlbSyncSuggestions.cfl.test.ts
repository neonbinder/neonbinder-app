/**
 * NEO-1033 — the cfl.ca twin of `mlbSyncSuggestions.npb.test.ts`: the `cfl`
 * seeds, approve on a CFL-keyed identity question, the source-scoped sweep under
 * `CFL_SYNC_ENABLED`, and Remove Sync Links on a player holding a cfl.ca id.
 *
 * Every test asserts the rows left behind. Ids are synthetic (players "99" and
 * six digits, teams "99" and four).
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
  vi.stubEnv("CFL_SYNC_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const make = (value: string) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value,
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
    const sportId = await make("Football");
    // Another sport row exists too: a wrong sport pick would find it.
    const baseballId = await make("Baseball");
    const team = await ctx.db.insert("teams", {
      name: "Fixture Larks",
      nameNormalized: normalizeTeamName("Fixture Larks"),
      sportId,
      externalIds: { cflTeamId: "990001" },
      lastUpdated: 1_700_000_000_000,
    });
    const player = (name: string) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalizePlayerName(name),
        sportId,
        lastUpdated: 1_700_000_000_000,
      });
    const quill = await player("Quill Ferrent");
    const other = await player("Mara Ferrent");
    return { sportId, baseballId, team, quill, other };
  });
}

const rows = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const slotsOf = (t: T, playerId: Id<"players">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("playerSourceIds").collect())
      .filter((r) => r.playerId === playerId)
      .map((r) => [r.slot, r.value]),
  );
const plant = (t: T, cflPlayerId = "99000001") =>
  t.withIdentity(ADMIN).mutation(api.testing.seedMyTestFootballSuggestion, {
    kind: "playerIdentity",
    targetName: "Quill Ferrent",
    season: S,
    syncSource: "cfl",
    sourceName: "Quill Ferrent",
    sourceBirthDate: "1999-03-14",
    cflPlayerId,
    otherPlayerNames: ["Mara Ferrent"],
    rosterTeamName: "Fixture Larks",
  });

describe("seedMyTestFootballSuggestion: cfl", () => {
  test("plants a name question and an identity question as CFL's", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.withIdentity(ADMIN).mutation(api.testing.seedMyTestFootballSuggestion, {
      kind: "playerName",
      targetName: "Mara Ferrent",
      season: S,
      syncSource: "cfl",
      sourceName: "Mara Ferrant",
    });
    await plant(t);
    const all = await rows(t);
    expect(all).toHaveLength(2);
    expect(all.find((r) => r.kind === "playerName")).toMatchObject({
      targetId: w.other,
      syncSource: "cfl",
      mlbName: "Mara Ferrant",
    });
    expect(all.find((r) => r.kind === "playerIdentity")).toMatchObject({
      targetId: w.quill,
      syncSource: "cfl",
      sourceId: { slot: "cflPlayerId", value: "99000001" },
      rosterTeamId: w.team,
    });
  });

  test("refuses ids outside the fixture range, other sources' keys, weeks, and a missing id", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const admin = t.withIdentity(ADMIN);
    const base = {
      kind: "playerIdentity" as const,
      targetName: "Quill Ferrent",
      season: S,
      sourceName: "Q F",
      syncSource: "cfl" as const,
    };
    const seed = (extra: object) => admin.mutation(api.testing.seedMyTestFootballSuggestion, { ...base, ...extra });
    for (const bad of ["770077", "991", "9900001", "-1000"]) {
      await expect(seed({ cflPlayerId: bad })).rejects.toThrow(/must be 99 and six digits/);
    }
    await expect(seed({ cflPlayerId: "99000007", weeks: { first: 1, last: 2 } })).rejects.toThrow(/takes cflPlayerId only/);
    await expect(seed({ cflPlayerId: "99000007", gsisId: "00-0090001" })).rejects.toThrow(/takes cflPlayerId only/);
    await expect(seed({ cflPlayerId: "99000007", npbPlayerId: "99000007" })).rejects.toThrow(/needs syncSource npb/);
    await expect(seed({})).rejects.toThrow(/needs cflPlayerId/);
    await expect(
      admin.mutation(api.testing.seedMyTestFootballSuggestion, { ...base, syncSource: undefined, cflPlayerId: "99000001" }),
    ).rejects.toThrow(/needs syncSource cfl/);
    expect(await rows(t)).toHaveLength(0);
  });
});

describe("seedMyTestFootballSuggestion: a player holding a real cfl.ca id", () => {
  test.each([
    ["770077", false],
    ["99000015", true],
  ])("the overlap kind on a holder of %s writes: %s", async (held, allowed) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const stint = { teamId: w.team, fromYear: S, toYear: S };
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, { teamYears: [stint] });
      await linkPlayerSourceId(ctx, w.quill, "cflPlayerId", held);
    });
    const planted = t.withIdentity(ADMIN).mutation(api.testing.seedMyTestFootballSuggestion, {
      kind: "managerPlayingOverlap",
      targetName: "Quill Ferrent",
      season: S,
      syncSource: "cfl",
      rosterTeamName: "Fixture Larks",
    });
    if (allowed) await planted;
    else await expect(planted).rejects.toThrow(/real cfl\.ca player id/);
    expect(await rows(t)).toHaveLength(allowed ? 1 : 0);
    const quill = await t.run((ctx) => ctx.db.get(w.quill));
    expect(quill?.teamYears).toHaveLength(allowed ? 2 : 1);
  });
});

describe("seedMyTestFootballLinks: cfl ids", () => {
  test("links a player's cfl.ca id and a team's cfl.ca id, fixture range only", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const admin = t.withIdentity(ADMIN);
    await admin.mutation(api.testing.seedMyTestFootballLinks, {
      player: { name: "Quill Ferrent", cflPlayerId: "99000011" },
      team: { name: "Fixture Larks", cflTeamId: "990002" },
    });
    expect(await slotsOf(t, w.quill)).toEqual([["cflPlayerId", "99000011"]]);
    const team = await t.run((ctx) => ctx.db.get(w.team));
    expect(team?.externalIds?.cflTeamId).toBe("990002");
    await expect(
      admin.mutation(api.testing.seedMyTestFootballLinks, { player: { name: "Quill Ferrent", cflPlayerId: "770077" } }),
    ).rejects.toThrow(/must be 99 and six digits/);
    await expect(
      admin.mutation(api.testing.seedMyTestFootballLinks, { team: { name: "Fixture Larks", cflTeamId: "19" } }),
    ).rejects.toThrow(/must be 99 and four digits/);
  });

  test("never writes over a real cfl.ca id, and refuses one another team holds", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const admin = t.withIdentity(ADMIN);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.quill, "cflPlayerId", "770077");
      await ctx.db.insert("teams", {
        name: "Fixture Stags",
        nameNormalized: normalizeTeamName("Fixture Stags"),
        sportId: w.sportId,
        externalIds: { cflTeamId: "7" },
        lastUpdated: 1_700_000_000_000,
      });
    });
    await expect(
      admin.mutation(api.testing.seedMyTestFootballLinks, { player: { name: "Quill Ferrent", cflPlayerId: "99000011" } }),
    ).rejects.toThrow(/real football id/);
    await expect(
      admin.mutation(api.testing.seedMyTestFootballLinks, { team: { name: "Fixture Stags", cflTeamId: "990003" } }),
    ).rejects.toThrow(/real source id/);
    await expect(
      admin.mutation(api.testing.seedMyTestFootballLinks, { team: { name: "Fixture Larks", cflTeamId: "990001" } }),
    ).resolves.toBeNull();
    await t.run(async (ctx) => {
      await ctx.db.insert("teams", {
        name: "Fixture Moose",
        nameNormalized: normalizeTeamName("Fixture Moose"),
        sportId: w.sportId,
        lastUpdated: 1_700_000_000_000,
      });
    });
    await expect(
      admin.mutation(api.testing.seedMyTestFootballLinks, { team: { name: "Fixture Moose", cflTeamId: "990001" } }),
    ).rejects.toThrow(/cfl\.ca team id is already held by another team/);
  });
});

describe("cfl identity questions", () => {
  test("approving 'same as' links the cfl.ca id and writes the roster stint", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t);
    const [row] = await rows(t);
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.quill });
    expect(res).toMatchObject({ status: "approved", playerId: w.quill });
    expect(await slotsOf(t, w.quill)).toEqual([["cflPlayerId", "99000001"]]);
    const quill = await t.run(async (ctx) => ctx.db.get(w.quill));
    expect(quill?.teamYears).toEqual([{ teamId: w.team, fromYear: S, toYear: S }]);
    expect(await rows(t)).toHaveLength(0);
  });

  test("a question whose id another player now holds is stale; only the cfl sweep clears it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t);
    const [row] = await rows(t);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.other, "cflPlayerId", "99000001");
    });
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.quill });
    expect(res.status).toBe("stale");

    vi.stubEnv("FOOTBALL_SYNC_ENABLED", "true");
    vi.stubEnv("COLLEGE_SYNC_ENABLED", "true");
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "nflverse" });
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "cfbd" });
    expect(await rows(t)).toHaveLength(1);
    const swept = await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "cfl" });
    expect(swept.cleared).toBe(1);
    expect(await rows(t)).toHaveLength(0);
  });

  test("the cfl sweep refuses without its flag, and no other flag stands in for it", async () => {
    vi.stubEnv("CFL_SYNC_ENABLED", "");
    vi.stubEnv("MLB_SYNC_ENABLED", "true");
    vi.stubEnv("FOOTBALL_SYNC_ENABLED", "true");
    vi.stubEnv("COLLEGE_SYNC_ENABLED", "true");
    const t = convexTest(schema, modules);
    await expect(t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "cfl" })).rejects.toThrow(
      /CFL_SYNC_ENABLED/,
    );
  });
});

describe("removeSyncLinks: cfl links (NEO-1033)", () => {
  async function linked(t: T) {
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, {
        birthDate: "1999-03-14",
        birthYear: 1999,
        teamYears: [{ teamId: w.team, fromYear: S, toYear: S }],
      });
      await linkPlayerSourceId(ctx, w.quill, "cflPlayerId", "99000001");
    });
    return w;
  }
  const remove = (t: T, playerId: Id<"players">, teamId: Id<"teams">, year = S) =>
    t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId,
      expect: { birthDate: "1999-03-14", stints: [{ teamId, fromYear: year, toYear: year }] },
    });

  test("the cfl.ca id comes off with its season's stint and asks who the roster person is, in football", async () => {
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
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.quill });
    expect(preview).toEqual({
      birthDate: "1999-03-14",
      birthYear: 1999,
      stints: [expect.objectContaining({ fromYear: S, toYear: S })],
    });
    expect(JSON.stringify(preview)).not.toContain("99000001");
    expect(await remove(t, w.quill, w.team)).toEqual({ status: "removed", asked: true });
    expect(await slotsOf(t, w.quill)).toEqual([]);
    const quill = await t.run(async (ctx) => ctx.db.get(w.quill));
    expect(quill?.teamYears).toBeUndefined();
    expect(quill?.birthDate).toBeUndefined();
    const [q] = await rows(t);
    expect(q).toMatchObject({
      kind: "playerIdentity",
      targetId: w.quill,
      syncSource: "cfl",
      reason: "nameTie",
      sourceId: { slot: "cflPlayerId", value: "99000001" },
      rosterTeamId: w.team,
    });
    expect(q.otherPlayerIds).toEqual([namesake]);
  });

  test("keeps a same-season stint on a team with no cfl.ca id, in the preview and the removal", async () => {
    const t = convexTest(schema, modules);
    const w = await linked(t);
    const elsewhere = await t.run(async (ctx) => {
      const id = await ctx.db.insert("teams", {
        name: "Fixture Herons",
        nameNormalized: normalizeTeamName("Fixture Herons"),
        sportId: w.sportId,
        externalIds: { nflverseTeam: "ZZZ" },
        lastUpdated: 1_700_000_000_000,
      });
      await ctx.db.patch(w.quill, {
        teamYears: [
          { teamId: w.team, fromYear: S, toYear: S },
          { teamId: id, fromYear: S, toYear: S },
        ],
      });
      return id;
    });
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.quill });
    expect(preview?.stints).toEqual([expect.objectContaining({ team: expect.objectContaining({ name: "Fixture Larks" }) })]);
    expect((await remove(t, w.quill, w.team)).status).toBe("removed");
    const quill = await t.run((ctx) => ctx.db.get(w.quill));
    expect(quill?.teamYears).toEqual([{ teamId: elsewhere, fromYear: S, toYear: S }]);
  });

  test("takes back the season the cfl night last read", async () => {
    const t = convexTest(schema, modules);
    const w = await linked(t);
    const last = S - 1;
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, { teamYears: [{ teamId: w.team, fromYear: last, toYear: last }] });
      await ctx.db.insert("cflSyncState", {
        pass: "cflRosters",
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

  test("a player with an NFL id and a cfl.ca id loses both in one write and is asked both ways", async () => {
    const t = convexTest(schema, modules);
    const w = await linked(t);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.quill, "gsisId", "00-0090001");
    });
    expect(await remove(t, w.quill, w.team)).toEqual({ status: "removed", asked: true });
    expect(await slotsOf(t, w.quill)).toEqual([]);
    const questions = await rows(t);
    expect(questions.map((r) => [r.syncSource, r.sourceId?.slot, r.sourceId?.value]).sort()).toEqual([
      ["cfl", "cflPlayerId", "99000001"],
      ["nflverse", "gsisId", "00-0090001"],
    ]);
  });
});
