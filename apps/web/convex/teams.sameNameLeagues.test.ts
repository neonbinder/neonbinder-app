/**
 * NEO-991 — what the server tells a client about two teams of one name in two
 * leagues: the league on an alias holder that only its league lets past, the
 * alias look-ahead's picked league, and the league on team-fill names that
 * would otherwise read the same.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { normalizeTeamName } from "./teams";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_same_name_leagues", role: "admin" };

async function world() {
  const t = convexTest(schema, modules);
  const asAdmin = t.withIdentity(ADMIN);
  const seeded = await t.run(async (ctx) => {
    const sport = (value: string) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value,
        platformData: {},
        children: [],
        lastUpdated: 0,
      });
    const sportId = await sport("Soccer");
    const otherSportId = await sport("Baseball");
    const league = (name: string, abbreviation: string, of: Id<"selectorOptions">) =>
      ctx.db.insert("leagues", {
        name,
        abbreviation,
        nameNormalized: name.toLowerCase(),
        sportId: of,
        level: "major",
        lastUpdated: 0,
      });
    return {
      sportId,
      men: await league("La Liga", "LaLiga", sportId),
      women: await league("Liga F", "LigaF", sportId),
      elsewhere: await league("Major League Baseball", "MLB", otherSportId),
    };
  });
  /** A team made the way the New Team dialog makes one, side rows and all. */
  const team = async (
    args: Omit<Parameters<typeof asAdmin.mutation<typeof api.teams.findOrCreate>>[1], "sportId">,
  ) => {
    const id = await asAdmin.mutation(api.teams.findOrCreate, { sportId: seeded.sportId, ...args });
    await drainScheduled(t);
    return id;
  };
  return { t, asAdmin, team, ...seeded };
}

describe("teams.findOrCreate: an alias holder in another league", () => {
  test("is named with its league when its years would otherwise clash", async () => {
    const w = await world();
    const holder = await w.team({ name: "FC Barcelona", leagueId: w.men, aliases: ["Barcelona"] });

    await expect(
      w.asAdmin.mutation(api.teams.findOrCreate, {
        name: "Barcelona",
        sportId: w.sportId,
        leagueId: w.women,
      }),
    ).rejects.toMatchObject({
      data: { code: "TEAM_NAME_IS_ALIAS", holders: [{ id: holder, league: "LaLiga" }] },
    });
  });

  test("is not when the years already clear it", async () => {
    const w = await world();
    await w.team({
      name: "FC Barcelona",
      leagueId: w.men,
      aliases: ["Barcelona"],
      yearsActive: { from: 1900, to: 1950 },
    });

    const error = await w.asAdmin
      .mutation(api.teams.findOrCreate, {
        name: "Barcelona",
        sportId: w.sportId,
        leagueId: w.women,
        yearsActive: { from: 1988 },
      })
      .then(
        () => null,
        (err: { data?: { code?: string; holders?: object[] } }) => err.data ?? null,
      );
    expect(error?.code).toBe("TEAM_NAME_IS_ALIAS");
    expect(error?.holders?.[0]).not.toHaveProperty("league");
  });
});

describe("teams.nameHeldAsAliasBy: the league picked on the form", () => {
  test("a holder in a different league does not block", async () => {
    const w = await world();
    const holder = await w.team({ name: "FC Barcelona", leagueId: w.men, aliases: ["Barcelona"] });
    const held = async (leagueId?: Id<"leagues">) =>
      (
        await w.asAdmin.query(api.teams.nameHeldAsAliasBy, {
          sportId: w.sportId,
          name: "Barcelona",
          ...(leagueId ? { leagueId } : {}),
        })
      ).map((row) => row.id);

    expect(await held(w.women)).toEqual([]);
    expect(await held(w.men)).toEqual([holder]);
    // None picked, or a league this sport does not hold: every holder counts.
    expect(await held()).toEqual([holder]);
    expect(await held(w.elsewhere)).toEqual([holder]);
  });
});

