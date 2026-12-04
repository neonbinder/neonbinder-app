/**
 * NEO-725 — the one-off that answers open identity questions the age rule
 * settles (Jason, 2026-12-03: "if the year of their birth is not at last 15
 * years before the stint then it cannot be that player and if that leaves
 * nobody in NB as a possible match then automatically create a new player and
 * take them out of the list of questions to answer").
 *
 * Season 2026: a candidate born 2011 or earlier may be the player; 2012 or
 * later is ruled out. Every test asserts the rows left behind, not a status.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import {
  AGE_RULE_NAMESAKE_BOUND,
  upsertSuggestion,
  type MlbSyncSuggestionDraft,
} from "./mlbSyncSuggestions";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const S = 2026;
const CONFIRM = "RESOLVE AGE-RULED IDENTITIES";
type T = ReturnType<typeof convexTest>;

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

const seedTeam = (t: T, sportId: Id<"selectorOptions">) =>
  t.run(async (ctx) =>
    ctx.db.insert("teams", {
      name: "Hounds",
      nameNormalized: normalizeTeamName("Hounds"),
      sportId,
      lastUpdated: 1_700_000_000_000,
    }),
  );

const seedPlayer = (
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: { birthYear?: number; mlbamId?: number } = {},
) =>
  t.run(async (ctx) =>
    ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.birthYear !== undefined ? { birthYear: extra.birthYear } : {}),
      ...(extra.mlbamId !== undefined ? { externalIds: { mlbamId: extra.mlbamId } } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );

/** `count` more players answering to `name`, each born `birthYear`, in one transaction. */
const seedNamesakes = (
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  count: number,
  birthYear: number,
) =>
  t.run(async (ctx) => {
    const ids: Id<"players">[] = [];
    for (let i = 0; i < count; i++) {
      ids.push(
        await ctx.db.insert("players", {
          name,
          nameNormalized: normalizePlayerName(name),
          sportId,
          birthYear,
          lastUpdated: 1_700_000_000_000,
        }),
      );
    }
    return ids;
  });

type IdentityDraft = Extract<MlbSyncSuggestionDraft, { kind: "playerIdentity" }>;
const raise = (
  t: T,
  targetId: Id<"players">,
  over: Partial<IdentityDraft> & Pick<IdentityDraft, "mlbamId" | "mlbName">,
) =>
  t.run(async (ctx) =>
    upsertSuggestion(ctx, {
      kind: "playerIdentity",
      targetId,
      season: S,
      reason: "nameTie",
      otherPlayerIds: [],
      ...over,
    }),
  );

const rowsOf = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const playersOf = (t: T) => t.run(async (ctx) => ctx.db.query("players").collect());
const byMlbam = (t: T, mlbamId: number) =>
  t.run(async (ctx) =>
    (await ctx.db.query("players").collect()).filter((p) => p.externalIds?.mlbamId === mlbamId),
  );

const run = (t: T, args: { confirm?: string; cursor?: string } = {}) =>
  t.action(internal.mlbSyncSuggestions.resolveIdentitiesRuledOutByAge, args);

