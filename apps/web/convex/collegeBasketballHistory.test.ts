/**
 * NEO-835 (U7) - the one-time college basketball history end to end on
 * convex-test, with sportsdataverse's files answered by a stubbed `fetch`
 * (nothing reaches the network). Every person, school and id is invented
 * (ids >= 9000000) but Hartford's public ESPN id, which the Division I cutoff
 * is keyed on.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { basketballSyncIo } from "./basketballSync";
import { collegeHistoryIo } from "./collegeBasketballHistoryRun";
import { PROS_LEGS, PROS_PAGE } from "./collegeBasketballHistoryWrites";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import type { PlayerSourceSlot } from "./lib/sourceSlots";
import { normalizePlayerName } from "./players";
import schema from "./schema";
import { normalizeTeamName } from "./teams";

/** Runs inside the named mutation, after it: how a test stops a run at an exact point. A throw undoes the mutation. */
const hooks = vi.hoisted(() => ({
  after: {} as Record<string, ((ctx: unknown, args: Record<string, unknown>) => Promise<void>) | undefined>,
}));
const hooked = vi.hoisted(() => (real: Record<string, unknown>, name: string) =>
  Object.assign(() => undefined, real[name], {
    _handler: async (ctx: unknown, args: Record<string, unknown>) => {
      const out = await (real[name] as { _handler: (c: unknown, a: unknown) => Promise<unknown> })._handler(ctx, args);
      await hooks.after[name]?.(ctx, args);
      return out;
    },
  }),
);
vi.mock("./collegeBasketballHistoryWrites", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, recordSeasons: hooked(real, "recordSeasons"), applyPeople: hooked(real, "applyPeople"), closeRun: hooked(real, "closeRun") };
});
/** The type of each file the history stored. As Convex, and not convex-test, does, one without a type is refused. */
const storedTypes = vi.hoisted(() => [] as string[]);
vi.mock("./collegeBasketballHistoryRun", async (importOriginal) => {
  const real = await importOriginal<typeof import("./collegeBasketballHistoryRun")>();
  type Ctx = { storage: { store: (file: Blob) => Promise<string> } };
  const { _handler } = real.step as unknown as { _handler: (ctx: Ctx, args: unknown) => Promise<unknown> };
  const store = (ctx: Ctx) => async (file: Blob) => {
    storedTypes.push(file.type);
    if (!file.type) throw new Error("Bad header for content-type: invalid HTTP header");
    return ctx.storage.store(file);
  };
  return {
    ...real,
    step: Object.assign(() => undefined, real.step, {
      _handler: (ctx: Ctx, args: unknown) => _handler({ ...ctx, storage: { ...ctx.storage, store: store(ctx) } }, args),
    }),
  };
});
/** Whose ids were read, one entry a read. */
const idReads = vi.hoisted(() => [] as string[]);
vi.mock("./lib/playerSourceIds", async (importOriginal) => {
  const real = await importOriginal<typeof import("./lib/playerSourceIds")>();
  return {
    ...real,
    sourceIdsOfPlayer: (...args: Parameters<typeof real.sourceIdsOfPlayer>) => {
      idReads.push(args[1]);
      return real.sourceIdsOfPlayer(...args);
    },
  };
});
vi.mock("./collegeBasketballStagedBlob", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, recordStagedBlob: hooked(real, "recordStagedBlob") };
});

const modules = (
  import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
type Stint = NonNullable<Doc<"players">["teamYears"]>[number];

/** The newest roster file is 2027's. */
const NOW = Date.UTC(2026, 11, 14, 12, 0);

const headerOf = (file: string) =>
  fs.readFileSync(path.join(__dirname, "lib", "basketballSync", "__fixtures__", file), "utf8").split("\n")[0].trim().split(",");
const GAMES_HEADER = headerOf("wcbb_game_rosters_2024.csv");
const CORE_HEADER = headerOf("mcbb_player_core_2005.csv");

type GameRow = { team: string; id: string; name: string; jersey?: string };
type CoreRow = { id: string; dob?: string; city?: string };
/** A season's rows, or the HTTP status its file is refused with. */
type Files = { games: Record<number, GameRow[] | number>; core?: Record<number, CoreRow[]> };
/** `games` and `core` are the men's, or `league`'s; `other` is the other gender's, a filler person where it says nothing. */
type World = Files & { league?: "mcbb" | "wcbb"; other?: Files };

const csv = (header: string[], rows: Array<Record<string, string>>) =>
  [header.join(","), ...rows.map((r) => header.map((c) => r[c] ?? "").join(","))].join("\n") + "\n";

function install(w: World) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method = init?.method ?? "GET";
      const file = url.pathname.split("/").pop() as string;
      const label = Number(/_(\d{4})\.csv$/.exec(file)?.[1]);
      if (method === "HEAD") return new Response(null, { status: label === 2027 ? 200 : 404 });
      const isOther = url.pathname.includes("/espn_womens_") !== (w.league === "wcbb");
      const files = isOther ? (w.other ?? { games: {} }) : w;
      calls.push(isOther ? `other ${file}` : file);
      if (file.startsWith("game_rosters_")) {
        const rows = files.games[label] ?? (isOther ? [{ team: "9000299", id: "9388889", name: "Other Filler" }] : 404);
        if (typeof rows === "number") return new Response("nope", { status: rows });
        return new Response(
          csv(
            GAMES_HEADER,
            rows.map((r) => ({
              season: String(label),
              team_id: r.team,
              athlete_id: r.id,
              athlete_display_name: r.name,
              athlete_jersey: r.jersey ?? "",
            })),
          ),
        );
      }
      const core = [{ id: "9388888" }, ...(files.core?.[label] ?? [])] as CoreRow[];
      return new Response(
        csv(
          CORE_HEADER,
          core.map((r) => ({
            season: String(label),
            athlete_id: r.id,
            date_of_birth: r.dob ? `${r.dob}T07:00Z` : "",
            birth_city: r.city ?? "",
          })),
        ),
      );
    }),
  );
  return calls;
}

beforeEach(() => {
  vi.stubEnv("ALLOW_BULK_LOAD", "true");
  vi.stubEnv("TESTING_RESET_SECRET", "test");
  vi.stubEnv("COLLEGE_BASKETBALL_SYNC_ENABLED", "");
  basketballSyncIo.now = () => NOW;
});
const stepBudgetMs = collegeHistoryIo.stepBudgetMs;
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  hooks.after = {};
  basketballSyncIo.now = () => Date.now();
  collegeHistoryIo.stepBudgetMs = stepBudgetMs;
});

// ---------------------------------------------------------------------------

async function seedWorld() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const sport = (value: string) =>
      ctx.db.insert("selectorOptions", { level: "sport", value, platformData: {}, children: [], lastUpdated: 1 });
    const sportId = await sport("Basketball");
    const inLeague = (name: string, level: "college" | "major") =>
      ctx.db.insert("leagues", { name, nameNormalized: name.toLowerCase(), sportId, level, lastUpdated: 1 });
    const college = await inLeague("Invented Conference", "college");
    const major = await inLeague("Invented Pros", "major");
    const team = (name: string, leagueId: Id<"leagues">, externalIds?: Doc<"teams">["externalIds"]) =>
      ctx.db.insert("teams", { name, nameNormalized: normalizeTeamName(name), sportId, leagueId, externalIds, lastUpdated: 1 });
    return {
      sportId,
      otherSport: await sport("Baseball"),
      marsh: await team("Marsh State Herons", college, { espnCollegeBasketballTeamId: "9000201" }),
      quarry: await team("Quarry Tech Lanterns", college, { espnCollegeBasketballTeamId: "9000202" }),
      hartford: await team("Hartford Hawks", college, { espnCollegeBasketballTeamId: "42" }),
      tidewater: await team("Tidewater Union Gulls", college),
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
  extra: { slots?: Array<[PlayerSourceSlot, string]>; birthDate?: string; teamYears?: Stint[] } = {},
) {
  return t.run(async (ctx) => {
    const { slots = [], ...rest } = extra;
    const id = await ctx.db.insert("players", { name, nameNormalized: normalizePlayerName(name), sportId, ...rest, lastUpdated: 1 });
    for (const [slot, value] of slots) await linkPlayerSourceId(ctx, id, slot, value);
    return id;
  });
}

