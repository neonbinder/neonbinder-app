/**
 * NEO-859 — a set's whole-set team and league, read once from the set's name.
 *
 * The pure name reading first, then the lookup (`bornSetTeamAndLeague`), then
 * each of the four creation sites, then the first Set Up of a set already on
 * file. Lives at the convex/ root for the `import.meta.glob` reason in
 * `bscTeamEnrichmentQueue.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { insertSetWithBaseFromSl } from "./setFromMarketplace";
import {
  SET_NAME_FILL_MAX_OPS,
  SET_NAME_MAX_TOKENS,
  bornSetTeamAndLeague,
  brandPrefixOf,
  leadingBrandRange,
  leaguesAreDefault,
  scopeOfBrand,
  setNameSpans,
  teamFillForSetName,
} from "./lib/setTeamFromName";
import { fillSetTeamFromNameOnce, scheduleSetNameFill, SET_NAME_FILL_JOB_BUDGET } from "./setUpTeamFill";
import { RECONCILE_STORE_WRITE_BUDGET } from "./setReconciliation";
import { SELECTOR_STORE_WRITE_BUDGET } from "./selectorOptions";
import { TEAM_ERA_SCAN_LIMIT } from "./lib/teamRow";
import { teamRowFields } from "./lib/teamRow";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { insertTestCard } from "../lib/testing/card-row";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_admin_neo859", role: "admin" };
const NOW = 1_700_000_000_000;
type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

// ───────────────────────────────────────────────────────────────────────────
// The name's runs of words, and where the brand's own words are
// ───────────────────────────────────────────────────────────────────────────

describe("setNameSpans", () => {
  test("every contiguous run, longest first, left to right among equals", () => {
    const spans = setNameSpans("Florida State Seminoles")!;
    expect(spans.map((s) => s.text)).toEqual([
      "florida state seminoles",
      "florida state",
      "state seminoles",
      "florida",
      "state",
      "seminoles",
    ]);
    expect(spans[1]).toEqual({ from: 0, to: 2, text: "florida state" });
    expect(spans[2]).toEqual({ from: 1, to: 3, text: "state seminoles" });
  });

  test("a name of n words has n(n+1)/2 runs", () => {
    expect(setNameSpans("a1 b2 c3 d4")).toHaveLength(10);
    expect(setNameSpans("")).toEqual([]);
  });

  test("a comma ends a word; a hyphen does not", () => {
    expect(setNameSpans("Topps,Chrome")!.map((s) => s.text)).toEqual(["topps chrome", "topps", "chrome"]);
    expect(setNameSpans("All-Stars")!.map((s) => s.text)).not.toContain("stars");
  });

  test("more than the token cap is not read", () => {
    const twelve = Array.from({ length: SET_NAME_MAX_TOKENS }, (_, i) => `w${i}x`).join(" ");
    expect(setNameSpans(twelve)).toHaveLength((SET_NAME_MAX_TOKENS * (SET_NAME_MAX_TOKENS + 1)) / 2);
    expect(setNameSpans(`${twelve} more`)).toBeNull();
  });
});

describe("leadingBrandRange", () => {
  test("the brand's words at the start of the name", () => {
    expect(leadingBrandRange("Hero Decks Detroit Lions", ["2026"], "Hero Decks")).toEqual({ from: 0, to: 2 });
  });

  test("the brand's words right after the set's own year", () => {
    expect(leadingBrandRange("1998 Pacific Crown Royale", ["1998"], "Pacific")).toEqual({ from: 1, to: 2 });
    expect(leadingBrandRange("2023-24 Upper Deck Boston Bruins", ["2023", "2023-24"], "Upper Deck")).toEqual({
      from: 1,
      to: 3,
    });
  });

  test("whole-word and case-insensitive", () => {
    expect(leadingBrandRange("2026 CHOICE Stockton Ports", ["2026"], "Choice")).toEqual({ from: 1, to: 2 });
    expect(leadingBrandRange("2026 Choices Stockton Ports", ["2026"], "Choice")).toBeNull();
  });

  test("no brand words: no prefix, a brand elsewhere in the name, or another year", () => {
    expect(leadingBrandRange("2026 Choice Stockton Ports", ["2026"], undefined)).toBeNull();
    expect(leadingBrandRange("Stockton Ports Choice", ["2026"], "Choice")).toBeNull();
    expect(leadingBrandRange("2025 Choice Stockton Ports", ["2026"], "Choice")).toBeNull();
  });

  test("a name that is only its brand is wholly the brand's", () => {
    expect(leadingBrandRange("Pacific", ["1998"], "Pacific")).toEqual({ from: 0, to: 1 });
    expect(leadingBrandRange("1998 Pacific", ["1998"], "Pacific")).toEqual({ from: 1, to: 2 });
  });
});

describe("brandPrefixOf", () => {
  const brand = (extra: Partial<Doc<"selectorOptions">>) =>
    ({ value: "Choice", ...extra }) as Doc<"selectorOptions">;
  test("the row's set-name prefix, trimmed", () => {
    expect(brandPrefixOf(brand({ metadata: { setNamePrefix: " Choice Minors " } }))).toBe("Choice Minors");
  });
  test("an absent or blank prefix is no prefix: it never falls back to the display value", () => {
    expect(brandPrefixOf(brand({}))).toBeUndefined();
    expect(brandPrefixOf(brand({ metadata: {} }))).toBeUndefined();
    expect(brandPrefixOf(brand({ metadata: { setNamePrefix: "   " } }))).toBeUndefined();
  });
  test("a brand-unknown row has no brand to strip", () => {
    expect(brandPrefixOf(brand({ metadata: { isBrandUnknown: true } }))).toBeUndefined();
  });
});

// ───────────────────────────────────────────────────────────────────────────
// The lookup
// ───────────────────────────────────────────────────────────────────────────

type World = Awaited<ReturnType<typeof seedWorld>>;

/**
 * Baseball 2026, brand Choice, the sport's major league and the California
 * League, and the teams the cases below read names against.
 */
async function seedWorld(t: T, opts: { yearValue?: string } = {}) {
  return t.run(async (ctx) => {
    const row = (
      level: "sport" | "year" | "manufacturer" | "setName" | "variantType" | "insert",
      value: string,
      parentId?: SO,
      extra: Record<string, unknown> = {},
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
        ...extra,
      });
    const sport = await row("sport", "Baseball");
    const football = await row("sport", "Football");
    const year = await row("year", opts.yearValue ?? "2026", sport);
    const brand = await row("manufacturer", "Choice", year, {
      metadata: { setNamePrefix: "Choice" },
      features: { manufacturer: "Choice", season: opts.yearValue ?? "2026" },
    });
    const league = (name: string, sportId: SO, level: "major" | "minor" = "major") =>
      ctx.db.insert("leagues", { level, name, nameNormalized: name.toLowerCase(), sportId, lastUpdated: NOW });
    const mlb = await league("Major League Baseball", sport);
    const california = await league("California League", sport, "minor");
    const nfl = await league("National Football League", football);
    const team = (
      location: string | undefined,
      name: string,
      extra: Record<string, unknown> = {},
    ) =>
      ctx.db.insert("teams", {
        ...teamRowFields({ location, name }),
        sportId: sport,
        lastUpdated: NOW,
        ...extra,
      });
    const stockton = await team("Stockton", "Ports", { leagueId: california });
    const palmBeach = await team("Palm Beach", "Cardinals", { leagueId: california });
    const stLouis = await team("St. Louis", "Cardinals", { leagueId: mlb });
    await ctx.db.insert("teamAliases", {
      teamId: stLouis,
      sportId: sport,
      aliasNormalized: normalizeEntityName("Cardinals"),
    });
    const reading = await team("Reading", "Fightin Phils", { leagueId: california });
    return { sport, football, year, brand, mlb, california, nfl, stockton, palmBeach, stLouis, reading };
  });
}

/**
 * What reading `setName` under `brand` fills: the team fields and league a set
 * would get (`teamFillForSetName`, the default league when it fills none), and
 * the reads spent (the brand's scope included).
 */
const bornFor = (t: T, w: World, setName: string, brand: SO = w.brand) =>
  t.run(async (ctx) => {
    const parent = (await ctx.db.get(brand))!;
    const { scope, reads } = await scopeOfBrand(ctx, parent);
    const { fill, ops } = await teamFillForSetName(ctx, scope, setName);
    return {
      teamDefault: fill ? { teamIds: [fill.team._id] } : {},
      leagueIds: fill?.leagueId ? [fill.leagueId] : [w.mlb],
      ops: reads + ops,
    };
  });