/** A world with one row per verdict the dry run can reach. */
async function world(t: T) {
  const sportId = await seedSport(t);
  const hockey = await seedSport(t, "Hockey");
  const teamId = await seedTeam(t, sportId);

  // Eligible: a name tie whose every candidate is born after 2011.
  const tieA = await seedPlayer(t, sportId, "Quill Ferrant", { birthYear: 2012 });
  const tieB = await seedPlayer(t, sportId, "Quill Ferrante", { birthYear: 2013 });
  await raise(t, tieA, {
    mlbamId: 7701,
    mlbName: "Quill Ferrant",
    otherPlayerIds: [tieB],
    rosterTeamId: teamId,
  });

  // Eligible: the lone candidate is linked to someone else (holdsOtherId).
  const other = await seedPlayer(t, sportId, "Rook Delacroix", { birthYear: 2014, mlbamId: 555 });
  await raise(t, other, {
    reason: "holdsOtherId",
    mlbamId: 7702,
    mlbName: "Rook Delacroix",
    rosterTeamId: teamId,
  });

  // candidatePossible: born exactly season - 15.
  const edge = await seedPlayer(t, sportId, "Sable Orrin", { birthYear: 2011 });
  await raise(t, edge, { mlbamId: 7703, mlbName: "Sable Orrin", rosterTeamId: teamId });

  // candidateUndated.
  const undated = await seedPlayer(t, sportId, "Tamsin Wick");
  await raise(t, undated, { mlbamId: 7704, mlbName: "Tamsin Wick", rosterTeamId: teamId });

  // idHeldTwice.
  const twiceA = await seedPlayer(t, sportId, "Ulric Fenn", { birthYear: 2012, mlbamId: 7705 });
  const twiceB = await seedPlayer(t, sportId, "Ulric Fen", { birthYear: 2012, mlbamId: 7705 });
  await raise(t, twiceA, {
    reason: "idHeldTwice",
    mlbamId: 7705,
    mlbName: "Ulric Fenn",
    otherPlayerIds: [twiceB],
    rosterTeamId: teamId,
  });

  // holderOutsideSport.
  const puck = await seedPlayer(t, hockey, "Vance Puck", { birthYear: 2012, mlbamId: 7706 });
  await raise(t, puck, {
    reason: "holderOutsideSport",
    mlbamId: 7706,
    mlbName: "Vance Puck",
    rosterTeamId: teamId,
  });

  // noStint: no roster team, and a draft pick.
  const noTeam = await seedPlayer(t, sportId, "Wren Aldous", { birthYear: 2012 });
  await raise(t, noTeam, { mlbamId: 7707, mlbName: "Wren Aldous" });
  const draft = await seedPlayer(t, sportId, "Xan Pryor", { birthYear: 2012 });
  await raise(t, draft, {
    mlbamId: 7708,
    mlbName: "Xan Pryor",
    rosterTeamId: teamId,
    source: "draft",
  });

  // listFull: the row already lists as many players as it may.
  const crowd: Id<"players">[] = [];
  for (let i = 0; i < 16; i++) {
    crowd.push(await seedPlayer(t, sportId, `Yarrow Crowd ${String.fromCharCode(97 + i)}`, { birthYear: 2012 }));
  }
  const lead = await seedPlayer(t, sportId, "Yarrow Lead", { birthYear: 2012 });
  await raise(t, lead, {
    mlbamId: 7709,
    mlbName: "Yarrow Lead",
    otherPlayerIds: crowd,
    rosterTeamId: teamId,
  });

  // listFull: the live scan came back full (a leg at the bound).
  const lone = await seedPlayer(t, sportId, "Zephyr Moss", { birthYear: 2012 });
  await seedNamesakes(t, sportId, "Zephyr Moss", AGE_RULE_NAMESAKE_BOUND - 1, 2012);
  await raise(t, lone, { mlbamId: 7710, mlbName: "Zephyr Moss", rosterTeamId: teamId });

  // stale: somebody took the id after the row was raised.
  const stale = await seedPlayer(t, sportId, "Acacia Rune", { birthYear: 2012 });
  await raise(t, stale, { mlbamId: 7711, mlbName: "Acacia Rune", rosterTeamId: teamId });
  await t.run(async (ctx) => ctx.db.patch(stale, { externalIds: { mlbamId: 7711 } }));

  // candidatePossible: a namesake created AFTER the row was raised passes the rule.
  const early = await seedPlayer(t, sportId, "Bryn Calder", { birthYear: 2012 });
  await raise(t, early, { mlbamId: 7712, mlbName: "Bryn Calder", rosterTeamId: teamId });
  await seedPlayer(t, sportId, "Bryn Calder", { birthYear: 1990 });

  return { sportId, teamId, tieA, tieB, other };
}

describe("dry run", () => {
  test("writes nothing, counts every skip reason, lists the eligible rows without the MLB id", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    const rowsBefore = await rowsOf(t);
    const playersBefore = await playersOf(t);

    const out = await run(t);

    expect(out).toMatchObject({
      mode: "dryRun",
      scanned: 12,
      eligible: 2,
      isDone: true,
      skipped: {
        candidatePossible: 2,
        candidateUndated: 1,
        idHeldTwice: 1,
        holderOutsideSport: 1,
        noStint: 2,
        listFull: 2,
        stale: 1,
      },
    });
    expect(out.cursor).toBeUndefined();
    expect(out.sample?.map((r) => r.mlbName).sort()).toEqual(["Quill Ferrant", "Rook Delacroix"]);
    const tie = out.sample?.find((r) => r.mlbName === "Quill Ferrant");
    expect(tie).toMatchObject({ season: S });
    expect([...(tie?.candidateBirthYears ?? [])].sort()).toEqual([2012, 2013]);
    // Never the MLB id, in any shape.
    expect(JSON.stringify(out)).not.toMatch(/mlbam|77\d\d/i);

    expect(await rowsOf(t)).toEqual(rowsBefore);
    expect(await playersOf(t)).toEqual(playersBefore);
  });

  test("the page is capped at 50 rows", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.query(internal.mlbSyncSuggestions.identityAgeRulePage, { cursor: null, numItems: 51 }),
    ).rejects.toThrow(/numItems/);
  });
});