async function settle(t: T) {
  for (let i = 0; i < 400; i++) {
    await drainScheduled(t);
    const jobs = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    if (!jobs.some((s) => s.state.kind === "pending" || s.state.kind === "inProgress")) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("The history chain did not finish.");
}

type Opts = { league?: "mcbb" | "wcbb"; dryRun?: boolean; fromSeason?: number; toSeason?: number };
async function run(t: T, { league = "mcbb", fromSeason = 2004, toSeason = 2005, dryRun }: Opts = {}) {
  const started = await t.action(internal.collegeBasketballHistory.start, {
    confirm: "BULK_LOAD", league, fromSeason, toSeason, ...(dryRun === undefined ? {} : { dryRun }),
  });
  await settle(t);
  return started;
}

const record = async (t: T, league: "mcbb" | "wcbb" = "mcbb") => {
  const r = await t.query(internal.collegeBasketballHistory.readHistory, { league });
  return { ...r, counts: r?.lastRun?.detail?.counts ?? {}, lines: r?.lastRun?.detail?.failures ?? [] };
};
const storedFiles = (t: T) => t.run(async (ctx) => ctx.db.system.query("_storage").collect());
const snapshot = (t: T) =>
  t.run(async (ctx) => ({
    players: await ctx.db.query("players").collect(),
    sourceIds: await ctx.db.query("playerSourceIds").collect(),
    questions: await ctx.db.query("mlbSyncSuggestions").collect(),
    teams: await ctx.db.query("teams").collect(),
  }));
const named = async (t: T, name: string) => (await snapshot(t)).players.filter((p) => p.name === name);
const idsOf = async (t: T, id: Id<"players">) =>
  (await snapshot(t)).sourceIds.filter((r) => r.playerId === id).map((r) => `${r.slot}:${r.value}`).sort();
/** The dead or rival run's lease, as if taken two hours ago (`live: false`) or just now. */
const leaseTo = async (ctx: MutationCtx, live: boolean) => {
  const row = await ctx.db.query("basketballSyncState").withIndex("by_pass", (q) => q.eq("pass", "mcbbRosters")).first();
  if (row) await ctx.db.patch(row._id, { lease: { runId: "other", expiresAt: live ? Date.now() + 60_000 : 1 } });
};

const NAME = "Dexter Quillfeather";
const [MARSH, QUARRY, TIDEWATER, HARTFORD] = ["9000201", "9000202", "9000203", "42"];
const at = (teamId: Id<"teams">, fromYear: number, toYear: number): Stint => ({ teamId, fromYear, toYear });

describe("start", () => {
  test("refuses unarmed, unconfirmed and out of range, before any fetch or write", async () => {
    const { t } = await seedWorld();
    const calls = install({ games: {} });
    const start = (args: Record<string, unknown>) =>
      t.action(internal.collegeBasketballHistory.start, {
        confirm: "BULK_LOAD", league: "mcbb", fromSeason: 2003, toSeason: 2005, ...args,
      } as never);
    await expect(start({ confirm: "yes", dryRun: true })).rejects.toThrow('confirm: "BULK_LOAD"');
    await expect(start({ fromSeason: 2002 })).rejects.toThrow("at least 2003");
    await expect(start({ league: "wcbb" })).rejects.toThrow("at least 2004");
    await expect(start({ fromSeason: 2006 })).rejects.toThrow("in order");
    await expect(start({ toSeason: 2028 })).rejects.toThrow("at most 2027");
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(start({})).rejects.toThrow('confirmProd: "COLLEGE_BASKETBALL_HISTORY_PROD"');
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    await expect(start({ confirmProd: "COLLEGE_BASKETBALL_HISTORY_PROD" })).rejects.toThrow("not armed");
    expect(calls).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("basketballSyncState").collect())).toEqual([]);
  });

  test("the night and the history refuse each other, and men's refuses women's", async () => {
    const { t } = await seedWorld();
    const calls = install({ games: {} });
    await t.mutation(internal.collegeBasketballSyncWrites.takeLease, { runId: "other", now: Date.now() });
    const refused = { started: false, reason: "Another college basketball sync run holds the lease." };
    expect(await run(t)).toEqual(refused);
    expect(await run(t, { league: "wcbb", dryRun: true })).toEqual(refused);
    expect(await t.action(internal.collegeBasketballSync.runNow, { dryRun: true })).toEqual(refused);
    expect(calls).toEqual([]);
    expect(await record(t)).toMatchObject({ counts: {} });
  });

  test("the arm taken away in the middle stops the run before its next write", async () => {
    const { t } = await seedWorld();
    install({ games: { 2004: [{ team: MARSH, id: "9300001", name: NAME }] } });
    hooks.after.recordSeasons = async () => void vi.stubEnv("ALLOW_BULK_LOAD", "");
    await run(t, { toSeason: 2004 });
    expect(await named(t, NAME)).toEqual([]);
    const r = await record(t);
    expect(r.lastRun).toMatchObject({ outcome: "failed", error: expect.stringContaining("not armed") });
    expect(r.leaseHeldUntil).toBeUndefined();
  });
});

