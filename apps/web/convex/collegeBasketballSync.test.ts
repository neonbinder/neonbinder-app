/**
 * NEO-835 (U6) - the nightly college basketball sync end to end on convex-test,
 * with sportsdataverse's files and ESPN answered by a stubbed `fetch` (nothing
 * reaches the network). Every person, school and id is invented (ids >= 9000000).
 * The CSVs are built here on the real headers, taken from the adapter fixtures.
 *
 * Every test asserts the rows left behind and the `basketballSyncState` summary.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { basketballSyncIo } from "./basketballSync";
import { collegeBasketballFetchIo } from "./collegeBasketballSyncFetch";
import type { CollegeBasketballLeague } from "./lib/basketballSync/collegeRosterSource";
import { DEFAULT_SAFETY_THRESHOLDS } from "./lib/mlbSync/safetyStop";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import type { PlayerSourceSlot, SyncSource } from "./lib/sourceSlots";
import { upsertSuggestion } from "./mlbSyncSuggestions";
import { normalizePlayerName } from "./players";
import schema from "./schema";
import { normalizeTeamName } from "./teams";

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
type Stint = NonNullable<Doc<"players">["teamYears"]>[number];

/** The newest file's label: the 2026-27 season, stored as `{2026, 2027}`. */
const L = 2027;
const NOW = Date.UTC(2026, 11, 14, 12, 0);
const IN_SEASON = { start: "2026-11-01T07:00Z", end: "2027-03-16T06:59Z" };
const NOT_YET = { start: "2027-01-01T07:00Z", end: "2027-03-16T06:59Z" };

const fixtureDir = path.join(__dirname, "lib", "basketballSync", "__fixtures__");
const headerOf = (name: string) => fs.readFileSync(path.join(fixtureDir, name), "utf8").split("\n")[0].split(",");
const ROSTER_HEADER = headerOf("mcbb_rosters_2027.csv");
const CORE_HEADER = headerOf("mcbb_player_core_2005.csv");
const PRO_HEADER = headerOf("nba_rosters_2027.csv");

// ---------------------------------------------------------------------------
// The stubbed sportsdataverse and ESPN
// ---------------------------------------------------------------------------

type Row = { team: string; id: string; name: string; jersey?: string; dob?: string; city?: string; state?: string };
type CoreRow = { id: string; dob?: string; city?: string; state?: string };
type CoachAnswer = Array<{ id: string; first: string; last: string }> | number;
type LeagueWorld = {
  roster: Row[] | number;
  d1: string[] | number;
  window: { start: string; end: string } | number;
  coaches: Record<string, CoachAnswer>;
  /** player_core by label; a label not listed is a file that names somebody else. */
  core: Record<number, CoreRow[] | number>;
};
type World = Record<CollegeBasketballLeague, LeagueWorld> & { nba: Row[] };

const SCHOOLS: Record<string, string> = {
  "9000201": "Marsh State Herons",
  "9000202": "Quarry Tech Lanterns",
  "9000203": "Tidewater Union Gulls",
};
const ALL_D1 = Object.keys(SCHOOLS);

const league = (over: Partial<LeagueWorld> = {}): LeagueWorld => ({
  roster: [{ team: "9000201", id: "9399999", name: "Filler Person" }],
  d1: ALL_D1,
  window: NOT_YET,
  coaches: {},
  core: {},
  ...over,
});
const world = (mcbb: Partial<LeagueWorld> = {}, wcbb: Partial<LeagueWorld> = {}): World => ({
  mcbb: league(mcbb),
  wcbb: league({ roster: [{ team: "9000201", id: "9499999", name: "Other Filler" }], ...wcbb }),
  nba: [],
});

const csv = (header: string[], rows: Array<Record<string, string>>) =>
  [header.join(","), ...rows.map((r) => header.map((c) => r[c] ?? "").join(","))].join("\n") + "\n";
const rosterCsv = (header: string[], label: number, rows: Row[]) =>
  csv(
    header,
    rows.map((r) => ({
      season: String(label),
      team_id: r.team,
      athlete_id: r.id,
      full_name: r.name,
      jersey: r.jersey ?? "",
      date_of_birth: r.dob ? `${r.dob}T07:00Z` : "",
      birth_place_city: r.city ?? "",
      birth_place_state: r.state ?? "",
    })),
  );

const LEAGUE_OF: Record<string, CollegeBasketballLeague> = {
  mens: "mcbb",
  womens: "wcbb",
};

