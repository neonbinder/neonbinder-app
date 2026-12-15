/**
 * NEO-834 — the basketball night's three source keys in the shared review
 * module: `hoopr` (NBA rosters), `wehoop` (WNBA rosters and history) and
 * `espnBasketball` (NBA and WNBA coaches). Pinned here: each key resolves to
 * the basketball sport row (never football's or baseball's), each key's sweep
 * is refused without BASKETBALL_SYNC_ENABLED and judges only its own rows.
 *
 * The flag line in `sweepResolved` is the one typecheck cannot see: without it
 * the sweep runs with the flag off. Rows are planted straight through
 * `upsertSuggestion`: the testing seeds are a later unit's.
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
  ["hoopr", "espnNbaAthleteId", "9100001"],
  ["wehoop", "espnWnbaAthleteId", "9100002"],
  ["espnBasketball", "espnNbaCoachId", "9100003"],
];

beforeEach(() => {
  vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true");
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
      externalIds: { espnNbaTeamId: "9100003" },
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

describe("each basketball key's sweep", () => {
  test.each(KEYS)("%s: refused without its flag, and no other flag stands in for it", async (key) => {
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
    vi.stubEnv("MLB_SYNC_ENABLED", "true");
    vi.stubEnv("FOOTBALL_SYNC_ENABLED", "true");
    vi.stubEnv("COLLEGE_SYNC_ENABLED", "true");
    vi.stubEnv("NPB_SYNC_ENABLED", "true");
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: key }),
    ).rejects.toThrow(/BASKETBALL_SYNC_ENABLED/);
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

    vi.stubEnv("MLB_SYNC_ENABLED", "true");
    vi.stubEnv("FOOTBALL_SYNC_ENABLED", "true");
    vi.stubEnv("COLLEGE_SYNC_ENABLED", "true");
    vi.stubEnv("NPB_SYNC_ENABLED", "true");
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, {});
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "nflverse" });
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "cfbd" });
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "npb" });
    expect(await rows(t)).toHaveLength(3);

    for (const [i, [key]] of KEYS.entries()) {
      const swept = await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: key });
      expect(swept.cleared).toBe(1);
      const left = await rows(t);
      expect(left).toHaveLength(2 - i);
      expect(left.map((r) => r.syncSource)).not.toContain(key);
    }
  });
});

describe("basketball identity questions", () => {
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
