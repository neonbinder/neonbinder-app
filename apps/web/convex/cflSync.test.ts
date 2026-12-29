/**
 * NEO-1033 - the nightly CFL roster sync end to end on convex-test. The real
 * adapter runs over an injected `fetch` (invented names, player ids 99 plus six
 * digits), so nothing here reaches cfl.ca. The club ids are the nightly's own
 * list (`CFL_CLUBS`); the season is the calendar year of the seam's clock.
 *
 * Every test asserts the rows left behind and the `cflSyncState` summary.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { MAX_PLAYER_NAME_LENGTH } from "../lib/players/name-limits";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import { createCflClient, MIN_INTERVAL_MS } from "./adapters/cfl";
import { cflSyncIo } from "./cflSync";
import { CFL_CLUBS, type CflClub } from "./lib/cflSync/clubs";
import { DEFAULT_SAFETY_THRESHOLDS } from "./lib/mlbSync/safetyStop";
import { FOOTBALL_ROWS_PER_CALL } from "./footballSyncWrites";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;

const club = (name: string): CflClub => CFL_CLUBS.find((c) => c.name === name) as CflClub;
const LIONS = club("BC Lions");
const STAMPEDERS = club("Calgary Stampeders");
const ELKS = club("Edmonton Elks");

/** A day inside the window. */
const IN_SEASON = Date.UTC(2027, 6, 15, 13, 37);
const S = 2027;

// ---------------------------------------------------------------------------
// The fake cfl.ca
// ---------------------------------------------------------------------------

type Row = { ID: number; firstname: string; lastname: string; birthdate?: string };
/** A club's players, or an HTTP status it answers with. A club not listed has one player nobody else has. */
type Feed = Record<string, Row[] | number>;

const row = (ID: number, firstname: string, lastname: string, birthdate?: string): Row => ({
  ID,
  firstname,
  lastname,
  ...(birthdate ? { birthdate } : {}),
});

function installCfl(feed: Feed = {}) {
  const fake = { feed, calls: [] as string[] };
  const fetchFake = (async (input: RequestInfo | URL) => {
    const teamId = new URL(String(input)).searchParams.get("team_id") as string;
    fake.calls.push(teamId);
    const answer = fake.feed[teamId] ?? [row(99900000 + Number(teamId), "Filler", `Club${teamId}`)];
    if (typeof answer === "number") return new Response("{}", { status: answer });
    return new Response(JSON.stringify({ team: { team_id: Number(teamId) }, players: answer }), { status: 200 });
  }) as typeof fetch;
  cflSyncIo.makeClient = () => createCflClient({ fetch: fetchFake, sleep: async () => undefined, minIntervalMs: 0 });
  cflSyncIo.pause = async () => undefined;
  return fake;
}

const realIo = { ...cflSyncIo };
const at = (now: number) => {
  cflSyncIo.now = () => now;
};
beforeEach(() => {
  vi.stubEnv("CFL_SYNC_ENABLED", "true");
  at(IN_SEASON);
});
afterEach(() => {
  vi.unstubAllEnvs();
  Object.assign(cflSyncIo, realIo);
});

// ---------------------------------------------------------------------------
// Seeds and reads
// ---------------------------------------------------------------------------

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Football",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const leagueId = await ctx.db.insert("leagues", {
      name: "CFL Fixture",
      nameNormalized: "cfl fixture",
      sportId,
      level: "international",
      lastUpdated: 1_700_000_000_000,
    });
    const team = (name: string, c: CflClub, yearsActive: { from: number; to?: number }) =>
      ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        leagueId,
        yearsActive,
        externalIds: { cflTeamId: c.teamId },
        lastUpdated: 1_700_000_000_000,
      });
    return {
      sportId,
      leagueId,
      lions: await team("Fixture Lions", LIONS, { from: 1954 }),
      stampeders: await team("Fixture Stampeders", STAMPEDERS, { from: 1945 }),
      // One cfl.ca id on both era rows of the Edmonton club.
      eskimos: await team("Fixture Eskimos", ELKS, { from: 1949, to: 2019 }),
      elks: await team("Fixture Elks", ELKS, { from: 2021 }),
    };
  });
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: {
    cflPlayerId?: string;
    teamYears?: Array<{ teamId: Id<"teams">; fromYear?: number; toYear?: number }>;
    birthDate?: string;
  } = {},
) {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.teamYears ? { teamYears: extra.teamYears } : {}),
      ...(extra.birthDate ? { birthDate: extra.birthDate, birthYear: Number(extra.birthDate.slice(0, 4)) } : {}),
      lastUpdated: 1_700_000_000_000,
    });
    if (extra.cflPlayerId) await linkPlayerSourceId(ctx, id, "cflPlayerId", extra.cflPlayerId);
    return id;
  });
}

