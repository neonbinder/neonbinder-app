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
import { bornSetTeamAndLeague, brandPrefixOf, teamTextOfSetName } from "./lib/setTeamFromName";
import { teamRowFields } from "./lib/teamRow";
import { normalizeEntityName } from "../lib/entities/normalize-name";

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
// The name, with its year and brand taken off
// ───────────────────────────────────────────────────────────────────────────

describe("teamTextOfSetName", () => {
  test("drops the leading year and the brand", () => {
    expect(teamTextOfSetName("2026 Choice Stockton Ports", ["2026"], "Choice")).toBe("Stockton Ports");
  });

  test("a name stored without a year or a brand is read as it is", () => {
    expect(teamTextOfSetName("Stockton Ports", ["2026"], "Choice")).toBe("Stockton Ports");
    expect(teamTextOfSetName("Choice Stockton Ports", ["2026"], "Choice")).toBe("Stockton Ports");
    expect(teamTextOfSetName("2026 Stockton Ports", ["2026"], "Choice")).toBe("Stockton Ports");
  });

  test("only the LEADING WHOLE token that is the set's own year comes off", () => {
    // Another year, a year in the middle, and a longer token all stay.
    expect(teamTextOfSetName("2025 Choice Stockton Ports", ["2026"], "Choice")).toBe("2025 Choice Stockton Ports");
    expect(teamTextOfSetName("Stockton 2026 Ports", ["2026"], undefined)).toBe("Stockton 2026 Ports");
    expect(teamTextOfSetName("20260 Stockton Ports", ["2026"], undefined)).toBe("20260 Stockton Ports");
  });

  test("a season spelled as the year row spells it comes off too", () => {
    expect(teamTextOfSetName("2023-24 Upper Deck Boston Bruins", ["2023", "2023-24"], "Upper Deck")).toBe("Boston Bruins");
  });

  test("the brand is whole-word and case-insensitive; a set named for its brand keeps its name", () => {
    expect(teamTextOfSetName("2026 CHOICE Stockton Ports", ["2026"], "Choice")).toBe("Stockton Ports");
    expect(teamTextOfSetName("2026 Choices Stockton Ports", ["2026"], "Choice")).toBe("Choices Stockton Ports");
    expect(teamTextOfSetName("Choice", ["2026"], "Choice")).toBe("Choice");
  });

  test("no brand to strip leaves the rest alone", () => {
    expect(teamTextOfSetName("2026 Choice Stockton Ports", ["2026"], undefined)).toBe("Choice Stockton Ports");
  });
});

