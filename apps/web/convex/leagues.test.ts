/**
 * NEO-156 — leagues as an entity.
 *
 * NEO-156 also guaranteed that every team-creation path attached a league,
 * falling back to the sport's default. NEO-331 reversed that (Jason,
 * 2026-10-10: "An unanswered League stays blank, same as No league. No team
 * lands under MLB without someone saying so."), so the team-creation block
 * below now pins the opposite at the real entry point: no answer, no league.
 */

import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeLeagueName, resolveDefaultLeagueId } from "./leagues";
import { sportConfigDefaultsFor } from "./sportConfig";
import { normalizeTeamName } from "./teams";
import { drainScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };
// NEO-154 gave `teams.findOrCreate` the signed-in guard its `players`
// counterpart always had; NEO-208 raised it to ADMIN, because its insert
// branch now schedules a pooled Wikidata enrichment and the pool bounds
// concurrency rather than total queued work (see the mutation, and
// publicFunctionAuth.test.ts, for the whole reasoning). So the league-
// attachment tests below call it as ADMIN. There is no longer a signed-in-but-
// not-admin caller in this file at all — the one it used to have was here to
// avoid implying an admin-only path, and the path IS admin-only now.

async function seedSport(
  t: ReturnType<typeof convexTest>,
  opts: { withConfig?: boolean; value?: string } = {},
): Promise<Id<"selectorOptions">> {
  const { withConfig = true, value = "Baseball" } = opts;
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value,
      platformData: {},
      children: [],
      ...(withConfig
        ? {
            sportConfig: {
              skuCode: "BB",
              league: "MLB",
              espn: {
                path: "baseball/mlb",
                leagueName: "Major League Baseball",
              },
            },
          }
        : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

const leagues = (t: ReturnType<typeof convexTest>) =>
  t.run(async (ctx) => ctx.db.query("leagues").collect());

/**
 * NEO-331: `leagues.create` (level-less, bare id) was deleted; `createByAdmin`
 * is the one operator path, and it requires a level. This keeps the call
 * sites below reading as they did.
 */
async function createLeague(
  t: ReturnType<typeof convexTest>,
  args: {
    name: string;
    sportId: Id<"selectorOptions">;
    abbreviation?: string;
    level?:
      | "major"
      | "minor"
      | "college"
      | "highSchool"
      | "international"
      | "independent"
      | "other";
  },
  identity: { subject: string; role: string } = ADMIN,
): Promise<Id<"leagues">> {
  const { id } = await t.withIdentity(identity).mutation(api.leagues.createByAdmin, {
    level: "other",
    ...args,
  });
  return id;
}

describe("normalizeLeagueName", () => {
  test("does NOT token-sort, unlike the team normalizer", () => {
    // teams.normalizeTeamName sorts to dedup "Yankees, New York". League names
    // never arrive reversed, and sorting would collapse these two into one row.
    expect(normalizeLeagueName("National League")).not.toBe(
      normalizeLeagueName("League National"),
    );
    expect(normalizeTeamName("National League")).toBe(
      normalizeTeamName("League National"),
    );
  });

  test("ignores case and punctuation", () => {
    expect(normalizeLeagueName("  Major League Baseball ")).toBe(
      "major league baseball",
    );
    expect(normalizeLeagueName("Nippon Professional Baseball")).toBe(
      "nippon professional baseball",
    );
  });
});

describe("league creation (NEO-331: through createByAdmin)", () => {
  test("is idempotent per (name, sport)", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);

    const a = await createLeague(t, { name: "Pacific Coast League", sportId });
    await drainScheduled(t);
    const b = await createLeague(t, { name: "pacific coast league  ", sportId });

    expect(a).toBe(b);
    expect(await leagues(t)).toHaveLength(1);
  });

  test("keeps same-named leagues in different sports apart", async () => {
    const t = convexTest(schema, modules);
    const baseball = await seedSport(t, { value: "Baseball" });
    const football = await seedSport(t, { value: "Football", withConfig: false });

    const a = await createLeague(t, { name: "National League", sportId: baseball });
    await drainScheduled(t);
    const b = await createLeague(t, { name: "National League", sportId: football });
    await drainScheduled(t);

    expect(a).not.toBe(b);
  });

  test("fills in an abbreviation a later caller knows", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);

    await createLeague(t, { name: "Nippon Professional Baseball", sportId });
    await drainScheduled(t);
    await createLeague(t, {
      name: "Nippon Professional Baseball",
      abbreviation: "NPB",
      sportId,
    });

    const rows = await leagues(t);
    expect(rows).toHaveLength(1);
    expect(rows[0].abbreviation).toBe("NPB");
  });

  // ── NEO-240 security review: the bounds on the operator's league door ───
  //
  // These were written against the old inline-add `create`, to keep it from
  // drifting away from `createByAdmin`. NEO-331 deleted `create`, so they now
  // run against `createByAdmin` itself — the one remaining door — alongside
  // the fuller coverage in leagues.management.test.ts.

  test("refuses an empty name, as a ConvexError rather than a bare Error", async () => {
    // A deployed Convex backend rewrites a plain `Error`'s message to "Server
    // Error", so the operator standing in front of the inline add would be
    // told nothing about what they typed. The message has to survive.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(
      createLeague(t, { name: "   ", sportId }),
    ).rejects.toThrow(ConvexError);
    await expect(
      createLeague(t, { name: "   ", sportId }),
    ).rejects.toThrow(/A league name is required/);
    expect(await leagues(t)).toHaveLength(0);
  });

  test("refuses an over-long name, reporting the length and not the name", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(
      createLeague(t, {
        name: "L".repeat(121),
        sportId,
      }),
    ).rejects.toThrow(/121 characters; the limit is 120/);
    expect(await leagues(t)).toHaveLength(0);
  });

  test("refuses an over-long abbreviation", async () => {
    // The field Team Management's inline add started sending, and the one
    // this mutation used to store unbounded.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(
      createLeague(t, {
        name: "Pacific Coast League",
        abbreviation: "A".repeat(17),
        sportId,
      }),
    ).rejects.toThrow(/17 characters; the limit is 16/);
    expect(await leagues(t)).toHaveLength(0);
  });

  test("requires admin", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(
      createLeague(t, { name: "MLB", sportId }, { subject: "u", role: "user" }),
    ).rejects.toThrow(/admin/i);
  });
});