const scheduled = (t: T) => t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());

async function settle(t: T) {
  for (let i = 0; i < 400; i++) {
    await drainScheduled(t);
    const open = (await scheduled(t)).filter((s) => s.state.kind === "pending" || s.state.kind === "inProgress");
    if (open.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("The sync chain did not finish.");
}

async function night(t: T, args: { dryRun?: boolean; override?: boolean } = {}) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = await t.action(internal.cflSync.runNow, args);
  await settle(t);
  return started;
}

const state = (t: T) => t.query(internal.cflSyncWrites.readState, {});
const stateRows = (t: T) => t.run(async (ctx) => ctx.db.query("cflSyncState").collect());
const counts = async (t: T) => (await state(t)).lastRun?.detail?.counts as Record<string, number>;
const allPlayers = (t: T) => t.run(async (ctx) => ctx.db.query("players").collect());
const suggestions = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const playerNamed = async (t: T, name: string) => (await allPlayers(t)).find((p) => p.name === name);

const holderOf = (t: T, value: string) =>
  t.run(async (ctx) => {
    const rows = await ctx.db
      .query("playerSourceIds")
      .withIndex("by_slot_and_value", (q) => q.eq("slot", "cflPlayerId").eq("value", value))
      .collect();
    return rows.length === 1 ? await ctx.db.get(rows[0].playerId) : null;
  });

/** Every row the night may write, as stored (minus `lastUpdated`). */
async function snapshot(t: T) {
  return t.run(async (ctx) => {
    const strip = <R extends { lastUpdated?: number }>(r: R) => {
      const { lastUpdated: _ignored, ...rest } = r;
      return rest;
    };
    return {
      players: (await ctx.db.query("players").collect()).map(strip),
      sourceIds: await ctx.db.query("playerSourceIds").collect(),
      suggestions: (await ctx.db.query("mlbSyncSuggestions").collect()).map((r) => {
        const { _creationTime: _c, ...rest } = r as typeof r & { lastSeenAt?: number };
        return rest;
      }),
      teams: (await ctx.db.query("teams").collect()).map(strip),
    };
  });
}

/** The two clubs most tests use, each with one new person; the other clubs' teams are not seeded or get their filler. */
const twoClubs = (): Feed => ({
  [LIONS.teamId]: [row(99000001, "Ari", "FIXTUREWOOD", "1998-04-01")],
  [STAMPEDERS.teamId]: [row(99000002, "Kit", "FIXTUREWOOD", "1997-05-02")],
  [ELKS.teamId]: [row(99000003, "Moss", "FIXTUREWOOD", "1996-06-03")],
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("cflSync: the flag", () => {
  test.each(["", "false", "TRUE", "1"])(
    "CFL_SYNC_ENABLED=%j: neither the cron entry nor a real ops run reads, writes or schedules",
    async (value) => {
      vi.stubEnv("CFL_SYNC_ENABLED", value);
      const t = convexTest(schema, modules);
      await seedWorld(t);
      const fake = installCfl(twoClubs());
      const before = await snapshot(t);
      const off = { started: false, reason: "CFL_SYNC_ENABLED is not true." };
      expect(await t.action(internal.cflSync.nightly, {})).toEqual(off);
      expect(await t.action(internal.cflSync.runNow, {})).toEqual(off);
      expect(await t.action(internal.cflSync.runNow, { dryRun: false, override: true })).toEqual(off);
      await settle(t);
      expect(fake.calls).toEqual([]);
      expect(await scheduled(t)).toHaveLength(0);
      expect(await stateRows(t)).toHaveLength(0);
      expect(await snapshot(t)).toEqual(before);
    },
  );

  test("an apply chunk refuses without the flag (the mutation asserts it itself)", async () => {
    vi.stubEnv("CFL_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await expect(
      t.mutation(internal.cflSyncWrites.applyRoster, {
        plan: false,
        season: S,
        teamId: w.lions,
        cflTeamId: LIONS.teamId,
        loadStartedAt: Date.now() - 1000,
        rows: [{ cflPlayerId: "99000001", fullName: "Ari Fixturewood" }],
      }),
    ).rejects.toThrow(/CFL_SYNC_ENABLED/);
    expect(await allPlayers(t)).toHaveLength(0);
  });
});

describe("cflSync: the season window", () => {
  const OUTSIDE = [
    Date.UTC(2027, 4, 31, 23, 59, 59, 999),
    Date.UTC(2027, 10, 1, 0, 0, 0, 0),
    Date.UTC(2028, 0, 15),
  ];

  test.each(OUTSIDE)("at %i a real run answers Off season before the lease and leaves lastRun alone", async (now) => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const stored = await t.run((ctx) => ctx.db.insert("cflSyncState", { pass: "cflRosters", lastSuccessStartedAt: 1 }));
    // Put a finished run on the row, as a night in the window leaves it.
    await t.mutation(internal.cflSyncWrites.finishRun, {
      runId: "earlier",
      startedAt: 1,
      finishedAt: 2,
      dryRun: true,
      season: 2026,
      outcome: "ok",
      counts: {},
    });
    const before = await t.run((ctx) => ctx.db.get(stored));
    const fake = installCfl(twoClubs());
    at(now);

    const off = { started: false, reason: "Off season" };
    expect(await t.action(internal.cflSync.nightly, {})).toEqual(off);
    expect(await t.action(internal.cflSync.runNow, {})).toEqual(off);
    await settle(t);
    expect(fake.calls).toEqual([]);
    expect(await scheduled(t)).toHaveLength(0);
    expect(await t.run((ctx) => ctx.db.get(stored))).toEqual(before);
    expect((await state(t)).lastRun?.season).toBe(2026);
    expect((await state(t)).leaseHeldUntil).toBeUndefined();
  });

  test("override does not open the window: a real run off season still answers Off season", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const fake = installCfl(twoClubs());
    at(Date.UTC(2027, 2, 1));
    expect(await t.action(internal.cflSync.runNow, { override: true })).toEqual({
      started: false,
      reason: "Off season",
    });
    await settle(t);
    expect(fake.calls).toEqual([]);
    expect(await scheduled(t)).toHaveLength(0);
    expect(await stateRows(t)).toHaveLength(0);
  });

  test("off season on a deployment that never ran creates no state row", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installCfl(twoClubs());
    at(Date.UTC(2027, 2, 1));
    await t.action(internal.cflSync.nightly, {});
    expect(await stateRows(t)).toHaveLength(0);
  });

  test.each([Date.UTC(2027, 5, 1, 0, 0, 0, 0), Date.UTC(2027, 9, 31, 23, 59, 59, 999)])(
    "at %i the cron entry runs, and the season is that calendar year",
    async (now) => {
      const t = convexTest(schema, modules);
      const w = await seedWorld(t);
      installCfl(twoClubs());
      at(now);
      expect((await t.action(internal.cflSync.nightly, {})).started).toBe(true);
      await settle(t);
      expect((await state(t)).lastRun?.season).toBe(2027);
      expect((await holderOf(t, "99000001"))?.teamYears).toEqual([{ teamId: w.lions, fromYear: 2027, toYear: 2027 }]);
    },
  );
});