describe("brandPrefixOf", () => {
  const brand = (extra: Partial<Doc<"selectorOptions">>) =>
    ({ value: "Choice", ...extra }) as Doc<"selectorOptions">;
  test("the row's set-name prefix, falling back to its value", () => {
    expect(brandPrefixOf(brand({ metadata: { setNamePrefix: " Choice Minors " } }))).toBe("Choice Minors");
    expect(brandPrefixOf(brand({}))).toBe("Choice");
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

const bornFor = (t: T, w: World, setName: string, brand: SO = w.brand) =>
  t.run(async (ctx) => {
    const parent = (await ctx.db.get(brand))!;
    return await bornSetTeamAndLeague(ctx, parent, setName);
  });

describe("bornSetTeamAndLeague", () => {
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

  test("part of the name being a team fills nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const born = await bornFor(t, w, "2026 Choice Reading Fightin Phils Promos");
    expect(born.teamDefault).toEqual({});
    expect(born.leagueIds).toEqual([w.mlb]); // the default, as before
  });

  test("a name no team holds fills nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    expect((await bornFor(t, w, "2026 Choice Series 1")).teamDefault).toEqual({});
    expect((await bornFor(t, w, "2026 Choice")).teamDefault).toEqual({});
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

  test("a team or No Team the parent hands down is kept, and nothing is looked up", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) => ctx.db.patch(w.brand, { teamIds: [w.reading] }));
    const kept = await bornFor(t, w, "2026 Choice Stockton Ports");
    expect(kept.teamDefault).toEqual({ teamIds: [w.reading] });
    expect(kept.leagueIds).toEqual([w.mlb]);
    expect(kept.ops).toBe(0);

    await t.run((ctx) =>
      ctx.db.patch(w.brand, { teamIds: undefined, noTeamDefault: { setAt: NOW, setByUserId: "someone" } }),
    );
    const noTeam = await bornFor(t, w, "2026 Choice Stockton Ports");
    expect(noTeam.teamDefault).toEqual({ noTeamDefault: { setAt: NOW, setByUserId: "someone" } });
    expect(noTeam.leagueIds).toEqual([w.mlb]);
  });

  test("the reads are counted: scope once per brand, then the name and alias reads per set", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const [first, second] = await t.run(async (ctx) => {
      const parent = (await ctx.db.get(w.brand))!;
      return [
        await bornSetTeamAndLeague(ctx, parent, "2026 Choice Series 1"),
        await bornSetTeamAndLeague(ctx, parent, "2026 Choice Series 2"),
      ];
    });
    // Sport walk (brand, year, sport = 3) + year walk (the brand's own season
    // answers it: 1) = 4, then 2 index reads for the name.
    expect(first.ops).toBe(4 + 2);
    expect(second.ops).toBe(2);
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

describe("every creation site", () => {
  test("storeSelectorOptions (the Sync Sets store)", async () => {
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
    const named = await setNamed(t, w.brand, "2026 Choice Stockton Ports");
    expect(named?.teamIds).toEqual([w.stockton]);
    expect(named?.leagueIds).toEqual([w.california]);
    const plain = await setNamed(t, w.brand, "2026 Choice Series 1");
    expect(plain?.teamIds).toBeUndefined();
    expect(plain?.leagueIds).toEqual([w.mlb]);
  });

  test("storeSelectorOptions charges the name lookups to its budget, and says so in writeOps", async () => {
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
    // 3 inserts; the brand's scope once (sport walk 3 + the brand's own season 1);
    // the name and alias reads for each of the 3 sets (2 + 2 + 2); the one team
    // found counts as a possible alias `get` (1) and its league is read (1).
    expect(res.writeOps).toBe(3 + 4 + 3 * 2 + 1 + 1);
    expect(res.hasMore).toBe(false);
  });

  test("addCustomSelectorOption (a set typed in)", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomSelectorOption, {
      level: "setName",
      value: "2026 Choice Stockton Ports",
      parentId: w.brand,
    });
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
    const row = await setNamed(t, w.brand, "2026 Choice Stockton Ports");
    expect(row?.teamIds).toEqual([w.stockton]);
    expect(row?.leagueIds).toEqual([w.california]);
  });

  test("insertSetWithBaseFromSl: the set and its Base both take the team", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const res = await t.run((ctx) =>
      insertSetWithBaseFromSl(ctx, {
        brandId: w.brand,
        name: "2026 Choice Stockton Ports",
        sl: { id: "sl-1", label: "Stockton Ports" },
      }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const [set, base] = await t.run(async (ctx) => [await ctx.db.get(res.setId), await ctx.db.get(res.baseId)]);
    expect(set?.teamIds).toEqual([w.stockton]);
    expect(set?.leagueIds).toEqual([w.california]);
    expect(base?.teamIds).toEqual([w.stockton]);
  });

  test("insertSetWithBaseFromSl: a team the brand hands down wins, the Base inherits it", async () => {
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
    const [set, base] = await t.run(async (ctx) => [await ctx.db.get(res.setId), await ctx.db.get(res.baseId)]);
    expect(set?.teamIds).toEqual([w.reading]);
    expect(base?.teamIds).toEqual([w.reading]);
    expect(set?.leagueIds).toEqual([w.mlb]);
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

  test("a set with no league list takes the team's league", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const s = await seedSetOnFile(t, w, { set: { leagueIds: undefined } });
    await startRun(t, s.set);
    expect((await get(t, s.set))?.leagueIds).toEqual([w.california]);
  });

  test("a name that is not exactly one team changes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const s = await seedSetOnFile(t, w, { name: "2026 Choice Reading Fightin Phils Promos" });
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