describe("no team-creation path files a team under the sport default (NEO-331)", () => {
  // Each case exercises a REAL entry point. Before NEO-331 these asserted the
  // opposite — every path routed through `resolveDefaultLeagueId` — which is
  // how unanswered minor, indie and college clubs landed in MLB.

  test("teams.findOrCreate with no league answer creates the team league-less", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);

    const teamId = await t.withIdentity(ADMIN).mutation(api.teams.findOrCreate, {
      name: "Hickory Crawdads",
      sportId,
    });
    await drainScheduled(t);

    const team = await t.run(async (ctx) => ctx.db.get(teamId));
    expect(team!.leagueId).toBeUndefined();
    // …and the sport's default league was not minted on the way.
    expect(await leagues(t)).toHaveLength(0);
  });

  /**
   * NEO-236 — `findOrCreateInternal` became `findByFullNameInternal` and
   * creates nothing, so it is no longer a team-creation path to check. What
   * IS worth pinning is that it still RESOLVES: the automatic callers
   * (Wikidata career teams, the BSC queue, the checklist backfill) link an
   * existing team, and they must keep finding one that has been split.
   */
  test("teams.findByFullNameInternal resolves a split row and creates nothing", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);

    // A query that resolves nothing schedules nothing, so there is no
    // scheduled work to drain here (NEO-247) — the drains in this file sit on
    // the paths that still INSERT.
    await expect(
      t.query(internal.teams.findByFullNameInternal, {
        name: "Chiba Lotte Marines",
        sportId,
      }),
    ).resolves.toBeNull();
    expect(await t.run(async (ctx) => ctx.db.query("teams").collect())).toHaveLength(0);

    const teamId = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Marines",
        location: "Chiba Lotte",
        nameNormalized: "chiba lotte marines",
        sportId,
        lastUpdated: Date.now(),
      }),
    );

    await expect(
      t.query(internal.teams.findByFullNameInternal, {
        name: "Chiba Lotte Marines",
        sportId,
      }),
    ).resolves.toBe(teamId);
  });

  test("a sport with no configured league yields a team without one", async () => {
    // A legitimate outcome, not an error — a custom sport has no config to
    // read. The team is created and an operator assigns the league later.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t, { withConfig: false, value: "Pickleball" });

    const teamId = await t.withIdentity(ADMIN).mutation(api.teams.findOrCreate, {
      name: "Some Club",
      sportId,
    });
    await drainScheduled(t);

    const team = await t.run(async (ctx) => ctx.db.get(teamId));
    expect(team!.leagueId).toBeUndefined();
    expect(await leagues(t)).toHaveLength(0);
  });

  test("many unanswered teams mint no league at all", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);

    for (const name of ["Yankees", "Mets", "Red Sox"]) {
      await t.withIdentity(ADMIN).mutation(api.teams.findOrCreate, { name, sportId });
      await drainScheduled(t);
    }

    expect(await leagues(t)).toHaveLength(0);
    const teams = await t.run(async (ctx) => ctx.db.query("teams").collect());
    expect(teams.map((team) => team.leagueId)).toEqual([undefined, undefined, undefined]);
  });
});