describe("a whole load", () => {
  const world = (): World => ({
    games: {
      2004: [
        { team: MARSH, id: "9300001", name: NAME },
        { team: MARSH, id: "9300002", name: "Rowan Pettibone" },
        { team: TIDEWATER, id: "9300003", name: "Unlinked Person" },
        { team: TIDEWATER, id: "9300004", name: "Half Linked" },
      ],
      2005: [
        // ESPN gave him a new number.
        { team: MARSH, id: "9300011", name: NAME },
        { team: QUARRY, id: "9300002", name: "Rowan Pettibone" },
        { team: QUARRY, id: "9300004", name: "Half Linked" },
      ],
    },
    core: { 2004: [{ id: "9300001", dob: "1984-03-14" }] },
  });

  test("creates each person once with his whole career; a dry run says the same and writes nothing; a rerun writes nothing", async () => {
    const { t, marsh, quarry } = await seedWorld();
    install(world());
    const empty = await snapshot(t);
    vi.stubEnv("ALLOW_BULK_LOAD", "");
    expect(await run(t, { dryRun: true })).toMatchObject({ started: true, resumed: false });
    expect(await snapshot(t)).toEqual(empty);
    const dry = await record(t);
    expect(dry.history).toMatchObject({ dryRun: true, done: true, cursor: 2005, waitingTotal: 1 });

    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    await run(t);
    const [dexter, ...more] = await named(t, NAME);
    expect(more).toEqual([]);
    expect(dexter).toMatchObject({ birthDate: "1984-03-14", birthYear: 1984, teamYears: [at(marsh, 2003, 2005)] });
    expect(await idsOf(t, dexter._id)).toEqual(["espnMcbbAthleteId:9300001", "espnMcbbAthleteId:9300011"]);
    expect((await named(t, "Rowan Pettibone"))[0].teamYears).toEqual([at(marsh, 2003, 2004), at(quarry, 2004, 2005)]);
    // Only the linked school's season, and nobody for a person with none.
    expect((await named(t, "Half Linked"))[0].teamYears).toEqual([at(quarry, 2004, 2005)]);
    expect(await named(t, "Unlinked Person")).toEqual([]);

    const real = await record(t);
    expect(real.counts).toEqual(dry.counts);
    expect(real.lines).toEqual(dry.lines);
    expect(real.lastRun).toMatchObject({
      outcome: "ok", season: 2005, sourceSeason: 2005, counts: { created: 3, raised: 0 }, detail: { dryRun: false },
    });
    expect(real.counts).toMatchObject({
      people: 3, idsFolded: 1, peopleDone: 3, peopleToDo: 3, playersCreated: 3, collegeIdsLinked: 4, stintsAdded: 4,
      schoolsNotLinked: 1, skippedPlayerSeasons: 2, fetched: 4,
    });
    expect(real.history?.waiting).toEqual([
      { espnTeamId: TIDEWATER, team: `ESPN college team ${TIDEWATER}, 2 game rows`, firstSeason: 2004, lastSeason: 2004, rows: 2 },
    ]);
    expect(real.leaseHeldUntil).toBeUndefined();
    expect(await storedFiles(t)).toEqual([]);

    const after = await snapshot(t);
    expect(after.questions).toEqual([]);
    await run(t);
    expect(await snapshot(t)).toEqual(after);
    const again = await record(t);
    expect(again.lastRun?.counts).toMatchObject({ created: 0, updated: 0, raised: 0 });
    expect(again.counts).toMatchObject({ playersUnchanged: 3 });
    expect(again.counts.playersCreated).toBeUndefined();
  });

  test("a former Division I school counts up to its last season there", async () => {
    const { t, hartford } = await seedWorld();
    const stayed = { team: HARTFORD, id: "9300001", name: NAME };
    install({ games: { 2023: [stayed], 2024: [stayed, { team: HARTFORD, id: "9300002", name: "Rowan Pettibone" }] } });
    await run(t, { fromSeason: 2023, toSeason: 2024 });
    expect((await named(t, NAME))[0].teamYears).toEqual([at(hartford, 2022, 2023)]);
    expect(await named(t, "Rowan Pettibone")).toEqual([]);
    const r = await record(t);
    expect(r.counts).toMatchObject({ seasonsAfterLeavingD1: 2, schoolsNotLinked: 0 });
    expect(r.lines).toEqual(["Left Division I after 2023: school 42, seasons 2024-2024 skipped, 2 player-seasons"]);
  });

  test("the women's load has its own slot and pros: a woman is never an NBA player of her name", async () => {
    const { t, sportId, marsh, foxes, wrens } = await seedWorld();
    const man = await seedPlayer(t, sportId, NAME, { slots: [["espnNbaAthleteId", "9300009"]], teamYears: [at(foxes, 2004, 2006)] });
    const woman = await seedPlayer(t, sportId, "Juniper Kestrelby", {
      slots: [["espnWnbaAthleteId", "9300002"]], teamYears: [at(wrens, 2004, 2006)],
    });
    install({
      league: "wcbb",
      games: { 2004: [{ team: MARSH, id: "9300001", name: NAME }, { team: MARSH, id: "9300002", name: "Juniper Kestrelby" }] },
    });
    await run(t, { league: "wcbb", toSeason: 2004 });
    const other = (await named(t, NAME)).filter((p) => p._id !== man);
    expect(other.map((p) => p.teamYears)).toEqual([[at(marsh, 2003, 2004)]]);
    expect(await idsOf(t, other[0]._id)).toEqual(["espnWcbbAthleteId:9300001"]);
    expect((await named(t, "Juniper Kestrelby")).map((p) => [p._id, p.teamYears])).toEqual([
      [woman, [at(marsh, 2003, 2004), at(wrens, 2004, 2006)]],
    ]);
    expect(await record(t)).toMatchObject({ counts: {} });
    expect((await record(t, "wcbb")).counts).toMatchObject({ prosProven: 1, unprovenPros: 0 });
  });
});

