/**
 * NEO-989 — a player linked to two or more sources who already has a full birth
 * date: no sync asks about it again, and a differing birth year no longer holds
 * the roster row found by his source id. Links are counted, whether or not the
 * source behind one gives a birth date.
 *
 * The nights are driven through their write mutations (MLB's people and roster
 * passes, NPB's and nflverse's roster passes, the bulk loader), which is where
 * a question is raised and a stint is written. Invented names and ids
 * throughout.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName, playerBelongsToSport } from "./players";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import { upsertSuggestion } from "./mlbSyncSuggestions";
import { isBirthDateSettled } from "./lib/settledBirthDate";
import { PLAYER_SLOT_PROVIDER, PLAYER_SOURCE_SLOTS, type PlayerSourceSlot } from "./lib/sourceSlots";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
const S = 2026;
const ADMIN = { subject: "admin", role: "admin" };
const MLB_ID = 900989;
const NPB_ID = "90000989";
const NPB_CODE = "2026001";
const NFL_CODE = "ARI";
const GSIS_ID = "00-0900989";
const NAME = "Orrin Vasquelle";
/** The two sources' dates, a year apart. */
const MLB_DATE = "1990-05-05";
const NPB_DATE = "1991-05-05";

beforeEach(() => {
  vi.stubEnv("MLB_SYNC_ENABLED", "true");
  vi.stubEnv("NPB_SYNC_ENABLED", "true");
  vi.stubEnv("FOOTBALL_SYNC_ENABLED", "true");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    const team = async (name: string, externalIds: { mlbamId?: number; npbTeamCode?: string }) =>
      ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        yearsActive: { from: 1950 },
        externalIds,
        lastUpdated: 1,
      });
    const mlbTeam = await team("Harbor City Lanterns", { mlbamId: 900501 });
    const npbTeam = await team("Kettle Bay Herons", { npbTeamCode: NPB_CODE });
    return { sportId, mlbTeam, npbTeam };
  });
}

type Seed = {
  name?: string;
  mlbamId?: number;
  wikidataId?: string;
  slots?: Partial<Record<PlayerSourceSlot, string>>;
  birthDate?: string;
  birthYear?: number;
};

async function seedPlayer(t: T, sportId: Id<"selectorOptions">, seed: Seed) {
  const name = seed.name ?? NAME;
  return t.run(async (ctx) => {
    const externalIds = {
      ...(seed.mlbamId !== undefined ? { mlbamId: seed.mlbamId } : {}),
      ...(seed.wikidataId !== undefined ? { wikidataId: seed.wikidataId } : {}),
    };
    const id = await ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(Object.keys(externalIds).length > 0 ? { externalIds } : {}),
      ...(seed.birthDate !== undefined ? { birthDate: seed.birthDate } : {}),
      ...(seed.birthYear !== undefined ? { birthYear: seed.birthYear } : {}),
      lastUpdated: 1,
    });
    for (const [slot, value] of Object.entries(seed.slots ?? {})) {
      await linkPlayerSourceId(ctx, id, slot as PlayerSourceSlot, value as string);
    }
    return id;
  });
}

/** Linked to MLB and npb.jp, holding `birthDate`. */
const seedBoth = (t: T, sportId: Id<"selectorOptions">, birthDate: string) =>
  seedPlayer(t, sportId, {
    mlbamId: MLB_ID,
    slots: { npbPlayerId: NPB_ID },
    birthDate,
    birthYear: Number(birthDate.slice(0, 4)),
  });

type World = Awaited<ReturnType<typeof seedWorld>>;

const mlbPeople = (t: T, birthDate = MLB_DATE) =>
  t.mutation(internal.mlbSyncWrites.applyPeople, {
    plan: false,
    season: S,
    people: [{ id: MLB_ID, fullName: NAME, birthDate }],
  });

