/**
 * NEO-956 - Remove Sync Links for ESPN's soccer athlete ids, men's and women's:
 * the id comes off with the birth date, the playing stint each club was last
 * read for (`soccerSyncState.leagueSeasons`, one year per club, because the
 * leagues do not share a label) and raises an ESPN "Who is this?" question. The
 * calendar year only while the pass has recorded no club; a club missing from a
 * filled list keeps its stint. Rows are planted straight; nothing here reaches
 * the network.
 *
 * Every test asserts the rows left behind. Ids are synthetic (9000000 or more).
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import type { SoccerLeagueSeason, SoccerSyncPass } from "./lib/soccerSync/state";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };
type T = ReturnType<typeof convexTest>;
const MLS_CLUB = "9000001";
const PREMIER_CLUB = "9000002";
const WOMENS_CLUB = "9000003";

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Soccer",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const team = (name: string, espnSoccerTeamId?: string) =>
      ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        ...(espnSoccerTeamId ? { externalIds: { espnSoccerTeamId } } : {}),
        lastUpdated: 1_700_000_000_000,
      });
    const mls = await team("Harbor Foxes", MLS_CLUB);
    const premier = await team("Prairie Wrens", PREMIER_CLUB);
    const womens = await team("Tidal Herons", WOMENS_CLUB);
    const unlinked = await team("Plain Otters");
    const quill = await ctx.db.insert("players", {
      name: "Quill Ferrent",
      nameNormalized: normalizePlayerName("Quill Ferrent"),
      sportId,
      birthDate: "1999-03-14",
      birthYear: 1999,
      lastUpdated: 1_700_000_000_000,
    });
    return { sportId, mls, premier, womens, unlinked, quill };
  });
}

const recordSeasons = (t: T, pass: SoccerSyncPass, leagueSeasons: SoccerLeagueSeason[]) =>
  t.run(async (ctx) => {
    await ctx.db.insert("soccerSyncState", { pass, leagueSeasons });
  });

const setStints = (
  t: T,
  playerId: Id<"players">,
  teamYears: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number }>,
) => t.run(async (ctx) => ctx.db.patch(playerId, { teamYears }));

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
const previewOf = (t: T, playerId: Id<"players">) =>
  t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId });

const MENS_SEASONS: SoccerLeagueSeason[] = [
  { league: "usa.1", season: 2027, clubs: [MLS_CLUB] },
  { league: "eng.1", season: 2026, clubs: [PREMIER_CLUB] },
];

describe("removeSyncLinks: soccer links (NEO-956)", () => {
  // Mid-year, so no test reads one calendar year while seeding and the next while asserting.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 5, 15));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("takes back MLS 2027 and Premier League 2026, keeps the other years, and asks as ESPN", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await setStints(t, w.quill, [
      { teamId: w.mls, fromYear: 2026, toYear: 2026 },
      { teamId: w.premier, fromYear: 2026, toYear: 2026 },
      { teamId: w.mls, fromYear: 2027, toYear: 2027 },
      { teamId: w.unlinked, fromYear: 2026, toYear: 2026 },
    ]);
    await link(t, w.quill, "espnSoccerAthleteId", "9000101");
    await recordSeasons(t, "mensClubs", MENS_SEASONS);
    const preview = await previewOf(t, w.quill);
    expect(preview).toEqual({
      birthDate: "1999-03-14",
      birthYear: 1999,
      stints: [
        expect.objectContaining({ fromYear: 2026, toYear: 2026 }),
        expect.objectContaining({ fromYear: 2027, toYear: 2027 }),
      ],
    });
    expect(JSON.stringify(preview)).not.toContain("9000101");
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: {
        birthDate: "1999-03-14",
        stints: [
          { teamId: w.mls, fromYear: 2027, toYear: 2027 },
          { teamId: w.premier, fromYear: 2026, toYear: 2026 },
        ],
      },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect(await slotsOf(t, w.quill)).toEqual([]);
    const quill = await playerOf(t, w.quill);
    expect(quill?.teamYears).toEqual([
      { teamId: w.mls, fromYear: 2026, toYear: 2026 },
      { teamId: w.unlinked, fromYear: 2026, toYear: 2026 },
    ]);
    expect(quill?.birthDate).toBeUndefined();
    const [q, ...rest] = await questions(t);
    expect(rest).toEqual([]);
    expect(q).toMatchObject({
      kind: "playerIdentity",
      targetId: w.quill,
      syncSource: "espnSoccer",
      reason: "nameTie",
      sourceId: { slot: "espnSoccerAthleteId", value: "9000101" },
      // Two stints go: no team, and the later of their years.
      season: 2027,
    });
    expect(q.kind === "playerIdentity" && q.rosterTeamId).toBeFalsy();
  });

  test("one stint going: the question carries its own year and team, not the latest recorded", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await setStints(t, w.quill, [{ teamId: w.premier, fromYear: 2026, toYear: 2026 }]);
    await link(t, w.quill, "espnSoccerAthleteId", "9000101");
    await recordSeasons(t, "mensClubs", MENS_SEASONS);
    await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.premier, fromYear: 2026, toYear: 2026 }] },
    });
    const [q] = await questions(t);
    expect(q).toMatchObject({ season: 2026, rosterTeamId: w.premier });
  });

  test("a club missing from a filled list keeps its stint; the question carries the latest recorded year", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const now = 2026;
    await setStints(t, w.quill, [{ teamId: w.premier, fromYear: now, toYear: now }]);
    await link(t, w.quill, "espnSoccerAthleteId", "9000101");
    await recordSeasons(t, "mensClubs", [{ league: "usa.1", season: 2027, clubs: [MLS_CLUB] }]);
    expect((await previewOf(t, w.quill))?.stints).toEqual([]);
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [] },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect((await playerOf(t, w.quill))?.teamYears).toEqual([
      { teamId: w.premier, fromYear: now, toYear: now },
    ]);
    const [q] = await questions(t);
    expect(q).toMatchObject({ season: 2027 });
  });

  test.each([
    ["no row for the pass", null],
    ["an empty list", [] as SoccerLeagueSeason[]],
  ])("with %s the calendar year's stint goes and a past one stays", async (_label, stored) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const now = 2026;
    const past = now - 3;
    await setStints(t, w.quill, [
      { teamId: w.mls, fromYear: past, toYear: past },
      { teamId: w.premier, fromYear: now, toYear: now },
    ]);
    await link(t, w.quill, "espnSoccerAthleteId", "9000101");
    if (stored) await recordSeasons(t, "mensClubs", stored);
    // The other pass's list says nothing about a man's link.
    await recordSeasons(t, "womensClubs", [{ league: "usa.nwsl", season: past, clubs: [PREMIER_CLUB] }]);
    expect((await previewOf(t, w.quill))?.stints).toEqual([
      expect.objectContaining({ fromYear: now, toYear: now }),
    ]);
  });

  test("a women's link takes back the year the women's pass recorded", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await setStints(t, w.quill, [
      { teamId: w.womens, fromYear: 2027, toYear: 2027 },
      { teamId: w.premier, fromYear: 2026, toYear: 2026 },
    ]);
    await link(t, w.quill, "espnWomensSoccerAthleteId", "9000201");
    await recordSeasons(t, "mensClubs", MENS_SEASONS);
    await recordSeasons(t, "womensClubs", [{ league: "usa.nwsl", season: 2027, clubs: [WOMENS_CLUB] }]);
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.womens, fromYear: 2027, toYear: 2027 }] },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect(await slotsOf(t, w.quill)).toEqual([]);
    expect((await playerOf(t, w.quill))?.teamYears).toEqual([
      { teamId: w.premier, fromYear: 2026, toYear: 2026 },
    ]);
    expect((await questions(t)).map((q) => [q.syncSource, q.sourceId?.slot, q.season])).toEqual([
      ["espnSoccer", "espnWomensSoccerAthleteId", 2027],
    ]);
  });
});