describe("teamFillForSetName", () => {
  test("a name that is exactly one team: that team, and its league in place of the default", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const born = await bornFor(t, w, "2026 Choice Stockton Ports");
    expect(born.teamDefault).toEqual({ teamIds: [w.stockton] });
    expect(born.leagueIds).toEqual([w.california]);
  });

  test("the same set named with and without its year and brand", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    for (const name of ["Stockton Ports", "Choice Stockton Ports", "2026 Stockton Ports"]) {
      expect((await bornFor(t, w, name)).teamDefault).toEqual({ teamIds: [w.stockton] });
    }
  });

  test("Palm Beach Cardinals is the Palm Beach team, never St. Louis", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const born = await bornFor(t, w, "2026 Choice Palm Beach Cardinals");
    expect(born.teamDefault).toEqual({ teamIds: [w.palmBeach] });
    expect(born.teamDefault).not.toEqual({ teamIds: [w.stLouis] });
  });

  test("a name an alias answers to is the aliased team", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("teamAliases", {
        teamId: w.stockton,
        sportId: w.sport,
        aliasNormalized: normalizeEntityName("Stockton Mudcats"),
      });
    });
    const born = await bornFor(t, w, "2026 Choice Stockton Mudcats");
    expect(born.teamDefault).toEqual({ teamIds: [w.stockton] });
    expect(born.leagueIds).toEqual([w.california]);
  });

  test("a team anywhere in the name fills, with words before and after it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    for (const name of [
      "2026 Choice Reading Fightin Phils Promos",
      "2026 Choice Deck Reading Fightin Phils",
      "2026 Choice Deck Reading Fightin Phils Promos",
    ]) {
      const born = await bornFor(t, w, name);
      expect(born.teamDefault, name).toEqual({ teamIds: [w.reading] });
      expect(born.leagueIds, name).toEqual([w.california]);
    }
  });

  test("two teams in the name fill nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    for (const name of [
      "2026 Choice Stockton Ports Reading Fightin Phils",
      "2026 Choice Reading Fightin Phils Promos Stockton Ports",
    ]) {
      const born = await bornFor(t, w, name);
      expect(born.teamDefault, name).toEqual({});
      expect(born.leagueIds, name).toEqual([w.mlb]);
    }
  });

  test("the same team twice, or by its name and by an alias, is one team", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("teamAliases", {
        teamId: w.stockton,
        sportId: w.sport,
        aliasNormalized: normalizeEntityName("Mudcats"),
      }),
    );
    for (const name of [
      "2026 Choice Stockton Ports Stockton Ports",
      "2026 Choice Stockton Ports Mudcats",
    ]) {
      expect((await bornFor(t, w, name)).teamDefault, name).toEqual({ teamIds: [w.stockton] });
    }
  });

  test("a team nested in a longer team's name is not a second team (the longest match wins)", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // "Beach" is a team's own one-word name; "Palm Beach Cardinals" is the Palm Beach team's full name.
    await t.run((ctx) =>
      ctx.db.insert("teams", {
        ...teamRowFields({ location: undefined, name: "Beach" }),
        sportId: w.sport,
        lastUpdated: NOW,
      }),
    );
    expect((await bornFor(t, w, "2026 Choice Palm Beach Cardinals")).teamDefault).toEqual({
      teamIds: [w.palmBeach],
    });
    // Without the longer name, the one-word team is a team of its own.
    expect((await bornFor(t, w, "2026 Choice Beach Promos")).teamDefault).toEqual({
      teamIds: [expect.any(String)],
    });
  });

  test("a longer name of a team that was not active suppresses the active alias inside it: nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("teamAliases", {
        teamId: w.stockton,
        sportId: w.sport,
        aliasNormalized: normalizeEntityName("Mudcats Ports"),
      });
      await ctx.db.insert("teams", {
        ...teamRowFields({ location: "Brooklyn", name: "Mudcats Ports" }),
        sportId: w.sport,
        yearsActive: { from: 1911, to: 1957 },
        lastUpdated: NOW,
      });
    });
    // "Mudcats Ports" alone is the Stockton alias, but it lies inside "Brooklyn Mudcats Ports", a
    // team (folded) that the name says: the more specific match wins.
    expect((await bornFor(t, w, "2026 Choice Brooklyn Mudcats Ports")).teamDefault).toEqual({});
    expect((await bornFor(t, w, "2026 Choice Mudcats Ports")).teamDefault).toEqual({ teamIds: [w.stockton] });
  });

  test("runs that overlap without nesting both count", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // "Stockton Ports" and "Ports Reading Fightin Phils" share "Ports" without one holding the other.
    await t.run((ctx) =>
      ctx.db.insert("teams", {
        ...teamRowFields({ location: "Ports Reading", name: "Fightin Phils" }),
        sportId: w.sport,
        lastUpdated: NOW,
      }),
    );
    expect((await bornFor(t, w, "2026 Choice Stockton Ports Reading Fightin Phils")).teamDefault).toEqual({});
  });

  test("the year is an ordinary word: no team answers to it, a team with a number in its name still does", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("teams", {
        ...teamRowFields({ location: "Schalke", name: "04" }),
        sportId: w.sport,
        lastUpdated: NOW,
      }),
    );
    expect((await bornFor(t, w, "2026 Choice Series 1")).teamDefault).toEqual({});
    const born = await bornFor(t, w, "2026 Choice Schalke 04 Promos");
    expect(born.teamDefault).toEqual({ teamIds: [expect.any(String)] });
  });

  test("a name no team holds fills nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    expect((await bornFor(t, w, "2026 Choice Series 1")).teamDefault).toEqual({});
    expect((await bornFor(t, w, "2026 Choice")).teamDefault).toEqual({});
  });

  test("a brand's own words never pick a team, even when a team answers to them", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const pacific = await t.run(async (ctx) => {
      const year = await ctx.db.insert("selectorOptions", {
        level: "year",
        value: "1998",
        parentId: w.sport,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      const brand = await ctx.db.insert("selectorOptions", {
        level: "manufacturer",
        value: "Pacific",
        parentId: year,
        platformData: {},
        children: [],
        lastUpdated: NOW,
        metadata: { setNamePrefix: "Pacific" },
        features: { manufacturer: "Pacific", season: "1998" },
      });
      // A team whose own full name is the brand's word (a one-word ALIAS would not count at all).
      const tigers = await ctx.db.insert("teams", {
        ...teamRowFields({ location: undefined, name: "Pacific" }),
        sportId: w.sport,
        leagueId: w.california,
        lastUpdated: NOW,
      });
      return { brand, tigers };
    });
    for (const name of [
      "1998 Pacific",
      "Pacific",
      "1998",
      "1998 Pacific Crown Royale",
      "Pacific Crown Royale",
    ]) {
      const born = await bornFor(t, w, name, pacific.brand);
      expect(born.teamDefault, name).toEqual({});
      expect(born.leagueIds, name).toEqual([w.mlb]);
    }
    // The control: the brand's word said again later in the name is an ordinary word.
    const control = await bornFor(t, w, "1998 Pacific Pacific", pacific.brand);
    expect(control.teamDefault).toEqual({ teamIds: [pacific.tigers] });
    // And the same set under a brand with no words of its own: nothing is the brand's.
    await t.run((ctx) => ctx.db.patch(pacific.brand, { metadata: { isBrandUnknown: true } }));
    const unbranded = await bornFor(t, w, "1998 Pacific Crown Royale", pacific.brand);
    expect(unbranded.teamDefault).toEqual({ teamIds: [pacific.tigers] });
  });

  test("a brand row with no set-name prefix has no words of its own: the name is read as it is", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) => ctx.db.patch(w.brand, { metadata: undefined }));
    expect((await bornFor(t, w, "2026 Choice Stockton Ports")).teamDefault).toEqual({ teamIds: [w.stockton] });
    expect((await bornFor(t, w, "2026 Stockton Ports")).teamDefault).toEqual({ teamIds: [w.stockton] });
  });

  test("two teams of one name, both active: nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("teams", {
        ...teamRowFields({ location: "Stockton", name: "Ports" }),
        sportId: w.sport,
        yearsActive: { from: 2010 },
        lastUpdated: NOW,
      }),
    );
    // The seeded Stockton row is undated, so it survives the season beside the dated one.
    expect((await bornFor(t, w, "2026 Choice Stockton Ports")).teamDefault).toEqual({});
  });

  test("two eras of one name, only one covering the season: that era's team", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.stockton, { yearsActive: { from: 1979, to: 2004 } });
      await ctx.db.insert("teams", {
        ...teamRowFields({ location: "Stockton", name: "Ports" }),
        sportId: w.sport,
        yearsActive: { from: 2005 },
        leagueId: w.california,
        lastUpdated: NOW,
      });
    });
    const born = await bornFor(t, w, "2026 Choice Stockton Ports");
    expect(born.teamDefault).toEqual({ teamIds: [expect.not.stringMatching(w.stockton)] });
    expect(born.leagueIds).toEqual([w.california]);
  });

  test("a team that folded before the season is not the answer (no retro allowance)", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) => ctx.db.patch(w.stockton, { yearsActive: { from: 1979, to: 2004 } }));
    expect((await bornFor(t, w, "2026 Choice Stockton Ports")).teamDefault).toEqual({});
  });

  test("a year no team can be read against fills nothing, and reads no team index", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t, { yearValue: "Specials" });
    const born = await bornFor(t, w, "Specials Choice Stockton Ports");
    expect(born.teamDefault).toEqual({});
    // Only the brand's scope was read: the year was not usable, so no lookup ran.
    expect(born.ops).toBeLessThanOrEqual(6);
  });

  test("a team with no league: the team is filled and the league stays the default", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) => ctx.db.patch(w.stockton, { leagueId: undefined }));
    const born = await bornFor(t, w, "2026 Choice Stockton Ports");
    expect(born.teamDefault).toEqual({ teamIds: [w.stockton] });
    expect(born.leagueIds).toEqual([w.mlb]);
  });

  test("a team whose league is in another sport keeps the default league", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) => ctx.db.patch(w.stockton, { leagueId: w.nfl }));
    const born = await bornFor(t, w, "2026 Choice Stockton Ports");
    expect(born.teamDefault).toEqual({ teamIds: [w.stockton] });
    expect(born.leagueIds).toEqual([w.mlb]);
  });

  test("the reads are counted: the brand's scope once, a run once per transaction", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const [first, second] = await t.run(async (ctx) => {
      const parent = (await ctx.db.get(w.brand))!;
      const { scope, reads } = await scopeOfBrand(ctx, parent);
      const a = await teamFillForSetName(ctx, scope, "2026 Choice Series 1");
      const b = await teamFillForSetName(ctx, scope, "2026 Choice Series 2");
      return [{ reads, ops: a.ops }, { ops: b.ops }];
    });
    // Sport walk (brand, year, sport = 3) + year walk (the brand's own season
    // answers it: 1) = 4.
    expect(first.reads).toBe(4);
    // "2026 Choice Series 1": 10 runs, 9 read (the brand's "Choice" is skipped),
    // 2 reads each (name index, alias index), none of them returns a row.
    expect(first.ops).toBe(9 * 2);
    // "2026 Choice Series 2" shares "2026", "series", "2026 choice",
    // "choice series" and "2026 choice series" with it: free. Four are new
    // ("2026 choice series 2", "choice series 2", "series 2", "2").
    expect(second.ops).toBe(4 * 2);
  });

  test("a hit costs a read per row it returns, and the nested runs are never read", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const read = (name: string) =>
      t.run(async (ctx) => {
        const { scope } = await scopeOfBrand(ctx, (await ctx.db.get(w.brand))!);
        return await teamFillForSetName(ctx, scope, name);
      });
    // 2026 | choice | stockton | ports: "stockton ports" (2 reads + 1 row + 1 league get)
    // lies inside runs read earlier? No: the 4- and 3-word runs and "2026
    // choice", "choice stockton" are read first (2 each), then "stockton ports"
    // hits, and "2026", "stockton", "ports" are skipped or read as listed.
    const filled = await read("2026 Choice Stockton Ports");
    expect(filled.fill?.team._id).toBe(w.stockton);
    // runs: 4-word (2), 3-word x2 (4), 2-word "2026 choice" (2), "choice stockton" (2),
    // "stockton ports" (2 + 1 row), 1-word "2026" (2); "choice" is the brand's,
    // "stockton" and "ports" are inside the hit. Then the team's league (1).
    expect(filled.ops).toBe(2 + 4 + 2 + 2 + 3 + 2 + 1);
  });

  test("two brands in one transaction each walk their own scope once", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const other = await t.run((ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "manufacturer",
        value: "Bowman",
        parentId: w.year,
        platformData: {},
        children: [],
        lastUpdated: NOW,
        metadata: { setNamePrefix: "Bowman" },
        features: { manufacturer: "Bowman", season: "2026" },
      }),
    );
    const reads = await t.run(async (ctx) => {
      const a = (await ctx.db.get(w.brand))!;
      const b = (await ctx.db.get(other))!;
      const out: number[] = [];
      for (const brand of [a, b, a, b]) out.push((await scopeOfBrand(ctx, brand)).reads);
      return out;
    });
    // Each brand's first read pays its own scope (4 gets); the second is free.
    expect(reads).toEqual([4, 4, 0, 0]);
  });

  test("a name of more than the token cap is not read", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const long = `2026 Choice Stockton Ports ${Array.from({ length: SET_NAME_MAX_TOKENS }, (_, i) => `extra${i}x`).join(" ")}`;
    const born = await bornFor(t, w, long);
    expect(born.teamDefault).toEqual({});
    expect(born.ops).toBe(4); // only the brand's scope
  });

  test("a window that came back full is never decided on; one row short of it is", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // Rows that answer to "Mudcats Nine" (a two-word alias; a one-word one never counts): all but
    // the first folded long ago.
    const mudcats = normalizeEntityName("Mudcats Nine");
    const add = (count: number) =>
      t.run(async (ctx) => {
        const have = (await ctx.db.query("teamAliases").collect()).filter(
          (a) => a.aliasNormalized === mudcats,
        ).length;
        for (let i = have; i < count; i++) {
          const id = await ctx.db.insert("teams", {
            ...teamRowFields({ location: `Town${String.fromCharCode(97 + i)}`, name: "Nine" }),
            sportId: w.sport,
            yearsActive: i === 0 ? { from: 2000 } : { from: 1900, to: 1910 },
            lastUpdated: NOW,
          });
          await ctx.db.insert("teamAliases", { teamId: id, sportId: w.sport, aliasNormalized: mudcats });
        }
      });
    await add(TEAM_ERA_SCAN_LIMIT - 1);
    // 15 rows, one of them played 2026: that team.
    expect((await bornFor(t, w, "2026 Choice Mudcats Nine")).teamDefault).toEqual({
      teamIds: [expect.any(String)],
    });
    await add(TEAM_ERA_SCAN_LIMIT);
    // 16 rows: the window is full, a team may be cut off, nothing is filled.
    expect((await bornFor(t, w, "2026 Choice Mudcats Nine")).teamDefault).toEqual({});
  });

  test("more reads than the cap for one name: nothing is filled", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima"];
    let alpha: Id<"teams"> | undefined;
    await t.run(async (ctx) => {
      // Ten teams that folded long ago are named by every word (ten rows per word).
      // A one-word run counts only as a team's own full name, so each word is the
      // name of the ten folded teams (rows written with that name key directly).
      for (const word of words) {
        for (let i = 0; i < 10; i++) {
          await ctx.db.insert("teams", {
            ...teamRowFields({ location: `Old${String.fromCharCode(97 + i)}`, name: "Nine" }),
            nameNormalized: normalizeEntityName(word),
            sportId: w.sport,
            yearsActive: { from: 1900, to: 1910 },
            lastUpdated: NOW,
          });
        }
      }
      // One team of the season is named by the first word only.
      alpha = await ctx.db.insert("teams", {
        ...teamRowFields({ location: undefined, name: "Alpha" }),
        sportId: w.sport,
        lastUpdated: NOW,
      });
    });
    // Without a cap the first word alone would fill that team; the 66 longer
    // runs (132 reads) plus a dozen rows per word pass 256 before the end.
    const born = await bornFor(t, w, `2026 ${words.slice(0, 11).join(" ")}`);
    expect(born.teamDefault).toEqual({});
    expect(born.ops).toBeGreaterThan(SET_NAME_FILL_MAX_OPS);
    const short = await bornFor(t, w, "2026 alpha");
    expect(short.teamDefault).toEqual({ teamIds: [alpha] });
  });
});