const mlbRoster = (t: T, w: World, birthDate = MLB_DATE) =>
  t.mutation(internal.mlbSyncWrites.applyRoster, {
    plan: false,
    season: S,
    teamId: w.mlbTeam,
    loadStartedAt: Date.now() - 1,
    rows: [{ personId: MLB_ID, fullName: NAME, birthDate, rehab: false }],
    releases: [],
  });

const npbRoster = (t: T, w: World, birthDate = NPB_DATE) =>
  t.mutation(internal.npbSyncWrites.applyNpbRoster, {
    plan: false,
    season: S,
    teamId: w.npbTeam,
    npbTeamCode: NPB_CODE,
    loadStartedAt: Date.now() - 1,
    rows: [{ npbId: NPB_ID, name: NAME, birthDate }],
  });

async function seedFootball(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Football",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    const team = await ctx.db.insert("teams", {
      name: "Cinder Flats Ospreys",
      nameNormalized: normalizeTeamName("Cinder Flats Ospreys"),
      sportId,
      externalIds: { nflverseTeam: NFL_CODE },
      lastUpdated: 1,
    });
    return { sportId, team };
  });
}

type Football = Awaited<ReturnType<typeof seedFootball>>;

const nflRoster = (t: T, f: Football, plan = false, birthDate = NPB_DATE) =>
  t.mutation(internal.footballSyncWrites.applyRoster, {
    plan,
    season: S,
    teamId: f.team,
    teamCode: NFL_CODE,
    loadStartedAt: Date.now() - 1,
    rows: [{ gsisId: GSIS_ID, fullName: NAME, birthDate }],
    cuts: [],
  });