function install(w: World) {
  const calls: string[] = [];
  const fake = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.host}${url.pathname}`);
    const refuse = (status: number) => new Response("nope", { status });
    const text = (body: string, type = "text/csv") =>
      new Response(method === "HEAD" ? null : body, { status: 200, headers: { "content-type": type } });
    const json = (body: unknown) => text(JSON.stringify(body), "application/json");

    const roster = /\/espn_(mens|womens)_college_basketball_rosters\/rosters_(\d+)\.csv$/.exec(url.pathname);
    if (roster) {
      if (Number(roster[2]) !== L) return refuse(404);
      const rows = w[LEAGUE_OF[roster[1]]].roster;
      if (method === "HEAD") return text("");
      return typeof rows === "number" ? refuse(rows) : text(rosterCsv(ROSTER_HEADER, L, rows));
    }
    const core = /\/espn_(mens|womens)_college_basketball_player_core\/player_core_(\d+)\.csv$/.exec(url.pathname);
    if (core) {
      const label = Number(core[2]);
      const rows = w[LEAGUE_OF[core[1]]].core[label] ?? [{ id: "9388888" }];
      if (typeof rows === "number") return refuse(rows);
      return text(
        csv(
          CORE_HEADER,
          rows.map((r) => ({
            season: String(label),
            athlete_id: r.id,
            date_of_birth: r.dob ? `${r.dob}T07:00Z` : "",
            birth_city: r.city ?? "",
            birth_state: r.state ?? "",
          })),
        ),
      );
    }
    const site = /\/basketball\/(mens|womens)-college-basketball\/teams(?:\/(\d+)\/roster)?$/.exec(url.pathname);
    if (site) {
      const mine = w[LEAGUE_OF[site[1]]];
      if (!site[2]) {
        if (typeof mine.d1 === "number") return refuse(mine.d1);
        const teams = mine.d1.map((id) => ({ team: { id, displayName: SCHOOLS[id] } }));
        return json({ sports: [{ leagues: [{ teams }] }] });
      }
      const answer = mine.coaches[site[2]] ?? [];
      if (typeof answer === "number") return refuse(answer);
      return json({ athletes: [], coach: answer.map((c) => ({ id: c.id, firstName: c.first, lastName: c.last })) });
    }
    const season = /\/leagues\/(mens|womens)-college-basketball\/seasons\/(\d+)\/types\/2$/.exec(url.pathname);
    if (season) {
      const window = w[LEAGUE_OF[season[1]]].window;
      if (typeof window === "number") return refuse(window);
      return json({ id: "2", type: 2, startDate: window.start, endDate: window.end });
    }
    // The pro night: the NBA's file, an empty WNBA, both out of season.
    const pro = /\/espn_(nba|wnba)_rosters\/rosters_(\d+)\.csv$/.exec(url.pathname);
    if (pro) {
      if (Number(pro[2]) !== L) return refuse(404);
      return method === "HEAD" ? text("") : text(rosterCsv(PRO_HEADER, L, pro[1] === "nba" ? w.nba : []));
    }
    if (/\/leagues\/w?nba\/seasons\/\d+\/types\/2$/.test(url.pathname))
      return json({ id: "2", type: 2, startDate: NOT_YET.start, endDate: NOT_YET.end });
    return refuse(404);
  });
  vi.stubGlobal("fetch", fake);
  return { calls, fake };
}

const coachCalls = (calls: string[]) => calls.filter((c) => /\/teams\/\d+\/roster$/.test(c));
const coreCalls = (calls: string[]) =>
  calls.flatMap((c) => /player_core_(\d+)\.csv$/.exec(c)?.[1] ?? []).map(Number).sort();

beforeEach(() => {
  vi.stubEnv("COLLEGE_BASKETBALL_SYNC_ENABLED", "true");
  collegeBasketballFetchIo.now = () => NOW;
});
const coachBudgetMs = collegeBasketballFetchIo.coachBudgetMs;
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  collegeBasketballFetchIo.now = () => Date.now();
  collegeBasketballFetchIo.coachBudgetMs = coachBudgetMs;
  basketballSyncIo.now = () => Date.now();
});

// ---------------------------------------------------------------------------
// Seeds and reads
// ---------------------------------------------------------------------------

/** Marsh State and Quarry Tech are linked D1 schools, Tidewater is D1 and unlinked, Hollow College is linked and not D1. */
async function seedWorld() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport", value: "Basketball", platformData: {}, children: [], lastUpdated: 1,
    });
    const inLeague = (name: string, level: "college" | "major") =>
      ctx.db.insert("leagues", { name, nameNormalized: name.toLowerCase(), sportId, level, lastUpdated: 1 });
    const college = await inLeague("Invented Conference", "college");
    const major = await inLeague("Invented Pros", "major");
    const team = (name: string, leagueId: Id<"leagues">, externalIds: Doc<"teams">["externalIds"]) =>
      ctx.db.insert("teams", { name, nameNormalized: normalizeTeamName(name), sportId, leagueId, externalIds, lastUpdated: 1 });
    return {
      sportId,
      marsh: await team("Marsh State Herons", college, { espnCollegeBasketballTeamId: "9000201" }),
      quarry: await team("Quarry Tech Lanterns", college, { espnCollegeBasketballTeamId: "9000202" }),
      hollow: await team("Hollow College Wicks", college, { espnCollegeBasketballTeamId: "9000204" }),
      foxes: await team("Harbor Foxes", major, { espnNbaTeamId: "9000101" }),
      wrens: await team("Prairie Wrens", major, { espnWnbaTeamId: "9000101" }),
    };
  });
  return { t, ...ids };
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: { slots?: Partial<Record<PlayerSourceSlot, string>>; birthDate?: string; teamYears?: Stint[] } = {},
) {
  return t.run(async (ctx) => {
    const { slots, ...rest } = extra;
    const id = await ctx.db.insert("players", {
      name, nameNormalized: normalizePlayerName(name), sportId, ...rest, lastUpdated: 1,
    });
    for (const [slot, value] of Object.entries(slots ?? {})) {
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
  // A player made since the run began is one the loader never adopts by name.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = await t.action(internal.collegeBasketballSync.runNow, args);
  await settle(t);
  return started;
}

const state = async (t: T) => {
  const rows = await t.query(internal.collegeBasketballSyncWrites.readState, {});
  return Object.fromEntries(rows.map((r) => [r.pass, r]));
};
const storedFiles = (t: T) => t.run(async (ctx) => ctx.db.system.query("_storage").collect());

/** Every row the night may write, as stored. */
const snapshot = (t: T) =>
  t.run(async (ctx) => ({
    players: await ctx.db.query("players").collect(),
    sourceIds: await ctx.db.query("playerSourceIds").collect(),
    questions: await ctx.db.query("mlbSyncSuggestions").collect(),
    teams: await ctx.db.query("teams").collect(),
  }));

const holderOf = (t: T, slot: PlayerSourceSlot, value: string) =>
  t.run(async (ctx) => {
    const rows = await ctx.db
      .query("playerSourceIds")
      .withIndex("by_slot_and_value", (q) => q.eq("slot", slot).eq("value", value))
      .collect();
    return rows.length === 1 ? await ctx.db.get(rows[0].playerId) : null;
  });
const idsOf = async (t: T, id: Id<"players">) =>
  (await snapshot(t)).sourceIds.filter((r) => r.playerId === id).map((r) => `${r.slot}:${r.value}`).sort();
const named = async (t: T, name: string) => (await snapshot(t)).players.filter((p) => p.name === name);

const NAME = "Dexter Quillfeather";
const thisSeason = (teamId: Id<"teams">): Stint => ({ teamId, fromYear: L - 1, toYear: L });

// ---------------------------------------------------------------------------

describe("collegeBasketballSync: the flag", () => {
  test("off: the cron entry and a real runNow do nothing at all", async () => {
    vi.stubEnv("COLLEGE_BASKETBALL_SYNC_ENABLED", "");
    const { t } = await seedWorld();
    const { fake } = install(world());
    const before = await snapshot(t);
    const off = { started: false, reason: "COLLEGE_BASKETBALL_SYNC_ENABLED is not true." };
    expect(await t.action(internal.collegeBasketballSync.nightly, {})).toEqual(off);
    expect(await t.action(internal.collegeBasketballSync.runNow, {})).toEqual(off);
    expect(fake).not.toHaveBeenCalled();
    expect(await scheduled(t)).toHaveLength(0);
    expect(await snapshot(t)).toEqual(before);
    expect(await t.run((ctx) => ctx.db.query("basketballSyncState").collect())).toEqual([]);
  });

  test("off: an apply chunk refuses, whoever calls it", async () => {
    vi.stubEnv("COLLEGE_BASKETBALL_SYNC_ENABLED", "");
    const { t, marsh } = await seedWorld();
    await expect(
      t.mutation(internal.collegeBasketballSyncWrites.applyRoster, {
        plan: false, league: "mcbb", season: L, teamId: marsh, teamCode: "9000201", creates: true,
        loadStartedAt: Date.now(), rows: [{ athleteId: "9300001", name: NAME, decision: { kind: "create" } }],
      }),
    ).rejects.toThrow("sync is off");
  });
});

describe("collegeBasketballSync: a night", () => {
  const both = () =>
    world(
      {
        roster: [
          { team: "9000201", id: "9300001", name: NAME, dob: "2006-03-14" },
          { team: "9000202", id: "9300002", name: "Rowan Pettibone" },
          { team: "9000203", id: "9300003", name: "Waiting Person" },
          { team: "9000204", id: "9300004", name: "Small School Person" },
          { team: "9000205", id: "9300005", name: "Unlinked Person" },
        ],
        window: IN_SEASON,
        coaches: { "9000201": [{ id: "9100001", first: "Rowena", last: "Thistledown" }] },
      },
      {
        // The id a man holds too: the two leagues' ids never meet.
        roster: [{ team: "9000201", id: "9300001", name: "Juniper Kestrelby" }],
        window: IN_SEASON,
        coaches: { "9000202": [{ id: "9100001", first: "Marla", last: "Ashgrove" }] },
      },
    );

  test("a dry run needs no flag, writes nothing but its summary and leaves no blob", async () => {
    vi.stubEnv("COLLEGE_BASKETBALL_SYNC_ENABLED", "");
    const { t } = await seedWorld();
    install(both());
    const before = await snapshot(t);
    expect((await night(t, { dryRun: true })).started).toBe(true);
    expect(await snapshot(t)).toEqual(before);
    const s = await state(t);
    expect(s.mcbbRosters.lastRun).toMatchObject({ outcome: "ok", counts: { created: 2 }, detail: { dryRun: true } });
    expect(s.wcbbRosters.lastRun).toMatchObject({ outcome: "ok", counts: { created: 1 } });
    expect(s.mcbbCoaches.lastRun).toMatchObject({ counts: { created: 1 } });
    expect(s.mcbbRosters.lastSuccessStartedAt).toBeUndefined();
    expect(s.mcbbRosters).toMatchObject({ blobStaged: false });
    expect(s.mcbbRosters.leaseHeldUntil).toBeUndefined();
    expect(await storedFiles(t)).toHaveLength(0);
  });

  test("creates D1 players and coaches of both genders at label L, lists what waits, and a rerun writes nothing", async () => {
    const { t, marsh, quarry } = await seedWorld();
    const { calls } = install(both());
    await night(t);
    const dexter = await holderOf(t, "espnMcbbAthleteId", "9300001");
    expect(dexter).toMatchObject({ name: NAME, birthDate: "2006-03-14", teamYears: [thisSeason(marsh)] });
    const juniper = await holderOf(t, "espnWcbbAthleteId", "9300001");
    expect(juniper).toMatchObject({ name: "Juniper Kestrelby", teamYears: [thisSeason(marsh)] });
    expect((await holderOf(t, "espnMcbbCoachId", "9100001"))?.teamYears).toEqual([{ ...thisSeason(marsh), role: "manager" }]);
    expect((await holderOf(t, "espnWcbbCoachId", "9100001"))?.teamYears).toEqual([{ ...thisSeason(quarry), role: "manager" }]);
    // Waiting, not D1 and unlinked: nobody is created.
    for (const id of ["9300003", "9300004", "9300005"]) expect(await holderOf(t, "espnMcbbAthleteId", id)).toBeNull();

    const s = await state(t);
    for (const pass of ["mcbbRosters", "wcbbRosters", "mcbbCoaches", "wcbbCoaches"]) {
      expect(s[pass].lastRun).toMatchObject({ outcome: "ok", season: L, sourceSeason: L });
      expect(s[pass].lastSuccessStartedAt).toBeDefined();
    }
    expect(s.mcbbRosters.lastRun?.detail?.failures).toEqual([
      "Waiting: Tidewater Union Gulls",
    ]);
    expect(s.mcbbRosters.lastRun?.detail?.counts).toMatchObject({ teamsWaiting: 1 });
    // One read of each source for the whole night, and one per linked D1 school for its coach.
    expect(calls.filter((c) => c.startsWith("GET")).length).toBe(new Set(calls.filter((c) => c.startsWith("GET"))).size);
    expect(coachCalls(calls)).toHaveLength(4);
    expect(coreCalls(calls)).toEqual([]);
    expect(await storedFiles(t)).toHaveLength(0);

    const after = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(after);
    expect((await state(t)).mcbbRosters.lastRun).toMatchObject({ outcome: "ok", counts: { created: 0, updated: 0 } });
  });

  test("a player NB holds gets the season: his stint is extended, a school not on the D1 list included", async () => {
    const { t, sportId, marsh, hollow } = await seedWorld();
    const held = (id: string, teamId: Id<"teams">) => ({
      slots: { espnMcbbAthleteId: id },
      teamYears: [{ teamId, fromYear: L - 3, toYear: L - 1 }],
    });
    await seedPlayer(t, sportId, NAME, held("9300001", marsh));
    await seedPlayer(t, sportId, "Small School Person", held("9300004", hollow));
    install(both());
    await night(t);
    expect((await holderOf(t, "espnMcbbAthleteId", "9300001"))?.teamYears).toEqual([{ teamId: marsh, fromYear: L - 3, toYear: L }]);
    expect((await holderOf(t, "espnMcbbAthleteId", "9300004"))?.teamYears).toEqual([{ teamId: hollow, fromYear: L - 3, toYear: L }]);
  });

  test("a repeated id is one player, the first row", async () => {
    const { t, quarry } = await seedWorld();
    install(
      world({
        roster: [
          { team: "9000202", id: "9300001", name: NAME },
          { team: "9000201", id: "9300001", name: NAME },
        ],
      }),
    );
    await night(t);
    expect((await named(t, NAME)).map((p) => p.teamYears)).toEqual([[thisSeason(quarry)]]);
  });
});

describe("collegeBasketballSync: the lease and a crash", () => {
  test("a live lease refuses the run before any fetch", async () => {
    const { t } = await seedWorld();
    const { fake } = install(world());
    await t.mutation(internal.collegeBasketballSyncWrites.takeLease, { runId: "other", now: Date.now() });
    expect(await night(t)).toEqual({ started: false, reason: "Another college basketball sync run holds the lease." });
    expect(fake).not.toHaveBeenCalled();
  });

  test("a run that died in its apply is finished by the next one: its blob goes and nobody is doubled", async () => {
    const { t, marsh } = await seedWorld();
    install(
      world({
        roster: [
          { team: "9000201", id: "9300001", name: NAME },
          { team: "9000202", id: "9300002", name: "Rowan Pettibone" },
        ],
      }),
    );
    // The dead run: its lease has run out, its blob is on file, the first school is written.
    const longAgo = Date.now() - 24 * 60 * 60 * 1000;
    await t.mutation(internal.collegeBasketballSyncWrites.takeLease, { runId: "dead", now: longAgo });
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["{}"])));
    await t.mutation(internal.collegeBasketballStagedBlob.recordStagedBlob, { runId: "dead", storageId });
    await t.mutation(internal.collegeBasketballSyncWrites.applyRoster, {
      plan: false, league: "mcbb", season: L, teamId: marsh, teamCode: "9000201", creates: true,
      loadStartedAt: longAgo, rows: [{ athleteId: "9300001", name: NAME, decision: { kind: "create" } }],
    });
    expect((await state(t)).mcbbRosters.blobStaged).toBe(true);
    expect(await night(t)).toMatchObject({ started: true });
    expect(await storedFiles(t)).toHaveLength(0);
    expect((await named(t, NAME)).map((p) => p.teamYears)).toEqual([[thisSeason(marsh)]]);
    expect(await named(t, "Rowan Pettibone")).toHaveLength(1);
    expect((await state(t)).mcbbRosters).toMatchObject({ blobStaged: false, lastRun: { outcome: "ok" } });
  });

  test("a step whose run lost the lease stops, writes nothing and keeps the new run's blob", async () => {
    const { t } = await seedWorld();
    const { fake } = install(world());
    await t.mutation(internal.collegeBasketballSyncWrites.takeLease, { runId: "new", now: Date.now() });
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["{}"])));
    await t.mutation(internal.collegeBasketballStagedBlob.recordStagedBlob, { runId: "new", storageId });
    await t.action(internal.collegeBasketballSync.step, {
      run: { runId: "old", startedAt: Date.now(), dryRun: false, override: false },
      step: { kind: "fetch" },
      carry: {},
    });
    expect(fake).not.toHaveBeenCalled();
    expect(await storedFiles(t)).toHaveLength(1);
    expect(await scheduled(t)).toHaveLength(0);
  });
});

describe("collegeBasketballSync: what fails apart", () => {
  const roster: Row[] = [
    { team: "9000201", id: "9300001", name: NAME },
    { team: "9000201", id: "9300002", name: "Rowan Pettibone" },
  ];
  const women: Row[] = [{ team: "9000201", id: "9400001", name: "Juniper Kestrelby" }];

  test("a failed D1 list: held players get the season, nobody is created, the pass is partial", async () => {
    const { t, sportId, marsh } = await seedWorld();
    await seedPlayer(t, sportId, NAME, { slots: { espnMcbbAthleteId: "9300001" } });
    const { calls } = install(world({ roster, d1: 404, window: IN_SEASON }, { roster: women }));
    await night(t);
    expect((await holderOf(t, "espnMcbbAthleteId", "9300001"))?.teamYears).toEqual([thisSeason(marsh)]);
    expect(await holderOf(t, "espnMcbbAthleteId", "9300002")).toBeNull();
    // The women's list answered, so she is created.
    expect(await holderOf(t, "espnWcbbAthleteId", "9400001")).not.toBeNull();
    const s = await state(t);
    expect(s.mcbbRosters.lastRun).toMatchObject({ outcome: "partial", detail: { counts: { skippedNotD1: 1 } } });
    expect(s.mcbbRosters.lastSuccessStartedAt).toBeUndefined();
    expect(s.mcbbCoaches.lastRun?.outcome).toBe("partial");
    expect(coachCalls(calls)).toEqual([]);
    expect(s.wcbbRosters.lastRun?.outcome).toBe("ok");
  });

  test("the women's file failing leaves the men written", async () => {
    const { t } = await seedWorld();
    install(world({ roster }, { roster: 404 }));
    await night(t);
    expect(await holderOf(t, "espnMcbbAthleteId", "9300001")).not.toBeNull();
    expect(await holderOf(t, "espnMcbbAthleteId", "9300002")).not.toBeNull();
    const s = await state(t);
    expect(s.mcbbRosters.lastRun?.outcome).toBe("ok");
    expect(s.wcbbRosters.lastRun?.outcome).toBe("partial");
    expect(s.wcbbRosters.lastRun?.error).toContain("1 failure(s)");
    // The run itself fails, so Sentry hears of it.
    expect((await scheduled(t)).some((f) => f.state.kind === "failed")).toBe(true);
  });

  test("out of season no coach is read, and the pass says so", async () => {
    const { t } = await seedWorld();
    const { calls } = install(world({ coaches: { "9000201": [{ id: "9100001", first: "Rowena", last: "Thistledown" }] } }));
    await night(t);
    expect(coachCalls(calls)).toEqual([]);
    const run = (await state(t)).mcbbCoaches.lastRun;
    expect(run?.outcome).toBe("ok");
    expect(run?.detail?.failures[0]).toContain("Off season: the men's college 2027 regular season runs");
  });

  test("one school's failed coach read skips that school only; two names or none are counted", async () => {
    const { t } = await seedWorld();
    install(
      world({
        window: IN_SEASON,
        coaches: { "9000201": 404, "9000202": [{ id: "9100002", first: "Marla", last: "Ashgrove" }] },
      }, {
        window: IN_SEASON,
        coaches: {
          "9000201": [{ id: "9100003", first: "Ada", last: "One" }, { id: "9100004", first: "Bea", last: "Two" }],
        },
      }),
    );
    await night(t);
    expect(await holderOf(t, "espnMcbbCoachId", "9100002")).not.toBeNull();
    const s = await state(t);
    expect(s.mcbbCoaches.lastRun?.outcome).toBe("partial");
    expect(s.mcbbRosters.lastRun?.outcome).toBe("ok");
    expect(s.wcbbCoaches.lastRun).toMatchObject({ outcome: "ok", detail: { counts: { severalCoaches: 1, noCoach: 1 } } });
    expect(await holderOf(t, "espnWcbbCoachId", "9100003")).toBeNull();
  });

  test("coach reads that run out of time are a failure, and the rosters are still written", async () => {
    const { t } = await seedWorld();
    collegeBasketballFetchIo.coachBudgetMs = -1;
    const { calls } = install(world({ roster, window: IN_SEASON }));
    await night(t);
    expect(coachCalls(calls)).toEqual([]);
    const s = await state(t);
    expect(s.mcbbCoaches.lastRun).toMatchObject({ outcome: "partial" });
    expect(s.mcbbCoaches.lastRun?.error).toContain("2 school(s) were not asked");
    expect(await holderOf(t, "espnMcbbAthleteId", "9300001")).not.toBeNull();
  });
});

describe("collegeBasketballSync: who a new id is", () => {
  const incoming = (over: Partial<Row> = {}): Row => ({ team: "9000201", id: "9300001", name: NAME, ...over });

  test("a namesake at the same school last season is him: linked with no question, and player_core was read 7 labels back", async () => {
    const { t, sportId, marsh } = await seedWorld();
    const id = await seedPlayer(t, sportId, NAME, {
      slots: { espnMcbbAthleteId: "9300901" },
      teamYears: [{ teamId: marsh, fromYear: L - 2, toYear: L - 1 }],
    });
    const { calls } = install(world({ roster: [incoming()] }));
    await night(t);
    expect(await idsOf(t, id)).toEqual(["espnMcbbAthleteId:9300001", "espnMcbbAthleteId:9300901"]);
    expect((await named(t, NAME)).map((p) => p.teamYears)).toEqual([[{ teamId: marsh, fromYear: L - 2, toYear: L }]]);
    expect((await snapshot(t)).questions).toEqual([]);
    expect(coreCalls(calls)).toEqual([2020, 2021, 2022, 2023, 2024, 2025, 2026]);
  });

  test("a birthplace only player_core still holds proves him", async () => {
    const { t, sportId, quarry } = await seedWorld();
    const id = await seedPlayer(t, sportId, NAME, {
      slots: { espnMcbbAthleteId: "9300901" },
      teamYears: [{ teamId: quarry, fromYear: L - 2, toYear: L - 1 }],
    });
    install(
      world({
        roster: [incoming({ city: "Mirrorfield", state: "OH" })],
        core: { [L - 1]: [{ id: "9300901", city: "Mirrorfield", state: "OH" }] },
      }),
    );
    await night(t);
    expect(await idsOf(t, id)).toHaveLength(2);
    expect((await snapshot(t)).questions).toEqual([]);
  });

  test("no proof either way is asked about once", async () => {
    const { t, sportId, quarry } = await seedWorld();
    const id = await seedPlayer(t, sportId, NAME, {
      slots: { espnMcbbAthleteId: "9300901" },
      teamYears: [{ teamId: quarry, fromYear: L - 2, toYear: L - 1 }],
    });
    install(world({ roster: [incoming()] }));
    await night(t);
    const after = await snapshot(t);
    expect(after.questions).toMatchObject([
      { kind: "playerIdentity", targetId: id, reason: "nameTie", syncSource: "hooprCollege", sourceId: { slot: "espnMcbbAthleteId", value: "9300001" } },
    ]);
    expect(await named(t, NAME)).toHaveLength(1);
    await night(t);
    expect((await snapshot(t)).questions).toHaveLength(1);
    expect((await snapshot(t)).players).toEqual(after.players);
  });

  test("a namesake on another school's roster this season is another player", async () => {
    const { t, sportId, quarry } = await seedWorld();
    await seedPlayer(t, sportId, NAME, { slots: { espnMcbbAthleteId: "9300901" } });
    install(world({ roster: [incoming(), { team: "9000202", id: "9300901", name: NAME }] }));
    await night(t);
    expect(await named(t, NAME)).toHaveLength(2);
    expect((await holderOf(t, "espnMcbbAthleteId", "9300901"))?.teamYears).toEqual([thisSeason(quarry)]);
    expect((await snapshot(t)).questions).toEqual([]);
  });

  test.each([
    ["a college id of hers", { slots: { espnWcbbAthleteId: "9400901" } }],
    ["a WNBA id", { slots: { espnWnbaAthleteId: "9400901" } }],
    ["a WNBA career", "stint"],
  ] as const)("a namesake with %s is set aside: the man is created, unasked, with no player_core read", async (_, extra) => {
    const { t, sportId, wrens } = await seedWorld();
    const id = await seedPlayer(
      t, sportId, NAME,
      extra === "stint" ? { teamYears: [{ teamId: wrens, fromYear: 2020, toYear: 2022 }] } : extra,
    );
    const before = await t.run((ctx) => ctx.db.get(id));
    const { calls } = install(world({ roster: [incoming()] }));
    await night(t);
    expect(await named(t, NAME)).toHaveLength(2);
    expect(await t.run((ctx) => ctx.db.get(id))).toEqual(before);
    expect((await snapshot(t)).questions).toEqual([]);
    expect(coreCalls(calls)).toEqual([]);
  });

  test("a player_core file that fails leaves out only the people who needed it", async () => {
    const { t, sportId, marsh } = await seedWorld();
    const id = await seedPlayer(t, sportId, NAME, {
      slots: { espnMcbbAthleteId: "9300901" },
      teamYears: [{ teamId: marsh, fromYear: L - 2, toYear: L - 1 }],
    });
    install(
      world({ roster: [incoming(), incoming({ id: "9300002", name: "Rowan Pettibone" })], core: { 2024: 404 } }),
    );
    await night(t);
    expect(await idsOf(t, id)).toEqual(["espnMcbbAthleteId:9300901"]);
    expect((await snapshot(t)).questions).toEqual([]);
    expect(await named(t, "Rowan Pettibone")).toHaveLength(1);
    expect((await state(t)).mcbbRosters.lastRun).toMatchObject({ outcome: "partial", detail: { counts: { held: 1 } } });
  });

  test("a pro's college season after his pro career began is left out", async () => {
    const { t, sportId, foxes } = await seedWorld();
    const id = await seedPlayer(t, sportId, NAME, {
      slots: { espnNbaAthleteId: "9300001" },
      teamYears: [{ teamId: foxes, fromYear: 2015, toYear: 2020 }],
    });
    const before = await t.run((ctx) => ctx.db.get(id));
    install(world({ roster: [incoming()] }));
    await night(t);
    expect(await t.run((ctx) => ctx.db.get(id))).toEqual(before);
    expect(await named(t, NAME)).toHaveLength(1);
    expect((await snapshot(t)).questions).toEqual([]);
    expect((await state(t)).mcbbRosters.lastRun).toMatchObject({ outcome: "ok", detail: { counts: { straySeasons: 1 } } });
  });

  test("two new ids of one person make one player holding both; a rerun writes nothing", async () => {
    const { t, marsh } = await seedWorld();
    install(
      world({
        roster: [incoming({ dob: "2006-03-14" }), incoming({ id: "9300002", dob: "2006-03-14" })],
      }),
    );
    await night(t);
    const [player, ...more] = await named(t, NAME);
    expect(more).toEqual([]);
    expect(player.teamYears).toEqual([thisSeason(marsh)]);
    expect(await idsOf(t, player._id)).toEqual(["espnMcbbAthleteId:9300001", "espnMcbbAthleteId:9300002"]);
    const after = await snapshot(t);
    expect(after.questions).toEqual([]);
    await night(t);
    expect(await snapshot(t)).toEqual(after);
  });

  test("two new ids of a player NB holds both go on him", async () => {
    const { t, sportId, marsh } = await seedWorld();
    const id = await seedPlayer(t, sportId, NAME, {
      birthDate: "2006-03-14",
      teamYears: [{ teamId: marsh, fromYear: L - 2, toYear: L - 1 }],
    });
    install(world({ roster: [incoming({ dob: "2006-03-14" }), incoming({ id: "9300002", dob: "2006-03-14" })] }));
    await night(t);
    expect((await named(t, NAME)).map((p) => p.teamYears)).toEqual([[{ teamId: marsh, fromYear: L - 2, toYear: L }]]);
    expect(await idsOf(t, id)).toEqual(["espnMcbbAthleteId:9300001", "espnMcbbAthleteId:9300002"]);
    expect((await snapshot(t)).questions).toEqual([]);
  });

  test("two new ids of one person, only one of them proven to be NB's player, are both asked about", async () => {
    const { t, sportId, marsh } = await seedWorld();
    // The jersey joins the two ids; only the first has the birth date that proves NB's player.
    const id = await seedPlayer(t, sportId, NAME, {
      birthDate: "2006-03-14",
      teamYears: [{ teamId: marsh, fromYear: L - 4, toYear: L - 3 }],
    });
    install(world({ roster: [incoming({ dob: "2006-03-14", jersey: "4" }), incoming({ id: "9300002", jersey: "4" })] }));
    await night(t);
    expect(await named(t, NAME)).toHaveLength(1);
    expect(await idsOf(t, id)).toEqual([]);
    expect((await snapshot(t)).questions).toHaveLength(2);
  });

  test("two new ids at two schools that both fit one NB player are each asked about, and neither is written on him", async () => {
    const { t, sportId, hollow } = await seedWorld();
    const id = await seedPlayer(t, sportId, NAME, {
      birthDate: "2006-03-14",
      teamYears: [{ teamId: hollow, fromYear: L - 3, toYear: L - 2 }],
    });
    const before = await t.run((ctx) => ctx.db.get(id));
    // Each id alone is proven to be him; only the whole night's plan sees that both are.
    install(
      world({
        roster: [incoming({ dob: "2006-03-14" }), incoming({ id: "9300002", team: "9000202", dob: "2006-03-14" })],
      }),
    );
    await night(t);
    const after = await snapshot(t);
    const asked = after.questions.map((q) => (q.kind === "playerIdentity" ? [q.targetId, q.sourceId?.value] : q.kind));
    expect(asked.sort()).toEqual([[id, "9300001"], [id, "9300002"]]);
    expect(await t.run((ctx) => ctx.db.get(id))).toEqual(before);
    expect(await idsOf(t, id)).toEqual([]);
    expect(await named(t, NAME)).toHaveLength(1);
    await night(t);
    expect(await snapshot(t)).toEqual(after);
  });

  test("two new ids with nothing to join them are two players", async () => {
    const { t } = await seedWorld();
    install(world({ roster: [incoming(), incoming({ id: "9300002", team: "9000202" })] }));
    await night(t);
    expect(await named(t, NAME)).toHaveLength(2);
  });
});

describe("collegeBasketballSync: one person in both genders' files", () => {
  const stray: Row = { team: "9000201", id: "9300001", name: NAME };
  const filler: Row = { team: "9000201", id: "9499999", name: "Other Filler" };

  test.each([
    ["a man's stray row in the women's file", "mcbb", "wcbb", "espnMcbbAthleteId", "espnWcbbAthleteId", "wcbbRosters"],
    ["a woman's stray row in the men's file", "wcbb", "mcbb", "espnWcbbAthleteId", "espnMcbbAthleteId", "mcbbRosters"],
  ] as const)("%s goes on the player NB holds by that id; a rerun writes nothing", async (_, own, other, ownSlot, otherSlot, pass) => {
    const { t, sportId, marsh } = await seedWorld();
    const id = await seedPlayer(t, sportId, NAME, {
      slots: { [ownSlot]: "9300001" }, teamYears: [{ teamId: marsh, fromYear: L - 2, toYear: L - 1 }],
    });
    const w = world();
    w[own].roster = [filler, stray];
    w[other].roster = [filler, stray];
    install(w);
    await night(t);
    expect((await named(t, NAME)).map((p) => [p._id, p.teamYears])).toEqual([[id, [{ teamId: marsh, fromYear: L - 2, toYear: L }]]]);
    expect(await idsOf(t, id)).toEqual([`${ownSlot}:9300001`, `${otherSlot}:9300001`].sort());
    expect((await state(t))[pass].lastRun?.outcome).toBe("ok");
    const after = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(after);
  });

  test("new in both files the same night: one player with both ids", async () => {
    const { t, marsh } = await seedWorld();
    install(world({ roster: [filler, stray] }, { roster: [filler, stray] }));
    await night(t);
    const [one, ...more] = await named(t, NAME);
    expect(more).toEqual([]);
    expect(one.teamYears).toEqual([thisSeason(marsh)]);
    expect(await idsOf(t, one._id)).toEqual(["espnMcbbAthleteId:9300001", "espnWcbbAthleteId:9300001"]);
    expect((await snapshot(t)).questions).toEqual([]);
  });

  test("a pro's row in the other gender's file adds his season there and no college id; one after he turned pro adds nothing", async () => {
    const { t, sportId, marsh, foxes } = await seedWorld();
    const pro = (name: string, espnNbaAthleteId: string, fromYear: number) =>
      seedPlayer(t, sportId, name, { slots: { espnNbaAthleteId }, teamYears: [{ teamId: foxes, fromYear }] });
    const now = await pro(NAME, "9300001", L);
    const before = await pro("Rowan Pettibone", "9300002", L - 3);
    install(world({}, { roster: [filler, stray, { ...stray, id: "9300002", name: "Rowan Pettibone" }] }));
    await night(t);
    expect((await named(t, NAME)).map((p) => [p._id, p.teamYears])).toEqual([[now, [thisSeason(marsh), { teamId: foxes, fromYear: L }]]]);
    expect((await named(t, "Rowan Pettibone")).map((p) => [p._id, p.teamYears])).toEqual([[before, [{ teamId: foxes, fromYear: L - 3 }]]]);
    expect(await idsOf(t, now)).toEqual(["espnNbaAthleteId:9300001"]);
    expect(await idsOf(t, before)).toEqual(["espnNbaAthleteId:9300002"]);
    expect((await state(t)).wcbbRosters.lastRun?.detail?.counts).toMatchObject({ straySeasons: 1 });
  });

  test("the same id under another name is another person", async () => {
    const { t, sportId, marsh } = await seedWorld();
    await seedPlayer(t, sportId, "Juniper Kestrelby", {
      slots: { espnWcbbAthleteId: "9300001" }, teamYears: [{ teamId: marsh, fromYear: L - 2, toYear: L - 1 }],
    });
    install(world({ roster: [filler, stray] }));
    await night(t);
    const [one, ...more] = await named(t, NAME);
    expect(more).toEqual([]);
    expect(await idsOf(t, one._id)).toEqual(["espnMcbbAthleteId:9300001"]);
  });

  test("a row that can't be the player who holds its id is left out and listed, and makes nobody", async () => {
    const { t, sportId, marsh } = await seedWorld();
    const season = { teamId: marsh, fromYear: L - 2, toYear: L - 1 };
    // Told apart by tonight's other file, by the birth date, and by the years.
    const at = await seedPlayer(t, sportId, NAME, { slots: { espnWcbbAthleteId: "9300001" }, teamYears: [season] });
    const born = await seedPlayer(t, sportId, "Rowan Pettibone", {
      slots: { espnWcbbAthleteId: "9300002" }, birthDate: "2006-03-14", teamYears: [season],
    });
    const old = await seedPlayer(t, sportId, "Amos Thistledown", {
      slots: { espnWcbbAthleteId: "9300003" }, teamYears: [{ teamId: marsh, fromYear: L - 9, toYear: L - 8 }],
    });
    const row = (n: number, name: string, over: Partial<Row> = {}): Row => ({ team: "9000201", id: `930000${n}`, name, ...over });
    install(world(
      { roster: [filler, row(1, NAME, { team: "9000202" }), row(2, "Rowan Pettibone", { dob: "2005-01-02" }), row(3, "Amos Thistledown")] },
      { roster: [filler, stray] },
    ));
    await night(t);
    const players = async (name: string) => (await named(t, name)).map((p) => [p._id, p.teamYears]);
    expect(await players(NAME)).toEqual([[at, [{ ...season, toYear: L }]]]);
    expect(await players("Rowan Pettibone")).toEqual([[born, [season]]]);
    expect(await players("Amos Thistledown")).toEqual([[old, [{ teamId: marsh, fromYear: L - 9, toYear: L - 8 }]]]);
    const { outcome, detail } = (await state(t)).mcbbRosters.lastRun ?? {};
    expect(outcome).toBe("ok");
    expect(detail?.counts).toMatchObject({ leftOutOtherFile: 3 });
    const line = (by: string, name: string, n: number) =>
      `Left out, ${by}: ${name}, 930000${n}; the same id and name is in the women's college file or slot.`;
    expect([...(detail?.failures ?? [])].filter((l) => l.startsWith("Left out")).sort()).toEqual([
      line("birth dates differ", "Rowan Pettibone", 2),
      line("too many seasons", "Amos Thistledown", 3),
      line("two schools in one season", NAME, 1),
    ]);
  });

  test("new in both files at two schools: nothing says which row is real, so neither is written", async () => {
    const { t } = await seedWorld();
    install(world({ roster: [filler, stray] }, { roster: [filler, { ...stray, team: "9000202" }] }));
    await night(t);
    expect(await named(t, NAME)).toEqual([]);
    const s = await state(t);
    for (const pass of ["mcbbRosters", "wcbbRosters"]) {
      expect(s[pass].lastRun?.detail?.counts).toMatchObject({ leftOutOtherFile: 1 });
    }
  });

  test("a row at a school NB has not linked, in the other file, says nothing: the player is made", async () => {
    const { t, marsh } = await seedWorld();
    install(world({ roster: [filler, stray] }, { roster: [filler, { ...stray, team: "9000203" }] }));
    await night(t);
    expect((await named(t, NAME)).map((p) => p.teamYears)).toEqual([[thisSeason(marsh)]]);
  });

  test("a player with an id of each gender is still found by name for a new id of hers", async () => {
    const { t, sportId, marsh } = await seedWorld();
    const id = await seedPlayer(t, sportId, NAME, {
      slots: { espnWcbbAthleteId: "9300001", espnMcbbAthleteId: "9300001" },
      teamYears: [{ teamId: marsh, fromYear: L - 2, toYear: L - 1 }],
    });
    install(world({}, { roster: [filler, { ...stray, id: "9300009" }] }));
    await night(t);
    expect((await named(t, NAME)).map((p) => p._id)).toEqual([id]);
    expect(await idsOf(t, id)).toContain("espnWcbbAthleteId:9300009");
  });
});