describe("bornSetTeamAndLeague", () => {
  const born = (t: T, w: World) =>
    t.run(async (ctx) => bornSetTeamAndLeague(ctx, (await ctx.db.get(w.brand))!));

  test("a brand that hands down nothing: the default league, no team, and the name is still to be read", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    expect(await born(t, w)).toEqual({ teamDefault: {}, leagueIds: [w.mlb], readName: true });
  });

  test("a team or No Team the parent hands down is kept, and the name is never read", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) => ctx.db.patch(w.brand, { teamIds: [w.reading] }));
    expect(await born(t, w)).toEqual({ teamDefault: { teamIds: [w.reading] }, leagueIds: [w.mlb], readName: false });

    await t.run((ctx) =>
      ctx.db.patch(w.brand, { teamIds: undefined, noTeamDefault: { setAt: NOW, setByUserId: "someone" } }),
    );
    expect(await born(t, w)).toEqual({
      teamDefault: { noTeamDefault: { setAt: NOW, setByUserId: "someone" } },
      leagueIds: [w.mlb],
      readName: false,
    });
  });
});

// ───────────────────────────────────────────────────────────────────────────
// The sets the rule was written for
// ───────────────────────────────────────────────────────────────────────────

describe("production set names", () => {
  /** Football and Softball 2026, the brand rows these sets sit under, and the teams around them. */
  async function seedFootball(t: T) {
    return t.run(async (ctx) => {
      const row = (
        level: "sport" | "year" | "manufacturer",
        value: string,
        parentId?: SO,
        extra: Record<string, unknown> = {},
      ) =>
        ctx.db.insert("selectorOptions", {
          level,
          value,
          ...(parentId ? { parentId } : {}),
          platformData: {},
          children: [],
          lastUpdated: NOW,
          ...extra,
        });
      const football = await row("sport", "Football");
      const softball = await row("sport", "Softball");
      const year = await row("year", "2026", football);
      const softYear = await row("year", "2026", softball);
      // The marketplace's all-brands option carried as a row: no words of its own.
      const unknownBrand = await row("manufacturer", "Unknown Brand", year, {
        metadata: { isBrandUnknown: true, setNamePrefix: "Unknown Brand" },
        features: { season: "2026" },
      });
      const heroBrand = await row("manufacturer", "Hero Decks", year, {
        metadata: { setNamePrefix: "Hero Decks" },
        features: { manufacturer: "Hero Decks", season: "2026" },
      });
      const onit = await row("manufacturer", "ONIT Athlete", softYear, {
        metadata: { setNamePrefix: "ONIT Athlete" },
        features: { manufacturer: "ONIT Athlete", season: "2026" },
      });
      const nfl = await ctx.db.insert("leagues", {
        level: "major",
        name: "National Football League",
        nameNormalized: "national football league",
        sportId: football,
        lastUpdated: NOW,
      });
      const team = (
        location: string | undefined,
        name: string,
        extra: Record<string, unknown> = {},
      ) =>
        ctx.db.insert("teams", {
          ...teamRowFields({ location, name }),
          sportId: football,
          lastUpdated: NOW,
          ...extra,
        });
      const alias = (teamId: Id<"teams">, text: string) =>
        ctx.db.insert("teamAliases", { teamId, sportId: football, aliasNormalized: normalizeEntityName(text) });
      const seminoles = await team("Florida State", "Seminoles", { yearsActive: { from: 1902 }, leagueId: nfl });
      await alias(seminoles, "Seminoles");
      const gators = await team("Florida", "Gators", { yearsActive: { from: 1906 } });
      await alias(gators, "Florida");
      const panthers = await team("Florida", "Panthers", { yearsActive: { from: 1993 } });
      await alias(panthers, "Florida");
      const lions = await team("Detroit", "Lions", { yearsActive: { from: 1934 }, leagueId: nfl });
      return { football, softball, unknownBrand, heroBrand, onit, seminoles, gators, panthers, lions, nfl };
    });
  }
  const readAt = (t: T, brand: SO, name: string) =>
    t.run(async (ctx) => {
      const { scope } = await scopeOfBrand(ctx, (await ctx.db.get(brand))!);
      return await teamFillForSetName(ctx, scope, name);
    });

  test("Champions Deck Florida State Seminoles, under the all-brands row: Florida State Seminoles", async () => {
    const t = convexTest(schema, modules);
    const w = await seedFootball(t);
    const { fill } = await readAt(t, w.unknownBrand, "Champions Deck Florida State Seminoles");
    // "Florida" (two teams answer to it) and "Seminoles" lie inside the longer name.
    expect(fill?.team._id).toBe(w.seminoles);
    expect(fill?.leagueId).toBe(w.nfl);
  });

  test("Hero Decks Detroit Lions Football Heroes Playing Cards, under the Hero Decks prefix: Detroit Lions", async () => {
    const t = convexTest(schema, modules);
    const w = await seedFootball(t);
    const { fill, ops } = await readAt(t, w.heroBrand, "Hero Decks Detroit Lions Football Heroes Playing Cards");
    expect(fill?.team._id).toBe(w.lions);
    expect(fill?.leagueId).toBe(w.nfl);
    expect(ops).toBeLessThanOrEqual(SET_NAME_FILL_MAX_OPS);
  });

  test("the same name with no year in it is read the same way", async () => {
    const t = convexTest(schema, modules);
    const w = await seedFootball(t);
    expect((await readAt(t, w.heroBrand, "2026 Hero Decks Detroit Lions")).fill?.team._id).toBe(w.lions);
  });

  test("ONIT Athlete Florida State Seminoles Softball, in a sport that holds no such team: nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedFootball(t);
    const { fill } = await readAt(t, w.onit, "ONIT Athlete Florida State Seminoles Softball");
    expect(fill).toBeNull();
  });

  test("the team's own era: Florida State is not a 1901 answer", async () => {
    const t = convexTest(schema, modules);
    const w = await seedFootball(t);
    await t.run(async (ctx) => {
      const year = (await ctx.db.get(w.unknownBrand))!.parentId!;
      await ctx.db.patch(year, { value: "1901" });
      await ctx.db.patch(w.unknownBrand, { features: { season: "1901" } });
    });
    expect((await readAt(t, w.unknownBrand, "Champions Deck Florida State Seminoles")).fill).toBeNull();
  });

  test("a word that is two teams' alias, with no longer name around it: nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedFootball(t);
    expect((await readAt(t, w.unknownBrand, "Champions Deck Florida")).fill).toBeNull();
  });
});

