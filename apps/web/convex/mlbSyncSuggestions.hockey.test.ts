/**
 * NEO-907 (H8) - the NHL night's one source key, `nhl`, in the shared review
 * module. It covers players, draft picks and head coaches, so unlike the
 * basketball keys there is one flag, one sport and three kinds of question.
 * Pinned here:
 *  - the sweep is refused without HOCKEY_SYNC_ENABLED (the line typecheck
 *    cannot see: without it the sweep runs with the flag off), no other
 *    sync's flag stands in for it, and it judges only its own rows;
 *  - the key resolves to the hockey sport row (`findSourceSportId` and
 *    `sourceSportId`), never basketball's, football's or baseball's;
 *  - approve, dismiss and refresh for a roster, name, draftee and coach
 *    question: a roster or draft question links `nhlPlayerId`, a coach
 *    question `nhlCoachId`, and an answer can name the other same-name player.
 *
 * Rows are planted straight through `upsertSuggestion`. Every test asserts the
 * rows left behind. Ids are synthetic (a player's start "899", a coach's are
 * 900000 or more, a team's are 900 or more).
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
/** NB's stint year for the 2026-27 season. */
const S = 2026;
type T = ReturnType<typeof convexTest>;

const PLAYER_ID = "8990001";
const COACH_ID = "900001";

beforeEach(() => {
  vi.stubEnv("HOCKEY_SYNC_ENABLED", "true");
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
    const sportId = await sport("Hockey");
    // Every other sport a sync reads exists too: a wrong pick would find one.
    const basketball = await sport("Basketball");
    const football = await sport("Football");
    const baseball = await sport("Baseball");
    const team = await ctx.db.insert("teams", {
      name: "Fixture Herons",
      nameNormalized: normalizeTeamName("Fixture Herons"),
      sportId,
      externalIds: { nhlTeamId: "901" },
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
      basketball,
      football,
      baseball,
      team,
      a: await player("Quill Ferrent"),
      b: await player("Quill Ferrent"),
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
const playerOf = (t: T, id: Id<"players">) => t.run(async (ctx) => ctx.db.get(id));

type IdentityExtra = Partial<{
  reason: "nameTie" | "holderOutsideSport";
  rosterTeamId: Id<"teams">;
  source: "manager" | "draft";
  otherPlayerIds: Id<"players">[];
  mlbName: string;
}>;

function plant(
  t: T,
  targetId: Id<"players">,
  slot: PlayerSourceSlot,
  value: string,
  extra: IdentityExtra = {},
  syncSource: SyncSource = "nhl",
) {
  return t.run(async (ctx) => {
    await upsertSuggestion(ctx, {
      kind: "playerIdentity",
      targetId,
      season: S,
      syncSource,
      reason: extra.reason ?? "nameTie",
      sourceId: { slot, value },
      mlbName: extra.mlbName ?? "Quill Ferrent",
      otherPlayerIds: extra.otherPlayerIds ?? [],
      ...(extra.rosterTeamId ? { rosterTeamId: extra.rosterTeamId } : {}),
      ...(extra.source ? { source: extra.source } : {}),
    });
  });
}

describe("the nhl key's sweep", () => {
  test("refused without HOCKEY_SYNC_ENABLED, and no other flag stands in for it", async () => {
    vi.stubEnv("HOCKEY_SYNC_ENABLED", "");
    vi.stubEnv("MLB_SYNC_ENABLED", "true");
    vi.stubEnv("FOOTBALL_SYNC_ENABLED", "true");
    vi.stubEnv("COLLEGE_SYNC_ENABLED", "true");
    vi.stubEnv("NPB_SYNC_ENABLED", "true");
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true");
    vi.stubEnv("COLLEGE_BASKETBALL_SYNC_ENABLED", "true");
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "nhl" }),
    ).rejects.toThrow(/HOCKEY_SYNC_ENABLED/);
  });

  test("the hockey flag alone does not open any other source's sweep", async () => {
    vi.stubEnv("HOCKEY_SYNC_ENABLED", "true");
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "");
    vi.stubEnv("COLLEGE_BASKETBALL_SYNC_ENABLED", "");
    vi.stubEnv("MLB_SYNC_ENABLED", "");
    vi.stubEnv("FOOTBALL_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    for (const syncSource of ["hoopr", "hooprCollege", "nflverse"] as const) {
      await expect(
        t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource }),
      ).rejects.toThrow(/_SYNC_ENABLED/);
    }
    await expect(t.mutation(internal.mlbSyncSuggestions.sweepResolved, {})).rejects.toThrow(
      /MLB_SYNC_ENABLED/,
    );
  });

  test("a question whose id another player now holds is stale; the nhl sweep clears only nhl rows", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t, w.a, "nhlPlayerId", PLAYER_ID);
    await plant(t, w.b, "nhlCoachId", COACH_ID, { source: "manager", rosterTeamId: w.team });
    // A question another source raised, stale too: this sweep must not judge it.
    await plant(t, w.other, "espnNbaAthleteId", "9100001", {}, "hoopr");
    expect(await rows(t)).toHaveLength(3);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.other, "nhlPlayerId", PLAYER_ID);
      await linkPlayerSourceId(ctx, w.other, "nhlCoachId", COACH_ID);
      await linkPlayerSourceId(ctx, w.a, "espnNbaAthleteId", "9100001");
    });

    const swept = await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "nhl" });
    expect(swept.cleared).toBe(2);
    const left = await rows(t);
    expect(left).toHaveLength(1);
    expect(left[0].syncSource).toBe("hoopr");
  });

  test("a live question survives the sweep, and a rerun clears nothing more", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t, w.a, "nhlPlayerId", PLAYER_ID, { rosterTeamId: w.team });
    const first = await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "nhl" });
    expect(first.cleared).toBe(0);
    const again = await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "nhl" });
    expect(again.cleared).toBe(0);
    expect(await rows(t)).toHaveLength(1);
  });
});

