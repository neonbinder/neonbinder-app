/**
 * NEO-701 — the Needs review badge read (NEO-695), the candidate careers in a
 * "Who is this?" question (NEO-697) and Undo link (NEO-699).
 *
 * Every test asserts the rows left behind, not a status alone. Ids are
 * invented (>= 900000). The undo season is the current UTC year, as the
 * product reads it.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { pendingTargets, upsertSuggestion, type MlbSyncSuggestionDraft } from "./mlbSyncSuggestions";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };
const MEMBER = { subject: "member", role: "member" };
const S = new Date().getUTCFullYear();
type T = ReturnType<typeof convexTest>;
type Stint = { teamId: Id<"teams">; fromYear?: number; toYear?: number; role?: "manager" };

afterEach(() => vi.unstubAllEnvs());

const seedSport = (t: T, value = "Baseball") =>
  t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value,
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    }),
  );

const seedTeam = (t: T, sportId: Id<"selectorOptions">, name: string, mlbamId?: number) =>
  t.run(async (ctx) =>
    ctx.db.insert("teams", {
      name,
      nameNormalized: normalizeTeamName(name),
      sportId,
      ...(mlbamId !== undefined ? { externalIds: { mlbamId } } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );

const seedPlayer = (
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: {
    birthYear?: number;
    birthDate?: string;
    externalIds?: { mlbamId?: number; wikidataId?: string };
    aliases?: string[];
    teamYears?: Stint[];
  } = {},
) =>
  t.run(async (ctx) =>
    ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...extra,
      lastUpdated: 1_700_000_000_000,
    }),
  );

const rowsOf = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const playerOf = (t: T, id: Id<"players">) => t.run(async (ctx) => ctx.db.get(id) as Promise<Doc<"players"> | null>);
const upsert = (t: T, draft: MlbSyncSuggestionDraft) => t.run(async (ctx) => upsertSuggestion(ctx, draft));
const identityRowsOf = async (t: T) =>
  (await rowsOf(t)).filter((r): r is Extract<typeof r, { kind: "playerIdentity" }> => r.kind === "playerIdentity");

// ---------------------------------------------------------------------------
// NEO-695: pendingTargets counts distinct live targets
// ---------------------------------------------------------------------------

describe("pendingTargets (NEO-695)", () => {
  /** A player whose own name differs from MLB's, so a playerName row holds. */
  async function livePlayerRow(t: T, sportId: Id<"selectorOptions">, i: number) {
    const id = await seedPlayer(t, sportId, `Quill Pending${i}`);
    return id;
  }

  /** Bulk-insert rows straight into the table: a few hundred rows through the writer is slow. */
  const insertRows = (t: T, rows: Array<Record<string, unknown>>) =>
    t.run(async (ctx) => {
      for (const row of rows) {
        await ctx.db.insert("mlbSyncSuggestions", { season: S, updatedAt: 1, ...row } as never);
      }
    });

  const targetsOf = (t: T) =>
    t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.pendingTargets, { screen: "players" });

  test("110 rows over 72 targets give 72 distinct targets, not capped", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const ids: Id<"players">[] = [];
    for (let i = 0; i < 72; i++) ids.push(await livePlayerRow(t, sportId, i));
    const rows: Array<Record<string, unknown>> = ids.map((id, i) => ({
      kind: "playerName",
      targetId: id,
      mlbName: `Quill Renamed${i}`,
    }));
    for (const id of ids.slice(0, 38)) {
      rows.push({ kind: "playerBirthDate", targetId: id, mlbBirthDate: "1990-01-02" });
    }
    await insertRows(t, rows);
    expect(rows).toHaveLength(110);

    const result = await targetsOf(t);
    expect(result.capped).toBe(false);
    expect(result.targetIds).toHaveLength(72);
    expect(new Set(result.targetIds)).toEqual(new Set(ids));
  });

  test("more than 100 live targets give exactly 100, capped", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const rows: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 105; i++) {
      rows.push({ kind: "playerName", targetId: await livePlayerRow(t, sportId, i), mlbName: `Quill Renamed${i}` });
    }
    await insertRows(t, rows);
    const result = await targetsOf(t);
    expect(result.capped).toBe(true);
    expect(result.targetIds).toHaveLength(100);
    expect(new Set(result.targetIds).size).toBe(100);
  });

  test("a dead row does not count, and the same target's next row is still checked", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const onlyDead = await seedPlayer(t, sportId, "Quill Onlydead");
    const mixed = await seedPlayer(t, sportId, "Quill Mixed");
    await insertRows(t, [
      // MLB spells both as NB does: neither playerName row holds.
      { kind: "playerName", targetId: onlyDead, mlbName: "Quill Onlydead" },
      { kind: "playerName", targetId: mixed, mlbName: "Quill Mixed" },
      // The kind walked next: this one holds for `mixed`.
      { kind: "playerBirthDate", targetId: mixed, mlbBirthDate: "1990-01-02" },
    ]);
    const result = await targetsOf(t);
    expect(result).toEqual({ targetIds: [mixed], targetSources: [{ targetId: mixed }], capped: false });
  });

  test("a target's several live rows count it once", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const p = await seedPlayer(t, sportId, "Quill Thrice");
    await insertRows(t, [
      { kind: "playerName", targetId: p, mlbName: "Quill Renamed" },
      { kind: "playerBirthDate", targetId: p, mlbBirthDate: "1990-01-02" },
      {
        kind: "playerIdentity",
        targetId: p,
        reason: "nameTie",
        mlbamId: 900777,
        mlbName: "Quill Thrice",
        otherPlayerIds: [],
      },
    ]);
    expect(await targetsOf(t)).toEqual({ targetIds: [p], targetSources: [{ targetId: p }], capped: false });
  });

  test("each target names every source with a live row, once each (NEO-771)", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const mlbOnly = await seedPlayer(t, sportId, "Quill Mlbonly");
    const nflOnly = await seedPlayer(t, sportId, "Quill Nflonly");
    const both = await seedPlayer(t, sportId, "Quill Bothsources");
    const deadNfl = await seedPlayer(t, sportId, "Quill Deadnfl");
    await insertRows(t, [
      { kind: "playerName", targetId: mlbOnly, mlbName: "Quill Renamed1" },
      { kind: "playerName", targetId: nflOnly, syncSource: "nflverse", mlbName: "Quill Renamed2" },
      { kind: "playerName", targetId: both, mlbName: "Quill Renamed3" },
      { kind: "playerName", targetId: both, syncSource: "nflverse", mlbName: "Quill Renamed4" },
      // A second nflverse row on the same target names nflverse once.
      { kind: "playerBirthDate", targetId: both, syncSource: "nflverse", mlbBirthDate: "1990-01-02" },
      // MLB's row is live; nflverse spells the name as NB does, so its row is not.
      { kind: "playerName", targetId: deadNfl, mlbName: "Quill Renamed5" },
      { kind: "playerName", targetId: deadNfl, syncSource: "nflverse", mlbName: "Quill Deadnfl" },
    ]);
    const result = await targetsOf(t);
    expect(new Set(result.targetIds)).toEqual(new Set([mlbOnly, nflOnly, both, deadNfl]));
    const sourcesOf = (id: Id<"players">) =>
      result.targetSources
        .filter((s) => s.targetId === id)
        .map((s) => s.syncSource ?? "mlb")
        .sort();
    expect(sourcesOf(mlbOnly)).toEqual(["mlb"]);
    expect(sourcesOf(nflOnly)).toEqual(["nflverse"]);
    expect(sourcesOf(both)).toEqual(["mlb", "nflverse"]);
    expect(sourcesOf(deadNfl)).toEqual(["mlb"]);
    // An MLB entry carries no `syncSource` key at all, as its row does not.
    expect(result.targetSources.find((s) => s.targetId === mlbOnly)).toEqual({ targetId: mlbOnly });
  });

  test("rows of a counted target cost no target read, and a dead target is read once", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const live = await seedPlayer(t, sportId, "Quill Counted");
    const dead = await seedPlayer(t, sportId, "Quill Deadtwice");
    await insertRows(t, [
      { kind: "playerName", targetId: live, mlbName: "Quill Renamed" },
      { kind: "playerBirthDate", targetId: live, mlbBirthDate: "1990-01-02" },
      { kind: "playerName", targetId: dead, mlbName: "Quill Deadtwice" },
      // A second row for `dead` that also does not hold (NB has the same date).
      { kind: "playerBirthDate", targetId: dead, mlbBirthDate: "1990-01-02" },
      {
        kind: "playerIdentity",
        targetId: live,
        reason: "nameTie",
        mlbamId: 900778,
        mlbName: "Quill Counted",
        otherPlayerIds: [],
      },
    ]);
    await t.run(async (ctx) => ctx.db.patch(dead, { birthDate: "1990-01-02", birthYear: 1990 }));

    const handler = (pendingTargets as unknown as {
      _handler: (c: unknown, a: { screen: "players" }) => Promise<{
        targetIds: string[];
        targetSources: Array<{ targetId: string; syncSource?: string }>;
        capped: boolean;
      }>;
    })._handler;
    const reads: string[] = [];
    const result = await t.withIdentity(ADMIN).run(async (ctx) => {
      const db = new Proxy(ctx.db, {
        get(target, prop, receiver) {
          if (prop === "get") {
            return (id: string) => {
              reads.push(id);
              return (target.get as (i: string) => unknown)(id);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      return handler({ ...ctx, db, auth: ctx.auth }, { screen: "players" });
    });
    expect(result).toEqual({ targetIds: [live], targetSources: [{ targetId: live }], capped: false });
    // One read for `live` (its two later rows are skipped), one for `dead` (cached for its second row).
    expect(reads.filter((id) => id === live)).toHaveLength(1);
    expect(reads.filter((id) => id === dead)).toHaveLength(1);
  });

  test("the scan budget (250 rows, shared by the kinds) makes the answer a floor", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    // Dead rows only: they never reach 100 targets, so only the budget can cap.
    const dead = async (kind: "playerName" | "playerBirthDate", n: number, tag: string) => {
      const rows: Array<Record<string, unknown>> = [];
      for (let i = 0; i < n; i++) {
        const id = await seedPlayer(t, sportId, `Quill ${tag}${i}`, { birthDate: "1990-01-02", birthYear: 1990 });
        rows.push(
          kind === "playerName"
            ? { kind, targetId: id, mlbName: `Quill ${tag}${i}` }
            : { kind, targetId: id, mlbBirthDate: "1990-01-02" },
        );
      }
      await insertRows(t, rows);
    };
    await dead("playerName", 200, "Alpha");
    await dead("playerBirthDate", 50, "Beta");
    // Exactly the budget: everything was examined, so it is not a floor.
    expect(await targetsOf(t)).toEqual({ targetIds: [], targetSources: [], capped: false });
    // One row past it, in the second kind: unexamined rows are left.
    await dead("playerBirthDate", 1, "Gamma");
    expect(await targetsOf(t)).toEqual({ targetIds: [], targetSources: [], capped: true });
  });

  test("the budget is spent by the first kind: rows past it in a later kind are not examined", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const rows: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 250; i++) {
      const id = await seedPlayer(t, sportId, `Quill Spent${i}`);
      rows.push({ kind: "playerName", targetId: id, mlbName: `Quill Spent${i}` }); // dead
    }
    const late = await seedPlayer(t, sportId, "Quill Latecomer");
    rows.push({ kind: "playerBirthDate", targetId: late, mlbBirthDate: "1990-01-02" }); // live, unexamined
    await insertRows(t, rows);
    expect(await targetsOf(t)).toEqual({ targetIds: [], targetSources: [], capped: true });
  });

  test("a non-admin is refused", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.withIdentity(MEMBER).query(api.mlbSyncSuggestions.pendingTargets, { screen: "players" }),
    ).rejects.toThrow(/admin access required/i);
  });
});

