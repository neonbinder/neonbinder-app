/**
 * NEO-834 (A5) - Remove Sync Links for the NBA and WNBA athlete ids: the ESPN
 * athlete id of a league comes off with that league's stint of the stint year
 * its roster pass last read, the birth date, and raises a source-labelled
 * "Who is this?" question. Taking one league back never touches the other's
 * stint (a team id is read in the league's own slot). A coach id carries no
 * plan. Rows are planted straight; nothing here reaches the network.
 *
 * Every test asserts the rows left behind. Ids are synthetic (>= 9000000).
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId } from "./lib/playerSourceIds";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };
type T = ReturnType<typeof convexTest>;
/** NB's stint year for the NBA's 2026-27 season (`rosters_2027`) and the WNBA's 2026. */
const S = 2026;

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Basketball",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const team = (name: string, externalIds: { espnNbaTeamId?: string; espnWnbaTeamId?: string }) =>
      ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        externalIds,
        lastUpdated: 1_700_000_000_000,
      });
    const nbaTeam = await team("Harbor Foxes", { espnNbaTeamId: "9000101" });
    const wnbaTeam = await team("Prairie Wrens", { espnWnbaTeamId: "9000101" });
    const quill = await ctx.db.insert("players", {
      name: "Quill Ferrent",
      nameNormalized: normalizePlayerName("Quill Ferrent"),
      sportId,
      birthDate: "1999-03-14",
      birthYear: 1999,
      teamYears: [
        { teamId: nbaTeam, fromYear: S, toYear: S },
        { teamId: wnbaTeam, fromYear: S, toYear: S },
      ],
      lastUpdated: 1_700_000_000_000,
    });
    return { sportId, nbaTeam, wnbaTeam, quill };
  });
}

const recordSeason = (t: T, pass: "nbaRosters" | "wnbaRosters", season: number, sourceSeason?: number) =>
  t.run(async (ctx) => {
    await ctx.db.insert("basketballSyncState", {
      pass,
      lastRun: {
        startedAt: 1,
        season,
        ...(sourceSeason !== undefined ? { sourceSeason } : {}),
        counts: { fetched: 0, created: 0, updated: 0, raised: 0, cleared: 0, failedFetches: 0 },
      },
    });
  });

const link = (t: T, playerId: Id<"players">, slot: Parameters<typeof linkPlayerSourceId>[2], value: string) =>
  t.run(async (ctx) => {
    await linkPlayerSourceId(ctx, playerId, slot, value);
  });

const slotsOf = (t: T, playerId: Id<"players">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("playerSourceIds").collect())
      .filter((r) => r.playerId === playerId)
      .map((r) => `${r.slot}:${r.value}`)
      .sort(),
  );

const questions = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const playerOf = (t: T, id: Id<"players">) => t.run(async (ctx) => ctx.db.get(id));

