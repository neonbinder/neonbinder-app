/**
 * NEO-835 — the college basketball night's three source keys in the shared
 * review module: `hooprCollege` (men's rosters and history), `wehoopCollege`
 * (women's) and `espnCollegeBasketball` (both coach passes). A port of
 * `mlbSyncSuggestions.basketball.test.ts`: each key resolves to the basketball
 * sport row, its sweep is refused without COLLEGE_BASKETBALL_SYNC_ENABLED and
 * judges only its own rows, and a pro question and a college one on the same
 * player both stand.
 *
 * The flag line in `sweepResolved` is the one typecheck cannot see: without it
 * the sweep runs with the flag off. BASKETBALL_SYNC_ENABLED is a substring of
 * the college flag, so the refusal is matched on its whole message.
 *
 * Every test asserts the rows left behind. Ids are synthetic (>= 9000000).
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import { upsertSuggestion } from "./mlbSyncSuggestions";
import type { PlayerSourceSlot, SyncSource } from "./lib/sourceSlots";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };
const S = new Date().getUTCFullYear();
type T = ReturnType<typeof convexTest>;

/** Each key with the slot its rows carry. */
const KEYS: ReadonlyArray<readonly [SyncSource, PlayerSourceSlot, string]> = [
  ["hooprCollege", "espnMcbbAthleteId", "9300001"],
  ["wehoopCollege", "espnWcbbAthleteId", "9300002"],
  ["espnCollegeBasketball", "espnMcbbCoachId", "9300003"],
];

const FLAG_OFF =
  "The college basketball sync is off (COLLEGE_BASKETBALL_SYNC_ENABLED is not true).";
/** Every other sync's flag: none of them stands in for the college one. */
const OTHER_FLAGS = [
  "MLB_SYNC_ENABLED",
  "FOOTBALL_SYNC_ENABLED",
  "COLLEGE_SYNC_ENABLED",
  "NPB_SYNC_ENABLED",
  "BASKETBALL_SYNC_ENABLED",
];

beforeEach(() => {
  vi.stubEnv("COLLEGE_BASKETBALL_SYNC_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sport = (value: string) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value,
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
    const sportId = await sport("Basketball");
    // A football and a baseball row exist too: a wrong pick would find one.
    const football = await sport("Football");
    const baseball = await sport("Baseball");
    const team = await ctx.db.insert("teams", {
      name: "Fixture Herons",
      nameNormalized: normalizeTeamName("Fixture Herons"),
      sportId,
      externalIds: { espnCollegeBasketballTeamId: "9300003" },
      lastUpdated: 1_700_000_000_000,
    });
    const player = (name: string, sport: Id<"selectorOptions"> = sportId) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalizePlayerName(name),
        sportId: sport,
        lastUpdated: 1_700_000_000_000,
      });
    return {
      sportId,
      football,
      baseball,
      team,
      a: await player("Quill Ferrent"),
      b: await player("Mara Ferrent"),
      c: await player("Tam Ferrent"),
      other: await player("Orin Ferrent"),
    };
  });
}

const rows = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const slotsOf = (t: T, playerId: Id<"players">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("playerSourceIds").collect())
      .filter((r) => r.playerId === playerId)
      .map((r) => [r.slot, r.value]),
  );

function plant(
  t: T,
  targetId: Id<"players">,
  syncSource: SyncSource,
  slot: PlayerSourceSlot,
  value: string,
  extra: Partial<{ reason: "nameTie" | "holderOutsideSport"; rosterTeamId: Id<"teams"> }> = {},
) {
  return t.run(async (ctx) => {
    await upsertSuggestion(ctx, {
      kind: "playerIdentity",
      targetId,
      season: S,
      syncSource,
      reason: extra.reason ?? "nameTie",
      sourceId: { slot, value },
      mlbName: "Quill Ferrent",
      otherPlayerIds: [],
      ...(extra.rosterTeamId ? { rosterTeamId: extra.rosterTeamId } : {}),
    });
  });
}