describe("apply", () => {
  test("refuses without the flag, and with a wrong confirm; nothing changes", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    const rowsBefore = await rowsOf(t);
    const playersBefore = await playersOf(t);

    await expect(run(t, { confirm: CONFIRM })).rejects.toThrow(/ALLOW_IDENTITY_AGE_RESOLVE/);
    vi.stubEnv("ALLOW_IDENTITY_AGE_RESOLVE", "true");
    await expect(run(t, { confirm: "resolve age-ruled identities" })).rejects.toThrow(/confirm/);
    await expect(run(t, { confirm: "" })).rejects.toThrow(/confirm/);
    vi.stubEnv("ALLOW_IDENTITY_AGE_RESOLVE", "false");
    await expect(run(t, { confirm: CONFIRM })).rejects.toThrow(/ALLOW_IDENTITY_AGE_RESOLVE/);

    expect(await rowsOf(t)).toEqual(rowsBefore);
    expect(await playersOf(t)).toEqual(playersBefore);
  });

  test("the mutation refuses on its own without the flag", async () => {
    const t = convexTest(schema, modules);
    const { tieA } = await world(t);
    const row = (await rowsOf(t)).find((r) => r.targetId === tieA)!;
    await expect(
      t.mutation(internal.mlbSyncSuggestions.applyIdentityAgeRuleOne, { suggestionId: row._id }),
    ).rejects.toThrow(/ALLOW_IDENTITY_AGE_RESOLVE/);
    expect(await rowsOf(t)).toContainEqual(row);
  });

  test("answers a nameTie and a holdsOtherId row with a new player and the stint; leaves the rest asked", async () => {
    vi.stubEnv("ALLOW_IDENTITY_AGE_RESOLVE", "true");
    const t = convexTest(schema, modules);
    const { teamId, tieA, tieB, other } = await world(t);
    const playersBefore = await playersOf(t);
    const rowsBefore = await rowsOf(t);

    const out = await run(t, { confirm: CONFIRM });

    expect(out).toMatchObject({
      mode: "apply",
      eligible: 2,
      created: 2,
      failed: [],
      skippedAtApply: {},
      isDone: true,
    });

    // nameTie: a player holds the id with the (team, season) stint.
    const [tiePlayer] = await byMlbam(t, 7701);
    expect(tiePlayer).toMatchObject({
      name: "Quill Ferrant",
      externalIds: { mlbamId: 7701 },
      teamYears: [{ teamId, fromYear: S, toYear: S }],
    });
    expect([tieA, tieB]).not.toContain(tiePlayer._id);
    // holdsOtherId: the player keeping the other id is untouched.
    const [otherPlayer] = await byMlbam(t, 7702);
    expect(otherPlayer).toMatchObject({
      name: "Rook Delacroix",
      externalIds: { mlbamId: 7702 },
      teamYears: [{ teamId, fromYear: S, toYear: S }],
    });
    expect(otherPlayer._id).not.toBe(other);
    expect(await t.run(async (ctx) => ctx.db.get(other))).toMatchObject({ externalIds: { mlbamId: 555 } });

    // Every identity row for those two ids is gone; every other row stays.
    const left = await rowsOf(t);
    expect(left).toHaveLength(rowsBefore.length - 2);
    expect(left.some((r) => r.kind === "playerIdentity" && [7701, 7702].includes(r.mlbamId))).toBe(false);
    expect(await playersOf(t)).toHaveLength(playersBefore.length + 2);
  });

  test("a second run is a no-op", async () => {
    vi.stubEnv("ALLOW_IDENTITY_AGE_RESOLVE", "true");
    const t = convexTest(schema, modules);
    await world(t);
    await run(t, { confirm: CONFIRM });
    const rowsAfter = await rowsOf(t);
    const playersAfter = await playersOf(t);

    const again = await run(t, { confirm: CONFIRM });
    expect(again).toMatchObject({ mode: "apply", eligible: 0, created: 0, failed: [], isDone: true });
    expect(await rowsOf(t)).toEqual(rowsAfter);
    expect(await playersOf(t)).toEqual(playersAfter);
    expect((await run(t)).eligible).toBe(0);
  });

  test("a namesake that lands between the dry run and the write keeps the row asked", async () => {
    vi.stubEnv("ALLOW_IDENTITY_AGE_RESOLVE", "true");
    const t = convexTest(schema, modules);
    const { sportId, tieA } = await world(t);
    const row = (await rowsOf(t)).find((r) => r.targetId === tieA)!;
    await seedPlayer(t, sportId, "Quill Ferrant", { birthYear: 1988 });

    const res = await t.mutation(internal.mlbSyncSuggestions.applyIdentityAgeRuleOne, {
      suggestionId: row._id,
    });
    expect(res).toEqual({ status: "skipped", why: "candidatePossible" });
    expect(await byMlbam(t, 7701)).toEqual([]);
    expect(await rowsOf(t)).toContainEqual(row);

    // A row deleted meanwhile is stale, not an error.
    await t.run(async (ctx) => ctx.db.delete(row._id));
    expect(
      await t.mutation(internal.mlbSyncSuggestions.applyIdentityAgeRuleOne, { suggestionId: row._id }),
    ).toEqual({ status: "skipped", why: "stale" });
  });
});