describe("cflSync: a dry run", () => {
  test("runs off season without the flag, writes nothing but its summary and releases the lease", async () => {
    vi.stubEnv("CFL_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedPlayer(t, w.sportId, "Kit Fixturewood", {
      cflPlayerId: "99000002",
      teamYears: [{ teamId: w.stampeders, fromYear: 2025, toYear: 2025 }],
      birthDate: "1990-01-01",
    });
    at(Date.UTC(2027, 1, 1));
    const fake = installCfl(twoClubs());
    const before = await snapshot(t);
    expect((await night(t, { dryRun: true })).started).toBe(true);
    expect(await snapshot(t)).toEqual(before);
    const s = await state(t);
    expect(s.lastRun?.outcome).toBe("ok");
    expect(s.lastRun?.detail?.dryRun).toBe(true);
    expect(s.lastRun?.season).toBe(2027);
    // Ari and Moss would be created; Kit's birth date is a question, rolled back.
    expect(s.lastRun?.detail?.counts.playersCreated).toBe(2);
    expect(s.lastRun?.detail?.counts.suggestionsRaised).toBe(1);
    expect(s.lastSuccessStartedAt).toBeUndefined();
    expect(s.leaseHeldUntil).toBeUndefined();
    expect(fake.calls).toEqual(CFL_CLUBS.map((c) => c.teamId));
  });
});

