/**
 * NEO-835 (U8) - what answering a college basketball question writes, and what
 * Remove Sync Links takes back. A college season is stored by its ending year
 * L and is the stint `{L-1, L}`, so two seasons in a row share a year; every
 * other source's season is one year, `{L, L}`, as before.
 *
 * Rows are planted straight; nothing here reaches the network. Ids are
 * synthetic (>= 9000000).
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import { upsertSuggestion } from "./mlbSyncSuggestions";
import type { PlayerSourceSlot, SyncSource } from "./lib/sourceSlots";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };
/** The 2025-26 season's label. */
const L = 2026;
type T = ReturnType<typeof convexTest>;
type Stint = NonNullable<Doc<"players">["teamYears"]>[number];

afterEach(() => vi.unstubAllEnvs());

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Basketball",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const team = (name: string, externalIds: NonNullable<Doc<"teams">["externalIds"]>) =>
      ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        externalIds,
        lastUpdated: 1_700_000_000_000,
      });
    const school = await team("Fixture Herons", { espnCollegeBasketballTeamId: "9300101" });
    const nbaTeam = await team("Harbor Foxes", { espnNbaTeamId: "9300101" });
    const player = (name: string) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalizePlayerName(name),
        sportId,
        lastUpdated: 1_700_000_000_000,
      });
    return { sportId, school, nbaTeam, quill: await player("Quill Ferrent"), other: await player("Orin Ferrent") };
  });
}
type World = Awaited<ReturnType<typeof seedWorld>>;

const rows = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const careerOf = async (t: T, id: Id<"players">) => (await t.run((ctx) => ctx.db.get(id)))?.teamYears;
const setCareer = (t: T, id: Id<"players">, teamYears: Stint[]) =>
  t.run((ctx) => ctx.db.patch(id, { teamYears }));
const link = (t: T, id: Id<"players">, slot: PlayerSourceSlot, value: string) =>
  t.run(async (ctx) => {
    expect(await linkPlayerSourceId(ctx, id, slot, value)).toBe("linked");
  });
const slotsOf = (t: T, id: Id<"players">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("playerSourceIds").collect())
      .filter((r) => r.playerId === id)
      .map((r) => `${r.slot}:${r.value}`)
      .sort(),
  );

async function ask(
  t: T,
  w: World,
  q: { syncSource: SyncSource; slot: PlayerSourceSlot; source?: "manager"; others?: Id<"players">[] },
) {
  await t.run((ctx) =>
    upsertSuggestion(ctx, {
      kind: "playerIdentity",
      targetId: w.quill,
      season: L,
      syncSource: q.syncSource,
      reason: "nameTie",
      sourceId: { slot: q.slot, value: "9300001" },
      mlbName: "Quill Ferrent",
      otherPlayerIds: q.others ?? [],
      rosterTeamId: w.school,
      ...(q.source ? { source: q.source } : {}),
    }),
  );
  return (await rows(t))[0]._id;
}
const approve = (t: T, suggestionId: Id<"mlbSyncSuggestions">, choice: Id<"players"> | "new") =>
  t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId, choice });

const COLLEGE = [
  { syncSource: "hooprCollege", slot: "espnMcbbAthleteId" },
  { syncSource: "wehoopCollege", slot: "espnWcbbAthleteId" },
  { syncSource: "espnCollegeBasketball", slot: "espnMcbbCoachId", source: "manager" },
] as const;

/** Each shape of career at the school, before and after the season L is added. */
const SPAN_1: ReadonlyArray<readonly [string, Array<[number?, number?]>, Array<[number?, number?]>]> = [
  ["none: a new stint", [], [[L - 1, L]]],
  ["one ending the season before: extended", [[L - 3, L - 1]], [[L - 3, L]]],
  ["one starting the season after: extended back", [[L, L + 1]], [[L - 1, L + 1]]],
  ["one on each side: bridged into one", [[L - 3, L - 1], [L, L + 2]], [[L - 3, L + 2]]],
  ["one covering both years: unchanged", [[L - 2, L]], [[L - 2, L]]],
  ["a gap year: a second stint", [[L - 4, L - 2]], [[L - 4, L - 2], [L - 1, L]]],
];

