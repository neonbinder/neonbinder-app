/**
 * NEO-956 - the soccer night's spec fixtures. `seedMyTestFootballSuggestion`
 * plants the row the soccer night would store (`syncSource: "espnSoccer"`) and
 * `seedMyTestFootballLinks` gives a hand-made player an ESPN soccer id and a
 * hand-made team an ESPN soccer team id, optionally with the stint and the
 * club's year Remove Sync Links takes back. The refusals shared by every source
 * (no secret, not an admin) are pinned in `publicFunctionAuthGuards.test.ts`.
 * Ids are synthetic: 9000000 or more.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { normalizePlayerName } from "./players";
import { normalizeTeamName } from "./teams";
import { linkPlayerSourceId } from "./lib/playerSourceIds";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };
type T = ReturnType<typeof convexTest>;

beforeEach(() => {
  process.env.TESTING_RESET_SECRET = "test-enabled";
});
afterEach(() => {
  delete process.env.TESTING_RESET_SECRET;
});

async function world() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Soccer",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const team = (location: string, name: string) =>
      ctx.db.insert("teams", {
        name,
        location,
        nameNormalized: normalizeTeamName(`${location} ${name}`),
        sportId,
        lastUpdated: 1_700_000_000_000,
      });
    const playerId = await ctx.db.insert("players", {
      name: "Quill Ferrent",
      nameNormalized: normalizePlayerName("Quill Ferrent"),
      sportId,
      lastUpdated: 1_700_000_000_000,
    });
    return { sportId, playerId, herons: await team("Fixture", "Herons"), wrens: await team("Prairie", "Wrens") };
  });
  return { t, admin: t.withIdentity(ADMIN), ...ids };
}

const rowsOf = (t: T) => t.run((ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const statesOf = (t: T) => t.run((ctx) => ctx.db.query("soccerSyncState").collect());

describe("testing: the soccer suggestion seeds (NEO-956)", () => {
  const base = { targetName: "Quill Ferrent", season: 2026, syncSource: "espnSoccer" } as const;

  test.each(["espnSoccerAthleteId", "espnWomensSoccerAthleteId"] as const)(
    "a roster question is keyed by a fixture %s",
    async (slot) => {
      const w = await world();
      await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        ...base,
        kind: "playerIdentity",
        [slot]: "9000101",
        sourceName: "Quill Ferrent",
        rosterTeamName: "Fixture Herons",
      });
      expect(await rowsOf(w.t)).toMatchObject([
        {
          kind: "playerIdentity",
          targetId: w.playerId,
          syncSource: "espnSoccer",
          season: 2026,
          sourceId: { slot, value: "9000101" },
          rosterTeamId: w.herons,
        },
      ]);
    },
  );

  test("name and birth date questions are ESPN's soccer rows", async () => {
    const w = await world();
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      ...base,
      kind: "playerName",
      sourceName: "Quillan Ferrent",
    });
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      ...base,
      kind: "playerBirthDate",
      sourceBirthDate: "1999-03-14",
    });
    expect((await rowsOf(w.t)).map((r) => r.syncSource)).toEqual(["espnSoccer", "espnSoccer"]);
  });

  test.each([
    ["a real-range id", { espnSoccerAthleteId: "339399" }],
    ["both ids", { espnSoccerAthleteId: "9000101", espnWomensSoccerAthleteId: "9000201" }],
    ["no id", {}],
    ["a manager", { espnSoccerAthleteId: "9000101", source: "manager" as const }],
    ["another source's id", { espnSoccerAthleteId: "9000101", nhlPlayerId: "8990001" }],
  ])("refuses %s and writes nothing", async (_label, extra) => {
    const w = await world();
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        ...base,
        kind: "playerIdentity",
        ...extra,
      }),
    ).rejects.toThrow(/fixture/);
    expect(await rowsOf(w.t)).toEqual([]);
  });

  test("a soccer id without the soccer source is refused", async () => {
    const w = await world();
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        targetName: "Quill Ferrent",
        season: 2026,
        kind: "playerIdentity",
        espnSoccerAthleteId: "9000101",
      }),
    ).rejects.toThrow(/syncSource espnSoccer/);
  });
});

describe("testing: the soccer link seeds (NEO-956)", () => {
  test("two calls plant two clubs on two years, which Remove Sync Links then takes back", async () => {
    const w = await world();
    const player = { name: "Quill Ferrent", espnSoccerAthleteId: "9000101" };
    await w.admin.mutation(api.testing.seedMyTestFootballLinks, {
      player,
      team: { name: "Fixture Herons", espnSoccerTeamId: "9000001" },
      soccer: { season: 2027 },
    });
    const second = {
      player,
      team: { name: "Prairie Wrens", espnSoccerTeamId: "9000002" },
      soccer: { season: 2026 },
    };
    await w.admin.mutation(api.testing.seedMyTestFootballLinks, second);
    await w.admin.mutation(api.testing.seedMyTestFootballLinks, second);

    const [state, ...rest] = await statesOf(w.t);
    expect(rest).toEqual([]);
    expect(state.pass).toBe("mensClubs");
    expect(state.leagueSeasons).toEqual([
      { league: "nb.fixture", season: 2027, clubs: ["9000001"] },
      { league: "nb.fixture", season: 2026, clubs: ["9000002"] },
    ]);
    const preview = await w.admin.query(api.mlbSyncSuggestions.removeSyncLinksPreview, {
      playerId: w.playerId,
    });
    expect(preview?.stints.map((s) => s.fromYear).sort()).toEqual([2026, 2027]);
  });

  test("a women's id records the club on the women's pass, and leaves another league's entry", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      await ctx.db.insert("soccerSyncState", {
        pass: "womensClubs",
        leagueSeasons: [{ league: "usa.nwsl", season: 2026, clubs: ["123"] }],
      });
    });
    await w.admin.mutation(api.testing.seedMyTestFootballLinks, {
      player: { name: "Quill Ferrent", espnWomensSoccerAthleteId: "9000201" },
      team: { name: "Fixture Herons", espnSoccerTeamId: "9000001" },
      soccer: { season: 2027 },
    });
    const [state] = await statesOf(w.t);
    expect(state.leagueSeasons).toEqual([
      { league: "usa.nwsl", season: 2026, clubs: ["123"] },
      { league: "nb.fixture", season: 2027, clubs: ["9000001"] },
    ]);
  });

  test.each([
    ["a real-range player id", { player: { name: "Quill Ferrent", espnSoccerAthleteId: "339399" } }],
    ["a real-range team id", { team: { name: "Fixture Herons", espnSoccerTeamId: "134194" } }],
    ["a year with no team id", { player: { name: "Quill Ferrent", espnSoccerAthleteId: "9000101" }, soccer: { season: 2026 } }],
  ])("refuses %s and writes nothing", async (_label, args) => {
    const w = await world();
    await expect(w.admin.mutation(api.testing.seedMyTestFootballLinks, args)).rejects.toThrow(/fixture/);
    expect(await statesOf(w.t)).toEqual([]);
    expect(await w.t.run((ctx) => ctx.db.query("playerSourceIds").collect())).toEqual([]);
  });

  test("never writes to a player holding a real soccer id", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.playerId, "espnSoccerAthleteId", "339399");
    });
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        player: { name: "Quill Ferrent", espnSoccerAthleteId: "9000101" },
      }),
    ).rejects.toThrow(/real football id/);
  });
});
