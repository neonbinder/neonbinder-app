/**
 * NEO-792 — `players.savePlayerFields` takes `country`, `careerYears` and
 * `leagueId`: a value sets the field, `null` clears it, a league of another
 * sport is refused, and a league change schedules `recomputePlayerCards` once
 * a card carries the player.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { MAX_PLAYER_COUNTRY_LENGTH } from "./players";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_admin", role: "admin" };
const MEMBER = { subject: "user_member" };
const NOW = 1_700_000_000_000;
type T = ReturnType<typeof convexTest>;

async function seed(t: T) {
  return t.run(async (ctx) => {
    const sport = (value: string) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
    const tennis = await sport("Tennis");
    const baseball = await sport("Baseball");
    const league = (name: string, sportId: Id<"selectorOptions">) =>
      ctx.db.insert("leagues", {
        level: "major",
        name,
        nameNormalized: name.toLowerCase(),
        sportId,
        lastUpdated: NOW,
      });
    const atp = await league("ATP", tennis);
    const wta = await league("WTA", tennis);
    const mlb = await league("MLB", baseball);
    const player = await ctx.db.insert("players", {
      name: "Roger Federer",
      nameNormalized: "federer roger",
      sportId: tennis,
      lastUpdated: NOW,
    });
    return { tennis, baseball, atp, wta, mlb, player };
  });
}

const row = (t: T, id: Id<"players">) => t.run((ctx) => ctx.db.get(id));
const save = (t: T, args: Record<string, unknown> & { id: Id<"players"> }) =>
  t.withIdentity(ADMIN).mutation(api.players.savePlayerFields, args as never);
const recomputes = async (t: T) =>
  (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
    f.name.includes("recomputePlayerCards"),
  );

/** A card that carries the player, so a league change has something to re-settle. */
async function putPlayerOnCard(t: T, tennis: Id<"selectorOptions">, player: Id<"players">) {
  const base = await t.run(async (ctx) => {
    const row = (
      level: "year" | "manufacturer" | "setName" | "variantType",
      value: string,
      parentId: Id<"selectorOptions">,
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        parentId,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
    const year = await row("year", "2024", tennis);
    const brand = await row("manufacturer", "Topps", year);
    const set = await row("setName", "Chrome", brand);
    const variant = await row("variantType", "Base", set);
    await ctx.db.patch(set, { children: [variant] });
    return variant;
  });
  await t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, {
    selectorOptionId: base,
    cardNumber: "1",
    cardName: "Card",
    playerIds: [player],
  });
}

describe("savePlayerFields: country", () => {
  test("sets (trimmed), then clears with null; omitted leaves it alone", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await save(t, { id: s.player, country: "  Switzerland " });
    expect((await row(t, s.player))!.country).toBe("Switzerland");
    await save(t, { id: s.player, isHallOfFame: true });
    expect((await row(t, s.player))!.country).toBe("Switzerland");
    await save(t, { id: s.player, country: null });
    expect((await row(t, s.player))!.country).toBeUndefined();
  });

  test("blank and over-long are refused", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await expect(save(t, { id: s.player, country: "   " })).rejects.toThrow(/country is empty/);
    await expect(
      save(t, { id: s.player, country: "x".repeat(MAX_PLAYER_COUNTRY_LENGTH + 1) }),
    ).rejects.toThrow(/characters; the limit is/);
    expect((await row(t, s.player))!.country).toBeUndefined();
  });
});

describe("savePlayerFields: careerYears", () => {
  test("sets, replaces wholesale, clears with null", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await save(t, { id: s.player, careerYears: { from: 1998, to: 2022 } });
    expect((await row(t, s.player))!.careerYears).toEqual({ from: 1998, to: 2022 });
    await save(t, { id: s.player, careerYears: { from: 1999 } });
    expect((await row(t, s.player))!.careerYears).toEqual({ from: 1999 });
    await save(t, { id: s.player, careerYears: null });
    expect((await row(t, s.player))!.careerYears).toBeUndefined();
  });

  test.each([
    ["from after to", { from: 2010, to: 2000 }],
    ["neither end", {}],
    ["a fractional year", { to: 1999.5 }],
    ["a year before the floor", { from: 1500 }],
  ])("%s is refused", async (_label, careerYears) => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await expect(save(t, { id: s.player, careerYears })).rejects.toThrow();
    expect((await row(t, s.player))!.careerYears).toBeUndefined();
  });
});

describe("savePlayerFields: leagueId", () => {
  test("sets a league of the player's sport, then clears it with null", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await save(t, { id: s.player, leagueId: s.atp });
    expect((await row(t, s.player))!.leagueId).toBe(s.atp);
    await save(t, { id: s.player, leagueId: null });
    expect((await row(t, s.player))!.leagueId).toBeUndefined();
  });

  test("a league of another sport is refused and nothing else in the save lands", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await expect(save(t, { id: s.player, leagueId: s.mlb, country: "Switzerland" })).rejects.toThrow(
      /league must be one of the player's own sport/,
    );
    const stored = await row(t, s.player);
    expect(stored!.leagueId).toBeUndefined();
    expect(stored!.country).toBeUndefined();
  });

  test("a league change schedules the recompute with the previous league; no change, no schedule", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await putPlayerOnCard(t, s.tennis, s.player);

    await save(t, { id: s.player, leagueId: s.atp });
    let jobs = await recomputes(t);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].args[0]).toEqual({ playerId: s.player });

    await save(t, { id: s.player, leagueId: s.atp });
    expect(await recomputes(t)).toHaveLength(1);

    await save(t, { id: s.player, leagueId: s.wta });
    jobs = await recomputes(t);
    expect(jobs).toHaveLength(2);
    expect(jobs[1].args[0]).toEqual({ playerId: s.player, previousLeagueId: s.atp });

    await save(t, { id: s.player, leagueId: null });
    jobs = await recomputes(t);
    expect(jobs).toHaveLength(3);
    expect(jobs[2].args[0]).toEqual({ playerId: s.player, previousLeagueId: s.wta });
  });

  test("a save that does not name the league schedules nothing", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await putPlayerOnCard(t, s.tennis, s.player);
    await save(t, { id: s.player, country: "Switzerland" });
    expect(await recomputes(t)).toEqual([]);
  });
});

describe("savePlayerFields: the gate is unchanged", () => {
  test("a signed-in non-admin cannot set the new fields", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await expect(
      t.withIdentity(MEMBER).mutation(api.players.savePlayerFields, { id: s.player, country: "Spain" }),
    ).rejects.toThrow();
    expect((await row(t, s.player))!.country).toBeUndefined();
  });
});
