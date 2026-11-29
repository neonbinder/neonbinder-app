/**
 * NEO-694 — `players.nearMatchesBatch`: for each name, in order, exactly what
 * `players.nearMatches` (default limit) and `players.nameFragmentCheck` return
 * for it. Both queries and the batch call the same two helpers, so this pins
 * that the batch is no second implementation.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { NEAR_MATCHES_BATCH_MAX, normalizePlayerName } from "./players";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_near_batch_admin", role: "admin" };
const MEMBER = { subject: "user_near_batch_member" };

type T = ReturnType<typeof convexTest>;

async function seedSport(t: T, value: string): Promise<Id<"selectorOptions">> {
  return t.run((ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value,
      sportConfig: { skuCode: value.slice(0, 2).toUpperCase(), league: "MLB" },
      platformData: {},
      children: [],
      lastUpdated: Date.now(),
    }),
  );
}

const insertPlayer = (t: T, sportId: Id<"selectorOptions">, name: string, extra: { birthYear?: number } = {}) =>
  t.run((ctx) =>
    ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      lastUpdated: Date.now(),
      ...extra,
    }),
  );

describe("players.nearMatchesBatch", () => {
  test("answers each item exactly as the two single queries do, in order", async () => {
    const t = convexTest(schema, modules);
    const baseball = await seedSport(t, "Baseball");
    const hockey = await seedSport(t, "Hockey");
    await insertPlayer(t, baseball, "Larry Walker", { birthYear: 1966 });
    await insertPlayer(t, baseball, "Mike Trout", { birthYear: 1991 });
    await insertPlayer(t, baseball, "Mike Trout", { birthYear: 1970 });
    await insertPlayer(t, hockey, "Larry Walker");
    const items = [
      { name: "Mike Trout", sportId: baseball },
      { name: "Walker", sportId: baseball },
      { name: "M. Trout", sportId: baseball },
      { name: "Larry Walker", sportId: hockey },
      { name: "   ", sportId: baseball },
      { name: "Nobody Atall", sportId: baseball },
    ];
    const asAdmin = t.withIdentity(ADMIN);

    const batch = await asAdmin.query(api.players.nearMatchesBatch, { items });

    expect(batch).toHaveLength(items.length);
    for (const [at, item] of items.entries()) {
      expect(batch[at].nearMatches).toEqual(await asAdmin.query(api.players.nearMatches, item));
      expect(batch[at].nameFragmentCheck).toEqual(await asAdmin.query(api.players.nameFragmentCheck, item));
    }
    // Not vacuous: the items reach the exact, fragment and empty answers.
    expect(batch[0].nearMatches.filter((m) => m.confidence === "exact")).toHaveLength(2);
    expect(batch[1].nameFragmentCheck.isFragment).toBe(true);
    expect(batch[4].nearMatches).toEqual([]);
  });

  test("an empty list is an empty answer, and more than the cap is refused", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t, "Baseball");
    const asAdmin = t.withIdentity(ADMIN);
    expect(await asAdmin.query(api.players.nearMatchesBatch, { items: [] })).toEqual([]);
    await expect(
      asAdmin.query(api.players.nearMatchesBatch, {
        items: Array.from({ length: NEAR_MATCHES_BATCH_MAX + 1 }, () => ({ name: "A B", sportId })),
      }),
    ).rejects.toThrow(/at most 25/i);
  });

  test("refuses a member", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t, "Baseball");
    await expect(
      t.withIdentity(MEMBER).query(api.players.nearMatchesBatch, { items: [{ name: "Mike Trout", sportId }] }),
    ).rejects.toThrow();
  });
});
