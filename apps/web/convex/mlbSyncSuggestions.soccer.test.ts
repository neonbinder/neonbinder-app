/**
 * NEO-956 - answering an ESPN soccer "Who is this?" question, for the men's and
 * the women's athlete id. Rows are planted straight; nothing here reaches the
 * network. Every person and id is invented.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import type { PlayerSourceSlot } from "./lib/sourceSlots";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };
type T = ReturnType<typeof convexTest>;
const S = 2026;
const ATHLETE = "9400501";
const LAST_UPDATED = 1_700_000_000_000;

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sport = (value: string) =>
      ctx.db.insert("selectorOptions", { level: "sport", value, platformData: {}, children: [], lastUpdated: LAST_UPDATED });
    const sportId = await sport("Soccer");
    const hockey = await sport("Hockey");
    const team = await ctx.db.insert("teams", {
      name: "Harbor Rovers",
      nameNormalized: normalizeTeamName("Harbor Rovers"),
      sportId,
      lastUpdated: LAST_UPDATED,
    });
    const player = (name: string, inSport: Id<"selectorOptions"> = sportId) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalizePlayerName(name),
        sportId: inSport,
        lastUpdated: LAST_UPDATED,
      });
    return {
      sportId,
      hockey,
      team,
      a: await player("Quill Ferrent"),
      b: await player("Quill Ferrent"),
      skater: await player("Quill Ferrent", hockey),
    };
  });
}

const plant = (
  t: T,
  targetId: Id<"players">,
  slot: PlayerSourceSlot,
  rosterTeamId: Id<"teams">,
  extra: { reason?: "nameTie" | "holderOutsideSport"; otherPlayerIds?: Id<"players">[] } = {},
) =>
  t.run(async (ctx) =>
    ctx.db.insert("mlbSyncSuggestions", {
      kind: "playerIdentity",
      targetId,
      season: S,
      syncSource: "espnSoccer",
      reason: extra.reason ?? "nameTie",
      sourceId: { slot, value: ATHLETE },
      mlbName: "Quill Ferrent",
      otherPlayerIds: extra.otherPlayerIds ?? [],
      rosterTeamId,
      updatedAt: Date.now(),
    }),
  );

const approve = (t: T, suggestionId: Id<"mlbSyncSuggestions">, choice: Id<"players"> | "new") =>
  t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.approve, { suggestionId, choice });

const slotsOf = (t: T, playerId: Id<"players">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("playerSourceIds").collect())
      .filter((r) => r.playerId === playerId)
      .map((r) => [r.slot, r.value]),
  );
const playerOf = (t: T, id: Id<"players">) => t.run(async (ctx) => ctx.db.get(id));
const rows = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const sportsAddedTo = (t: T, playerId: Id<"players">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("playerSports").collect()).filter((r) => r.playerId === playerId).map((r) => r.sportId),
  );

describe.each([
  ["men's", "espnSoccerAthleteId"],
  ["women's", "espnWomensSoccerAthleteId"],
] as const)("approving an ESPN soccer question for the %s athlete id", (_label, slot) => {
  test("'this player' links the id in that slot and gives a stint of the one season", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await plant(t, w.a, slot, w.team, { otherPlayerIds: [w.b] });
    expect(await approve(t, id, w.b)).toMatchObject({ status: "approved", playerId: w.b });
    expect(await slotsOf(t, w.b)).toEqual([[slot, ATHLETE]]);
    expect(await slotsOf(t, w.a)).toEqual([]);
    expect((await playerOf(t, w.b))?.teamYears).toEqual([{ teamId: w.team, fromYear: S, toYear: S }]);
    expect(await rows(t)).toEqual([]);
  });

  test("'this player' for a holder outside soccer adds Soccer to them", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.skater, slot, ATHLETE);
    });
    const id = await plant(t, w.skater, slot, w.team, { reason: "holderOutsideSport" });
    expect(await approve(t, id, w.skater)).toMatchObject({ status: "approved", playerId: w.skater });
    expect(await sportsAddedTo(t, w.skater)).toEqual([w.sportId]);
    expect((await playerOf(t, w.skater))?.teamYears).toEqual([{ teamId: w.team, fromYear: S, toYear: S }]);
    expect(await rows(t)).toEqual([]);
  });

  test("'a new player' creates them in Soccer with the id and the stint", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await plant(t, w.a, slot, w.team);
    const res = await approve(t, id, "new");
    expect(res.status).toBe("approved");
    const made = res.playerId as Id<"players">;
    expect([w.a, w.b, w.skater]).not.toContain(made);
    expect(await playerOf(t, made)).toMatchObject({
      sportId: w.sportId,
      teamYears: [{ teamId: w.team, fromYear: S, toYear: S }],
    });
    expect(await slotsOf(t, made)).toEqual([[slot, ATHLETE]]);
    expect(await slotsOf(t, w.a)).toEqual([]);
    expect(await rows(t)).toEqual([]);
  });
});