describe("cflSync: a night", () => {
  test("creates the people NB lacks with a {S, S} stint and their cfl.ca id; a rerun writes 0", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const fake = installCfl(twoClubs());
    expect((await night(t)).started).toBe(true);
    const s = await state(t);
    expect(s.lastRun?.outcome).toBe("ok");
    expect(s.lastRun?.season).toBe(S);
    expect(s.lastSuccessStartedAt).toBeDefined();
    const ari = await holderOf(t, "99000001");
    expect(ari?.name).toBe("Ari Fixturewood");
    expect(ari?.birthDate).toBe("1998-04-01");
    expect(ari?.teamYears).toEqual([{ teamId: w.lions, fromYear: S, toYear: S }]);
    expect(await allPlayers(t)).toHaveLength(3);
    // Nine calls for the plan, none for the apply; the six clubs with no NB team wait.
    expect(fake.calls).toHaveLength(CFL_CLUBS.length);
    expect(s.lastRun?.detail?.counts.teamsWaiting).toBe(CFL_CLUBS.length - 3);
    expect(s.lastRun?.detail?.failures).toContain("Waiting: Winnipeg Blue Bombers");

    const after = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(after);
    const again = await counts(t);
    expect(again.playersCreated).toBe(0);
    expect(again.stintsAdded).toBe(0);
    expect(again.stintsExtended).toBe(0);
    expect(again.birthDatesFilled).toBe(0);
    expect(again.suggestionsRaised).toBe(0);
  });

  test("a continuing stint is extended, and a player missing from the feed closes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const kit = await seedPlayer(t, w.sportId, "Kit Fixturewood", {
      cflPlayerId: "99000002",
      teamYears: [{ teamId: w.stampeders, fromYear: 2022, toYear: S - 1 }],
    });
    const gone = await seedPlayer(t, w.sportId, "Sol Fixturewood", {
      cflPlayerId: "99000009",
      teamYears: [{ teamId: w.lions, fromYear: 2022 }],
    });
    installCfl(twoClubs());
    await night(t);
    const [kitNow, goneNow] = await t.run(async (ctx) => [await ctx.db.get(kit), await ctx.db.get(gone)]);
    expect(kitNow?.teamYears).toEqual([{ teamId: w.stampeders, fromYear: 2022, toYear: S }]);
    expect(goneNow?.teamYears).toEqual([{ teamId: w.lions, fromYear: 2022 }]);
  });
});

describe("cflSync: the Edmonton id on two era rows", () => {
  test("the season picks the Elks row, and an unlinked man with an Eskimos stint is linked, not asked about", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const moss = await seedPlayer(t, w.sportId, "Moss Fixturewood", {
      teamYears: [{ teamId: w.eskimos, fromYear: 2018, toYear: 2019 }],
      birthDate: "1996-06-03",
    });
    installCfl(twoClubs());
    await night(t);
    const now = await holderOf(t, "99000003");
    expect(now?._id).toBe(moss);
    expect(now?.teamYears).toEqual([
      { teamId: w.eskimos, fromYear: 2018, toYear: 2019 },
      { teamId: w.elks, fromYear: S, toYear: S },
    ]);
    expect(await suggestions(t)).toEqual([]);
  });
});