describe("the nhl key's sport", () => {
  async function hockeyHolderOutsideSport(t: T, w: Awaited<ReturnType<typeof seedWorld>>) {
    const holder = await t.run(async (ctx) =>
      ctx.db.insert("players", {
        name: "Quill Hooper",
        nameNormalized: normalizePlayerName("Quill Hooper"),
        sportId: w.basketball,
        lastUpdated: 1_700_000_000_000,
      }),
    );
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, holder, "nhlPlayerId", PLAYER_ID);
    });
    await plant(t, holder, "nhlPlayerId", PLAYER_ID, { reason: "holderOutsideSport" });
    return holder;
  }

  test("a holder outside hockey: 'same as' adds hockey to him, never another sport", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const holder = await hockeyHolderOutsideSport(t, w);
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
    expect(sports).not.toContain(w.basketball);
    expect(await rows(t)).toHaveLength(0);
  });

  test("a holder already in hockey is no longer outside it: the question is stale", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const holder = await hockeyHolderOutsideSport(t, w);
    await t.run(async (ctx) => {
      await ctx.db.patch(holder, { sportId: w.sportId });
    });
    const swept = await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "nhl" });
    expect(swept.cleared).toBe(1);
    expect(await rows(t)).toHaveLength(0);
  });

  test("a deployment with no hockey row: an outside-sport question never holds and approve refuses", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const holder = await hockeyHolderOutsideSport(t, w);
    await t.run(async (ctx) => {
      await ctx.db.delete(w.sportId);
    });
    const [row] = await rows(t);
    // Unknown never holds: the row reads as stale, so approve refuses to write.
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: holder });
    expect(res).toEqual({ status: "stale" });
    expect(await slotsOf(t, holder)).toEqual([["nhlPlayerId", PLAYER_ID]]);
    const sports = await t.run(async (ctx) =>
      (await ctx.db.query("playerSports").collect()).filter((r) => r.playerId === holder),
    );
    expect(sports).toEqual([]);
  });
});

