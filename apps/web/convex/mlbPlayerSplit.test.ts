/**
 * NEO-701 / NEO-696 — `splitMergedPlayer`, the one-off repair for a player row
 * that merges two people. Run by hand (an internal mutation), so every guard is
 * pinned: a refusal writes nothing, and a dry run writes nothing.
 *
 * The fixture is Luis Garcia-shaped: P holds one person's MLB id and birth
 * date, plus stints and an alias that belong to a second person, and a card
 * that is linked to P. Ids are invented (>= 900000).
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { addPlayer, addTeam, printCard, seedTidyWorld } from "../lib/testing/tidy-world";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };

// An apply is armed by a deployment flag; every test but the unarmed one sets it.
beforeEach(() => {
  process.env.ALLOW_PLAYER_SPLIT = "true";
});
afterEach(() => {
  delete process.env.ALLOW_PLAYER_SPLIT;
});

/** The id and date P holds now (they belong to the second person). */
const HELD = { mlbamId: 900601, birthDate: "1990-05-06" };
/** The id and date P keeps (the first person's). */
const KEPT = { mlbamId: 900602, birthDate: "1987-02-03" };

async function world() {
  const t = convexTest(schema, modules);
  const w = await t.run(async (ctx) => {
    const base = await seedTidyWorld(ctx);
    const leon = await addTeam(ctx, base, "Leon", "Bravos");
    const durango = await addTeam(ctx, base, "Durango", "Generals");
    const home = base.padres;
    const player = await addPlayer(
      ctx,
      base,
      "Luis Garcia",
      [
        { teamId: home, fromYear: 2010, toYear: 2014 }, // the first person's
        { teamId: leon, fromYear: 2018, toYear: 2019 }, // the second person's
        { teamId: durango, fromYear: 2021 }, // the second person's, still open
      ],
      {
        externalIds: { mlbamId: HELD.mlbamId, wikidataId: "Q777" },
        birthDate: HELD.birthDate,
        birthYear: 1990,
        aliases: ["Lucho Garcia", "Luisito Garcia"],
      },
    );
    await ctx.db.insert("playerAliases", {
      playerId: player,
      sportId: base.sport,
      aliasNormalized: normalizeEntityName("Lucho Garcia"),
    } as never);
    await ctx.db.insert("playerAliases", {
      playerId: player,
      sportId: base.sport,
      aliasNormalized: normalizeEntityName("Luisito Garcia"),
    } as never);
    const cardId = await printCard(ctx, base, {
      number: "7",
      extra: { playerIds: [player], playerLinks: [{ playerId: player, nameOnCard: "Luis Garcia" }] },
    });
    // Raised when nobody held the incoming (kept) id and the lone candidate held another one.
    await ctx.db.insert("mlbSyncSuggestions", {
      kind: "playerIdentity",
      targetId: player,
      season: 2026,
      updatedAt: 1,
      reason: "holdsOtherId",
      mlbamId: KEPT.mlbamId,
      mlbName: "Luis Garcia",
      otherPlayerIds: [],
    });
    return { ...base, leon, durango, home, player, cardId };
  });
  return { t, ...w };
}
type World = Awaited<ReturnType<typeof world>>;

const plan = (w: World, over: Record<string, unknown> = {}) => ({
  confirm: "SPLIT MERGED PLAYER" as const,
  apply: true,
  playerId: w.player,
  expect: HELD,
  keep: KEPT,
  newPlayer: { name: "Luis Garcia", mlbamId: HELD.mlbamId, birthDate: HELD.birthDate },
  moveStints: [
    { teamId: w.leon, fromYear: 2018, toYear: 2019 },
    { teamId: w.durango, fromYear: 2021 },
  ],
  moveAliases: ["Luisito Garcia"],
  ...over,
});

const run = (w: World, over: Record<string, unknown> = {}) =>
  w.t.mutation(internal.mlbPlayerSplit.splitMergedPlayer, plan(w, over) as never);

/** Every table the split could touch, whole. */
const snapshot = (w: World) =>
  w.t.run(async (ctx) => ({
    players: await ctx.db.query("players").collect(),
    playerAliases: await ctx.db.query("playerAliases").collect(),
    playerSports: await ctx.db.query("playerSports").collect(),
    cards: await ctx.db.query("cardChecklist").collect(),
    suggestions: await ctx.db.query("mlbSyncSuggestions").collect(),
    teams: await ctx.db.query("teams").collect(),
  }));

