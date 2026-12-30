/**
 * NEO-956 - the nightly soccer sync end to end on convex-test, with ESPN
 * answered by a stubbed `fetch` (nothing reaches the network). Every person,
 * club and id is invented (athlete ids 94001xx, club ids 94000xx).
 *
 * A league a test says nothing about lists one filler club no NB team holds, so
 * its step succeeds and writes nothing.
 */
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { ESPN_SOCCER_LEAGUES, type EspnSoccerLeagueSlug } from "./adapters/espnSoccer";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName, syncPlayerAliases } from "./players";
import { freshSoccerCarry, soccerSyncIo } from "./soccerSync";
import { soccerNameMatchMayLink } from "./lib/soccerSync/nameMatch";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import { COUNT_KEYS } from "./lib/mlbSync/runCounts";
import { DEFAULT_SAFETY_THRESHOLDS } from "./lib/mlbSync/safetyStop";
import type { PlayerSourceSlot } from "./lib/sourceSlots";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = TestConvex<typeof schema>;

/** Inside the default 2026 season below. */
const NOW = Date.UTC(2026, 10, 15);
const LAST_UPDATED = 1_700_000_000_000;

const ROVERS = "9400001";
const ATHLETIC = "9400002";
const ROVERS_W = "9400011";
const ATHLETIC_W = "9400012";
const WANDERERS = "9400021";
const UNLINKED = "9400099";

beforeEach(() => {
  vi.stubEnv("SOCCER_SYNC_ENABLED", "true");
  soccerSyncIo.now = () => NOW;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  soccerSyncIo.now = () => Date.now();
});

// ---------------------------------------------------------------------------
// A made-up ESPN
// ---------------------------------------------------------------------------

type Athlete = { id: string; name: string; born?: string };
type Roster = { athletes: Athlete[]; year?: number; from?: number; status?: number };
type World = {
  /** The clubs each league lists; a league not named lists the filler club. */
  leagues: Partial<Record<EspnSoccerLeagueSlug, string[]>>;
  rosters: Record<string, Roster>;
  /** `${league}` -> the HTTP status its list answers. */
  listStatus: Record<string, number>;
  /** `${league}` -> how many of its season-date reads fail before one works. */
  datesFail: Record<string, number>;
  /** `${league}` -> the season's first and last day; default 1 Jul to 30 Jun. */
  dates: Record<string, { start: string; end: string }>;
};

const emptyWorld = (): World => ({ leagues: {}, rosters: {}, listStatus: {}, datesFail: {}, dates: {} });

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function installEspn(world: World) {
  const calls: string[] = [];
  const fake = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    let m = /\/soccer\/([a-z0-9._]+)\/teams\?limit=200$/.exec(url);
    if (m) {
      const league = m[1] as EspnSoccerLeagueSlug;
      if (world.listStatus[league]) return json({}, world.listStatus[league]);
      const ids = world.leagues[league] ?? [UNLINKED];
      return json({ sports: [{ leagues: [{ teams: ids.map((id) => ({ team: { id, displayName: `Club ${id}` } })) }] }] });
    }
    m = /\/soccer\/([a-z0-9._]+)\/teams\/(\d+)\/roster$/.exec(url);
    if (m) {
      const roster = world.rosters[m[2]] ?? { athletes: [] };
      if (roster.status) return json({}, roster.status);
      const year = roster.year ?? 2026;
      return json({
        season: { year },
        ...(roster.from ? { dataFromSeason: roster.from } : {}),
        athletes: roster.athletes.map((a) => ({
          id: a.id,
          displayName: a.name,
          ...(a.born ? { dateOfBirth: `${a.born}T08:00Z` } : {}),
        })),
      });
    }
    m = /\/leagues\/([a-z0-9._]+)\/seasons\/(\d+)$/.exec(url);
    if (m) {
      const [, league, yearText] = m;
      if ((world.datesFail[league] ?? 0) > 0) {
        world.datesFail[league] -= 1;
        return json({}, 404);
      }
      const year = Number(yearText);
      const window = world.dates[league] ?? { start: `${year}-07-01T04:00Z`, end: `${year + 1}-06-30T04:00Z` };
      return json({ year, startDate: window.start, endDate: window.end });
    }
    throw new Error(`Unexpected request in a test: ${url}`);
  });
  vi.stubGlobal("fetch", fake);
  return { fake, calls };
}

const person = (id: string, name: string, born = "2000-05-05"): Athlete => ({ id, name, born });

/** Two men's clubs in one league, one women's club. */
function standardWorld(): World {
  const w = emptyWorld();
  w.leagues["eng.1"] = [ROVERS];
  w.leagues["eng.2"] = [ATHLETIC];
  w.leagues["usa.nwsl"] = [ROVERS_W];
  w.rosters[ROVERS] = { athletes: [person("9400101", "Corwin Ashbell"), person("9400102", "Dalton Quillmere")] };
  w.rosters[ATHLETIC] = { athletes: [person("9400103", "Ewan Marlowe")] };
  w.rosters[ROVERS_W] = { athletes: [person("9400201", "Rowena Thistledown")] };
  return w;
}

// ---------------------------------------------------------------------------
// Seeds and reads
// ---------------------------------------------------------------------------

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Soccer",
      platformData: {},
      children: [],
      lastUpdated: LAST_UPDATED,
    });
    const leagueId = await ctx.db.insert("leagues", {
      name: "Invented Premier Division",
      nameNormalized: "invented premier division",
      sportId,
      level: "major",
      lastUpdated: LAST_UPDATED,
    });
    // The loader's own team test reads top leagues only, so the women's-club rule is what decides here.
    const secondTierId = await ctx.db.insert("leagues", {
      name: "Invented Second Division",
      nameNormalized: "invented second division",
      sportId,
      level: "minor",
      lastUpdated: LAST_UPDATED,
    });
    const team = (espnSoccerTeamId: string, name: string, inLeague = leagueId) =>
      ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        leagueId: inLeague,
        externalIds: { espnSoccerTeamId },
        lastUpdated: LAST_UPDATED,
      });
    return {
      sportId,
      rovers: await team(ROVERS, "Harbor Rovers"),
      athletic: await team(ATHLETIC, "Prairie Athletic"),
      roversW: await team(ROVERS_W, "Harbor Rovers Women"),
      athleticW: await team(ATHLETIC_W, "Prairie Athletic Women", secondTierId),
      // In no women's league list.
      wanderers: await team(WANDERERS, "Meadow Wanderers", secondTierId),
    };
  });
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: {
    slots?: Array<[PlayerSourceSlot, string]>;
    birthDate?: string;
    birthYear?: number;
    aliases?: string[];
    teamYears?: Array<{ teamId: Id<"teams">; fromYear?: number; toYear?: number; role?: "manager" }>;
  } = {},
) {
  return t.run(async (ctx) => {
    const { slots, ...fields } = extra;
    const id = await ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...fields,
      lastUpdated: LAST_UPDATED,
    });
    for (const [slot, value] of slots ?? []) await linkPlayerSourceId(ctx, id, slot, value);
    if (fields.aliases) await syncPlayerAliases(ctx, { playerId: id, aliases: fields.aliases });
    return id;
  });
}

const scheduled = (t: T) => t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());

