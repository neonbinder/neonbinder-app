/**
 * NEO-771 — the football spec fixtures: `testing.seedMyTestFootballSuggestion`
 * plants the row the nightly nflverse sync would store, and
 * `testing.seedMyTestFootballStintLabel` sets or removes the football sport
 * row's managing-stint label, and `testing.seedMyTestFootballLinks` gives a
 * hand-made player fixture football links and a hand-made team a fixture team
 * code. The refusals (no secret, not an admin) are
 * pinned in `publicFunctionAuthGuards.test.ts`; these are the success paths
 * and the fixture's own range checks. Ids are synthetic (`00-009…`).
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { normalizePlayerName } from "./players";
import { normalizeTeamName } from "./teams";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };
const S = 2026;
type T = ReturnType<typeof convexTest>;

beforeEach(() => {
  process.env.TESTING_RESET_SECRET = "test-enabled";
});
afterEach(() => {
  delete process.env.TESTING_RESET_SECRET;
});

const seedSport = (t: T, value: string, sportConfig?: object) =>
  t.run((ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value,
      platformData: {},
      children: [],
      ...(sportConfig ? { sportConfig } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );

const seedTeam = (t: T, sportId: Id<"selectorOptions">, location: string, name: string) =>
  t.run((ctx) =>
    ctx.db.insert("teams", {
      name,
      location,
      nameNormalized: normalizeTeamName(`${location} ${name}`),
      sportId,
      lastUpdated: 1_700_000_000_000,
    }),
  );

const seedPlayer = (
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  teamYears?: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number }>,
) =>
  t.run((ctx) =>
    ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(teamYears ? { teamYears } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );

const rowsOf = (t: T) => t.run((ctx) => ctx.db.query("mlbSyncSuggestions").collect());

async function world() {
  const t = convexTest(schema, modules);
  const sportId = await seedSport(t, "Football");
  const teamId = await seedTeam(t, sportId, "Akron", "Gridders");
  const playerId = await seedPlayer(t, sportId, "Quill Ferrent", [{ teamId, fromYear: S, toYear: S }]);
  const otherId = await seedPlayer(t, sportId, "Quill Ferrant");
  return { t, sportId, teamId, playerId, otherId, admin: t.withIdentity(ADMIN) };
}

describe("testing.seedMyTestFootballSuggestion", () => {
  const base = { targetName: "Quill Ferrent", season: S } as const;

  test("plants a name question on the named player, as nflverse's", async () => {
    const w = await world();
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      ...base,
      kind: "playerName",
      sourceName: "Quill Ferrant",
    });
    const rows = await rowsOf(w.t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "playerName",
      targetId: w.playerId,
      season: S,
      syncSource: "nflverse",
      mlbName: "Quill Ferrant",
    });
  });

  test("plants a birth-date question carrying nflverse's date", async () => {
    const w = await world();
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      ...base,
      kind: "playerBirthDate",
      sourceBirthDate: "1991-03-04",
    });
    const rows = await rowsOf(w.t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "playerBirthDate",
      targetId: w.playerId,
      syncSource: "nflverse",
      mlbBirthDate: "1991-03-04",
    });
  });

  test("plants a roster person's identity question keyed by his fixture gsis id", async () => {
    const w = await world();
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      ...base,
      kind: "playerIdentity",
      gsisId: "00-0090009",
      sourceName: "Quill Ferrent",
      otherPlayerNames: ["Quill Ferrant"],
      rosterTeamName: "Akron Gridders",
    });
    const rows = await rowsOf(w.t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "playerIdentity",
      targetId: w.playerId,
      syncSource: "nflverse",
      reason: "nameTie",
      sourceId: { slot: "gsisId", value: "00-0090009" },
      otherPlayerIds: [w.otherId],
      rosterTeamId: w.teamId,
    });
    expect(rows[0]).not.toHaveProperty("mlbamId");
  });

  test("plants a head coach's identity question keyed by his coach string, with the weeks he led", async () => {
    const w = await world();
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      ...base,
      kind: "playerIdentity",
      coach: "Quill Ferrent",
      sourceName: "Quill Ferrent",
      rosterTeamName: "Akron Gridders",
      source: "manager",
      weeks: { first: 1, last: 9 },
    });
    const rows = await rowsOf(w.t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "playerIdentity",
      syncSource: "nflverse",
      sourceId: { slot: "nflverseCoach", value: "Quill Ferrent" },
      source: "manager",
      weeks: { first: 1, last: 9 },
      rosterTeamId: w.teamId,
    });
  });

  test("refuses a gsis id outside the 00-009 fixture range, and plants nothing", async () => {
    const w = await world();
    for (const gsisId of ["00-0033873", "00-0080009", "not-a-gsis", "00-009"]) {
      await expect(
        w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
          ...base,
          kind: "playerIdentity",
          gsisId,
          sourceName: "Quill Ferrent",
        }),
      ).rejects.toThrow(/00-009 range/);
    }
    expect(await rowsOf(w.t)).toEqual([]);
  });

  test("refuses a coach that is not a coach key, and plants nothing", async () => {
    const w = await world();
    for (const coach of [" Quill Ferrent", "Quill\nFerrent", "", "x".repeat(121)]) {
      await expect(
        w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
          ...base,
          kind: "playerIdentity",
          coach,
          sourceName: "Quill Ferrent",
        }),
      ).rejects.toThrow(/not a coach key/);
    }
    expect(await rowsOf(w.t)).toEqual([]);
  });

  test("the overlap kind writes the head-coach stint beside the playing one, once, then the question", async () => {
    const w = await world();
    const args = { ...base, kind: "managerPlayingOverlap" as const, rosterTeamName: "Akron Gridders" };
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, args);
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, args);
    const player = await w.t.run((ctx) => ctx.db.get(w.playerId));
    expect(player?.teamYears).toEqual([
      { teamId: w.teamId, fromYear: S, toYear: S },
      { teamId: w.teamId, fromYear: S, toYear: S, role: "manager" },
    ]);
    const rows = await rowsOf(w.t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "managerPlayingOverlap",
      targetId: w.playerId,
      syncSource: "nflverse",
      teamId: w.teamId,
      playingStints: [{ fromYear: S }],
    });
  });
});

describe("testing.seedMyTestFootballStintLabel", () => {
  const footballRow = (t: T, id: Id<"selectorOptions">) => t.run((ctx) => ctx.db.get(id));

  test("sets the label on the football row only, and a repeat writes nothing", async () => {
    const t = convexTest(schema, modules);
    const baseball = await seedSport(t, "Baseball");
    const football = await seedSport(t, "Football", { skuCode: "FB" });
    const admin = t.withIdentity(ADMIN);

    await admin.mutation(api.testing.seedMyTestFootballStintLabel, { label: "  Head coach " });
    expect((await footballRow(t, football))?.sportConfig).toEqual({ skuCode: "FB", managingStintLabel: "Head coach" });
    expect((await footballRow(t, baseball))?.sportConfig).toBeUndefined();

    // A marker the repeat would overwrite if it wrote.
    await t.run((ctx) => ctx.db.patch(football, { lastUpdated: 1 }));
    await admin.mutation(api.testing.seedMyTestFootballStintLabel, { label: "Head coach" });
    expect((await footballRow(t, football))?.lastUpdated).toBe(1);
  });

  test("an empty label removes the key and keeps the rest of the config", async () => {
    const t = convexTest(schema, modules);
    const football = await seedSport(t, "Football", { skuCode: "FB", managingStintLabel: "Head coach" });
    const admin = t.withIdentity(ADMIN);

    await admin.mutation(api.testing.seedMyTestFootballStintLabel, { label: "   " });
    const row = await footballRow(t, football);
    expect(row?.sportConfig).toEqual({ skuCode: "FB" });
    expect(row?.sportConfig).not.toHaveProperty("managingStintLabel");
  });
});

describe("testing.seedMyTestFootballLinks", () => {
  const linksOf = (t: T) =>
    t.run(async (ctx) =>
      (await ctx.db.query("playerSourceIds").collect())
        .map(({ playerId, slot, value }) => ({ playerId, slot, value }))
        .sort((a, b) => a.slot.localeCompare(b.slot)),
    );
  const codeOf = (t: T, id: Id<"teams">) => t.run(async (ctx) => (await ctx.db.get(id))?.externalIds?.nflverseTeam ?? null);

  test("links the named player's fixture ids and the named team's fixture code; a repeat replaces a fixture id", async () => {
    const w = await world();
    await w.admin.mutation(api.testing.seedMyTestFootballLinks, {
      player: { name: "Quill Ferrent", gsisId: "00-0090009", espnAthleteId: "9000001" },
      team: { name: "Akron Gridders", nflverseTeam: "ZZA" },
    });
    expect(await linksOf(w.t)).toEqual([
      { playerId: w.playerId, slot: "espnAthleteId", value: "9000001" },
      { playerId: w.playerId, slot: "gsisId", value: "00-0090009" },
    ]);
    expect(await codeOf(w.t, w.teamId)).toBe("ZZA");

    await w.admin.mutation(api.testing.seedMyTestFootballLinks, {
      player: { name: "Quill Ferrent", gsisId: "00-0090010" },
      team: { name: "Akron Gridders", nflverseTeam: "ZZB" },
    });
    expect(await linksOf(w.t)).toEqual([
      { playerId: w.playerId, slot: "espnAthleteId", value: "9000001" },
      { playerId: w.playerId, slot: "gsisId", value: "00-0090010" },
    ]);
    expect(await codeOf(w.t, w.teamId)).toBe("ZZB");
  });

  test("refuses a value outside the fixture ranges, and writes nothing", async () => {
    const w = await world();
    const cases = [
      [{ player: { name: "Quill Ferrent", gsisId: "00-0033873" } }, /00-009 range/],
      [{ player: { name: "Quill Ferrent", espnAthleteId: "8999999" } }, /9000000 or higher/],
      [{ player: { name: "Quill Ferrent", espnAthleteId: "09000001" } }, /9000000 or higher/],
      [{ team: { name: "Akron Gridders", nflverseTeam: "CHI" } }, /starting ZZ/],
      [{ team: { name: "Akron Gridders", nflverseTeam: "ZZZZZ" } }, /starting ZZ/],
      [{ player: { name: "Quill Ferrent" } }, /gsis id or an ESPN id/],
      [{}, /a player or a team/],
    ] as const;
    for (const [args, message] of cases) {
      await expect(w.admin.mutation(api.testing.seedMyTestFootballLinks, args)).rejects.toThrow(message);
    }
    expect(await linksOf(w.t)).toEqual([]);
    expect(await codeOf(w.t, w.teamId)).toBeNull();
  });

  test("never writes to a row holding a real id", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      await ctx.db.insert("playerSourceIds", { playerId: w.otherId, slot: "gsisId", value: "00-0033873" });
      await ctx.db.patch(w.teamId, { externalIds: { nflverseTeam: "CHI" } });
    });
    const before = await linksOf(w.t);
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        player: { name: "Quill Ferrant", espnAthleteId: "9000001" },
      }),
    ).rejects.toThrow(/real football id/);
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        team: { name: "Akron Gridders", nflverseTeam: "ZZA" },
      }),
    ).rejects.toThrow(/real source id/);
    expect(await linksOf(w.t)).toEqual(before);
    expect(await codeOf(w.t, w.teamId)).toBe("CHI");
  });

  test("never takes a fixture id another row holds, and a refused half writes neither half", async () => {
    const w = await world();
    const otherTeam = await seedTeam(w.t, w.sportId, "Canton", "Bulldogs");
    await w.t.run(async (ctx) => {
      await ctx.db.insert("playerSourceIds", { playerId: w.playerId, slot: "espnAthleteId", value: "9000005" });
      await ctx.db.patch(otherTeam, { externalIds: { nflverseTeam: "ZZC" } });
    });
    const before = await linksOf(w.t);
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        player: { name: "Quill Ferrant", espnAthleteId: "9000005" },
      }),
    ).rejects.toThrow(/held by another player/);
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        player: { name: "Quill Ferrant", gsisId: "00-0090002" },
        team: { name: "Akron Gridders", nflverseTeam: "ZZC" },
      }),
    ).rejects.toThrow(/held by another team/);
    expect(await linksOf(w.t)).toEqual(before);
    expect(await codeOf(w.t, w.teamId)).toBeNull();
  });
});

/**
 * NEO-834 — the basketball night's seeds. `seedMyTestFootballSuggestion` plants a
 * `hoopr`, `wehoop` or `espnBasketball` row on a hand-made player, and
 * `seedMyTestFootballLinks` gives one an ESPN id in a league's slot, a stint on a
 * team carrying that league's team id, and the league's `lastRun.season`. Every
 * id is in the 9000000-or-more fixture range (real ESPN athlete and coach ids
 * stop near 5.5 million, team ids near 132052). Invented people only.
 */