/** A plan chunk throws its result, so its transaction writes nothing. */
async function planOf(chunk: Promise<unknown>) {
  try {
    await chunk;
  } catch (e) {
    const raw = (e as { data: unknown }).data;
    const data = (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<
      string,
      { counts: Record<string, number> } | undefined
    >;
    const result = data.mlbSyncPlan ?? data.footballSyncPlan;
    if (result !== undefined) return result;
    throw e;
  }
  throw new Error("A plan chunk must throw its result.");
}

const suggestions = (t: T) => t.run((ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const player = (t: T, id: Id<"players">) => t.run((ctx) => ctx.db.get(id));
const admin = (t: T) => t.withIdentity(ADMIN);

const datedDraft = (id: Id<"players">, birthDate = "1984-03-02") => ({
  kind: "playerBirthDate" as const,
  targetId: id,
  season: S,
  mlbBirthDate: birthDate,
});

describe("NEO-989: two sources and a full birth date", () => {
  test.each([
    ["MLB's", MLB_DATE],
    ["npb.jp's", NPB_DATE],
  ])("holding %s date, neither night raises a question and both write his stint", async (_whose, held) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedBoth(t, w.sportId, held);

    const people = await mlbPeople(t);
    const mlb = await mlbRoster(t, w);
    const npb = await npbRoster(t, w);

    expect(await suggestions(t)).toEqual([]);
    for (const out of [people, mlb, npb]) {
      expect(out.counts.suggestionsRaised).toBeUndefined();
      expect(out.counts.held).toBeUndefined();
    }
    expect(mlb.counts.stintsAdded).toBe(1);
    expect(npb.counts.stintsAdded).toBe(1);
    const stored = await player(t, id);
    expect(stored?.teamYears).toEqual(
      expect.arrayContaining([
        { teamId: w.mlbTeam, fromYear: S, toYear: S },
        { teamId: w.npbTeam, fromYear: S, toYear: S },
      ]),
    );
    expect(stored?.birthDate).toBe(held);
    expect(stored?.birthYear).toBe(Number(held.slice(0, 4)));
  });

  test("an open question leaves the list and the count, answers stale, and the sweep deletes it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, { mlbamId: MLB_ID, birthDate: NPB_DATE, birthYear: 1991 });
    await mlbPeople(t);
    const [row] = await suggestions(t);
    expect(await admin(t).query(api.mlbSyncSuggestions.countPending, { screen: "players" })).toEqual({
      count: 1,
      capped: false,
    });
    // The second source arrives.
    await t.run((ctx) => linkPlayerSourceId(ctx, id, "npbPlayerId", NPB_ID));

    const reads = admin(t);
    expect((await reads.query(api.mlbSyncSuggestions.countPending, { screen: "players" })).count).toBe(0);
    expect((await reads.query(api.mlbSyncSuggestions.pendingTargets, { screen: "players" })).targetIds).toEqual([]);
    expect((await reads.query(api.mlbSyncSuggestions.listPending, { screen: "players" })).rows).toEqual([]);
    expect(
      (await reads.query(api.mlbSyncSuggestions.listPending, { screen: "players", sportId: w.sportId })).rows,
    ).toEqual([]);
    expect(await reads.query(api.mlbSyncSuggestions.forTarget, { targetId: id })).toEqual([]);
    expect(await reads.mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id })).toEqual({
      status: "stale",
    });
    expect(await reads.mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: row._id })).toEqual({
      status: "stale",
    });
    expect((await player(t, id))?.birthDate).toBe(NPB_DATE);

    const swept = await t.mutation(internal.mlbSyncSuggestions.sweepResolved, {});
    expect(swept.cleared).toBe(1);
    expect(await suggestions(t)).toEqual([]);
  });

  test("a settled player with no dated row is still asked about a birth year that disagrees with his date", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedBoth(t, w.sportId, MLB_DATE);
    expect(await suggestions(t)).toEqual([]);

    await admin(t).mutation(api.players.savePlayerFields, { id, birthYear: 1993 });

    const rows = await suggestions(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "playerBirthDate", targetId: id });
    expect(rows[0]).not.toHaveProperty("mlbBirthDate");
    expect((await admin(t).query(api.mlbSyncSuggestions.countPending, { screen: "players" })).count).toBe(1);
  });

  test("the undated birth year question replaces an unswept dated row on a settled player", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, { mlbamId: MLB_ID, birthDate: MLB_DATE, birthYear: 1990 });
    await t.run((ctx) => upsertSuggestion(ctx, datedDraft(id)));
    await t.run((ctx) => linkPlayerSourceId(ctx, id, "npbPlayerId", NPB_ID));

    await admin(t).mutation(api.players.savePlayerFields, { id, birthYear: 1993 });

    const rows = await suggestions(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "playerBirthDate", targetId: id });
    expect(rows[0]).not.toHaveProperty("mlbBirthDate");
    expect((await admin(t).query(api.mlbSyncSuggestions.countPending, { screen: "players" })).count).toBe(1);
  });
});

