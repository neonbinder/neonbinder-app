/**
 * NEO-827 — the nightly NPB roster sync end to end on convex-test, with npb.jp
 * answered by a fake client (`npbSyncIo.makeClient`): invented names and ids,
 * no npb.jp page content, no network.
 *
 * Every test asserts the rows left behind and the `npbSyncState` summary. The
 * season a night reads is the one the roster page prints (2025 here, never the
 * calendar year), so a test reads it as `S`.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import type { NpbEnPlayer, NpbJaPlayer, NpbClient, NpbRoster, NpbRosterPlayer } from "./adapters/npb";
import type { NpbResult } from "./adapters/npb";
import { npbSyncIo } from "./npbSync";
import { NPB_CLUBS } from "./lib/npbSync/clubs";
import { DEFAULT_SAFETY_THRESHOLDS } from "./lib/mlbSync/safetyStop";
import type { PlayerSourceSlot } from "./lib/sourceSlots";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
/** The season the fake roster pages print; deliberately not the calendar year. */
const S = 2025;

const GIANTS = NPB_CLUBS[0];
const DRAGONS = NPB_CLUBS[1];

// ---------------------------------------------------------------------------
// The fake npb.jp
// ---------------------------------------------------------------------------

const rp = (id: string, family: string, given: string | null, birthDate: string | null = null): NpbRosterPlayer => ({
  id,
  name: { family, given, name: given ? `${given} ${family}` : family },
  birthDate,
});

const roster = (teamName: string, players: NpbRosterPlayer[], season = S): NpbResult<NpbRoster> => ({
  ok: true,
  data: { season, teamName, players },
});

type FakeNpb = {
  /** Roster pages by club letter; a club not listed answers with an empty roster of its own name. */
  rosters: Record<string, NpbResult<NpbRoster>>;
  en: Record<string, NpbResult<NpbEnPlayer>>;
  ja: Record<string, NpbResult<NpbJaPlayer>>;
  /** Every read, in order: "roster:g", "en:90000001", "ja:90000001". */
  calls: string[];
};

const enPage = (family: string, given: string | null, birthDate: string | null = null): NpbResult<NpbEnPlayer> => ({
  ok: true,
  data: { name: { family, given, name: given ? `${given} ${family}` : family }, birthDate },
});
const missing: NpbResult<never> = { ok: false, error: "npb.jp request failed: HTTP 404", status: 404 };
const jaPage = (over: Partial<NpbJaPlayer>): NpbResult<NpbJaPlayer> => ({
  ok: true,
  data: { kanji: "x", kana: null, registeredKana: null, romajiName: null, birthDate: null, birthDateRaw: "", stints: [], ...over },
});

function installNpb(init: Partial<Omit<FakeNpb, "calls">> = {}): FakeNpb {
  const fake: FakeNpb = { rosters: {}, en: {}, ja: {}, calls: [], ...init };
  const client: NpbClient = {
    getAllIndex: async () => ({ ok: false, error: "not used" }),
    getYearTeamList: async () => ({ ok: false, error: "not used" }),
    getRoster: async (letter) => {
      fake.calls.push(`roster:${letter}`);
      const club = NPB_CLUBS.find((c) => c.letter === letter);
      return fake.rosters[letter] ?? roster(club?.name ?? letter, []);
    },
    getPlayerEn: async (id) => {
      fake.calls.push(`en:${id}`);
      return fake.en[id] ?? missing;
    },
    getPlayerJa: async (id) => {
      fake.calls.push(`ja:${id}`);
      return fake.ja[id] ?? { ok: false, error: "npb.jp request failed: HTTP 500", status: 500 };
    },
  };
  npbSyncIo.makeClient = () => client;
  npbSyncIo.pause = async () => undefined;
  return fake;
}

const realIo = { ...npbSyncIo };
beforeEach(() => {
  vi.stubEnv("NPB_SYNC_ENABLED", "true");
});
afterEach(() => {
  vi.unstubAllEnvs();
  npbSyncIo.makeClient = realIo.makeClient;
  npbSyncIo.pause = realIo.pause;
});

// ---------------------------------------------------------------------------
// Seeds and reads
// ---------------------------------------------------------------------------

