/**
 * NEO-873 — the same-name read an automatic link depends on.
 *
 * Jason, 2026-12-17: "32 feels reasonable I gotta think if there are more than
 * 32 players with the same name in the same sport that would be an extreme edge
 * case. ... if we hit a case where there are more than 32 then don't try to
 * match and force the user to do it."
 *
 * `namesakesForAutoLink` reads up to `PLAYER_AUTO_LINK_SCAN_LIMIT` (32) players
 * and says whether it stopped short (`overflow`). `sameNamePlayers` keeps its
 * window of `PLAYER_AMBIGUITY_SCAN_LIMIT` (8) for the pickers and lookups. This
 * file pins the boundary of the first, and that the second did not move.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import {
  PLAYER_AMBIGUITY_SCAN_LIMIT,
  PLAYER_AUTO_LINK_SCAN_LIMIT,
  namesakesForAutoLink,
  normalizePlayerName,
  sameNamePlayers,
} from "./players";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const NAME = "Chris Jones";
const KEY = normalizePlayerName(NAME);

type T = ReturnType<typeof convexTest>;

async function seedSports(t: T) {
  return t.run(async (ctx) => {
    const make = (value: string) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value,
        platformData: {},
        children: [],
        lastUpdated: Date.now(),
      });
    return { football: await make("Football"), baseball: await make("Baseball") };
  });
}

async function addJones(t: T, sportId: Id<"selectorOptions">, count: number) {
  return t.run(async (ctx) => {
    const ids: Array<Id<"players">> = [];
    for (let i = 0; i < count; i++) {
      ids.push(
        await ctx.db.insert("players", {
          name: NAME,
          nameNormalized: KEY,
          sportId,
          lastUpdated: Date.now(),
        }),
      );
    }
    return ids;
  });
}

/** Players with another name who answer to "Chris Jones" through an alias row. */
async function addAliasHolders(t: T, sportId: Id<"selectorOptions">, count: number) {
  return t.run(async (ctx) => {
    const ids: Array<Id<"players">> = [];
    for (let i = 0; i < count; i++) {
      const name = `Holder Number${i}`;
      const id = await ctx.db.insert("players", {
        name,
        nameNormalized: normalizePlayerName(name),
        sportId,
        lastUpdated: Date.now(),
      });
      await ctx.db.insert("playerAliases", { playerId: id, sportId, aliasNormalized: KEY });
      ids.push(id);
    }
    return ids;
  });
}

const autoLink = (t: T, sportId: Id<"selectorOptions">) =>
  t.run(async (ctx) => namesakesForAutoLink(ctx, KEY, sportId));

