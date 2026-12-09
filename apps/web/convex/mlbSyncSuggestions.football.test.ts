/**
 * NEO-771 (S5) — nflverse suggestions in the shared review module: the seed
 * hop, live checks, approve and dismiss on a source-keyed identity question,
 * the source-scoped sweep, and taking a football link off a player.
 *
 * Every test asserts the rows left behind. Ids are synthetic (`00-009xxxx`).
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import { upsertSuggestion } from "./mlbSyncSuggestions";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin", role: "admin" };
const S = new Date().getUTCFullYear();
type T = ReturnType<typeof convexTest>;

beforeEach(() => {
  vi.stubEnv("TESTING_RESET_SECRET", "test-enabled");
  vi.stubEnv("FOOTBALL_SYNC_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Football",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const team = await ctx.db.insert("teams", {
      name: "Fixture Hawks",
      nameNormalized: normalizeTeamName("Fixture Hawks"),
      sportId,
      externalIds: { nflverseTeam: "ATL" },
      lastUpdated: 1_700_000_000_000,
    });
    const player = (name: string, extra: Record<string, unknown> = {}) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalizePlayerName(name),
        sportId,
        lastUpdated: 1_700_000_000_000,
        ...extra,
      });
    const quill = await player("Quill Ferrent");
    const other = await player("Mara Ferrent");
    return { sportId, team, quill, other };
  });
}

const rows = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const slotsOf = (t: T, playerId: Id<"players">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("playerSourceIds").collect())
      .filter((r) => r.playerId === playerId)
      .map((r) => [r.slot, r.value]),
  );

describe("seedMyTestFootballSuggestion", () => {
  test("plants a coach identity question the review reads as nflverse's, with its weeks", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const admin = t.withIdentity(ADMIN);
    const args = {
      kind: "playerIdentity" as const,
      targetName: "Quill Ferrent",
      season: S,
      sourceName: "Quill Ferrent",
      coach: "Quill Ferrent",
      rosterTeamName: "Fixture Hawks",
      source: "manager" as const,
      weeks: { first: 3, last: 9 },
    };
    await admin.mutation(api.testing.seedMyTestFootballSuggestion, args);
    await admin.mutation(api.testing.seedMyTestFootballSuggestion, args);
    expect(await rows(t)).toHaveLength(1);
    const view = await admin.query(api.mlbSyncSuggestions.forTarget, { targetId: w.quill });
    expect(view).toHaveLength(1);
    expect(view[0]).toMatchObject({ kind: "playerIdentity", syncSource: "nflverse", weeks: { first: 3, last: 9 } });
    // The coach key is server-side only.
    expect(JSON.stringify(view)).not.toContain("nflverseCoach");
  });

  test("refuses a gsis id outside the fixture range and a question with no person key", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const admin = t.withIdentity(ADMIN);
    const base = { kind: "playerIdentity" as const, targetName: "Quill Ferrent", season: S, sourceName: "Q F" };
    await expect(
      admin.mutation(api.testing.seedMyTestFootballSuggestion, { ...base, gsisId: "00-0033873" }),
    ).rejects.toThrow(/00-009 range/);
    await expect(admin.mutation(api.testing.seedMyTestFootballSuggestion, base)).rejects.toThrow(/exactly one/);
    expect(await rows(t)).toHaveLength(0);
  });
});

describe("seedMyTestFootballStintLabel", () => {
  const sportConfigOf = (t: T, id: Id<"selectorOptions">) =>
    t.run(async (ctx) => (await ctx.db.get(id))?.sportConfig);

  test("sets the football row's managing-stint label, keeps its other config, and removes it on empty", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.sportId, { sportConfig: { skuCode: "FB" } });
    });
    const admin = t.withIdentity(ADMIN);
    await admin.mutation(api.testing.seedMyTestFootballStintLabel, { label: "  Head coach " });
    expect(await sportConfigOf(t, w.sportId)).toEqual({ skuCode: "FB", managingStintLabel: "Head coach" });
    // A repeat writes nothing.
    const stamp = await t.run(async (ctx) => (await ctx.db.get(w.sportId))?.lastUpdated);
    await admin.mutation(api.testing.seedMyTestFootballStintLabel, { label: "Head coach" });
    expect(await t.run(async (ctx) => (await ctx.db.get(w.sportId))?.lastUpdated)).toBe(stamp);
    await admin.mutation(api.testing.seedMyTestFootballStintLabel, { label: "" });
    expect(await sportConfigOf(t, w.sportId)).toEqual({ skuCode: "FB" });
  });

  test("refuses a label past 40 characters and a deployment with no football row", async () => {
    const t = convexTest(schema, modules);
    const admin = t.withIdentity(ADMIN);
    await expect(
      admin.mutation(api.testing.seedMyTestFootballStintLabel, { label: "Head coach" }),
    ).rejects.toThrow(/needs a football sport row/);
    const w = await seedWorld(t);
    await expect(
      admin.mutation(api.testing.seedMyTestFootballStintLabel, { label: "x".repeat(41) }),
    ).rejects.toThrow(/at most 40 characters/);
    expect(await sportConfigOf(t, w.sportId)).toBeNull();
  });
});

describe("nflverse identity questions", () => {
  const plant = (t: T, gsisId = "00-0090001") =>
    t.withIdentity(ADMIN).mutation(api.testing.seedMyTestFootballSuggestion, {
      kind: "playerIdentity",
      targetName: "Quill Ferrent",
      season: S,
      sourceName: "Quill Ferrent",
      sourceBirthDate: "1999-03-14",
      gsisId,
      otherPlayerNames: ["Mara Ferrent"],
      rosterTeamName: "Fixture Hawks",
    });

  test("approving 'same as' links the gsis id and writes the roster stint", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t);
    const [row] = await rows(t);
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.quill });
    expect(res).toMatchObject({ status: "approved", playerId: w.quill });
    expect(await slotsOf(t, w.quill)).toEqual([["gsisId", "00-0090001"]]);
    const quill = await t.run(async (ctx) => ctx.db.get(w.quill));
    expect(quill?.teamYears).toEqual([{ teamId: w.team, fromYear: S, toYear: S }]);
    expect(quill?.birthDate).toBe("1999-03-14");
    expect(quill?.externalIds?.mlbamId).toBeUndefined();
    expect(await rows(t)).toHaveLength(0);
  });

  test("approving 'new' creates a football player holding the gsis id", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t);
    const [row] = await rows(t);
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: "new" });
    expect(res.status).toBe("approved");
    expect(res.playerId).not.toBe(w.quill);
    expect(await slotsOf(t, res.playerId!)).toEqual([["gsisId", "00-0090001"]]);
    expect(await slotsOf(t, w.quill)).toEqual([]);
  });

  test("a question whose gsis id another player now holds is stale, and the sweep clears it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t);
    const [row] = await rows(t);
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, w.other, "gsisId", "00-0090001");
    });
    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: row._id, choice: w.quill });
    expect(res.status).toBe("stale");
    expect(await slotsOf(t, w.quill)).toEqual([]);

    // The MLB sweep leaves nflverse rows alone; nflverse's own sweep clears it.
    vi.stubEnv("MLB_SYNC_ENABLED", "true");
    await t.mutation(internal.mlbSyncSuggestions.sweepResolved, {});
    expect(await rows(t)).toHaveLength(1);
    const swept = await t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "nflverse" });
    expect(swept.cleared).toBe(1);
    expect(await rows(t)).toHaveLength(0);
  });

  test("the nflverse sweep refuses without its flag", async () => {
    vi.stubEnv("FOOTBALL_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await expect(t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "nflverse" })).rejects.toThrow();
  });

  test("dismissing removes the question and writes nothing else", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await plant(t);
    const [row] = await rows(t);
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: row._id });
    expect(res.status).toBe("dismissed");
    expect(await rows(t)).toHaveLength(0);
    expect(await slotsOf(t, w.quill)).toEqual([]);
  });
});

describe("undoFootballLink", () => {
  async function linked(t: T) {
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, {
        birthDate: "1999-03-14",
        birthYear: 1999,
        teamYears: [{ teamId: w.team, fromYear: S, toYear: S }],
      });
      await linkPlayerSourceId(ctx, w.quill, "gsisId", "00-0090001");
      await linkPlayerSourceId(ctx, w.quill, "espnAthleteId", "9000001");
    });
    return w;
  }

  test("the preview names each linked slot and what taking it off takes back", async () => {
    const t = convexTest(schema, modules);
    const w = await linked(t);
    const preview = await t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.undoFootballLinkPreview, {
      playerId: w.quill,
    });
    expect(preview?.links).toEqual([
      {
        slot: "gsisId",
        // F4: the ESPN id comes off with the NFL player id.
        alsoSlots: ["espnAthleteId"],
        birthDate: "1999-03-14",
        birthYear: 1999,
        stints: [expect.objectContaining({ fromYear: S, toYear: S })],
      },
      { slot: "espnAthleteId", alsoSlots: [], stints: [] },
    ]);
    expect(JSON.stringify(preview)).not.toContain("00-0090001");
    expect(JSON.stringify(preview)).not.toContain("9000001");
  });

  test("taking the gsis id off takes back its data and asks who the roster person is", async () => {
    const t = convexTest(schema, modules);
    const w = await linked(t);
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.undoFootballLink, {
      playerId: w.quill,
      slot: "gsisId",
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.team, fromYear: S, toYear: S }] },
    });
    expect(res).toEqual({ status: "undone", asked: true });
    // F4: the ESPN id written beside it comes off too.
    expect(await slotsOf(t, w.quill)).toEqual([]);
    const quill = await t.run(async (ctx) => ctx.db.get(w.quill));
    expect(quill?.birthDate).toBeUndefined();
    expect(quill?.birthYear).toBeUndefined();
    expect(quill?.teamYears).toBeUndefined();
    const [q] = await rows(t);
    expect(q).toMatchObject({
      kind: "playerIdentity",
      targetId: w.quill,
      syncSource: "nflverse",
      reason: "nameTie",
      sourceId: { slot: "gsisId", value: "00-0090001" },
      rosterTeamId: w.team,
    });
  });

  test("undoes the season the night last read, not the calendar's (F3)", async () => {
    const t = convexTest(schema, modules);
    const w = await linked(t);
    const last = S - 1;
    // The night last read S - 1 (early in the year, before S's roster file):
    // the stint it wrote is S - 1's, and that is what comes off.
    await t.run(async (ctx) => {
      await ctx.db.patch(w.quill, { teamYears: [{ teamId: w.team, fromYear: last, toYear: last }] });
      await ctx.db.insert("footballSyncState", {
        pass: "nflRosters",
        lastRun: {
          startedAt: 1,
          season: last,
          counts: { fetched: 0, created: 0, updated: 0, raised: 0, cleared: 0, failedFetches: 0 },
        },
      });
    });
    const preview = await t.withIdentity(ADMIN).query(api.mlbSyncSuggestions.undoFootballLinkPreview, {
      playerId: w.quill,
    });
    expect(preview?.links[0]).toMatchObject({
      slot: "gsisId",
      stints: [expect.objectContaining({ fromYear: last, toYear: last })],
    });
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.undoFootballLink, {
      playerId: w.quill,
      slot: "gsisId",
      expect: { birthDate: "1999-03-14", stints: [{ teamId: w.team, fromYear: last, toYear: last }] },
    });
    expect(res.status).toBe("undone");
    const quill = await t.run(async (ctx) => ctx.db.get(w.quill));
    expect(quill?.teamYears).toBeUndefined();
    const [q] = await rows(t);
    expect(q).toMatchObject({ kind: "playerIdentity", season: last });
  });

  test("taking the ESPN id off takes back nothing else", async () => {
    const t = convexTest(schema, modules);
    const w = await linked(t);
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.undoFootballLink, {
      playerId: w.quill,
      slot: "espnAthleteId",
      expect: { stints: [] },
    });
    expect(res).toEqual({ status: "undone", asked: false });
    expect(await slotsOf(t, w.quill)).toEqual([["gsisId", "00-0090001"]]);
    const quill = await t.run(async (ctx) => ctx.db.get(w.quill));
    expect(quill?.birthDate).toBe("1999-03-14");
    expect(quill?.teamYears).toHaveLength(1);
    expect(await rows(t)).toHaveLength(0);
  });

  test("a player changed since the preview is refused with no write; an unlinked slot is notLinked", async () => {
    const t = convexTest(schema, modules);
    const w = await linked(t);
    await expect(
      t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.undoFootballLink, {
        playerId: w.quill,
        slot: "gsisId",
        expect: { stints: [] },
      }),
    ).rejects.toThrow(/changed since you opened this/);
    expect(await slotsOf(t, w.quill)).toHaveLength(2);
    const res = await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.undoFootballLink, {
      playerId: w.quill,
      slot: "nflverseCoach",
      expect: { stints: [] },
    });
    expect(res).toEqual({ status: "notLinked", asked: false });
  });
});

describe("the age rule reads nflverse questions as it reads MLB's (M3)", () => {
  async function asked(t: T) {
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      // Both candidates born too late for a stint in S.
      await ctx.db.patch(w.quill, { birthYear: S - 10 });
      await ctx.db.patch(w.other, { birthYear: S - 9 });
      await upsertSuggestion(ctx, {
        kind: "playerIdentity",
        targetId: w.quill,
        season: S,
        syncSource: "nflverse",
        reason: "nameTie",
        sourceId: { slot: "gsisId", value: "00-0090007" },
        mlbName: "Quill Ferrent",
        otherPlayerIds: [w.other],
        rosterTeamId: w.team,
      });
    });
    return w;
  }

  test("the dry run lists an nflverse question the rule answers", async () => {
    const t = convexTest(schema, modules);
    await asked(t);
    const page = await t.query(internal.mlbSyncSuggestions.identityAgeRulePage, { cursor: null, numItems: 10 });
    expect(page.eligible).toEqual([
      expect.objectContaining({ mlbName: "Quill Ferrent", season: S, candidateBirthYears: [S - 10, S - 9] }),
    ]);
  });

  test("the apply answers it with a new football player holding the gsis id", async () => {
    vi.stubEnv("ALLOW_IDENTITY_AGE_RESOLVE", "true");
    const t = convexTest(schema, modules);
    const w = await asked(t);
    const [row] = await rows(t);
    const res = await t.mutation(internal.mlbSyncSuggestions.applyIdentityAgeRuleOne, { suggestionId: row._id });
    expect(res.status).toBe("created");
    if (res.status !== "created") return;
    expect(await slotsOf(t, res.playerId)).toEqual([["gsisId", "00-0090007"]]);
    const created = await t.run(async (ctx) => ctx.db.get(res.playerId));
    expect(created?.sportId).toBe(w.sportId);
    expect(created?.teamYears).toEqual([{ teamId: w.team, fromYear: S, toYear: S }]);
    expect(await rows(t)).toHaveLength(0);
  });

  test("a question whose gsis id a player now holds is stale, as an MLB row is", async () => {
    const t = convexTest(schema, modules);
    await asked(t);
    await t.run(async (ctx) => {
      const sportId = (await ctx.db.query("selectorOptions").first())!._id;
      const holder = await ctx.db.insert("players", {
        name: "Someone Else",
        nameNormalized: normalizePlayerName("Someone Else"),
        sportId,
        lastUpdated: 1,
      });
      await linkPlayerSourceId(ctx, holder, "gsisId", "00-0090007");
    });
    const page = await t.query(internal.mlbSyncSuggestions.identityAgeRulePage, { cursor: null, numItems: 10 });
    expect(page.eligible).toEqual([]);
    expect(page.skipped).toEqual({ stale: 1 });
  });
});
