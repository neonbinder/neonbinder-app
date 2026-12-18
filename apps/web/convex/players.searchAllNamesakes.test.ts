/**
 * NEO-865 — `players.search` with `allNamesakes`, the "Link to existing…"
 * search's way of reaching every man of one name (the default result is 10 rows,
 * the list cuts to 8, so a thirteenth namesake was out of reach).
 *
 * Every other caller of `search` (the pickers, the Players admin, the merge
 * dialog) sends no such argument, and their result must not move.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { PLAYER_AUTO_LINK_SCAN_LIMIT, normalizePlayerName, search } from "./players";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;

const USER = {
  subject: "user_search_namesakes_865",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|user_search_namesakes_865",
  role: "user",
};

const NAME = "Chris Jones";

async function seedSport(t: T, value: string): Promise<Id<"selectorOptions">> {
  return t.run((ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value,
      platformData: {},
      children: [],
      lastUpdated: Date.now(),
    }),
  );
}

async function seedNamesakes(
  t: T,
  sportId: Id<"selectorOptions">,
  count: number,
  opts: { name?: string; ownTeam?: boolean } = {},
): Promise<Array<Id<"players">>> {
  const name = opts.name ?? NAME;
  return t.run(async (ctx) => {
    const ids: Array<Id<"players">> = [];
    for (let i = 0; i < count; i++) {
      let teamYears: Array<{ teamId: Id<"teams">; fromYear: number; toYear?: number }> | undefined;
      if (opts.ownTeam) {
        const teamId = await ctx.db.insert("teams", {
          location: `City${i}`,
          name: `Team${i}`,
          nameNormalized: `team${i} city${i}`,
          sportId,
          lastUpdated: Date.now(),
        });
        teamYears = [{ teamId, fromYear: 2000 + (i % 20), toYear: 2001 + (i % 20) }];
      }
      ids.push(
        await ctx.db.insert("players", {
          name,
          nameNormalized: normalizePlayerName(name),
          sportId,
          ...(teamYears ? { teamYears } : {}),
          lastUpdated: Date.now(),
        }),
      );
    }
    return ids;
  });
}

async function seedAliasHolder(t: T, sportId: Id<"selectorOptions">, holderName: string) {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("players", {
      name: holderName,
      nameNormalized: normalizePlayerName(holderName),
      sportId,
      lastUpdated: Date.now(),
    });
    await ctx.db.insert("playerAliases", {
      playerId: id,
      sportId,
      aliasNormalized: normalizePlayerName(NAME),
    });
    return id;
  });
}

const run = (t: T, args: Record<string, unknown>) =>
  t.withIdentity(USER).query(api.players.search, args as never);

describe("players.search allNamesakes (NEO-865)", () => {
  test("13 men of one name: without the argument 10 rows and no exactName; with it all 13, each marked", async () => {
    const t = convexTest(schema, modules);
    const football = await seedSport(t, "Football");
    const ids = await seedNamesakes(t, football, 13);

    const plain = await run(t, { query: NAME, sportId: football });
    const all = await run(t, { query: NAME, sportId: football, allNamesakes: true });

    expect(plain).toHaveLength(10);
    expect(plain.every((r) => !("exactName" in r))).toBe(true);
    expect(all.map((r) => r._id).sort()).toEqual([...ids].sort());
    expect(all.every((r) => r.exactName === true)).toBe(true);
    // The rows the usual search returns keep their place at the front.
    expect(all.slice(0, 10).map((r) => r._id)).toEqual(plain.map((r) => r._id));
  });

  test("another caller's result is unchanged by the argument existing: same rows, same keys, no exactName", async () => {
    const t = convexTest(schema, modules);
    const football = await seedSport(t, "Football");
    await seedNamesakes(t, football, 13);
    await seedNamesakes(t, football, 3, { name: "Chris Johnson" });

    for (const args of [
      { query: NAME, sportId: football },
      { query: NAME },
      { query: "Chris", sportId: football, limit: 5 },
    ]) {
      const rows = await run(t, args);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => !("exactName" in r))).toBe(true);
    }
    // Without a sport the argument is ignored.
    const noSport = await run(t, { query: NAME, allNamesakes: true });
    const noSportPlain = await run(t, { query: NAME });
    expect(noSport).toEqual(noSportPlain);
  });

  test("text that is not a full name marks nothing and returns the usual rows", async () => {
    const t = convexTest(schema, modules);
    const football = await seedSport(t, "Football");
    await seedNamesakes(t, football, 13);

    const partial = await run(t, { query: "Chris Jo", sportId: football, allNamesakes: true });
    const plain = await run(t, { query: "Chris Jo", sportId: football });

    expect(partial).toEqual(plain);
  });

  test("namesakes of another sport are not added", async () => {
    const t = convexTest(schema, modules);
    const football = await seedSport(t, "Football");
    const baseball = await seedSport(t, "Baseball");
    await seedNamesakes(t, football, 12);
    const mine = await seedNamesakes(t, baseball, 2);

    const rows = await run(t, { query: NAME, sportId: baseball, allNamesakes: true });

    expect(rows.map((r) => r._id).sort()).toEqual([...mine].sort());
  });

  test("a namesake that answers through an alias is added, marked, under its own name", async () => {
    const t = convexTest(schema, modules);
    const football = await seedSport(t, "Football");
    await seedNamesakes(t, football, 12);
    const holder = await seedAliasHolder(t, football, "Christian Jones-Smith");

    const rows = await run(t, { query: NAME, sportId: football, allNamesakes: true });

    expect(rows).toHaveLength(13);
    const viaAlias = rows.find((r) => r._id === holder);
    expect(viaAlias?.name).toBe("Christian Jones-Smith");
    expect(viaAlias?.exactName).toBe(true);
  });

  test("a 33rd namesake is not listed past the 32 the auto-link window reads", async () => {
    const t = convexTest(schema, modules);
    const football = await seedSport(t, "Football");
    await seedNamesakes(t, football, PLAYER_AUTO_LINK_SCAN_LIMIT + 1);

    const rows = await run(t, { query: NAME, sportId: football, allNamesakes: true });

    expect(rows.filter((r) => r.exactName === true)).toHaveLength(PLAYER_AUTO_LINK_SCAN_LIMIT);
  });

  test("32 namesakes on 32 different teams: every row has its stint, and the reads stay under the stated worst case", async () => {
    const t = convexTest(schema, modules);
    const football = await seedSport(t, "Football");
    await seedNamesakes(t, football, PLAYER_AUTO_LINK_SCAN_LIMIT, { ownTeam: true });

    const { rows, calls } = await t.withIdentity(USER).run(async (ctx) => {
      let calls = 0;
      const db = new Proxy(ctx.db, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            if (prop === "get" || prop === "query") calls++;
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        },
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rows = await (search as any)._handler(
        { ...ctx, db } as QueryCtx,
        { query: NAME, sportId: football, allNamesakes: true },
      );
      return { rows, calls };
    });

    expect(rows).toHaveLength(PLAYER_AUTO_LINK_SCAN_LIMIT);
    expect(rows.every((r: { stints: unknown[] }) => r.stints.length === 1)).toBe(true);
    // Measured: 70 `db.get` and `db.query` calls, which is the search itself, the
    // three namesake index reads, the sport once, and per row one
    // `additionalSportIds` query and one team read. The doc comment's worst case
    // (229) adds alias/membership gets and three stints a row.
    expect(calls).toBeLessThanOrEqual(75);
  });
});