async function seedWorld(t: T, clubs: Array<(typeof NPB_CLUBS)[number]> = [GIANTS, DRAGONS]) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const leagueId = await ctx.db.insert("leagues", {
      name: "NPB Fixture",
      nameNormalized: "npb fixture",
      sportId,
      level: "international",
      lastUpdated: 1_700_000_000_000,
    });
    const teamOf: Record<string, Id<"teams">> = {};
    for (const club of clubs) {
      teamOf[club.letter] = await ctx.db.insert("teams", {
        name: `${club.name} fixture`,
        nameNormalized: normalizeTeamName(`${club.name} fixture`),
        sportId,
        leagueId,
        yearsActive: { from: 1950 },
        externalIds: { npbTeamCode: club.code },
        lastUpdated: 1_700_000_000_000,
      });
    }
    return { sportId, leagueId, teamOf };
  });
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: {
    slots?: Partial<Record<PlayerSourceSlot, string>>;
    teamYears?: Array<{ teamId: Id<"teams">; fromYear?: number; toYear?: number }>;
    birthDate?: string;
    birthYear?: number;
    aliases?: string[];
  } = {},
) {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.teamYears ? { teamYears: extra.teamYears } : {}),
      ...(extra.birthDate ? { birthDate: extra.birthDate } : {}),
      ...(extra.birthYear !== undefined ? { birthYear: extra.birthYear } : {}),
      ...(extra.aliases ? { aliases: extra.aliases } : {}),
      lastUpdated: 1_700_000_000_000,
    });
    for (const [slot, value] of Object.entries(extra.slots ?? {})) {
      await linkPlayerSourceId(ctx, id, slot as PlayerSourceSlot, value as string);
    }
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
  const started = await t.action(internal.npbSync.runNow, args);
  await settle(t);
  return started;
}

const state = (t: T) => t.query(internal.npbSyncWrites.readState, {});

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

const holderOf = (t: T, value: string) =>
  t.run(async (ctx) => {
    const rows = await ctx.db
      .query("playerSourceIds")
      .withIndex("by_slot_and_value", (q) => q.eq("slot", "npbPlayerId").eq("value", value))
      .collect();
    return rows.length === 1 ? await ctx.db.get(rows[0].playerId) : null;
  });