async function settle(t: T) {
  for (let i = 0; i < 2000; i++) {
    await drainScheduled(t);
    const open = (await scheduled(t)).filter((s) => s.state.kind === "pending" || s.state.kind === "inProgress");
    if (open.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("The sync chain did not finish.");
}

async function night(t: T, args: { dryRun?: boolean; override?: boolean } = {}) {
  // The loader marks a player created at or after the run's start as this run's, so the seeds must be older.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = await t.action(internal.soccerSync.runNow, args);
  await settle(t);
  return started;
}

const state = async (t: T) => {
  const rows = await t.query(internal.soccerSyncWrites.readState, {});
  return Object.fromEntries(rows.map((r) => [r.pass, r])) as Record<"mensClubs" | "womensClubs", (typeof rows)[number]>;
};

const snapshot = (t: T) =>
  t.run(async (ctx) => ({
    players: (await ctx.db.query("players").collect()).map(({ lastUpdated: _l, ...rest }) => rest),
    sourceIds: await ctx.db.query("playerSourceIds").collect(),
    suggestions: (await ctx.db.query("mlbSyncSuggestions").collect()).map((r) => r._id),
    teams: (await ctx.db.query("teams").collect()).length,
  }));

const holderOf = (t: T, slot: PlayerSourceSlot, value: string) =>
  t.run(async (ctx) => {
    const rows = await ctx.db
      .query("playerSourceIds")
      .withIndex("by_slot_and_value", (q) => q.eq("slot", slot).eq("value", value))
      .collect();
    return rows.length === 1 ? await ctx.db.get(rows[0].playerId) : null;
  });

const questions = (t: T) => t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect());

const writeCounts = (counts: Record<string, number> | undefined) =>
  Object.fromEntries(
    COUNT_KEYS.filter((k) => !["fetched", "failedFetches", "teamsWaiting", "suggestionsCleared"].includes(k)).map(
      (k) => [k, counts?.[k] ?? 0],
    ),
  );

const season = (teamId: Id<"teams">) => ({ teamId, fromYear: 2026, toYear: 2026 });

const requestsFor = (calls: string[], league: string) => calls.filter((c) => c.includes(`/${league}/`));

/** A second NB row holding an ESPN team id another seeded row already holds. */
const addEraRow = (
  t: T,
  sportId: Id<"selectorOptions">,
  espnSoccerTeamId: string,
  name: string,
  yearsActive?: { from: number; to?: number },
) =>
  t.run(async (ctx) =>
    ctx.db.insert("teams", {
      name,
      nameNormalized: normalizeTeamName(name),
      sportId,
      externalIds: { espnSoccerTeamId },
      ...(yearsActive ? { yearsActive } : {}),
      lastUpdated: LAST_UPDATED,
    }),
  );

/** A national side: a team of an international league, with no ESPN club id. */
const addNationalTeam = (t: T, sportId: Id<"selectorOptions">) =>
  t.run(async (ctx) => {
    const leagueId = await ctx.db.insert("leagues", {
      name: "Invented Nations Cup",
      nameNormalized: "invented nations cup",
      sportId,
      level: "international",
      lastUpdated: LAST_UPDATED,
    });
    return ctx.db.insert("teams", {
      name: "Invented Isles",
      nameNormalized: normalizeTeamName("Invented Isles"),
      sportId,
      leagueId,
      lastUpdated: LAST_UPDATED,
    });
  });

/** The scheduled steps that ended by throwing, as `step.kind`. */
const failedSteps = async (t: T) =>
  (await scheduled(t))
    .filter((s) => s.state.kind === "failed")
    .map((s) => (s.args[0] as { step?: { kind?: string } }).step?.kind);

// ---------------------------------------------------------------------------
// The flag
// ---------------------------------------------------------------------------

describe("soccerSync: the flag", () => {
  test("flag off: the cron entry and a real run start nothing: 0 fetches, 0 writes, no state row", async () => {
    vi.stubEnv("SOCCER_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installEspn(standardWorld());
    const before = await snapshot(t);
    const off = { started: false, reason: "SOCCER_SYNC_ENABLED is not true." };
    expect(await t.action(internal.soccerSync.nightly, {})).toEqual(off);
    expect(await t.action(internal.soccerSync.runNow, {})).toEqual(off);
    await settle(t);
    expect(fake).not.toHaveBeenCalled();
    expect(await scheduled(t)).toHaveLength(0);
    expect(await snapshot(t)).toEqual(before);
    expect(await t.run(async (ctx) => ctx.db.query("soccerSyncState").collect())).toEqual([]);
  });

  test("an apply mutation refuses on its own when the flag is off", async () => {
    vi.stubEnv("SOCCER_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await expect(
      t.mutation(internal.soccerSyncWrites.applyRoster, {
        plan: false,
        pass: "mensClubs",
        season: 2026,
        teamId: w.rovers,
        teamCode: ROVERS,
        loadStartedAt: NOW,
        rows: [{ athleteId: "9400101", fullName: "Corwin Ashbell" }],
      }),
    ).rejects.toThrow(/SOCCER_SYNC_ENABLED/);
  });

  test("a dry run needs no flag, writes nothing but its summary and counts what the real run does", async () => {
    vi.stubEnv("SOCCER_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installEspn(standardWorld());
    const before = await snapshot(t);
    expect((await night(t, { dryRun: true })).started).toBe(true);
    expect(await snapshot(t)).toEqual(before);
    const dry = await state(t);
    expect(dry.mensClubs.lastRun?.outcome).toBe("ok");
    expect(dry.mensClubs.lastRun?.detail?.dryRun).toBe(true);
    expect(dry.mensClubs.lastSuccessStartedAt).toBeUndefined();
    expect(dry.mensClubs.lastRun?.counts.created).toBe(3);
    expect(dry.womensClubs.lastRun?.counts.created).toBe(1);

    vi.stubEnv("SOCCER_SYNC_ENABLED", "true");
    await night(t);
    const real = await state(t);
    for (const pass of ["mensClubs", "womensClubs"] as const) {
      expect(writeCounts(real[pass].lastRun?.detail?.counts)).toEqual(writeCounts(dry[pass].lastRun?.detail?.counts));
      expect(writeCounts(real[pass].lastRun?.detail?.planCounts)).toEqual(
        writeCounts(dry[pass].lastRun?.detail?.counts),
      );
    }
  });
});

// ---------------------------------------------------------------------------
// A night
// ---------------------------------------------------------------------------

describe("soccerSync: a night", () => {
  test("the first night writes each club's season under its own slot; a rerun writes 0", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    installEspn(standardWorld());
    expect((await night(t)).started).toBe(true);

    expect(await holderOf(t, "espnSoccerAthleteId", "9400101")).toMatchObject({
      name: "Corwin Ashbell",
      birthDate: "2000-05-05",
      teamYears: [season(w.rovers)],
    });
    expect((await holderOf(t, "espnSoccerAthleteId", "9400103"))?.teamYears).toEqual([season(w.athletic)]);
    expect((await holderOf(t, "espnWomensSoccerAthleteId", "9400201"))?.teamYears).toEqual([season(w.roversW)]);
    expect(await holderOf(t, "espnSoccerAthleteId", "9400201")).toBeNull();

    const first = await state(t);
    for (const pass of ["mensClubs", "womensClubs"] as const) {
      expect(first[pass].lastRun?.outcome).toBe("ok");
      expect(first[pass].lastRun?.season).toBeUndefined();
      expect(first[pass].lastSuccessStartedAt).toBeDefined();
    }
    expect(first.mensClubs.leaseHeldUntil).toBeUndefined();
    expect(first.mensClubs.leagueSeasons).toEqual([
      { league: "eng.1", season: 2026, clubs: [ROVERS] },
      { league: "eng.2", season: 2026, clubs: [ATHLETIC] },
    ]);
    expect(first.womensClubs.leagueSeasons).toEqual([{ league: "usa.nwsl", season: 2026, clubs: [ROVERS_W] }]);
    // The filler club is nobody's: listed as waiting, never fetched, never created.
    expect(first.mensClubs.lastRun?.detail?.failures.join(" ")).toContain(UNLINKED);
    expect((await snapshot(t)).teams).toBe(5);

    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    const second = await state(t);
    for (const pass of ["mensClubs", "womensClubs"] as const) {
      expect(second[pass].lastRun?.outcome).toBe("ok");
      expect(Object.values(writeCounts(second[pass].lastRun?.counts)).every((n) => n === 0)).toBe(true);
    }
  });

  test("a player who moved keeps the season at both clubs", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, "Corwin Ashbell", {
      slots: [["espnSoccerAthleteId", "9400101"]],
      birthDate: "2000-05-05",
      teamYears: [season(w.athletic)],
    });
    installEspn(standardWorld());
    await night(t);
    const player = await t.run(async (ctx) => ctx.db.get(id));
    expect(player?.teamYears).toEqual(expect.arrayContaining([season(w.athletic), season(w.rovers)]));
    expect(player?.teamYears).toHaveLength(2);
  });

  test("a club in the continental competition and a domestic league is read once; one only there is read", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    delete world.leagues["eng.2"];
    world.leagues["uefa.champions"] = [ROVERS, ATHLETIC];
    const { calls } = installEspn(world);
    await night(t, { dryRun: true });
    expect(calls.filter((c) => c.endsWith(`/teams/${ROVERS}/roster`))).toEqual([
      expect.stringContaining("/eng.1/"),
    ]);
    expect(calls.filter((c) => c.endsWith(`/teams/${ATHLETIC}/roster`))).toEqual([
      expect.stringContaining("/uefa.champions/"),
    ]);
    expect(w.athletic).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

describe("soccerSync: failures", () => {
  test("a failed league writes nothing while the others apply", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.datesFail["eng.2"] = 100;
    world.listStatus["esp.1"] = 404;
    installEspn(world);
    await night(t);
    expect(await holderOf(t, "espnSoccerAthleteId", "9400101")).not.toBeNull();
    expect(await holderOf(t, "espnSoccerAthleteId", "9400103")).toBeNull();
    const s = await state(t);
    expect(s.mensClubs.lastRun?.outcome).toBe("partial");
    expect(s.mensClubs.lastRun?.error).toContain("eng.2");
    expect(s.mensClubs.lastRun?.error).toContain("esp.1");
    expect(s.mensClubs.lastSuccessStartedAt).toBeUndefined();
    expect(s.womensClubs.lastRun?.outcome).toBe("ok");
  });

  test("one club's failed roster skips that club only; an empty roster is a note", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.leagues["eng.1"] = [ROVERS, ATHLETIC];
    delete world.leagues["eng.2"];
    world.rosters[ATHLETIC] = { athletes: [], status: 404 };
    world.rosters[ROVERS_W] = { athletes: [] };
    installEspn(world);
    await night(t);
    expect(await holderOf(t, "espnSoccerAthleteId", "9400101")).not.toBeNull();
    const s = await state(t);
    expect(s.mensClubs.lastRun?.outcome).toBe("partial");
    expect(s.mensClubs.lastRun?.error).toContain(ATHLETIC);
    expect(s.womensClubs.lastRun?.outcome).toBe("ok");
    expect(s.womensClubs.lastRun?.detail?.failures.join(" ")).toContain("ESPN lists nobody");
  });

  test("a league that fails in the plan is not visited by the apply, so its recovery halts nothing", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.datesFail["eng.2"] = 1;
    const { calls } = installEspn(world);
    // eng.2 works by the time the apply runs; it is not read again, so it adds nothing past the plan.
    await night(t);
    expect(requestsFor(calls, "eng.2").filter((c) => c.includes("teams?limit"))).toHaveLength(1);
    expect(await holderOf(t, "espnSoccerAthleteId", "9400103")).toBeNull();
    expect(await holderOf(t, "espnSoccerAthleteId", "9400101")).not.toBeNull();
    const s = await state(t);
    expect(s.mensClubs.lastRun?.outcome).toBe("partial");
    expect(s.mensClubs.lastRun?.error).not.toContain("plan");
    expect(s.mensClubs.lastRun?.counts.created).toBe(2);
  });

  test.each([
    { gender: "men", domestic: "eng.1", continental: "uefa.champions", club: ROVERS, athlete: "9400101", slot: "espnSoccerAthleteId", pass: "mensClubs" },
    { gender: "women", domestic: "usa.nwsl", continental: "uefa.wchampions", club: ROVERS_W, athlete: "9400201", slot: "espnWomensSoccerAthleteId", pass: "womensClubs" },
  ] as const)(
    "a failed $gender's domestic club list skips that gender's continental league, with a note",
    async ({ gender, domestic, continental, club, athlete, slot, pass }) => {
      const t = convexTest(schema, modules);
      await seedWorld(t);
      const world = standardWorld();
      world.listStatus[domestic] = 404;
      world.leagues[continental] = [club];
      const { calls } = installEspn(world);
      await night(t);
      expect(calls.filter((c) => c.endsWith(`/teams/${club}/roster`))).toEqual([]);
      expect(await holderOf(t, slot, athlete)).toBeNull();
      const s = await state(t);
      expect(s[pass].lastRun?.outcome).toBe("partial");
      expect(s[pass].lastRun?.detail?.failures).toContain(
        `${continental}: not read tonight, because a ${gender}'s domestic league's club list could not be read.`,
      );
      expect(s[pass].leagueSeasons?.map((e) => e.league)).not.toContain(continental);
      // The other gender's continental league is read as usual.
      const other = gender === "men" ? "uefa.wchampions" : "uefa.champions";
      const otherPass = gender === "men" ? "womensClubs" : "mensClubs";
      expect(requestsFor(calls, other).some((c) => c.includes("teams?limit"))).toBe(true);
      expect(s[otherPass].lastRun?.outcome).toBe("ok");
      expect(s[otherPass].lastRun?.detail?.failures.join(" ")).not.toContain("not read tonight");
    },
  );

  test("the run detail orders failures, notes, waiting clubs, folded notes and splits the waiting clubs", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    const unlinked = Array.from({ length: 60 }, (_, i) => String(9400500 + i));
    world.leagues["eng.1"] = [ROVERS, ATHLETIC, WANDERERS, ...unlinked];
    delete world.leagues["eng.2"];
    world.leagues["usa.nwsl"] = [ROVERS_W, ATHLETIC_W];
    world.rosters[ROVERS_W] = { ...world.rosters[ROVERS_W], from: 2027 };
    world.rosters[ATHLETIC_W] = { athletes: [person("9400202", "Linnet Oakhollow")], from: 2027 };
    world.listStatus["esp.1"] = 404;
    world.rosters[ROVERS] = {
      athletes: [
        person("9400101", "Corwin Ashbell"),
        person("9400104", "Invented Ba&#287;Li"),
        person("9400105", "Invented Dem&#305;R"),
      ],
    };
    world.rosters[ATHLETIC] = { athletes: [] };
    world.rosters[WANDERERS] = { athletes: [] };
    installEspn(world);
    await night(t);

    const after = await state(t);
    expect(after.womensClubs.lastRun?.detail?.failures).toContain(
      "usa.nwsl: ESPN's roster holds the 2027 squad for 2 club(s); they were skipped.",
    );
    const lines = after.mensClubs.lastRun?.detail?.failures ?? [];
    expect(lines[0]).toContain("esp.1");
    expect(lines).toContain("eng.1: ESPN lists nobody for 2 club(s); nothing was written for them.");
    expect(lines).toContain(
      "eng.1: ESPN writes 2 name(s) with wrong capitals; nothing is created or renamed from them.",
    );
    const waiting = lines.filter((line) => line.startsWith("Waiting: eng.1:"));
    expect(waiting.length).toBeGreaterThan(1);
    expect(lines.every((line) => line.length <= 500)).toBe(true);
    const lastNote = lines.findLastIndex((line) => line.includes("not read tonight"));
    const firstWaiting = lines.findIndex((line) => line.startsWith("Waiting:"));
    const firstFolded = lines.findIndex((line) => line.includes("ESPN lists nobody"));
    expect(lastNote).toBeGreaterThan(0);
    expect(firstWaiting).toBeGreaterThan(lastNote);
    expect(firstFolded).toBeGreaterThan(lines.findLastIndex((line) => line.startsWith("Waiting:")));
    expect(lines.some((line) => line.includes("more line(s)"))).toBe(false);
    for (const id of unlinked) {
      expect(waiting.filter((line) => line.includes(`Club ${id} (${id})`))).toHaveLength(1);
    }
  });

  // Each failed roster is one line, and the filler club adds one waiting line.
  test.each([
    { failed: 24, stored: 25, last: /^Waiting: / },
    { failed: 25, stored: 25, last: /^and 2 more line\(s\)$/ },
    { failed: 30, stored: 25, last: /^and 7 more line\(s\)$/ },
  ])("the run detail with $failed failed rosters ends in $last", async ({ failed, stored, last }) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    const ids = Array.from({ length: failed }, (_, i) => String(9400700 + i));
    world.leagues["eng.1"] = ids;
    delete world.leagues["eng.2"];
    for (const id of ids) {
      await addEraRow(t, w.sportId, id, `Invented Side ${id}`);
      world.rosters[id] = { athletes: [], status: 404 };
    }
    installEspn(world);
    await night(t);

    const lines = (await state(t)).mensClubs.lastRun?.detail?.failures ?? [];
    expect(lines).toHaveLength(stored);
    expect(lines.at(-1)).toMatch(last);
    expect(lines.slice(0, 24).every((line) => line.startsWith("eng.1 Club "))).toBe(true);
  });

  test("a 403 stops the rest of the night's requests", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.rosters[ROVERS] = { athletes: [], status: 403 };
    const { calls } = installEspn(world);
    await night(t);
    expect(requestsFor(calls, "eng.2")).toHaveLength(0);
    expect(requestsFor(calls, "usa.nwsl")).toHaveLength(0);
    expect(calls.at(-1)).toContain(`/teams/${ROVERS}/roster`);
    const s = await state(t);
    expect(s.mensClubs.lastRun?.outcome).not.toBe("ok");
    expect(s.womensClubs.lastRun?.outcome).not.toBe("ok");
    expect((await snapshot(t)).players).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// The season
// ---------------------------------------------------------------------------

describe("soccerSync: the season", () => {
  test("before the season starts nothing is written and the stored record is kept", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("soccerSyncState", {
        pass: "mensClubs",
        leagueSeasons: [{ league: "eng.1", season: 2025, clubs: [ROVERS] }],
      });
    });
    soccerSyncIo.now = () => Date.UTC(2026, 4, 1);
    installEspn(standardWorld());
    await night(t);
    expect((await snapshot(t)).players).toHaveLength(0);
    const s = await state(t);
    expect(s.mensClubs.lastRun?.outcome).toBe("ok");
    expect(s.mensClubs.leagueSeasons).toEqual([{ league: "eng.1", season: 2025, clubs: [ROVERS] }]);
    expect(s.womensClubs.leagueSeasons).toEqual([]);
  });

  test("after the season ends nothing is written, and the label is still recorded", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    soccerSyncIo.now = () => Date.UTC(2027, 7, 1);
    installEspn(standardWorld());
    await night(t);
    expect((await snapshot(t)).players).toHaveLength(0);
    const s = await state(t);
    expect(s.mensClubs.leagueSeasons?.map((e) => [e.league, e.season])).toEqual([
      ["eng.1", 2026],
      ["eng.2", 2026],
    ]);
  });

  test("a roster holding another season's squad is skipped with a note", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.rosters[ROVERS] = { ...world.rosters[ROVERS], from: 2027 };
    installEspn(world);
    await night(t);
    expect(await holderOf(t, "espnSoccerAthleteId", "9400101")).toBeNull();
    expect(await holderOf(t, "espnSoccerAthleteId", "9400103")).not.toBeNull();
    const s = await state(t);
    expect(s.mensClubs.lastRun?.outcome).toBe("ok");
    expect(s.mensClubs.lastRun?.detail?.failures.join(" ")).toContain("holds the 2027 squad");
    expect(s.mensClubs.leagueSeasons).toEqual([{ league: "eng.2", season: 2026, clubs: [ATHLETIC] }]);
  });
});

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