describe("NEO-989: what is unchanged", () => {
  test.each<[string, Seed]>([
    ["MLB alone", { mlbamId: MLB_ID }],
    ["MLB and a Wikidata id", { mlbamId: MLB_ID, wikidataId: "Q900989" }],
    ["two nflverse slots", { slots: { gsisId: "00-0900989", espnAthleteId: "900989" } }],
    ["two CFBD slots", { slots: { cfbdAthleteId: "900989", cfbdCoachId: "900989" } }],
    ["two ESPN basketball slots", { slots: { espnNbaAthleteId: "900989", espnMcbbAthleteId: "900990" } }],
    ["both NHL slots", { slots: { nhlPlayerId: "8900989", nhlCoachId: "989" } }],
  ])("%s is one source: still asked", async (_label, seed) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, { ...seed, birthDate: MLB_DATE, birthYear: 1990 });
    expect(await t.run((ctx) => upsertSuggestion(ctx, datedDraft(id)))).toBe("inserted");
    expect((await admin(t).query(api.mlbSyncSuggestions.countPending, { screen: "players" })).count).toBe(1);
  });

  test("a one-source player is still asked and his roster row still held", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, { mlbamId: MLB_ID, birthDate: NPB_DATE, birthYear: 1991 });
    const out = await mlbRoster(t, w);
    expect(out.counts.held).toBe(1);
    expect(out.counts.suggestionsRaised).toBe(1);
    expect((await suggestions(t))[0]).toMatchObject({ kind: "playerBirthDate", mlbBirthDate: MLB_DATE });
    expect((await player(t, id))?.teamYears).toBeUndefined();
  });

  test("two sources and only a birth year is still asked and held", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, { mlbamId: MLB_ID, slots: { npbPlayerId: NPB_ID }, birthYear: 1991 });
    const out = await mlbRoster(t, w);
    expect(out.counts.held).toBe(1);
    expect(out.counts.suggestionsRaised).toBe(1);
    expect((await player(t, id))?.teamYears).toBeUndefined();
  });

  test("an id two players hold is still held, settled or not", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedBoth(t, w.sportId, NPB_DATE);
    await seedPlayer(t, w.sportId, { name: "Bram Ellsworthy", mlbamId: MLB_ID });
    const out = await mlbRoster(t, w);
    expect(out.counts.held).toBe(1);
    expect((await player(t, id))?.teamYears).toBeUndefined();
    const stored = await suggestions(t);
    expect(stored.map((r) => r.kind)).toEqual(["playerIdentity"]);
    // It carries the source's date, and is still shown: only a birth date question settles.
    expect(stored[0]).toMatchObject({ mlbBirthDate: MLB_DATE });
    expect((await admin(t).query(api.mlbSyncSuggestions.countPending, { screen: "players" })).count).toBe(1);
    const listed = await admin(t).query(api.mlbSyncSuggestions.listPending, { screen: "players" });
    expect(listed.rows.map((r) => r.kind)).toEqual(["playerIdentity"]);
  });

  test("a name match with a different birth year is still a different man", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // Settled by MLB and nflverse; npb.jp knows him by name only.
    const id = await seedPlayer(t, w.sportId, {
      mlbamId: MLB_ID,
      slots: { gsisId: "00-0900989" },
      birthDate: MLB_DATE,
      birthYear: 1990,
    });
    const out = await npbRoster(t, w);
    // The loader's rule for two dated people whose years differ: a second row.
    expect(out.counts.playersCreated).toBe(1);
    expect((await player(t, id))?.teamYears).toBeUndefined();
    expect(await suggestions(t)).toEqual([]);
  });

  test("the operator's adopt decision is still held on a different birth year", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedBoth(t, w.sportId, NPB_DATE);
    const out = await t.query(internal.bulkLoad.previewPlayers, {
      confirm: "BULK_LOAD",
      sport: "Baseball",
      loadStartedAt: Date.now() - 1,
      players: [
        {
          key: "row",
          name: NAME,
          birthYear: 1990,
          mlbamId: MLB_ID,
          stints: [],
          decision: { adopt: id },
        },
      ],
    });
    expect(out.results[0].status).toBe("ambiguous");
    expect(out.results[0].disagreements).toEqual([{ field: "birthYear", nb: "1991", mlb: "1990" }]);
  });
});