describe("a one-word alias never picks a team (NEO-859, Jason 2026-12-17)", () => {
  /** A team of the seeded sport with the given aliases; undated, so it played every season. */
  const addTeam = (
    t: T,
    w: World,
    location: string | undefined,
    name: string,
    aliases: string[] = [],
  ) =>
    t.run(async (ctx) => {
      const id = await ctx.db.insert("teams", {
        ...teamRowFields({ location, name }),
        sportId: w.sport,
        leagueId: w.california,
        lastUpdated: NOW,
      });
      for (const alias of aliases) {
        await ctx.db.insert("teamAliases", { teamId: id, sportId: w.sport, aliasNormalized: normalizeEntityName(alias) });
      }
      return id;
    });

  test("Pacific League: the Pacific Tigers' one-word alias fills nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addTeam(t, w, "Pacific", "Tigers", ["Pacific"]);
    const name = "Bandai Professional Baseball Fan Stars League Booster Pack Pacific League (Volume 1)";
    expect((await bornFor(t, w, name)).teamDefault).toEqual({});
  });

  test("Northwest League: a one-word alias of a college team fills nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addTeam(t, w, "Northwest Missouri State", "Bearcats", ["Northwest"]);
    expect((await bornFor(t, w, "Choice Northwest League Top Prospects")).teamDefault).toEqual({});
  });

  test("Safe At Home: the A&T alias, which reads as the word \"at\", fills nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addTeam(t, w, "North Carolina A&T", "Aggies", ["A&T"]);
    expect((await bornFor(t, w, "Topps Joe Torre Safe At Home")).teamDefault).toEqual({});
  });

  test("LSU Eunice Bengals: the LSU Tigers' one-word alias fills nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addTeam(t, w, "LSU", "Tigers", ["LSU"]);
    expect((await bornFor(t, w, "Juco World Series LSU Eunice Bengals")).teamDefault).toEqual({});
  });

  test("a one-word alias is no candidate: it does not count toward two teams either", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addTeam(t, w, "Pacific", "Tigers", ["Pacific"]);
    // Stockton Ports is a team by its full name; "Pacific" is only an alias and is not counted.
    expect((await bornFor(t, w, "2026 Choice Pacific Stockton Ports")).teamDefault).toEqual({ teamIds: [w.stockton] });
  });

  test("a location-less team named by one word still fills: Athletics", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const athletics = await addTeam(t, w, undefined, "Athletics");
    expect((await bornFor(t, w, "Topps Now Road to Opening Day Athletics")).teamDefault).toEqual({
      teamIds: [athletics],
    });
  });

  test("a team named by one word, and a one-word alias of the same team, is that one team", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const firefighters = await addTeam(t, w, undefined, "Firefighters", ["Fire"]);
    expect((await bornFor(t, w, "2026 Choice Fire Firefighters")).teamDefault).toEqual({
      teamIds: [firefighters],
    });
  });

  test("a two-word alias still counts: Indiana State fills in Hoosier Lottery Indiana State Fair", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const sycamores = await addTeam(t, w, "Terre Haute", "Sycamores", ["Indiana State"]);
    expect((await bornFor(t, w, "Hoosier Lottery Indiana State Fair")).teamDefault).toEqual({
      teamIds: [sycamores],
    });
  });
});