describe("cflSync: an unlinked veteran who changed clubs", () => {
  test("is asked about as CFL's, never created and never linked", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // NB knows him as a Lion; tonight the feed lists him on the Stampeders.
    const kit = await seedPlayer(t, w.sportId, "Kit Fixturewood", {
      teamYears: [{ teamId: w.lions, fromYear: 2024, toYear: 2025 }],
      birthDate: "1997-05-02",
    });
    installCfl({ [STAMPEDERS.teamId]: [row(99000002, "Kit", "FIXTUREWOOD", "1997-05-02")] });
    await night(t);
    const asked = await suggestions(t);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      kind: "playerIdentity",
      targetId: kit,
      syncSource: "cfl",
      sourceId: { slot: "cflPlayerId", value: "99000002" },
      rosterTeamId: w.stampeders,
    });
    expect(await holderOf(t, "99000002")).toBeNull();
    const players = await allPlayers(t);
    expect(players.filter((p) => p.name === "Kit Fixturewood")).toHaveLength(1);
    expect(players.find((p) => p._id === kit)?.teamYears).toEqual([{ teamId: w.lions, fromYear: 2024, toYear: 2025 }]);
  });
});

describe("cflSync: an over-long name", () => {
  const longName = "F".repeat(MAX_PLAYER_NAME_LENGTH + 1);

  test("is counted as held, in a dry run and a real night alike, and is not created", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installCfl({ [LIONS.teamId]: [row(99000001, "Ari", "FIXTUREWOOD"), row(99000004, "Ona", longName)] });
    await night(t, { dryRun: true });
    expect((await counts(t)).held).toBe(1);
    await night(t);
    expect((await counts(t)).held).toBe(1);
    expect(await holderOf(t, "99000004")).toBeNull();
    expect(await holderOf(t, "99000001")).not.toBeNull();
  });

  /** A player holding 99000001; the Lions' answer names him under 99000002. */
  async function newIdNight(rows: Row[]) {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedPlayer(t, w.sportId, "Quill Ferrent", {
      cflPlayerId: "99000001",
      teamYears: [{ teamId: w.lions, fromYear: S, toYear: S }],
    });
    installCfl({ [LIONS.teamId]: rows });
    await night(t);
    return t;
  }

  test("its id still counts as on the club's list, so a held id is not swapped away (NEO-817)", async () => {
    const t = await newIdNight([row(99000001, "Ona", longName), row(99000002, "Quill", "FERRENT")]);
    expect((await counts(t)).idsSwapped).toBe(0);
    expect((await holderOf(t, "99000001"))?.name).toBe("Quill Ferrent");
    expect(await holderOf(t, "99000002")).toBeNull();
    expect((await suggestions(t)).map((s) => s.kind)).toEqual(["playerIdentity"]);
  });

  test("with the held id gone from the club's answer the newest id is taken (NEO-817)", async () => {
    const t = await newIdNight([row(99000002, "Quill", "FERRENT")]);
    expect((await counts(t)).idsSwapped).toBe(1);
    expect((await holderOf(t, "99000002"))?.name).toBe("Quill Ferrent");
    expect(await holderOf(t, "99000001")).toBeNull();
    expect(await suggestions(t)).toEqual([]);
  });
});

describe("cflSync: what fails", () => {
  test.each([
    ["a refused read", 503 as number | Row[], "HTTP 503"],
    ["an empty club", [] as number | Row[], "players is empty"],
  ])("%s fails that club only: the others are written and the run is partial", async (_label, answer, why) => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installCfl({ ...twoClubs(), [LIONS.teamId]: answer });
    await night(t);
    const s = await state(t);
    expect(s.lastRun?.outcome).toBe("partial");
    expect(s.lastRun?.error).toContain(LIONS.name);
    expect(s.lastRun?.error).toContain(why);
    expect(s.lastRun?.detail?.counts.failedFetches).toBe(1);
    expect(s.lastSuccessStartedAt).toBeUndefined();
    expect(s.leaseHeldUntil).toBeUndefined();
    expect(await holderOf(t, "99000001")).toBeNull();
    expect((await playerNamed(t, "Kit Fixturewood"))?.teamYears).toHaveLength(1);
    expect((await playerNamed(t, "Moss Fixturewood"))?.teamYears).toHaveLength(1);
  });

  test("every club failing writes nothing and still releases the lease", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installCfl(Object.fromEntries(CFL_CLUBS.map((c) => [c.teamId, 404])));
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    const s = await state(t);
    expect(s.lastRun?.outcome).toBe("failed");
    expect(s.leaseHeldUntil).toBeUndefined();
  });

  test("the lease blocks a second run: no read, nothing scheduled", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("cflSyncState", { pass: "cflRosters", lease: { runId: "other", expiresAt: Date.now() + 60_000 } }),
    );
    const fake = installCfl(twoClubs());
    expect(await t.action(internal.cflSync.nightly, {})).toEqual({
      started: false,
      reason: "Another CFL sync run holds the lease.",
    });
    expect(fake.calls).toEqual([]);
    expect(await scheduled(t)).toHaveLength(0);
  });
});

