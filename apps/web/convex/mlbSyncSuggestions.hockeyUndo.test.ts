/**
 * NEO-907 (H8) - Remove Sync Links for the NHL player id: the id comes off with
 * the NHL stint of the stint year the `nhlRosters` pass last read, the birth
 * date, and raises an NHL-labelled "Who is this?" question. The year is never
 * the `nhlDraft` row's (a calendar year, with no stint behind it). An NHL team
 * id may sit on two era rows; each stint names the row it is on, so a stint on
 * a team with no NHL id is kept. A coach id carries no plan. Rows are planted
 * straight; nothing here reaches the network.
 *
 * Every test asserts the rows left behind. Ids are synthetic (a player's start
 * "899", a coach's are 900000 or more, a team's are 900 or more).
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
/** NB's stint year for the NHL's 2026-27 season. */
const S = 2026;

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Hockey",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const team = (name: string, externalIds?: { nhlTeamId?: string }) =>
      ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        ...(externalIds ? { externalIds } : {}),
        lastUpdated: 1_700_000_000_000,
      });
    // Two era rows hold one NHL team id; a third team has none.
    const eraOld = await team("Harbor Foxes", { nhlTeamId: "901" });
    const eraNew = await team("Prairie Wrens", { nhlTeamId: "901" });
    const unlinked = await team("Plain Otters");
    const quill = await ctx.db.insert("players", {
      name: "Quill Ferrent",
      nameNormalized: normalizePlayerName("Quill Ferrent"),
      sportId,
      birthDate: "1999-03-14",
      birthYear: 1999,
      teamYears: [{ teamId: eraNew, fromYear: S, toYear: S }],
      lastUpdated: 1_700_000_000_000,
    });
    return { sportId, eraOld, eraNew, unlinked, quill };
  });
}

const recordRun = (t: T, pass: "nhlRosters" | "nhlDraft", season: number, sourceSeason?: number) =>
  t.run(async (ctx) => {
    await ctx.db.insert("hockeySyncState", {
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

describe("removeSyncLinks: NHL links (NEO-907)", () => {
  test("an NHL id takes back the NHL stint and the birth date, and asks as the NHL", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await link(t, w.quill, "nhlPlayerId", "8990001");
    // The roster file's label is 2027; its stint year, the one recorded, is 2026.
    await recordRun(t, "nhlRosters", S, 2027);
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.quill });
    expect(preview).toEqual({
      birthDate: "1999-03-14",
      birthYear: 1999,
      stints: [expect.objectContaining({ fromYear: S, toYear: S })],
    });
    expect(JSON.stringify(preview)).not.toContain("8990001");
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.eraNew, fromYear: S, toYear: S }] },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect(await slotsOf(t, w.quill)).toEqual([]);
    const quill = await playerOf(t, w.quill);
    expect(quill?.teamYears).toBeUndefined();
    expect(quill?.birthDate).toBeUndefined();
    const [q, ...rest] = await questions(t);
    expect(rest).toEqual([]);
    expect(q).toMatchObject({
      kind: "playerIdentity",
      targetId: w.quill,
      syncSource: "nhl",
      reason: "nameTie",
      sourceId: { slot: "nhlPlayerId", value: "8990001" },
      rosterTeamId: w.eraNew,
    });
  });

  test("the undo year is the roster pass's, never the draft row's calendar year", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, {
        teamYears: [
          { teamId: w.eraNew, fromYear: 2025, toYear: 2025 },
          { teamId: w.eraNew, fromYear: S, toYear: S },
        ],
      });
    });
    await link(t, w.quill, "nhlPlayerId", "8990001");
    await recordRun(t, "nhlRosters", 2025, 2026);
    // The draft ran in a calendar year that happens to match another stint.
    await recordRun(t, "nhlDraft", S);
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
          { teamId: w.eraOld, fromYear: past, toYear: past },
          { teamId: w.eraNew, fromYear: now, toYear: now },
        ],
      });
    });
    await link(t, w.quill, "nhlPlayerId", "8990001");
    // Only a draft run is on record: it names no stint year.
    await recordRun(t, "nhlDraft", past);
    const preview = await t
      .withIdentity(ADMIN)
      .query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.quill });
    expect(preview?.stints).toEqual([expect.objectContaining({ fromYear: now, toYear: now })]);
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.eraNew, fromYear: now, toYear: now }] },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect((await playerOf(t, w.quill))?.teamYears).toEqual([
      { teamId: w.eraOld, fromYear: past, toYear: past },
    ]);
  });

  test("two era rows of one NHL team id: the stint on the row of that season goes, one on a team with no NHL id stays", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, {
        teamYears: [
          { teamId: w.eraNew, fromYear: S, toYear: S },
          { teamId: w.unlinked, fromYear: S, toYear: S },
        ],
      });
    });
    await link(t, w.quill, "nhlPlayerId", "8990001");
    await recordRun(t, "nhlRosters", S, S + 1);
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.eraNew, fromYear: S, toYear: S }] },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect((await playerOf(t, w.quill))?.teamYears).toEqual([
      { teamId: w.unlinked, fromYear: S, toYear: S },
    ]);
  });

  test("a coach id comes off with no plan: his manager stint stays and nothing is asked", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, {
        birthDate: undefined,
        birthYear: undefined,
        teamYears: [{ teamId: w.eraNew, fromYear: S, toYear: S, role: "manager" }],
      });
    });
    await link(t, w.quill, "nhlCoachId", "900001");
    await recordRun(t, "nhlRosters", S, S + 1);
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
      { teamId: w.eraNew, fromYear: S, toYear: S, role: "manager" },
    ]);
    expect(await questions(t)).toEqual([]);
  });

  test("a player who was a coach and a player loses both ids; only the player id asks", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, {
        teamYears: [
          { teamId: w.eraNew, fromYear: S, toYear: S },
          { teamId: w.eraNew, fromYear: S, toYear: S, role: "manager" },
        ],
      });
    });
    await link(t, w.quill, "nhlPlayerId", "8990001");
    await link(t, w.quill, "nhlCoachId", "900001");
    await recordRun(t, "nhlRosters", S, S + 1);
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.eraNew, fromYear: S, toYear: S }] },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect(await slotsOf(t, w.quill)).toEqual([]);
    expect((await playerOf(t, w.quill))?.teamYears).toEqual([
      { teamId: w.eraNew, fromYear: S, toYear: S, role: "manager" },
    ]);
    expect((await questions(t)).map((r) => [r.syncSource, r.sourceId?.slot])).toEqual([
      ["nhl", "nhlPlayerId"],
    ]);
  });

  test("a link-season stint on a team with no NHL id is never taken: the question names no team", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await link(t, w.quill, "nhlPlayerId", "8990001");
    await recordRun(t, "nhlRosters", S, S + 1);
    // The player's link-season stint sits on a team with no NHL id only: nothing to take but the date.
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, { teamYears: [{ teamId: w.unlinked, fromYear: S, toYear: S }] });
    });
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, {
      playerId: w.quill,
      expect: { birthDate: "1999-03-14", stints: [] },
    });
    expect(res).toEqual({ status: "removed", asked: true });
    expect((await playerOf(t, w.quill))?.teamYears).toEqual([
      { teamId: w.unlinked, fromYear: S, toYear: S },
    ]);
    const [q] = await questions(t);
    expect(q.kind === "playerIdentity" && q.rosterTeamId).toBeFalsy();
  });
});