describe("approving a college basketball question writes the season's two years", () => {
  describe.each(COLLEGE)("$syncSource", (q) => {
    const role = "source" in q ? { role: "manager" as const } : {};
    test.each(SPAN_1)("%s", async (_name, before, after) => {
      const t = convexTest(schema, modules);
      const w = await seedWorld(t);
      const at = (years: typeof before) =>
        years.map(([fromYear, toYear]) => ({ teamId: w.school, fromYear, toYear, ...role }));
      await setCareer(t, w.quill, at(before));
      await approve(t, await ask(t, w, q), w.quill);
      expect(await careerOf(t, w.quill)).toEqual(at(after));
      expect(await slotsOf(t, w.quill)).toEqual([`${q.slot}:9300001`]);
      expect(await rows(t)).toEqual([]);
    });

    test("a new player gets it too", async () => {
      const t = convexTest(schema, modules);
      const w = await seedWorld(t);
      const { playerId } = await approve(t, await ask(t, w, q), "new");
      expect(playerId).toBeDefined();
      expect(playerId).not.toBe(w.quill);
      expect(await careerOf(t, playerId!)).toEqual([{ teamId: w.school, fromYear: L - 1, toYear: L, ...role }]);
      expect(await careerOf(t, w.quill)).toBeUndefined();
    });
  });

  test("a coach's stint never joins his playing one at the same school", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const playing = { teamId: w.school, fromYear: L - 4, toYear: L - 1 };
    await setCareer(t, w.quill, [playing]);
    await approve(t, await ask(t, w, COLLEGE[2]), w.quill);
    expect(await careerOf(t, w.quill)).toEqual([
      playing,
      { teamId: w.school, fromYear: L - 1, toYear: L, role: "manager" },
    ]);
  });

  test("a player who holds an NBA id gets the season, keeps his pro career, and the answer's id stays so it isn't asked again", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const pro = { teamId: w.nbaTeam, fromYear: L, toYear: L };
    await setCareer(t, w.other, [pro]);
    await link(t, w.other, "espnNbaAthleteId", "9300050");
    await approve(t, await ask(t, w, { ...COLLEGE[0], others: [w.other] }), w.other);
    expect(await careerOf(t, w.other)).toEqual([{ teamId: w.school, fromYear: L - 1, toYear: L }, pro]);
    expect(await slotsOf(t, w.other)).toEqual(["espnMcbbAthleteId:9300001", "espnNbaAthleteId:9300050"]);
    expect(await careerOf(t, w.quill)).toBeUndefined();
  });

  test.each([
    ["new", [], [[L, L]]],
    ["extend", [[L - 2, L - 1]], [[L - 2, L]]],
    ["extend back", [[L + 1, L + 1]], [[L, L + 1]]],
    ["bridge", [[L - 1, L - 1], [L + 1, L + 2]], [[L - 1, L + 2]]],
  ] as const)("a one-year source (hoopR's NBA) is unchanged: %s", async (_name, before, after) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const at = (years: ReadonlyArray<readonly [number, number]>) =>
      years.map(([fromYear, toYear]) => ({ teamId: w.school, fromYear, toYear }));
    await setCareer(t, w.quill, at(before));
    await approve(t, await ask(t, w, { syncSource: "hoopr", slot: "espnNbaAthleteId" }), w.quill);
    expect(await careerOf(t, w.quill)).toEqual(at(after));
  });

  test("the screen is given the year a college season starts in, and none for a one-year source", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const forQuill = () =>
      t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.forTarget, { targetId: w.quill });
    await ask(t, w, COLLEGE[0]);
    expect(await forQuill()).toEqual([expect.objectContaining({ season: L, seasonFromYear: L - 1 })]);
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("mlbSyncSuggestions").collect()) await ctx.db.delete(row._id);
    });
    await ask(t, w, { syncSource: "hoopr", slot: "espnNbaAthleteId" });
    const [proRow] = await forQuill();
    expect(proRow.season).toBe(L);
    expect(proRow).not.toHaveProperty("seasonFromYear");
  });
});