describe("soccerSync: names", () => {
  test("a name with wrong capitals creates nobody and renames nobody", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const held = await seedPlayer(t, w.sportId, "Invented Demir", {
      slots: [["espnSoccerAthleteId", "9400102"]],
      birthDate: "2000-05-05",
    });
    const world = standardWorld();
    world.rosters[ROVERS] = {
      athletes: [person("9400101", "Invented Ba&#287;Li"), person("9400102", "Invented Dem&#305;R")],
    };
    installEspn(world);
    await night(t);
    expect(await holderOf(t, "espnSoccerAthleteId", "9400101")).toBeNull();
    const player = await t.run(async (ctx) => ctx.db.get(held));
    expect(player?.name).toBe("Invented Demir");
    expect(player?.aliases).toBeUndefined();
    expect(player?.teamYears).toEqual([season(w.rovers)]);
    expect(await questions(t)).toEqual([]);
    expect((await state(t)).mensClubs.lastRun?.detail?.failures).toContain(
      "eng.1: ESPN writes 2 name(s) with wrong capitals; nothing is created or renamed from them.",
    );
  });

  // A man with no soccer id is not set aside for a women's row, so the name alone must not link.
  test.each([
    ["an equal birth year and no clubs", { birthYear: 2000 }, false],
    ["no birth year and no clubs", {}, false],
    ["an equal birth year and a second-tier men's club", { birthYear: 2000 }, true],
    ["no birth year and a second-tier men's club", {}, true],
  ])("a same-name man with no soccer id, %s, is asked about, not adopted", async (_label, birth, played) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const teamYears = played ? [{ teamId: w.wanderers, fromYear: 2018, toYear: 2020 }] : undefined;
    const man = await seedPlayer(t, w.sportId, "Rowena Thistledown", { ...birth, ...(teamYears ? { teamYears } : {}) });
    const before = await t.run(async (ctx) => ctx.db.get(man));
    installEspn(standardWorld());
    await night(t);
    expect(await holderOf(t, "espnWomensSoccerAthleteId", "9400201")).toBeNull();
    expect(await t.run(async (ctx) => ctx.db.get(man))).toEqual(before);
    const asked = await questions(t);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ kind: "playerIdentity", syncSource: "espnSoccer", targetId: man });
  });

  test("a woman who already played at this row's club is linked by her name", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const woman = await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      teamYears: [{ teamId: w.roversW, fromYear: 2022, toYear: 2023 }],
    });
    installEspn(standardWorld());
    await night(t);
    expect((await holderOf(t, "espnWomensSoccerAthleteId", "9400201"))?._id).toBe(woman);
    expect(await questions(t)).toEqual([]);
  });

  test.each([
    ["name", "Rowena Thistledown", undefined],
    ["an alias", "Rowena Thistle", ["Rowena Thistledown"]],
  ])("a woman found by %s whose playing stints are at another women's club is asked about", async (_label, name, aliases) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const teamYears = [{ teamId: w.athleticW, fromYear: 2022, toYear: 2023 }];
    const woman = await seedPlayer(t, w.sportId, name, { teamYears, ...(aliases ? { aliases } : {}) });
    const before = await t.run(async (ctx) => ctx.db.get(woman));
    const world = standardWorld();
    world.leagues["esp.w.1"] = [ATHLETIC_W];
    installEspn(world);
    await night(t);
    expect(await holderOf(t, "espnWomensSoccerAthleteId", "9400201")).toBeNull();
    expect(await t.run(async (ctx) => ctx.db.get(woman))).toEqual(before);
    expect(await questions(t)).toMatchObject([{ kind: "playerIdentity", targetId: woman }]);
  });

  test("a woman at another women's club, with only the same birth year in NB, is linked", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const woman = await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      birthYear: 2000,
      teamYears: [{ teamId: w.athleticW, fromYear: 2022, toYear: 2023 }],
    });
    const world = standardWorld();
    world.leagues["esp.w.1"] = [ATHLETIC_W];
    installEspn(world);
    await night(t);
    expect((await holderOf(t, "espnWomensSoccerAthleteId", "9400201"))?._id).toBe(woman);
    expect(await questions(t)).toEqual([]);
  });

  // The rule itself, with no women's club list: playing at this row's club is enough on its own.
  test("a woman who played at this row's club may be linked even when no women's club is listed", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const woman = await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      teamYears: [{ teamId: w.roversW, fromYear: 2022, toYear: 2023 }],
    });
    const mayLink = soccerNameMatchMayLink(w.roversW, new Set());
    const row = {} as Parameters<typeof mayLink>[2];
    expect(await t.run(async (ctx) => mayLink(ctx, w.sportId, row, woman))).toBe(true);
  });

  // The women's rule still applies when the birth date agrees.
  test.each([
    ["at another women's club", "athleticW", true],
    ["with no club", undefined, false],
    ["at a club no women's league lists", "wanderers", false],
  ] as const)("a woman with the same birth date, %s, is linked only if she played at a women's club", async (_label, club, linked) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const woman = await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      birthDate: "2000-05-05",
      ...(club ? { teamYears: [{ teamId: w[club], fromYear: 2022, toYear: 2023 }] } : {}),
    });
    const before = await t.run(async (ctx) => ctx.db.get(woman));
    const world = standardWorld();
    world.leagues["esp.w.1"] = [ATHLETIC_W];
    installEspn(world);
    await night(t);
    expect((await holderOf(t, "espnWomensSoccerAthleteId", "9400201"))?._id ?? null).toBe(linked ? woman : null);
    expect(await questions(t)).toHaveLength(linked ? 0 : 1);
    if (!linked) expect(await t.run(async (ctx) => ctx.db.get(woman))).toEqual(before);
  });

  test.each([
    ["this row's club", "roversW"],
    ["another women's club", "athleticW"],
  ] as const)("a same-name person who only managed at %s is asked about, not linked", async (_label, club) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const teamYears = [{ teamId: w[club], fromYear: 2022, toYear: 2023, role: "manager" as const }];
    const manager = await seedPlayer(t, w.sportId, "Rowena Thistledown", { teamYears });
    const before = await t.run(async (ctx) => ctx.db.get(manager));
    const world = standardWorld();
    world.leagues["esp.w.1"] = [ATHLETIC_W];
    installEspn(world);
    await night(t);
    expect(await holderOf(t, "espnWomensSoccerAthleteId", "9400201")).toBeNull();
    expect(await t.run(async (ctx) => ctx.db.get(manager))).toEqual(before);
    expect(await questions(t)).toMatchObject([{ kind: "playerIdentity", targetId: manager }]);
  });

  test("a woman whose only stints are with a national team is asked about", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const national = await addNationalTeam(t, w.sportId);
    const woman = await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      teamYears: [{ teamId: national, fromYear: 2022, toYear: 2023 }],
    });
    const before = await t.run(async (ctx) => ctx.db.get(woman));
    installEspn(standardWorld());
    await night(t);
    expect(await holderOf(t, "espnWomensSoccerAthleteId", "9400201")).toBeNull();
    expect(await t.run(async (ctx) => ctx.db.get(woman))).toEqual(before);
    expect(await questions(t)).toMatchObject([{ kind: "playerIdentity", targetId: woman }]);
  });

  test("a women's club recorded on an earlier night still counts when its list fails tonight", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const woman = await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      birthDate: "2000-05-05",
      teamYears: [{ teamId: w.athleticW, fromYear: 2022, toYear: 2023 }],
    });
    await t.run(async (ctx) => {
      await ctx.db.insert("soccerSyncState", {
        pass: "womensClubs",
        leagueSeasons: [{ league: "esp.w.1", season: 2025, clubs: [ATHLETIC_W] }],
      });
    });
    const world = standardWorld();
    world.listStatus["esp.w.1"] = 404;
    installEspn(world);
    await night(t);
    expect((await holderOf(t, "espnWomensSoccerAthleteId", "9400201"))?._id).toBe(woman);
  });
});

