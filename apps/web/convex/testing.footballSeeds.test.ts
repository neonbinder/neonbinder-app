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
      [{ player: { name: "Quill Ferrent", espnAthleteId: "4430807" } }, /9000000 or higher/],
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