describe("NEO-873: namesakesForAutoLink reads up to 32 and says when there are more", () => {
  test("the limits are 8 for the pickers and 32 for automatic links", () => {
    expect(PLAYER_AMBIGUITY_SCAN_LIMIT).toBe(8);
    expect(PLAYER_AUTO_LINK_SCAN_LIMIT).toBe(32);
  });

  test("no namesakes: an empty list, no overflow", async () => {
    const t = convexTest(schema, modules);
    const { football } = await seedSports(t);
    expect(await autoLink(t, football)).toEqual({ players: [], overflow: false });
  });

  test("exactly 32 same-name rows are all returned and it is not an overflow", async () => {
    const t = convexTest(schema, modules);
    const { football } = await seedSports(t);
    const ids = await addJones(t, football, PLAYER_AUTO_LINK_SCAN_LIMIT);

    const scan = await autoLink(t, football);

    expect(scan.overflow).toBe(false);
    expect(scan.players.map((p) => p._id)).toEqual(ids);
  });

  test("33 same-name rows overflow, and the list is the first 32", async () => {
    const t = convexTest(schema, modules);
    const { football } = await seedSports(t);
    const ids = await addJones(t, football, PLAYER_AUTO_LINK_SCAN_LIMIT + 1);

    const scan = await autoLink(t, football);

    expect(scan.overflow).toBe(true);
    expect(scan.players).toHaveLength(PLAYER_AUTO_LINK_SCAN_LIMIT);
    expect(scan.players.map((p) => p._id)).toEqual(ids.slice(0, PLAYER_AUTO_LINK_SCAN_LIMIT));
  });

  test("namesakes in another sport never count toward the limit", async () => {
    const t = convexTest(schema, modules);
    const { football, baseball } = await seedSports(t);
    await addJones(t, baseball, PLAYER_AUTO_LINK_SCAN_LIMIT + 5);
    const mine = await addJones(t, football, 2);

    const scan = await autoLink(t, football);

    expect(scan.overflow).toBe(false);
    expect(scan.players.map((p) => p._id)).toEqual(mine);
  });

  test("20 primary rows plus 13 distinct alias holders overflow; 12 do not", async () => {
    const overflowing = convexTest(schema, modules);
    const a = await seedSports(overflowing);
    await addJones(overflowing, a.football, 20);
    await addAliasHolders(overflowing, a.football, 13);
    const over = await autoLink(overflowing, a.football);
    expect(over.overflow).toBe(true);
    expect(over.players).toHaveLength(PLAYER_AUTO_LINK_SCAN_LIMIT);

    const fits = convexTest(schema, modules);
    const b = await seedSports(fits);
    await addJones(fits, b.football, 20);
    await addAliasHolders(fits, b.football, 12);
    const under = await autoLink(fits, b.football);
    expect(under.overflow).toBe(false);
    expect(under.players).toHaveLength(PLAYER_AUTO_LINK_SCAN_LIMIT);
  });

  test("33 alias rows overflow even when their players are gone", async () => {
    const t = convexTest(schema, modules);
    const { football } = await seedSports(t);
    const holders = await addAliasHolders(t, football, PLAYER_AUTO_LINK_SCAN_LIMIT + 1);
    await t.run(async (ctx) => {
      for (const id of holders) await ctx.db.delete(id);
    });

    const scan = await autoLink(t, football);

    // The index says more than 32 answer to the name; a list of residue is not
    // a complete list, so nothing may be linked from it.
    expect(scan.overflow).toBe(true);
    expect(scan.players).toEqual([]);
  });

  test("33 extra-sport members overflow", async () => {
    const t = convexTest(schema, modules);
    const { football, baseball } = await seedSports(t);
    const ids = await addJones(t, football, PLAYER_AUTO_LINK_SCAN_LIMIT + 1);
    await t.run(async (ctx) => {
      for (const playerId of ids) {
        await ctx.db.insert("playerSports", { playerId, sportId: baseball, nameNormalized: KEY });
      }
    });

    const scan = await autoLink(t, baseball);

    expect(scan.overflow).toBe(true);
    expect(scan.players).toHaveLength(PLAYER_AUTO_LINK_SCAN_LIMIT);
  });

  test("a player on the primary and alias legs counts once", async () => {
    const t = convexTest(schema, modules);
    const { football } = await seedSports(t);
    const ids = await addJones(t, football, PLAYER_AUTO_LINK_SCAN_LIMIT);
    await t.run(async (ctx) => {
      await ctx.db.insert("playerAliases", {
        playerId: ids[0],
        sportId: football,
        aliasNormalized: KEY,
      });
    });

    const scan = await autoLink(t, football);

    expect(scan.overflow).toBe(false);
    expect(scan.players).toHaveLength(PLAYER_AUTO_LINK_SCAN_LIMIT);
  });
});

describe("NEO-873: sameNamePlayers keeps its window of 8", () => {
  test("12 same-name rows return the first 8, in creation order", async () => {
    const t = convexTest(schema, modules);
    const { football } = await seedSports(t);
    const ids = await addJones(t, football, 12);

    const rows = await t.run(async (ctx) => sameNamePlayers(ctx, KEY, football));

    expect(rows.map((p) => p._id)).toEqual(ids.slice(0, PLAYER_AMBIGUITY_SCAN_LIMIT));
  });
});