const suggestions = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());
const allPlayers = (t: T) => t.run(async (ctx) => ctx.db.query("players").collect());
const rosterCalls = (fake: FakeNpb) => fake.calls.filter((c) => c.startsWith("roster:"));

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("npbSync: the flag", () => {
  test("flag off: the cron entry starts nothing, reads nothing and schedules nothing", async () => {
    vi.stubEnv("NPB_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const fake = installNpb({ rosters: { g: roster(GIANTS.name, [rp("90000001", "Fixturewood", "Ari")]) } });
    const before = await snapshot(t);
    const started = await t.action(internal.npbSync.nightly, {});
    expect(started).toEqual({ started: false, reason: "NPB_SYNC_ENABLED is not true." });
    await settle(t);
    expect(fake.calls).toEqual([]);
    expect(await scheduled(t)).toHaveLength(0);
    // Neither does a real ops run; only a dry run goes without the flag.
    const real = await t.action(internal.npbSync.runNow, {});
    expect(real.started).toBe(false);
    expect(fake.calls).toEqual([]);
    expect(await snapshot(t)).toEqual(before);
    expect((await state(t)).lastRun).toBeUndefined();
  });

  test("an apply chunk refuses without the flag (the mutation asserts it itself)", async () => {
    vi.stubEnv("NPB_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    const { teamOf } = await seedWorld(t);
    await expect(
      t.mutation(internal.npbSyncWrites.applyNpbRoster, {
        plan: false,
        season: S,
        teamId: teamOf.g,
        npbTeamCode: GIANTS.code,
        loadStartedAt: Date.now() - 1000,
        rows: [{ npbId: "90000001", name: "Ari Fixturewood" }],
      }),
    ).rejects.toThrow(/NPB_SYNC_ENABLED/);
    expect(await allPlayers(t)).toHaveLength(0);
  });
});

describe("npbSync: a dry run", () => {
  test("writes nothing but its summary, flag or no flag, and releases the lease", async () => {
    vi.stubEnv("NPB_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    await seedPlayer(t, sportId, "Kit Fixturewood", {
      slots: { npbPlayerId: "90000002" },
      teamYears: [{ teamId: teamOf.g, fromYear: 2024, toYear: 2024 }],
    });
    const fake = installNpb({
      rosters: {
        g: roster(GIANTS.name, [rp("90000001", "Fixturewood", "Ari", "1995-04-01"), rp("90000002", "Fixturewood", "Kit", "1990-01-02")]),
      },
      en: { "90000001": enPage("Fixturewood", "Ari", "1995-04-01") },
    });
    const before = await snapshot(t);
    const started = await night(t, { dryRun: true });
    expect(started.started).toBe(true);
    expect(await snapshot(t)).toEqual(before);
    const s = await state(t);
    expect(s.lastRun?.outcome).toBe("ok");
    expect(s.lastRun?.detail?.dryRun).toBe(true);
    expect(s.lastRun?.season).toBe(S);
    expect(s.lastRun?.counts.created).toBe(1);
    expect(s.lastRun?.counts.updated).toBeGreaterThan(0);
    expect(s.lastSuccessStartedAt).toBeUndefined();
    expect(s.leaseHeldUntil).toBeUndefined();
    // The one read of npb.jp: each roster page once, and the new person's English page only.
    expect(rosterCalls(fake)).toHaveLength(NPB_CLUBS.length);
    expect(fake.calls.filter((c) => !c.startsWith("roster:"))).toEqual(["en:90000001"]);
  });
});

describe("npbSync: a night", () => {
  test("creates the person NB lacks (named from his English page, linked, one stint) and a rerun writes nothing; the apply reads nothing", async () => {
    const t = convexTest(schema, modules);
    const { teamOf } = await seedWorld(t);
    const fake = installNpb({
      rosters: { g: roster(GIANTS.name, [rp("90000001", "Fixturewood", "Ari", "1995-04-01")]) },
      en: { "90000001": enPage("Fixturewood", "Ari", "1995-04-01") },
    });
    const started = await night(t);
    expect(started.started).toBe(true);
    const s = await state(t);
    expect(s.lastRun?.outcome).toBe("ok");
    expect(s.lastRun?.season).toBe(S);
    expect(s.lastSuccessStartedAt).toBeDefined();
    const ari = await holderOf(t, "90000001");
    expect(ari?.name).toBe("Ari Fixturewood");
    expect(ari?.birthDate).toBe("1995-04-01");
    expect(ari?.birthYear).toBe(1995);
    expect(ari?.teamYears).toEqual([{ teamId: teamOf.g, fromYear: S, toYear: S }]);
    // twelve roster pages for the plan, none for the apply.
    expect(rosterCalls(fake)).toHaveLength(NPB_CLUBS.length);

    const after = await snapshot(t);
    fake.calls.length = 0;
    await night(t);
    expect(await snapshot(t)).toEqual(after);
    const again = await state(t);
    expect(again.lastRun?.counts.created).toBe(0);
    expect(again.lastRun?.counts.updated).toBe(0);
    // He is linked now, so his English page is not read again.
    expect(fake.calls.filter((c) => !c.startsWith("roster:"))).toEqual([]);
  });

  test("a stint the season continues is extended, and a season with no stint on the club is added; the next night adds nothing", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const kit = await seedPlayer(t, sportId, "Kit Fixturewood", {
      slots: { npbPlayerId: "90000002" },
      teamYears: [{ teamId: teamOf.g, fromYear: 2022, toYear: S - 1 }],
    });
    const moss = await seedPlayer(t, sportId, "Moss Fixturewood", {
      slots: { npbPlayerId: "90000003" },
      teamYears: [{ teamId: teamOf.d, fromYear: 2020, toYear: 2021 }],
    });
    installNpb({
      rosters: {
        g: roster(GIANTS.name, [rp("90000002", "Fixturewood", "Kit"), rp("90000003", "Fixturewood", "Moss")]),
      },
    });
    await night(t);
    const stored = await t.run(async (ctx) => ({ kit: await ctx.db.get(kit), moss: await ctx.db.get(moss) }));
    expect(stored.kit?.teamYears).toEqual([{ teamId: teamOf.g, fromYear: 2022, toYear: S }]);
    expect(stored.moss?.teamYears).toEqual(
      expect.arrayContaining([
        { teamId: teamOf.d, fromYear: 2020, toYear: 2021 },
        { teamId: teamOf.g, fromYear: S, toYear: S },
      ]),
    );
    expect(stored.moss?.teamYears).toHaveLength(2);
    const after = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(after);
    expect((await state(t)).lastRun?.counts.updated).toBe(0);
  });

  test("a name that differs from NB's is a suggestion stamped npb, never a rename; an alias quiets it", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const kit = await seedPlayer(t, sportId, "Kit Fixturewood", {
      slots: { npbPlayerId: "90000002" },
      teamYears: [{ teamId: teamOf.g, fromYear: S, toYear: S }],
    });
    const quiet = await seedPlayer(t, sportId, "Moss Fixturewood", {
      slots: { npbPlayerId: "90000003" },
      aliases: ["Mosu Fixturewood"],
      teamYears: [{ teamId: teamOf.g, fromYear: S, toYear: S }],
    });
    installNpb({
      rosters: {
        g: roster(GIANTS.name, [rp("90000002", "Fixturewood", "Kitto"), rp("90000003", "Fixturewood", "Mosu")]),
      },
    });
    await night(t);
    const rows = await suggestions(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "playerName", targetId: kit, syncSource: "npb", mlbName: "Kitto Fixturewood", season: S });
    expect(rows.some((r) => r.targetId === quiet)).toBe(false);
    expect((await t.run((ctx) => ctx.db.get(kit)))?.name).toBe("Kit Fixturewood");
    // A rerun raises nothing new.
    await night(t);
    expect(await suggestions(t)).toHaveLength(1);
  });

  test("a birth date that differs is a suggestion, never an overwrite; a missing one is filled", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const kit = await seedPlayer(t, sportId, "Kit Fixturewood", {
      slots: { npbPlayerId: "90000002" },
      birthDate: "1990-01-02",
      birthYear: 1990,
      teamYears: [{ teamId: teamOf.g, fromYear: S, toYear: S }],
    });
    const moss = await seedPlayer(t, sportId, "Moss Fixturewood", {
      slots: { npbPlayerId: "90000003" },
      teamYears: [{ teamId: teamOf.g, fromYear: S, toYear: S }],
    });
    installNpb({
      rosters: {
        g: roster(GIANTS.name, [
          rp("90000002", "Fixturewood", "Kit", "1991-03-04"),
          rp("90000003", "Fixturewood", "Moss", "1988-07-09"),
        ]),
      },
    });
    await night(t);
    const rows = await suggestions(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "playerBirthDate", targetId: kit, syncSource: "npb", mlbBirthDate: "1991-03-04" });
    const stored = await t.run(async (ctx) => ({ kit: await ctx.db.get(kit), moss: await ctx.db.get(moss) }));
    expect(stored.kit?.birthDate).toBe("1990-01-02");
    expect(stored.moss?.birthDate).toBe("1988-07-09");
  });

  test("a name two NB players answer to is a question, never a create and never a link", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const one = await seedPlayer(t, sportId, "Hiro Fixturewood", { teamYears: [{ teamId: teamOf.g, fromYear: 2019, toYear: 2019 }] });
    const two = await seedPlayer(t, sportId, "Hiro Fixturewood", { teamYears: [{ teamId: teamOf.g, fromYear: 2018, toYear: 2018 }] });
    installNpb({
      rosters: { g: roster(GIANTS.name, [rp("90000004", "Fixturewood", "Hiro", "1996-05-06")]) },
      en: { "90000004": enPage("Fixturewood", "Hiro", "1996-05-06") },
    });
    await night(t);
    expect(await holderOf(t, "90000004")).toBeNull();
    expect(await allPlayers(t)).toHaveLength(2);
    const rows = await suggestions(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "playerIdentity",
      syncSource: "npb",
      sourceId: { slot: "npbPlayerId", value: "90000004" },
      mlbName: "Hiro Fixturewood",
    });
    const named = new Set([rows[0].targetId, ...(rows[0].kind === "playerIdentity" ? rows[0].otherPlayerIds : [])]);
    expect(named).toEqual(new Set([one, two]));
    // The question stands: the next night asks nothing new and still creates no one.
    await night(t);
    expect(await allPlayers(t)).toHaveLength(2);
    expect(await suggestions(t)).toHaveLength(1);
  });
});