describe("splitMergedPlayer: guards refuse and write nothing", () => {
  const refusals: Array<[string, (w: World) => Record<string, unknown>, RegExp]> = [
    ["the player's MLB id is not what the plan expects", () => ({ expect: { ...HELD, mlbamId: 900699 } }), /not what the plan expects/],
    ["the player's birth date is not what the plan expects", () => ({ expect: { ...HELD, birthDate: "1990-05-07" } }), /not what the plan expects/],
    ["the new player's MLB id is not the one the player holds", () => ({
      newPlayer: { name: "Luis Garcia", mlbamId: 900698, birthDate: HELD.birthDate },
    }), /must take the MLB id/],
    ["the new player's birth date is not the one the player holds", () => ({
      newPlayer: { name: "Luis Garcia", mlbamId: HELD.mlbamId, birthDate: "1990-05-07" },
    }), /must take the birth date/],
    ["the id the plan keeps is the one the player holds", () => ({ keep: { ...KEPT, mlbamId: HELD.mlbamId } }), /already holds the MLB id/],
    ["the id the plan keeps is not a valid MLB id", () => ({ keep: { ...KEPT, mlbamId: 1.5 } }), /not a valid MLB id/],
    ["the kept birth date is not a real date", () => ({ keep: { ...KEPT, birthDate: "1987-02-30" } }), /real date/],
    ["a stint to move matches none of the player's stints", (w) => ({
      moveStints: [{ teamId: w.leon, fromYear: 2018, toYear: 2020 }],
    }), /matches 0/],
    ["a stint to move differs only in its role", (w) => ({
      moveStints: [{ teamId: w.leon, fromYear: 2018, toYear: 2019, role: "manager" }],
    }), /matches 0/],
    ["an alias to move is not on the player", () => ({ moveAliases: ["Nobody Garcia"] }), /not one of the player's aliases/],
    ["the confirm phrase is wrong", () => ({ confirm: "SPLIT" }), /./],
  ];

  test.each(refusals)("%s", async (_name, over, error) => {
    const w = await world();
    const before = await snapshot(w);
    await expect(run(w, over(w))).rejects.toThrow(error);
    expect(await snapshot(w)).toEqual(before);
  });

  test("a stint to move that matches two of the player's stints is refused", async () => {
    const w = await world();
    await w.t.run(async (ctx) =>
      ctx.db.patch(w.player, {
        teamYears: [
          { teamId: w.leon, fromYear: 2018, toYear: 2019 },
          { teamId: w.leon, fromYear: 2018, toYear: 2019 },
        ],
      }),
    );
    const before = await snapshot(w);
    await expect(run(w, { moveStints: [{ teamId: w.leon, fromYear: 2018, toYear: 2019 }] })).rejects.toThrow(/matches 2/);
    expect(await snapshot(w)).toEqual(before);
  });

  test("another player already holding the id the plan keeps is refused", async () => {
    const w = await world();
    await w.t.run(async (ctx) => addPlayer(ctx, w, "Someone Else", undefined, { externalIds: { mlbamId: KEPT.mlbamId } }));
    const before = await snapshot(w);
    await expect(run(w)).rejects.toThrow(/already holds the MLB id/);
    expect(await snapshot(w)).toEqual(before);
  });

  test("a player that does not exist is refused", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      await ctx.db.delete(w.cardId);
      await ctx.db.delete(w.player);
    });
    await expect(run(w)).rejects.toThrow(/does not exist/);
  });

  test("a plan with one good stint and one bad one refuses the whole plan", async () => {
    const w = await world();
    const before = await snapshot(w);
    await expect(
      run(w, {
        moveStints: [
          { teamId: w.leon, fromYear: 2018, toYear: 2019 },
          { teamId: w.durango, fromYear: 2021, toYear: 2022 },
        ],
      }),
    ).rejects.toThrow(/matches 0/);
    expect(await snapshot(w)).toEqual(before);
  });
});

describe("splitMergedPlayer: the apply flag", () => {
  test.each([[undefined], ["false"], ["1"], ["TRUE"]])(
    "an apply with ALLOW_PLAYER_SPLIT=%s is refused before any write",
    async (flag) => {
      const w = await world();
      if (flag === undefined) delete process.env.ALLOW_PLAYER_SPLIT;
      else process.env.ALLOW_PLAYER_SPLIT = flag;
      const before = await snapshot(w);
      await expect(run(w)).rejects.toThrow(/ALLOW_PLAYER_SPLIT/);
      expect(await snapshot(w)).toEqual(before);
    },
  );

  test("a dry run needs no flag", async () => {
    const w = await world();
    delete process.env.ALLOW_PLAYER_SPLIT;
    const result = await run(w, { apply: false });
    expect(result.applied).toBe(false);
  });
});

describe("splitMergedPlayer: dry run", () => {
  test("writes nothing and returns the projections without a new player id", async () => {
    const w = await world();
    const before = await snapshot(w);
    const result = await run(w, { apply: false });
    expect(await snapshot(w)).toEqual(before);
    expect(result.applied).toBe(false);
    expect(result.newPlayerId).toBeUndefined();
    expect(result.before).toMatchObject({ mlbamId: HELD.mlbamId, birthDate: HELD.birthDate });
    expect(result.after.player).toMatchObject({ mlbamId: KEPT.mlbamId, birthDate: KEPT.birthDate, birthYear: 1987 });
    expect(result.after.newPlayer).toMatchObject({ mlbamId: HELD.mlbamId, birthDate: HELD.birthDate, birthYear: 1990 });
  });

  test("predicts exactly what the apply then leaves", async () => {
    const w = await world();
    const dry = await run(w, { apply: false });
    const applied = await run(w);
    expect(applied.applied).toBe(true);
    expect(applied.before).toEqual(dry.before);
    expect(applied.after.player).toEqual(dry.after.player);
    expect(applied.after.newPlayer).toEqual(dry.after.newPlayer);
  });
});

