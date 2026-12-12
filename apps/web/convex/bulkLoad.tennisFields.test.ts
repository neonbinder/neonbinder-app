/**
 * NEO-792 — the roster player loader (`upsertPlayers` / `previewPlayers`) takes
 * three optional fields on a row: `country`, `careerYears` and `league`.
 *
 * A create writes them. An adopt fills only the ones the player lacks; a value
 * that differs from what NB holds is a `disagreement` and is never written
 * (invariant 3). A `league` is found in the row's sport, find-only, and a name
 * the sport lacks refuses the row. Matching is unchanged and is pinned in
 * `bulkLoad.players.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { BULK_LOAD_PLAYER_OP_BUDGET } from "./bulkLoad";
import { normalizePlayerName } from "./players";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const CONFIRM = "BULK_LOAD" as const;
const NOW = 1_700_000_000_000;
type T = ReturnType<typeof convexTest>;

afterEach(() => vi.unstubAllEnvs());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function epoch(): Promise<number> {
  await sleep(5);
  const e = Date.now();
  await sleep(5);
  return e;
}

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
    const league = (name: string, sportId: Id<"selectorOptions">, aliases?: string[]) =>
      ctx.db.insert("leagues", {
        level: "major",
        name,
        nameNormalized: name.toLowerCase(),
        sportId,
        ...(aliases ? { aliases } : {}),
        lastUpdated: NOW,
      });
    const atp = await league("ATP Tour", tennis, ["ATP"]);
    const wta = await league("WTA Tour", tennis, ["WTA"]);
    const mlb = await league("MLB", baseball);
    return { tennis, baseball, atp, wta, mlb };
  });
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: {
    birthYear?: number;
    country?: string;
    careerYears?: { from?: number; to?: number };
    leagueId?: Id<"leagues">;
  } = {},
) {
  return t.run(async (ctx) =>
    ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...extra,
      lastUpdated: NOW,
    }),
  );
}

type RowIn = {
  key: string;
  name: string;
  birthYear?: number;
  country?: string;
  careerYears?: { from?: number; to?: number };
  league?: string;
  decision?: { adopt: Id<"players"> } | { create: true };
};

const rows = (players: RowIn[]) => players.map((p) => ({ ...p, stints: [] }));
function load(t: T, loadStartedAt: number, players: RowIn[], sport = "Tennis") {
  return t.mutation(internal.bulkLoad.upsertPlayers, {
    confirm: CONFIRM,
    sport,
    loadStartedAt,
    players: rows(players),
  });
}
function preview(t: T, loadStartedAt: number, players: RowIn[]) {
  return t.query(internal.bulkLoad.previewPlayers, {
    confirm: CONFIRM,
    sport: "Tennis",
    loadStartedAt,
    players: rows(players),
  });
}

const playerRow = (t: T, id: Id<"players">) => t.run(async (ctx) => ctx.db.get(id));
const allPlayers = (t: T) => t.run(async (ctx) => ctx.db.query("players").collect());
const recomputes = async (t: T) =>
  (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
    f.name.includes("recomputePlayerCards"),
  );

describe("a create writes country, career years and league", () => {
  test("all three land on the new row, the league by name or by its alias", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    const s = await seed(t);
    const e = await epoch();
    const out = await load(t, e, [
      {
        key: "q1",
        name: "Roger Federer",
        birthYear: 1981,
        country: "  Switzerland ",
        careerYears: { from: 1998, to: 2022 },
        league: "ATP Tour",
      },
      { key: "q2", name: "Steffi Graf", birthYear: 1969, country: "Germany", league: "wta" },
    ]);
    expect(out.results.map((r) => r.status)).toEqual(["created", "created"]);
    const federer = await playerRow(t, out.results[0].playerId!);
    expect(federer).toMatchObject({
      country: "Switzerland",
      careerYears: { from: 1998, to: 2022 },
      leagueId: s.atp,
    });
    const graf = await playerRow(t, out.results[1].playerId!);
    expect(graf).toMatchObject({ country: "Germany", leagueId: s.wta });
    expect(graf!.careerYears).toBeUndefined();
  });

  test("a row with none of the three writes none of them (unchanged)", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    await seed(t);
    const e = await epoch();
    const out = await load(t, e, [{ key: "q1", name: "Pat White", birthYear: 1980 }]);
    const row = await playerRow(t, out.results[0].playerId!);
    expect(row!.country).toBeUndefined();
    expect(row!.careerYears).toBeUndefined();
    expect(row!.leagueId).toBeUndefined();
    expect(await recomputes(t)).toEqual([]);
  });

  test("a created player already on a card (none yet) schedules nothing", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    await seed(t);
    const e = await epoch();
    await load(t, e, [{ key: "q1", name: "Pat White", league: "ATP" }]);
    expect(await recomputes(t)).toEqual([]);
  });

  test("the preview reports would-create and writes nothing", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    const e = await epoch();
    const out = await preview(t, e, [
      { key: "q1", name: "Roger Federer", country: "Switzerland", league: "ATP" },
    ]);
    expect(out.results[0].status).toBe("would-create");
    expect(await allPlayers(t)).toEqual([]);
  });
});

describe("an adopt fills only what is absent", () => {
  test("absent fields are filled and named in `filled`; the league schedules the recompute once a card carries the player", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    const s = await seed(t);
    const p = await seedPlayer(t, s.tennis, "Roger Federer", { birthYear: 1981 });
    // A card carries him, so the league fill has cards to re-settle.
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
      const year = await row("year", "2024", s.tennis);
      const brand = await row("manufacturer", "Topps", year);
      const set = await row("setName", "Chrome", brand);
      const variant = await row("variantType", "Base", set);
      await ctx.db.patch(set, { children: [variant] });
      return variant;
    });
    await t.withIdentity({ subject: "user_admin", role: "admin" }).mutation(
      api.selectorOptions.addCustomCard,
      { selectorOptionId: base, cardNumber: "1", cardName: "Card", playerIds: [p] },
    );
    const e = await epoch();
    const out = await load(t, e, [
      {
        key: "q1",
        name: "Roger Federer",
        birthYear: 1981,
        country: "Switzerland",
        careerYears: { from: 1998 },
        league: "ATP",
      },
    ]);
    expect(out.results[0]).toMatchObject({ status: "adopted", playerId: p });
    expect(out.results[0].filled).toEqual(["country", "careerYears", "league"]);
    expect(out.results[0].disagreements).toBeUndefined();
    expect(await playerRow(t, p)).toMatchObject({
      country: "Switzerland",
      careerYears: { from: 1998 },
      leagueId: s.atp,
    });
    expect((await recomputes(t)).length).toBe(1);
  });

  test("a different value is a disagreement and is never written", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    const s = await seed(t);
    const p = await seedPlayer(t, s.tennis, "Martina Navratilova", {
      birthYear: 1956,
      country: "Czechoslovakia",
      careerYears: { from: 1975, to: 1994 },
      leagueId: s.wta,
    });
    const e = await epoch();
    const out = await load(t, e, [
      {
        key: "q1",
        name: "Martina Navratilova",
        birthYear: 1956,
        country: "United States",
        careerYears: { from: 1973, to: 2006 },
        league: "ATP Tour",
      },
    ]);
    expect(out.results[0].status).toBe("adopted");
    expect(out.results[0].filled).toBeUndefined();
    expect(out.results[0].disagreements).toEqual([
      { field: "country", nb: "Czechoslovakia", mlb: "United States" },
      { field: "careerYears", nb: "1975-1994", mlb: "1973-2006" },
      { field: "league", nb: "WTA Tour", mlb: "ATP Tour" },
    ]);
    expect(await playerRow(t, p)).toMatchObject({
      country: "Czechoslovakia",
      careerYears: { from: 1975, to: 1994 },
      leagueId: s.wta,
    });
    expect(await recomputes(t)).toEqual([]);
  });

  test("the same values are neither filled nor a disagreement", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    const s = await seed(t);
    await seedPlayer(t, s.tennis, "Rafael Nadal", {
      birthYear: 1986,
      country: "Spain",
      careerYears: { from: 2001 },
      leagueId: s.atp,
    });
    const e = await epoch();
    const out = await load(t, e, [
      {
        key: "q1",
        name: "Rafael Nadal",
        birthYear: 1986,
        country: "Spain",
        careerYears: { from: 2001 },
        league: "ATP",
      },
    ]);
    expect(out.results[0].filled).toBeUndefined();
    expect(out.results[0].disagreements).toBeUndefined();
  });

  test("the preview reports `filled` and the disagreement without writing", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const p = await seedPlayer(t, s.tennis, "Rafael Nadal", { birthYear: 1986, country: "Spain" });
    const e = await epoch();
    const out = await preview(t, e, [
      { key: "q1", name: "Rafael Nadal", birthYear: 1986, country: "Mallorca", league: "ATP" },
    ]);
    expect(out.results[0]).toMatchObject({
      status: "would-adopt",
      filled: ["league"],
      disagreements: [{ field: "country", nb: "Spain", mlb: "Mallorca" }],
    });
    expect((await playerRow(t, p))!.leagueId).toBeUndefined();
  });
});

describe("the league is found in the row's sport, or the row is refused", () => {
  test("a league that only another sport has refuses the row, and writes nothing", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    await seed(t);
    const e = await epoch();
    await expect(
      load(t, e, [
        { key: "q0", name: "Fine Player" },
        { key: "q1", name: "Roger Federer", league: "MLB" },
      ]),
    ).rejects.toThrow(/No league "MLB" in this sport.*"q1"/);
    expect(await allPlayers(t)).toEqual([]);
  });

  test("an unknown league is reported by the preview, which carries on, as a team row's is", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    const e = await epoch();
    const out = await preview(t, e, [
      { key: "q1", name: "Roger Federer", league: "Nonesuch" },
      { key: "q2", name: "Rafael Nadal", league: "ATP" },
    ]);
    expect(out.results.map((r) => r.status)).toEqual(["would-create", "would-create"]);
    expect(out.leagues).toEqual([
      { name: "Nonesuch", id: null },
      { name: "ATP", id: expect.any(String) },
    ]);
    expect(await allPlayers(t)).toEqual([]);
  });

  test("an empty league name is refused", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    await seed(t);
    const e = await epoch();
    await expect(load(t, e, [{ key: "q1", name: "Roger Federer", league: "  " }])).rejects.toThrow(
      /league name for "q1" is empty/,
    );
  });
});

describe("country and career years are bounded like the editor's", () => {
  async function refused(row: RowIn) {
    const t = convexTest(schema, modules);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    await seed(t);
    const e = await epoch();
    const attempt = load(t, e, [row]);
    return { attempt, t };
  }

  test.each([
    ["from after to", { from: 2010, to: 2000 }, /cannot end before they start/],
    ["neither end", {}, /need a start year, an end year, or both/],
    ["a fractional year", { from: 1999.5 }, /whole years between/],
    ["a year before the floor", { from: 1500 }, /whole years between/],
    ["a year far in the future", { to: 9999 }, /whole years between/],
  ])("careerYears with %s is refused", async (_label, careerYears, message) => {
    const { attempt, t } = await refused({ key: "q1", name: "Roger Federer", careerYears });
    await expect(attempt).rejects.toThrow(message);
    expect(await allPlayers(t)).toEqual([]);
  });

  test("an end year alone and a start year alone are accepted", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    await seed(t);
    const e = await epoch();
    const out = await load(t, e, [
      { key: "q1", name: "Open Ended", careerYears: { from: 2010 } },
      { key: "q2", name: "Start Unknown", careerYears: { to: 1999 } },
    ]);
    expect(out.results.map((r) => r.status)).toEqual(["created", "created"]);
  });

  test("a blank country and an over-long country are refused", async () => {
    const a = await refused({ key: "q1", name: "Roger Federer", country: "   " });
    await expect(a.attempt).rejects.toThrow(/country for "q1" is empty/);
    const b = await refused({ key: "q2", name: "Roger Federer", country: "x".repeat(81) });
    await expect(b.attempt).rejects.toThrow(/country for "q2" is 81 characters/);
  });
});

describe("the op budget with the new fields", () => {
  test("a chunk of 100 full rows is costed per row and stays under the call budget", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    await seed(t);
    const e = await epoch();
    const players = Array.from({ length: 100 }, (_, i) => ({
      key: `q${i}`,
      name: `Player Number${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`,
      birthYear: 1950 + (i % 40),
      country: "Spain",
      careerYears: { from: 1990, to: 2010 },
      league: "ATP",
    }));
    const out = await load(t, e, players);
    // A tennis row has no stints, so it never reaches the team reads: the row
    // is the identity reads, one near-name read, the insert and the card check.
    expect(out.hasMore).toBe(false);
    expect(out.processed).toBe(100);
    expect(out.opsSpent).toBeLessThan(BULK_LOAD_PLAYER_OP_BUDGET);
    expect(out.opsSpent / 100).toBeLessThan(9);
  });
});