describe("players NB holds", () => {
  test("a pro gets his playing years and no college id, whatever proves him; a rerun writes nothing", async () => {
    const { t, sportId, otherSport, marsh, quarry, tidewater, foxes } = await seedWorld();
    const ownId = await seedPlayer(t, sportId, NAME, {
      slots: [["espnNbaAthleteId", "9300001"]],
      teamYears: [at(tidewater, 2001, 2002), at(foxes, 2005, 2009)],
    });
    // Proven by birth date; his college number is not his NBA one.
    const byDate = await seedPlayer(t, sportId, "Rowan Pettibone", {
      slots: [["espnNbaAthleteId", "9300900"]], birthDate: "1984-03-14", teamYears: [at(foxes, 2005, 2009)],
    });
    // An NBA career and no NBA id, in NB under another sport: the college id is the only link he has.
    const noProId = await seedPlayer(t, otherSport, "Amos Thistledown", { birthDate: "1984-05-01", teamYears: [at(foxes, 2005, 2009)] });
    await t.run((ctx) =>
      ctx.db.insert("playerSports", { playerId: noProId, sportId, nameNormalized: normalizePlayerName("Amos Thistledown") }),
    );
    install({
      games: {
        2004: [
          { team: MARSH, id: "9300001", name: NAME },
          { team: MARSH, id: "9300002", name: "Rowan Pettibone" },
          { team: MARSH, id: "9300003", name: "Amos Thistledown" },
        ],
        2005: [{ team: QUARRY, id: "9300002", name: "Rowan Pettibone" }],
        // After his first NBA year: a stray.
        2006: [{ team: MARSH, id: "9300001", name: NAME }],
      },
      core: { 2004: [{ id: "9300002", dob: "1984-03-14" }, { id: "9300003", dob: "1984-05-01" }] },
    });
    const before = await snapshot(t);
    await run(t, { toSeason: 2006 });
    const player = (id: Id<"players">) => t.run((ctx) => ctx.db.get(id));
    expect((await player(ownId))?.teamYears).toEqual([at(tidewater, 2001, 2002), at(marsh, 2003, 2004), at(foxes, 2005, 2009)]);
    expect((await player(byDate))?.teamYears).toEqual([at(marsh, 2003, 2004), at(quarry, 2004, 2005), at(foxes, 2005, 2009)]);
    expect(await idsOf(t, ownId)).toEqual(["espnNbaAthleteId:9300001"]);
    expect(await idsOf(t, byDate)).toEqual(["espnNbaAthleteId:9300900"]);
    expect(await idsOf(t, noProId)).toEqual(["espnMcbbAthleteId:9300003"]);

    const after = await snapshot(t);
    expect(after.players).toHaveLength(before.players.length);
    expect(after.questions).toEqual([]);
    const r = await record(t);
    expect(r.counts).toMatchObject({ prosProven: 3, prosByOwnId: 1, prosByBirthDate: 2, playersLinked: 3, straySeasons: 1, contradictingStints: 1 });
    expect(r.lines).toEqual([
      `Stray college season, not written: ${NAME}, college 9300001, 2006 at ${MARSH}, for ${NAME} (${ownId})`,
      `NB stint at another school: ${NAME} (${ownId}) has unlinked:${tidewater} 2001-2002; the files have 2004 at ${MARSH}`,
    ]);
    await run(t, { toSeason: 2006 });
    expect(await snapshot(t)).toEqual(after);
    expect((await record(t)).counts).toMatchObject({ playersUnchanged: 3 });
  });

  test("a pro past the first page of players is still found: he gets the seasons and nobody is created", async () => {
    const { t, sportId, marsh, foxes } = await seedWorld();
    // One more than `prosPage` reads at a time, so the pro below is alone on the second page.
    await t.run(async (ctx) => {
      for (let i = 0; i < PROS_PAGE + 1; i++) {
        await ctx.db.insert("players", { name: `Filler ${i}`, nameNormalized: `filler ${i}`, sportId, lastUpdated: 1 });
      }
    });
    const pro = await seedPlayer(t, sportId, NAME, { birthDate: "1984-03-14", teamYears: [at(foxes, 2005, 2009)] });
    const before = (await snapshot(t)).players.length;
    install({
      games: { 2004: [{ team: MARSH, id: "9300001", name: NAME }] },
      core: { 2004: [{ id: "9300001", dob: "1984-03-14" }] },
    });
    await run(t, { toSeason: 2004 });
    expect((await t.run((ctx) => ctx.db.get(pro)))?.teamYears).toEqual([at(marsh, 2003, 2004), at(foxes, 2005, 2009)]);
    expect((await snapshot(t)).players).toHaveLength(before);
  });

  test("the search for pros reads nothing of a college player but his own row, and finds a pro by his stint or by his id alone", async () => {
    const { t, sportId, otherSport, marsh, foxes, wrens } = await seedWorld();
    for (let i = 0; i < 30; i++) {
      const name = `College Person ${String.fromCharCode(65 + (i % 26))}${i}`;
      await seedPlayer(t, sportId, name, { slots: [["espnMcbbAthleteId", String(9310000 + i)]], teamYears: [at(marsh, 2003, 2005)] });
    }
    // A coach of a pro team never played for it.
    await seedPlayer(t, sportId, "Only Coached", { teamYears: [{ ...at(foxes, 2005, 2009), role: "manager" }] });
    const inOtherSport = async (name: string, id: string) => {
      const playerId = await seedPlayer(t, otherSport, name, { slots: [["espnNbaAthleteId", id]] });
      await t.run((ctx) => ctx.db.insert("playerSports", { playerId, sportId, nameNormalized: normalizePlayerName(name) }));
      return playerId;
    };
    const pros = {
      stint: await seedPlayer(t, sportId, "Stint Only", { teamYears: [at(foxes, 2005, 2009)] }),
      both: await seedPlayer(t, sportId, "Both Leagues", { slots: [["espnWnbaAthleteId", "9300002"]], teamYears: [at(marsh, 2003, 2005), at(wrens, 2006, 2007)] }),
      id: await seedPlayer(t, sportId, "Id Only", { slots: [["espnNbaAthleteId", "9300001"]], teamYears: [at(marsh, 2003, 2005)] }),
      member: await inOtherSport("Other Sport", "9300003"),
    };
    // Holds a pro id, and is not in basketball.
    await seedPlayer(t, otherSport, "Not Here", { slots: [["espnNbaAthleteId", "9300004"]] });
    idReads.length = 0;
    const found = [];
    for (const leg of PROS_LEGS) {
      const page = await t.query(internal.collegeBasketballHistoryWrites.prosPage, { leg, cursor: null });
      expect(page.isDone).toBe(true);
      found.push(...page.pros);
    }
    const hers = [{ school: MARSH, fromYear: 2003, toYear: 2005 }];
    expect(found).toMatchObject([
      { playerId: pros.stint, league: "nba", firstYear: 2005, athleteIds: [] },
      { playerId: pros.both, league: "wnba", firstYear: 2006, athleteIds: ["9300002"], collegeStints: hers },
      { playerId: pros.id, league: "nba", athleteIds: ["9300001"], collegeStints: hers },
      { playerId: pros.member, league: "nba", athleteIds: ["9300003"] },
    ]);
    expect(idReads.sort()).toEqual(Object.values(pros).sort());
  });

  test("a pro whose every season is a stray gets nothing, not even an id, and nobody is created for him", async () => {
    const { t, sportId, foxes } = await seedWorld();
    await seedPlayer(t, sportId, NAME, { slots: [["espnNbaAthleteId", "9300001"]], teamYears: [at(foxes, 1999, 2001)] });
    install({ games: { 2005: [{ team: MARSH, id: "9300001", name: NAME }] } });
    const before = await snapshot(t);
    await run(t, { fromSeason: 2005 });
    expect(await snapshot(t)).toEqual(before);
    const { counts } = await record(t);
    expect(counts).toMatchObject({ prosWithNoSeason: 1, straySeasons: 1 });
    expect(counts.peopleToDo).toBeUndefined();
  });

  test("a pro's second college id, and one whose last row is after he turned pro, make no second player", async () => {
    const { t, sportId, marsh, foxes } = await seedWorld();
    const [birthDate, rowan] = ["1984-03-14", "Rowan Pettibone"];
    const twoIds = await seedPlayer(t, sportId, NAME, { birthDate, teamYears: [at(marsh, 2002, 2005), at(foxes, 2005, 2009)] });
    const lateRow = await seedPlayer(t, sportId, rowan, { birthDate, teamYears: [at(foxes, 2004, 2009)] });
    install({
      games: {
        2004: [
          { team: MARSH, id: "9300001", name: NAME },
          { team: MARSH, id: "9300009", name: `- ${NAME}` },
          { team: MARSH, id: "9300002", name: rowan },
        ],
        2005: [{ team: MARSH, id: "9300001", name: NAME }, { team: MARSH, id: "9300002", name: rowan }],
      },
      core: { 2004: [{ id: "9300001", dob: birthDate }, { id: "9300002", dob: birthDate }] },
    });
    await run(t);
    expect((await named(t, NAME)).map((p) => p._id)).toEqual([twoIds]);
    // The season that starts in his first pro year is not his.
    expect((await named(t, rowan)).map((p) => [p._id, p.teamYears])).toEqual([
      [lateRow, [at(marsh, 2003, 2004), at(foxes, 2004, 2009)]],
    ]);
    const { counts } = await record(t);
    expect(counts).toMatchObject({ prosProven: 2, spareCollegeIds: 1, straySeasons: 1, unprovenPros: 0 });
    expect(counts.playersCreated).toBeUndefined();
  });

  test("a pro with no proof is left alone and listed, beside the separate player made", async () => {
    const { t, sportId, marsh, foxes } = await seedWorld();
    const pro = await seedPlayer(t, sportId, NAME, { slots: [["espnNbaAthleteId", "9300900"]], teamYears: [at(foxes, 2009, 2012)] });
    const before = await t.run((ctx) => ctx.db.get(pro));
    install({ games: { 2004: [{ team: MARSH, id: "9300001", name: NAME }] } });
    await run(t, { toSeason: 2004 });
    expect(await t.run((ctx) => ctx.db.get(pro))).toEqual(before);
    expect(await idsOf(t, pro)).toEqual(["espnNbaAthleteId:9300900"]);
    expect((await named(t, NAME)).map((p) => p.teamYears)).toEqual([[at(foxes, 2009, 2012)], [at(marsh, 2003, 2004)]]);
    const r = await record(t);
    expect(r.lines).toEqual([`Unproven pro (no proof): ${NAME}, college 9300001, 2004, beside ${NAME} (${pro})`]);
    expect((await snapshot(t)).questions).toEqual([]);
  });

  test("one found by any of his college ids is extended and gets the others; a college stint with no years is dated", async () => {
    const { t, sportId, marsh } = await seedWorld();
    const held = await seedPlayer(t, sportId, "Dex Quillfeather", {
      slots: [["espnMcbbAthleteId", "9300011"]], teamYears: [{ teamId: marsh }],
    });
    install({ games: { 2004: [{ team: MARSH, id: "9300001", name: NAME }], 2005: [{ team: MARSH, id: "9300011", name: NAME }] } });
    await run(t);
    expect(await named(t, NAME)).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(held)))?.teamYears).toEqual([at(marsh, 2003, 2005)]);
    expect(await idsOf(t, held)).toEqual(["espnMcbbAthleteId:9300001", "espnMcbbAthleteId:9300011"]);
    expect((await record(t)).counts).toMatchObject({ playersLinked: 1, stintsExtended: 1, collegeIdsLinked: 1 });
  });

  test("one person whose ids are on two NB players is written to neither, and listed", async () => {
    const { t, sportId } = await seedWorld();
    const a = await seedPlayer(t, sportId, NAME, { slots: [["espnMcbbAthleteId", "9300001"]] });
    const b = await seedPlayer(t, sportId, NAME, { slots: [["espnMcbbAthleteId", "9300011"]] });
    install({ games: { 2004: [{ team: MARSH, id: "9300001", name: NAME }], 2005: [{ team: MARSH, id: "9300011", name: NAME }] } });
    const before = await snapshot(t);
    await run(t);
    expect(await snapshot(t)).toEqual(before);
    const r = await record(t);
    expect(r.counts).toMatchObject({ held: 1 });
    expect(r.lines).toEqual([`Not written: ${NAME}, college 9300001+9300011: his ids are on 2 NB players (${a}, ${b})`]);
  });
});