describe("npbSync: names for a person with no English page", () => {
  test("the Japanese page names him: a foreign player's printed romaji title-cased, kana romanized with its other spellings as aliases; nobody who cannot be named is created", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNpb({
      rosters: {
        g: roster(GIANTS.name, [
          rp("90000010", "Placeholder", "One"),
          rp("90000011", "Placeholder", "Two"),
          rp("90000012", "Placeholder", "Three"),
        ]),
      },
      ja: {
        "90000010": jaPage({ romajiName: "ALEX FIXTURE", birthDate: "1993-02-03" }),
        "90000011": jaPage({ kana: "さとう・たろう", birthDate: "1992-04-05" }),
        "90000012": jaPage({ kana: null, romajiName: null }),
      },
    });
    await night(t);
    expect((await holderOf(t, "90000010"))?.name).toBe("Alex Fixture");
    const taro = await holderOf(t, "90000011");
    expect(taro?.name).toBe("Taro Sato");
    expect(taro?.aliases).toEqual(expect.arrayContaining(["Tarou Satou"]));
    expect(taro?.birthDate).toBe("1992-04-05");
    expect(await holderOf(t, "90000012")).toBeNull();
    const s = await state(t);
    expect(s.lastRun?.detail?.failures).toEqual(expect.arrayContaining([expect.stringContaining("Could not name 90000012")]));
    expect((await allPlayers(t)).map((p) => p.name).sort()).toEqual(["Alex Fixture", "Taro Sato"]);
  });

  test("a Japanese page that cannot be read fails the club, whole", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNpb({
      rosters: { g: roster(GIANTS.name, [rp("90000010", "Placeholder", "One"), rp("90000011", "Placeholder", "Two")]) },
      en: { "90000011": enPage("Placeholder", "Two") },
      // 90000010 has no English page and no readable Japanese page.
    });
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    const s = await state(t);
    expect(s.lastRun?.outcome).toBe("partial");
    expect(s.lastRun?.counts.failedFetches).toBe(1);
  });
});