describe("collegeBasketballSync: the sweep", () => {
  /** One question per source key, each settled: another player has since been given the id it asks about. */
  async function plantSettled(t: T, sportId: Id<"selectorOptions">) {
    const keys: Array<[SyncSource, PlayerSourceSlot, string]> = [
      ["hooprCollege", "espnMcbbAthleteId", "9300801"],
      ["wehoopCollege", "espnWcbbAthleteId", "9400801"],
      ["espnCollegeBasketball", "espnMcbbCoachId", "9100801"],
    ];
    for (const [syncSource, slot, value] of keys) {
      const asked = await seedPlayer(t, sportId, `Asked ${syncSource}`);
      await seedPlayer(t, sportId, `Holder ${syncSource}`, { slots: { [slot]: value } });
      await t.run(async (ctx) => {
        await upsertSuggestion(ctx, {
          kind: "playerIdentity", targetId: asked, season: L, syncSource, reason: "nameTie",
          sourceId: { slot, value }, mlbName: `Asked ${syncSource}`, otherPlayerIds: [],
        });
      });
    }
  }
  const openSources = async (t: T) => (await snapshot(t)).questions.map((q) => q.syncSource).sort();

  test("a night clears the settled questions of all three source keys", async () => {
    const { t, sportId } = await seedWorld();
    await plantSettled(t, sportId);
    install(world());
    await night(t);
    expect(await openSources(t)).toEqual([]);
  });

  test("a dry run clears no settled question", async () => {
    const { t, sportId } = await seedWorld();
    await plantSettled(t, sportId);
    install(world());
    await night(t, { dryRun: true });
    expect(await openSources(t)).toEqual(["espnCollegeBasketball", "hooprCollege", "wehoopCollege"]);
  });
});