// ---------------------------------------------------------------------------
// A name that matches, at other clubs
// ---------------------------------------------------------------------------

describe("soccerSync: a man found by name alone", () => {
  type Seed = Parameters<typeof seedPlayer>[3];
  const stintAt = (teamId: Id<"teams">, role?: "manager") => ({
    teamId,
    fromYear: 2022,
    toYear: 2023,
    ...(role ? { role } : {}),
  });

  /** One NB Corwin Ashbell with no ESPN id, and ESPN's (born 2000-05-05) on Rovers' roster. */
  async function nightWith(seed: (w: Awaited<ReturnType<typeof seedWorld>>) => Seed, name = "Corwin Ashbell") {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const man = await seedPlayer(t, w.sportId, name, seed(w));
    const before = await t.run(async (ctx) => ctx.db.get(man));
    installEspn(standardWorld());
    await night(t);
    return {
      t,
      w,
      man,
      before,
      after: await t.run(async (ctx) => ctx.db.get(man)),
      holder: await holderOf(t, "espnSoccerAthleteId", "9400101"),
    };
  }

  const namesakes = (t: T) =>
    t.run(async (ctx) =>
      (await ctx.db.query("players").collect()).filter((p) => p.name === "Corwin Ashbell"),
    );

  test.each([
    ["his name", "Corwin Ashbell", undefined],
    ["an alias", "Corwin Ash", ["Corwin Ashbell"]],
  ])("by %s, at another club: asked, nothing written, nobody created", async (_label, name, aliases) => {
    const r = await nightWith((w) => ({ teamYears: [stintAt(w.wanderers)], ...(aliases ? { aliases } : {}) }), name);
    expect(r.holder).toBeNull();
    expect(r.after).toEqual(r.before);
    expect(await namesakes(r.t)).toHaveLength(aliases ? 0 : 1);
    expect(await questions(r.t)).toMatchObject([
      { kind: "playerIdentity", syncSource: "espnSoccer", targetId: r.man, sourceId: { value: "9400101" } },
    ]);
    expect((await state(r.t)).mensClubs.lastRun?.detail?.counts.suggestionsRaised).toBe(1);
  });

  test("a playing stint at the row's club, among others, links him", async () => {
    const r = await nightWith((w) => ({ teamYears: [stintAt(w.wanderers), stintAt(w.rovers)] }));
    expect(r.holder?._id).toBe(r.man);
    expect(await questions(r.t)).toEqual([]);
  });

  test.each([
    ["no stint at all", (_w: { wanderers: Id<"teams"> }) => ({})],
    ["only a managing stint elsewhere", (w: { wanderers: Id<"teams"> }) => ({ teamYears: [stintAt(w.wanderers, "manager")] })],
  ])("with %s he has no club to differ, and is linked", async (_label, seed) => {
    const r = await nightWith(seed);
    expect(r.holder?._id).toBe(r.man);
    expect(await questions(r.t)).toEqual([]);
  });

  test.each([
    ["only national-team stints", false],
    ["a national-team stint and a club stint elsewhere", true],
  ])("with %s: a national team is not a club", async (_label, atAClubToo) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const national = await addNationalTeam(t, w.sportId);
    const man = await seedPlayer(t, w.sportId, "Corwin Ashbell", {
      teamYears: [stintAt(national), ...(atAClubToo ? [stintAt(w.wanderers)] : [])],
    });
    const before = await t.run(async (ctx) => ctx.db.get(man));
    installEspn(standardWorld());
    await night(t);
    expect((await holderOf(t, "espnSoccerAthleteId", "9400101"))?._id ?? null).toBe(atAClubToo ? null : man);
    if (atAClubToo) expect(await t.run(async (ctx) => ctx.db.get(man))).toEqual(before);
    expect(await questions(t)).toMatchObject(atAClubToo ? [{ kind: "playerIdentity", targetId: man }] : []);
  });

  // Accepted existing behaviour, not a goal. The NB player here stands for a woman: no league row says
  // men or women, so her national side looks like any other, and the same holds for a player with no
  // stints at all.
  test("a men's row links a same-name woman with only national-team stints and no birth date (accepted)", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const womensSide = await addNationalTeam(t, w.sportId);
    const woman = await seedPlayer(t, w.sportId, "Corwin Ashbell", { teamYears: [stintAt(womensSide)] });
    installEspn(standardWorld());
    await night(t);
    expect((await holderOf(t, "espnSoccerAthleteId", "9400101"))?._id).toBe(woman);
    expect(await questions(t)).toEqual([]);
  });

  test("a managing stint at the row's club is not playing there: asked", async () => {
    const r = await nightWith((w) => ({ teamYears: [stintAt(w.rovers, "manager"), stintAt(w.wanderers)] }));
    expect(r.holder).toBeNull();
    expect(r.after).toEqual(r.before);
    expect(await questions(r.t)).toMatchObject([{ kind: "playerIdentity", targetId: r.man }]);
  });

  test.each([
    ["the same birth date", { birthDate: "2000-05-05", birthYear: 2000 }],
    ["only the same birth year", { birthYear: 2000 }],
  ])("at another club with %s: linked", async (_label, birth) => {
    const r = await nightWith((w) => ({ ...birth, teamYears: [stintAt(w.wanderers)] }));
    expect(r.holder?._id).toBe(r.man);
    expect(await questions(r.t)).toEqual([]);
    expect(r.after?.teamYears).toContainEqual(season(r.w.rovers));
  });

  // The loader's own team test, not the name rule: a stint at another top-league club.
  test("at another top-league club with the same birth date: asked, as before", async () => {
    const r = await nightWith((w) => ({
      birthDate: "2000-05-05",
      birthYear: 2000,
      teamYears: [stintAt(w.athletic)],
    }));
    expect(r.holder).toBeNull();
    expect(r.after).toEqual(r.before);
    expect(await questions(r.t)).toMatchObject([{ kind: "playerIdentity", targetId: r.man }]);
  });

  // Both orders: the night reads eng.1 before eng.2.
  test.each([
    ["read first", ROVERS, ATHLETIC, "rovers"],
    ["read second", ATHLETIC, ROVERS, "athletic"],
  ] as const)("two ESPN people of one name, his own club %s: that one is linked, the other asked about", async (_label, own, other, club) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const man = await seedPlayer(t, w.sportId, "Corwin Ashbell", { teamYears: [stintAt(w[club])] });
    const world = standardWorld();
    // No birth dates: nothing but the clubs tells the two apart.
    world.rosters[own] = { athletes: [{ id: "9400101", name: "Corwin Ashbell" }] };
    world.rosters[other] = { athletes: [{ id: "9400104", name: "Corwin Ashbell" }] };
    installEspn(world);
    await night(t);
    expect((await holderOf(t, "espnSoccerAthleteId", "9400101"))?._id).toBe(man);
    expect(await holderOf(t, "espnSoccerAthleteId", "9400104")).toBeNull();
    expect(await namesakes(t)).toHaveLength(1);
    expect(await questions(t)).toMatchObject([
      { kind: "playerIdentity", targetId: man, sourceId: { value: "9400104" } },
    ]);
  });

  test("another birth date in the same year is only the name: asked", async () => {
    const r = await nightWith((w) => ({
      birthDate: "2000-01-01",
      birthYear: 2000,
      teamYears: [stintAt(w.wanderers)],
    }));
    expect(r.holder).toBeNull();
    expect(r.after).toEqual(r.before);
    expect(await questions(r.t)).toMatchObject([{ kind: "playerIdentity", targetId: r.man }]);
  });

  test("another birth year is another person: the loader creates him, as before", async () => {
    const r = await nightWith((w) => ({ birthYear: 1985, teamYears: [stintAt(w.wanderers)] }));
    expect(r.holder).not.toBeNull();
    expect(r.holder?._id).not.toBe(r.man);
    expect(r.after).toEqual(r.before);
    expect(await namesakes(r.t)).toHaveLength(2);
    expect(await questions(r.t)).toEqual([]);
  });

  test("a stint at another era row of the same ESPN club is the same club", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => ctx.db.patch(w.rovers, { yearsActive: { from: 2020 } }));
    const older = await addEraRow(t, w.sportId, ROVERS, "Harbor Rovers FC", { from: 1990, to: 2019 });
    const man = await seedPlayer(t, w.sportId, "Corwin Ashbell", {
      teamYears: [{ teamId: older, fromYear: 2018, toYear: 2019 }],
    });
    installEspn(standardWorld());
    await night(t);
    expect((await holderOf(t, "espnSoccerAthleteId", "9400101"))?._id).toBe(man);
    expect(await questions(t)).toEqual([]);
  });

  test.each([
    ["man", ROVERS, "9400101", "Corwin Ashbell", "espnSoccerAthleteId", "wanderers"],
    ["woman", ROVERS_W, "9400201", "Rowena Thistledown", "espnWomensSoccerAthleteId", "athleticW"],
  ] as const)("a %s with no birth date on ESPN or in NB, at another club: asked, nothing written", async (_label, roster, id, name, slot, club) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const held = await seedPlayer(t, w.sportId, name, { teamYears: [stintAt(w[club])] });
    const before = await t.run(async (ctx) => ctx.db.get(held));
    const world = standardWorld();
    world.leagues["esp.w.1"] = [ATHLETIC_W];
    world.rosters[roster] = { athletes: [{ id, name }] };
    installEspn(world);
    await night(t);
    expect(await holderOf(t, slot, id)).toBeNull();
    expect(await t.run(async (ctx) => ctx.db.get(held))).toEqual(before);
    expect(await questions(t)).toMatchObject([{ kind: "playerIdentity", targetId: held, sourceId: { value: id } }]);
  });

  test("the next night, with the question still open, writes nothing and does not ask twice", async () => {
    const r = await nightWith((w) => ({ teamYears: [stintAt(w.wanderers)] }));
    const first = await snapshot(r.t);
    await night(r.t);
    expect(await snapshot(r.t)).toEqual(first);
    expect(await questions(r.t)).toHaveLength(1);
    expect(await holderOf(r.t, "espnSoccerAthleteId", "9400101")).toBeNull();
    expect((await state(r.t)).mensClubs.lastRun?.detail?.counts.suggestionsRaised).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The safety stop
// ---------------------------------------------------------------------------

describe("soccerSync: the safety stop", () => {
  test("a night whose plan passes a threshold writes nothing until it is overridden", async () => {
    const real = { ...DEFAULT_SAFETY_THRESHOLDS };
    // Three men and one woman: only the whole night's total passes 3.
    Object.assign(DEFAULT_SAFETY_THRESHOLDS, { playersCreated: 3 });
    try {
      const t = convexTest(schema, modules);
      await seedWorld(t);
      installEspn(standardWorld());
      await night(t);
      expect((await snapshot(t)).players).toHaveLength(0);
      const s = await state(t);
      expect(s.mensClubs.lastRun?.outcome).toBe("failed");
      expect(s.womensClubs.lastRun?.outcome).toBe("failed");
      await night(t, { override: true });
      expect((await snapshot(t)).players).toHaveLength(4);
    } finally {
      Object.assign(DEFAULT_SAFETY_THRESHOLDS, real);
    }
  });
});

// ---------------------------------------------------------------------------
// Who the writer is handed
// ---------------------------------------------------------------------------

describe("soccerSync: peopleNeedingWork", () => {
  test("whatever it leaves out, the writer would write nothing for and ask nothing about", async () => {
    // The seeds are stamped before `loadStartedAt` (NOW), so the writer reads them
    // as players NB already held, whatever today's date is.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW - 60_000);
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const born = "2000-05-05";
    const at = [season(w.rovers)];
    const slot = (id: string): Array<[PlayerSourceSlot, string]> => [["espnSoccerAthleteId", id]];
    const otherSport = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Hockey",
        platformData: {},
        children: [],
        lastUpdated: LAST_UPDATED,
      }),
    );
    await seedPlayer(t, w.sportId, "Same Person", { slots: slot("9400101"), birthDate: born, teamYears: at });
    await seedPlayer(t, w.sportId, "Alias Holder", {
      slots: slot("9400102"),
      birthDate: born,
      aliases: ["Other Spelling"],
      teamYears: at,
    });
    await seedPlayer(t, w.sportId, "No Birth Date", { slots: slot("9400103"), teamYears: at });
    await seedPlayer(t, w.sportId, "Wrong Birth Date", { slots: slot("9400104"), birthDate: "1999-01-01", teamYears: at });
    await seedPlayer(t, w.sportId, "Former Name", { slots: slot("9400105"), birthDate: born, teamYears: at });
    await seedPlayer(t, w.sportId, "New Arrival", { slots: slot("9400106"), birthDate: born });
    await seedPlayer(t, w.sportId, "Twice Held", { slots: slot("9400108"), birthDate: born, teamYears: at });
    const second = await seedPlayer(t, w.sportId, "Twice Held Too", { birthDate: born, teamYears: at });
    // `linkPlayerSourceId` refuses a second holder, so the row is written as two writers would have left it.
    await t.run(async (ctx) => {
      await ctx.db.insert("playerSourceIds", { playerId: second, slot: "espnSoccerAthleteId", value: "9400108" });
    });
    await seedPlayer(t, otherSport, "Wrong Sport", { slots: slot("9400109"), birthDate: born, teamYears: at });
    await seedPlayer(t, w.sportId, "Good Capitals", { slots: slot("9400111"), birthDate: born, teamYears: at });

    const row = (athleteId: string, fullName: string, extra: { miscased?: true } = {}) => ({
      athleteId,
      fullName,
      birthDate: born,
      ...extra,
    });
    const rows = [
      row("9400101", "Same Person"),
      row("9400102", "Other Spelling"),
      row("9400103", "No Birth Date"),
      row("9400104", "Wrong Birth Date"),
      row("9400105", "Changed Name"),
      row("9400106", "New Arrival"),
      row("9400107", "Nobody Holds"),
      row("9400108", "Twice Held"),
      row("9400109", "Wrong Sport"),
      row("9400110", "Stray CapItals", { miscased: true }),
      row("9400111", "Good CapItals", { miscased: true }),
    ];
    const out = await t.query(internal.soccerSyncWrites.peopleNeedingWork, {
      pass: "mensClubs",
      season: 2026,
      teamId: w.rovers,
      rows,
    });
    expect(out.needed).toEqual(["9400103", "9400104", "9400105", "9400106", "9400107", "9400108", "9400109"]);
    expect(out.heldBack).toEqual(["9400110"]);

    const skipped = rows.filter((r) => !out.needed.includes(r.athleteId) && !out.heldBack.includes(r.athleteId));
    expect(skipped.map((r) => r.athleteId)).toEqual(["9400101", "9400102", "9400111"]);
    vi.setSystemTime(NOW);
    const before = await snapshot(t);
    await t.mutation(internal.soccerSyncWrites.applyRoster, {
      plan: false,
      pass: "mensClubs",
      season: 2026,
      teamId: w.rovers,
      teamCode: ROVERS,
      loadStartedAt: NOW,
      rows: skipped,
      fetchedIds: rows.map((r) => r.athleteId),
    });
    await settle(t);
    expect(await snapshot(t)).toEqual(before);
  });

  test("a held player who shares a name with a new id on the club is handed over with it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedPlayer(t, w.sportId, "Tam Invented", {
      slots: [["espnSoccerAthleteId", "9400101"]],
      birthDate: "2000-05-05",
      teamYears: [season(w.rovers)],
    });
    const rows = ["9400101", "9400102"].map((athleteId) => ({ athleteId, fullName: "Tam Invented", birthDate: "2000-05-05" }));
    const out = await t.query(internal.soccerSyncWrites.peopleNeedingWork, {
      pass: "mensClubs",
      season: 2026,
      teamId: w.rovers,
      rows,
      tiedIds: ["9400101", "9400102"],
    });
    expect(out.needed).toEqual(["9400101", "9400102"]);
    // The pair together is a question; the new id on its own would be written without one.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await t.mutation(internal.soccerSyncWrites.applyRoster, {
      plan: false,
      pass: "mensClubs",
      season: 2026,
      teamId: w.rovers,
      teamCode: ROVERS,
      loadStartedAt: Date.now(),
      rows,
      fetchedIds: ["9400101", "9400102"],
      tiedIds: ["9400101", "9400102"],
    });
    await settle(t);
    expect(await questions(t)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

describe("soccerSync: which era row an ESPN team id means", () => {
  const detect = (t: T) => t.query(internal.soccerSyncWrites.detectTeams, { codes: [ROVERS], season: 2026 });

  test("of two era rows, the stint year picks the one active in it", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => ctx.db.patch(w.rovers, { yearsActive: { from: 1990, to: 2019 } }));
    const current = await addEraRow(t, w.sportId, ROVERS, "Harbor Rovers FC", { from: 2020 });
    expect(await detect(t)).toEqual([{ code: ROVERS, state: "present", eraId: current }]);
    installEspn(standardWorld());
    await night(t);
    expect((await holderOf(t, "espnSoccerAthleteId", "9400101"))?.teamYears).toEqual([season(current)]);
  });

  test("two era rows the year cannot pick between wait: nothing is written and the id is listed", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await addEraRow(t, w.sportId, ROVERS, "Harbor Rovers FC");
    expect(await detect(t)).toEqual([{ code: ROVERS, state: "ambiguous" }]);
    installEspn(standardWorld());
    await night(t);
    expect(await holderOf(t, "espnSoccerAthleteId", "9400101")).toBeNull();
    expect(await holderOf(t, "espnSoccerAthleteId", "9400103")).not.toBeNull();
    const detail = (await state(t)).mensClubs.lastRun?.detail?.failures ?? [];
    expect(detail.find((line) => line.startsWith("Waiting:"))).toContain(ROVERS);
  });

  test("another sport's team holding the same ESPN team id is ignored", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const otherSport = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Hockey",
        platformData: {},
        children: [],
        lastUpdated: LAST_UPDATED,
      }),
    );
    await addEraRow(t, otherSport, ROVERS, "Harbor Skaters");
    expect(await detect(t)).toEqual([{ code: ROVERS, state: "present", eraId: w.rovers }]);
  });
});

