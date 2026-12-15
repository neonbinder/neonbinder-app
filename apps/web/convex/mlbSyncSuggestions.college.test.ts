/**
 * NEO-772 (C4c) — the college (CFBD) twin of `mlbSyncSuggestions.football.test.ts`:
 * the `cfbd` seeds, approve and dismiss on a CFBD-keyed identity question (the
 * label reads "CFBD"), the source-scoped sweep under `COLLEGE_SYNC_ENABLED`,
 * and Remove Sync Links on a college player.
 *
 * Every test asserts the rows left behind. Ids are synthetic (9000000 or more).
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
  vi.stubEnv("COLLEGE_SYNC_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Football",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const team = await ctx.db.insert("teams", {
      name: "Fixture Owls",
      nameNormalized: normalizeTeamName("Fixture Owls"),
      sportId,
      externalIds: { cfbdTeamId: 9_000_001 },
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

describe("seedMyTestFootballSuggestion: cfbd", () => {
  test("plants a name question and a coach question as CFBD's, the coach with no weeks", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const admin = t.withIdentity(ADMIN);
    await admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      kind: "playerName",
      targetName: "Quill Ferrent",
      season: S,
      syncSource: "cfbd",
      sourceName: "Quill Ferrant",
    });
    await admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      kind: "playerIdentity",
      targetName: "Mara Ferrent",
      season: S,
      syncSource: "cfbd",
      sourceName: "Mara Ferrent",
      cfbdCoachId: "9000007",
      rosterTeamName: "Fixture Owls",
      source: "manager",
    });
    const all = await rows(t);
    expect(all).toHaveLength(2);
    expect(all.find((r) => r.kind === "playerName")).toMatchObject({
      targetId: w.quill,
      syncSource: "cfbd",
      mlbName: "Quill Ferrant",
    });
    const coach = all.find((r) => r.kind === "playerIdentity");
    expect(coach).toMatchObject({
      targetId: w.other,
      syncSource: "cfbd",
      source: "manager",
      sourceId: { slot: "cfbdCoachId", value: "9000007" },
      rosterTeamId: w.team,
    });
    expect(coach).not.toHaveProperty("weeks");
  });

  test("refuses ids outside the fixture range, weeks on a CFBD row, and mixed keys", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const admin = t.withIdentity(ADMIN);
    const base = {
      kind: "playerIdentity" as const,
      targetName: "Quill Ferrent",
      season: S,
      sourceName: "Q F",
      syncSource: "cfbd" as const,
    };
    const seed = (extra: object) => admin.mutation(api.testing.seedMyTestFootballSuggestion, { ...base, ...extra });
    await expect(seed({ cfbdAthleteId: "4430807" })).rejects.toThrow(/9000000 or higher/);
    await expect(seed({ cfbdCoachId: "4528" })).rejects.toThrow(/9000000 or higher/);
    await expect(seed({ cfbdCoachId: "9000007", weeks: { first: 1, last: 2 } })).rejects.toThrow(/no weeks/);
    await expect(seed({ gsisId: "00-0090001" })).rejects.toThrow(/takes cfbdAthleteId or cfbdCoachId/);
    await expect(seed({})).rejects.toThrow(/exactly one of cfbdAthleteId and cfbdCoachId/);
    await expect(
      admin.mutation(api.testing.seedMyTestFootballSuggestion, { ...base, syncSource: undefined, cfbdAthleteId: "9000001" }),
    ).rejects.toThrow(/need syncSource cfbd/);
    expect(await rows(t)).toHaveLength(0);
  });
});

describe("seedMyTestFootballLinks: college ids", () => {
  test("links a player's CFBD athlete and coach ids and a team's CFBD team id, fixture range only", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const admin = t.withIdentity(ADMIN);
    await admin.mutation(api.testing.seedMyTestFootballLinks, {
      player: { name: "Quill Ferrent", cfbdAthleteId: "9000011", cfbdCoachId: "9000012" },
      team: { name: "Fixture Owls", cfbdTeamId: 9_000_002 },
    });
    expect(await slotsOf(t, w.quill)).toEqual(
      expect.arrayContaining([
        ["cfbdAthleteId", "9000011"],
        ["cfbdCoachId", "9000012"],
      ]),
    );
    const team = await t.run((ctx) => ctx.db.get(w.team));
    expect(team?.externalIds?.cfbdTeamId).toBe(9_000_002);
    await expect(
      admin.mutation(api.testing.seedMyTestFootballLinks, { player: { name: "Quill Ferrent", cfbdAthleteId: "4430807" } }),
    ).rejects.toThrow(/9000000 or higher/);
    await expect(
      admin.mutation(api.testing.seedMyTestFootballLinks, { team: { name: "Fixture Owls", cfbdTeamId: 61 } }),
    ).rejects.toThrow(/9000000 or higher/);
    await expect(
      admin.mutation(api.testing.seedMyTestFootballLinks, { team: { name: "Fixture Owls" } }),
    ).rejects.toThrow(/team code or a CFBD team id/);
  });
});

describe("cfbd identity questions", () => {
  const plant = (t: T, cfbdAthleteId = "9000001") =>
    t.withIdentity(ADMIN).mutation(api.testing.seedMyTestFootballSuggestion, {
      kind: "playerIdentity",
      targetName: "Quill Ferrent",
      season: S,
      syncSource: "cfbd",
      sourceName: "Quill Ferrent",
      sourceBirthDate: "1999-03-14",
      cfbdAthleteId,
      otherPlayerNames: ["Mara Ferrent"],
      rosterTeamName: "Fixture Owls",
    });

  test("approving 'same as' links the CFBD athlete id and writes the roster stint", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t);
    const [row] = await rows(t);
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.quill });
    expect(res).toMatchObject({ status: "approved", playerId: w.quill });
    expect(await slotsOf(t, w.quill)).toEqual([["cfbdAthleteId", "9000001"]]);
    const quill = await t.run(async (ctx) => ctx.db.get(w.quill));
    expect(quill?.teamYears).toEqual([{ teamId: w.team, fromYear: S, toYear: S }]);
    expect(await rows(t)).toHaveLength(0);
  });

  test("a coach question approved writes the head-coach stint and the coach slot", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.withIdentity(ADMIN).mutation(api.testing.seedMyTestFootballSuggestion, {
      kind: "playerIdentity",
      targetName: "Quill Ferrent",
      season: S,
      syncSource: "cfbd",
      sourceName: "Quill Ferrent",
      cfbdCoachId: "9000007",
      rosterTeamName: "Fixture Owls",
      source: "manager",
    });
    const [row] = await rows(t);
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.quill });
    expect(res.status).toBe("approved");
    expect(await slotsOf(t, w.quill)).toEqual([["cfbdCoachId", "9000007"]]);
    const quill = await t.run(async (ctx) => ctx.db.get(w.quill));
    expect(quill?.teamYears).toEqual([{ teamId: w.team, fromYear: S, toYear: S, role: "manager" }]);
  });

  test("a holder outside football: 'same as' adds football to him, never baseball", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { hockey, baseball } = await t.run(async (ctx) => {
      const make = (value: string) =>
        ctx.db.insert("selectorOptions", {
          level: "sport",
          value,
          platformData: {},
          children: [],
          lastUpdated: 1_700_000_000_000,
        });
      // A baseball row exists too: a wrong pick would find it.
      return { hockey: await make("Hockey"), baseball: await make("Baseball") };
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
      await linkPlayerSourceId(ctx, holder, "cfbdAthleteId", "9000009");
    });
    await t.withIdentity(ADMIN).mutation(api.testing.seedMyTestFootballSuggestion, {
      kind: "playerIdentity",
      targetName: "Quill Skater",
      season: S,
      syncSource: "cfbd",
      reason: "holderOutsideSport",
      sourceName: "Quill Skater",
      cfbdAthleteId: "9000009",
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
    expect(sports).not.toContain(baseball);
    expect(await rows(t)).toHaveLength(0);
  });

  test("a second CFBD id links beside the first (NEO-822)", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t);
    const [row] = await rows(t);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.quill, "cfbdAthleteId", "9000002");
    });
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.quill });
    expect(res).toMatchObject({ status: "approved", playerId: w.quill });
    expect((await slotsOf(t, w.quill)).sort()).toEqual([
      ["cfbdAthleteId", "9000001"],
      ["cfbdAthleteId", "9000002"],
    ]);
    expect(await rows(t)).toHaveLength(0);
  });

  test("a stored holdsOtherId question stays open and approves, adding the id (NEO-822)", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.quill, "cfbdAthleteId", "9000002");
    });
    await t.withIdentity(ADMIN).mutation(api.testing.seedMyTestFootballSuggestion, {
      kind: "playerIdentity",
      targetName: "Quill Ferrent",
      season: S,
      syncSource: "cfbd",
      reason: "holdsOtherId",
      sourceName: "Quill Ferrent",
      cfbdAthleteId: "9000001",
      rosterTeamName: "Fixture Owls",
    });
    const [row] = await rows(t);
    expect(row).toMatchObject({ reason: "holdsOtherId" });
    const open = await t
      .withIdentity(ADMIN)
      .query(api.mlbSyncSuggestions.forTarget, { targetId: w.quill });
    expect(open.filter((r) => r.kind === "playerIdentity")).toHaveLength(1);
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.quill });
    expect(res).toMatchObject({ status: "approved", playerId: w.quill });
    expect((await slotsOf(t, w.quill)).sort()).toEqual([
      ["cfbdAthleteId", "9000001"],
      ["cfbdAthleteId", "9000002"],
    ]);
    expect(await rows(t)).toHaveLength(0);
  });

  test("an NFL player id still refuses a player already linked to a different one", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.withIdentity(ADMIN).mutation(api.testing.seedMyTestFootballSuggestion, {
      kind: "playerIdentity",
      targetName: "Quill Ferrent",
      season: S,
      sourceName: "Quill Ferrent",
      gsisId: "00-0090001",
      otherPlayerNames: ["Mara Ferrent"],
    });
    const [row] = await rows(t);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.quill, "gsisId", "00-0090002");
    });
    await expect(
      t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.quill }),
    ).rejects.toThrow(/already linked to a different nflverse person/);
    expect(await slotsOf(t, w.quill)).toEqual([["gsisId", "00-0090002"]]);
  });

  test("a question whose id another player now holds is stale; only the college sweep clears it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t);
    const [row] = await rows(t);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.other, "cfbdAthleteId", "9000001");
    });
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.quill });
    expect(res.status).toBe("stale");

    vi.stubEnv("MLB_SYNC_ENABLED", "true");
    vi.stubEnv("FOOTBALL_SYNC_ENABLED", "true");
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, {});
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "nflverse" });
    expect(await rows(t)).toHaveLength(1);
    const swept = await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "cfbd" });
    expect(swept.cleared).toBe(1);
    expect(await rows(t)).toHaveLength(0);
  });

  test("the college sweep refuses without its flag", async () => {
    vi.stubEnv("COLLEGE_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await expect(t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "cfbd" })).rejects.toThrow();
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

describe("removeSyncLinks: college links (NEO-772)", () => {
  async function linked(t: T) {
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, {
        birthDate: "1999-03-14",
        birthYear: 1999,
        teamYears: [{ teamId: w.team, fromYear: S, toYear: S }],
      });
      await linkPlayerSourceId(ctx, w.quill, "cfbdAthleteId", "9000001");
    });
    return w;
  }

  test("the CFBD athlete id comes off with its season's stint and asks who the roster person is", async () => {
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
    expect(JSON.stringify(preview)).not.toContain("9000001");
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
      syncSource: "cfbd",
      reason: "nameTie",
      sourceId: { slot: "cfbdAthleteId", value: "9000001" },
      rosterTeamId: w.team,
    });
  });

  test("a player with two CFBD ids loses both and is asked about each (NEO-822)", async () => {
    const t = convexTest(schema, modules);
    const w = await linked(t);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.quill, "cfbdAthleteId", "9000002");
    });
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.team, fromYear: S, toYear: S }] },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect(await slotsOf(t, w.quill)).toEqual([]);
    const questions = await rows(t);
    expect(questions).toHaveLength(2);
    expect(
      questions.map((r) => [r.syncSource, r.reason, r.sourceId?.slot, r.sourceId?.value]).sort(),
    ).toEqual([
      ["cfbd", "nameTie", "cfbdAthleteId", "9000001"],
      ["cfbd", "nameTie", "cfbdAthleteId", "9000002"],
    ]);
  });

  test("takes back the season the college night last read", async () => {
    const t = convexTest(schema, modules);
    const w = await linked(t);
    const last = S - 1;
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, { teamYears: [{ teamId: w.team, fromYear: last, toYear: last }] });
      await ctx.db.insert("footballSyncState", {
        pass: "collegeRosters",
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

  test("a player with NFL and college links loses every link in one write and is asked both ways", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const nflSeason = S - 1;
    const collegeSeason = S - 2;
    const nflClub = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Fixture Falcons",
        nameNormalized: normalizeTeamName("Fixture Falcons"),
        sportId: w.sportId,
        externalIds: { nflverseTeam: "ATL" },
        lastUpdated: 1,
      }),
    );
    const indie = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Fixture Indies",
        nameNormalized: normalizeTeamName("Fixture Indies"),
        sportId: w.sportId,
        lastUpdated: 1,
      }),
    );
    const counts = { fetched: 0, created: 0, updated: 0, raised: 0, cleared: 0, failedFetches: 0 };
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, {
        teamYears: [
          { teamId: nflClub, fromYear: nflSeason, toYear: nflSeason },
          { teamId: w.team, fromYear: collegeSeason, toYear: collegeSeason },
          { teamId: indie, fromYear: S, toYear: S },
        ],
      });
      await ctx.db.insert("footballSyncState", {
        pass: "nflRosters",
        lastRun: { startedAt: 1, season: nflSeason, counts },
      });
      await ctx.db.insert("footballSyncState", {
        pass: "collegeRosters",
        lastRun: { startedAt: 1, season: collegeSeason, counts },
      });
      await linkPlayerSourceId(ctx, w.quill, "gsisId", "00-0090001");
      await linkPlayerSourceId(ctx, w.quill, "espnAthleteId", "9000001");
      await linkPlayerSourceId(ctx, w.quill, "nflverseCoach", "Quill Ferrent");
      await linkPlayerSourceId(ctx, w.quill, "cfbdAthleteId", "9000002");
      await linkPlayerSourceId(ctx, w.quill, "cfbdCoachId", "9000007");
    });
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.quill });
    expect(preview?.stints.map((s) => s.team._id).sort()).toEqual([nflClub, w.team].sort());
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: {
        stints: [
          { teamId: nflClub, fromYear: nflSeason, toYear: nflSeason },
          { teamId: w.team, fromYear: collegeSeason, toYear: collegeSeason },
        ],
      },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect(await slotsOf(t, w.quill)).toEqual([]);
    const quill = await t.run(async (ctx) => ctx.db.get(w.quill));
    expect(quill?.teamYears).toEqual([{ teamId: indie, fromYear: S, toYear: S }]);
    const questions = await rows(t);
    expect(questions).toHaveLength(2);
    expect(questions.every((r) => r.kind === "playerIdentity" && r.reason === "nameTie")).toBe(true);
    expect(questions.map((r) => [r.syncSource, r.sourceId?.slot, r.sourceId?.value]).sort()).toEqual([
      ["cfbd", "cfbdAthleteId", "9000002"],
      ["nflverse", "gsisId", "00-0090001"],
    ]);
  });

  test("a college coach link alone comes off and takes back nothing else, with no question", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, {
        teamYears: [{ teamId: w.team, fromYear: S, toYear: S, role: "manager" }],
      });
      await linkPlayerSourceId(ctx, w.quill, "cfbdCoachId", "9000007");
    });
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { stints: [] },
    });
    expect(res).toEqual({ status: "removed", asked: false });
    expect(await slotsOf(t, w.quill)).toEqual([]);
    const quill = await t.run(async (ctx) => ctx.db.get(w.quill));
    expect(quill?.teamYears).toHaveLength(1);
    expect(await rows(t)).toHaveLength(0);
  });
});