describe("legacy league conversion", () => {
  // NEO-156 replaced the bulk `backfillLeagueIds` button with a per-team
  // conversion that rides along with "Discover". A migration nobody has to
  // remember to run beats a button that becomes useless the moment it works.

  async function seedLegacyTeam(
    t: ReturnType<typeof convexTest>,
    sportId: Id<"selectorOptions">,
    name: string,
    league: string | undefined,
  ) {
    return t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        ...(league ? { league } : {}),
        lastUpdated: 1_700_000_000_000,
      }),
    );
  }

  // NEO-331: conversion is FIND-ONLY. A legacy string carries no level and a
  // league row now requires one, so the league must already exist; these
  // tests seed it, and the miss case below pins that nothing is minted.
  async function seedNationalLeague(
    t: ReturnType<typeof convexTest>,
    sportId: Id<"selectorOptions">,
  ) {
    return t.run(async (ctx) =>
      ctx.db.insert("leagues", {
        name: "National League",
        nameNormalized: normalizeLeagueName("National League"),
        sportId,
        level: "major",
        lastUpdated: 1_700_000_000_000,
      }),
    );
  }

  test("converts a legacy string to a reference and clears the string", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await seedNationalLeague(t, sportId);
    const teamId = await seedLegacyTeam(t, sportId, "Montreal Expos", "National League");

    await t.mutation(internal.teams.convertLegacyLeagueInternal, { id: teamId });
    await drainScheduled(t);

    const team = await t.run(async (ctx) => ctx.db.get(teamId));
    expect(team!.leagueId).toBeDefined();
    const league = await t.run(async (ctx) => ctx.db.get(team!.leagueId!));
    expect(league!.name).toBe("National League");
    // Never leave both — a row carrying two answers to the same question is
    // how the drift starts again.
    expect(team!.league).toBeUndefined();
  });

  test("links teams sharing a legacy league name to the one row", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await seedNationalLeague(t, sportId);
    const a = await seedLegacyTeam(t, sportId, "Expos", "National League");
    const b = await seedLegacyTeam(t, sportId, "Cubs", "National League");

    await t.mutation(internal.teams.convertLegacyLeagueInternal, { id: a });
    await drainScheduled(t);
    await t.mutation(internal.teams.convertLegacyLeagueInternal, { id: b });
    await drainScheduled(t);

    expect(await leagues(t)).toHaveLength(1);
    const [rowA, rowB] = await t.run(async (ctx) =>
      Promise.all([ctx.db.get(a), ctx.db.get(b)]),
    );
    expect(rowA!.leagueId).toBeDefined();
    expect(rowB!.leagueId).toBe(rowA!.leagueId);
  });

  test("never overwrites a league an operator assigned by hand", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const assigned = await createLeague(t, { name: "Pacific Coast League", sportId });
    await drainScheduled(t);
    const teamId = await seedLegacyTeam(t, sportId, "Expos", "National League");
    await t.run(async (ctx) => ctx.db.patch(teamId, { leagueId: assigned }));

    await t.mutation(internal.teams.convertLegacyLeagueInternal, { id: teamId });

    const team = await t.run(async (ctx) => ctx.db.get(teamId));
    expect(team!.leagueId).toBe(assigned);
  });

  test("is a no-op for a team with no legacy string", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await seedLegacyTeam(t, sportId, "Bare Team", undefined);

    await t.mutation(internal.teams.convertLegacyLeagueInternal, { id: teamId });

    const team = await t.run(async (ctx) => ctx.db.get(teamId));
    expect(team!.leagueId).toBeUndefined();
    expect(await leagues(t)).toHaveLength(0);
  });

  test("NEO-331: a legacy name no league answers to creates nothing and keeps the string", async () => {
    // Was "converts by creating the league". A league row now requires a
    // level the string cannot supply, so the miss leaves the team exactly as
    // it was — the fact kept for an operator to resolve by hand.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await seedLegacyTeam(t, sportId, "Expos", "National League");

    await t.mutation(internal.teams.convertLegacyLeagueInternal, { id: teamId });

    const team = await t.run(async (ctx) => ctx.db.get(teamId));
    expect(team!.leagueId).toBeUndefined();
    expect(team!.league).toBe("National League");
    expect(await leagues(t)).toHaveLength(0);
  });

  test("is re-runnable", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await seedNationalLeague(t, sportId);
    const teamId = await seedLegacyTeam(t, sportId, "Expos", "National League");

    await t.mutation(internal.teams.convertLegacyLeagueInternal, { id: teamId });
    await drainScheduled(t);
    const first = await t.run(async (ctx) => ctx.db.get(teamId));
    await t.mutation(internal.teams.convertLegacyLeagueInternal, { id: teamId });
    await drainScheduled(t);
    const second = await t.run(async (ctx) => ctx.db.get(teamId));

    expect(second!.leagueId).toBe(first!.leagueId);
    expect(await leagues(t)).toHaveLength(1);
  });
});