// ---------------------------------------------------------------------------
// NEO-699: undo link
// ---------------------------------------------------------------------------

describe("removeSyncLinks and removeSyncLinksPreview (NEO-699, NEO-771)", () => {
  /** Henry Williams, linked to MLB: his date, year and one-season stint came with the link. */
  async function henry(opts: { twoRemovable?: boolean; sameNameOtherSport?: boolean } = {}) {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const oldClub = await seedTeam(t, sportId, "Old Club", 900301);
    const omaha = await seedTeam(t, sportId, "Omaha Storm Chasers", 900302);
    const second = await seedTeam(t, sportId, "Second Club", 900303);
    const indie = await seedTeam(t, sportId, "Indie Nine");
    const stints: Stint[] = [
      { teamId: oldClub, fromYear: 1939, toYear: 1939 },
      { teamId: omaha, fromYear: S, toYear: S },
      { teamId: indie, fromYear: S, toYear: S },
      ...(opts.twoRemovable ? [{ teamId: second, fromYear: S, toYear: S }] : []),
    ];
    const henryId = await seedPlayer(t, sportId, "Henry Williams", {
      birthDate: "2001-09-18",
      birthYear: 2001,
      externalIds: { mlbamId: 900201, wikidataId: "Q42" },
      aliases: ["H Williams"],
      teamYears: stints,
    });
    const namesake = await seedPlayer(t, sportId, "Henry Williams", {
      teamYears: [{ teamId: indie, fromYear: 1995, toYear: 1999 }],
    });
    const hockeyId = opts.sameNameOtherSport ? await seedSport(t, "Hockey") : null;
    const otherSport = hockeyId ? await seedPlayer(t, hockeyId, "Henry Williams") : null;
    return { t, sportId, oldClub, omaha, second, indie, henryId, namesake, otherSport };
  }

  /** The args the client sends: the preview it showed, as the dialog hands them over. */
  async function undoArgs(w: { t: T; henryId: Id<"players"> }) {
    const preview = await w.t
      .withIdentity(ADMIN)
      .query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.henryId });
    return {
      playerId: w.henryId,
      expect: {
        ...(preview?.birthDate !== undefined ? { birthDate: preview.birthDate } : {}),
        stints: (preview?.stints ?? []).map((s) => ({ teamId: s.team._id, fromYear: s.fromYear, toYear: s.toYear })),
      },
    };
  }

  test.each([
    ["his birth date changed", async (w: Awaited<ReturnType<typeof henry>>) =>
      w.t.run(async (ctx) => ctx.db.patch(w.henryId, { birthDate: "2001-09-19" }))],
    ["a stint to remove was added", async (w: Awaited<ReturnType<typeof henry>>) =>
      w.t.run(async (ctx) =>
        ctx.db.patch(w.henryId, {
          teamYears: [
            ...(await ctx.db.get(w.henryId))!.teamYears!,
            { teamId: w.second, fromYear: S, toYear: S },
          ],
        }),
      )],
  ])("refuses with no write when %s since the preview", async (_what, change) => {
    const w = await henry();
    const args = await undoArgs(w);
    await change(w);
    const before = await playerOf(w.t, w.henryId);
    await expect(
      w.t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, args),
    ).rejects.toThrow(/The player changed since you opened this/);
    expect(await playerOf(w.t, w.henryId)).toEqual(before);
    expect(await rowsOf(w.t)).toEqual([]);
  });

  test("refuses with no write when the same number of stints go but one is a different stint", async () => {
    const w = await henry();
    const args = await undoArgs(w);
    // Omaha's one-season stint leaves and a second MLB club's takes its place:
    // still one stint to remove, but not the one the operator was shown.
    await w.t.run(async (ctx) =>
      ctx.db.patch(w.henryId, {
        teamYears: [
          { teamId: w.oldClub, fromYear: 1939, toYear: 1939 },
          { teamId: w.second, fromYear: S, toYear: S },
          { teamId: w.indie, fromYear: S, toYear: S },
        ],
      }),
    );
    const before = await playerOf(w.t, w.henryId);
    await expect(
      w.t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, args),
    ).rejects.toThrow(/The player changed since you opened this/);
    expect(await playerOf(w.t, w.henryId)).toEqual(before);
    expect(await rowsOf(w.t)).toEqual([]);
  });

  test("the re-raised question's choices come from the baseball sport, as the nightly's do", async () => {
    const w = await henry({ sameNameOtherSport: true });
    // Henry sits in a non-baseball sport row; the namesake stays in baseball.
    const other = await seedSport(w.t, "Football");
    await w.t.run(async (ctx) => ctx.db.patch(w.henryId, { sportId: other }));
    await w.t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    const [question] = await identityRowsOf(w.t);
    expect(question.otherPlayerIds).toEqual([w.namesake]);
  });

  test("clears the MLB id, the Wikidata id, date, year and the one-season MLB stint; keeps the rest", async () => {
    const w = await henry();
    const before = await playerOf(w.t, w.henryId);
    const result = await w.t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    expect(result.status).toBe("removed");

    const after = await playerOf(w.t, w.henryId);
    expect(after?.externalIds).toBeUndefined();
    expect(after?.birthDate).toBeUndefined();
    expect(after?.birthYear).toBeUndefined();
    expect(after?.teamYears).toEqual([
      { teamId: w.oldClub, fromYear: 1939, toYear: 1939 },
      { teamId: w.indie, fromYear: S, toYear: S },
    ]);
    // Aliases and the name are left as they are.
    expect(after?.aliases).toEqual(["H Williams"]);
    expect(after?.name).toBe("Henry Williams");
    expect(after!.lastUpdated).toBeGreaterThan(before!.lastUpdated);
  });

  test("drops externalIds altogether when the MLB id was the only one", async () => {
    const w = await henry();
    await w.t.run(async (ctx) => ctx.db.patch(w.henryId, { externalIds: { mlbamId: 900201 } }));
    await w.t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    expect((await playerOf(w.t, w.henryId))?.externalIds).toBeUndefined();
  });

  test("a year that disagrees with the date stays, and nothing is written to teamYears when no stint goes", async () => {
    const w = await henry();
    await w.t.run(async (ctx) =>
      ctx.db.patch(w.henryId, { birthYear: 2000, teamYears: [{ teamId: w.indie, fromYear: S, toYear: S }] }),
    );
    await w.t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    const after = await playerOf(w.t, w.henryId);
    expect(after?.birthDate).toBeUndefined();
    expect(after?.birthYear).toBe(2000);
    expect(after?.teamYears).toEqual([{ teamId: w.indie, fromYear: S, toYear: S }]);
  });

  test("removing the only stint leaves the player with no career", async () => {
    const w = await henry();
    await w.t.run(async (ctx) => ctx.db.patch(w.henryId, { teamYears: [{ teamId: w.omaha, fromYear: S, toYear: S }] }));
    await w.t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    expect((await playerOf(w.t, w.henryId))?.teamYears).toBeUndefined();
  });

  test("raises a nameTie question on him, with the same-name players of his sport and the cleared date", async () => {
    const w = await henry({ sameNameOtherSport: true });
    const result = await w.t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    expect(result).toEqual({ status: "removed", asked: true });

    const asks = await identityRowsOf(w.t);
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({
      reason: "nameTie",
      targetId: w.henryId,
      mlbamId: 900201,
      season: S,
      mlbName: "Henry Williams",
      mlbBirthDate: "2001-09-18",
      otherPlayerIds: [w.namesake], // not himself, not the hockey player
      rosterTeamId: w.omaha, // exactly one stint was removed
    });
  });

  test("two removed stints raise the question without a roster team", async () => {
    const w = await henry({ twoRemovable: true });
    await w.t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    const [ask] = await identityRowsOf(w.t);
    expect(ask.rosterTeamId).toBeUndefined();
    const after = await playerOf(w.t, w.henryId);
    expect(after?.teamYears?.map((s) => s.teamId)).toEqual([w.oldClub, w.indie]);
  });

  test("no removed stint raises the question without a roster team, and no date leaves out mlbBirthDate", async () => {
    const w = await henry();
    await w.t.run(async (ctx) =>
      ctx.db.patch(w.henryId, { birthDate: undefined, birthYear: undefined, teamYears: [] }),
    );
    await w.t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    const [ask] = await identityRowsOf(w.t);
    expect(ask.rosterTeamId).toBeUndefined();
    expect(ask.mlbBirthDate).toBeUndefined();
  });

  test("deletes his playerName rows and the MLB-dated playerBirthDate rows, and nobody else's", async () => {
    const w = await henry();
    const other = await seedPlayer(w.t, w.sportId, "Other Person", { birthDate: "1990-01-02", birthYear: 1990 });
    await w.t.run(async (ctx) => {
      await ctx.db.insert("mlbSyncSuggestions", {
        kind: "playerName", targetId: w.henryId, season: S, updatedAt: 1, mlbName: "Hank Williams",
      });
      await ctx.db.insert("mlbSyncSuggestions", {
        kind: "playerBirthDate", targetId: w.henryId, season: S, updatedAt: 1, mlbBirthDate: "2001-09-19",
      });
      await ctx.db.insert("mlbSyncSuggestions", {
        kind: "playerName", targetId: other, season: S, updatedAt: 1, mlbName: "Other Persona",
      });
    });
    await w.t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    const rows = await rowsOf(w.t);
    expect(rows.filter((r) => r.targetId === w.henryId).map((r) => r.kind)).toEqual(["playerIdentity"]);
    expect(rows.filter((r) => r.targetId === other)).toHaveLength(1);
  });

  test("re-reads the birth-year question: a year with no date raises none, and an own-year row goes", async () => {
    const w = await henry();
    await w.t.run(async (ctx) => {
      // The operator-own question (no MLB date): his year disagrees with his date.
      await ctx.db.patch(w.henryId, { birthYear: 2000 });
      await ctx.db.insert("mlbSyncSuggestions", {
        kind: "playerBirthDate", targetId: w.henryId, season: S, updatedAt: 1,
      });
    });
    await w.t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    const rows = await rowsOf(w.t);
    expect(rows.filter((r) => r.kind === "playerBirthDate")).toEqual([]);
  });

  test("notLinked when he holds no link of any kind, and nothing is written", async () => {
    const w = await henry();
    await w.t.run(async (ctx) => ctx.db.patch(w.henryId, { externalIds: undefined }));
    const before = await playerOf(w.t, w.henryId);
    const result = await w.t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    expect(result).toEqual({ status: "notLinked", asked: false });
    expect(await playerOf(w.t, w.henryId)).toEqual(before);
    expect(await rowsOf(w.t)).toEqual([]);
  });

  test("a Wikidata id alone is a link: the preview is empty, the id comes off and no question is raised", async () => {
    const w = await henry();
    await w.t.run(async (ctx) =>
      ctx.db.patch(w.henryId, {
        externalIds: { wikidataId: "Q42" },
        birthDate: undefined,
        birthYear: undefined,
        teamYears: [{ teamId: w.oldClub, fromYear: 1939, toYear: 1939 }],
      }),
    );
    const admin = w.t.withIdentity(ADMIN);
    const preview = await admin.query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.henryId });
    expect(preview).toEqual({ stints: [] });
    const result = await admin.mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    expect(result).toEqual({ status: "removed", asked: false });
    const after = await playerOf(w.t, w.henryId);
    expect(after?.externalIds).toBeUndefined();
    expect(after?.teamYears).toEqual([{ teamId: w.oldClub, fromYear: 1939, toYear: 1939 }]);
    expect(await rowsOf(w.t)).toEqual([]);
  });

  test("asked is false when another player still holds the id (the question is stored, but it does not stand)", async () => {
    const w = await henry();
    await seedPlayer(w.t, w.sportId, "Henry Williamson", { externalIds: { mlbamId: 900201 } });
    const result = await w.t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    expect(result).toEqual({ status: "removed", asked: false });
    expect((await playerOf(w.t, w.henryId))?.externalIds).toBeUndefined();
  });

  test.each([
    ["an anonymous caller", undefined, /not authenticated/i],
    ["a signed-in non-admin", MEMBER, /admin access required/i],
  ] as const)("%s is refused and every row is left alone", async (_who, identity, error) => {
    const w = await henry();
    const before = await playerOf(w.t, w.henryId);
    const caller = identity ? w.t.withIdentity(identity) : w.t;
    await expect(caller.mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w))).rejects.toThrow(error);
    await expect(caller.query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.henryId })).rejects.toThrow(error);
    expect(await playerOf(w.t, w.henryId)).toEqual(before);
    expect(await rowsOf(w.t)).toEqual([]);
  });

  test("the preview lists what the mutation then takes, and carries no MLB id", async () => {
    const w = await henry();
    const admin = w.t.withIdentity(ADMIN);
    const preview = await admin.query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.henryId });
    expect(preview).toMatchObject({
      birthDate: "2001-09-18",
      birthYear: 2001,
      stints: [{ team: { name: "Omaha Storm Chasers" }, fromYear: S, toYear: S }],
    });
    expect(JSON.stringify(preview)).not.toContain("900201");
    expect(JSON.stringify(preview)).not.toContain("mlbamId");

    const before = await playerOf(w.t, w.henryId);
    await admin.mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    const after = await playerOf(w.t, w.henryId);
    // Agreement: exactly the previewed date, year and stints are gone, nothing more.
    expect(before?.birthDate).toBe(preview!.birthDate);
    expect(before?.birthYear).toBe(preview!.birthYear);
    expect(after?.birthDate).toBeUndefined();
    expect(after?.birthYear).toBeUndefined();
    const goneTeams = before!.teamYears!
      .filter((s) => !after!.teamYears!.some((k) => k.teamId === s.teamId && k.fromYear === s.fromYear))
      .map((s) => s.teamId);
    expect(goneTeams).toEqual([w.omaha]);
    expect(preview!.stints).toHaveLength(goneTeams.length);
  });

  test("the preview leaves out a kept year and has no stints when none go", async () => {
    const w = await henry();
    await w.t.run(async (ctx) =>
      ctx.db.patch(w.henryId, { birthYear: 2000, teamYears: [{ teamId: w.indie, fromYear: S, toYear: S }] }),
    );
    const preview = await w.t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.henryId });
    expect(preview).toEqual({ birthDate: "2001-09-18", stints: [] });
  });

  test("the preview is null when he holds no link, and writes nothing", async () => {
    const w = await henry();
    expect(
      await w.t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId: w.namesake }),
    ).toBeNull();
  });

  test("nothing in the undo's returns carries the MLB id", async () => {
    const w = await henry();
    const admin = w.t.withIdentity(ADMIN);
    const result = await admin.mutation(api.mlbSyncSuggestions.removeSyncLinks, await undoArgs(w));
    expect(JSON.stringify(result)).not.toContain("900201");
    const list = await admin.query(api.mlbSyncSuggestions.forTarget, { targetId: w.henryId });
    expect(JSON.stringify(list)).not.toContain("900201");
    expect(JSON.stringify(list)).not.toContain("mlbamId");
    expect(JSON.stringify(list)).not.toContain("externalIds");
  });
});