describe("leaguesAreDefault", () => {
  test("exactly the sport's default list is the default; any other list is a pick", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const check = (stored: Array<Id<"leagues">> | undefined) =>
      t.run((ctx) => leaguesAreDefault(ctx, w.sport, stored));
    expect(await check([w.mlb])).toBe(true);
    expect(await check([w.california])).toBe(false);
    expect(await check([w.mlb, w.california])).toBe(false);
  });

  test("an empty list is left alone when the sport has a default league", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    expect(await t.run((ctx) => leaguesAreDefault(ctx, w.sport, []))).toBe(false);
    expect(await t.run((ctx) => leaguesAreDefault(ctx, w.sport, undefined))).toBe(false);
  });

  test("an empty list is the default only when the sport has no default league to hold", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const curling = await t.run((ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Curling",
        platformData: {},
        children: [],
        lastUpdated: NOW,
      }),
    );
    expect(await t.run((ctx) => leaguesAreDefault(ctx, curling, []))).toBe(true);
    expect(await t.run((ctx) => leaguesAreDefault(ctx, curling, undefined))).toBe(true);
    // Unchanged by the sport that does have one.
    expect(await t.run((ctx) => leaguesAreDefault(ctx, w.sport, []))).toBe(false);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// The four creation sites
// ───────────────────────────────────────────────────────────────────────────

const setNamed = (t: T, parent: SO, value: string) =>
  t.run(async (ctx) =>
    (
      await ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) => q.eq("level", "setName").eq("parentId", parent))
        .collect()
    ).find((row) => row.value === value),
  );

/** Runs every job the creation scheduled (the fill, then the team and league cascades it starts). */
const finishJobs = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);
const scheduledOf = (t: T, name: string) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.name === name),
  );
const FILL_JOB = "setUpTeamFill:fillNewSetsTeamFromName";

describe("every creation site", () => {
  test("storeSelectorOptions (the Sync Sets store): born plain, filled by the scheduled job", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.storeSelectorOptions, {
      level: "setName",
      parentId: w.brand,
      options: [
        { value: "2026 Choice Stockton Ports", platformData: { bsc: "b-1" } },
        { value: "2026 Choice Series 1", platformData: { bsc: "b-2" } },
      ],
    });
    // The store reads no name: both rows are born with the default league and no team.
    const before = await setNamed(t, w.brand, "2026 Choice Stockton Ports");
    expect(before?.teamIds).toBeUndefined();
    expect(before?.leagueIds).toEqual([w.mlb]);
    // One job for the whole transaction.
    expect(await scheduledOf(t, FILL_JOB)).toHaveLength(1);

    await finishJobs(t);
    const named = await setNamed(t, w.brand, "2026 Choice Stockton Ports");
    expect(named?.teamIds).toEqual([w.stockton]);
    expect(named?.leagueIds).toEqual([w.california]);
    const plain = await setNamed(t, w.brand, "2026 Choice Series 1");
    expect(plain?.teamIds).toBeUndefined();
    expect(plain?.leagueIds).toEqual([w.mlb]);
  });

  test("storeSelectorOptions spends no lookup ops: writeOps is the inserts and patches, as before", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const res = await t.withIdentity(ADMIN).mutation(api.selectorOptions.storeSelectorOptions, {
      level: "setName",
      parentId: w.brand,
      options: ["Series 1", "Series 2", "Stockton Ports"].map((value, i) => ({
        value,
        platformData: { bsc: `b-${i}` },
      })),
    });
    expect(res.writeOps).toBe(3);
    expect(res.hasMore).toBe(false);
  });

  test("a store that creates no set, or whose brand hands down a team, schedules nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const store = () =>
      t.withIdentity(ADMIN).mutation(api.selectorOptions.storeSelectorOptions, {
        level: "setName",
        parentId: w.brand,
        options: [{ value: "2026 Choice Stockton Ports", platformData: { bsc: "b-1" } }],
      });
    await t.run((ctx) => ctx.db.patch(w.brand, { teamIds: [w.reading] }));
    await store();
    expect(await scheduledOf(t, FILL_JOB)).toHaveLength(0);
    // The same payload again matches by id: nothing created, nothing scheduled.
    await store();
    expect(await scheduledOf(t, FILL_JOB)).toHaveLength(0);
    expect((await setNamed(t, w.brand, "2026 Choice Stockton Ports"))?.teamIds).toEqual([w.reading]);
  });

  test("addCustomSelectorOption (a set typed in)", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomSelectorOption, {
      level: "setName",
      value: "2026 Choice Stockton Ports",
      parentId: w.brand,
    });
    expect((await t.run((ctx) => ctx.db.get(id)))?.teamIds).toBeUndefined();
    await finishJobs(t);
    const row = (await t.run((ctx) => ctx.db.get(id)))!;
    expect(row.teamIds).toEqual([w.stockton]);
    expect(row.leagueIds).toEqual([w.california]);
  });

  test("storeReconciledOptions (the reconciled store)", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.withIdentity(ADMIN).mutation(api.setReconciliation.storeReconciledOptions, {
      level: "setName",
      parentId: w.brand,
      reconciledItems: [{ value: "2026 Choice Stockton Ports", platformData: { bsc: "b-1" }, metadata: undefined }],
    });
    expect(await scheduledOf(t, FILL_JOB)).toHaveLength(1);
    await finishJobs(t);
    const row = await setNamed(t, w.brand, "2026 Choice Stockton Ports");
    expect(row?.teamIds).toEqual([w.stockton]);
    expect(row?.leagueIds).toEqual([w.california]);
  });

  test("storeReconciledOptions spends no lookup ops: writeOps is the inserts and the parent's patch", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const res = await t.withIdentity(ADMIN).mutation(api.setReconciliation.storeReconciledOptions, {
      level: "setName",
      parentId: w.brand,
      reconciledItems: ["Series 1", "Series 2", "Stockton Ports"].map((value, i) => ({
        value,
        platformData: { bsc: `b-${i}` },
        metadata: undefined,
      })),
    });
    expect(res.writeOps).toBe(3 + 1);
    expect(res.hasMore).toBe(false);
  });

  test("a batch of team-named sets is filled across rescheduled jobs, every one of them", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const size = 120;
    // One team answering to 120 spellings: every set name below says it.
    await t.run(async (ctx) => {
      for (let i = 0; i < size; i++) {
        await ctx.db.insert("teamAliases", {
          teamId: w.stockton,
          sportId: w.sport,
          aliasNormalized: normalizeEntityName(`Mudcats ${i}`),
        });
      }
    });
    const res = await t.withIdentity(ADMIN).mutation(api.setReconciliation.storeReconciledOptions, {
      level: "setName",
      parentId: w.brand,
      reconciledItems: Array.from({ length: size }, (_, i) => ({
        value: `2026 Choice Mudcats ${i}`,
        platformData: { bsc: `b-${i}` },
        metadata: undefined,
      })),
    });
    // The store itself stays far under its budget: it reads no names.
    expect(res.hasMore).toBe(false);
    expect(res.writeOps).toBe(size + 1);
    expect(res.writeOps).toBeLessThan(RECONCILE_STORE_WRITE_BUDGET);
    expect(res.writeOps).toBeLessThan(SELECTOR_STORE_WRITE_BUDGET);

    await finishJobs(t);
    // One job could not hold them all: it rescheduled what it did not reach.
    expect((await scheduledOf(t, FILL_JOB)).length).toBeGreaterThan(1);
    const all = await t.run((ctx) =>
      ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) => q.eq("level", "setName").eq("parentId", w.brand))
        .collect(),
    );
    expect(all).toHaveLength(size);
    for (const row of all) {
      expect(row.teamIds).toEqual([w.stockton]);
      expect(row.leagueIds).toEqual([w.california]);
    }
  });

  test("insertSetWithBaseFromSl reads no name: a root named for a team costs what any other does", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("teamAliases", {
        teamId: w.stockton,
        sportId: w.sport,
        aliasNormalized: normalizeEntityName("Mudcats"),
      }),
    );
    const counted = (name: string) =>
      t.run(async (raw) => {
        const counts = { query: 0, get: 0, insert: 0, patch: 0 };
        const db = new Proxy(raw.db, {
          get(target, prop, receiver) {
            if (prop === "query" || prop === "get" || prop === "insert" || prop === "patch") counts[prop]++;
            const value = Reflect.get(target, prop, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        const res = await insertSetWithBaseFromSl({ ...raw, db } as typeof raw, {
          brandId: w.brand,
          name,
          sl: { id: `sl-${name}`, label: name },
        });
        expect(res.ok).toBe(true);
        return counts;
      });
    const plain = await counted("2026 Choice Series 1");
    const named = await counted("2026 Choice Mudcats");
    expect(named).toEqual(plain);
  });

  test("insertSetWithBaseFromSl: the set is born plain, the job gives it and its Base the team", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const res = await t.run(async (ctx) => {
      const made = await insertSetWithBaseFromSl(ctx, {
        brandId: w.brand,
        name: "2026 Choice Stockton Ports",
        sl: { id: "sl-1", label: "Stockton Ports" },
      });
      if (made.ok && made.readName) await scheduleSetNameFill(ctx, [made.setId]);
      return made;
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.readName).toBe(true);
    expect((await get(t, res.setId))?.teamIds).toBeUndefined();
    await finishJobs(t);
    const [set, base] = await t.run(async (ctx) => [await ctx.db.get(res.setId), await ctx.db.get(res.baseId)]);
    expect(set?.teamIds).toEqual([w.stockton]);
    expect(set?.leagueIds).toEqual([w.california]);
    expect(base?.teamIds).toEqual([w.stockton]);
  });

  test("insertSetWithBaseFromSl: a team the brand hands down wins, the Base inherits it, nothing is read", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) => ctx.db.patch(w.brand, { teamIds: [w.reading] }));
    const res = await t.run((ctx) =>
      insertSetWithBaseFromSl(ctx, {
        brandId: w.brand,
        name: "2026 Choice Stockton Ports",
        sl: { id: "sl-1", label: "Stockton Ports" },
      }),
    );
    if (!res.ok) throw new Error("not minted");
    expect(res.readName).toBe(false);
    const [set, base] = await t.run(async (ctx) => [await ctx.db.get(res.setId), await ctx.db.get(res.baseId)]);
    expect(set?.teamIds).toEqual([w.reading]);
    expect(base?.teamIds).toEqual([w.reading]);
    expect(set?.leagueIds).toEqual([w.mlb]);
  });

  test("createSetsFromSlRoots: one job for the whole batch, and every named set is filled", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const out = await t.mutation(internal.selectorOptions.createSetsFromSlRoots, {
      manufacturerId: w.brand,
      roots: [
        { id: "sl-1", label: "Stockton Ports" },
        { id: "sl-2", label: "Series 1" },
        { id: "sl-3", label: "Reading Fightin Phils Promos" },
      ],
    });
    expect(out.created).toBe(3);
    expect(await scheduledOf(t, FILL_JOB)).toHaveLength(1);
    await finishJobs(t);
    expect((await setNamed(t, w.brand, "Choice Stockton Ports"))?.teamIds).toEqual([w.stockton]);
    expect((await setNamed(t, w.brand, "Choice Series 1"))?.teamIds).toBeUndefined();
    expect((await setNamed(t, w.brand, "Choice Reading Fightin Phils Promos"))?.teamIds).toEqual([w.reading]);
  });

  test("storeSetBuckets: one job for the whole transaction, across its buckets", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const other = await t.run((ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "manufacturer",
        value: "Bowman",
        parentId: w.year,
        platformData: {},
        children: [],
        lastUpdated: NOW,
        metadata: { setNamePrefix: "Bowman" },
        features: { manufacturer: "Bowman", season: "2026" },
      }),
    );
    const out = await t.mutation(internal.selectorOptions.storeSetBuckets, {
      buckets: [
        { parentId: w.brand, options: [{ value: "2026 Choice Stockton Ports", platformData: { bsc: "b-1" } }] },
        { parentId: other, options: [{ value: "2026 Bowman Reading Fightin Phils", platformData: { bsc: "b-2" } }] },
      ],
    });
    expect(out.resume).toBeNull();
    expect(await scheduledOf(t, FILL_JOB)).toHaveLength(1);
    await finishJobs(t);
    expect((await setNamed(t, w.brand, "2026 Choice Stockton Ports"))?.teamIds).toEqual([w.stockton]);
    expect((await setNamed(t, other, "2026 Bowman Reading Fightin Phils"))?.teamIds).toEqual([w.reading]);
  });
});