describe("leagues.list", () => {
  test("returns leagues for one sport, sorted by name", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const other = await seedSport(t, { value: "Hockey", withConfig: false });

    for (const name of ["Pacific Coast League", "American League"]) {
      await createLeague(t, { name, sportId });
      await drainScheduled(t);
    }
    await createLeague(t, { name: "NHL", sportId: other });
    await drainScheduled(t);

    const rows = await t
      .withIdentity(ADMIN)
      .query(api.leagues.list, { sportId });

    expect(rows.map((r) => r.name)).toEqual([
      "American League",
      "Pacific Coast League",
    ]);
  });

  test("is readable by any signed-in user, not just admins", async () => {
    // NEO-156: the spine-label designer's team picker filters by league, and
    // that is a collector-facing screen. Leagues carry no user content.
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await createLeague(t, { name: "MLB", sportId });
    await drainScheduled(t);

    const rows = await t
      .withIdentity({ subject: "u", role: "user" })
      .query(api.leagues.list, {});

    expect(rows.map((r) => r.name)).toEqual(["MLB"]);
  });

  test("returns nothing to a signed-out caller", async () => {
    const t = convexTest(schema, modules);
    await expect(t.query(api.leagues.list, {})).resolves.toEqual([]);
  });
});

// ===========================================================================
// NEO-1099: the high school level and the split-season flag
// ===========================================================================