describe("cflSync: the night's sweep", () => {
  /** Night one asks about Kit's birth date; NB's date is then corrected, so the question no longer holds. */
  async function staleQuestion(t: T) {
    const w = await seedWorld(t);
    const kit = await seedPlayer(t, w.sportId, "Kit Fixturewood", {
      cflPlayerId: "99000002",
      teamYears: [{ teamId: w.stampeders, fromYear: S, toYear: S }],
      birthDate: "1990-01-01",
    });
    installCfl(twoClubs());
    await night(t);
    expect((await suggestions(t)).map((r) => [r.kind, r.syncSource])).toEqual([["playerBirthDate", "cfl"]]);
    await t.run((ctx) => ctx.db.patch(kit, { birthDate: "1997-05-02", birthYear: 1997 }));
  }

  test("a question that no longer holds is cleared, though the feed no longer names the player", async () => {
    const t = convexTest(schema, modules);
    await staleQuestion(t);
    installCfl({});
    await night(t);
    expect(await suggestions(t)).toEqual([]);
    expect((await counts(t)).suggestionsCleared).toBe(1);
  });

  test("a night on which all nine clubs answer 404 still clears it", async () => {
    const t = convexTest(schema, modules);
    await staleQuestion(t);
    installCfl(Object.fromEntries(CFL_CLUBS.map((c) => [c.teamId, 404])));
    await night(t);
    expect((await counts(t)).failedFetches).toBe(CFL_CLUBS.length);
    expect(await suggestions(t)).toEqual([]);
    expect((await counts(t)).suggestionsCleared).toBe(1);
  });
});

describe("cflSync: one NB player two clubs list under different ids", () => {
  test("asks about both people: no link, no stint, no create", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const kit = await seedPlayer(t, w.sportId, "Kit Fixturewood", { birthDate: "1997-05-02" });
    installCfl({
      [LIONS.teamId]: [row(99000011, "Kit", "FIXTUREWOOD", "1997-05-02")],
      [STAMPEDERS.teamId]: [row(99000012, "Kit", "FIXTUREWOOD", "1997-05-02")],
    });
    await night(t, { dryRun: true });
    expect((await counts(t)).suggestionsRaised).toBe(2);

    await night(t);
    const asked = await suggestions(t);
    expect(asked.map((r) => [r.kind, r.targetId, r.sourceId?.value]).sort()).toEqual([
      ["playerIdentity", kit, "99000011"],
      ["playerIdentity", kit, "99000012"],
    ]);
    expect(await holderOf(t, "99000011")).toBeNull();
    expect(await holderOf(t, "99000012")).toBeNull();
    expect((await allPlayers(t)).filter((p) => p.name === "Kit Fixturewood").map((p) => p._id)).toEqual([kit]);
    expect((await t.run((ctx) => ctx.db.get(kit)))?.teamYears).toBeUndefined();
  });
});

describe("cflSync: two new ids under one name on a club (NEO-817)", () => {
  test("neither is swapped in, also when they land in different chunks: the holder keeps his id", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const kit = await seedPlayer(t, w.sportId, "Kit Fixturewood", {
      cflPlayerId: "99000020",
      teamYears: [{ teamId: w.lions, fromYear: S, toYear: S }],
    });
    // More rows than one apply call carries, between the two.
    const fillers = Array.from({ length: FOOTBALL_ROWS_PER_CALL + 5 }, (_, i) =>
      row(99100000 + i, `Filler${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`, "QUARRY"),
    );
    installCfl({
      [LIONS.teamId]: [row(99000021, "Kit", "FIXTUREWOOD"), ...fillers, row(99000022, "Kit", "FIXTUREWOOD")],
    });
    await night(t);
    expect((await counts(t)).idsSwapped).toBe(0);
    expect((await holderOf(t, "99000020"))?._id).toBe(kit);
    expect(await holderOf(t, "99000021")).toBeNull();
    expect(await holderOf(t, "99000022")).toBeNull();
  });
});