describe("collegeBasketballSync: the next pro night", () => {
  test("a drafted player is found by his id, whatever the college night made", async () => {
    vi.stubEnv("BASKETBALL_SYNC_ENABLED", "true");
    basketballSyncIo.now = () => NOW;
    const { t, marsh, foxes } = await seedWorld();
    const w = world({ roster: [{ team: "9000201", id: "9300001", name: NAME }] });
    install(w);
    await night(t);
    const [made] = await named(t, NAME);
    w.nba = [{ team: "9000101", id: "9300001", name: NAME, dob: "2006-03-14" }];
    await new Promise((resolve) => setTimeout(resolve, 5));
    await t.action(internal.basketballSync.runNow, {});
    await settle(t);
    const [player, ...more] = await named(t, NAME);
    expect(more).toEqual([]);
    expect(player._id).toBe(made._id);
    expect(player.teamYears).toEqual(
      expect.arrayContaining([thisSeason(marsh), { teamId: foxes, fromYear: L - 1, toYear: L - 1 }]),
    );
    expect(await idsOf(t, player._id)).toEqual(["espnMcbbAthleteId:9300001", "espnNbaAthleteId:9300001"]);
    expect((await snapshot(t)).questions).toEqual([]);
  });
});

describe("collegeBasketballSync: the safety stop", () => {
  test("a night over the create threshold writes nothing; override lets it through", { timeout: 60_000 }, async () => {
    const { t } = await seedWorld();
    const letters = "abcdefghijklmnopqrstuvwxyz";
    const word = (n: number) => letters[n % 26] + letters[Math.floor(n / 26) % 26] + letters[Math.floor(n / 676) % 26];
    const limit = DEFAULT_SAFETY_THRESHOLDS.playersCreated;
    try {
      (DEFAULT_SAFETY_THRESHOLDS as { playersCreated: number }).playersCreated = 3;
      install(
        world({
          roster: Array.from({ length: 5 }, (_, i) => ({ team: "9000201", id: String(9310000 + i), name: `Person ${word(i)}` })),
        }),
      );
      const before = await snapshot(t);
      await night(t);
      expect(await snapshot(t)).toEqual(before);
      const s = await state(t);
      expect(s.mcbbRosters.lastRun?.outcome).toBe("failed");
      expect(s.mcbbRosters.leaseHeldUntil).toBeUndefined();
      expect(await storedFiles(t)).toHaveLength(0);
      await night(t, { override: true });
      expect((await snapshot(t)).players).toHaveLength(6);
    } finally {
      (DEFAULT_SAFETY_THRESHOLDS as { playersCreated: number }).playersCreated = limit;
    }
  });
});