describe("NEO-989: the id holder outside the sport", () => {
  /** Settled or not, he is a football player here, holding MLB's id. */
  const outsideBaseball = async (t: T, slots: Seed["slots"]) => {
    const w = await seedWorld(t);
    const football = await seedFootball(t);
    const id = await seedPlayer(t, football.sportId, {
      mlbamId: MLB_ID,
      ...(slots ? { slots } : {}),
      birthDate: MLB_DATE,
      birthYear: 1990,
    });
    await mlbRoster(t, w, NPB_DATE);
    const row = (await suggestions(t)).find((r) => r.kind === "playerIdentity")!;
    expect(row).toMatchObject({ reason: "holderOutsideSport", targetId: id, mlbBirthDate: NPB_DATE });
    return { w, football, id, row };
  };

  test("MLB: a settled holder is linked into baseball and his date stays", async () => {
    const t = convexTest(schema, modules);
    const { w, id, row } = await outsideBaseball(t, { gsisId: GSIS_ID });

    expect(await admin(t).mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: id })).toEqual({
      status: "approved",
      playerId: id,
    });

    expect(await t.run(async (ctx) => playerBelongsToSport(ctx, (await ctx.db.get(id))!, w.sportId))).toBe(true);
    const stored = await player(t, id);
    expect(stored?.teamYears).toEqual([{ teamId: w.mlbTeam, fromYear: S, toYear: S }]);
    expect(stored).toMatchObject({ birthDate: MLB_DATE, birthYear: 1990 });
    expect(await suggestions(t)).toEqual([]);

    const next = await mlbRoster(t, w, NPB_DATE);
    expect(next.counts.held).toBeUndefined();
    expect(await suggestions(t)).toEqual([]);
  });

  test("nflverse: the same answer goes through for another source's question", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const football = await seedFootball(t);
    const id = await seedPlayer(t, w.sportId, {
      mlbamId: MLB_ID,
      slots: { gsisId: GSIS_ID },
      birthDate: MLB_DATE,
      birthYear: 1990,
    });
    await nflRoster(t, football);
    const stored = await suggestions(t);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      kind: "playerIdentity",
      reason: "holderOutsideSport",
      syncSource: "nflverse",
      targetId: id,
      mlbBirthDate: NPB_DATE,
    });

    expect(
      await admin(t).mutation(api.mlbSyncSuggestions.approve, { suggestionId: stored[0]._id, choice: id }),
    ).toEqual({ status: "approved", playerId: id });

    expect(await t.run(async (ctx) => playerBelongsToSport(ctx, (await ctx.db.get(id))!, football.sportId))).toBe(true);
    const linked = await player(t, id);
    expect(linked?.teamYears).toEqual([{ teamId: football.team, fromYear: S, toYear: S }]);
    expect(linked).toMatchObject({ birthDate: MLB_DATE, birthYear: 1990 });
    expect(await suggestions(t)).toEqual([]);
  });

  test("an unsettled holder is still refused", async () => {
    const t = convexTest(schema, modules);
    const { id, row } = await outsideBaseball(t, undefined);

    await expect(
      admin(t).mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: id }),
    ).rejects.toThrow("Settle the birth date first");

    const stored = await player(t, id);
    expect(stored?.teamYears).toBeUndefined();
    expect(stored).toMatchObject({ birthDate: MLB_DATE, birthYear: 1990 });
  });

  test("another reason is still refused for a settled player", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, {
      slots: { gsisId: GSIS_ID, npbPlayerId: NPB_ID },
      birthDate: MLB_DATE,
      birthYear: 1990,
    });
    await t.run((ctx) =>
      upsertSuggestion(ctx, {
        kind: "playerIdentity",
        targetId: id,
        season: S,
        reason: "nameTie",
        mlbamId: MLB_ID,
        mlbName: NAME,
        mlbBirthDate: NPB_DATE,
        otherPlayerIds: [],
        rosterTeamId: w.mlbTeam,
      }),
    );
    const [row] = await suggestions(t);

    await expect(
      admin(t).mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: id }),
    ).rejects.toThrow("Correct the player, or choose another");

    expect((await player(t, id))?.teamYears).toBeUndefined();
  });
});