describe("cflSync: a person NB already holds", () => {
  test("a different name and birth date are CFL questions, and his row is not touched", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const kit = await seedPlayer(t, w.sportId, "Kit Fixturewood", {
      cflPlayerId: "99000002",
      teamYears: [{ teamId: w.stampeders, fromYear: S, toYear: S }],
      birthDate: "1990-01-01",
    });
    const before = await t.run((ctx) => ctx.db.get(kit));
    installCfl({ [STAMPEDERS.teamId]: [row(99000002, "Christopher", "FIXTUREWOOD", "1997-05-02")] });
    await night(t);
    expect(await t.run((ctx) => ctx.db.get(kit))).toEqual(before);
    const asked = (await suggestions(t)).sort((a, b) => a.kind.localeCompare(b.kind));
    expect(asked).toHaveLength(2);
    expect(asked[0]).toMatchObject({
      kind: "playerBirthDate",
      targetId: kit,
      syncSource: "cfl",
      mlbBirthDate: "1997-05-02",
    });
    expect(asked[1]).toMatchObject({
      kind: "playerName",
      targetId: kit,
      syncSource: "cfl",
      mlbName: "Christopher Fixturewood",
    });
  });

  test("a missing birth date is filled", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const kit = await seedPlayer(t, w.sportId, "Kit Fixturewood", {
      cflPlayerId: "99000002",
      teamYears: [{ teamId: w.stampeders, fromYear: S, toYear: S }],
    });
    installCfl(twoClubs());
    await night(t);
    expect(await t.run((ctx) => ctx.db.get(kit))).toMatchObject({ birthDate: "1997-05-02", birthYear: 1997 });
    expect((await counts(t)).birthDatesFilled).toBe(1);
    expect(await suggestions(t)).toEqual([]);
  });
});

describe("cflSync: a club with two era rows covering the season", () => {
  test("waits: none of its people are written and no stint changes", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("teams", {
        name: "Fixture Cougars",
        nameNormalized: normalizeTeamName("Fixture Cougars"),
        sportId: w.sportId,
        leagueId: w.leagueId,
        yearsActive: { from: 1954 },
        externalIds: { cflTeamId: LIONS.teamId },
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const sol = await seedPlayer(t, w.sportId, "Sol Fixturewood", {
      cflPlayerId: "99000009",
      teamYears: [{ teamId: w.lions, fromYear: 2024, toYear: S - 1 }],
    });
    installCfl({
      ...twoClubs(),
      [LIONS.teamId]: [row(99000001, "Ari", "FIXTUREWOOD"), row(99000009, "Sol", "FIXTUREWOOD", "1995-01-01")],
    });
    const before = await t.run((ctx) => ctx.db.get(sol));
    await night(t);
    expect(await t.run((ctx) => ctx.db.get(sol))).toEqual(before);
    expect(await holderOf(t, "99000001")).toBeNull();
    expect(await playerNamed(t, "Ari Fixturewood")).toBeUndefined();
    expect(await suggestions(t)).toEqual([]);
    const s = await state(t);
    expect(s.lastRun?.outcome).toBe("ok");
    expect(s.lastRun?.detail?.failures).toContain(`Waiting: ${LIONS.name}`);
    // The other clubs go on.
    expect(await holderOf(t, "99000002")).not.toBeNull();
  });
});

describe("cflSync: pacing", () => {
  test("pauses eight times, once before each club after the first", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const fake = installCfl(twoClubs());
    const log: string[] = [];
    cflSyncIo.pause = async () => {
      log.push(`pause after ${fake.calls.length}`);
    };
    await night(t);
    expect(log).toEqual(Array.from({ length: CFL_CLUBS.length - 1 }, (_, i) => `pause after ${i + 1}`));
    expect(fake.calls).toEqual(CFL_CLUBS.map((c) => c.teamId));
  });

  test("the production pause waits the adapter's minimum interval", async () => {
    vi.useFakeTimers();
    try {
      let done = false;
      const waiting = realIo.pause().then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(MIN_INTERVAL_MS - 1);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(done).toBe(true);
      await waiting;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("cflSync: a failed night is raised", () => {
  const failedSteps = async (t: T) => (await scheduled(t)).filter((s) => s.state.kind === "failed").length;

  test("a real partial night throws from its last step; the same dry run does not", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installCfl({ ...twoClubs(), [LIONS.teamId]: 404 });
    await night(t, { dryRun: true });
    expect((await state(t)).lastRun?.outcome).toBe("partial");
    expect(await failedSteps(t)).toBe(0);
    await night(t);
    expect((await state(t)).lastRun?.outcome).toBe("partial");
    expect(await failedSteps(t)).toBe(1);
  });

  test("a real safety stop throws; the same dry run does not", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installCfl(twoClubs());
    const real = { ...DEFAULT_SAFETY_THRESHOLDS };
    Object.assign(DEFAULT_SAFETY_THRESHOLDS, { playersCreated: 2 });
    try {
      await night(t, { dryRun: true });
      expect(await failedSteps(t)).toBe(0);
      await night(t);
      expect((await state(t)).lastRun?.error).toContain("Safety stop");
      expect(await failedSteps(t)).toBe(1);
    } finally {
      Object.assign(DEFAULT_SAFETY_THRESHOLDS, real);
    }
  });
});

describe("cflSync: the lease over a run", () => {
  test("an expired lease is taken over", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("cflSyncState", { pass: "cflRosters", lease: { runId: "gone", expiresAt: Date.now() - 1 } }),
    );
    installCfl(twoClubs());
    expect((await night(t)).started).toBe(true);
    expect((await state(t)).lastRun?.outcome).toBe("ok");
    expect((await state(t)).leaseHeldUntil).toBeUndefined();
  });

  test("a run that loses its lease stops the chain: no further read, no write, no summary", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const fake = installCfl(twoClubs());
    const theirs = { runId: "other", expiresAt: Date.now() + 60_000 };
    // Another run takes the lease while the second club is being read.
    let stolen = false;
    cflSyncIo.pause = async () => {
      if (stolen) return;
      stolen = true;
      await t.run(async (ctx) => {
        const [anchor] = await ctx.db.query("cflSyncState").collect();
        await ctx.db.patch(anchor._id, { lease: theirs });
      });
    };
    await night(t);
    expect(fake.calls).toHaveLength(2);
    expect(await allPlayers(t)).toHaveLength(0);
    const [anchor] = await stateRows(t);
    expect(anchor.lease).toEqual(theirs);
    expect(anchor.lastRun).toBeUndefined();
  });
});