// ---------------------------------------------------------------------------
// NEO-697: candidate careers
// ---------------------------------------------------------------------------

describe("candidate careers in a Who-is-this question (NEO-697)", () => {
  async function world(stintCount: number) {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const roster = await seedTeam(t, sportId, "Roster Nine", 900401);
    const teams: Id<"teams">[] = [];
    for (let i = 0; i < Math.max(stintCount, 1); i++) teams.push(await seedTeam(t, sportId, `Club ${i}`));
    const career = (n: number): Stint[] =>
      Array.from({ length: n }, (_, i) => ({ teamId: teams[i % teams.length], fromYear: 1950 + i, toYear: 1950 + i }));
    const target = await seedPlayer(t, sportId, "Quill Ferrant", { birthYear: 1991, teamYears: career(stintCount) });
    const candidate = await seedPlayer(t, sportId, "Quill Ferrant", {
      birthYear: 1992,
      birthDate: "1992-03-04",
      teamYears: career(stintCount),
    });
    await upsert(t, {
      kind: "playerIdentity",
      targetId: target,
      season: S,
      reason: "nameTie",
      mlbamId: 900500,
      mlbName: "Quill Ferrant",
      otherPlayerIds: [candidate],
      rosterTeamId: roster,
    });
    return { t, target, candidate, roster };
  }

  test("forTarget carries the target's and each candidate's stints, with team labels and years", async () => {
    const w = await world(3);
    const [view] = await w.t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.forTarget, { targetId: w.target });
    expect(view.targetStints).toHaveLength(3);
    expect(view.targetMoreStints).toBeUndefined();
    expect(view.targetStints![0]).toMatchObject({ team: { name: "Club 0" }, fromYear: 1950, toYear: 1950 });
    const [other] = view.otherPlayers!;
    expect(other).toMatchObject({ _id: w.candidate, birthYear: 1992, birthDate: "1992-03-04" });
    expect(other.stints).toHaveLength(3);
    expect(other.moreStints).toBeUndefined();
  });

  test("forTarget caps a career at 20 and says how many more", async () => {
    const w = await world(25);
    const [view] = await w.t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.forTarget, { targetId: w.target });
    expect(view.targetStints).toHaveLength(20);
    expect(view.targetMoreStints).toBe(5);
    expect(view.otherPlayers![0].stints).toHaveLength(20);
    expect(view.otherPlayers![0].moreStints).toBe(5);
  });

  test("exactly 20 stints is not truncated", async () => {
    const w = await world(20);
    const [view] = await w.t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.forTarget, { targetId: w.target });
    expect(view.targetStints).toHaveLength(20);
    expect(view.targetMoreStints).toBeUndefined();
  });

  test("a player with no career carries an empty list, not a missing one", async () => {
    const w = await world(0);
    await w.t.run(async (ctx) => {
      await ctx.db.patch(w.target, { teamYears: undefined });
    });
    const [view] = await w.t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.forTarget, { targetId: w.target });
    expect(view.targetStints).toEqual([]);
  });

  test("listPending views carry no stints", async () => {
    const w = await world(3);
    const list = await w.t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.listPending, { screen: "players" });
    const view = list.rows.find((r) => r.kind === "playerIdentity")!;
    expect(view.targetStints).toBeUndefined();
    expect(view.targetMoreStints).toBeUndefined();
    expect(view.otherPlayers![0].stints).toBeUndefined();
    expect(view.otherPlayers![0].moreStints).toBeUndefined();
    // The other additions still travel on the list.
    expect(view.otherPlayers![0].birthDate).toBe("1992-03-04");
    expect(view.targetNameNormalized).toBe(normalizePlayerName("Quill Ferrant"));
  });

  test("the views carry nothing of the MLB id", async () => {
    const w = await world(3);
    const admin = w.t.withIdentity(ADMIN);
    const everything = JSON.stringify([
      await admin.query(api.mlbSyncSuggestions.forTarget, { targetId: w.target }),
      await admin.query(api.mlbSyncSuggestions.listPending, { screen: "players" }),
    ]);
    expect(everything).not.toContain("900500");
    expect(everything).not.toContain("900401");
    expect(everything).not.toContain("mlbamId");
    expect(everything).not.toContain("externalIds");
  });
});