describe("one person in both genders' files", () => {
  const WOMAN = "Juniper Kestrelby";
  type Load = { men: Files; women: Files };
  /** Both loads, in the order given, over one world; the second sees what the first wrote. */
  async function both(t: T, order: Array<"mcbb" | "wcbb">, { men, women }: Load, toSeason = 2005) {
    for (const league of order) {
      install(league === "mcbb" ? { ...men, league, other: women } : { ...women, league, other: men });
      await run(t, { league, toSeason });
    }
  }
  const ORDERS: Array<["mcbb" | "wcbb", "mcbb" | "wcbb"]> = [["mcbb", "wcbb"], ["wcbb", "mcbb"]];
  const players = async (t: T) =>
    Promise.all((await snapshot(t)).players.map(async (p) => ({
      name: p.name, birthDate: p.birthDate, teamYears: p.teamYears ?? [], ids: await idsOf(t, p._id),
    })));
  const games = (...rows: Array<[label: number, team: string, name?: string, id?: string]>): Files["games"] => {
    const out: Record<number, GameRow[]> = { 2004: [], 2005: [] };
    for (const [label, team, name = WOMAN, id = "9300001"] of rows) (out[label] ??= []).push({ team, id, name });
    return out;
  };

  describe.each(ORDERS)("%s loaded first, then %s", (...order) => {
    test("a woman with a stray men's row is one player with both ids", async () => {
      const { t, marsh } = await seedWorld();
      await both(t, order, {
        men: { games: games([2004, MARSH]) },
        women: { games: games([2004, MARSH], [2005, MARSH]), core: { 2005: [{ id: "9300001", dob: "1985-06-02" }] } },
      });
      expect(await players(t)).toEqual([{
        name: WOMAN, birthDate: "1985-06-02", teamYears: [at(marsh, 2003, 2005)],
        ids: ["espnMcbbAthleteId:9300001", "espnWcbbAthleteId:9300001"],
      }]);
      const after = await snapshot(t);
      const [second] = order.slice(1);
      expect((await record(t, second)).counts).toMatchObject({ inBothFiles: 1, playersLinked: 1, leftOutOtherFile: 0 });
      // Both again: nothing to write, whichever goes first.
      await both(t, order, { men: { games: games([2004, MARSH]) }, women: { games: games([2004, MARSH], [2005, MARSH]) } });
      expect(await snapshot(t)).toEqual(after);
    });

    test("a season only the stray row has is added", async () => {
      const { t, marsh, quarry } = await seedWorld();
      await both(t, order, { men: { games: games([2005, QUARRY]) }, women: { games: games([2004, MARSH]) } });
      expect((await players(t)).map((p) => p.teamYears)).toEqual([[at(marsh, 2003, 2004), at(quarry, 2004, 2005)]]);
    });

    test("a pro whose stray row is in the other gender's file gets the college season, no college id and no double", async () => {
      const { t, sportId, marsh, foxes } = await seedWorld();
      const pro = await seedPlayer(t, sportId, NAME, {
        slots: [["espnNbaAthleteId", "9300001"]], teamYears: [at(foxes, 2005, 2009)],
      });
      await both(t, order, {
        men: { games: games() },
        // The second season starts in his first pro year: not his.
        women: { games: games([2005, MARSH, NAME], [2006, MARSH, NAME]) },
      }, 2006);
      expect((await t.run((ctx) => ctx.db.query("players").collect())).map((p) => [p._id, p.teamYears])).toEqual([
        [pro, [at(marsh, 2004, 2005), at(foxes, 2005, 2009)]],
      ]);
      expect(await idsOf(t, pro)).toEqual(["espnNbaAthleteId:9300001"]);
      expect((await record(t, "wcbb")).counts).toMatchObject({ prosOfOtherGender: 1, straySeasons: 1, inBothFiles: 1 });
    });

    test.each([
      ["no ESPN pro id", [], ["espnMcbbAthleteId:9300001", "espnWcbbAthleteId:9300001"]],
      ["a pro id that is not her college id", [["espnWnbaAthleteId", "9300009"]], ["espnWnbaAthleteId:9300009"]],
    ] as Array<[string, Array<[PlayerSourceSlot, string]>, string[]]>)(
      "a pro with %s, matched by birth date, is the one her stray row is, and a later row adds nothing",
      async (_, slots, ids) => {
        const { t, sportId, marsh, wrens } = await seedWorld();
        const pro = await seedPlayer(t, sportId, WOMAN, { slots, birthDate: "1985-06-02", teamYears: [at(wrens, 2005, 2009)] });
        const women: Files = {
          games: games([2004, MARSH], [2005, MARSH]), core: { 2005: [{ id: "9300001", dob: "1985-06-02" }] },
        };
        const players = async () => (await snapshot(t)).players.map((p) => [p._id, p.teamYears]);
        const hers = [[pro, [at(marsh, 2003, 2005), at(wrens, 2005, 2009)]]];
        await both(t, order, { men: { games: games([2004, MARSH]) }, women });
        expect(await players()).toEqual(hers);
        expect(await idsOf(t, pro)).toEqual(ids);
        const after = await snapshot(t);
        await both(t, order, { men: { games: games([2004, MARSH]) }, women });
        expect(await snapshot(t)).toEqual(after);
        // The season labelled 2006 starts in her first pro year.
        await both(t, order, { men: { games: games([2004, MARSH], [2006, MARSH]) }, women: { ...women, games: { ...women.games, 2006: [] } } }, 2006);
        expect(await players()).toEqual(hers);
        expect((await record(t)).counts).toMatchObject({ prosOfOtherGender: 1, straySeasons: 1 });
      },
    );

    test("one id under two names is two people", async () => {
      const { t, marsh } = await seedWorld();
      await both(t, order, { men: { games: games([2004, MARSH, NAME]) }, women: { games: games([2004, MARSH]) } });
      const found = await players(t);
      expect(found.map((p) => [p.name, p.teamYears, p.ids]).sort()).toEqual([
        [NAME, [at(marsh, 2003, 2004)], ["espnMcbbAthleteId:9300001"]],
        [WOMAN, [at(marsh, 2003, 2004)], ["espnWcbbAthleteId:9300001"]],
      ]);
    });

    test("one name under two ids is two people", async () => {
      const { t } = await seedWorld();
      await both(t, order, {
        men: { games: games([2004, MARSH, WOMAN, "9300002"]) }, women: { games: games([2004, MARSH]) },
      });
      expect((await players(t)).map((p) => p.ids).sort()).toEqual([
        ["espnMcbbAthleteId:9300002"], ["espnWcbbAthleteId:9300001"],
      ]);
    });

    test("a row at another school in one season is left out and listed, and her career is the one written", async () => {
      const { t, marsh } = await seedWorld();
      await both(t, order, { men: { games: games([2004, QUARRY]) }, women: { games: games([2004, MARSH], [2005, MARSH]) } });
      expect(await players(t)).toEqual([
        { name: WOMAN, birthDate: undefined, teamYears: [at(marsh, 2003, 2005)], ids: ["espnWcbbAthleteId:9300001"] },
      ]);
      const r = await record(t, "mcbb");
      expect(r.counts).toMatchObject({ leftOutOtherFile: 1, people: 0 });
      expect(r.lines).toEqual([
        `Left out, two schools in one season: ${WOMAN}, college 9300001, 2004 at ${QUARRY}; the same id and name is in the women's file`,
      ]);
      expect((await record(t, "wcbb")).lines).toEqual([]);
    });

    test("a stray row that can't be the pro who holds its id is left out, and makes nobody", async () => {
      const { t, sportId, quarry, wrens } = await seedWorld();
      const pro = await seedPlayer(t, sportId, WOMAN, {
        slots: [["espnWnbaAthleteId", "9300001"]], teamYears: [at(quarry, 2003, 2005), at(wrens, 2005, 2009)],
      });
      const before = await snapshot(t);
      await both(t, order, { men: { games: games([2004, MARSH]) }, women: { games: games() } });
      expect(await snapshot(t)).toEqual(before);
      expect((await record(t)).lines).toEqual([
        `Left out, two schools in one season: ${WOMAN}, college 9300001, 2004 at ${MARSH}; the same id and name is ${WOMAN} (${pro})`,
      ]);
    });
  });

  test("a player NB holds by the other gender's id, and that gender's file no longer has, is found or told apart by NB's own facts", async () => {
    const { t, sportId, marsh } = await seedWorld();
    const held = await seedPlayer(t, sportId, WOMAN, {
      slots: [["espnWcbbAthleteId", "9300001"]], teamYears: [at(marsh, 2003, 2004)],
    });
    const apart = await seedPlayer(t, sportId, NAME, {
      slots: [["espnWcbbAthleteId", "9300002"]], teamYears: [at(marsh, 2004, 2005)],
    });
    install({ games: games([2005, MARSH], [2005, QUARRY, NAME, "9300002"]) });
    await run(t);
    expect((await t.run((ctx) => ctx.db.get(held)))?.teamYears).toEqual([at(marsh, 2003, 2005)]);
    expect((await t.run((ctx) => ctx.db.get(apart)))?.teamYears).toEqual([at(marsh, 2004, 2005)]);
    expect((await snapshot(t)).players).toHaveLength(2);
    expect((await record(t)).lines).toEqual([
      `Not written: ${NAME}, college 9300002: his id is on NB player ${apart} from the other gender's file, and two schools in one season`,
    ]);
  });

  test("a person whose ids are on two NB players from the other gender's file is written to neither, and listed", async () => {
    const { t, sportId, marsh } = await seedWorld();
    const seed = (id: string) =>
      seedPlayer(t, sportId, WOMAN, { slots: [["espnWcbbAthleteId", id]], teamYears: [at(marsh, 2003, 2004)] });
    const [a, b] = [await seed("9300001"), await seed("9300011")];
    const before = await snapshot(t);
    // One person in the men's file: a new id the next season, at the same school.
    install({ games: games([2004, MARSH], [2005, MARSH, WOMAN, "9300011"]) });
    await run(t);
    expect(await snapshot(t)).toEqual(before);
    expect((await record(t)).lines).toEqual([
      `Not written: ${WOMAN}, college 9300001+9300011: his ids are on 2 NB players (${a}, ${b})`,
    ]);
  });
});