describe("testing: the basketball seeds", () => {
  async function basketballWorld() {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t, "Basketball");
    const teamId = await seedTeam(t, sportId, "Lakeside", "Herons");
    const otherTeamId = await seedTeam(t, sportId, "Harbor", "Gulls");
    const playerId = await seedPlayer(t, sportId, "Quill Ferrent");
    const otherId = await seedPlayer(t, sportId, "Quill Ferrant");
    return { t, sportId, teamId, otherTeamId, playerId, otherId, admin: t.withIdentity(ADMIN) };
  }
  const base = { targetName: "Quill Ferrent", season: S } as const;

  describe("seedMyTestFootballSuggestion", () => {
    test("hoopr: a playerIdentity question keyed by the NBA athlete slot", async () => {
      const w = await basketballWorld();
      await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        ...base,
        kind: "playerIdentity",
        syncSource: "hoopr",
        espnNbaAthleteId: "9000011",
        sourceName: "Quill Ferrent",
        otherPlayerNames: ["Quill Ferrant"],
        rosterTeamName: "Lakeside Herons",
      });
      const rows = await rowsOf(w.t);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        kind: "playerIdentity",
        targetId: w.playerId,
        syncSource: "hoopr",
        sourceId: { slot: "espnNbaAthleteId", value: "9000011" },
        otherPlayerIds: [w.otherId],
        rosterTeamId: w.teamId,
      });
    });

    test("wehoop: a playerName question, and an identity question keyed by the WNBA athlete slot", async () => {
      const w = await basketballWorld();
      await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        ...base,
        kind: "playerName",
        syncSource: "wehoop",
        sourceName: "Quill Ferrant",
      });
      await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        ...base,
        kind: "playerIdentity",
        syncSource: "wehoop",
        espnWnbaAthleteId: "9000012",
        sourceName: "Quill Ferrent",
      });
      const rows = await rowsOf(w.t);
      expect(rows.map((r) => [r.kind, r.syncSource]).sort()).toEqual([
        ["playerIdentity", "wehoop"],
        ["playerName", "wehoop"],
      ]);
      expect(rows.find((r) => r.kind === "playerName")).toMatchObject({ mlbName: "Quill Ferrant" });
      expect(rows.find((r) => r.kind === "playerIdentity")).toMatchObject({
        sourceId: { slot: "espnWnbaAthleteId", value: "9000012" },
      });
    });

    test("espnBasketball: a coach question with the team and the manager source, in either league's slot", async () => {
      const w = await basketballWorld();
      await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        ...base,
        kind: "playerIdentity",
        syncSource: "espnBasketball",
        espnNbaCoachId: "9000013",
        sourceName: "Quill Ferrent",
        rosterTeamName: "Lakeside Herons",
        source: "manager",
      });
      await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        ...base,
        targetName: "Quill Ferrant",
        kind: "playerIdentity",
        syncSource: "espnBasketball",
        espnWnbaCoachId: "9000014",
        sourceName: "Quill Ferrant",
        rosterTeamName: "Harbor Gulls",
        source: "manager",
      });
      const rows = await rowsOf(w.t);
      expect(rows).toHaveLength(2);
      expect(rows.find((r) => r.targetId === w.playerId)).toMatchObject({
        syncSource: "espnBasketball",
        source: "manager",
        sourceId: { slot: "espnNbaCoachId", value: "9000013" },
        rosterTeamId: w.teamId,
      });
      expect(rows.find((r) => r.targetId === w.otherId)).toMatchObject({
        sourceId: { slot: "espnWnbaCoachId", value: "9000014" },
        rosterTeamId: w.otherTeamId,
      });
      expect(rows.every((r) => r.kind === "playerIdentity" && r.weeks === undefined)).toBe(true);
    });

    test("approving the coach question writes the manager stint and links the coach slot", async () => {
      const w = await basketballWorld();
      await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        ...base,
        kind: "playerIdentity",
        syncSource: "espnBasketball",
        espnNbaCoachId: "9000013",
        sourceName: "Quill Ferrent",
        rosterTeamName: "Lakeside Herons",
        source: "manager",
      });
      const [row] = await rowsOf(w.t);
      await w.admin.mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.playerId });
      const player = await w.t.run((ctx) => ctx.db.get(w.playerId));
      expect(player?.teamYears).toEqual([{ teamId: w.teamId, fromYear: S, toYear: S, role: "manager" }]);
      const slots = await w.t.run(async (ctx) =>
        (await ctx.db.query("playerSourceIds").collect()).map((r) => [r.slot, r.value]),
      );
      expect(slots).toEqual([["espnNbaCoachId", "9000013"]]);
      expect(await rowsOf(w.t)).toHaveLength(0);
    });

    test("refuses an id below the fixture range, a real-looking one, and a slot another source owns; plants nothing", async () => {
      const w = await basketballWorld();
      const identity = { ...base, kind: "playerIdentity" } as const;
      const cases = [
        [{ syncSource: "hoopr", espnNbaAthleteId: "8999999" }, /9000000 or higher/],
        [{ syncSource: "wehoop", espnWnbaAthleteId: "09000001" }, /9000000 or higher/],
        [{ syncSource: "espnBasketball", espnNbaCoachId: "132052" }, /9000000 or higher/],
        [{ syncSource: "hoopr", espnWnbaAthleteId: "9000001" }, /hoopr row takes espnNbaAthleteId only/],
        [{ syncSource: "wehoop", espnNbaCoachId: "9000001" }, /wehoop row takes espnWnbaAthleteId only/],
        [{ syncSource: "espnBasketball", espnNbaAthleteId: "9000001" }, /takes espnNbaCoachId or espnWnbaCoachId/],
        [{ espnNbaAthleteId: "9000001" }, /need syncSource hoopr, wehoop or espnBasketball/],
        [{ syncSource: "cfbd", espnNbaCoachId: "9000001" }, /need syncSource hoopr, wehoop or espnBasketball/],
        [{ syncSource: "hoopr" }, /exactly one ESPN basketball id/],
        [{ syncSource: "espnBasketball", espnNbaCoachId: "9000001", espnWnbaCoachId: "9000002" }, /exactly one ESPN basketball id/],
        [{ syncSource: "hoopr", espnNbaAthleteId: "9000001", gsisId: "00-0090009" }, /ESPN id only/],
        [{ syncSource: "espnBasketball", espnNbaCoachId: "9000001", weeks: { first: 1, last: 2 } }, /ESPN id only/],
      ] as const;
      for (const [extra, message] of cases) {
        await expect(
          w.admin.mutation(api.testing.seedMyTestFootballSuggestion, { ...identity, ...extra }),
        ).rejects.toThrow(message);
      }
      expect(await rowsOf(w.t)).toEqual([]);
    });

    test("the overlap kind never writes to a player holding a real ESPN basketball id", async () => {
      const w = await basketballWorld();
      await w.t.run(async (ctx) => {
        await ctx.db.insert("playerSourceIds", { playerId: w.playerId, slot: "espnNbaCoachId", value: "8999999" });
      });
      await expect(
        w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
          ...base,
          kind: "managerPlayingOverlap",
          syncSource: "espnBasketball",
          rosterTeamName: "Lakeside Herons",
        }),
      ).rejects.toThrow(/real ESPN basketball id/);
      expect(await rowsOf(w.t)).toEqual([]);
    });
  });

  describe("seedMyTestFootballLinks", () => {
    const stateOf = (t: T, pass: "nbaRosters" | "wnbaRosters") =>
      t.run((ctx) =>
        ctx.db
          .query("basketballSyncState")
          .withIndex("by_pass", (q) => q.eq("pass", pass))
          .collect(),
      );
    const slotsOf = (t: T) =>
      t.run(async (ctx) =>
        (await ctx.db.query("playerSourceIds").collect())
          .map(({ slot, value }) => [slot, value])
          .sort(),
      );

    test("links a pro slot and a team id, and with `basketball` plants the stint and the league's lastRun.season", async () => {
      const w = await basketballWorld();
      await w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        player: { name: "Quill Ferrent", espnNbaAthleteId: "9000021" },
        team: { name: "Lakeside Herons", espnNbaTeamId: "9000031" },
        basketball: { league: "nba", season: S },
      });
      expect(await slotsOf(w.t)).toEqual([["espnNbaAthleteId", "9000021"]]);
      const team = await w.t.run((ctx) => ctx.db.get(w.teamId));
      expect(team?.externalIds?.espnNbaTeamId).toBe("9000031");
      const player = await w.t.run((ctx) => ctx.db.get(w.playerId));
      expect(player?.teamYears).toEqual([{ teamId: w.teamId, fromYear: S, toYear: S }]);
      const rows = await stateOf(w.t, "nbaRosters");
      expect(rows).toHaveLength(1);
      expect(rows[0].lastRun?.season).toBe(S);
      expect(await stateOf(w.t, "wnbaRosters")).toEqual([]);

      // A repeat adds no second stint and no second state row; a new year moves lastRun.season.
      await w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        player: { name: "Quill Ferrent", espnNbaAthleteId: "9000021" },
        team: { name: "Lakeside Herons", espnNbaTeamId: "9000031" },
        basketball: { league: "nba", season: S },
      });
      expect((await w.t.run((ctx) => ctx.db.get(w.playerId)))?.teamYears).toHaveLength(1);
      await w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        player: { name: "Quill Ferrent", espnNbaAthleteId: "9000021" },
        team: { name: "Lakeside Herons", espnNbaTeamId: "9000031" },
        basketball: { league: "nba", season: S + 1 },
      });
      const after = await stateOf(w.t, "nbaRosters");
      expect(after).toHaveLength(1);
      expect(after[0].lastRun?.season).toBe(S + 1);
    });

    test("the WNBA league uses its own slot, team field and pass", async () => {
      const w = await basketballWorld();
      await w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        player: { name: "Quill Ferrent", espnWnbaAthleteId: "9000022", espnWnbaCoachId: "9000023" },
        team: { name: "Lakeside Herons", espnWnbaTeamId: "9000032" },
        basketball: { league: "wnba", season: S },
      });
      expect(await slotsOf(w.t)).toEqual([
        ["espnWnbaAthleteId", "9000022"],
        ["espnWnbaCoachId", "9000023"],
      ]);
      expect((await w.t.run((ctx) => ctx.db.get(w.teamId)))?.externalIds?.espnWnbaTeamId).toBe("9000032");
      expect((await stateOf(w.t, "wnbaRosters"))[0].lastRun?.season).toBe(S);
      expect(await stateOf(w.t, "nbaRosters")).toEqual([]);
    });

    test("without `basketball` it writes links only: no stint, no state row", async () => {
      const w = await basketballWorld();
      await w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        player: { name: "Quill Ferrent", espnNbaAthleteId: "9000021" },
        team: { name: "Lakeside Herons", espnNbaTeamId: "9000031" },
      });
      expect((await w.t.run((ctx) => ctx.db.get(w.playerId)))?.teamYears).toBeUndefined();
      expect(await stateOf(w.t, "nbaRosters")).toEqual([]);
    });

    test("refuses an id below the fixture range and a stint without both ids in its league; writes nothing", async () => {
      const w = await basketballWorld();
      const cases = [
        [{ player: { name: "Quill Ferrent", espnNbaAthleteId: "8999999" } }, /9000000 or higher/],
        [{ player: { name: "Quill Ferrent", espnWnbaCoachId: "8999999" } }, /9000000 or higher/],
        [{ team: { name: "Lakeside Herons", espnNbaTeamId: "132052" } }, /team id must be 9000000 or higher/],
        [{ team: { name: "Lakeside Herons", espnWnbaTeamId: "09000001" } }, /team id must be 9000000 or higher/],
        [
          {
            player: { name: "Quill Ferrent", espnNbaAthleteId: "9000021" },
            team: { name: "Lakeside Herons", espnWnbaTeamId: "9000032" },
            basketball: { league: "nba", season: S },
          },
          /needs the player's and the team's ESPN id in that league/,
        ],
        [
          {
            player: { name: "Quill Ferrent", espnNbaAthleteId: "9000021" },
            basketball: { league: "nba", season: S },
          },
          /needs the player's and the team's ESPN id in that league/,
        ],
        [
          {
            player: { name: "Quill Ferrent", espnNbaAthleteId: "9000021" },
            team: { name: "Lakeside Herons", espnNbaTeamId: "9000031" },
            basketball: { league: "nba", season: 12 },
          },
          /must be a year/,
        ],
      ] as const;
      for (const [args, message] of cases) {
        await expect(w.admin.mutation(api.testing.seedMyTestFootballLinks, args)).rejects.toThrow(message);
      }
      expect(await slotsOf(w.t)).toEqual([]);
      expect((await w.t.run((ctx) => ctx.db.get(w.teamId)))?.externalIds).toBeUndefined();
      expect(await stateOf(w.t, "nbaRosters")).toEqual([]);
    });

    test("never writes to a row holding a real basketball id", async () => {
      const w = await basketballWorld();
      await w.t.run(async (ctx) => {
        await ctx.db.insert("playerSourceIds", { playerId: w.otherId, slot: "espnNbaAthleteId", value: "8999999" });
        await ctx.db.patch(w.otherTeamId, { externalIds: { espnNbaTeamId: "13" } });
      });
      const before = await slotsOf(w.t);
      await expect(
        w.admin.mutation(api.testing.seedMyTestFootballLinks, {
          player: { name: "Quill Ferrant", espnWnbaAthleteId: "9000026" },
        }),
      ).rejects.toThrow(/real football id/);
      await expect(
        w.admin.mutation(api.testing.seedMyTestFootballLinks, {
          team: { name: "Harbor Gulls", espnWnbaTeamId: "9000036" },
        }),
      ).rejects.toThrow(/real source id/);
      expect(await slotsOf(w.t)).toEqual(before);
      expect((await w.t.run((ctx) => ctx.db.get(w.otherTeamId)))?.externalIds).toEqual({ espnNbaTeamId: "13" });
    });

    test("never takes a fixture id another row holds", async () => {
      const w = await basketballWorld();
      await w.t.run(async (ctx) => {
        await ctx.db.insert("playerSourceIds", { playerId: w.playerId, slot: "espnNbaAthleteId", value: "9000025" });
        await ctx.db.patch(w.teamId, { externalIds: { espnNbaTeamId: "9000035" } });
        await ctx.db.patch(w.otherTeamId, { externalIds: { espnWnbaTeamId: "9000037" } });
      });
      await expect(
        w.admin.mutation(api.testing.seedMyTestFootballLinks, {
          player: { name: "Quill Ferrant", espnNbaAthleteId: "9000025" },
        }),
      ).rejects.toThrow(/held by another player/);
      await expect(
        w.admin.mutation(api.testing.seedMyTestFootballLinks, {
          team: { name: "Harbor Gulls", espnNbaTeamId: "9000035" },
        }),
      ).rejects.toThrow(/held by another team/);
      await expect(
        w.admin.mutation(api.testing.seedMyTestFootballLinks, {
          team: { name: "Lakeside Herons", espnWnbaTeamId: "9000037" },
        }),
      ).rejects.toThrow(/held by another team/);
      expect(await slotsOf(w.t)).toEqual([["espnNbaAthleteId", "9000025"]]);
    });
  });
});