describe("a set minted by promoting a parallel (setParallelConversion)", () => {
  /** A BSC set with a Parallel type holding one SportLots-linked parallel and two cards. */
  async function seedPromotable(t: T, w: World) {
    return t.run(async (ctx) => {
      const row = (level: "setName" | "variantType" | "insert", value: string, parentId: SO, extra = {}) =>
        ctx.db.insert("selectorOptions", {
          level,
          value,
          parentId,
          platformData: {},
          children: [],
          lastUpdated: NOW,
          ...extra,
        });
      const parent = await row("setName", "2026 Choice", w.brand, {
        platformData: { bsc: { b0: "choice" } },
        platformFacets: { bsc: { b0: "setName" } },
        platformSlotSeq: { bsc: 1 },
      });
      const parallelType = await row("variantType", "Parallel", parent, {
        platformData: { bsc: { b0: "parallel" } },
        platformFacets: { bsc: { b0: "variant" } },
        platformSlotSeq: { bsc: 1 },
      });
      await ctx.db.patch(parent, { children: [parallelType] });
      const parallel = await row("insert", "Stockton Ports", parallelType, {
        platformData: { sportlots: { s0: "SL-PORTS" } },
        platformLabels: { sportlots: { s0: "Stockton Ports" } },
        platformSlotSeq: { sportlots: 1 },
      });
      await ctx.db.patch(parallelType, { children: [parallel] });
      const cards: Id<"cardChecklist">[] = [];
      for (const n of ["1", "2"]) {
        cards.push(
          await insertTestCard(ctx, {
            selectorOptionId: parallel,
            cardNumber: n,
            cardName: `Player ${n}`,
            platformData: { sportlots: { ref: `#${n}`, src: "s0" } },
            sortOrder: Number(n),
            lastUpdated: NOW,
          }),
        );
      }
      return { parallel, cards };
    });
  }
  const promote = (t: T, parallelId: SO) =>
    t.withIdentity(ADMIN).mutation(api.setParallelConversion.promoteParallelToSet, {
      parallelId,
      slSlotKey: "s0",
    });
  const cardsOf = (t: T, rowId: SO) =>
    t.run((ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", rowId))
        .collect(),
    );

  test("the set and its Base are born with the team its name names and that team's league; the moved cards are untouched", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { parallel, cards } = await seedPromotable(t, w);
    const before = await t.run(async (ctx) => Promise.all(cards.map((id) => ctx.db.get(id))));

    const result = await promote(t, parallel);
    expect(result.setValue).toBe("Choice Stockton Ports");
    const set = (await get(t, result.setId))!;
    const base = (await get(t, result.baseId))!;
    expect(set.teamIds).toEqual([w.stockton]);
    expect(set.leagueIds).toEqual([w.california]);
    expect(base.teamIds).toEqual([w.stockton]);

    // The cards moved onto the Base and nothing else about them changed.
    const moved = await cardsOf(t, result.baseId);
    expect(moved.map((c) => c._id).sort()).toEqual([...cards].sort());
    for (const card of moved) {
      const was = before.find((b) => b!._id === card._id)!;
      // The move itself re-points the card, renumbers its sort order and remaps its link.
      const { selectorOptionId, platformData, lastUpdated, sortOrder } = was;
      expect({ ...card, selectorOptionId, platformData, lastUpdated, sortOrder }).toEqual(was);
    }
    // No fill job, no team cascade: nothing reaches the moved cards.
    expect(await scheduledOf(t, FILL_JOB)).toHaveLength(0);
    expect(await scheduledOf(t, "selectorOptions:cascadeSelectorOptionTeams")).toHaveLength(0);
  });

  test("a name that names no team is born plain, with the default league", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const { parallel } = await seedPromotable(t, w);
    await t.run((ctx) => ctx.db.patch(parallel, { platformLabels: { sportlots: { s0: "Series 1" } } }));
    const result = await promote(t, parallel);
    expect(result.setValue).toBe("Choice Series 1");
    const set = (await get(t, result.setId))!;
    expect(set.teamIds).toBeUndefined();
    expect(set.leagueIds).toEqual([w.mlb]);
  });

  test("a team the brand hands down wins and the name is not read", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) => ctx.db.patch(w.brand, { teamIds: [w.reading] }));
    const { parallel } = await seedPromotable(t, w);
    const result = await promote(t, parallel);
    const set = (await get(t, result.setId))!;
    expect(set.teamIds).toEqual([w.reading]);
    expect(set.leagueIds).toEqual([w.mlb]);
    expect((await get(t, result.baseId))!.teamIds).toEqual([w.reading]);
  });
});

