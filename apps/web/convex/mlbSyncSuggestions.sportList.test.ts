/**
 * NEO-907 - the players' "Needs review" list for one sport (`listPending` with
 * a `sportId`). The unscoped read takes the oldest `LIST_CAP` rows of each
 * kind across every sport, so a sport whose rows sit behind another sport's
 * older ones (hockey behind football) was never in the answer. With a sport
 * the list also reads that sport's own sources.
 *
 * Pinned here: the unscoped answer is what it was; the sport's own rows all
 * show; what the unscoped read showed for the sport still shows, a
 * multi-sport player included; no row twice; `capped` speaks for the sport's
 * own rows; a sport with no source of its own still gets what was shown;
 * MLB's rows (no `syncSource`) are Baseball's own; a settled question is not
 * listed; only an admin may ask.
 *
 * Rows are planted straight through `upsertSuggestion`. Ids are synthetic.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizePlayerName } from "./players";
import { upsertSuggestion } from "./mlbSyncSuggestions";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };
const S = 2026;
/** `LIST_CAP`: the rows one kind's unscoped read examines. */
const LIST_CAP = 200;
/** More football rows than the unscoped window holds. */
const FOOTBALL_ROWS = LIST_CAP + 5;
type T = ReturnType<typeof convexTest>;

const gsis = (i: number) => `00-${String(9_000_000 + i).padStart(7, "0")}`;
const nhlId = (i: number) => String(8_990_000 + i);

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sport = (value: string) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value,
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      });
    const baseball = await sport("Baseball");
    const football = await sport("Football");
    const hockey = await sport("Hockey");
    const tennis = await sport("Tennis");
    return { baseball, football, hockey, tennis };
  });
}

type World = Awaited<ReturnType<typeof seedWorld>>;

/**
 * Football rows first (the oldest), then hockey's. `extraHockeyRows` adds
 * more hockey identity rows. Returns the hockey targets, the multi-sport
 * player (football home, hockey additional) and the MLB-named hockey player.
 */
async function plantRows(t: T, w: World, extraHockeyRows = 0) {
  return t.run(async (ctx) => {
    const mk = async (name: string, sportId: Id<"selectorOptions">) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalizePlayerName(name),
        sportId,
        lastUpdated: 1_700_000_000_000,
      });
    // An MLB-style name question on a hockey player: raised before any football row.
    const named = await mk("Orin Namefold", w.hockey);
    await upsertSuggestion(ctx, { kind: "playerName", targetId: named, season: S, mlbName: "Orin Renamed" });
    // A football player who also plays hockey, early in the football rows.
    const both = await mk("Dual Sportsman", w.football);
    await ctx.db.insert("playerSports", {
      playerId: both,
      sportId: w.hockey,
      nameNormalized: normalizePlayerName("Dual Sportsman"),
    });
    const identity = (
      targetId: Id<"players">,
      syncSource: "nflverse" | "nhl",
      slot: "gsisId" | "nhlPlayerId",
      value: string,
    ) =>
      upsertSuggestion(ctx, {
        kind: "playerIdentity",
        targetId,
        season: S,
        syncSource,
        reason: "nameTie",
        sourceId: { slot, value },
        mlbName: "Fixture Name",
        otherPlayerIds: [],
      });
    await identity(both, "nflverse", "gsisId", gsis(0));
    for (let i = 1; i < FOOTBALL_ROWS; i++) {
      const p = await mk(`Football Player ${i}`, w.football);
      await identity(p, "nflverse", "gsisId", gsis(i));
    }
    const hockeyTargets: Id<"players">[] = [];
    for (let i = 0; i < 4 + extraHockeyRows; i++) {
      const p = await mk(`Hockey Player ${i}`, w.hockey);
      hockeyTargets.push(p);
      await identity(p, "nhl", "nhlPlayerId", nhlId(i));
    }
    return { hockeyTargets, both, named };
  });
}