// ---------------------------------------------------------------------------
// Two clubs at once
// ---------------------------------------------------------------------------

describe("soccerSync: a person ESPN lists on two clubs at once", () => {
  const TWICE = "9400101";
  const corwin = person(TWICE, "Corwin Ashbell");
  const heldLine =
    "Held: ESPN lists 1 person(s) on two or more clubs at once; nothing was written for them: " +
    `Corwin Ashbell (${TWICE}) at Club ${ROVERS} (${ROVERS}), Club ${ATHLETIC} (${ATHLETIC})`;
  const detail = async (t: T, pass: "mensClubs" | "womensClubs" = "mensClubs") =>
    (await state(t))[pass].lastRun?.detail?.failures ?? [];
  const heldLines = async (t: T, pass: "mensClubs" | "womensClubs" = "mensClubs") =>
    (await detail(t, pass)).filter((line) => line.startsWith("Held:"));

  /** `standardWorld` with Corwin listed at Athletic too. */
  function twoLeagueWorld(): World {
    const w = standardWorld();
    w.rosters[ATHLETIC].athletes.push(corwin);
    return w;
  }

  const storedHeld = async (t: T, pass: "mensClubs" | "womensClubs" = "mensClubs") => (await state(t))[pass].heldPeople;
  test.each([
    ["one league", true],
    ["two leagues", false],
  ])("in %s: neither club writes him, everybody else is written", async (_label, oneLeague) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = twoLeagueWorld();
    if (oneLeague) {
      world.leagues["eng.1"] = [ROVERS, ATHLETIC];
      delete world.leagues["eng.2"];
    }
    installEspn(world);
    await night(t);

    expect(await holderOf(t, "espnSoccerAthleteId", TWICE)).toBeNull();
    expect((await snapshot(t)).players.map((p) => p.name).sort()).toEqual([
      "Dalton Quillmere",
      "Ewan Marlowe",
      "Rowena Thistledown",
    ]);
    expect((await holderOf(t, "espnSoccerAthleteId", "9400102"))?.teamYears).toEqual([season(w.rovers)]);
    expect((await holderOf(t, "espnSoccerAthleteId", "9400103"))?.teamYears).toEqual([season(w.athletic)]);
    expect(await questions(t)).toEqual([]);
    expect(await heldLines(t)).toEqual([heldLine]);
    const men = (await state(t)).mensClubs.lastRun;
    expect(men?.outcome).toBe("ok");
    expect(men?.error).toBeUndefined();
    expect(men?.detail?.counts.held).toBe(1);
    expect(men?.detail?.counts.playersCreated).toBe(2);
    expect(await heldLines(t, "womensClubs")).toEqual([]);
  });

  test("a person NB already links gets no stint, extension, birth date or question", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // Rovers would extend this stint and ask about the name; Athletic would add one.
    const id = await seedPlayer(t, w.sportId, "Corwin Former", {
      slots: [["espnSoccerAthleteId", TWICE]],
      teamYears: [{ teamId: w.rovers, fromYear: 2024, toYear: 2025 }],
    });
    const before = await t.run(async (ctx) => ctx.db.get(id));
    installEspn(twoLeagueWorld());
    await night(t);
    expect(await t.run(async (ctx) => ctx.db.get(id))).toEqual(before);
    expect(await questions(t)).toEqual([]);
    expect(await heldLines(t)).toEqual([heldLine]);
  });

  test("a dry run names him and writes nothing", async () => {
    vi.stubEnv("SOCCER_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installEspn(twoLeagueWorld());
    const before = await snapshot(t);
    await night(t, { dryRun: true });
    expect(await snapshot(t)).toEqual(before);
    expect(await heldLines(t)).toEqual([heldLine]);
    expect((await state(t)).mensClubs.lastRun?.detail?.counts.held).toBe(1);
  });

  test("one club listed by two competitions is one club: he is written", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    // A second domestic list reads the club again; a continental one does not.
    world.leagues["eng.2"] = [ROVERS, ATHLETIC];
    world.leagues["uefa.champions"] = [ROVERS];
    const { calls } = installEspn(world);
    await night(t);
    expect(calls.some((c) => c.includes(`/eng.2/teams/${ROVERS}/roster`))).toBe(true);
    expect((await holderOf(t, "espnSoccerAthleteId", TWICE))?.teamYears).toEqual([season(w.rovers)]);
    expect(await heldLines(t)).toEqual([]);
  });

  test("a transfer ESPN lists only at the new club is written as before", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    installEspn(world);
    await night(t);
    world.rosters[ROVERS].athletes = [person("9400102", "Dalton Quillmere")];
    world.rosters[ATHLETIC].athletes.push(corwin);
    await night(t);
    expect((await holderOf(t, "espnSoccerAthleteId", TWICE))?.teamYears).toEqual(
      expect.arrayContaining([season(w.rovers), season(w.athletic)]),
    );
    expect(await heldLines(t)).toEqual([]);
  });

  test("the men's and women's passes have separate ids", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    // The men's id 9400101 is also a woman's id: not one person.
    world.rosters[ROVERS_W].athletes.push(person(TWICE, "Sable Wrenfield"));
    // And a man has the held woman's id: her hold is not his.
    world.rosters[ROVERS].athletes.push(person("9400201", "Orin Fallowfield"));
    // A woman on two women's clubs is held on her own pass.
    world.leagues["esp.w.1"] = [ATHLETIC_W];
    world.rosters[ATHLETIC_W] = { athletes: [person("9400201", "Rowena Thistledown")] };
    installEspn(world);
    await night(t);
    expect((await holderOf(t, "espnSoccerAthleteId", TWICE))?.teamYears).toEqual([season(w.rovers)]);
    expect((await holderOf(t, "espnWomensSoccerAthleteId", TWICE))?.name).toBe("Sable Wrenfield");
    expect(await holderOf(t, "espnWomensSoccerAthleteId", "9400201")).toBeNull();
    expect((await holderOf(t, "espnSoccerAthleteId", "9400201"))?.name).toBe("Orin Fallowfield");
    expect(await heldLines(t)).toEqual([]);
    expect(await heldLines(t, "womensClubs")).toEqual([expect.stringContaining("Rowena Thistledown (9400201)")]);
    expect((await storedHeld(t, "womensClubs"))?.map((p) => p.athleteId)).toContain("9400201");
    expect(await storedHeld(t)).toBeUndefined();
  });

  test.each([
    ["could not be read", { athletes: [], status: 404 }],
    ["holds another season's squad", { athletes: [corwin], from: 2027 }],
  ])("on a first night, a second club whose roster %s is not counted", async (_label, roster) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = standardWorld();
    world.rosters[ATHLETIC] = roster;
    installEspn(world);
    await night(t);
    expect((await holderOf(t, "espnSoccerAthleteId", TWICE))?.teamYears).toEqual([season(w.rovers)]);
    expect(await heldLines(t)).toEqual([]);
  });

  test.each([
    ["whose season is over", "over"],
    ["whose season dates cannot be read", "noDates"],
    ["NB holds two era rows for", "waiting"],
  ])("a second club %s is counted: he is held", async (_label, why) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = twoLeagueWorld();
    if (why === "over") world.dates["eng.2"] = { start: "2025-08-01T04:00Z", end: "2026-05-30T04:00Z" };
    if (why === "noDates") world.datesFail["eng.2"] = 2;
    if (why === "waiting") await addEraRow(t, w.sportId, ATHLETIC, "Prairie Athletic FC");
    installEspn(world);
    await night(t);
    expect(await holderOf(t, "espnSoccerAthleteId", TWICE)).toBeNull();
    expect(await holderOf(t, "espnSoccerAthleteId", "9400102")).not.toBeNull();
    expect(await heldLines(t)).toEqual([heldLine]);
  });

  const corwinHeld = {
    athleteId: TWICE,
    name: "Corwin Ashbell",
    clubs: [
      { teamId: ROVERS, name: `Club ${ROVERS}` },
      { teamId: ATHLETIC, name: `Club ${ATHLETIC}` },
    ],
  };

  test.each([
    ["second club's roster cannot be read", (world: World) => (world.rosters[ATHLETIC] = { athletes: [], status: 404 })],
    ["second league's club list cannot be read", (world: World) => (world.listStatus["eng.2"] = 404)],
    ["second club answers another season's squad", (world: World) => (world.rosters[ATHLETIC].from = 2027)],
    ["second club answers an empty roster", (world: World) => (world.rosters[ATHLETIC] = { athletes: [] })],
  ])("he stays held on a night his %s", async (_label, breakIt) => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = twoLeagueWorld();
    installEspn(world);
    await night(t);
    expect(await storedHeld(t)).toEqual([corwinHeld]);
    expect(await storedHeld(t, "womensClubs")).toBeUndefined();

    breakIt(world);
    await night(t);
    await night(t);
    expect(await holderOf(t, "espnSoccerAthleteId", TWICE)).toBeNull();
    expect(await storedHeld(t)).toEqual([corwinHeld]);
    expect(await heldLines(t)).toEqual([`${heldLine} [held from an earlier night]`]);
    expect((await state(t)).mensClubs.lastRun?.detail?.counts.held).toBe(1);
  });

  test("he is released when every recorded club is read and one lists him", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const world = twoLeagueWorld();
    installEspn(world);
    await night(t);
    world.rosters[ATHLETIC].athletes = [person("9400103", "Ewan Marlowe")];
    await night(t);
    expect((await holderOf(t, "espnSoccerAthleteId", TWICE))?.teamYears).toEqual([season(w.rovers)]);
    expect(await storedHeld(t)).toBeUndefined();
    expect(await heldLines(t)).toEqual([]);
    expect((await state(t)).mensClubs.lastRun?.detail?.counts.held).toBe(0);
  });

  test("a dry run reads who is held and writes nothing", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = twoLeagueWorld();
    installEspn(world);
    await night(t, { dryRun: true });
    expect(await storedHeld(t)).toBeUndefined();

    await night(t);
    world.rosters[ATHLETIC] = { athletes: [], status: 404 };
    await night(t, { dryRun: true });
    expect(await heldLines(t)).toEqual([`${heldLine} [held from an earlier night]`]);
    // Read and released in a dry run: the record stays for the next real run.
    world.rosters[ATHLETIC] = { athletes: [person("9400103", "Ewan Marlowe")] };
    await night(t, { dryRun: true });
    expect(await heldLines(t)).toEqual([]);
    expect(await storedHeld(t)).toEqual([corwinHeld]);
  });

  test("a state row with no record holds nobody", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("soccerSyncState", { pass: "mensClubs" });
    });
    const world = twoLeagueWorld();
    world.rosters[ATHLETIC] = { athletes: [], status: 404 };
    installEspn(world);
    await night(t);
    expect((await holderOf(t, "espnSoccerAthleteId", TWICE))?.teamYears).toEqual([season(w.rovers)]);
    expect(await storedHeld(t)).toBeUndefined();
  });

  test("a night the safety stop holds still records who is held", async () => {
    const real = { ...DEFAULT_SAFETY_THRESHOLDS };
    Object.assign(DEFAULT_SAFETY_THRESHOLDS, { playersCreated: 1 });
    try {
      const t = convexTest(schema, modules);
      await seedWorld(t);
      installEspn(twoLeagueWorld());
      await night(t);
      expect((await snapshot(t)).players).toHaveLength(0);
      expect(await storedHeld(t)).toEqual([corwinHeld]);
    } finally {
      Object.assign(DEFAULT_SAFETY_THRESHOLDS, real);
    }
  });

  test("a plan that halted itself leaves the earlier record as it was", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("soccerSyncState", { pass: "mensClubs", heldPeople: [corwinHeld] });
    });
    await t.mutation(internal.soccerSyncWrites.takeLease, { runId: "halted-run", now: Date.now() });
    // Both of his clubs were read and neither pairing was seen, so a plan that
    // ran to its end would release him.
    const end = t.action(internal.soccerSync.step, {
      run: { runId: "halted-run", startedAt: Date.now(), dryRun: false, override: false },
      step: { kind: "end" },
      carry: {
        ...freshSoccerCarry("plan"),
        halted: "Invented halt",
        seenRosters: corwinHeld.clubs.map((club) => ({ ...club, pass: "mensClubs" as const, ids: "" })),
      },
    });
    await expect(end).rejects.toThrow("Invented halt");
    expect(await storedHeld(t)).toEqual([corwinHeld]);
  });

  test.each([
    ["wrong capitals", "Invented Ba&#287;Li"],
    ["a name longer than NB stores", `Invented ${"a".repeat(130)}`],
  ])("a held person with %s counts as held once", async (_label, name) => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.rosters[ROVERS].athletes.push(person("9400104", name));
    world.rosters[ATHLETIC].athletes.push(person("9400104", name));
    installEspn(world);
    await night(t, { dryRun: true });
    expect((await state(t)).mensClubs.lastRun?.detail?.counts.held).toBe(1);
    await night(t);
    const men = (await state(t)).mensClubs;
    expect(men.lastRun?.detail?.counts.held).toBe(1);
    expect(men.lastRun?.detail?.planCounts?.held).toBe(1);
    expect(men.heldPeople?.[0].name.length).toBeLessThanOrEqual(120);
  });

  test("the people held are listed before the failures and do not crowd them out", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    const many = Array.from({ length: 80 }, (_, i) => person(String(9400600 + i), `Invented Twin ${i}`));
    world.rosters[ROVERS].athletes.push(...many);
    world.rosters[ATHLETIC].athletes.push(...many);
    world.listStatus["esp.1"] = 404;
    installEspn(world);
    await night(t);
    const lines = await detail(t);
    expect(lines.slice(0, 10).every((line) => line.startsWith("Held:"))).toBe(true);
    expect(lines[9]).toMatch(/^Held: and \d+ more line\(s\) of people not named here\.$/);
    expect(lines.slice(10).some((line) => line.startsWith("Held:"))).toBe(false);
    expect(lines[10]).toContain("esp.1");
    expect((await storedHeld(t))).toHaveLength(80);
  });

  test("a namesake on the same club is still asked about", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const player = await seedPlayer(t, w.sportId, "Corwin Ashbell", { birthYear: 2000 });
    const world = twoLeagueWorld();
    world.rosters[ROVERS].athletes.push(person("9400109", "Corwin Ashbell"));
    installEspn(world);
    await night(t);
    expect(await holderOf(t, "espnSoccerAthleteId", TWICE)).toBeNull();
    expect(await holderOf(t, "espnSoccerAthleteId", "9400109")).toBeNull();
    expect((await t.run(async (ctx) => ctx.db.get(player)))?.teamYears).toBeUndefined();
    expect(await questions(t)).toMatchObject([
      { kind: "playerIdentity", targetId: player, sourceId: { value: "9400109" } },
    ]);
  });

  test("his held id is not replaced by a new id of his name", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, "Corwin Ashbell", {
      slots: [["espnSoccerAthleteId", TWICE]],
      birthDate: "2000-05-05",
      teamYears: [season(w.rovers)],
    });
    const world = standardWorld();
    // Rovers lists only the new id; the held one is on two other clubs.
    world.rosters[ROVERS].athletes = [person("9400109", "Corwin Ashbell")];
    world.rosters[ATHLETIC].athletes.push(corwin);
    world.leagues["esp.1"] = [WANDERERS];
    world.rosters[WANDERERS] = { athletes: [corwin] };
    installEspn(world);
    await night(t);
    expect((await holderOf(t, "espnSoccerAthleteId", TWICE))?._id).toBe(id);
    expect(await holderOf(t, "espnSoccerAthleteId", "9400109")).toBeNull();
    expect((await t.run(async (ctx) => ctx.db.get(id)))?.teamYears).toEqual([season(w.rovers)]);
    expect((await state(t)).mensClubs.lastRun?.detail?.counts.idsSwapped).toBe(0);
    expect(await questions(t)).toMatchObject([
      { kind: "playerIdentity", targetId: id, sourceId: { value: "9400109" } },
    ]);
  });

  test("an apply step picked up mid-pass still writes nothing for him", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installEspn(standardWorld());
    await t.mutation(internal.soccerSyncWrites.takeLease, { runId: "mid-run", now: Date.now() });
    await t.action(internal.soccerSync.step, {
      run: { runId: "mid-run", startedAt: Date.now(), dryRun: false, override: false },
      step: { kind: "league", at: ESPN_SOCCER_LEAGUES.findIndex((l) => l.slug === "eng.1") },
      // What the plan hands on: this club alone does not show the second one.
      carry: {
        ...freshSoccerCarry("apply"),
        work: [{ league: "eng.1", clubs: [ROVERS] }],
        twoClubs: [{ pass: "mensClubs", athleteId: TWICE, name: "Corwin Ashbell", clubs: [] }],
      },
    });
    await settle(t);
    expect(await holderOf(t, "espnSoccerAthleteId", TWICE)).toBeNull();
    expect(await holderOf(t, "espnSoccerAthleteId", "9400102")).not.toBeNull();
  });

  test("many of them are split over lines within the stored length, each named once", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    const many = Array.from({ length: 30 }, (_, i) => person(String(9400600 + i), `Invented Twin ${i}`));
    world.rosters[ROVERS].athletes.push(...many);
    world.rosters[ATHLETIC].athletes.push(...many);
    installEspn(world);
    await night(t);
    const lines = await heldLines(t);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every((line) => line.length <= 500)).toBe(true);
    expect(lines.every((line) => line.startsWith("Held: ESPN lists 30 person(s)"))).toBe(true);
    for (const p of many) {
      expect(lines.filter((line) => line.includes(`(${p.id}) at`))).toHaveLength(1);
      expect(await holderOf(t, "espnSoccerAthleteId", p.id)).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

describe("soccerSync: the sweep", () => {
  /** A question whose id another player now holds, so it no longer holds. */
  const staleQuestion = (
    t: T,
    targetId: Id<"players">,
    syncSource: "espnSoccer" | "hoopr",
    slot: PlayerSourceSlot,
    value: string,
  ) =>
    t.run(async (ctx) =>
      ctx.db.insert("mlbSyncSuggestions", {
        kind: "playerIdentity",
        targetId,
        season: 2026,
        syncSource,
        reason: "nameTie",
        sourceId: { slot, value },
        mlbName: "Quill Ferrent",
        otherPlayerIds: [],
        updatedAt: Date.now(),
      }),
    );

  test("a question the data has since answered is cleared and counted; another source's stays", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const asked = await seedPlayer(t, w.sportId, "Quill Ferrent");
    await seedPlayer(t, w.sportId, "Orin Ferrent", {
      slots: [
        ["espnSoccerAthleteId", "9400901"],
        ["espnNbaAthleteId", "9100001"],
      ],
    });
    await staleQuestion(t, asked, "espnSoccer", "espnSoccerAthleteId", "9400901");
    await staleQuestion(t, asked, "hoopr", "espnNbaAthleteId", "9100001");
    installEspn(standardWorld());
    await night(t);
    expect((await questions(t)).map((q) => q.syncSource)).toEqual(["hoopr"]);
    const s = await state(t);
    expect(s.mensClubs.lastRun?.counts.cleared).toBe(1);
    expect(s.womensClubs.lastRun?.counts.cleared).toBe(0);
  });

  test("a dry run clears nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const asked = await seedPlayer(t, w.sportId, "Quill Ferrent");
    await seedPlayer(t, w.sportId, "Orin Ferrent", { slots: [["espnSoccerAthleteId", "9400901"]] });
    await staleQuestion(t, asked, "espnSoccer", "espnSoccerAthleteId", "9400901");
    installEspn(standardWorld());
    await night(t, { dryRun: true });
    expect(await questions(t)).toHaveLength(1);
  });

  test("sweeping the soccer source is refused while the soccer flag is off", async () => {
    vi.stubEnv("SOCCER_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(internal.mlbSyncSuggestions.sweepResolved, { syncSource: "espnSoccer" }),
    ).rejects.toThrow(/SOCCER_SYNC_ENABLED/);
  });
});