describe("splitMergedPlayer: apply", () => {
  test("P keeps the first person's id and date, and gives up the moved stints and alias", async () => {
    const w = await world();
    await run(w);
    const p = (await w.t.run(async (ctx) => ctx.db.get(w.player)))!;
    expect(p.externalIds).toEqual({ mlbamId: KEPT.mlbamId, wikidataId: "Q777" });
    expect(p.birthDate).toBe(KEPT.birthDate);
    expect(p.birthYear).toBe(1987);
    expect(p.teamYears).toEqual([{ teamId: w.home, fromYear: 2010, toYear: 2014 }]);
    expect(p.aliases).toEqual(["Lucho Garcia"]);
    const aliasRows = await w.t.run(async (ctx) =>
      ctx.db.query("playerAliases").withIndex("by_player_id", (q) => q.eq("playerId", w.player)).collect(),
    );
    expect(aliasRows.map((a) => a.aliasNormalized)).toEqual([normalizeEntityName("Lucho Garcia")]);
  });

  test("the new player takes the held id and date, the moved stints (open stint kept) and the moved alias", async () => {
    const w = await world();
    const result = await run(w);
    expect(result.newPlayerId).toBeDefined();
    const created = (await w.t.run(async (ctx) => ctx.db.get(result.newPlayerId!)))!;
    expect(created).toMatchObject({
      name: "Luis Garcia",
      sportId: w.sport,
      birthDate: HELD.birthDate,
      birthYear: 1990,
      aliases: ["Luisito Garcia"],
    });
    expect(created.externalIds?.mlbamId).toBe(HELD.mlbamId);
    expect(created.teamYears).toEqual([
      { teamId: w.leon, fromYear: 2018, toYear: 2019 },
      { teamId: w.durango, fromYear: 2021 },
    ]);
    expect(created.teamYears![1]).not.toHaveProperty("toYear");
    const aliasRows = await w.t.run(async (ctx) =>
      ctx.db.query("playerAliases").withIndex("by_player_id", (q) => q.eq("playerId", created._id)).collect(),
    );
    expect(aliasRows.map((a) => a.aliasNormalized)).toEqual([normalizeEntityName("Luisito Garcia")]);
  });

  test("a moved manager stint keeps its role on the new player", async () => {
    const w = await world();
    await w.t.run(async (ctx) =>
      ctx.db.patch(w.player, {
        teamYears: [
          { teamId: w.home, fromYear: 2010, toYear: 2014 },
          { teamId: w.leon, fromYear: 2018, toYear: 2019, role: "manager" },
        ],
      }),
    );
    const result = await run(w, { moveStints: [{ teamId: w.leon, fromYear: 2018, toYear: 2019, role: "manager" }] });
    const created = (await w.t.run(async (ctx) => ctx.db.get(result.newPlayerId!)))!;
    expect(created.teamYears).toEqual([{ teamId: w.leon, fromYear: 2018, toYear: 2019, role: "manager" }]);
  });

  test("no card row changes, no player is deleted, and exactly one player is added", async () => {
    const w = await world();
    const before = await snapshot(w);
    await run(w);
    const after = await snapshot(w);
    expect(after.cards).toEqual(before.cards);
    expect(after.teams).toEqual(before.teams);
    expect(after.players).toHaveLength(before.players.length + 1);
    const ids = new Set(after.players.map((p: Doc<"players">) => p._id));
    for (const p of before.players) expect(ids.has(p._id)).toBe(true);
    // The card is still linked to P, not to the new person.
    expect(after.cards[0].playerIds).toEqual([w.player]);
  });

  test("the holdsOtherId suggestion no longer holds afterwards", async () => {
    const w = await world();
    const admin = w.t.withIdentity(ADMIN);
    const forP = () => admin.query(api.mlbSyncSuggestions.forTarget, { targetId: w.player });
    // Not vacuous: it is listed before the split.
    expect((await forP()).map((r) => r.kind)).toEqual(["playerIdentity"]);
    const before = (await snapshot(w)).suggestions;
    await run(w);
    expect(await forP()).toEqual([]);
    // The split never touches a suggestion row; the row simply stopped holding.
    expect((await snapshot(w)).suggestions).toEqual(before);
  });

  test("the holder of each id is now one player", async () => {
    const w = await world();
    const result = await run(w);
    const holders = async (mlbamId: number) =>
      (await w.t.run(async (ctx) => ctx.db.query("players").collect()))
        .filter((p) => p.externalIds?.mlbamId === mlbamId)
        .map((p) => p._id);
    expect(await holders(KEPT.mlbamId)).toEqual([w.player]);
    expect(await holders(HELD.mlbamId)).toEqual([result.newPlayerId]);
  });
});