describe("the boundary", () => {
  test("born exactly season - 15 may be the player; one year later is ruled out", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await seedTeam(t, sportId);
    const ok = await seedPlayer(t, sportId, "Cove Harlan", { birthYear: S - 15 });
    await raise(t, ok, { mlbamId: 2001, mlbName: "Cove Harlan", rosterTeamId: teamId });
    const out = await run(t);
    expect(out).toMatchObject({ eligible: 0, skipped: { candidatePossible: 1 } });

    await t.run(async (ctx) => ctx.db.patch(ok, { birthYear: S - 14 }));
    expect(await run(t)).toMatchObject({ eligible: 1, skipped: {} });
  });

  test("one candidate who passes keeps the row asked even when the others are ruled out", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await seedTeam(t, sportId);
    const young = await seedPlayer(t, sportId, "Dale Whitlow", { birthYear: 2013 });
    const old = await seedPlayer(t, sportId, "Dale Whitlowe", { birthYear: 1990 });
    await raise(t, young, {
      mlbamId: 2002,
      mlbName: "Dale Whitlow",
      otherPlayerIds: [old],
      rosterTeamId: teamId,
    });
    const rows: Doc<"mlbSyncSuggestions">[] = await rowsOf(t);
    expect(await run(t)).toMatchObject({ eligible: 0, skipped: { candidatePossible: 1 } });
    expect(await rowsOf(t)).toEqual(rows);
  });
});

