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
