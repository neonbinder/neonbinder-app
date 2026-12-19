/**
 * NEO-907 (H8) - the NHL night's spec fixtures. `seedMyTestFootballSuggestion`
 * plants the row the NHL night would store (`syncSource: "nhl"`: a roster
 * question, a draftee, a head coach, a name) and `seedMyTestFootballLinks` gives
 * a hand-made player an NHL id and a hand-made team an NHL team id, optionally
 * with the stint and the `nhlRosters` year Remove Sync Links takes back. The
 * refusals (no secret, not an admin) are pinned in
 * `publicFunctionAuthGuards.test.ts`; these are the success paths and the
 * fixture's own range checks. Ids are synthetic: a player's start "899", a
 * coach's are 900000 or more, a team's are 900 or more.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { normalizePlayerName } from "./players";
import { normalizeTeamName } from "./teams";
import { linkPlayerSourceId } from "./lib/playerSourceIds";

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

async function world() {
  const t = convexTest(schema, modules);
  const { sportId, teamId, playerId, otherId, coachTeamId } = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Hockey",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const teamId = await ctx.db.insert("teams", {
      name: "Herons",
      location: "Fixture",
      nameNormalized: normalizeTeamName("Fixture Herons"),
      sportId,
      lastUpdated: 1_700_000_000_000,
    });
    const coachTeamId = await ctx.db.insert("teams", {
      name: "Wrens",
      location: "Prairie",
      nameNormalized: normalizeTeamName("Prairie Wrens"),
      sportId,
      lastUpdated: 1_700_000_000_000,
    });
    const player = (name: string) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalizePlayerName(name),
        sportId,
        lastUpdated: 1_700_000_000_000,
      });
    return {
      sportId,
      teamId,
      coachTeamId,
      playerId: await player("Quill Ferrent"),
      otherId: await player("Quill Ferrant"),
    };
  });
  return { t, sportId, teamId, coachTeamId, playerId, otherId, admin: t.withIdentity(ADMIN) };
}

const rowsOf = (t: T) => t.run((ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const slotsOf = (t: T, playerId: Id<"players">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("playerSourceIds").collect())
      .filter((r) => r.playerId === playerId)
      .map((r) => [r.slot, r.value]),
  );
const hockeyState = (t: T) =>
  t.run((ctx) =>
    ctx.db
      .query("hockeySyncState")
      .withIndex("by_pass", (q) => q.eq("pass", "nhlRosters"))
      .collect(),
  );

describe("testing: the NHL suggestion seeds", () => {
  const base = { targetName: "Quill Ferrent", season: S, syncSource: "nhl" } as const;

  test("a name question carries the NHL's spelling", async () => {
    const w = await world();
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      ...base,
      kind: "playerName",
      sourceName: "Quillan Ferrent",
    });
    expect(await rowsOf(w.t)).toMatchObject([
      { kind: "playerName", targetId: w.playerId, syncSource: "nhl", season: S, mlbName: "Quillan Ferrent" },
    ]);
  });

  test("a roster question is keyed by a fixture nhlPlayerId, with the team and the other same-name player", async () => {
    const w = await world();
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      ...base,
      kind: "playerIdentity",
      nhlPlayerId: "8990001",
      sourceName: "Quill Ferrent",
      otherPlayerNames: ["Quill Ferrant"],
      rosterTeamName: "Fixture Herons",
    });
    const [row, ...rest] = await rowsOf(w.t);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      kind: "playerIdentity",
      targetId: w.playerId,
      syncSource: "nhl",
      reason: "nameTie",
      sourceId: { slot: "nhlPlayerId", value: "8990001" },
      otherPlayerIds: [w.otherId],
      rosterTeamId: w.teamId,
    });
    expect(row.kind === "playerIdentity" && row.source).toBeUndefined();
  });

  test("a draftee question is the same key with source draft and no team", async () => {
    const w = await world();
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      ...base,
      kind: "playerIdentity",
      nhlPlayerId: "8990002",
      source: "draft",
      sourceName: "Quill Ferrent",
      sourceBirthDate: "2008-05-04",
    });
    const [row] = await rowsOf(w.t);
    expect(row).toMatchObject({
      kind: "playerIdentity",
      syncSource: "nhl",
      source: "draft",
      sourceId: { slot: "nhlPlayerId", value: "8990002" },
      mlbBirthDate: "2008-05-04",
    });
    expect(row.kind === "playerIdentity" && row.rosterTeamId).toBeUndefined();
  });

  test("a head coach question is keyed by a fixture nhlCoachId, source manager, no weeks", async () => {
    const w = await world();
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      ...base,
      kind: "playerIdentity",
      nhlCoachId: "900001",
      source: "manager",
      sourceName: "Quill Ferrent",
      otherPlayerNames: ["Quill Ferrant"],
      rosterTeamName: "Prairie Wrens",
    });
    const [row] = await rowsOf(w.t);
    expect(row).toMatchObject({
      kind: "playerIdentity",
      syncSource: "nhl",
      source: "manager",
      sourceId: { slot: "nhlCoachId", value: "900001" },
      rosterTeamId: w.coachTeamId,
      otherPlayerIds: [w.otherId],
    });
    expect(row.kind === "playerIdentity" && row.weeks).toBeUndefined();
  });

  test("approving the seeded coach question on the other player links his coach slot there", async () => {
    const w = await world();
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
      ...base,
      kind: "playerIdentity",
      nhlCoachId: "900001",
      source: "manager",
      sourceName: "Quill Ferrent",
      otherPlayerNames: ["Quill Ferrant"],
      rosterTeamName: "Prairie Wrens",
    });
    const [row] = await rowsOf(w.t);
    const res = await w.admin.mutation(api.mlbSyncSuggestions.approve, {
      suggestionId: row._id,
      choice: w.otherId,
    });
    expect(res).toMatchObject({ status: "approved", playerId: w.otherId });
    expect(await slotsOf(w.t, w.otherId)).toEqual([["nhlCoachId", "900001"]]);
    expect(await slotsOf(w.t, w.playerId)).toEqual([]);
  });

  test("a repeat of the same seed replaces its row", async () => {
    const w = await world();
    const args = {
      ...base,
      kind: "playerIdentity" as const,
      nhlPlayerId: "8990001",
      sourceName: "Quill Ferrent",
    };
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, args);
    await w.admin.mutation(api.testing.seedMyTestFootballSuggestion, args);
    expect(await rowsOf(w.t)).toHaveLength(1);
  });

  test.each([
    [{ nhlPlayerId: "8990001", nhlCoachId: "900001" }, /exactly one of nhlPlayerId and nhlCoachId/],
    [{}, /exactly one of nhlPlayerId and nhlCoachId/],
    [{ nhlPlayerId: "8470001" }, /must start with 899/],
    [{ nhlPlayerId: "899001" }, /must start with 899/],
    [{ nhlCoachId: "1234" }, /900000 or higher/],
    [{ nhlPlayerId: "8990001", gsisId: "00-0090009" }, /nhlPlayerId or nhlCoachId only/],
    [{ nhlPlayerId: "8990001", espnNbaAthleteId: "9000001" }, /nhlPlayerId or nhlCoachId only/],
    [{ nhlPlayerId: "8990001", weeks: { first: 1, last: 2 } }, /nhlPlayerId or nhlCoachId only/],
  ] as const)("refuses an NHL row with %j", async (extra, message) => {
    const w = await world();
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        ...base,
        kind: "playerIdentity",
        ...extra,
      }),
    ).rejects.toThrow(message);
    expect(await rowsOf(w.t)).toEqual([]);
  });

  test("an NHL id on another source's row, and a draft pick off the NHL, are refused", async () => {
    const w = await world();
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        kind: "playerIdentity",
        targetName: "Quill Ferrent",
        season: S,
        nhlPlayerId: "8990001",
      }),
    ).rejects.toThrow(/need syncSource nhl/);
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        kind: "playerIdentity",
        targetName: "Quill Ferrent",
        season: S,
        syncSource: "hoopr",
        espnNbaAthleteId: "9000001",
        source: "draft",
      }),
    ).rejects.toThrow(/draft pick needs syncSource nhl/);
    expect(await rowsOf(w.t)).toEqual([]);
  });

  test("the overlap kind never writes to a player holding a real NHL id", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      await ctx.db.patch(w.playerId, { teamYears: [{ teamId: w.teamId, fromYear: S, toYear: S }] });
      await linkPlayerSourceId(ctx, w.playerId, "nhlPlayerId", "8470001");
    });
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballSuggestion, {
        ...base,
        kind: "managerPlayingOverlap",
        rosterTeamName: "Fixture Herons",
      }),
    ).rejects.toThrow(/real NHL id/);
    expect(await rowsOf(w.t)).toEqual([]);
  });
});

describe("testing: the NHL links seed", () => {
  test("links a player id, a coach id and a team id, with no stint and no state row by default", async () => {
    const w = await world();
    await w.admin.mutation(api.testing.seedMyTestFootballLinks, {
      player: { name: "Quill Ferrent", nhlPlayerId: "8990001", nhlCoachId: "900001" },
      team: { name: "Fixture Herons", nhlTeamId: "901" },
    });
    expect((await slotsOf(w.t, w.playerId)).sort()).toEqual([
      ["nhlCoachId", "900001"],
      ["nhlPlayerId", "8990001"],
    ]);
    const team = await w.t.run((ctx) => ctx.db.get(w.teamId));
    expect(team?.externalIds?.nhlTeamId).toBe("901");
    expect((await w.t.run((ctx) => ctx.db.get(w.playerId)))?.teamYears).toBeUndefined();
    expect(await hockeyState(w.t)).toEqual([]);
  });

  test("with `hockey` it plants the stint and the nhlRosters year Remove Sync Links reads, and a rerun adds nothing", async () => {
    const w = await world();
    const args = {
      player: { name: "Quill Ferrent", nhlPlayerId: "8990001" },
      team: { name: "Fixture Herons", nhlTeamId: "901" },
      hockey: { season: S },
    };
    await w.admin.mutation(api.testing.seedMyTestFootballLinks, args);
    await w.admin.mutation(api.testing.seedMyTestFootballLinks, args);
    expect((await w.t.run((ctx) => ctx.db.get(w.playerId)))?.teamYears).toEqual([
      { teamId: w.teamId, fromYear: S, toYear: S },
    ]);
    const states = await hockeyState(w.t);
    expect(states).toHaveLength(1);
    expect(states[0].lastRun).toMatchObject({ season: S, sourceSeason: S + 1 });
    // The control Remove Sync Links reads now offers this stint.
    const preview = await w.admin.query(api.mlbSyncSuggestions.removeSyncLinksPreview, {
      playerId: w.playerId,
    });
    expect(preview?.stints).toEqual([expect.objectContaining({ fromYear: S, toYear: S })]);
    // A later year replaces the record, never adds a second row.
    await w.admin.mutation(api.testing.seedMyTestFootballLinks, { ...args, hockey: { season: S + 1 } });
    const later = await hockeyState(w.t);
    expect(later).toHaveLength(1);
    expect(later[0].lastRun?.season).toBe(S + 1);
  });

  test.each([
    [{ player: { name: "Quill Ferrent", nhlPlayerId: "8470001" } }, /must start with 899/],
    [{ player: { name: "Quill Ferrent", nhlCoachId: "1234" } }, /900000 or higher/],
    [{ team: { name: "Fixture Herons", nhlTeamId: "24" } }, /900 or higher/],
    [{ team: { name: "Fixture Herons", nhlTeamId: "0901" } }, /900 or higher/],
    [{ player: { name: "Quill Ferrent", nhlCoachId: "900001" }, hockey: { season: S } }, /hockey stint needs/],
    [
      {
        player: { name: "Quill Ferrent", nhlPlayerId: "8990001" },
        team: { name: "Fixture Herons", nhlTeamId: "901" },
        hockey: { season: 12 },
      },
      /must be a year/,
    ],
  ] as const)("refuses %j", async (args, message) => {
    const w = await world();
    await expect(w.admin.mutation(api.testing.seedMyTestFootballLinks, args)).rejects.toThrow(message);
    expect(await slotsOf(w.t, w.playerId)).toEqual([]);
  });

  test("never writes to a row holding a real NHL id", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.playerId, "nhlPlayerId", "8470001");
      await ctx.db.patch(w.teamId, { externalIds: { nhlTeamId: "24" } });
    });
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        player: { name: "Quill Ferrent", nhlCoachId: "900001" },
      }),
    ).rejects.toThrow(/real football id/);
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        team: { name: "Fixture Herons", nhlTeamId: "901" },
      }),
    ).rejects.toThrow(/real source id/);
    expect(await slotsOf(w.t, w.playerId)).toEqual([["nhlPlayerId", "8470001"]]);
  });

  test("never takes a fixture id another row holds", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.otherId, "nhlPlayerId", "8990009");
      await ctx.db.patch(w.coachTeamId, { externalIds: { nhlTeamId: "902" } });
    });
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        player: { name: "Quill Ferrent", nhlPlayerId: "8990009" },
      }),
    ).rejects.toThrow(/already held by another player/);
    await expect(
      w.admin.mutation(api.testing.seedMyTestFootballLinks, {
        team: { name: "Fixture Herons", nhlTeamId: "902" },
      }),
    ).rejects.toThrow(/already held by another team/);
    expect(await slotsOf(w.t, w.playerId)).toEqual([]);
  });
});