// ---------------------------------------------------------------------------
// The lease
// ---------------------------------------------------------------------------

describe("soccerSync: the lease", () => {
  const refused = { started: false, reason: "Another soccer sync run holds the lease." };

  test("a second run while one holds the lease is refused, and the run's end releases it", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installEspn(standardWorld());
    expect((await t.action(internal.soccerSync.runNow, { dryRun: true })).started).toBe(true);
    expect(await t.action(internal.soccerSync.runNow, { dryRun: true })).toEqual(refused);
    expect(await t.action(internal.soccerSync.nightly, {})).toEqual(refused);
    await settle(t);
    expect((await state(t)).mensClubs.leaseHeldUntil).toBeUndefined();
    expect((await t.action(internal.soccerSync.runNow, { dryRun: true })).started).toBe(true);
    await settle(t);
  });

  test("a chain that lost its lease fetches and writes nothing", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installEspn(standardWorld());
    await t.mutation(internal.soccerSyncWrites.takeLease, { runId: "other-run", now: Date.now() });
    const before = await snapshot(t);
    // An apply step with work to do: run by the lease holder it would write the club.
    await t.action(internal.soccerSync.step, {
      run: { runId: "stale-run", startedAt: Date.now(), dryRun: false, override: false },
      step: { kind: "league", at: ESPN_SOCCER_LEAGUES.findIndex((l) => l.slug === "eng.1") },
      carry: { ...freshSoccerCarry("apply"), work: [{ league: "eng.1", clubs: [ROVERS] }] },
    });
    expect(await scheduled(t)).toHaveLength(0);
    expect(fake).not.toHaveBeenCalled();
    expect(await snapshot(t)).toEqual(before);
  });

  test("an expired lease is taken over", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installEspn(standardWorld());
    await t.mutation(internal.soccerSyncWrites.takeLease, {
      runId: "old-run",
      now: Date.now() - 3 * 60 * 60 * 1000,
    });
    expect((await night(t, { dryRun: true })).started).toBe(true);
    expect((await state(t)).mensClubs.lastRun?.outcome).toBe("ok");
  });
});