/** A sport row carrying the shipped defaults, as sport creation writes it. */
async function seedDefaultSport(
  t: ReturnType<typeof convexTest>,
  value: string,
  sportConfig = sportConfigDefaultsFor(value),
): Promise<Id<"selectorOptions">> {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value,
      platformData: {},
      children: [],
      ...(sportConfig ? { sportConfig } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

async function createDefaultLeague(
  t: ReturnType<typeof convexTest>,
  sportId: Id<"selectorOptions">,
) {
  const id = await t.run((ctx) => resolveDefaultLeagueId(ctx, sportId));
  await drainScheduled(t);
  return t.run((ctx) => ctx.db.get(id!));
}

describe("NEO-1099: high school leagues", () => {
  test("an operator can create one, and every league read carries it", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await createLeague(t, { name: "High School", sportId, level: "highSchool" });
    await drainScheduled(t);

    const rows = await t.withIdentity(ADMIN).query(api.leagues.list, { sportId });
    expect(rows.map((r) => r.level)).toEqual(["highSchool"]);
  });
});

describe("NEO-1099: a sport's default league", () => {
  // `leagues.splitSeason` is written by the armed backfill only.
  test.each(["Basketball", "Hockey", "Baseball", "Football"])(
    "%s: is born without splitSeason",
    async (sport) => {
      const t = convexTest(schema, modules);
      const sportId = await seedDefaultSport(t, sport);

      const league = await createDefaultLeague(t, sportId);

      expect(league).toMatchObject({ level: "major" });
      expect(league!.splitSeason).toBeUndefined();
    },
  );
});

/** A league row as it stands before the NEO-1099 write. */
async function insertRawLeague(
  t: ReturnType<typeof convexTest>,
  sportId: Id<"selectorOptions">,
  name: string,
  level: "major" | "minor" | "other" = "major",
  extra: { minorLeagueClasses?: Array<{ class: "aaa"; fromYear: number }> } = {},
): Promise<Id<"leagues">> {
  return t.run((ctx) =>
    ctx.db.insert("leagues", {
      name,
      nameNormalized: normalizeLeagueName(name),
      sportId,
      level,
      ...extra,
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

const leagueRow = (t: ReturnType<typeof convexTest>, id: Id<"leagues">) =>
  t.run((ctx) => ctx.db.get(id));

describe("NEO-1099: backfillLeagueSeasonAndLevel:run", () => {
  const run = internal.backfillLeagueSeasonAndLevel.run;
  const arm = () => vi.stubEnv("ALLOW_LEAGUE_SEASON_BACKFILL", "1");

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function world() {
    const t = convexTest(schema, modules);
    const basketball = await seedDefaultSport(t, "Basketball");
    const hockey = await seedDefaultSport(t, "Hockey");
    const nba = await insertRawLeague(t, basketball, "National Basketball Association");
    const nhl = await insertRawLeague(t, hockey, "National Hockey League");
    return { t, basketball, hockey, nba, nhl };
  }

  test("is a dry run by default, even on an armed deployment", async () => {
    const { t, basketball, nba, nhl } = await world();
    arm();

    const out = await t.mutation(run, { part: "splitSeason", leagueIds: [nba, nhl] });

    expect(out).toMatchObject({ armed: false, changed: 2, part: "splitSeason" });
    expect(out.message).toMatch(/^Dry run/);
    expect(out.rows[0]).toEqual({
      leagueId: nba,
      name: "National Basketball Association",
      sportId: basketball,
      sport: "Basketball",
      level: "major",
      splitSeason: false,
      changes: true,
    });
    expect((await leagueRow(t, nba))!.splitSeason).toBeUndefined();
    expect((await leagueRow(t, nhl))!.splitSeason).toBeUndefined();
  });

  test("refuses to write on an unarmed deployment", async () => {
    const { t, nba } = await world();

    const out = await t.mutation(run, {
      part: "splitSeason",
      leagueIds: [nba],
      confirm: "BACKFILL",
    });

    expect(out.armed).toBe(false);
    expect(out.message).toMatch(/not armed/);
    expect(out.changed).toBe(1);
    expect((await leagueRow(t, nba))!.splitSeason).toBeUndefined();
  });

  test("armed, sets splitSeason on the rows named and no others; a rerun changes nothing", async () => {
    const { t, basketball, nba, nhl } = await world();
    const wnba = await insertRawLeague(t, basketball, "Women's National Basketball Association");
    arm();
    const args = { part: "splitSeason" as const, leagueIds: [nba, nhl, nba], confirm: "BACKFILL" };

    const first = await t.mutation(run, args);

    expect(first).toMatchObject({ armed: true, changed: 2 });
    expect(first.rows).toHaveLength(2);
    expect(await leagueRow(t, nba)).toMatchObject({ splitSeason: true, level: "major" });
    expect(await leagueRow(t, nhl)).toMatchObject({ splitSeason: true });
    expect((await leagueRow(t, wnba))!.splitSeason).toBeUndefined();
    // The strict returns validator accepts the new field.
    const listed = await t.withIdentity(ADMIN).query(api.leagues.list, { sportId: basketball });
    expect(listed.find((row) => row._id === nba)!.splitSeason).toBe(true);

    const after = await leagueRow(t, nba);
    const again = await t.mutation(run, args);
    expect(again).toMatchObject({ armed: true, changed: 0, message: "Nothing to change." });
    expect(await leagueRow(t, nba)).toEqual(after);
  });

  test("armed, sets the level of the rows named to highSchool and leaves splitSeason alone", async () => {
    const { t, basketball, nba } = await world();
    const prep = await insertRawLeague(t, basketball, "High School", "other");
    const wasMinor = await insertRawLeague(t, basketball, "Prep League", "minor", {
      minorLeagueClasses: [{ class: "aaa", fromYear: 1990 }],
    });
    arm();
    const args = {
      part: "highSchool" as const,
      leagueIds: [prep, wasMinor],
      confirm: "BACKFILL",
    };

    const out = await t.mutation(run, args);

    expect(out).toMatchObject({ armed: true, changed: 2 });
    expect(out.rows.map((r) => r.level)).toEqual(["other", "minor"]);
    expect(await leagueRow(t, prep)).toMatchObject({ level: "highSchool" });
    expect((await leagueRow(t, prep))!.splitSeason).toBeUndefined();
    // As `saveLeagueFields`: classes go when the level moves off "minor".
    expect((await leagueRow(t, wasMinor))!.minorLeagueClasses).toBeUndefined();
    expect((await leagueRow(t, nba))!.level).toBe("major");
    expect((await t.mutation(run, args)).changed).toBe(0);
  });

  test('"value": false takes splitSeason off, dry first; a rerun changes nothing', async () => {
    const { t, nba, nhl } = await world();
    await t.run((ctx) => ctx.db.patch(nba, { splitSeason: true }));
    arm();
    const args = { part: "splitSeason" as const, leagueIds: [nba, nhl], value: false };

    const dry = await t.mutation(run, args);

    // Only the row that has the flag would change.
    expect(dry).toMatchObject({ armed: false, changed: 1 });
    expect(dry.rows.map((r) => r.changes)).toEqual([true, false]);
    expect((await leagueRow(t, nba))!.splitSeason).toBe(true);

    const out = await t.mutation(run, { ...args, confirm: "BACKFILL" });

    expect(out).toMatchObject({ armed: true, changed: 1 });
    expect(out.rows[0].splitSeason).toBe(true);
    expect((await leagueRow(t, nba))!.splitSeason).toBeUndefined();
    expect((await leagueRow(t, nhl))!.splitSeason).toBeUndefined();
    expect((await t.mutation(run, { ...args, confirm: "BACKFILL" })).changed).toBe(0);
  });

  test("refuses to make a major league a high school league, naming it and writing nothing", async () => {
    const { t, basketball, nba } = await world();
    const prep = await insertRawLeague(t, basketball, "High School", "other");
    const args = { part: "highSchool" as const, leagueIds: [prep, nba] };
    const refusal = /"National Basketball Association" .* is a major league/;

    // A dry run refuses too.
    await expect(t.mutation(run, args)).rejects.toThrow(refusal);
    arm();
    await expect(t.mutation(run, { ...args, confirm: "BACKFILL" })).rejects.toThrow(refusal);

    expect((await leagueRow(t, prep))!.level).toBe("other");
    expect((await leagueRow(t, nba))!.level).toBe("major");
  });

  test('refuses "value" on the highSchool part, writing nothing', async () => {
    const { t, basketball } = await world();
    const prep = await insertRawLeague(t, basketball, "High School", "other");
    arm();

    for (const value of [true, false]) {
      await expect(
        t.mutation(run, { part: "highSchool", leagueIds: [prep], value, confirm: "BACKFILL" }),
      ).rejects.toThrow(/"value" belongs to part "splitSeason"/);
    }

    expect((await leagueRow(t, prep))!.level).toBe("other");
  });

  test("refuses an id with no league, writing nothing", async () => {
    const { t, nba, nhl } = await world();
    await t.run((ctx) => ctx.db.delete(nhl));
    arm();

    await expect(
      t.mutation(run, { part: "splitSeason", leagueIds: [nba, nhl], confirm: "BACKFILL" }),
    ).rejects.toThrow(/No league has the id/);
    expect((await leagueRow(t, nba))!.splitSeason).toBeUndefined();
  });
});

describe("NEO-1099: backfillLeagueSeasonAndLevel:listSportSets", () => {
  const list = internal.backfillLeagueSeasonAndLevel.listSportSets;

  async function seedRow(
    t: ReturnType<typeof convexTest>,
    level: "year" | "manufacturer" | "setName",
    value: string,
    parentId: Id<"selectorOptions">,
    leagueIds?: Array<Id<"leagues">>,
  ) {
    return t.run((ctx) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        parentId,
        platformData: {},
        children: [],
        ...(leagueIds ? { leagueIds } : {}),
        lastUpdated: 1_700_000_000_000,
      }),
    );
  }

  async function world() {
    const t = convexTest(schema, modules);
    const basketball = await seedDefaultSport(t, "Basketball");
    const hockey = await seedDefaultSport(t, "Hockey");
    const baseball = await seedDefaultSport(t, "Baseball");
    const nba = await insertRawLeague(t, basketball, "National Basketball Association");
    await t.run((ctx) => ctx.db.patch(nba, { splitSeason: true }));
    const brandUnder = async (sportId: Id<"selectorOptions">, brand: string) => {
      const year = await seedRow(t, "year", "2026", sportId);
      return seedRow(t, "manufacturer", brand, year);
    };
    const bkBrand = await brandUnder(basketball, "Topps");
    const hkBrand = await brandUnder(hockey, "Upper Deck");
    const bbBrand = await brandUnder(baseball, "Topps");
    await seedRow(t, "setName", "Flagship", bkBrand, [nba]);
    await seedRow(t, "setName", "Heritage", bbBrand);
    await seedRow(t, "setName", "Series 1", hkBrand);
    return { t, basketball, hockey, baseball, nba, bkBrand };
  }

  test("lists the sets of the sports asked for, with their effective leagues", async () => {
    const { t, basketball, hockey, nba } = await world();

    const out = await t.query(list, { sportIds: [basketball, hockey] });

    expect(out.isDone).toBe(true);
    expect(out.sets.map(({ setId: _setId, ...rest }) => rest)).toEqual([
      {
        sport: "Basketball",
        year: "2026",
        brand: "Topps",
        set: "Flagship",
        leagues: [
          {
            leagueId: nba,
            name: "National Basketball Association",
            level: "major",
            splitSeason: true,
          },
        ],
      },
      { sport: "Hockey", year: "2026", brand: "Upper Deck", set: "Series 1", leagues: [] },
    ]);
  });

  test("pages through every set", async () => {
    const { t, basketball, hockey } = await world();
    const seen: string[] = [];
    let cursor: string | undefined;
    let calls = 0;
    for (;;) {
      const out: { sets: Array<{ set: string }>; isDone: boolean; continueCursor: string } =
        await t.query(list, {
          sportIds: [basketball, hockey],
          pageSize: 1,
          ...(cursor ? { cursor } : {}),
        });
      seen.push(...out.sets.map((s) => s.set));
      calls += 1;
      if (out.isDone) break;
      cursor = out.continueCursor;
      expect(calls).toBeLessThan(10);
    }
    expect(seen).toEqual(["Flagship", "Series 1"]);
    expect(calls).toBeGreaterThanOrEqual(3);
  });

  test("refuses a row that is not a sport", async () => {
    const { t, bkBrand } = await world();
    await expect(t.query(list, { sportIds: [bkBrand] })).rejects.toThrow(/not a sport row/);
  });
});