describe("NEO-989: the sweep uncovers NB's own birth year question", () => {
  /** A dated question from one source, then the link that settles him. */
  const settledUnderAnOpenRow = async (t: T, birthYear: number, syncSource?: "npb") => {
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, { mlbamId: MLB_ID, birthDate: MLB_DATE, birthYear });
    await t.run((ctx) => upsertSuggestion(ctx, { ...datedDraft(id), ...(syncSource ? { syncSource } : {}) }));
    await t.run((ctx) => linkPlayerSourceId(ctx, id, "npbPlayerId", NPB_ID));
    const sweep = () =>
      t.mutation(internal.mlbSyncSuggestions.sweepResolved, syncSource ? { syncSource } : {});
    return { id, sweep };
  };

  test.each<[string, "npb" | undefined]>([
    ["MLB's", undefined],
    ["npb.jp's", "npb"],
  ])("deleting %s row raises it when his year and date disagree; a rerun writes nothing", async (_whose, source) => {
    const t = convexTest(schema, modules);
    const { id, sweep } = await settledUnderAnOpenRow(t, 1993, source);

    expect((await sweep()).cleared).toBe(1);

    const rows = await suggestions(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "playerBirthDate", targetId: id });
    expect(rows[0]).not.toHaveProperty("mlbBirthDate");
    expect(rows[0]).not.toHaveProperty("syncSource");
    expect((await admin(t).query(api.mlbSyncSuggestions.countPending, { screen: "players" })).count).toBe(1);

    expect((await sweep()).cleared).toBe(0);
    // The MLB sweep judges the undated row: it holds, and stays as it is.
    expect((await t.mutation(internal.mlbSyncSuggestions.sweepResolved, {})).cleared).toBe(0);
    expect(await suggestions(t)).toEqual(rows);
  });

  test("nothing is raised when his year and date agree", async () => {
    const t = convexTest(schema, modules);
    const { sweep } = await settledUnderAnOpenRow(t, 1990);
    expect((await sweep()).cleared).toBe(1);
    expect(await suggestions(t)).toEqual([]);
  });
});

describe("NEO-989: the bulk loader reports the difference it no longer holds", () => {
  const load = (t: T, w: World, row: { birthDate?: string }) => {
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    return t.mutation(internal.bulkLoad.upsertPlayers, {
      confirm: "BULK_LOAD",
      sport: "Baseball",
      loadStartedAt: Date.now() - 1,
      players: [
        {
          key: "row",
          name: NAME,
          birthYear: 1991,
          ...row,
          mlbamId: MLB_ID,
          stints: [{ teamId: w.mlbTeam, fromYear: S, toYear: S }],
        },
      ],
    });
  };

  test.each<[string, { birthDate?: string }, { field: string; nb: string; mlb: string }]>([
    ["a year-only row", {}, { field: "birthYear", nb: "1990", mlb: "1991" }],
    ["a dated row", { birthDate: NPB_DATE }, { field: "birthDate", nb: MLB_DATE, mlb: NPB_DATE }],
  ])("%s is adopted with its stint and one disagreement", async (_label, row, disagreement) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedBoth(t, w.sportId, MLB_DATE);

    const out = await load(t, w, row);

    expect(out.results[0]).toMatchObject({ status: "adopted", playerId: id });
    expect(out.results[0].disagreements).toEqual([disagreement]);
    const stored = await player(t, id);
    expect(stored?.teamYears).toEqual([{ teamId: w.mlbTeam, fromYear: S, toYear: S }]);
    expect(stored).toMatchObject({ birthDate: MLB_DATE, birthYear: 1990 });
  });
});