describe("Remove Sync Links takes back a college basketball season", () => {
  const recordSeason = (t: T, pass: "nbaRosters" | "mcbbRosters" | "wcbbRosters", season: number) =>
    t.run(async (ctx) => {
      await ctx.db.insert("basketballSyncState", {
        pass,
        lastRun: {
          startedAt: 1,
          season,
          sourceSeason: season,
          counts: { fetched: 0, created: 0, updated: 0, raised: 0, cleared: 0, failedFetches: 0 },
        },
      });
    });
  /** Confirms exactly what the preview lists, as the dialog does. */
  async function remove(t: T, w: World) {
    const admin = t.withIdentity(ADMIN);
    const preview = await admin.query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.quill });
    const stints = (preview?.stints ?? []).map((s) => ({
      teamId: s.team._id,
      fromYear: s.fromYear,
      toYear: s.toYear,
    }));
    const result = await admin.mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { stints },
    });
    return { stints, result };
  }

  test.each([
    ["hooprCollege", "espnMcbbAthleteId", "mcbbRosters"],
    ["wehoopCollege", "espnWcbbAthleteId", "wcbbRosters"],
  ] as const)("%s: undoing an approved question restores the career and asks again", async (syncSource, slot, pass) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // The other gender's night last read another season: it is never the one used.
    await recordSeason(t, pass === "mcbbRosters" ? "wcbbRosters" : "mcbbRosters", L - 5);
    await recordSeason(t, pass, L);
    // One year at the school is not a college season, so it is not the sync's.
    const own = { teamId: w.school, fromYear: L + 3, toYear: L + 3 };
    await setCareer(t, w.quill, [own]);
    await approve(t, await ask(t, w, { syncSource, slot }), w.quill);
    expect(await careerOf(t, w.quill)).toHaveLength(2);

    const { stints, result } = await remove(t, w);
    expect(stints).toEqual([{ teamId: w.school, fromYear: L - 1, toYear: L }]);
    expect(result).toEqual({ status: "removed", asked: true });
    expect(await careerOf(t, w.quill)).toEqual([own]);
    expect(await slotsOf(t, w.quill)).toEqual([]);
    expect(await rows(t)).toMatchObject([
      { syncSource, season: L, sourceId: { slot, value: "9300001" }, rosterTeamId: w.school },
    ]);
  });

  test.each([
    ["extended", [[L - 3, L - 1]], [[L - 3, L]]],
    ["extended back", [[L, L + 1]], [[L - 1, L + 1]]],
    ["bridged", [[L - 3, L - 1], [L, L + 2]], [[L - 3, L + 2]]],
  ] as const)("a stint the approval %s stays whole, as for every source", async (_name, before, after) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const at = (years: ReadonlyArray<readonly [number, number]>) =>
      years.map(([fromYear, toYear]) => ({ teamId: w.school, fromYear, toYear }));
    await recordSeason(t, "mcbbRosters", L);
    await setCareer(t, w.quill, at(before));
    await approve(t, await ask(t, w, COLLEGE[0]), w.quill);
    const { stints, result } = await remove(t, w);
    expect(stints).toEqual([]);
    expect(result).toEqual({ status: "removed", asked: true });
    expect(await careerOf(t, w.quill)).toEqual(at(after));
  });

  test("a college and a pro link come off together, each with its own season's stint, one question per id", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await recordSeason(t, "mcbbRosters", L);
    await recordSeason(t, "nbaRosters", L);
    const earlier = { teamId: w.school, fromYear: L - 4, toYear: L - 2 };
    await setCareer(t, w.quill, [
      earlier,
      { teamId: w.school, fromYear: L - 1, toYear: L },
      { teamId: w.nbaTeam, fromYear: L, toYear: L },
      // The college span on the pro team, and the pro's on the school: neither is the sync's.
      { teamId: w.nbaTeam, fromYear: L - 1, toYear: L },
      { teamId: w.school, fromYear: L, toYear: L },
    ]);
    await link(t, w.quill, "espnMcbbAthleteId", "9300001");
    await link(t, w.quill, "espnMcbbAthleteId", "9300002");
    await link(t, w.quill, "espnNbaAthleteId", "9300003");
    const { stints } = await remove(t, w);
    expect(stints).toHaveLength(2);
    expect(await careerOf(t, w.quill)).toEqual([
      earlier,
      { teamId: w.nbaTeam, fromYear: L - 1, toYear: L },
      { teamId: w.school, fromYear: L, toYear: L },
    ]);
    expect(await slotsOf(t, w.quill)).toEqual([]);
    expect((await rows(t)).map((r) => `${r.syncSource}:${r.sourceId?.value}`).sort()).toEqual([
      "hoopr:9300003",
      "hooprCollege:9300001",
      "hooprCollege:9300002",
    ]);
  });

  test("a coach link comes off alone: his stint stays and nothing is asked", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await recordSeason(t, "mcbbRosters", L);
    await approve(t, await ask(t, w, COLLEGE[2]), w.quill);
    const { stints, result } = await remove(t, w);
    expect(stints).toEqual([]);
    expect(result).toEqual({ status: "removed", asked: false });
    expect(await careerOf(t, w.quill)).toEqual([
      { teamId: w.school, fromYear: L - 1, toYear: L, role: "manager" },
    ]);
  });
});

test.each(COLLEGE)("$syncSource: with the college flag off the sweep clears nothing, even a settled question", async (q) => {
  vi.stubEnv("COLLEGE_BASKETBALL_SYNC_ENABLED", "");
  const t = convexTest(schema, modules);
  const w = await seedWorld(t);
  await ask(t, w, q);
  await link(t, w.other, q.slot, "9300001");
  const before = await rows(t);
  const sweep = () => t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: q.syncSource });
  await expect(sweep()).rejects.toThrow("The college basketball sync is off");
  expect(await rows(t)).toEqual(before);
  // The same question goes once the flag is on, so it was the flag that kept it.
  vi.stubEnv("COLLEGE_BASKETBALL_SYNC_ENABLED", "true");
  await sweep();
  expect(await rows(t)).toEqual([]);
});