describe("removeSyncLinks: NBA and WNBA links (NEO-834)", () => {
  test("an NBA id takes back the NBA stint and the birth date, keeps the WNBA stint, and asks as hoopR", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await link(t, w.quill, "espnNbaAthleteId", "9000001");
    // The NBA file's label is 2027; its stint year, the one recorded, is 2026.
    await recordSeason(t, "nbaRosters", S, 2027);
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.quill });
    expect(preview).toEqual({
      birthDate: "1999-03-14",
      birthYear: 1999,
      stints: [expect.objectContaining({ fromYear: S, toYear: S })],
    });
    expect(JSON.stringify(preview)).not.toContain("9000001");
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.nbaTeam, fromYear: S, toYear: S }] },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect(await slotsOf(t, w.quill)).toEqual([]);
    const quill = await playerOf(t, w.quill);
    // Only the NBA stint went: the WNBA team is read in the other league's slot.
    expect(quill?.teamYears).toEqual([{ teamId: w.wnbaTeam, fromYear: S, toYear: S }]);
    expect(quill?.birthDate).toBeUndefined();
    const [q] = await questions(t);
    expect(q).toMatchObject({
      kind: "playerIdentity",
      targetId: w.quill,
      syncSource: "hoopr",
      reason: "nameTie",
      sourceId: { slot: "espnNbaAthleteId", value: "9000001" },
      rosterTeamId: w.nbaTeam,
    });
  });

  test("a WNBA id takes back only the WNBA stint and asks as wehoop", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await link(t, w.quill, "espnWnbaAthleteId", "9000001");
    await recordSeason(t, "wnbaRosters", S, S);
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.wnbaTeam, fromYear: S, toYear: S }] },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect((await playerOf(t, w.quill))?.teamYears).toEqual([{ teamId: w.nbaTeam, fromYear: S, toYear: S }]);
    const [q] = await questions(t);
    expect(q).toMatchObject({
      syncSource: "wehoop",
      sourceId: { slot: "espnWnbaAthleteId", value: "9000001" },
      rosterTeamId: w.wnbaTeam,
    });
  });

  test("the NBA's undo year is its stint year: the file's label year is never taken back", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, {
        teamYears: [
          { teamId: w.nbaTeam, fromYear: 2025, toYear: 2025 },
          { teamId: w.nbaTeam, fromYear: 2027, toYear: 2027 },
        ],
      });
    });
    await link(t, w.quill, "espnNbaAthleteId", "9000001");
    await recordSeason(t, "nbaRosters", 2025, 2026);
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.quill });
    expect(preview?.stints).toEqual([expect.objectContaining({ fromYear: 2025, toYear: 2025 })]);
  });

  test("with no roster run on record the undo takes the current calendar year's stint and leaves a past one", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const now = new Date().getUTCFullYear();
    const past = now - 3;
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, {
        teamYears: [
          { teamId: w.nbaTeam, fromYear: past, toYear: past },
          { teamId: w.nbaTeam, fromYear: now, toYear: now },
        ],
      });
    });
    await link(t, w.quill, "espnNbaAthleteId", "9000001");
    // No basketballSyncState row at all.
    expect(await t.run(async (ctx) => (await ctx.db.query("basketballSyncState").collect()).length)).toBe(0);
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.quill });
    expect(preview?.stints).toEqual([expect.objectContaining({ fromYear: now, toYear: now })]);
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.nbaTeam, fromYear: now, toYear: now }] },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect((await playerOf(t, w.quill))?.teamYears).toEqual([{ teamId: w.nbaTeam, fromYear: past, toYear: past }]);
  });

  test("a player linked in both leagues loses both stints in one write and is asked both ways", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await link(t, w.quill, "espnNbaAthleteId", "9000001");
    // The same number in the other league is another person's id: it is a link of its own.
    await link(t, w.quill, "espnWnbaAthleteId", "9000001");
    await recordSeason(t, "nbaRosters", S, 2027);
    await recordSeason(t, "wnbaRosters", S, S);
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: {
        birthDate: "1999-03-14",
        stints: [
          { teamId: w.nbaTeam, fromYear: S, toYear: S },
          { teamId: w.wnbaTeam, fromYear: S, toYear: S },
        ],
      },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect(await slotsOf(t, w.quill)).toEqual([]);
    expect((await playerOf(t, w.quill))?.teamYears).toBeUndefined();
    expect((await questions(t)).map((r) => [r.syncSource, r.sourceId?.slot]).sort()).toEqual([
      ["hoopr", "espnNbaAthleteId"],
      ["wehoop", "espnWnbaAthleteId"],
    ]);
  });

  test("a coach id comes off with no plan: his manager stint stays and nothing is asked", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, {
        birthDate: undefined,
        birthYear: undefined,
        teamYears: [{ teamId: w.nbaTeam, fromYear: S, toYear: S, role: "manager" }],
      });
    });
    await link(t, w.quill, "espnNbaCoachId", "9100001");
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.quill });
    expect(preview).toEqual({ stints: [] });
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { stints: [] },
    });
    expect(res).toEqual({ status: "removed", asked: false });
    expect(await slotsOf(t, w.quill)).toEqual([]);
    expect((await playerOf(t, w.quill))?.teamYears).toEqual([
      { teamId: w.nbaTeam, fromYear: S, toYear: S, role: "manager" },
    ]);
    expect(await questions(t)).toEqual([]);
  });
});