describe("tidyWorklist.worklistTeamEvidence: team names", () => {
  test("carry the league only where two would read the same", async () => {
    const w = await world();
    const men = await w.team({ name: "Arsenal", leagueId: w.men });
    const women = await w.team({ name: "Arsenal", leagueId: w.women, newEra: true });
    const other = await w.team({ name: "Chelsea", leagueId: w.men });
    const { leafId, playerId } = await w.t.run(async (ctx) => ({
      leafId: await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        parentId: w.sportId,
        platformData: {},
        children: [],
        lastUpdated: 0,
      }),
      playerId: await ctx.db.insert("players", {
        name: "Alex Smith",
        nameNormalized: "alex smith",
        sportId: w.sportId,
        lastUpdated: 0,
      }),
    }));

    const [{ evidence }] = await w.t.query(internal.tidyWorklist.worklistTeamEvidence, {
      items: [
        {
          key: "k",
          leafId,
          playerIds: [playerId],
          batchSets: [[men, women, other]],
          held: null,
          sportId: w.sportId,
        },
      ],
    });

    const names = ["Arsenal · LaLiga", "Arsenal · LigaF", "Chelsea"];
    expect(evidence.options.map((o: { name: string }) => o.name)).toEqual(names);
    expect(evidence.suggestion.map((s: { name: string }) => s.name)).toEqual(names);
  });
});

describe("teams.saveTeamFields: a league move re-checks the aliases", () => {
  const move = async (
    w: Awaited<ReturnType<typeof world>>,
    id: Id<"teams">,
    leagueId: Id<"leagues"> | null,
  ) => {
    await w.asAdmin.mutation(api.teams.saveTeamFields, { id, leagueId });
    await drainScheduled(w.t);
  };
  const leagueOf = (w: Awaited<ReturnType<typeof world>>, id: Id<"teams">) =>
    w.t.run(async (ctx) => (await ctx.db.get(id))?.leagueId);

  test("refuses a team whose alias is another team's name in the league it moves to", async () => {
    const w = await world();
    await w.team({ name: "FC Barcelona", leagueId: w.women });
    const femeni = await w.team({ name: "Femeni", leagueId: w.men, aliases: ["FC Barcelona"] });

    for (const to of [w.women, null]) {
      await expect(move(w, femeni, to)).rejects.toThrow(
        'The alias "FC Barcelona" is another team\'s name',
      );
    }
    expect(await leagueOf(w, femeni)).toBe(w.men);
  });

  test("refuses a team whose name is another team's alias in the league it moves to", async () => {
    const w = await world();
    const femeni = await w.team({ name: "Femeni", leagueId: w.men });
    await w.team({ name: "FC Barcelona", leagueId: w.women, aliases: ["Femeni"] });

    for (const to of [w.women, null]) {
      await expect(move(w, femeni, to)).rejects.toThrow("already answers to this name as an alias");
    }
    expect(await leagueOf(w, femeni)).toBe(w.men);
  });

  test("allows a move to a league where neither check clashes", async () => {
    const w = await world();
    await w.team({ name: "FC Barcelona", leagueId: w.women });
    const femeni = await w.team({ name: "Femeni", leagueId: w.men, aliases: ["FC Barcelona"] });
    const third = await w.t.run(async (ctx) =>
      ctx.db.insert("leagues", {
        name: "Segunda",
        nameNormalized: "segunda",
        sportId: w.sportId,
        level: "minor",
        lastUpdated: 0,
      }),
    );

    await move(w, femeni, third);

    expect(await leagueOf(w, femeni)).toBe(third);
  });

  test("leaves a pair that already exists alone while the league stays", async () => {
    const w = await world();
    // Written around the refusals, as a row older than the rule would be.
    const femeni = await w.t.run(async (ctx) => {
      const row = (name: string, aliases?: string[]) =>
        ctx.db.insert("teams", {
          name,
          nameNormalized: normalizeTeamName(name),
          sportId: w.sportId,
          leagueId: w.men,
          ...(aliases ? { aliases } : {}),
          lastUpdated: 0,
        });
      await row("FC Barcelona");
      // A second row of the same name in the same league.
      await row("Femeni");
      const id = await row("Femeni", ["FC Barcelona"]);
      await ctx.db.insert("teamAliases", {
        teamId: id,
        sportId: w.sportId,
        aliasNormalized: normalizeTeamName("FC Barcelona"),
      });
      return id;
    });

    await move(w, femeni, w.men);

    expect(await leagueOf(w, femeni)).toBe(w.men);
  });
});