const list = (t: T, args: { sportId?: Id<"selectorOptions"> } = {}) =>
  t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.listPending, { screen: "players", ...args });

describe("listPending for one sport (NEO-907)", () => {
  test("the unscoped list is the oldest rows of every sport, and the hockey rows are not in it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const planted = await plantRows(t, w);
    const all = await list(t);
    const hockeyAsked = new Set<string>(planted.hockeyTargets);
    // This is the bug the sport argument fixes: the window is full of football.
    expect(all.rows.filter((r) => hockeyAsked.has(r.targetId))).toHaveLength(0);
    expect(all.rows).toHaveLength(LIST_CAP);
    expect(all.capped).toBe(true);
    // An explicit `undefined` sport is the same read.
    expect(await list(t, { sportId: undefined })).toEqual(all);
  });

  test("a sport filter returns all of that sport's rows, and what the unscoped list showed for it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const planted = await plantRows(t, w);
    const unscoped = await list(t);
    const scoped = await list(t, { sportId: w.hockey });

    const targets = scoped.rows.map((r) => r.targetId as string);
    // All four hockey identity rows (behind 205 football rows) are there ...
    for (const id of planted.hockeyTargets) expect(targets).toContain(id);
    // ... so is the MLB-named hockey player and the football player who also plays hockey,
    expect(targets).toContain(planted.named);
    expect(targets).toContain(planted.both);
    // ... and nothing that is not a hockey player.
    expect(targets).toHaveLength(planted.hockeyTargets.length + 2);
    for (const row of scoped.rows) expect(row.targetSportIds).toContain(w.hockey);
    // Every row the unscoped list showed for hockey is still shown.
    const scopedIds = new Set(scoped.rows.map((r) => r._id));
    for (const row of unscoped.rows.filter((r) => r.targetSportIds?.includes(w.hockey))) {
      expect(scopedIds.has(row._id)).toBe(true);
    }
    // No row twice, kind order then creation order.
    expect(scopedIds.size).toBe(scoped.rows.length);
    const kinds = scoped.rows.map((r) => r.kind);
    expect(kinds).toEqual([...kinds].sort((a, b) => ["playerName", "playerBirthDate", "playerIdentity", "managerPlayingOverlap"].indexOf(a) - ["playerName", "playerBirthDate", "playerIdentity", "managerPlayingOverlap"].indexOf(b)));
    // Nothing of the sport was cut off.
    expect(scoped.capped).toBe(false);
  });

  test("the multi-sport player shows under both sports", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const planted = await plantRows(t, w);
    const football = await list(t, { sportId: w.football });
    const hockey = await list(t, { sportId: w.hockey });
    expect(football.rows.map((r) => r.targetId)).toContain(planted.both);
    expect(hockey.rows.map((r) => r.targetId)).toContain(planted.both);
  });

  test("capped is true when the sport's own rows are cut off, false when they are not", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plantRows(t, w);
    // 205 football rows against a bound of 200 examined: more than the list holds.
    expect((await list(t, { sportId: w.football })).capped).toBe(true);
    // Four hockey rows: all read.
    expect((await list(t, { sportId: w.hockey })).capped).toBe(false);

    const t2 = convexTest(schema, modules);
    const w2 = await seedWorld(t2);
    await plantRows(t2, w2, LIST_CAP);
    const many = await list(t2, { sportId: w2.hockey });
    expect(many.capped).toBe(true);
    expect(many.rows.length).toBeGreaterThan(LIST_CAP - 1);
    expect(new Set(many.rows.map((r) => r._id)).size).toBe(many.rows.length);
  });

  test("a sport no source covers still gets what the unscoped list showed for it, uncapped", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plantRows(t, w);
    const tennisPlayer = await t.run(async (ctx) => {
      const id = await ctx.db.insert("players", {
        name: "Tess Tennis",
        nameNormalized: normalizePlayerName("Tess Tennis"),
        sportId: w.tennis,
        lastUpdated: 1_700_000_000_000,
      });
      await upsertSuggestion(ctx, { kind: "playerName", targetId: id, season: S, mlbName: "Tessa Tennis" });
      return id;
    });
    const tennis = await list(t, { sportId: w.tennis });
    expect(tennis.rows.map((r) => r.targetId)).toEqual([tennisPlayer]);
    expect(tennis.capped).toBe(false);
  });

  test("Baseball's own rows are MLB's, which carry no source, behind the older window too", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plantRows(t, w);
    const target = await t.run(async (ctx) => {
      const id = await ctx.db.insert("players", {
        name: "Bo Baseball",
        nameNormalized: normalizePlayerName("Bo Baseball"),
        sportId: w.baseball,
        lastUpdated: 1_700_000_000_000,
      });
      await upsertSuggestion(ctx, {
        kind: "playerIdentity",
        targetId: id,
        season: S,
        reason: "nameTie",
        mlbamId: 987_654,
        mlbName: "Fixture Name",
        otherPlayerIds: [],
      });
      const stored = await ctx.db
        .query("mlbSyncSuggestions")
        .withIndex("by_kind_and_source", (q) => q.eq("kind", "playerIdentity").eq("syncSource", undefined))
        .collect();
      expect(stored.map((r) => r.targetId)).toEqual([id]);
      return id;
    });
    // Behind the football rows: the unscoped read never reaches it.
    expect((await list(t)).rows.map((r) => r.targetId)).not.toContain(target);
    const baseball = await list(t, { sportId: w.baseball });
    expect(baseball.rows.map((r) => r.targetId)).toEqual([target]);
    expect(baseball.rows[0].syncSource).toBeUndefined();
    expect(baseball.capped).toBe(false);
  });

  test("a question of the sport's own source that no longer holds is not returned", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // No football rows: the unscoped read examines both hockey rows itself.
    const { dead, live } = await t.run(async (ctx) => {
      const ask = async (name: string, mlbName: string) => {
        const id = await ctx.db.insert("players", {
          name,
          nameNormalized: normalizePlayerName(name),
          sportId: w.hockey,
          lastUpdated: 1_700_000_000_000,
        });
        await upsertSuggestion(ctx, { kind: "playerName", targetId: id, season: S, syncSource: "nhl", mlbName });
        return id;
      };
      const settled = await ask("Sid Settled", "Sidney Settled");
      const open = await ask("Ollie Open", "Oliver Open");
      // He now has the name the NHL gave, so there is nothing left to ask.
      await ctx.db.patch(settled, {
        name: "Sidney Settled",
        nameNormalized: normalizePlayerName("Sidney Settled"),
      });
      return { dead: settled, live: open };
    });
    // The row is still stored; it is the read that leaves it out.
    const stored = await t.run((ctx) => ctx.db.query("mlbSyncSuggestions").collect());
    expect(stored.map((r) => r.targetId)).toContain(dead);
    expect((await list(t)).rows.map((r) => r.targetId)).toEqual([live]);
    expect((await list(t, { sportId: w.hockey })).rows.map((r) => r.targetId)).toEqual([live]);
  });

  test("only an admin may ask for a sport's list", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const args = { screen: "players" as const, sportId: w.hockey };
    await expect(
      t.withIdentity({ subject: "seller" }).query(api.mlbSyncSuggestions.listPending, args),
    ).rejects.toThrow(/Admin access required/);
    await expect(t.query(api.mlbSyncSuggestions.listPending, args)).rejects.toThrow(/Not authenticated/);
  });

  test("the teams screen ignores a sport", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plantRows(t, w);
    const admin = t.withIdentity(ADMIN);
    expect(
      await admin.query(api.mlbSyncSuggestions.listPending, { screen: "teams", sportId: w.hockey }),
    ).toEqual(await admin.query(api.mlbSyncSuggestions.listPending, { screen: "teams" }));
  });
});