// ---------------------------------------------------------------------------
// What the run reports
// ---------------------------------------------------------------------------

describe("soccerSync: what a run reports", () => {
  test("rows the plan set aside are held in the real run as in the dry run", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.rosters[ROVERS].athletes.push(
      person("9400104", "Invented Ba&#287;Li"),
      // Longer than any name NB stores.
      person("9400105", `Invented ${"a".repeat(130)}`),
    );
    installEspn(world);
    await night(t, { dryRun: true });
    expect((await state(t)).mensClubs.lastRun?.detail?.counts.held).toBe(2);
    await night(t);
    expect((await state(t)).mensClubs.lastRun?.detail?.counts.held).toBe(2);
  });

  test("two ids at two clubs reaching one woman raise the questions on the women's pass", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // Her one club is second-tier and her birth date agrees, so each roster row on its own would link her.
    await seedPlayer(t, w.sportId, "Rowena Thistledown", {
      birthDate: "2000-05-05",
      teamYears: [{ teamId: w.athleticW, fromYear: 2022, toYear: 2023 }],
    });
    const world = standardWorld();
    world.leagues["usa.nwsl"] = [ROVERS_W, ATHLETIC_W];
    world.rosters[ATHLETIC_W] = { athletes: [person("9400202", "Rowena Thistledown")] };
    installEspn(world);
    await night(t, { dryRun: true });
    const s = await state(t);
    expect(s.womensClubs.lastRun?.detail?.counts.suggestionsRaised).toBe(2);
    expect(s.mensClubs.lastRun?.detail?.counts.suggestionsRaised).toBe(0);
    await night(t);
    expect(await questions(t)).toHaveLength(2);
    const real = await state(t);
    expect(real.womensClubs.lastRun?.detail?.counts.suggestionsRaised).toBe(2);
    expect(real.mensClubs.lastRun?.detail?.counts.suggestionsRaised).toBe(0);
  });

  test("a real run with a failed pass ends its last step as failed, so it is heard of", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.listStatus["esp.1"] = 404;
    installEspn(world);
    await night(t);
    expect(await failedSteps(t)).toEqual(["end"]);
    // The summary was still recorded before it threw.
    expect((await state(t)).mensClubs.lastRun?.outcome).toBe("partial");
  });

  test("a dry run with a failed pass does not throw", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const world = standardWorld();
    world.listStatus["esp.1"] = 404;
    installEspn(world);
    await night(t, { dryRun: true });
    expect((await state(t)).mensClubs.lastRun?.outcome).toBe("partial");
    expect(await failedSteps(t)).toEqual([]);
  });
});

test("every league is a step of the night", async () => {
  const t = convexTest(schema, modules);
  await seedWorld(t);
  const { calls } = installEspn(standardWorld());
  await night(t, { dryRun: true });
  for (const league of ESPN_SOCCER_LEAGUES) {
    expect(requestsFor(calls, league.slug).some((c) => c.includes("teams?limit"))).toBe(true);
  }
});