describe("a rerun over what the first run wrote", () => {
  test("matches the same pros and writes nothing", async () => {
    const { t, sportId, marsh, foxes, wrens } = await seedWorld();
    const [rowan, amos, juniper] = ["Rowan Pettibone", "Amos Thistledown", "Juniper Kestrelby"];
    const [cyrus, odessa] = ["Cyrus Fennimore Jr.", "Odessa Larkspur"];
    // By his first pro year, with a gap in his seasons that another id of his name fills.
    const gap = await seedPlayer(t, sportId, NAME, { slots: [["espnNbaAthleteId", "9300900"]], teamYears: [at(foxes, 2008, 2012)] });
    const twoIds = await seedPlayer(t, sportId, rowan, {
      slots: [["espnNbaAthleteId", "9300901"]], birthDate: "1984-03-14", teamYears: [at(marsh, 2002, 2005), at(foxes, 2005, 2009)],
    });
    const byFirstYear = await seedPlayer(t, sportId, amos, {
      slots: [["espnNbaAthleteId", "9300902"]], teamYears: [at(foxes, 2006, 2009)],
    });
    // Each has an unproven second id whose one season is inside the years the first run writes.
    const man = await seedPlayer(t, sportId, cyrus, { slots: [["espnNbaAthleteId", "9300903"]], teamYears: [at(foxes, 2006, 2009)] });
    const woman = await seedPlayer(t, sportId, odessa, { slots: [["espnWnbaAthleteId", "9300904"]], teamYears: [at(wrens, 2006, 2009)] });
    const row = (n: number, name: string): GameRow => ({ team: MARSH, id: `930000${n}`, name });
    const men: Files = {
      games: {
        2004: [
          row(7, cyrus),
          { team: MARSH, id: "9300003", name: rowan },
          { team: MARSH, id: "9300004", name: `- ${rowan}` },
          { team: MARSH, id: "9300006", name: juniper },
        ],
        2005: [
          row(7, cyrus),
          row(8, "Jr Cyrus Fennimore"),
          { team: MARSH, id: "9300001", name: NAME },
          { team: MARSH, id: "9300003", name: rowan },
          { team: QUARRY, id: "9300005", name: amos },
        ],
        2006: [row(7, cyrus), { team: MARSH, id: "9300002", name: NAME }, { team: QUARRY, id: "9300005", name: amos }],
        2007: [{ team: MARSH, id: "9300001", name: NAME }],
        2008: [{ team: MARSH, id: "9300001", name: NAME }],
      },
      core: { 2004: [{ id: "9300003", dob: "1984-03-14" }] },
    };
    const women: Files = {
      games: {
        2004: [row(6, juniper), row(9, odessa)],
        2005: [row(6, juniper), row(9, odessa), { team: MARSH, id: "9300010", name: `- ${odessa}` }],
        2006: [row(9, odessa)],
        2007: [],
        2008: [],
      },
    };
    /** Both loads; who each matched to a player NB holds. */
    const both = async () => {
      const matched: string[] = [];
      hooks.after.applyPeople = async (_, args) => {
        for (const p of args.people as Array<{ athleteIds: string[]; playerId?: string }>) {
          if (p.playerId) matched.push(`${p.athleteIds.join("+")} ${p.playerId}`);
        }
      };
      install({ ...men, other: women });
      await run(t, { toSeason: 2008 });
      install({ ...women, league: "wcbb", other: men });
      await run(t, { league: "wcbb", toSeason: 2008 });
      return matched.sort();
    };

    const first = await both();
    expect(first).toEqual([
      `9300001 ${gap}`, `9300003+9300004 ${twoIds}`, `9300005 ${byFirstYear}`, `9300007 ${man}`, `9300009 ${woman}`,
    ]);
    expect((await record(t)).counts).toMatchObject({ prosByFirstProYear: 3, prosByBirthDate: 1, spareCollegeIds: 1, idsOnAnotherPlayer: 0 });
    const after = await snapshot(t);
    expect(after.players.filter((p) => p._id === gap).map((p) => p.teamYears)).toEqual([
      [at(marsh, 2004, 2005), at(marsh, 2006, 2008), at(foxes, 2008, 2012)],
    ]);
    // The five pros, the second ids of NAME, Cyrus and Odessa, and the woman in both files.
    expect(after.players).toHaveLength(9);
    const onId = (value: string) => after.sourceIds.filter((r) => r.value === value).map((r) => r.playerId);
    const [cyrus2, odessa2] = [onId("9300008"), onId("9300010")];
    expect([cyrus2, odessa2].map((x) => x.length)).toEqual([1, 1]);

    expect(await both()).toEqual(first);
    expect(await snapshot(t)).toEqual(after);
    const line = (name: string, id: string, on: string, proName: string, pro: string) =>
      `Already on another player: ${name}, college ${id}, is on NB player ${on}; the proof that he is ${proName} (${pro}) is not used`;
    const [m, w] = [await record(t), await record(t, "wcbb")];
    for (const r of [m, w]) {
      expect(r.counts).toMatchObject({ idsOnAnotherPlayer: 1 });
      expect([r.counts.playersCreated, r.counts.playersLinked]).toEqual([undefined, undefined]);
    }
    expect(m.lines).toContain(line("Jr Cyrus Fennimore", "9300008", cyrus2[0], cyrus, man));
    expect(w.lines).toContain(line(odessa, "9300010", odessa2[0], odessa, woman));
  });

  test("a season missing from the player who holds the id is added to him, and nothing of the pro's", async () => {
    const { t, sportId, marsh, foxes } = await seedWorld();
    const pro = await seedPlayer(t, sportId, NAME, {
      slots: [["espnNbaAthleteId", "9300900"]], teamYears: [at(marsh, 2002, 2006), at(foxes, 2006, 2009)],
    });
    const held = await seedPlayer(t, sportId, NAME, {
      slots: [["espnMcbbAthleteId", "9300002"]], teamYears: [at(marsh, 2003, 2004)],
    });
    const [his, other] = [{ team: MARSH, id: "9300001", name: NAME }, { team: MARSH, id: "9300002", name: NAME }];
    install({ games: { 2004: [his, other], 2005: [other], 2006: [his] } });
    await run(t, { toSeason: 2006 });
    const years = async (id: Id<"players">) => (await t.run((ctx) => ctx.db.get(id)))?.teamYears;
    expect(await years(held)).toEqual([at(marsh, 2003, 2005)]);
    expect(await years(pro)).toEqual([at(marsh, 2002, 2006), at(foxes, 2006, 2009)]);
    expect(await idsOf(t, held)).toEqual(["espnMcbbAthleteId:9300002"]);
    expect((await snapshot(t)).players).toHaveLength(2);
    expect((await record(t)).counts).toMatchObject({ prosProven: 1, idsOnAnotherPlayer: 1 });
  });
});