describe("npbSync: what fails", () => {
  test("a club whose roster read fails writes nothing and blocks no other club", async () => {
    const t = convexTest(schema, modules);
    const { teamOf } = await seedWorld(t);
    installNpb({
      rosters: {
        g: { ok: false, error: "npb.jp request failed (roster g): HTTP 500", status: 500 },
        d: roster(DRAGONS.name, [rp("90000021", "Fixturewood", "Dee", "1994-08-09")]),
      },
      en: { "90000021": enPage("Fixturewood", "Dee", "1994-08-09") },
    });
    await night(t);
    const dee = await holderOf(t, "90000021");
    expect(dee?.teamYears).toEqual([{ teamId: teamOf.d, fromYear: S, toYear: S }]);
    const s = await state(t);
    expect(s.lastRun?.outcome).toBe("partial");
    expect(s.lastRun?.counts.failedFetches).toBe(1);
    expect(s.lastRun?.detail?.failures[0]).toContain(GIANTS.name);
    expect(s.lastRun?.detail?.failures[0]).toContain("HTTP 500");
    expect(s.lastSuccessStartedAt).toBeUndefined();
    expect(s.leaseHeldUntil).toBeUndefined();
    expect(await allPlayers(t)).toHaveLength(1);
  });

  test("every club failing writes nothing, runs no apply and still releases the lease", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const down: NpbResult<NpbRoster> = { ok: false, error: "npb.jp request failed: HTTP 503", status: 503 };
    installNpb({ rosters: Object.fromEntries(NPB_CLUBS.map((c) => [c.letter, down])) });
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    const s = await state(t);
    expect(s.lastRun?.outcome).toBe("failed");
    expect(s.leaseHeldUntil).toBeUndefined();
  });

  test("a club whose printed name changed stops (no player of it written) and raises a teamName question; the other clubs go on", async () => {
    const t = convexTest(schema, modules);
    const { teamOf } = await seedWorld(t);
    const fake = installNpb({
      rosters: {
        g: roster("Yomiuri Fixture Kyojin", [rp("90000001", "Fixturewood", "Ari", "1995-04-01")]),
        d: roster(DRAGONS.name, [rp("90000021", "Fixturewood", "Dee", "1994-08-09")]),
      },
      en: { "90000001": enPage("Fixturewood", "Ari"), "90000021": enPage("Fixturewood", "Dee", "1994-08-09") },
    });
    await night(t);
    expect(await holderOf(t, "90000001")).toBeNull();
    expect(await holderOf(t, "90000021")).not.toBeNull();
    // No player page of the stopped club was read.
    expect(fake.calls).not.toContain("en:90000001");
    const rows = await suggestions(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "teamName", targetId: teamOf.g, syncSource: "npb", mlbName: "Yomiuri Fixture Kyojin", season: S });
    // The team row itself is untouched.
    const team = await t.run((ctx) => ctx.db.get(teamOf.g));
    expect(team?.name).toBe(`${GIANTS.name} fixture`);
    const s = await state(t);
    expect(s.lastRun?.detail?.failures).toEqual(expect.arrayContaining([expect.stringContaining("Stopped: Yomiuri Giants")]));
  });

  test("a club whose NB team the code does not pick waits: nothing written, listed in the run detail", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t, [DRAGONS]);
    installNpb({
      rosters: { g: roster(GIANTS.name, [rp("90000001", "Fixturewood", "Ari", "1995-04-01")]) },
      en: { "90000001": enPage("Fixturewood", "Ari", "1995-04-01") },
    });
    await night(t);
    expect(await allPlayers(t)).toHaveLength(0);
    const s = await state(t);
    expect(s.lastRun?.outcome).toBe("ok");
    expect(s.lastRun?.detail?.failures).toEqual(expect.arrayContaining(["Waiting: Yomiuri Giants"]));
  });

  test("the lease blocks a second run: no read, nothing scheduled", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("npbSyncState", { pass: "npbRosters", lease: { runId: "other", expiresAt: Date.now() + 60_000 } }),
    );
    const fake = installNpb();
    const started = await t.action(internal.npbSync.runNow, { dryRun: true });
    expect(started).toEqual({ started: false, reason: "Another NPB sync run holds the lease." });
    expect(fake.calls).toEqual([]);
    expect(await scheduled(t)).toHaveLength(0);
  });

  test("an expired lease is taken over", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("npbSyncState", { pass: "npbRosters", lease: { runId: "gone", expiresAt: Date.now() - 1 } }),
    );
    installNpb();
    const started = await night(t, { dryRun: true });
    expect(started.started).toBe(true);
    expect((await state(t)).leaseHeldUntil).toBeUndefined();
  });
});