describe("each college basketball key's sweep", () => {
  test.each(KEYS)("%s: refused without its flag, and no other flag stands in for it", async (key) => {
    vi.stubEnv("COLLEGE_BASKETBALL_SYNC_ENABLED", "");
    for (const flag of OTHER_FLAGS) vi.stubEnv(flag, "true");
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: key }),
    ).rejects.toThrow(FLAG_OFF);
  });

  test("a question whose id another player now holds is stale; each key's sweep clears only its own rows", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const targets = [w.a, w.b, w.c];
    for (const [i, [key, slot, value]] of KEYS.entries()) {
      await plant(t, targets[i], key, slot, value);
    }
    expect(await rows(t)).toHaveLength(3);
    // The same player now holds all three ids: each question is stale.
    await t.run(async (ctx) => {
      for (const [, slot, value] of KEYS) await linkPlayerSourceId(ctx, w.other, slot, value);
    });

    for (const flag of OTHER_FLAGS) vi.stubEnv(flag, "true");
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, {});
    for (const syncSource of ["nflverse", "cfbd", "npb", "hoopr", "wehoop", "espnBasketball"] as const) {
      await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource });
    }
    expect(await rows(t)).toHaveLength(3);

    for (const [i, [key]] of KEYS.entries()) {
      const swept = await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: key });
      expect(swept.cleared).toBe(1);
      const left = await rows(t);
      expect(left).toHaveLength(2 - i);
      expect(left.map((r) => r.syncSource)).not.toContain(key);
    }
  });

  test("a pro hoopr question and a hooprCollege one on the same player both stand, and each sweep leaves the other's", async () => {
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true");
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t, w.a, "hoopr", "espnNbaAthleteId", "9100001");
    await plant(t, w.a, "hooprCollege", "espnMcbbAthleteId", "9300001");
    const sources = async () => (await rows(t)).map((r) => r.syncSource).sort();
    expect(await sources()).toEqual(["hoopr", "hooprCollege"]);
    // Only the college id is now held by someone else: only its question is stale.
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.other, "espnMcbbAthleteId", "9300001");
    });
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "hoopr" });
    expect(await sources()).toEqual(["hoopr", "hooprCollege"]);
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "hooprCollege" });
    expect(await sources()).toEqual(["hoopr"]);
  });
});

describe("college basketball identity questions", () => {
  test.each(KEYS)("%s: approving 'same as' links its own slot", async (key, slot, value) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t, w.a, key, slot, value, { rosterTeamId: w.team });
    const [row] = await rows(t);
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.a });
    expect(res).toMatchObject({ status: "approved", playerId: w.a });
    expect(await slotsOf(t, w.a)).toEqual([[slot, value]]);
    expect(await rows(t)).toHaveLength(0);
  });

  test.each(KEYS)(
    "%s: a holder outside basketball: 'same as' adds basketball to him, never football or baseball",
    async (key, slot, value) => {
      const t = convexTest(schema, modules);
      const w = await seedWorld(t);
      const hockey = await t.run(async (ctx) =>
        ctx.db.insert("selectorOptions", {
          level: "sport",
          value: "Hockey",
          platformData: {},
          children: [],
          lastUpdated: 1_700_000_000_000,
        }),
      );
      const holder = await t.run(async (ctx) =>
        ctx.db.insert("players", {
          name: "Quill Skater",
          nameNormalized: normalizePlayerName("Quill Skater"),
          sportId: hockey,
          lastUpdated: 1_700_000_000_000,
        }),
      );
      await t.run(async (ctx) => {
        await linkPlayerSourceId(ctx, holder, slot, value);
      });
      await plant(t, holder, key, slot, value, { reason: "holderOutsideSport" });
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
      expect(sports).not.toContain(w.football);
      expect(sports).not.toContain(w.baseball);
      expect(await rows(t)).toHaveLength(0);
    },
  );
});