describe("a team deleted under the plan", () => {
  test.each([{ dryRun: false }, { dryRun: true }])(
    "nobody with a season there is written, not even his other seasons, and each is listed (dry run: $dryRun)",
    async ({ dryRun }) => {
      const { t, sportId, marsh, quarry } = await seedWorld();
      // One to be created, one NB holds, and one who never played there.
      const held = await seedPlayer(t, sportId, "Rowan Pettibone", { slots: [["espnMcbbAthleteId", "9300002"]] });
      install({
        games: {
          2004: [
            { team: MARSH, id: "9300001", name: NAME },
            { team: MARSH, id: "9300002", name: "Rowan Pettibone" },
            { team: MARSH, id: "9300003", name: "Amos Thistledown" },
          ],
          2005: [
            { team: QUARRY, id: "9300001", name: NAME },
            { team: QUARRY, id: "9300002", name: "Rowan Pettibone" },
          ],
        },
      });
      // Both seasons are in the run's file by then, with the team's id.
      hooks.after.recordSeasons = async (ctx, args) => {
        if ((args.seasons as unknown[]).length === 2 && (await (ctx as MutationCtx).db.get(quarry))) {
          await (ctx as MutationCtx).db.delete(quarry);
        }
      };
      const before = await t.run((ctx) => ctx.db.get(held));
      await run(t, { dryRun });
      expect(await t.run((ctx) => ctx.db.get(held))).toEqual(before);
      expect(await named(t, NAME)).toEqual([]);
      expect((await named(t, "Amos Thistledown")).map((p) => p.teamYears)).toEqual(dryRun ? [] : [[at(marsh, 2003, 2004)]]);
      const r = await record(t);
      expect(r.lastRun?.outcome).toBe("ok");
      expect(r.counts).toMatchObject({ held: 2, playersCreated: 1, peopleDone: 3 });
      expect([...r.lines].sort()).toEqual([
        `Not written: ${NAME}, college 9300001: NB team ${quarry} is gone`,
        `Not written: Rowan Pettibone, college 9300002: NB team ${quarry} is gone`,
      ]);
    },
  );
});