describe("nhl questions: roster, name, draftee and coach", () => {
  test("a roster question: 'same as' links nhlPlayerId and writes the one-season stint", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t, w.a, "nhlPlayerId", PLAYER_ID, { rosterTeamId: w.team });
    const [row] = await rows(t);
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.a });
    expect(res).toMatchObject({ status: "approved", playerId: w.a });
    expect(await slotsOf(t, w.a)).toEqual([["nhlPlayerId", PLAYER_ID]]);
    // Season 2026 is `{2026, 2026}`: an NHL season is one stored year, never two.
    expect((await playerOf(t, w.a))?.teamYears).toEqual([{ teamId: w.team, fromYear: S, toYear: S }]);
    expect(await rows(t)).toHaveLength(0);
  });

  test("a draftee question: linking writes nhlPlayerId and no stint", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t, w.a, "nhlPlayerId", PLAYER_ID, { source: "draft" });
    const [row] = await rows(t);
    expect(row.source).toBe("draft");
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.a });
    expect(res).toMatchObject({ status: "approved", playerId: w.a });
    expect(await slotsOf(t, w.a)).toEqual([["nhlPlayerId", PLAYER_ID]]);
    expect((await playerOf(t, w.a))?.teamYears).toBeUndefined();
    expect(await rows(t)).toHaveLength(0);
  });

  test("a coach question: approving onto the other same-name player links nhlCoachId there, with a manager stint", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t, w.a, "nhlCoachId", COACH_ID, {
      source: "manager",
      rosterTeamId: w.team,
      otherPlayerIds: [w.b],
    });
    const [row] = await rows(t);
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.b });
    expect(res).toMatchObject({ status: "approved", playerId: w.b });
    // The coach's own slot, never the player slot, and only on the player chosen.
    expect(await slotsOf(t, w.b)).toEqual([["nhlCoachId", COACH_ID]]);
    expect(await slotsOf(t, w.a)).toEqual([]);
    expect((await playerOf(t, w.b))?.teamYears).toEqual([
      { teamId: w.team, fromYear: S, toYear: S, role: "manager" },
    ]);
    expect((await playerOf(t, w.a))?.teamYears).toBeUndefined();
    expect(await rows(t)).toHaveLength(0);
  });

  test("a coach and the player he was may hold both ids: each question links its own slot", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.a, "nhlPlayerId", PLAYER_ID);
    });
    await plant(t, w.a, "nhlCoachId", COACH_ID, { source: "manager", rosterTeamId: w.team });
    const [row] = await rows(t);
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.a });
    expect(res).toMatchObject({ status: "approved", playerId: w.a });
    expect((await slotsOf(t, w.a)).sort()).toEqual([
      ["nhlCoachId", COACH_ID],
      ["nhlPlayerId", PLAYER_ID],
    ]);
  });

  test("a roster question: a new player gets the id and the stint", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t, w.a, "nhlPlayerId", PLAYER_ID, { rosterTeamId: w.team, mlbName: "Quill Ferrant" });
    const [row] = await rows(t);
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: "new" });
    expect(res.status).toBe("approved");
    const made = res.playerId;
    expect(made).toBeDefined();
    expect(made).not.toBe(w.a);
    expect(await slotsOf(t, made as Id<"players">)).toEqual([["nhlPlayerId", PLAYER_ID]]);
    const player = await playerOf(t, made as Id<"players">);
    expect(player?.sportId).toBe(w.sportId);
    expect(player?.teamYears).toEqual([{ teamId: w.team, fromYear: S, toYear: S }]);
    expect(await slotsOf(t, w.a)).toEqual([]);
  });

  test("a name question: approve renames the player, dismiss keeps our name and the NHL's as an alias", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const plantName = (targetId: Id<"players">, mlbName: string) =>
      t.run(async (ctx) => {
        await upsertSuggestion(ctx, {
          kind: "playerName",
          targetId,
          season: S,
          syncSource: "nhl",
          mlbName,
        });
      });
    await plantName(w.a, "Quillan Ferrent");
    await plantName(w.other, "Orin Ferrante");
    const [first, second] = await rows(t);
    const approved = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: first._id });
    expect(approved).toEqual({ status: "approved" });
    const dismissed = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: second._id });
    expect(dismissed).toMatchObject({ status: "dismissed" });
    expect(await rows(t)).toHaveLength(0);
    const renamed = await playerOf(t, first.targetId as Id<"players">);
    const kept = await playerOf(t, second.targetId as Id<"players">);
    expect(renamed?.name).toBe("Quillan Ferrent");
    expect(kept?.name).toBe("Orin Ferrent");
    expect(kept?.aliases).toContain("Orin Ferrante");
  });

  test("dismiss on a roster question deletes it and links nothing; a refresh replaces it in place", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t, w.a, "nhlPlayerId", PLAYER_ID, { rosterTeamId: w.team });
    // Raised again with the same content: nothing is written.
    const unchanged = await t.run(async (ctx) =>
      upsertSuggestion(ctx, {
        kind: "playerIdentity",
        targetId: w.a,
        season: S,
        syncSource: "nhl",
        reason: "nameTie",
        sourceId: { slot: "nhlPlayerId", value: PLAYER_ID },
        mlbName: "Quill Ferrent",
        otherPlayerIds: [],
        rosterTeamId: w.team,
      }),
    );
    expect(unchanged).toBe("unchanged");
    // Raised again with a candidate the night found since: one row, updated.
    const updated = await t.run(async (ctx) =>
      upsertSuggestion(ctx, {
        kind: "playerIdentity",
        targetId: w.a,
        season: S,
        syncSource: "nhl",
        reason: "nameTie",
        sourceId: { slot: "nhlPlayerId", value: PLAYER_ID },
        mlbName: "Quill Ferrent",
        otherPlayerIds: [w.b],
        rosterTeamId: w.team,
      }),
    );
    expect(updated).toBe("updated");
    const [row, ...rest] = await rows(t);
    expect(rest).toEqual([]);
    expect(row.kind === "playerIdentity" && row.otherPlayerIds).toEqual([w.b]);
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: row._id });
    expect(res).toMatchObject({ status: "dismissed" });
    expect(await rows(t)).toHaveLength(0);
    expect(await slotsOf(t, w.a)).toEqual([]);
  });

  test("the review panel's read names the NHL as the source and shows a one-year season", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t, w.a, "nhlPlayerId", PLAYER_ID, { rosterTeamId: w.team });
    const views = await t
      .withIdentity(ADMIN)
      .query(api.mlbSyncSuggestions.forTarget, { targetId: w.a });
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ kind: "playerIdentity", syncSource: "nhl", season: S });
    // A one-year season carries no start year; the id never leaves the server.
    expect(views[0]).not.toHaveProperty("seasonFromYear");
    expect(JSON.stringify(views[0])).not.toContain(PLAYER_ID);
  });
});