describe("every namesake (NEO-725)", () => {
  test("ten namesakes, all born too late, are answered with a new player", async () => {
    vi.stubEnv("ALLOW_IDENTITY_AGE_RESOLVE", "true");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await seedTeam(t, sportId);
    const lead = await seedPlayer(t, sportId, "Hollis Brandt", { birthYear: 2012 });
    await seedNamesakes(t, sportId, "Hollis Brandt", 9, 2013);
    await raise(t, lead, { mlbamId: 3001, mlbName: "Hollis Brandt", rosterTeamId: teamId });

    expect(await run(t)).toMatchObject({ eligible: 1, skipped: {} });
    const out = await run(t, { confirm: CONFIRM });
    expect(out).toMatchObject({ eligible: 1, created: 1, failed: [], skippedAtApply: {} });
    const [made] = await byMlbam(t, 3001);
    expect(made).toMatchObject({ name: "Hollis Brandt", teamYears: [{ teamId, fromYear: S, toYear: S }] });
    expect(await playersOf(t)).toHaveLength(11);
  });

  test("ten namesakes with one who may be the player keep the row asked", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await seedTeam(t, sportId);
    const lead = await seedPlayer(t, sportId, "Ivo Marchetti", { birthYear: 2012 });
    await seedNamesakes(t, sportId, "Ivo Marchetti", 8, 2013);
    // The tenth, past the old cap of 8, is the one who passes.
    await seedNamesakes(t, sportId, "Ivo Marchetti", 1, 1990);
    await raise(t, lead, { mlbamId: 3002, mlbName: "Ivo Marchetti", rosterTeamId: teamId });
    const rows = await rowsOf(t);

    expect(await run(t)).toMatchObject({ eligible: 0, skipped: { candidatePossible: 1 } });
    expect(await rowsOf(t)).toEqual(rows);
  });

  test("an alias namesake past the first 8 is counted", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const teamId = await seedTeam(t, sportId);
    const lead = await seedPlayer(t, sportId, "Jory Valdis", { birthYear: 2012 });
    await seedNamesakes(t, sportId, "Jory Valdis", 9, 2013);
    const aliased = await seedPlayer(t, sportId, "Jorge Valdes", { birthYear: 1990 });
    await t.run(async (ctx) =>
      ctx.db.insert("playerAliases", {
        playerId: aliased,
        sportId,
        aliasNormalized: normalizePlayerName("Jory Valdis"),
      }),
    );
    await raise(t, lead, { mlbamId: 3003, mlbName: "Jory Valdis", rosterTeamId: teamId });
    expect(await run(t)).toMatchObject({ eligible: 0, skipped: { candidatePossible: 1 } });

    // Born too late, the same alias namesake is counted and ruled out.
    await t.run(async (ctx) => ctx.db.patch(aliased, { birthYear: 2014 }));
    const out = await run(t);
    expect(out).toMatchObject({ eligible: 1, skipped: {} });
    expect([...(out.sample?.[0]?.candidateBirthYears ?? [])].sort()).toEqual([
      2012, 2013, 2013, 2013, 2013, 2013, 2013, 2013, 2013, 2013, 2014,
    ]);
  });

  test("a playerSports namesake whose home sport differs is counted", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const hockey = await seedSport(t, "Hockey");
    const teamId = await seedTeam(t, sportId);
    const lead = await seedPlayer(t, sportId, "Kit Aldaine", { birthYear: 2012 });
    await seedNamesakes(t, sportId, "Kit Aldaine", 9, 2013);
    const both = await seedPlayer(t, hockey, "Kit Aldaine", { birthYear: 1990 });
    await t.run(async (ctx) =>
      ctx.db.insert("playerSports", {
        playerId: both,
        sportId,
        nameNormalized: normalizePlayerName("Kit Aldaine"),
      }),
    );
    await raise(t, lead, { mlbamId: 3004, mlbName: "Kit Aldaine", rosterTeamId: teamId });
    expect(await run(t)).toMatchObject({ eligible: 0, skipped: { candidatePossible: 1 } });
  });

  test("a leg at the bound is listFull, whichever leg it is", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const hockey = await seedSport(t, "Hockey");
    const teamId = await seedTeam(t, sportId);
    const name = "Lenore Pike";
    const lead = await seedPlayer(t, sportId, name, { birthYear: 2012 });
    await raise(t, lead, { mlbamId: 3005, mlbName: name, rosterTeamId: teamId });
    expect(await run(t)).toMatchObject({ eligible: 1 });

    // One short of the bound on the alias leg: still read in full, still eligible.
    const aliased = await seedPlayer(t, sportId, "Lenora Pyke", { birthYear: 2013 });
    await t.run(async (ctx) => {
      for (let i = 0; i < AGE_RULE_NAMESAKE_BOUND - 1; i++) {
        await ctx.db.insert("playerAliases", {
          playerId: aliased,
          sportId,
          aliasNormalized: normalizePlayerName(name),
        });
      }
    });
    expect(await run(t)).toMatchObject({ eligible: 1, skipped: {} });

    // The alias leg reaches the bound.
    await t.run(async (ctx) =>
      ctx.db.insert("playerAliases", {
        playerId: aliased,
        sportId,
        aliasNormalized: normalizePlayerName(name),
      }),
    );
    expect(await run(t)).toMatchObject({ eligible: 0, skipped: { listFull: 1 } });

    // The membership leg reaches the bound (a fresh name, so the legs are independent).
    const name2 = "Marlo Quist";
    const lead2 = await seedPlayer(t, sportId, name2, { birthYear: 2012 });
    await raise(t, lead2, { mlbamId: 3006, mlbName: name2, rosterTeamId: teamId });
    const both = await seedPlayer(t, hockey, name2, { birthYear: 2013 });
    await t.run(async (ctx) => {
      for (let i = 0; i < AGE_RULE_NAMESAKE_BOUND; i++) {
        await ctx.db.insert("playerSports", {
          playerId: both,
          sportId,
          nameNormalized: normalizePlayerName(name2),
        });
      }
    });
    expect(await run(t)).toMatchObject({ eligible: 0, skipped: { listFull: 2 } });
  });
});