describe("a run that stops", () => {
  /** 30 people over two seasons: two chunks. */
  const people = (): World => {
    const rows = Array.from({ length: 30 }, (_, i) => ({
      team: MARSH, id: String(9300100 + i), name: `Person ${String.fromCharCode(65 + (i % 26))}${i < 26 ? "x" : "z"}`,
    }));
    return { games: { 2004: rows, 2005: rows } };
  };
  const seasonFiles = (calls: string[]) => calls.filter((c) => c.startsWith("game_rosters_"));

  test("a season that can't be read ends the run; the same start reads only what is missing", async () => {
    const { t } = await seedWorld();
    const world = people();
    const good = world.games[2005];
    world.games[2005] = 404;
    let calls = install(world);
    await run(t);
    let r = await record(t);
    expect(r.lastRun).toMatchObject({ outcome: "failed", error: expect.stringMatching(/^2005: /) });
    expect(r.history).toMatchObject({ done: false, cursor: 2004 });
    expect(r.leaseHeldUntil).toBeUndefined();
    expect((await snapshot(t)).players).toEqual([]);

    world.games[2005] = good;
    calls = install(world);
    expect(await run(t)).toMatchObject({ started: true, resumed: true });
    expect(seasonFiles(calls)).toEqual(["game_rosters_2005.csv"]);
    r = await record(t);
    expect(r.lastRun?.outcome).toBe("ok");
    expect(r.lastRun?.error).toBeUndefined();
    expect(r.counts).toMatchObject({ playersCreated: 30, fetched: 4 });
    expect(await storedFiles(t)).toEqual([]);
  });

  test("a file that can't be recorded is deleted, the one before it stays, and the same start goes on from that", async () => {
    const { t } = await seedWorld();
    install(people());
    let recorded = 0;
    hooks.after.recordStagedBlob = async () => {
      recorded += 1;
      if (recorded === 2) throw new Error("the record failed");
    };
    await run(t);
    const r = await record(t);
    expect(r.lastRun).toMatchObject({ outcome: "failed", error: expect.stringContaining("the record failed") });
    const row = await t.run((ctx) =>
      ctx.db.query("basketballSyncState").withIndex("by_pass", (q) => q.eq("pass", "mcbbRosters")).first(),
    );
    expect((await storedFiles(t)).map((f) => f._id)).toEqual([row?.stagedBlob?.storageId]);

    hooks.after = {};
    const calls = install(people());
    expect(await run(t)).toMatchObject({ started: true, resumed: true });
    expect(seasonFiles(calls)).toEqual(["game_rosters_2005.csv"]);
    expect((await record(t)).counts).toMatchObject({ playersCreated: 30 });
    expect(await storedFiles(t)).toEqual([]);
  });

  /** Each phase's run dies without a word (its lease is gone), then the same start finishes it. */
  test.each([
    { dies: "collecting", hook: "recordSeasons", nth: 1, written: 0, reads: ["game_rosters_2005.csv"] },
    { dies: "before resolving", hook: "recordSeasons", nth: 2, written: 0, reads: [] },
    { dies: "writing", hook: "applyPeople", nth: 1, written: 25, reads: [] },
  ])("$dies: goes on from there, and nobody is doubled", async ({ hook, nth, written, reads }) => {
    const { t, marsh } = await seedWorld();
    let calls = install(people());
    let seen = 0;
    hooks.after[hook] = async (ctx) => {
      seen += 1;
      if (seen === nth) await leaseTo(ctx as MutationCtx, true);
    };
    const dead = await run(t);
    expect((await snapshot(t)).players).toHaveLength(written);
    const stopped = await record(t);
    expect(stopped.history?.done).toBe(false);
    expect(stopped.stopped).toMatchObject({ error: "It lost the lease, to another run or a reset." });
    // Nobody can start while the other run's lease stands.
    expect((await run(t)).started).toBe(false);
    hooks.after = {};
    await t.run((ctx) => leaseTo(ctx as unknown as MutationCtx, false));

    calls = install(people());
    const again = await run(t);
    expect(again).toMatchObject({ started: true, resumed: true });
    expect(again.runId).not.toBe(dead.runId);
    expect(seasonFiles(calls)).toEqual(reads);
    const { players, sourceIds } = await snapshot(t);
    expect(new Set(players.map((p) => p.name)).size).toBe(30);
    expect(players).toHaveLength(30);
    expect(sourceIds).toHaveLength(30);
    expect(players.map((p) => p.teamYears)).toEqual(players.map(() => [at(marsh, 2003, 2005)]));
    // Counted once each, across the two runs.
    expect((await record(t)).counts).toMatchObject({ playersCreated: 30, peopleDone: 30, fetched: 4 });
    expect(await storedFiles(t)).toEqual([]);
  });

  test("every file it stores has a content type: each season's, and the plan's", async () => {
    const { t } = await seedWorld();
    install(people());
    storedTypes.length = 0;
    await run(t);
    expect((await record(t)).lastRun?.outcome).toBe("ok");
    expect(storedTypes).toEqual(["application/json", "application/json", "application/json"]);
  });

  test("a step the platform kills is reported with how to resume, and the same start takes over at once", async () => {
    const { t } = await seedWorld();
    install(people());
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    hooks.after.applyPeople = async () => {
      throw new Error("out of memory");
    };
    // Nothing of the step gets to say that it failed.
    hooks.after.closeRun = hooks.after.applyPeople;
    const dead = await run(t, { dryRun: false });
    error.mockRestore();
    let r = await record(t);
    expect(r.lastRun?.outcome).toBeUndefined();
    expect(r.leaseHeldUntil).toBeGreaterThan(Date.now());
    expect(r.stopped).toEqual({
      // convex-test does not keep the reason; Convex does.
      error: expect.stringMatching(/^The last step was stopped: /),
      resume: expect.stringContaining("collegeBasketballHistory:start league=mcbb fromSeason=2004 toSeason=2005 dryRun=false."),
    });
    expect((await record(t, "wcbb")).stopped).toBeUndefined();

    hooks.after = {};
    const calls = install(people());
    const again = await run(t);
    expect(again).toMatchObject({ started: true, resumed: true });
    expect(again.runId).not.toBe(dead.runId);
    expect(seasonFiles(calls)).toEqual([]);
    expect((await snapshot(t)).players).toHaveLength(30);
    r = await record(t);
    expect(r.lastRun?.outcome).toBe("ok");
    expect([r.stopped, r.leaseHeldUntil]).toEqual([undefined, undefined]);
    expect(await storedFiles(t)).toEqual([]);
  });

  test("a run whose lease goes while a step works stops there, says so in the log, and schedules nothing more", async () => {
    const { t } = await seedWorld();
    install(people());
    // After the step's last look at the lease: only the hand-over can notice.
    hooks.after.recordSeasons = async (ctx) => leaseTo(ctx as MutationCtx, true);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { runId } = await run(t);
    const said = warn.mock.calls.map(([line]) => line);
    warn.mockRestore();
    expect(said).toEqual([JSON.stringify({ msg: "college_basketball_history_lease_lost", runId })]);
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.map((job) => job.state.kind)).toEqual(["success"]);
  });

  test("a step that ended without handing over is reported, and bars no start", async () => {
    const { t } = await seedWorld();
    install(people());
    hooks.after.recordSeasons = async (ctx) => leaseTo(ctx as MutationCtx, true);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { runId } = await run(t);
    warn.mockRestore();
    hooks.after = {};
    // Its one step is over; the lease is put back as if it had ended without a word.
    await t.run(async (ctx) => {
      const [job, ...more] = await ctx.db.system.query("_scheduled_functions").collect();
      expect([job.state.kind, more]).toEqual(["success", []]);
      const row = await ctx.db.query("basketballSyncState").withIndex("by_pass", (q) => q.eq("pass", "mcbbRosters")).first();
      if (row && runId) await ctx.db.patch(row._id, { lease: { runId, expiresAt: Date.now() + 60_000, stepId: job._id } });
    });
    expect((await record(t)).stopped).toEqual({
      error: "The last step ended without handing over to the next.",
      resume: expect.stringContaining("collegeBasketballHistory:start league=mcbb"),
    });
    install(people());
    expect(await run(t)).toMatchObject({ started: true, resumed: true });
    expect((await record(t)).lastRun?.outcome).toBe("ok");
    expect((await snapshot(t)).players).toHaveLength(30);
  });

  test("a run that is going is not reported as stopped, and still refuses every other start", async () => {
    const { t } = await seedWorld();
    install(people());
    const answer = globalThis.fetch;
    const seen: unknown[] = [];
    let asked = false;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      // In the middle of the first step.
      if (!asked && String(url).includes("game_rosters_")) {
        asked = true;
        const again = { confirm: "BULK_LOAD", league: "mcbb" as const, fromSeason: 2004, toSeason: 2005 };
        seen.push(
          (await t.action(internal.collegeBasketballHistory.start, again)).started,
          (await t.mutation(internal.collegeBasketballSyncWrites.takeLease, { runId: "night", now: Date.now() })).ok,
          (await record(t)).stopped,
        );
      }
      return answer(url, init);
    });
    await run(t);
    expect(seen).toEqual([false, false, undefined]);
    expect((await record(t)).counts).toMatchObject({ playersCreated: 30 });
  });

  test("the arm taken away between two chunks fails the run there; armed again, the same start finishes it", async () => {
    const { t } = await seedWorld();
    install(people());
    hooks.after.applyPeople = async () => void vi.stubEnv("ALLOW_BULK_LOAD", "");
    await run(t);
    expect((await snapshot(t)).players).toHaveLength(25);
    const stopped = await record(t);
    expect(stopped.lastRun).toMatchObject({ outcome: "failed", error: expect.stringContaining("not armed") });
    expect(stopped.leaseHeldUntil).toBeUndefined();

    hooks.after = {};
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    expect(await run(t)).toMatchObject({ started: true, resumed: true });
    const { players } = await snapshot(t);
    expect(players).toHaveLength(30);
    expect(new Set(players.map((p) => p.name)).size).toBe(30);
    expect((await record(t)).lastRun?.outcome).toBe("ok");
  });

  test("with its stored file gone it starts over, and still doubles nobody", async () => {
    const { t } = await seedWorld();
    install(people());
    hooks.after.applyPeople = async (ctx) => leaseTo(ctx as MutationCtx, false);
    await run(t);
    expect((await snapshot(t)).players).toHaveLength(25);
    hooks.after = {};
    // What the next night does when it starts.
    await t.mutation(internal.collegeBasketballStagedBlob.clearStagedBlob, {});
    const calls = install(people());
    expect(await run(t)).toMatchObject({ started: true, resumed: false });
    expect(seasonFiles(calls)).toHaveLength(2);
    expect((await snapshot(t)).players).toHaveLength(30);
    expect((await record(t)).counts).toMatchObject({ playersCreated: 5, playersUnchanged: 25 });
  });

  test("other arguments never take over a stopped run's file", async () => {
    const { t } = await seedWorld();
    install(people());
    hooks.after.applyPeople = async (ctx) => leaseTo(ctx as MutationCtx, false);
    await run(t, { dryRun: true });
    hooks.after = {};
    expect(await run(t)).toMatchObject({ started: true, resumed: false });
    expect((await snapshot(t)).players).toHaveLength(30);
    expect(await storedFiles(t)).toEqual([]);
  });

  test("a step out of time hands over to the next, which starts at the next person", async () => {
    const { t } = await seedWorld();
    install(people());
    collegeHistoryIo.stepBudgetMs = 0;
    const offsets: unknown[] = [];
    hooks.after.applyPeople = async (_ctx, args) => void offsets.push(args.offset);
    await run(t);
    expect(offsets).toEqual([0, 25]);
    expect((await record(t)).counts).toMatchObject({ playersCreated: 30 });
  });

  test("a chunk sent twice is written and counted once", async () => {
    const { t } = await seedWorld();
    install(people());
    let sent: Record<string, unknown> | undefined;
    hooks.after.applyPeople = async (_ctx, args) => void (sent ??= args);
    await run(t, { toSeason: 2004 });
    const before = await snapshot(t);
    // The run is over, so its lease is gone: a late chunk writes nothing.
    expect(await t.mutation(internal.collegeBasketballHistoryWrites.applyPeople, sent as never)).toBeNull();
    await t.run(async (ctx) => {
      const row = await ctx.db.query("basketballSyncState").withIndex("by_pass", (q) => q.eq("pass", "mcbbRosters")).first();
      if (row) await ctx.db.patch(row._id, { lease: { runId: sent?.runId as string, expiresAt: Date.now() + 60_000 } });
    });
    // Nor does one the run is already past.
    expect(await t.mutation(internal.collegeBasketballHistoryWrites.applyPeople, sent as never)).toBe(30);
    expect(await snapshot(t)).toEqual(before);
  });
});