describe("NEO-989: a plan and its apply count the same", () => {
  test("MLB's people and roster passes", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedBoth(t, w.sportId, MLB_DATE);
    const people = { season: S, people: [{ id: MLB_ID, fullName: NAME, birthDate: NPB_DATE }] };
    const roster = {
      season: S,
      teamId: w.mlbTeam,
      loadStartedAt: Date.now() - 1,
      rows: [{ personId: MLB_ID, fullName: NAME, birthDate: NPB_DATE, rehab: false }],
      releases: [],
    };

    const plannedPeople = await planOf(t.mutation(internal.mlbSyncWrites.applyPeople, { plan: true, ...people }));
    const planned = await planOf(t.mutation(internal.mlbSyncWrites.applyRoster, { plan: true, ...roster }));
    expect((await player(t, id))?.teamYears).toBeUndefined();
    const appliedPeople = await t.mutation(internal.mlbSyncWrites.applyPeople, { plan: false, ...people });
    const applied = await t.mutation(internal.mlbSyncWrites.applyRoster, { plan: false, ...roster });

    expect(plannedPeople.counts).toEqual(appliedPeople.counts);
    expect(planned.counts).toEqual(applied.counts);
    for (const out of [plannedPeople, planned]) {
      expect(out.counts.suggestionsRaised).toBeUndefined();
      expect(out.counts.held).toBeUndefined();
    }
    expect(planned.counts.stintsAdded).toBe(1);
    expect(await suggestions(t)).toEqual([]);
  });

  test("nflverse's roster pass, through the shared roster path", async () => {
    const t = convexTest(schema, modules);
    const football = await seedFootball(t);
    const id = await seedPlayer(t, football.sportId, {
      slots: { gsisId: GSIS_ID, cfbdAthleteId: "900989" },
      birthDate: MLB_DATE,
      birthYear: 1990,
    });

    const planned = await planOf(nflRoster(t, football, true));
    expect((await player(t, id))?.teamYears).toBeUndefined();
    const applied = await nflRoster(t, football);

    expect(planned.counts).toEqual(applied.counts);
    expect(applied.counts.suggestionsRaised).toBeUndefined();
    expect(applied.counts.held).toBeUndefined();
    expect(applied.counts.stintsAdded).toBe(1);
    const stored = await player(t, id);
    expect(stored?.teamYears).toEqual([{ teamId: football.team, fromYear: S, toYear: S }]);
    expect(stored).toMatchObject({ birthDate: MLB_DATE, birthYear: 1990 });
    expect(await suggestions(t)).toEqual([]);
  });

  test("control: a football player with one source is held and asked, planned and applied", async () => {
    const t = convexTest(schema, modules);
    const football = await seedFootball(t);
    await seedPlayer(t, football.sportId, { slots: { gsisId: GSIS_ID }, birthDate: MLB_DATE, birthYear: 1990 });

    const planned = await planOf(nflRoster(t, football, true));
    const applied = await nflRoster(t, football);

    expect(planned.counts).toEqual(applied.counts);
    expect(applied.counts).toMatchObject({ held: 1, suggestionsRaised: 1 });
  });
});

describe("NEO-989: which links are one source", () => {
  test("each slot belongs to its pinned provider", () => {
    expect(PLAYER_SLOT_PROVIDER).toEqual({
      gsisId: "nflverse",
      espnAthleteId: "nflverse",
      nflverseCoach: "nflverse",
      cfbdAthleteId: "cfbd",
      cfbdCoachId: "cfbd",
      npbPlayerId: "npb",
      espnNbaAthleteId: "espn",
      espnWnbaAthleteId: "espn",
      espnNbaCoachId: "espn",
      espnWnbaCoachId: "espn",
      espnMcbbAthleteId: "espn",
      espnWcbbAthleteId: "espn",
      espnMcbbCoachId: "espn",
      espnWcbbCoachId: "espn",
      nhlPlayerId: "nhl",
      nhlCoachId: "nhl",
      espnSoccerAthleteId: "espn",
      espnWomensSoccerAthleteId: "espn",
      cflPlayerId: "cfl",
    });
  });

  test("every slot has a provider, and two providers settle a full date only", async () => {
    expect(Object.keys(PLAYER_SLOT_PROVIDER).sort()).toEqual([...PLAYER_SOURCE_SLOTS].sort());
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, {
      slots: { gsisId: "00-0900989", cfbdAthleteId: "900989" },
      birthYear: 1990,
    });
    const settled = () => t.run(async (ctx) => isBirthDateSettled(ctx, (await ctx.db.get(id))!));
    expect(await settled()).toBe(false);
    await t.run((ctx) => ctx.db.patch(id, { birthDate: MLB_DATE }));
    expect(await settled()).toBe(true);
  });
});