// ---------------------------------------------------------------------------
// NEO-700: what the review search reads
// ---------------------------------------------------------------------------

describe("the fields the Needs review filter reads (NEO-700)", () => {
  test("a player view carries the normalized name and the home sport then the additional sports", async () => {
    const t = convexTest(schema, modules);
    const baseball = await seedSport(t);
    const hockey = await seedSport(t, "Hockey");
    const p = await seedPlayer(t, baseball, "Quill Ferrant");
    await t.run(async (ctx) => ctx.db.insert("playerSports", { playerId: p, sportId: hockey, nameNormalized: normalizePlayerName("Quill Ferrant") }));
    await upsert(t, { kind: "playerName", targetId: p, season: S, mlbName: "Quill Renamed" });
    const list = await t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.listPending, { screen: "players" });
    expect(list.rows[0].targetNameNormalized).toBe(normalizePlayerName("Quill Ferrant"));
    expect(list.rows[0].targetSportIds).toEqual([baseball, hockey]);
  });

  test("a team view carries the normalized name, its league and its aliases", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const league = await t.run(async (ctx) =>
      ctx.db.insert("leagues", {
        name: "Test League", nameNormalized: "test league", sportId, level: "major", lastUpdated: 1,
      }),
    );
    const team = await t.run(async (ctx) =>
      ctx.db.insert("teams", {
        name: "Padres",
        nameNormalized: normalizeTeamName("Padres"),
        sportId,
        leagueId: league,
        aliases: ["Friars"],
        lastUpdated: 1,
      }),
    );
    await upsert(t, { kind: "teamName", targetId: team, season: S, mlbName: "Sailors" });
    const [view] = (await t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.listPending, { screen: "teams" })).rows;
    expect(view).toMatchObject({
      targetNameNormalized: normalizeTeamName("Padres"),
      targetLeagueId: league,
      targetAliases: ["Friars"],
    });
  });
});