// ---------------------------------------------------------------------------
// NEO-817: a head coach whose ESPN id changed takes the newest id. The rule is
// the coach path's; the college rosters hold many ids per person and never
// swap. The season is `{L-1, L}`, so only a stint covering both years counts.
// ---------------------------------------------------------------------------

describe("collegeBasketballSync: the newest coach id (NEO-817)", () => {
  const OLD = "9100050";
  const NEW = "9100051";
  const COACH = "Thessaly Brindlemoor";
  const answer = (id: string = NEW) => [{ id, first: "Thessaly", last: "Brindlemoor" }];
  const coachWorld = (coaches: Array<{ id: string; first: string; last: string }> = answer()) =>
    world({ window: IN_SEASON, coaches: { "9000201": coaches } });
  const managerOn = (teamId: Id<"teams">, fromYear: number, toYear: number): Stint => ({ teamId, fromYear, toYear, role: "manager" });
  const identities = async (t: T) => (await snapshot(t)).questions.filter((q) => q.kind === "playerIdentity");
  const getPlayer = (t: T, id: Id<"players">) => t.run((ctx) => ctx.db.get(id));
  const setYears = (t: T, id: Id<"players">, teamYears: Stint[]) => t.run((ctx) => ctx.db.patch(id, { teamYears }));
  const swaps = async (t: T) => {
    const detail = (await state(t)).mcbbCoaches.lastRun?.detail;
    return { apply: detail?.counts.idsSwapped ?? 0, plan: detail?.planCounts?.idsSwapped ?? 0 };
  };
  async function seedCoach(teamYears: (w: Awaited<ReturnType<typeof seedWorld>>) => Stint[]) {
    const w = await seedWorld();
    const id = await seedPlayer(w.t, w.sportId, COACH, { slots: { espnMcbbCoachId: OLD }, teamYears: teamYears(w) });
    await w.t.run((ctx) => ctx.db.patch(id, { birthYear: 1972, aliases: ["Thess Brindlemoor"] }));
    return { ...w, id };
  }

  test("takes the new id; the question is gone after one night; nothing else on her changes", async () => {
    // Her stint ended in 2023: the rule does not apply and the question is raised, as before.
    const { t, id, marsh } = await seedCoach((w) => [managerOn(w.marsh, 2022, 2023)]);
    install(coachWorld());
    await night(t);
    const open = (await identities(t)).filter((q) => q.targetId === id);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ syncSource: "espnCollegeBasketball", sourceId: { slot: "espnMcbbCoachId", value: NEW } });
    expect(await idsOf(t, id)).toEqual([`espnMcbbCoachId:${OLD}`]);

    // She now has the head-coach stint covering both years of the season: the question is still open.
    await setYears(t, id, [managerOn(marsh, 2022, 2023), managerOn(marsh, L - 1, L)]);
    const before = (await getPlayer(t, id))!;
    const count = (await snapshot(t)).players.length;
    install(coachWorld());
    await night(t);

    expect(await idsOf(t, id)).toEqual([`espnMcbbCoachId:${NEW}`]);
    expect(await holderOf(t, "espnMcbbCoachId", OLD)).toBeNull();
    expect(await identities(t)).toEqual([]);
    const { lastUpdated: _a, ...was } = before;
    const { lastUpdated: _b, ...now } = (await getPlayer(t, id))!;
    expect(now).toEqual(was);
    expect((await snapshot(t)).players.length).toBe(count);
    expect(await swaps(t)).toEqual({ apply: 1, plan: 1 });
    expect((await state(t)).mcbbCoaches.lastRun?.counts.cleared).toBe(1);
  });

  test("a second night writes nothing; a dry run writes nothing and counts the swap it would make", async () => {
    const { t } = await seedCoach((w) => [managerOn(w.marsh, L - 1, L)]);
    install(coachWorld());
    const first = await snapshot(t);
    await night(t, { dryRun: true });
    expect(await snapshot(t)).toEqual(first);
    expect((await swaps(t)).apply).toBe(1);
    await night(t);
    const after = await snapshot(t);
    install(coachWorld());
    await night(t);
    expect(await snapshot(t)).toEqual(after);
    expect(await swaps(t)).toEqual({ apply: 0, plan: 0 });
  });

  test("the loader's age rule reads the season's first year (L-1): too young there is not swapped onto", async () => {
    // A birth year L-15 is 14 years before L-1 (the loader drops him) and 15 before L (which would allow him).
    const { t, id } = await seedCoach((w) => [managerOn(w.marsh, L - 1, L)]);
    await t.run((ctx) => ctx.db.patch(id, { birthYear: L - 15 }));
    install(coachWorld());
    await night(t);
    expect(await idsOf(t, id)).toEqual([`espnMcbbCoachId:${OLD}`]);
    expect(await swaps(t)).toEqual({ apply: 0, plan: 0 });
    // One year older and he swaps.
    await t.run((ctx) => ctx.db.patch(id, { birthYear: L - 16 }));
    install(coachWorld());
    await night(t);
    expect(await idsOf(t, id)).toEqual([`espnMcbbCoachId:${NEW}`]);
  });

  test("the women's slot swaps the same way", async () => {
    const w = await seedWorld();
    const id = await seedPlayer(w.t, w.sportId, COACH, {
      slots: { espnWcbbCoachId: OLD },
      teamYears: [managerOn(w.marsh, L - 1, L)],
    });
    install(world({}, { window: IN_SEASON, coaches: { "9000201": answer() } }));
    await night(w.t);
    expect(await idsOf(w.t, id)).toEqual([`espnWcbbCoachId:${NEW}`]);
  });

  type Case = {
    title: string;
    years: (w: Awaited<ReturnType<typeof seedWorld>>) => Stint[];
    extra?: (w: Awaited<ReturnType<typeof seedWorld>>) => Promise<unknown>;
  };
  const cases: Case[] = [
    { title: "his manager stint is on another school", years: (w) => [managerOn(w.quarry, L - 1, L)] },
    { title: "his manager stint ended the year before (it would extend, not cover)", years: (w) => [managerOn(w.marsh, L - 2, L - 1)] },
    { title: "his stint only starts in the season's ending year (it would extend back, not cover)", years: (w) => [managerOn(w.marsh, L, L)] },
    { title: "his stint on this school is a playing stint", years: (w) => [{ teamId: w.marsh, fromYear: L - 1, toYear: L }] },
    {
      title: "another player of his name exists",
      years: (w) => [managerOn(w.marsh, L - 1, L)],
      extra: (w) => seedPlayer(w.t, w.sportId, COACH, { birthDate: "1980-01-01" }),
    },
  ];
  test.each(cases)("asks as before: $title", async ({ years, extra }) => {
    const w = await seedCoach(years);
    if (extra) await extra(w);
    install(coachWorld());
    await night(w.t);
    expect(await idsOf(w.t, w.id)).toEqual([`espnMcbbCoachId:${OLD}`]);
    expect((await holderOf(w.t, "espnMcbbCoachId", NEW))?._id).not.toBe(w.id);
    expect(await swaps(w.t)).toEqual({ apply: 0, plan: 0 });
  });

  test("a call with no list never swaps; the same call with the school's list does", async () => {
    const { t, id, marsh } = await seedCoach((w) => [managerOn(w.marsh, L - 1, L)]);
    const call = (fetchedIds?: string[]) =>
      t.mutation(internal.collegeBasketballSyncWrites.applyCoaches, {
        plan: false,
        league: "mcbb",
        season: L,
        teamId: marsh,
        teamCode: "9000201",
        loadStartedAt: Date.now(),
        entries: [{ coachId: NEW, name: COACH }],
        ...(fetchedIds !== undefined ? { fetchedIds } : {}),
      });
    expect((await call()).counts.idsSwapped).toBeUndefined();
    expect(await idsOf(t, id)).toEqual([`espnMcbbCoachId:${OLD}`]);
    expect((await call([NEW])).counts.idsSwapped).toBe(1);
    expect(await idsOf(t, id)).toEqual([`espnMcbbCoachId:${NEW}`]);
  });
});