describe("npbSync: the safety stop", () => {
  test("a night whose plan passes the created threshold writes nothing until it is overridden", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNpb({
      rosters: {
        g: roster(GIANTS.name, [
          rp("90000031", "Fixturewood", "Aa", "1991-01-01"),
          rp("90000032", "Fixturewood", "Bb", "1992-01-01"),
          rp("90000033", "Fixturewood", "Cc", "1993-01-01"),
        ]),
      },
      en: {
        "90000031": enPage("Fixturewood", "Aa", "1991-01-01"),
        "90000032": enPage("Fixturewood", "Bb", "1992-01-01"),
        "90000033": enPage("Fixturewood", "Cc", "1993-01-01"),
      },
    });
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
});

// ---------------------------------------------------------------------------
// NEO-817: the newest id wins
// ---------------------------------------------------------------------------

describe("npbSync: a person npb.jp gives a new id (NEO-817)", () => {
  const OLD = "90000002";
  const NEW = "90000009";
  const NEW2 = "90000010";

  /** One player holding the old id with a 2024-2025 stint on the Giants; npb.jp now prints him under the new id. */
  async function kitWithNewId(
    t: T,
    over: { teamYears?: "other" | "stale"; birthYear?: number; rowBirth?: string; slots?: Partial<Record<PlayerSourceSlot, string>> } = {},
  ) {
    const { sportId, teamOf } = await seedWorld(t);
    const teamYears =
      over.teamYears === "other"
        ? [{ teamId: teamOf.d, fromYear: 2024, toYear: S }]
        : over.teamYears === "stale"
          ? [{ teamId: teamOf.g, fromYear: 2019, toYear: 2020 }]
          : [{ teamId: teamOf.g, fromYear: 2024, toYear: S }];
    const kit = await seedPlayer(t, sportId, "Kit Fixturewood", {
      slots: { npbPlayerId: OLD, ...(over.slots ?? {}) },
      teamYears,
      ...(over.birthYear !== undefined ? { birthYear: over.birthYear } : {}),
    });
    return { sportId, teamOf, kit };
  }
  const withNew = (rows: NpbRosterPlayer[]) =>
    installNpb({
      rosters: { g: roster(GIANTS.name, rows) },
      en: {
        [NEW]: enPage("Fixturewood", "Kit", "1990-05-05"),
        [NEW2]: enPage("Fixturewood", "Kit", "1990-05-05"),
      },
    });
  const idsSwapped = async (t: T) => (await state(t)).lastRun?.detail?.counts.idsSwapped ?? 0;

  test("swaps the held id for the new one with nothing else changed, asks nothing, and a second night writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { kit } = await kitWithNewId(t);
    withNew([rp(NEW, "Fixturewood", "Kit", "1990-05-05")]);
    const before = await t.run((ctx) => ctx.db.get(kit));
    await night(t);
    expect((await holderOf(t, NEW))?._id).toBe(kit);
    expect(await holderOf(t, OLD)).toBeNull();
    const after = await t.run((ctx) => ctx.db.get(kit));
    expect(after).toEqual(before);
    expect(await suggestions(t)).toHaveLength(0);
    expect(await allPlayers(t)).toHaveLength(1);
    expect(await idsSwapped(t)).toBe(1);
    // The next night he is an ordinary linked player (npb.jp's birth date fills the gap, as for anyone);
    // no id changes, and the night after that writes nothing.
    await night(t);
    expect(await idsSwapped(t)).toBe(0);
    expect((await holderOf(t, NEW))?._id).toBe(kit);
    const stored = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(stored);
    expect(await idsSwapped(t)).toBe(0);
  });

  test("a dry run writes nothing and counts the swap the apply will make", async () => {
    const t = convexTest(schema, modules);
    await kitWithNewId(t);
    withNew([rp(NEW, "Fixturewood", "Kit", "1990-05-05")]);
    const before = await snapshot(t);
    await night(t, { dryRun: true });
    expect(await snapshot(t)).toEqual(before);
    expect(await idsSwapped(t)).toBe(1);
  });

  test("a question already open about the new id is gone the same night", async () => {
    const t = convexTest(schema, modules);
    const { kit } = await kitWithNewId(t);
    // Night one: both ids are on the roster, so it is two people: the sync asks.
    withNew([rp(OLD, "Fixturewood", "Kit", "1990-05-05"), rp(NEW, "Fixturewood", "Kit", "1990-05-05")]);
    await night(t);
    const asked = await suggestions(t);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ kind: "playerIdentity", sourceId: { slot: "npbPlayerId", value: NEW } });
    expect(await holderOf(t, NEW)).toBeNull();
    // Night two: the old id is gone from the page; the id swaps and the question is swept.
    withNew([rp(NEW, "Fixturewood", "Kit", "1990-05-05")]);
    await night(t);
    expect((await holderOf(t, NEW))?._id).toBe(kit);
    expect(await holderOf(t, OLD)).toBeNull();
    expect(await suggestions(t)).toHaveLength(0);
    expect(await idsSwapped(t)).toBe(1);
  });

  test("both ids on the club's page ask, also when they land in different chunks", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf, kit } = await kitWithNewId(t);
    const fillers: NpbRosterPlayer[] = [];
    for (let i = 0; i < 30; i++) {
      const id = `9100${String(i).padStart(4, "0")}`;
      await seedPlayer(t, sportId, `Filler${String.fromCharCode(97 + (i % 26))}${i >= 26 ? "x" : ""} Fixturewood`, {
        slots: { npbPlayerId: id },
        teamYears: [{ teamId: teamOf.g, fromYear: S, toYear: S }],
      });
      fillers.push(rp(id, "Fixturewood", `Filler${String.fromCharCode(97 + (i % 26))}${i >= 26 ? "x" : ""}`));
    }
    withNew([rp(NEW, "Fixturewood", "Kit", "1990-05-05"), ...fillers, rp(OLD, "Fixturewood", "Kit", "1990-05-05")]);
    await night(t);
    expect(await holderOf(t, NEW)).toBeNull();
    expect((await holderOf(t, OLD))?._id).toBe(kit);
    expect((await suggestions(t)).filter((r) => r.kind === "playerIdentity")).toHaveLength(1);
    expect(await idsSwapped(t)).toBe(0);
  });

  test("the old id on the club's page under his alias, the new id in a different chunk: asks, whichever comes first", async () => {
    // Another normalised name from the new id's, so no tie holds the swap: only the club's whole id list does.
    for (const order of ["old id first", "new id first"] as const) {
      const t = convexTest(schema, modules);
      const { sportId, teamOf, kit } = await kitWithNewId(t);
      await t.run(async (ctx) => {
        await ctx.db.patch(kit, { aliases: ["Katsu Fixturewood"] });
        await ctx.db.insert("playerAliases", {
          playerId: kit,
          sportId,
          aliasNormalized: normalizePlayerName("Katsu Fixturewood"),
        });
      });
      const fillers: NpbRosterPlayer[] = [];
      for (let i = 0; i < 30; i++) {
        const id = `9100${String(i).padStart(4, "0")}`;
        const first = `Filler${String.fromCharCode(97 + (i % 26))}${i >= 26 ? "x" : ""}`;
        await seedPlayer(t, sportId, `${first} Fixturewood`, {
          slots: { npbPlayerId: id },
          teamYears: [{ teamId: teamOf.g, fromYear: S, toYear: S }],
        });
        fillers.push(rp(id, "Fixturewood", first));
      }
      const oldRow = rp(OLD, "Fixturewood", "Katsu", "1990-05-05");
      const newRow = rp(NEW, "Fixturewood", "Kit", "1990-05-05");
      withNew(order === "old id first" ? [oldRow, ...fillers, newRow] : [newRow, ...fillers, oldRow]);
      await night(t);
      expect(await holderOf(t, NEW)).toBeNull();
      expect((await holderOf(t, OLD))?._id).toBe(kit);
      expect((await suggestions(t)).filter((r) => r.kind === "playerIdentity")).toHaveLength(1);
      expect(await idsSwapped(t)).toBe(0);
    }
  });

  test("a stint on another club, or one that does not cover the season, keeps today's behaviour (no swap)", async () => {
    for (const teamYears of ["other", "stale"] as const) {
      const t = convexTest(schema, modules);
      const { kit } = await kitWithNewId(t, { teamYears });
      withNew([rp(NEW, "Fixturewood", "Kit", "1990-05-05")]);
      await night(t);
      expect(await holderOf(t, NEW)).toBeNull();
      expect((await holderOf(t, OLD))?._id).toBe(kit);
      expect((await suggestions(t)).filter((r) => r.kind === "playerIdentity")).toHaveLength(1);
      expect(await idsSwapped(t)).toBe(0);
    }
  });

  test("a stint with no dates counts as covering the season", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const kit = await seedPlayer(t, sportId, "Kit Fixturewood", {
      slots: { npbPlayerId: OLD },
      teamYears: [{ teamId: teamOf.g }],
    });
    withNew([rp(NEW, "Fixturewood", "Kit", "1990-05-05")]);
    await night(t);
    expect((await holderOf(t, NEW))?._id).toBe(kit);
    expect(await holderOf(t, OLD)).toBeNull();
  });

  test("birth years that conflict keep today's behaviour; the same year swaps", async () => {
    const t = convexTest(schema, modules);
    const { kit } = await kitWithNewId(t, { birthYear: 1985 });
    withNew([rp(NEW, "Fixturewood", "Kit", "1990-05-05")]);
    await night(t);
    // Today's path: a different birth year is a different person, created beside him.
    expect((await holderOf(t, NEW))?._id).not.toBe(kit);
    expect((await holderOf(t, OLD))?._id).toBe(kit);
    expect(await allPlayers(t)).toHaveLength(2);
    expect(await idsSwapped(t)).toBe(0);

    const same = convexTest(schema, modules);
    const { kit: kit2 } = await kitWithNewId(same, { birthYear: 1990 });
    withNew([rp(NEW, "Fixturewood", "Kit", "1990-05-05")]);
    await night(same);
    expect((await holderOf(same, NEW))?._id).toBe(kit2);
  });

  test("two namesakes keep today's behaviour: it asks", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await kitWithNewId(t);
    await seedPlayer(t, sportId, "Kit Fixturewood", { teamYears: [{ teamId: teamOf.g, fromYear: S, toYear: S }] });
    withNew([rp(NEW, "Fixturewood", "Kit", "1990-05-05")]);
    await night(t);
    expect(await holderOf(t, NEW)).toBeNull();
    expect((await suggestions(t)).filter((r) => r.kind === "playerIdentity")).toHaveLength(1);
    expect(await idsSwapped(t)).toBe(0);
  });

  test("a player known by another name (an alias) is found as one namesake and swaps", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const kit = await seedPlayer(t, sportId, "Katsu Fixturewood", {
      slots: { npbPlayerId: OLD },
      aliases: ["Kit Fixturewood"],
      teamYears: [{ teamId: teamOf.g, fromYear: 2024, toYear: S }],
    });
    await t.run((ctx) =>
      ctx.db.insert("playerAliases", {
        playerId: kit,
        sportId,
        aliasNormalized: normalizePlayerName("Kit Fixturewood"),
      }),
    );
    withNew([rp(NEW, "Fixturewood", "Kit", "1990-05-05")]);
    await night(t);
    expect((await holderOf(t, NEW))?._id).toBe(kit);
    expect(await holderOf(t, OLD)).toBeNull();
  });

  test("two new ids for one player: neither swaps", async () => {
    const t = convexTest(schema, modules);
    const { kit } = await kitWithNewId(t);
    withNew([rp(NEW, "Fixturewood", "Kit", "1990-05-05"), rp(NEW2, "Fixturewood", "Kit", "1990-05-05")]);
    await night(t);
    expect(await holderOf(t, NEW)).toBeNull();
    expect(await holderOf(t, NEW2)).toBeNull();
    expect((await holderOf(t, OLD))?._id).toBe(kit);
    expect(await idsSwapped(t)).toBe(0);
  });

  test("two new ids for one player in different chunks: neither swaps, on two nights", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf, kit } = await kitWithNewId(t);
    const fillers: NpbRosterPlayer[] = [];
    for (let i = 0; i < 30; i++) {
      const id = `9100${String(i).padStart(4, "0")}`;
      const first = `Filler${String.fromCharCode(97 + (i % 26))}${i >= 26 ? "x" : ""}`;
      await seedPlayer(t, sportId, `${first} Fixturewood`, {
        slots: { npbPlayerId: id },
        teamYears: [{ teamId: teamOf.g, fromYear: S, toYear: S }],
      });
      fillers.push(rp(id, "Fixturewood", first));
    }
    for (let night_ = 0; night_ < 2; night_++) {
      withNew([rp(NEW, "Fixturewood", "Kit", "1990-05-05"), ...fillers, rp(NEW2, "Fixturewood", "Kit", "1990-05-05")]);
      await night(t);
      expect(await holderOf(t, NEW)).toBeNull();
      expect(await holderOf(t, NEW2)).toBeNull();
      expect((await holderOf(t, OLD))?._id).toBe(kit);
      expect(await idsSwapped(t)).toBe(0);
    }
  });

  test("a namesake too young at the season is not swapped onto: today's new player follows", async () => {
    const t = convexTest(schema, modules);
    const { kit } = await kitWithNewId(t, { birthYear: S - 14 });
    // His page agrees with his birth year (2012): only the loader's age rule stands in the way.
    installNpb({
      rosters: { g: roster(GIANTS.name, [rp(NEW, "Fixturewood", "Kit", `${S - 14}-05-05`)]) },
      en: { [NEW]: enPage("Fixturewood", "Kit", `${S - 14}-05-05`) },
    });
    await night(t);
    expect((await holderOf(t, OLD))?._id).toBe(kit);
    const created = await holderOf(t, NEW);
    expect(created).not.toBeNull();
    expect(created?._id).not.toBe(kit);
    expect(await idsSwapped(t)).toBe(0);
  });

  test("a call without the club's id list never swaps", async () => {
    const t = convexTest(schema, modules);
    const { kit, teamOf } = await kitWithNewId(t);
    const args = {
      plan: false,
      season: S,
      teamId: teamOf.g,
      npbTeamCode: GIANTS.code,
      loadStartedAt: Date.now(),
      rows: [{ npbId: NEW, name: "Kit Fixturewood", birthDate: "1990-05-05" }],
    };
    await t.mutation(internal.npbSyncWrites.applyNpbRoster, args);
    expect(await holderOf(t, NEW)).toBeNull();
    expect((await holderOf(t, OLD))?._id).toBe(kit);
    // The same call with the list swaps.
    await t.mutation(internal.npbSyncWrites.applyNpbRoster, { ...args, fetchedIds: [NEW] });
    expect((await holderOf(t, NEW))?._id).toBe(kit);
  });
});