describe("fillNewSetsTeamFromName", () => {
  const run = (t: T, setIds: SO[]) => t.mutation(internal.setUpTeamFill.fillNewSetsTeamFromName, { setIds });

  test("a missing row, a row that is not a set, and a set with cards are skipped, never thrown", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const withCards = await seedSetOnFile(t, w, { set: { subtreeCardCount: 3 } });
    const gone = await seedSetOnFile(t, w, { name: "2026 Choice Gone Set" });
    await t.run((ctx) => ctx.db.delete(gone.set));
    const filled = await seedSetOnFile(t, w);
    await run(t, [gone.set, w.brand, withCards.set, filled.set]);
    expect((await get(t, withCards.set))?.teamIds).toBeUndefined();
    expect((await get(t, w.brand))?.teamIds).toBeUndefined();
    expect((await get(t, filled.set))?.teamIds).toEqual([w.stockton]);
  });

  test("a hand-picked team, No Team and a hand-picked league are kept", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const picked = await seedSetOnFile(t, w, { set: { teamIds: [w.reading] } });
    const noTeam = await seedSetOnFile(t, w, { set: { noTeamDefault: { setAt: NOW, setByUserId: "someone" } } });
    const league = await seedSetOnFile(t, w, { set: { leagueIds: [w.nfl] } });
    await run(t, [picked.set, noTeam.set, league.set]);
    expect((await get(t, picked.set))?.teamIds).toEqual([w.reading]);
    expect((await get(t, noTeam.set))?.teamIds).toBeUndefined();
    expect((await get(t, league.set))?.teamIds).toEqual([w.stockton]);
    expect((await get(t, league.set))?.leagueIds).toEqual([w.nfl]);
  });

  test("past its budget it reschedules the rest and nothing is dropped", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const ids: SO[] = [];
    for (let i = 0; i < 40; i++) ids.push((await seedSetOnFile(t, w, { name: `2026 Choice Stockton Ports ${i}` })).set);
    await run(t, ids);
    const jobs = await scheduledOf(t, FILL_JOB);
    expect(jobs).toHaveLength(1);
    const left = (jobs[0].args[0] as { setIds: SO[] }).setIds;
    expect(left.length).toBeGreaterThan(0);
    expect(left.length).toBeLessThan(ids.length);
    // What it reached is filled; what it handed on is untouched until that job runs.
    const filledNow = (await Promise.all(ids.map((id) => get(t, id)))).filter((r) => r?.teamIds).length;
    expect(filledNow).toBe(ids.length - left.length);
    await finishJobs(t);
    for (const id of ids) expect((await get(t, id))?.teamIds).toEqual([w.stockton]);
    expect(SET_NAME_FILL_JOB_BUDGET).toBeLessThan(900);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// The first Set Up of a set already on file
// ───────────────────────────────────────────────────────────────────────────

/** A set on file with a Base, an Inserts type and one insert, no team, the default league, no cards. */
async function seedSetOnFile(
  t: T,
  w: World,
  opts: { name?: string; set?: Record<string, unknown> } = {},
) {
  return t.run(async (ctx) => {
    const row = (level: "setName" | "variantType" | "insert", value: string, parentId: SO, extra = {}) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        parentId,
        platformData: {},
        children: [],
        lastUpdated: NOW,
        ...extra,
      });
    const set = await row("setName", opts.name ?? "2026 Choice Stockton Ports", w.brand, {
      subtreeCardCount: 0,
      leagueIds: [w.mlb],
      ...(opts.set ?? {}),
    });
    const base = await row("variantType", "Base", set);
    const inserts = await row("variantType", "Inserts", set);
    const insert = await row("insert", "Aces", inserts);
    await ctx.db.patch(set, { children: [base, inserts] });
    await ctx.db.patch(inserts, { children: [insert] });
    return { set, base, inserts, insert };
  });
}

const startRun = (t: T, set: SO) =>
  t.mutation(internal.setUpFetch.startRun, { setId: set, userId: ADMIN.subject });
const get = (t: T, id: SO) => t.run((ctx) => ctx.db.get(id));
/**
 * Runs the team cascade the first Set Up scheduled, the way the scheduler would.
 * (`finishAllScheduledFunctions` also drives the run's idle check forever.)
 */
async function runTeamCascade(t: T) {
  const jobs = await t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (j) => j.name === "selectorOptions:cascadeSelectorOptionTeams",
    ),
  );
  expect(jobs).toHaveLength(1);
  await t.mutation(internal.selectorOptions.cascadeSelectorOptionTeams, jobs[0].args[0]);
}
const scheduledNames = (t: T) =>
  t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((j) => j.name));