// ---------------------------------------------------------------------------
// The seedMyTestMlbFields team MLB id seam (NEO-701 E2E)
// ---------------------------------------------------------------------------

describe("testing.seedMyTestMlbFields: a team's MLB id", () => {
  test("plants a fixture MLB id on a team without touching its parent clubs", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const team = await seedTeam(t, sportId, "Toledo Mud Hens");
    await t.withIdentity(ADMIN).mutation(api.testing.seedMyTestMlbFields, {
      team: { name: "Toledo Mud Hens", mlbamId: 900123 },
    });
    const row = await t.run(async (ctx) => ctx.db.get(team));
    expect(row?.externalIds?.mlbamId).toBe(900123);
    expect(row?.parentClubs).toBeUndefined();
  });

  test("refuses a real-range team MLB id and never replaces a real one, writing nothing", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const fresh = await seedTeam(t, sportId, "Toledo Mud Hens");
    const real = await seedTeam(t, sportId, "Real Club", 660271);
    const admin = t.withIdentity(ADMIN);
    await expect(
      admin.mutation(api.testing.seedMyTestMlbFields, { team: { name: "Toledo Mud Hens", mlbamId: 899999 } }),
    ).rejects.toThrow(/900000 or higher/);
    await expect(
      admin.mutation(api.testing.seedMyTestMlbFields, { team: { name: "Real Club", mlbamId: 900124 } }),
    ).rejects.toThrow(/real MLB id/);
    expect((await t.run(async (ctx) => ctx.db.get(fresh)))?.externalIds).toBeUndefined();
    expect((await t.run(async (ctx) => ctx.db.get(real)))?.externalIds?.mlbamId).toBe(660271);
  });

  test("refuses a team MLB id that is not a safe integer, writing nothing", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const fresh = await seedTeam(t, sportId, "Toledo Mud Hens");
    const admin = t.withIdentity(ADMIN);
    for (const bad of [900000.5, 2 ** 60]) {
      await expect(
        admin.mutation(api.testing.seedMyTestMlbFields, { team: { name: "Toledo Mud Hens", mlbamId: bad } }),
      ).rejects.toThrow(/900000 or higher/);
    }
    expect((await t.run(async (ctx) => ctx.db.get(fresh)))?.externalIds).toBeUndefined();
  });
});