/** NEO-835 - the college basketball night's rows on the same two fixtures. A season is its ending year, S. */
describe("testing: the college basketball seeds", () => {
  async function collegeWorld() {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t, "Basketball");
    const schoolId = await seedTeam(t, sportId, "Lakeside", "Herons");
    const proTeamId = await seedTeam(t, sportId, "Harbor", "Gulls");
    const playerId = await seedPlayer(t, sportId, "Quill Ferrent");
    const otherId = await seedPlayer(t, sportId, "Quill Ferrant");
    return { t, sportId, schoolId, proTeamId, playerId, otherId, admin: t.withIdentity(ADMIN) };
  }
  const base = { targetName: "Quill Ferrent", season: S, sourceName: "Quill Ferrent" } as const;
  const links = (t: T) =>
    t.run(async (ctx) =>
      (await ctx.db.query("playerSourceIds").collect()).map((r) => [r.playerId, r.slot, r.value]),
    );
  const careerOf = async (t: T, id: Id<"players">) => (await t.run((ctx) => ctx.db.get(id)))?.teamYears;

  test.each([
    ["hooprCollege", "espnMcbbAthleteId", { espnNbaAthleteId: "9000041" }],
    ["wehoopCollege", "espnWcbbAthleteId", { espnWcbbAthleteId: "9000042" }],
  ] as const)(
    "%s: a player question beside a linked candidate; approving writes the two-year stint",
    async (syncSource, slot, candidateLink) => {
      const w = await collegeWorld();
      await w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        player: { name: "Quill Ferrant", ...candidateLink },
      });
      await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        ...base,
        kind: "playerIdentity",
        syncSource,
        [slot]: "9000051",
        otherPlayerNames: ["Quill Ferrant"],
        rosterTeamName: "Lakeside Herons",
      });
      const [row] = await rowsOf(w.t);
      expect(row).toMatchObject({
        syncSource,
        season: S,
        sourceId: { slot, value: "9000051" },
        otherPlayerIds: [w.otherId],
        rosterTeamId: w.schoolId,
      });
      await w.admin.mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.playerId });
      expect(await careerOf(w.t, w.playerId)).toEqual([{ teamId: w.schoolId, fromYear: S - 1, toYear: S }]);
      expect(await links(w.t)).toContainEqual([w.playerId, slot, "9000051"]);
    },
  );

  test.each(["espnMcbbCoachId", "espnWcbbCoachId"] as const)(
    "a head coach question keyed by %s",
    async (slot) => {
      const w = await collegeWorld();
      await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        ...base,
        kind: "playerIdentity",
        syncSource: "espnCollegeBasketball",
        [slot]: "9000061",
        rosterTeamName: "Lakeside Herons",
        source: "manager",
      });
      expect(await rowsOf(w.t)).toMatchObject([
        {
          targetId: w.playerId,
          syncSource: "espnCollegeBasketball",
          source: "manager",
          sourceId: { slot, value: "9000061" },
          rosterTeamId: w.schoolId,
        },
      ]);
    },
  );

  test("one player holding a college and a pro link: both synced stints and both passes' seasons", async () => {
    const w = await collegeWorld();
    await w.admin.mutation(api.testing.seedMyTestFootballLinks, {
      player: { name: "Quill Ferrent", espnMcbbAthleteId: "9000071" },
      team: { name: "Lakeside Herons", espnCollegeBasketballTeamId: "9000072" },
      basketball: { league: "mcbb", season: S },
    });
    await w.admin.mutation(api.testing.seedMyTestFootballLinks, {
      player: { name: "Quill Ferrent", espnNbaAthleteId: "9000073" },
      team: { name: "Harbor Gulls", espnNbaTeamId: "9000074" },
      basketball: { league: "nba", season: S },
    });
    expect(await links(w.t)).toEqual([
      [w.playerId, "espnMcbbAthleteId", "9000071"],
      [w.playerId, "espnNbaAthleteId", "9000073"],
    ]);
    expect(await careerOf(w.t, w.playerId)).toEqual([
      { teamId: w.schoolId, fromYear: S - 1, toYear: S },
      { teamId: w.proTeamId, fromYear: S, toYear: S },
    ]);
    const passes = await w.t.run((ctx) => ctx.db.query("basketballSyncState").collect());
    expect(passes.map((p) => [p.pass, p.lastRun?.season, p.lastRun?.sourceSeason])).toEqual([
      ["mcbbRosters", S, S],
      ["nbaRosters", S, undefined],
    ]);
  });

  test("refuses ids below the range, a slot another source owns and real college ids; plants nothing", async () => {
    const w = await collegeWorld();
    const identity = { ...base, kind: "playerIdentity" } as const;
    for (const [extra, message] of [
      [{ syncSource: "hooprCollege", espnMcbbAthleteId: "8999999" }, /9000000 or higher/],
      [{ syncSource: "hooprCollege", espnNbaAthleteId: "9000001" }, /hooprCollege row takes espnMcbbAthleteId only/],
      [{ syncSource: "hoopr", espnMcbbAthleteId: "9000001" }, /hoopr row takes espnNbaAthleteId only/],
      [{ espnWcbbCoachId: "9000001" }, /need syncSource/],
    ] as const) {
      await expect(
        w.admin.mutation(api.testing.seedMyTestFootballSuggestion, { ...identity, ...extra }),
      ).rejects.toThrow(message);
    }
    expect(await rowsOf(w.t)).toEqual([]);

    await w.t.run(async (ctx) => {
      await ctx.db.insert("playerSourceIds", { playerId: w.otherId, slot: "espnMcbbAthleteId", value: "4000001" });
      await ctx.db.patch(w.proTeamId, { externalIds: { espnCollegeBasketballTeamId: "13" } });
      await ctx.db.patch(w.schoolId, { externalIds: { espnCollegeBasketballTeamId: "9000081" } });
    });
    for (const [args, message] of [
      [{ player: { name: "Quill Ferrant", espnNbaAthleteId: "9000001" } }, /real football id/],
      [{ team: { name: "Harbor Gulls", espnNbaTeamId: "9000002" } }, /real source id/],
      [{ team: { name: "Lakeside Herons", espnCollegeBasketballTeamId: "13" } }, /team id must be 9000000 or higher/],
      [
        {
          player: { name: "Quill Ferrent", espnWcbbAthleteId: "9000003" },
          basketball: { league: "wcbb", season: S },
        },
        /needs the player's and the team's ESPN id in that league/,
      ],
    ] as const) {
      await expect(w.admin.mutation(api.testing.seedMyTestFootballLinks, args)).rejects.toThrow(message);
    }
    expect(await links(w.t)).toEqual([[w.otherId, "espnMcbbAthleteId", "4000001"]]);
  });
});