describe("the first Set Up of a set on file", () => {
  test("fills the team once, cascades to the Base and the inserts, and puts the team's league on the set", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const s = await seedSetOnFile(t, w);

    await startRun(t, s.set);

    const set = (await get(t, s.set))!;
    expect(set.teamIds).toEqual([w.stockton]);
    expect(set.leagueIds).toEqual([w.california]);
    expect(set.teamCascadeStartedAt).toBeDefined();
    // The same cascade an operator's edit schedules carries it to the rows beneath.
    expect(await scheduledNames(t)).toContain("selectorOptions:cascadeSelectorOptionTeams");
    await runTeamCascade(t);
    for (const child of [s.base, s.inserts, s.insert]) {
      expect((await get(t, child))?.teamIds).toEqual([w.stockton]);
    }
    expect((await get(t, s.set))?.teamCascadeStartedAt).toBeUndefined();
  });

  test("an existing run never refills", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const s = await seedSetOnFile(t, w);
    await startRun(t, s.set);
    await runTeamCascade(t);
    // The operator clears the team; starting Set Up again touches nothing.
    await t.run((ctx) => ctx.db.patch(s.set, { teamIds: undefined }));
    await startRun(t, s.set);
    expect((await get(t, s.set))?.teamIds).toBeUndefined();
    // Still only the first run's cascade: nothing new was scheduled.
    expect(
      (await scheduledNames(t)).filter((n) => n === "selectorOptions:cascadeSelectorOptionTeams"),
    ).toHaveLength(1);
  });

  test("a hand-picked team is kept, and so is No Team", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const picked = await seedSetOnFile(t, w, { set: { teamIds: [w.reading] } });
    await startRun(t, picked.set);
    expect((await get(t, picked.set))?.teamIds).toEqual([w.reading]);
    expect((await get(t, picked.set))?.leagueIds).toEqual([w.mlb]);

    const noTeam = await seedSetOnFile(t, w, {
      set: { noTeamDefault: { setAt: NOW, setByUserId: "someone" } },
    });
    await startRun(t, noTeam.set);
    const row = (await get(t, noTeam.set))!;
    expect(row.teamIds).toBeUndefined();
    expect(row.noTeamDefault).toEqual({ setAt: NOW, setByUserId: "someone" });
    expect(await scheduledNames(t)).not.toContain("selectorOptions:cascadeSelectorOptionTeams");
  });

  test("a hand-picked league is kept, and the team is still filled", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const s = await seedSetOnFile(t, w, { set: { leagueIds: [w.mlb, w.california] } });
    await startRun(t, s.set);
    const set = (await get(t, s.set))!;
    expect(set.teamIds).toEqual([w.stockton]);
    expect(set.leagueIds).toEqual([w.mlb, w.california]);

    // Exactly the sport's default list is the default, not a pick: it is replaced.
    const dflt = await seedSetOnFile(t, w, { set: { leagueIds: [w.mlb] } });
    await startRun(t, dflt.set);
    expect((await get(t, dflt.set))?.leagueIds).toEqual([w.california]);
    // A single league that is NOT the default is a pick: kept.
    const other = await seedSetOnFile(t, w, { set: { leagueIds: [w.california] } });
    await startRun(t, other.set);
    expect((await get(t, other.set))?.leagueIds).toEqual([w.california]);
    const odd = await seedSetOnFile(t, w, { set: { leagueIds: [w.nfl] } });
    await startRun(t, odd.set);
    expect((await get(t, odd.set))?.leagueIds).toEqual([w.nfl]);
  });

  test("a set with no league list, or an empty one, keeps it when the sport has a default league, and the team is still filled", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    for (const leagueIds of [undefined, []] as const) {
      const s = await seedSetOnFile(t, w, { set: { leagueIds } });
      await startRun(t, s.set);
      const set = (await get(t, s.set))!;
      expect(set.teamIds).toEqual([w.stockton]);
      expect(set.leagueIds).toEqual(leagueIds);
    }
  });

  test("a league already the team's is not rewritten: only the team is", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const s = await seedSetOnFile(t, w, { set: { leagueIds: [w.california] } });
    await startRun(t, s.set);
    const set = (await get(t, s.set))!;
    expect(set.teamIds).toEqual([w.stockton]);
    expect(set.leagueIds).toEqual([w.california]);
    expect(set.leagueCascadeStartedAt).toBeUndefined();
    const names = await scheduledNames(t);
    expect(names).toContain("selectorOptions:cascadeSelectorOptionTeams");
    expect(names).not.toContain("cardLeague:cascadeSetLeagues");
  });

  test("the team's league goes through the league writer, which schedules its own cascade", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const s = await seedSetOnFile(t, w);
    await startRun(t, s.set);
    expect(await scheduledNames(t)).toContain("cardLeague:cascadeSetLeagues");
  });

  test("a set with no parent, or whose brand row is gone, is left alone and never throws", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const orphan = await t.run((ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "2026 Choice Stockton Ports",
        platformData: {},
        children: [],
        lastUpdated: NOW,
        subtreeCardCount: 0,
      }),
    );
    const brandless = await seedSetOnFile(t, w);
    await t.run(async (ctx) => {
      const gone = await ctx.db.insert("selectorOptions", {
        level: "manufacturer",
        value: "Gone",
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      await ctx.db.delete(gone);
      await ctx.db.patch(brandless.set, { parentId: gone });
    });
    for (const id of [orphan, brandless.set]) {
      await t.run(async (ctx) => {
        await fillSetTeamFromNameOnce(ctx, (await ctx.db.get(id))!, Date.now());
      });
      const row = (await get(t, id))!;
      expect(row.teamIds).toBeUndefined();
    }
    expect(await scheduledNames(t)).not.toContain("selectorOptions:cascadeSelectorOptionTeams");
  });

  test("the season is judged on the set: its own year and season, not the brand's", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // The Ports played through 2025 only; the brand (and year row) say 2026.
    await t.run((ctx) => ctx.db.patch(w.stockton, { yearsActive: { from: 1979, to: 2025 } }));
    // Born under the brand's scope (2026): the team was not active, nothing is filled.
    expect((await bornFor(t, w, "2025 Choice Stockton Ports")).teamDefault).toEqual({});

    // A set on file whose own season is 2025: judged on 2025, so the Ports
    // (active that season) are its team.
    const s = await seedSetOnFile(t, w, {
      name: "2025 Choice Stockton Ports",
      set: { features: { season: "2025" } },
    });
    await startRun(t, s.set);
    const set = (await get(t, s.set))!;
    expect(set.teamIds).toEqual([w.stockton]);
    expect(set.leagueIds).toEqual([w.california]);

    // The same name with no season of its own falls back to the year row (2026):
    // the Ports were not active, so nothing is filled.
    const plain = await seedSetOnFile(t, w, { name: "2025 Choice Stockton Ports" });
    await startRun(t, plain.set);
    expect((await get(t, plain.set))?.teamIds).toBeUndefined();
  });

  test("a name that says two teams, or none, changes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const none = await seedSetOnFile(t, w, { name: "2026 Choice Series 1" });
    await startRun(t, none.set);
    expect((await get(t, none.set))?.teamIds).toBeUndefined();
    const s = await seedSetOnFile(t, w, { name: "2026 Choice Stockton Ports Reading Fightin Phils" });
    await startRun(t, s.set);
    const set = (await get(t, s.set))!;
    expect(set.teamIds).toBeUndefined();
    expect(set.leagueIds).toEqual([w.mlb]);
    expect(await scheduledNames(t)).not.toContain("selectorOptions:cascadeSelectorOptionTeams");
  });

  test("a team cascade already running skips the fill instead of failing Set Up", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const s = await seedSetOnFile(t, w, { set: { teamCascadeStartedAt: Date.now() } });
    await expect(startRun(t, s.set)).resolves.toEqual({ linking: false });
    expect((await get(t, s.set))?.teamIds).toBeUndefined();
  });

  test("a league cascade already running skips the fill instead of failing Set Up", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const s = await seedSetOnFile(t, w, { set: { leagueCascadeStartedAt: Date.now() } });
    await expect(startRun(t, s.set)).resolves.toEqual({ linking: false });
    const set = (await get(t, s.set))!;
    expect(set.teamIds).toBeUndefined();
    expect(set.leagueIds).toEqual([w.mlb]);
  });

  test("a name with a team anywhere in it is filled at the first Set Up too", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const s = await seedSetOnFile(t, w, { name: "2026 Choice Reading Fightin Phils Promos" });
    await startRun(t, s.set);
    const set = (await get(t, s.set))!;
    expect(set.teamIds).toEqual([w.reading]);
    expect(set.leagueIds).toEqual([w.california]);
  });

  test("a set with cards (a linking run) is never changed", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const s = await seedSetOnFile(t, w, {
      set: { subtreeCardCount: 7, platformData: { bsc: { b0: "stockton-ports" } } },
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(w.sport, { platformData: { bsc: { b0: "baseball" } } });
      await ctx.db.patch(w.year, { platformData: { bsc: { b0: "2026" } } });
      await ctx.db.patch(s.inserts, {
        platformData: { bsc: { b0: "inserts" } },
        platformFacets: { bsc: { b0: "variant" } },
        subtreeCardCount: 3,
      });
      await ctx.db.patch(s.base, { cardCount: 4, subtreeCardCount: 4 });
      await ctx.db.patch(s.insert, { cardCount: 3, subtreeCardCount: 3 });
    });
    expect(await startRun(t, s.set)).toEqual({ linking: true });
    const set = (await get(t, s.set))!;
    expect(set.teamIds).toBeUndefined();
    expect(set.leagueIds).toEqual([w.mlb]);
    expect(await scheduledNames(t)).not.toContain("selectorOptions:cascadeSelectorOptionTeams");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// NEO-991 — two teams of one name in two leagues
// ───────────────────────────────────────────────────────────────────────────

describe("NEO-991: a set named for a team two leagues hold", () => {
  const NAMED = "2026 Choice Chelsea FC";

  /** A "Chelsea FC" in the default (major) league and one in the California League. */
  async function seedTwoChelseas(t: T) {
    const w = await seedWorld(t);
    const [major, minor] = await t.run(async (ctx) => {
      const club = (leagueId: Id<"leagues">) =>
        ctx.db.insert("teams", {
          ...teamRowFields({ location: undefined, name: "Chelsea FC" }),
          sportId: w.sport,
          leagueId,
          lastUpdated: NOW,
        });
      return [await club(w.mlb), await club(w.california)];
    });
    return { w, major, minor };
  }
  const read = (t: T, w: World, leagueIds?: Array<Id<"leagues">>) =>
    t.run(async (ctx) => {
      const { scope } = await scopeOfBrand(ctx, (await ctx.db.get(w.brand))!);
      return (await teamFillForSetName(ctx, scope, NAMED, leagueIds)).fill?.team._id ?? null;
    });

  test("the set's league picks the team", async () => {
    const t = convexTest(schema, modules);
    const { w, major, minor } = await seedTwoChelseas(t);
    expect(await read(t, w, [w.california])).toBe(minor);
    expect(await read(t, w, [w.mlb])).toBe(major);
  });

  test("no league, both leagues, or a third league fills nothing", async () => {
    const t = convexTest(schema, modules);
    const { w } = await seedTwoChelseas(t);
    for (const leagueIds of [undefined, [], [w.mlb, w.california], [w.nfl]]) {
      expect(await read(t, w, leagueIds)).toBeNull();
    }
  });

  test("the league only settles that name: a second team in the set's name still fills nothing", async () => {
    const t = convexTest(schema, modules);
    const { w } = await seedTwoChelseas(t);
    const fill = await t.run(async (ctx) => {
      const { scope } = await scopeOfBrand(ctx, (await ctx.db.get(w.brand))!);
      return (await teamFillForSetName(ctx, scope, `${NAMED} Reading Fightin Phils`, [w.california])).fill;
    });
    expect(fill).toBeNull();
  });

  test("the first Set Up fills the club of the set's own league", async () => {
    const t = convexTest(schema, modules);
    const { w, minor } = await seedTwoChelseas(t);
    const s = await seedSetOnFile(t, w, { name: NAMED, set: { leagueIds: [w.california] } });

    await startRun(t, s.set);

    expect((await get(t, s.set))?.teamIds).toEqual([minor]);
  });

  test("the first Set Up of a set with no league leaves the team blank", async () => {
    const t = convexTest(schema, modules);
    const { w } = await seedTwoChelseas(t);
    const s = await seedSetOnFile(t, w, { name: NAMED, set: { leagueIds: undefined } });

    await startRun(t, s.set);

    expect((await get(t, s.set))?.teamIds).toBeUndefined();
  });

  test("a set born from a promoted parallel reads its name against the league it is born with", async () => {
    const t = convexTest(schema, modules);
    const { w, major } = await seedTwoChelseas(t);

    const made = await t.run((ctx) =>
      insertSetWithBaseFromSl(ctx, {
        brandId: w.brand,
        name: NAMED,
        sl: { id: "sl-chelsea", label: "Chelsea FC" },
        readNameAtBirth: true,
      }),
    );

    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect((await get(t, made.setId))?.teamIds).toEqual([major]);
  });
});