describe("cflSync: the safety stop", () => {
  test("is the shared one: 1,500 creates or 300 questions", () => {
    expect(DEFAULT_SAFETY_THRESHOLDS.playersCreated).toBe(1500);
    expect(DEFAULT_SAFETY_THRESHOLDS.suggestionsRaised).toBe(300);
  });

  test("a plan past the created limit writes nothing until it is overridden", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installCfl(twoClubs());
    const real = { ...DEFAULT_SAFETY_THRESHOLDS };
    Object.assign(DEFAULT_SAFETY_THRESHOLDS, { playersCreated: 2 });
    try {
      const before = await snapshot(t);
      await night(t);
      expect(await snapshot(t)).toEqual(before);
      const s = await state(t);
      expect(s.lastRun?.outcome).toBe("failed");
      expect(s.lastRun?.error).toContain("Safety stop");
      expect(s.leaseHeldUntil).toBeUndefined();

      await night(t, { override: true });
      expect(await allPlayers(t)).toHaveLength(3);
      expect((await state(t)).lastRun?.outcome).toBe("ok");
    } finally {
      Object.assign(DEFAULT_SAFETY_THRESHOLDS, real);
    }
  });

  test("a plan past the questions limit writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedPlayer(t, w.sportId, "Kit Fixturewood", { cflPlayerId: "99000002", birthDate: "1990-01-01" });
    installCfl(twoClubs());
    const real = { ...DEFAULT_SAFETY_THRESHOLDS };
    Object.assign(DEFAULT_SAFETY_THRESHOLDS, { suggestionsRaised: 0 });
    try {
      const before = await snapshot(t);
      await night(t);
      expect(await snapshot(t)).toEqual(before);
      expect((await state(t)).lastRun?.error).toContain("suggestions raised");
    } finally {
      Object.assign(DEFAULT_SAFETY_THRESHOLDS, real);
    }
  });
});
