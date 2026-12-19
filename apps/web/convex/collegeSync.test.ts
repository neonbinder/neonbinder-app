/**
 * NEO-772 (C4b) — the nightly college sync end to end on convex-test, with
 * CFBD answered from the synthetic fixtures in `lib/collegeSync/__fixtures__`
 * (athlete ids `91000xx`, invented schools and names; nothing real). `fetch` is
 * stubbed: no test reaches the network and no real key is used.
 *
 * Every test asserts the rows left behind and the `footballSyncState` summary.
 * The season a night reads is the calendar year (the stub answers that year's
 * roster with the 2025 fixture), so the tests read it as `S`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import { CFBD_BASE } from "./adapters/cfbd";
import type { PlayerSourceSlot } from "./lib/sourceSlots";
import { CARRY_CAPS } from "./lib/mlbSync/carryCaps";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
const S = new Date().getUTCFullYear();
const KEY = "test-key-NOT-A-REAL-KEY-0123456789";

const fixture = (name: string): unknown[] =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "lib", "collegeSync", "__fixtures__", name), "utf8"));

// ---------------------------------------------------------------------------
// The stubbed CFBD
// ---------------------------------------------------------------------------

type Mock = {
  remaining?: number;
  /** Answer this path with a 404 (a non-retried failure). */
  fail?: (path: string) => boolean;
  /** Replace a path's body. */
  bodies?: Record<string, unknown>;
  /** Rewrite the /coaches rows (after the year is applied). */
  coachRows?: (rows: Array<{ id: number }>) => unknown[];
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The year a path asks about: 2024 answers the 2024 fixtures; every other year the 2025 ones. */
function installCfbd(mock: Mock = {}) {
  const paths: string[] = [];
  const fake = vi.fn(async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    const p = url.slice(CFBD_BASE.length);
    paths.push(p);
    if (mock.fail?.(p)) return json({}, 404);
    if (mock.bodies && p in mock.bodies) return json(mock.bodies[p]);
    if (p === "/info") return json({ remainingCalls: mock.remaining ?? 900 });
    const year = Number(new URL(url).searchParams.get("year"));
    const file = year === 2024 ? "2024" : "2025";
    if (p.startsWith("/roster")) return json(fixture(`roster_${file}.json`));
    if (p.startsWith("/teams")) return json(fixture(`teams_${file}.json`));
    if (p.startsWith("/coaches")) {
      // The fixtures' season rows are 2024 / 2025; the read keeps the rows of the year it asked for.
      const coaches = fixture(`coaches_${file}.json`) as Array<{ seasons: Array<{ year: number }> }>;
      const rows = coaches.map((c) => ({ ...c, seasons: c.seasons.map((x) => ({ ...x, year })) }));
      return json(mock.coachRows ? mock.coachRows(rows as unknown as Array<{ id: number }>) : rows);
    }
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fake);
  return { paths, fake };
}

beforeEach(() => {
  vi.stubEnv("COLLEGE_SYNC_ENABLED", "true");
  vi.stubEnv("CFBD_API_KEY", KEY);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Seeds and reads
// ---------------------------------------------------------------------------

/** CFBD team id -> NB team name, for every fixture school an NB team links (the rest stay unlinked). */
const LINKED: Record<number, string> = {
  9000101: "Northern Plinth",
  9000102: "Pemberly Mesa",
  9000103: "Cragmoor State",
  9000104: "Mossgate",
  9000105: "Gadsby Union",
  9000111: "Lower Brambleton",
  9000112: "Old Thornbury",
  // 9000113 Westmarrow Tech: FCS, unlinked -> waits.
  9000121: "Upper Gadsby", // ii, linked -> extends, creates no one
  // 9000122 Dunmore Heights: ii, unlinked -> counted only.
  // 9000131 Southern Plinth: iii, unlinked -> counted only.
  9000132: "Ravenhollow College", // iii, linked
};

async function seedWorld(t: T, leaveOut: number[] = []) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Football",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const leagueId = await ctx.db.insert("leagues", {
      name: "NCAA Fixture",
      nameNormalized: "ncaa fixture",
      sportId,
      level: "college",
      lastUpdated: 1_700_000_000_000,
    });
    const teamOf: Record<number, Id<"teams">> = {};
    for (const [id, name] of Object.entries(LINKED)) {
      if (leaveOut.includes(Number(id))) continue;
      teamOf[Number(id)] = await ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        leagueId,
        externalIds: { cfbdTeamId: Number(id) },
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
    teamYears?: Array<{ teamId: Id<"teams">; fromYear?: number; toYear?: number; role?: "manager" }>;
  } = {},
) {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.teamYears ? { teamYears: extra.teamYears } : {}),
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
  const started = await t.action(internal.collegeSync.runNow, args);
  await settle(t);
  return started;
}

const state = async (t: T) => {
  const rows = await t.query(internal.collegeSyncWrites.readState, {});
  return Object.fromEntries(rows.map((r) => [r.pass, r]));
};

const storedFiles = (t: T) => t.run(async (ctx) => ctx.db.system.query("_storage").collect());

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

const holderOf = (t: T, slot: "cfbdAthleteId" | "cfbdCoachId" | "espnAthleteId" | "gsisId", value: string) =>
  t.run(async (ctx) => {
    const rows = await ctx.db
      .query("playerSourceIds")
      .withIndex("by_slot_and_value", (q) => q.eq("slot", slot).eq("value", value))
      .collect();
    return rows.length === 1 ? await ctx.db.get(rows[0].playerId) : null;
  });

const suggestionsOf = (t: T, targetId?: Id<"players">) =>
  t.run(async (ctx) =>
    (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => targetId === undefined || r.targetId === targetId),
  );

/** Every question, on any target, that carries this CFBD id. */
const questionsAboutCfbdId = async (t: T, value: string) =>
  (await suggestionsOf(t)).filter((r) => r.kind === "playerIdentity" && r.sourceId?.slot === "cfbdAthleteId" && r.sourceId.value === value);

/** A question's [reason, CFBD id], for the ones that carry a CFBD id. */
const twinQuestions = (rows: Awaited<ReturnType<typeof suggestionsOf>>) =>
  rows.flatMap((r) => (r.kind === "playerIdentity" && r.sourceId ? [[r.reason, r.sourceId.value]] : []));

const playersNamed = (t: T, name: string) =>
  t.run(async (ctx) => (await ctx.db.query("players").collect()).filter((p) => p.name === name));

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("collegeSync: the flag", () => {
  test("flag off: the cron entry starts nothing, fetches nothing and reads no /info", async () => {
    vi.stubEnv("COLLEGE_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installCfbd();
    const started = await t.action(internal.collegeSync.nightly, {});
    expect(started).toEqual({ started: false, reason: "COLLEGE_SYNC_ENABLED is not true." });
    await settle(t);
    expect(fake).not.toHaveBeenCalled();
    expect(await scheduled(t)).toHaveLength(0);
    const real = await t.action(internal.collegeSync.runNow, {});
    expect(real.started).toBe(false);
    expect(fake).not.toHaveBeenCalled();
  });
});

describe("collegeSync: a night", () => {
  test("a dry run writes nothing but its summary, flag or no flag, and leaves no blob", async () => {
    vi.stubEnv("COLLEGE_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    await seedPlayer(t, sportId, "Rowan Pettibone", {
      slots: { cfbdAthleteId: "9100010" },
      teamYears: [{ teamId: teamOf[9000101] }],
    });
    const { paths } = installCfbd();
    const before = await snapshot(t);
    const started = await night(t, { dryRun: true });
    expect(started.started).toBe(true);
    expect(await snapshot(t)).toEqual(before);
    const s = await state(t);
    expect(s.collegeRosters.lastRun?.outcome).toBe("ok");
    expect(s.collegeRosters.lastRun?.detail?.dryRun).toBe(true);
    expect(s.collegeRosters.lastRun?.counts.created).toBeGreaterThan(0);
    expect(s.collegeRosters.lastSuccessStartedAt).toBeUndefined();
    // The one fetch: /info, then the calendar year's roster, /teams, /coaches.
    expect(paths).toEqual(["/info", `/roster?year=${S}`, `/teams?year=${S}`, `/coaches?year=${S}`]);
    // The blob is deleted at the end, and the lease is released.
    expect(await storedFiles(t)).toHaveLength(0);
    expect(s.collegeRosters.blobStaged).toBe(false);
    expect(s.collegeRosters.leaseHeldUntil).toBeUndefined();
    expect(s.collegeRosters.cfbdCalls?.calls).toBe(3);
  });

  test("first night: creates FBS and FCS people and coaches; a rerun writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { teamOf } = await seedWorld(t);
    installCfbd();
    const started = await night(t);
    expect(started.started).toBe(true);
    const s = await state(t);
    expect(s.collegeRosters.lastRun?.outcome).toBe("ok");
    expect(s.collegeCoaches.lastRun?.outcome).toBe("ok");
    expect(s.collegeRosters.lastRun?.season).toBe(S);
    expect(s.collegeRosters.lastSuccessStartedAt).toBeDefined();

    // An FBS person: created, linked by CFBD id, one {S,S} stint on his NB team.
    const dexter = await holderOf(t, "cfbdAthleteId", "9000001");
    expect(dexter?.name).toBe("Dexter Quillfeather");
    expect(dexter?.teamYears).toEqual([{ teamId: teamOf[9000101], fromYear: S, toYear: S }]);
    // An FCS person is created too.
    expect((await holderOf(t, "cfbdAthleteId", "9100024"))?.teamYears).toEqual([
      { teamId: teamOf[9000112], fromYear: S, toYear: S },
    ]);
    // A repeated id is one person with one stint (the first row wins).
    const jaxon = await holderOf(t, "cfbdAthleteId", "9100040");
    expect(jaxon?.teamYears).toHaveLength(1);
    // The five-way tie (NEO-822): the first Alden is created; the other four ids
    // name an Alden NB holds who has no stint at their school, so each is asked
    // about, never created and never adopted by name.
    const aldens = await playersNamed(t, "Alden Marsfield");
    expect(aldens).toHaveLength(1);
    expect(await suggestionsOf(t, aldens[0]._id)).toHaveLength(4);

    // A school with no NB link waits: its FCS rows are not written and it is listed.
    expect(await holderOf(t, "cfbdAthleteId", "9100030")).toBeNull();
    expect(await holderOf(t, "cfbdAthleteId", "9100072")).toBeNull();
    const rosterRun = s.collegeRosters.lastRun;
    expect(rosterRun?.detail?.failures).toContain("Waiting: Westmarrow Tech");
    expect(rosterRun?.detail?.counts.teamsWaiting).toBe(1);
    // Unlinked schools of another classification are counted, with no line.
    expect(await holderOf(t, "cfbdAthleteId", "9100021")).toBeNull();
    expect(await holderOf(t, "cfbdAthleteId", "9100022")).toBeNull();
    expect(rosterRun?.detail?.failures.join(" ")).not.toContain("Southern Plinth");
    expect(rosterRun?.detail?.counts.skippedNotFbsFcs).toBeGreaterThan(0);
    // A Division II and a Division III school NB links create no one.
    expect(await holderOf(t, "cfbdAthleteId", "9100020")).toBeNull();
    expect(await holderOf(t, "cfbdAthleteId", "9100023")).toBeNull();
    // A roster team string with no /teams match is skipped, counted and listed.
    expect(await holderOf(t, "cfbdAthleteId", "9100050")).toBeNull();
    expect(rosterRun?.detail?.failures.join(" ")).toContain("Vanished State");
    expect(rosterRun?.detail?.counts.unmatchedRows).toBe(1);

    // Head coaches: games > 0 only; interim and FCS coaches are created.
    const barnaby = await holderOf(t, "cfbdCoachId", "9200001");
    expect(barnaby?.name).toBe("Barnaby Ellsworth");
    expect(barnaby?.teamYears).toEqual([{ teamId: teamOf[9000101], fromYear: S, toYear: S, role: "manager" }]);
    expect(await holderOf(t, "cfbdCoachId", "9200002")).not.toBeNull();
    expect(await holderOf(t, "cfbdCoachId", "9200008")).not.toBeNull();
    expect(await holderOf(t, "cfbdCoachId", "9200006")).toBeNull();
    expect(s.collegeCoaches.lastRun?.detail?.counts.zeroGameCoaches).toBe(1);

    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    const again = await state(t);
    for (const pass of ["collegeRosters", "collegeCoaches"] as const) {
      const c = again[pass].lastRun?.counts;
      expect(again[pass].lastRun?.outcome).toBe("ok");
      expect(c?.created).toBe(0);
      expect(c?.updated).toBe(0);
      expect(c?.raised).toBe(0);
    }
    expect(await storedFiles(t)).toHaveLength(0);
  });

  test("a Division II row extends a player NB already links and creates no one", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const elias = await seedPlayer(t, sportId, "Elias Thrushwood", {
      slots: { cfbdAthleteId: "9100020" },
      teamYears: [{ teamId: teamOf[9000121], fromYear: 2023, toYear: S - 1 }],
    });
    installCfbd();
    const before = (await snapshot(t)).players.length;
    await night(t);
    const row = await t.run(async (ctx) => ctx.db.get(elias));
    expect(row?.teamYears).toEqual([{ teamId: teamOf[9000121], fromYear: 2023, toYear: S }]);
    // Division II and III rows created nobody; only FBS and FCS people appeared.
    expect(await holderOf(t, "cfbdAthleteId", "9100023")).toBeNull();
    const names = (await snapshot(t)).players.map((p) => p.name);
    expect(names).not.toContain("Basil Eversley");
    expect(names.length).toBeGreaterThan(before);
  });
});

describe("collegeSync: the id bridge", () => {
  test("an NB player holding the row's id in espnAthleteId and the same name is that person: adopted, linked, stint added", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const dexter = await seedPlayer(t, sportId, "Dexter Quillfeather", { slots: { espnAthleteId: "9000001", gsisId: "00-0090001" } });
    installCfbd();
    await night(t);
    expect((await holderOf(t, "cfbdAthleteId", "9000001"))?._id).toBe(dexter);
    expect(await playersNamed(t, "Dexter Quillfeather")).toHaveLength(1);
    const row = await t.run(async (ctx) => ctx.db.get(dexter));
    expect(row?.teamYears).toEqual([{ teamId: teamOf[9000101], fromYear: S, toYear: S }]);
  });

  test("NEO-806: one person listed twice on a team, the NFL-id row bridges and its name twin adds nothing", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const dexter = await seedPlayer(t, sportId, "Dexter Quillfeather", { slots: { espnAthleteId: "9000001", gsisId: "00-0090001" } });
    const twin = { id: "9000099", firstName: "Dexter", lastName: "Quillfeather", team: "Northern Plinth", year: S };
    const roster = (fixture("roster_2025.json") as Array<Record<string, unknown>>).concat([twin]);
    installCfbd({ bodies: { [`/roster?year=${S}`]: roster } });
    await night(t);
    expect((await holderOf(t, "cfbdAthleteId", "9000001"))?._id).toBe(dexter);
    expect(await holderOf(t, "cfbdAthleteId", "9000099")).toBeNull();
    expect(await playersNamed(t, "Dexter Quillfeather")).toHaveLength(1);
    expect(await suggestionsOf(t, dexter)).toEqual([]);
    expect(await questionsAboutCfbdId(t, "9000099")).toEqual([]);
    const row = await t.run(async (ctx) => ctx.db.get(dexter));
    expect(row?.teamYears).toEqual([{ teamId: teamOf[9000101], fromYear: S, toYear: S }]);

    // Night 2: the bridged row is found by his cfbd slot now, and (NEO-822) he is a
    // name candidate for the twin like any other player; the twin rule still
    // leaves the twin out: no question, no second id, no second player.
    await night(t);
    expect((await holderOf(t, "cfbdAthleteId", "9000001"))?._id).toBe(dexter);
    expect(await holderOf(t, "cfbdAthleteId", "9000099")).toBeNull();
    expect(await playersNamed(t, "Dexter Quillfeather")).toHaveLength(1);
    expect(await suggestionsOf(t, dexter)).toEqual([]);
    expect(await questionsAboutCfbdId(t, "9000099")).toEqual([]);
    const again = await t.run(async (ctx) => ctx.db.get(dexter));
    expect(again?.teamYears).toEqual([{ teamId: teamOf[9000101], fromYear: S, toYear: S }]);
  });

  test("NEO-822: a same-name row beside a player with no NFL id is asked about, never created, on the second night", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    // The cfbd id sits in his slot already (as after a first night), but he holds no NFL id.
    const dexter = await seedPlayer(t, sportId, "Dexter Quillfeather", { slots: { cfbdAthleteId: "9000001" } });
    const twin = { id: "9000099", firstName: "Dexter", lastName: "Quillfeather", team: "Northern Plinth", year: S };
    const roster = (fixture("roster_2025.json") as Array<Record<string, unknown>>).concat([twin]);
    installCfbd({ bodies: { [`/roster?year=${S}`]: roster } });
    await night(t);
    expect(await holderOf(t, "cfbdAthleteId", "9000099")).toBeNull();
    expect(await playersNamed(t, "Dexter Quillfeather")).toHaveLength(1);
    expect(twinQuestions(await suggestionsOf(t, dexter))).toEqual([["nameTie", "9000099"]]);
  });

  test("NEO-806: clearCollegeTwinQuestions lists, then deletes only the doubled NFL-id questions, and the next night applies the rule", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const dexter = await seedPlayer(t, sportId, "Dexter Quillfeather", { slots: { espnAthleteId: "9000001", gsisId: "00-0090001" } });
    const lone = await seedPlayer(t, sportId, "Corbin Hatherley", { slots: { gsisId: "00-0090002" } });
    const ask = (targetId: Id<"players">, value: string, mlbName: string) =>
      t.run(async (ctx) =>
        ctx.db.insert("mlbSyncSuggestions", {
          kind: "playerIdentity",
          targetId,
          season: S,
          syncSource: "cfbd",
          reason: "nameTie",
          sourceId: { slot: "cfbdAthleteId", value },
          mlbName,
          otherPlayerIds: [],
          rosterTeamId: teamOf[9000101],
          updatedAt: 1_700_000_000_000,
        }),
      );
    await ask(dexter, "9000001", "Dexter Quillfeather");
    await ask(dexter, "9000099", "Dexter Quillfeather");
    await ask(lone, "9000050", "Corbin Hatherley");
    const run = (apply: boolean) =>
      t.mutation(internal.mlbSyncSuggestions.clearCollegeTwinQuestions, {
        confirm: "BULK_LOAD",
        apply,
        cursor: null,
        numItems: 50,
      });
    // Unarmed: nothing runs.
    await expect(run(false)).rejects.toThrow(/not armed/);
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
    const listed = await run(false);
    expect(listed.rows.map((r) => [r.cfbdId, r.deleted]).sort()).toEqual([
      ["9000001", false],
      ["9000099", false],
    ]);
    expect(await suggestionsOf(t)).toHaveLength(3);
    const done = await run(true);
    expect(done.rows.map((r) => r.cfbdId).sort()).toEqual(["9000001", "9000099"]);
    expect((await suggestionsOf(t)).map((r) => (r.kind === "playerIdentity" ? r.sourceId?.value : null))).toEqual(["9000050"]);

    const twin = { id: "9000099", firstName: "Dexter", lastName: "Quillfeather", team: "Northern Plinth", year: S };
    const roster = (fixture("roster_2025.json") as Array<Record<string, unknown>>).concat([twin]);
    installCfbd({ bodies: { [`/roster?year=${S}`]: roster } });
    await night(t);
    expect((await holderOf(t, "cfbdAthleteId", "9000001"))?._id).toBe(dexter);
    expect(await holderOf(t, "cfbdAthleteId", "9000099")).toBeNull();
    expect(await playersNamed(t, "Dexter Quillfeather")).toHaveLength(1);
    expect((await suggestionsOf(t, dexter))).toEqual([]);
    expect(await questionsAboutCfbdId(t, "9000099")).toEqual([]);
  });

  test("the id held with a different name is a question, never an adopt or a create", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    const tobias = await seedPlayer(t, sportId, "Tobias Fennimore", { slots: { espnAthleteId: "9000004" } });
    installCfbd();
    await night(t);
    expect(await holderOf(t, "cfbdAthleteId", "9000004")).toBeNull();
    expect(await playersNamed(t, "Tobias Wrenfield")).toHaveLength(0);
    expect(await suggestionsOf(t, tobias)).toEqual([
      expect.objectContaining({
        kind: "playerIdentity",
        syncSource: "cfbd",
        reason: "nameTie",
        sourceId: { slot: "cfbdAthleteId", value: "9000004" },
        mlbName: "Tobias Wrenfield",
      }),
    ]);
    // Asked once: the open question holds the person back on the next night.
    await night(t);
    expect(await suggestionsOf(t, tobias)).toHaveLength(1);
    expect(await playersNamed(t, "Tobias Wrenfield")).toHaveLength(0);
  });

  test("the id held by a player outside football is asked about as outside the sport", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const baseballId = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", { level: "sport", value: "Baseball", platformData: {}, children: [], lastUpdated: 1_700_000_000_000 }),
    );
    const quentin = await seedPlayer(t, baseballId, "Quentin Vossberg", { slots: { espnAthleteId: "9000012" } });
    installCfbd();
    await night(t);
    expect(await holderOf(t, "cfbdAthleteId", "9000012")).toBeNull();
    expect(await suggestionsOf(t, quentin)).toEqual([
      expect.objectContaining({
        kind: "playerIdentity",
        syncSource: "cfbd",
        reason: "holderOutsideSport",
        sourceId: { slot: "espnAthleteId", value: "9000012" },
      }),
    ]);
  });
});

describe("collegeSync: names", () => {
  test("NEO-822: a same-name player holding a CFBD id is a candidate: with no stint at the school he is asked about, never adopted by name and never duplicated", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    // One Alden already holds 9100001; the other four rows are other people.
    const first = await seedPlayer(t, sportId, "Alden Marsfield", {
      slots: { cfbdAthleteId: "9100001" },
      teamYears: [{ teamId: teamOf[9000101], fromYear: 2024, toYear: S - 1 }],
    });
    installCfbd();
    await night(t);
    const aldens = await playersNamed(t, "Alden Marsfield");
    expect(aldens).toHaveLength(1);
    expect((await holderOf(t, "cfbdAthleteId", "9100001"))?._id).toBe(first);
    const asked = await suggestionsOf(t, first);
    expect(asked.map((r) => (r.kind === "playerIdentity" ? [r.reason, r.sourceId?.value] : null)).sort()).toEqual(
      ["9100002", "9100003", "9100004", "9100005"].map((id) => ["nameTie", id]),
    );
    for (const id of ["9100002", "9100003", "9100004", "9100005"]) {
      expect(await holderOf(t, "cfbdAthleteId", id)).toBeNull();
    }
  });

  test("a lone NB player of the name whose college stints fit adopts: linked, and stint added", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const orville = await seedPlayer(t, sportId, "Corbin Hatherley", { teamYears: [{ teamId: teamOf[9000102], fromYear: 2023, toYear: 2023 }] });
    installCfbd();
    await night(t);
    expect((await holderOf(t, "cfbdAthleteId", "9100011"))?._id).toBe(orville);
    expect(await playersNamed(t, "Corbin Hatherley")).toHaveLength(1);
    const s = await state(t);
    expect(s.collegeRosters.lastRun?.detail?.counts.adoptedByName).toBe(1);
    expect(s.collegeRosters.lastRun?.detail?.counts.adoptedByNameNoCollegeStint ?? 0).toBe(0);
  });
});

describe("collegeSync: a second CFBD id for one person (NEO-822)", () => {
  test("same school: a same-name player holding another CFBD id with a stint here takes the second id; no new player row", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const corbin = await seedPlayer(t, sportId, "Corbin Hatherley", {
      slots: { cfbdAthleteId: "9199998" },
      teamYears: [{ teamId: teamOf[9000102], fromYear: 2023, toYear: 2023 }],
    });
    installCfbd();
    await night(t);
    expect((await holderOf(t, "cfbdAthleteId", "9100011"))?._id).toBe(corbin);
    expect((await holderOf(t, "cfbdAthleteId", "9199998"))?._id).toBe(corbin);
    expect(await playersNamed(t, "Corbin Hatherley")).toHaveLength(1);
    expect(await suggestionsOf(t, corbin)).toEqual([]);
    // A rerun finds him by either id and writes nothing more.
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
  });

  test("a transfer: a same-name player holding a CFBD id with no stint at this school is asked about, never given the id and never duplicated", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const corbin = await seedPlayer(t, sportId, "Corbin Hatherley", {
      slots: { cfbdAthleteId: "9199998" },
      teamYears: [{ teamId: teamOf[9000104], fromYear: 2022, toYear: 2022 }],
    });
    installCfbd();
    await night(t);
    expect(await holderOf(t, "cfbdAthleteId", "9100011")).toBeNull();
    expect(await playersNamed(t, "Corbin Hatherley")).toHaveLength(1);
    expect(twinQuestions(await suggestionsOf(t, corbin))).toEqual([["nameTie", "9100011"]]);
    expect((await holderOf(t, "cfbdAthleteId", "9199998"))?._id).toBe(corbin);
  });

  test("two rows of one chunk for one person at one school with different ids make one player, never two (the second id is asked about on the next night)", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installCfbd({
      bodies: {
        [`/roster?year=${S}`]: [
          { id: "9500010", firstName: "Zed", lastName: "Yarrowby", team: "Northern Plinth" },
          { id: "9500011", firstName: "Zed", lastName: "Yarrowby", team: "Northern Plinth" },
        ],
      },
    });
    await night(t, { override: true });
    const zeds = await playersNamed(t, "Zed Yarrowby");
    expect(zeds).toHaveLength(1);
    expect((await holderOf(t, "cfbdAthleteId", "9500010"))?._id).toBe(zeds[0]._id);
    // Night 1: the loader will not fold the second row into a player THIS load made
    // (`created-this-run`), so it is held: one player, one id, no second player.
    expect(await holderOf(t, "cfbdAthleteId", "9500011")).toBeNull();
    expect(twinQuestions(await suggestionsOf(t, zeds[0]._id))).toEqual([]);
    // Night 2: the first id finds him by the slot and the second reaches the same
    // player by name, which two rows of one night may not do silently: a question.
    await night(t, { override: true });
    expect(await playersNamed(t, "Zed Yarrowby")).toHaveLength(1);
    expect(await holderOf(t, "cfbdAthleteId", "9500011")).toBeNull();
    expect(twinQuestions(await suggestionsOf(t, zeds[0]._id))).toEqual([["nameTie", "9500011"]]);
  });
});

describe("collegeSync: one player linked to both CFBD ids on one roster (NEO-846)", () => {
  const twoRows = (...ids: string[]) => ({
    bodies: {
      [`/roster?year=${S}`]: ids.map((id) => ({ id, firstName: "Zed", lastName: "Yarrowby", team: "Northern Plinth" })),
    },
  });
  const linkBoth = async (t: T, playerId: Id<"players">) =>
    t.run(async (ctx) => {
      await ctx.db.insert("playerSourceIds", { playerId, slot: "cfbdAthleteId", value: "9500011" });
    });

  test.each([
    ["no stint here yet", [], [{ fromYear: S, toYear: S }]],
    ["a stint ending last season", [{ fromYear: S - 1, toYear: S - 1 }], [{ fromYear: S - 1, toYear: S }]],
    ["an undated stint", [{}], [{ fromYear: S, toYear: S }]],
    ["this season already on file", [{ fromYear: S, toYear: S }], [{ fromYear: S, toYear: S }]],
  ])("%s: no question, the season is on file once, and a rerun changes nothing", async (_name, before, after) => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const teamId = teamOf[9000101];
    const zed = await seedPlayer(t, sportId, "Zed Yarrowby", {
      slots: { cfbdAthleteId: "9500010" },
      teamYears: before.map((y) => ({ teamId, ...y })),
    });
    await linkBoth(t, zed);
    installCfbd(twoRows("9500010", "9500011"));
    await night(t, { override: true });
    expect(await suggestionsOf(t, zed)).toEqual([]);
    expect((await t.run(async (ctx) => ctx.db.get(zed)))?.teamYears).toEqual(after.map((y) => ({ teamId, ...y })));
    expect(await playersNamed(t, "Zed Yarrowby")).toHaveLength(1);
    const snap = await snapshot(t);
    await night(t, { override: true });
    expect(await snapshot(t)).toEqual(snap);
  });

  test("a third row that reaches him only by name is the only one asked about", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const zed = await seedPlayer(t, sportId, "Zed Yarrowby", {
      slots: { cfbdAthleteId: "9500010" },
      teamYears: [{ teamId: teamOf[9000101], fromYear: S, toYear: S }],
    });
    await linkBoth(t, zed);
    installCfbd(twoRows("9500010", "9500011", "9500012"));
    await night(t, { override: true });
    expect(twinQuestions(await suggestionsOf(t, zed))).toEqual([["nameTie", "9500012"]]);
    expect(await holderOf(t, "cfbdAthleteId", "9500012")).toBeNull();
  });
});

describe("collegeSync: D16 fill", () => {
  test("a slot holder's one undated stint of the team gets {S,S}; the next night adds nothing", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const rowan = await seedPlayer(t, sportId, "Rowan Pettibone", {
      slots: { cfbdAthleteId: "9100010" },
      teamYears: [{ teamId: teamOf[9000101] }],
    });
    installCfbd();
    await night(t);
    expect((await t.run(async (ctx) => ctx.db.get(rowan)))?.teamYears).toEqual([
      { teamId: teamOf[9000101], fromYear: S, toYear: S },
    ]);
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
  });

  test("a player the loader adopts in the same chunk by name gets his undated stint dated (P7b)", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    // No CFBD slot yet: the name adopts him, and the loader adds nothing (an undated stint counts as present).
    const corbin = await seedPlayer(t, sportId, "Corbin Hatherley", { teamYears: [{ teamId: teamOf[9000102] }] });
    installCfbd();
    await night(t);
    expect((await holderOf(t, "cfbdAthleteId", "9100011"))?._id).toBe(corbin);
    expect((await t.run(async (ctx) => ctx.db.get(corbin)))?.teamYears).toEqual([
      { teamId: teamOf[9000102], fromYear: S, toYear: S },
    ]);
    expect(await playersNamed(t, "Corbin Hatherley")).toHaveLength(1);
  });

  test("a player the bridge adopts in the same chunk gets his undated stint dated (P7b)", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const dexter = await seedPlayer(t, sportId, "Dexter Quillfeather", {
      slots: { espnAthleteId: "9000001" },
      teamYears: [{ teamId: teamOf[9000101] }],
    });
    installCfbd();
    await night(t);
    expect((await holderOf(t, "cfbdAthleteId", "9000001"))?._id).toBe(dexter);
    expect((await t.run(async (ctx) => ctx.db.get(dexter)))?.teamYears).toEqual([
      { teamId: teamOf[9000101], fromYear: S, toYear: S },
    ]);
  });

  test("a dated stint is untouched; two undated stints are both left alone and nothing is added", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    // Ignatius: a dated stint already covers S, beside an undated one: not filled.
    const ignatius = await seedPlayer(t, sportId, "Ignatius Cobblestone", {
      slots: { cfbdAthleteId: "9100060" },
      teamYears: [{ teamId: teamOf[9000101], fromYear: 2024, toYear: S }, { teamId: teamOf[9000101] }],
    });
    // Philippa: two undated stints of the team: nothing is filled, nothing added.
    const philippa = await seedPlayer(t, sportId, "Philippa Quillon", {
      slots: { cfbdAthleteId: "9100061" },
      teamYears: [{ teamId: teamOf[9000102] }, { teamId: teamOf[9000102] }],
    });
    installCfbd();
    await night(t);
    const [i, p] = await t.run(async (ctx) => [await ctx.db.get(ignatius), await ctx.db.get(philippa)]);
    expect(i?.teamYears).toEqual([{ teamId: teamOf[9000101], fromYear: 2024, toYear: S }, { teamId: teamOf[9000101] }]);
    expect(p?.teamYears).toEqual([{ teamId: teamOf[9000102] }, { teamId: teamOf[9000102] }]);
  });
});

describe("collegeSync: head coaches", () => {
  test("a coach whose name an NB player holds is asked about, never linked by name, and the question carries no weeks", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const gideon = await seedPlayer(t, sportId, "Gideon Fairweather", { slots: { gsisId: "00-0090099" } });
    installCfbd();
    await night(t);
    expect(await holderOf(t, "cfbdCoachId", "9200003")).toBeNull();
    const [q] = await suggestionsOf(t, gideon);
    expect(q).toMatchObject({
      kind: "playerIdentity",
      syncSource: "cfbd",
      source: "manager",
      sourceId: { slot: "cfbdCoachId", value: "9200003" },
      rosterTeamId: teamOf[9000102],
    });
    expect(q).not.toHaveProperty("weeks");
    // No second question and no create the next night.
    await night(t);
    expect(await suggestionsOf(t, gideon)).toHaveLength(1);
    expect(await holderOf(t, "cfbdCoachId", "9200003")).toBeNull();
  });

  test("a linked coach's season extends his manager stint and raises the overlap with a playing stint", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const mavis = await seedPlayer(t, sportId, "Mavis Stonebrook", {
      slots: { cfbdCoachId: "9200005" },
      teamYears: [
        { teamId: teamOf[9000104], fromYear: 2024, toYear: S - 1, role: "manager" },
        { teamId: teamOf[9000104], fromYear: 2022, toYear: S },
      ],
    });
    installCfbd();
    await night(t);
    const row = await t.run(async (ctx) => ctx.db.get(mavis));
    expect(row?.teamYears).toContainEqual({ teamId: teamOf[9000104], fromYear: 2024, toYear: S, role: "manager" });
    expect((await suggestionsOf(t, mavis)).map((r) => [r.kind, r.syncSource])).toEqual([["managerPlayingOverlap", "cfbd"]]);
  });
});

describe("collegeSync: what fails", () => {
  test("a refused fetch writes and clears nothing, fails both passes, and runs no apply", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    await seedPlayer(t, sportId, "Rowan Pettibone", { slots: { cfbdAthleteId: "9100010" }, teamYears: [{ teamId: teamOf[9000101] }] });
    const { paths } = installCfbd({ remaining: 10 });
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    expect(paths).toEqual(["/info"]);
    const s = await state(t);
    expect(s.collegeRosters.lastRun?.outcome).toBe("failed");
    expect(s.collegeCoaches.lastRun?.outcome).toBe("failed");
    expect(s.collegeRosters.lastSuccessStartedAt).toBeUndefined();
    expect(await storedFiles(t)).toHaveLength(0);
    expect(s.collegeRosters.leaseHeldUntil).toBeUndefined();
  });

  test("a failed fetch on a real run still sweeps a resolved CFBD suggestion; a dry run does not", async () => {
    const seedResolved = async (t: T) => {
      const { sportId } = await seedWorld(t);
      const rowan = await seedPlayer(t, sportId, "Rowan Pettibone", { slots: { cfbdAthleteId: "9100010" } });
      // The suggested name is the player's own: nothing differs, so the question has resolved.
      await t.run((ctx) =>
        ctx.db.insert("mlbSyncSuggestions", {
          kind: "playerName",
          targetId: rowan,
          syncSource: "cfbd",
          season: S,
          mlbName: "Rowan Pettibone",
          updatedAt: 1_700_000_000_000,
        }),
      );
      return rowan;
    };
    const real = convexTest(schema, modules);
    const rowanReal = await seedResolved(real);
    installCfbd({ remaining: 10 });
    expect(await suggestionsOf(real, rowanReal)).toHaveLength(1);
    await night(real);
    expect((await state(real)).collegeRosters.lastRun?.outcome).toBe("failed");
    expect(await suggestionsOf(real, rowanReal)).toHaveLength(0);

    const dry = convexTest(schema, modules);
    const rowanDry = await seedResolved(dry);
    installCfbd({ remaining: 10 });
    await night(dry, { dryRun: true });
    expect(await suggestionsOf(dry, rowanDry)).toHaveLength(1);
  });

  test("a failed fetch whose sweep throws still finishes: lastRun written, lease released, failure recorded", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    // The refused fetch answers, then the flag goes off, so the sweep mutation throws its own refusal.
    installCfbd({
      fail: (p) => {
        if (p !== "/info") return false;
        vi.stubEnv("COLLEGE_SYNC_ENABLED", "false");
        return true;
      },
    });
    await night(t);
    const s = await state(t);
    expect(s.collegeRosters.lastRun?.outcome).toBe("failed");
    expect(s.collegeRosters.lastRun?.detail?.failures.join(" ")).toContain("The college football sync is off");
    expect(s.collegeRosters.leaseHeldUntil).toBeUndefined();
    expect(await storedFiles(t)).toHaveLength(0);
  });

  test("a missing key fails the night without a fetch", async () => {
    vi.stubEnv("CFBD_API_KEY", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installCfbd();
    await night(t);
    expect(fake).not.toHaveBeenCalled();
    const s = await state(t);
    expect(s.collegeRosters.lastRun?.outcome).toBe("failed");
    expect(s.collegeRosters.lastRun?.detail?.failures.join(" ")).toContain("CFBD_API_KEY is not set");
    expect(JSON.stringify(s)).not.toContain(KEY);
  });

  test("a failed /coaches read leaves the rosters written and fails the coach pass alone", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installCfbd({ fail: (p) => p.startsWith("/coaches") });
    await night(t);
    expect(await holderOf(t, "cfbdCoachId", "9200001")).toBeNull();
    expect((await holderOf(t, "cfbdAthleteId", "9000001"))?.name).toBe("Dexter Quillfeather");
    const s = await state(t);
    expect(s.collegeRosters.lastRun?.outcome).toBe("ok");
    expect(s.collegeCoaches.lastRun?.outcome).toBe("failed");
    expect(s.collegeCoaches.lastSuccessStartedAt).toBeUndefined();
    expect(s.collegeRosters.lastSuccessStartedAt).toBeDefined();
    expect(await storedFiles(t)).toHaveLength(0);
  });

  test("the lease blocks a second run: no fetch, nothing scheduled", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("footballSyncState", {
        pass: "collegeRosters",
        lease: { runId: "other", expiresAt: Date.now() + 60_000 },
      }),
    );
    const { fake } = installCfbd();
    const started = await t.action(internal.collegeSync.runNow, { dryRun: true });
    expect(started).toEqual({ started: false, reason: "Another college sync run holds the lease." });
    expect(fake).not.toHaveBeenCalled();
    expect(await scheduled(t)).toHaveLength(0);
  });

  test("a crashed run's staged blob is deleted by the next run's start", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const orphan = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["{}"]));
      await ctx.db.insert("footballSyncState", { pass: "collegeRosters", cfbdStagedBlob: { runId: "crashed", storageId } });
      return storageId;
    });
    installCfbd();
    await night(t, { dryRun: true });
    expect(await t.run((ctx) => ctx.storage.get(orphan))).toBeNull();
    expect(await storedFiles(t)).toHaveLength(0);
  });
});

describe("collegeSync: the safety stop", () => {
  test("a night whose plan passes the created threshold writes nothing until it is overridden", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    // 1,500 is the production threshold; a body of 1,501 people is the cheapest way to cross it.
    const many = Array.from({ length: 1501 }, (_, i) => ({
      id: String(9300000 + i),
      firstName: `Person${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + (Math.floor(i / 26) % 26))}${String.fromCharCode(97 + (Math.floor(i / 676) % 26))}`,
      lastName: "Fixture",
      team: "Northern Plinth",
      year: S,
    }));
    installCfbd({ bodies: { [`/roster?year=${S}`]: many } });
    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    const s = await state(t);
    expect(s.collegeRosters.lastRun?.outcome).toBe("failed");
    expect(s.collegeRosters.lastRun?.error).toContain("Safety stop");
    expect(await storedFiles(t)).toHaveLength(0);
  }, 60_000);
});

describe("collegeSync: the carry cap", () => {
  test("a night whose plan lists more new people than one step can carry fails closed and writes nothing", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const real = { ...CARRY_CAPS };
    CARRY_CAPS.planned = 6;
    try {
      const teams = ["Northern Plinth", "Pemberly Mesa", "Cragmoor State", "Mossgate", "Gadsby Union"];
      const many = teams.flatMap((team, ti) =>
        Array.from({ length: 4 }, (_, i) => ({
          id: String(9400000 + ti * 10 + i),
          firstName: `Many${"abcd"[i]}${"abcde"[ti]}`,
          lastName: "Fixture",
          team,
          year: S,
        })),
      );
      installCfbd({ bodies: { [`/roster?year=${S}`]: many } });
      const before = await snapshot(t);
      await night(t, { override: true });
      expect(await snapshot(t)).toEqual(before);
      const s = await state(t);
      expect(s.collegeRosters.lastRun?.outcome).toBe("failed");
      expect(s.collegeRosters.lastRun?.error).toContain("more than one step can carry");
      expect(await storedFiles(t)).toHaveLength(0);
    } finally {
      Object.assign(CARRY_CAPS, real);
    }
  });
});

describe("collegeSync: adversarial (NEO-772)", () => {
  const rosterPath = `/roster?year=${S}`;
  const teamsPath = `/teams?year=${S}`;
  const person = (id: string, first: string, last: string, team: string, extra: Record<string, unknown> = {}) => ({
    id,
    firstName: first,
    lastName: last,
    team,
    ...extra,
  });
  const playerRows = (t: T) => t.run(async (ctx) => ctx.db.query("players").collect());

  test("a roster row's class `year` is never the season: the stint is the night's season", async () => {
    const t = convexTest(schema, modules);
    const { teamOf } = await seedWorld(t);
    installCfbd({
      bodies: { [rosterPath]: [person("9500001", "Zed", "Yarrowby", "Northern Plinth", { year: 2031 })] },
    });
    await night(t, { override: true });
    const zed = await holderOf(t, "cfbdAthleteId", "9500001");
    expect(zed?.teamYears).toEqual([{ teamId: teamOf[9000101], fromYear: S, toYear: S }]);
  });

  test("one CFBD id listed on two teams creates one person with one stint", async () => {
    const t = convexTest(schema, modules);
    const { teamOf } = await seedWorld(t);
    installCfbd({
      bodies: {
        [rosterPath]: [
          person("9500002", "Zed", "Yarrowby", "Northern Plinth"),
          person("9500002", "Zed", "Yarrowby", "Pemberly Mesa"),
          person("9500002", "Zedd", "Yarrowby", "Mossgate"),
        ],
      },
    });
    await night(t, { override: true });
    const made = (await playerRows(t)).filter((p) => p.name.startsWith("Zed"));
    expect(made).toHaveLength(1);
    expect(made[0].teamYears).toEqual([{ teamId: teamOf[9000101], fromYear: S, toYear: S }]);
    const ids = await t.run(async (ctx) => ctx.db.query("playerSourceIds").collect());
    expect(ids.filter((r) => r.slot === "cfbdAthleteId" && r.value === "9500002")).toHaveLength(1);
  });

  test("a school string two /teams rows share matches neither: no person, no stint, no guess", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const teams = fixture("teams_2025.json") as Array<Record<string, unknown>>;
    const twin = { ...teams.find((x) => x.school === "Northern Plinth")!, id: 9000199 };
    installCfbd({
      bodies: {
        [teamsPath]: [...teams, twin],
        [rosterPath]: [
          person("9500003", "Zed", "Yarrowby", "Northern Plinth"),
          person("9500004", "Yvonne", "Marlowe", "Pemberly Mesa"),
        ],
      },
    });
    await night(t, { override: true });
    expect(await holderOf(t, "cfbdAthleteId", "9500003")).toBeNull();
    expect(await playersNamed(t, "Zed Yarrowby")).toHaveLength(0);
    // the unambiguous school beside it still works
    expect((await holderOf(t, "cfbdAthleteId", "9500004"))?.name).toBe("Yvonne Marlowe");
  });

  test("the key is in no state row, summary, suggestion or error when the host fails with it in the text", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const p = String(input instanceof Request ? input.url : input).slice(CFBD_BASE.length);
        if (p === "/info") return json({ remainingCalls: 900 });
        throw new Error(`socket hang up (Authorization: Bearer ${KEY}) for ${p}`);
      }),
    );
    await night(t, { override: true });
    const s = await state(t);
    expect(s.collegeRosters.lastRun?.outcome).toBe("failed");
    const everything = JSON.stringify([
      s,
      await t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect()),
      await t.run(async (ctx) => ctx.db.query("footballSyncState").collect()),
    ]);
    expect(everything).not.toContain(KEY);
  });

  test("NEO-822: a bridge holder whose name agrees and who already holds another CFBD id is given the second one", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    const dexter = await seedPlayer(t, sportId, "Dexter Quillfeather", {
      slots: { espnAthleteId: "9000001", cfbdAthleteId: "9199999" },
    });
    installCfbd();
    await night(t, { override: true });
    const mine = await t.run(async (ctx) =>
      (await ctx.db.query("playerSourceIds").collect()).filter((r) => r.playerId === dexter && r.slot === "cfbdAthleteId"),
    );
    expect(mine.map((r) => r.value).sort()).toEqual(["9000001", "9199999"]);
  });
});

// ---------------------------------------------------------------------------
// NEO-806: a person CFBD lists twice
// ---------------------------------------------------------------------------

describe("collegeSync: clearCollegeTwinQuestions (NEO-806)", () => {
  type AskArgs = {
    targetId: Id<"players">;
    value: string;
    name: string;
    teamId?: Id<"teams">;
    season?: number;
    reason?: "nameTie" | "holderOutsideSport";
    slot?: "cfbdAthleteId" | "espnAthleteId";
    syncSource?: "cfbd" | "nflverse";
  };
  const ask = (t: T, a: AskArgs) =>
    t.run(async (ctx) =>
      ctx.db.insert("mlbSyncSuggestions", {
        kind: "playerIdentity",
        targetId: a.targetId,
        season: a.season ?? S,
        syncSource: a.syncSource ?? "cfbd",
        reason: a.reason ?? "nameTie",
        sourceId: { slot: a.slot ?? "cfbdAthleteId", value: a.value },
        mlbName: a.name,
        otherPlayerIds: [],
        ...(a.teamId ? { rosterTeamId: a.teamId } : {}),
        updatedAt: 1_700_000_000_000,
      }),
    );
  const run = (t: T, args: { apply: boolean; cursor?: string | null; numItems?: number }) =>
    t.mutation(internal.mlbSyncSuggestions.clearCollegeTwinQuestions, {
      confirm: "BULK_LOAD",
      apply: args.apply,
      cursor: args.cursor ?? null,
      numItems: args.numItems ?? 50,
    });
  const openIds = async (t: T) =>
    (await suggestionsOf(t)).flatMap((r) => (r.kind === "playerIdentity" && r.sourceId ? [r.sourceId.value] : [])).sort();

  beforeEach(() => {
    vi.stubEnv("ALLOW_BULK_LOAD", "true");
  });

  /** One doubled person on an NFL-id holder (the bridged id 9000001 and its twin 9000099), then decoys. */
  async function seedPair(t: T) {
    const { sportId, teamOf } = await seedWorld(t);
    const target = await seedPlayer(t, sportId, "Dexter Quillfeather", { slots: { espnAthleteId: "9000001", gsisId: "00-0090001" } });
    const team = teamOf[9000101];
    await ask(t, { targetId: target, value: "9000001", name: "Dexter Quillfeather", teamId: team });
    await ask(t, { targetId: target, value: "9000099", name: "Dexter Quillfeather", teamId: team });
    return { sportId, teamOf, target, team };
  }

  /** Two questions on a decoy target; `shape` bends one thing about them. */
  async function decoyPair(
    t: T,
    sportId: Id<"selectorOptions">,
    team: Id<"teams">,
    ids: [string, string],
    tweak: {
      slots?: Partial<Record<PlayerSourceSlot, string>>;
      name?: string;
      second?: Partial<AskArgs>;
      both?: Partial<AskArgs>;
    },
  ) {
    const name = tweak.name ?? "Corbin Hatherley";
    const target = await seedPlayer(t, sportId, "Corbin Hatherley", {
      slots: tweak.slots ?? { espnAthleteId: ids[0], gsisId: "00-0090002" },
    });
    await ask(t, { targetId: target, value: ids[0], name, teamId: team, ...tweak.both });
    await ask(t, { targetId: target, value: ids[1], name, teamId: team, ...tweak.both, ...tweak.second });
    return target;
  }

  test("apply:true deletes the qualifying pair and leaves every look-alike", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf, team } = await seedPair(t);
    // Each decoy has its own ids, so a survivor names the case that was kept.
    await decoyPair(t, sportId, team, ["9000201", "9000202"], { slots: { espnAthleteId: "9000201" } }); // no gsisId
    await decoyPair(t, sportId, team, ["9000211", "9000212"], { name: "Somebody Else" }); // names disagree
    await decoyPair(t, sportId, team, ["9000221", "9000222"], { both: { reason: "holderOutsideSport" } }); // reason
    await decoyPair(t, sportId, team, ["9000231", "9000232"], { both: { slot: "espnAthleteId" } }); // slot
    await decoyPair(t, sportId, team, ["9000241", "9000242"], { both: { syncSource: "nflverse" } }); // source
    await decoyPair(t, sportId, team, ["9000251", "9000252"], { second: { season: S - 1 } }); // other season
    await decoyPair(t, sportId, team, ["9000261", "9000262"], { second: { teamId: teamOf[9000102] } }); // other team
    await decoyPair(t, sportId, team, ["9000271", "9000272"], { slots: { espnAthleteId: "9000999", gsisId: "00-0090003" } }); // no member holds the bridged id
    // A lone question is not a pair.
    const lone = await seedPlayer(t, sportId, "Marlo Fenwick", { slots: { espnAthleteId: "9000301", gsisId: "00-0090009" } });
    await ask(t, { targetId: lone, value: "9000301", name: "Marlo Fenwick", teamId: team });
    const before = await openIds(t);
    expect(before).toHaveLength(2 + 16 + 1);

    const listed = await run(t, { apply: false });
    expect(listed.rows.map((r) => [r.cfbdId, r.deleted])).toEqual([
      ["9000001", false],
      ["9000099", false],
    ]);
    expect(await openIds(t)).toEqual(before);

    const done = await run(t, { apply: true });
    expect(done.rows.map((r) => r.cfbdId).sort()).toEqual(["9000001", "9000099"]);
    expect(done.rows.every((r) => r.deleted && r.season === S && r.rosterTeamId === team)).toBe(true);
    expect(await openIds(t)).toEqual(before.filter((id) => id !== "9000001" && id !== "9000099"));
  });

  test("numItems must be a whole number from 1 to 200", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    for (const numItems of [0, 201, 1.5]) {
      await expect(run(t, { apply: false, numItems })).rejects.toThrow(/numItems must be a whole number from 1 to 200/);
    }
    await expect(run(t, { apply: false, numItems: 200 })).resolves.toMatchObject({ isDone: true });
  });

  test("paged one row at a time, each group row is listed once and deleted, never a half group", async () => {
    const t = convexTest(schema, modules);
    const { sportId, team } = await seedPair(t);
    // A second doubled person and a lone decoy between them, so the pages interleave.
    const second = await seedPlayer(t, sportId, "Marlo Fenwick", { slots: { espnAthleteId: "9000401", gsisId: "00-0090004" } });
    await ask(t, { targetId: second, value: "9000401", name: "Marlo Fenwick", teamId: team });
    await decoyPair(t, sportId, team, ["9000501", "9000502"], { name: "Somebody Else" });
    await ask(t, { targetId: second, value: "9000499", name: "Marlo Fenwick", teamId: team });

    for (const apply of [false, true]) {
      const listed: string[] = [];
      let cursor: string | null = null;
      for (let pages = 0; pages < 20; pages++) {
        const page = await run(t, { apply, cursor, numItems: 1 });
        listed.push(...page.rows.map((r) => r.cfbdId));
        if (page.isDone) break;
        cursor = page.continueCursor;
        if (apply) {
          // After a page, no target is left holding part of a group.
          const left = await openIds(t);
          const has = (id: string) => left.includes(id);
          expect(has("9000001")).toBe(has("9000099"));
          expect(has("9000401")).toBe(has("9000499"));
        }
      }
      expect(listed.sort()).toEqual(["9000001", "9000099", "9000401", "9000499"]);
    }
    expect(await openIds(t)).toEqual(["9000501", "9000502"]);
  });
});

describe("collegeSync: a same-name pair across a call boundary (NEO-806)", () => {
  /** 28 other people, the NFL-id person first and his twin last: 29 rows between them. */
  const rosterWithFarTwin = () => {
    const row = (id: string, first: string, last: string) => ({ id, firstName: first, lastName: last, team: "Northern Plinth", year: S });
    const fillers = Array.from({ length: 28 }, (_, i) => row(String(9000300 + i), `Filler${String.fromCharCode(97 + (i % 26))}${i}`, `Rosterman${i}`));
    return [row("9000001", "Dexter", "Quillfeather"), ...fillers, row("9000099", "Dexter", "Quillfeather")];
  };

  test("the twin 25 rows away still adds no player and raises no question, on the first night and the next", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const dexter = await seedPlayer(t, sportId, "Dexter Quillfeather", { slots: { espnAthleteId: "9000001", gsisId: "00-0090001" } });
    installCfbd({ bodies: { [`/roster?year=${S}`]: rosterWithFarTwin() } });
    await night(t);
    expect((await holderOf(t, "cfbdAthleteId", "9000001"))?._id).toBe(dexter);
    expect(await holderOf(t, "cfbdAthleteId", "9000099")).toBeNull();
    expect(await playersNamed(t, "Dexter Quillfeather")).toHaveLength(1);
    expect(await suggestionsOf(t, dexter)).toEqual([]);
    expect(await questionsAboutCfbdId(t, "9000099")).toEqual([]);
    expect((await t.run(async (ctx) => ctx.db.get(dexter)))?.teamYears).toEqual([{ teamId: teamOf[9000101], fromYear: S, toYear: S }]);
    // The fillers were written: the sync really ran past the first call.
    expect(await playersNamed(t, "Fillera0 Rosterman0")).toHaveLength(1);

    await night(t);
    expect(await playersNamed(t, "Dexter Quillfeather")).toHaveLength(1);
    expect(await holderOf(t, "cfbdAthleteId", "9000099")).toBeNull();
    expect(await suggestionsOf(t, dexter)).toEqual([]);
    expect(await questionsAboutCfbdId(t, "9000099")).toEqual([]);
  });
});

describe("collegeSync: a head coach CFBD gives a new id (NEO-817)", () => {
  // The fixtures list Mossgate's coach Mavis Stonebrook as 9200005 (12 games)
  // and a zero-game row, Lemuel Hartwhistle 9200006, on the same team.
  const OLD = "9200050";
  const NEW = "9200005";
  const ZERO_GAME = "9200006";

  async function mavis(
    t: T,
    over: { slot?: string; stints?: "other" | "stale" | "playing" | "none" } = {},
  ) {
    const { sportId, teamOf } = await seedWorld(t);
    const mossgate = teamOf[9000104];
    const teamYears =
      over.stints === "other"
        ? [{ teamId: teamOf[9000101], fromYear: S - 1, toYear: S, role: "manager" as const }]
        : over.stints === "stale"
          ? [{ teamId: mossgate, fromYear: S - 4, toYear: S - 3, role: "manager" as const }]
          : over.stints === "playing"
            ? [{ teamId: mossgate, fromYear: S - 1, toYear: S }]
            : [{ teamId: mossgate, fromYear: S - 1, toYear: S, role: "manager" as const }];
    const id = await seedPlayer(t, sportId, "Mavis Stonebrook", {
      slots: { cfbdCoachId: over.slot ?? OLD },
      teamYears,
    });
    return { sportId, teamOf, mavis: id };
  }
  const coachRun = async (t: T) => (await state(t)).collegeCoaches.lastRun;
  const identityQuestions = async (t: T) =>
    (await suggestionsOf(t)).filter(
      (r) => r.kind === "playerIdentity" && r.sourceId?.slot === "cfbdCoachId" && r.sourceId.value === NEW,
    );

  test("swaps the held id for the new one with nothing else changed, asks nothing, and a second night writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { mavis: id } = await mavis(t);
    installCfbd();
    const before = await t.run((ctx) => ctx.db.get(id));
    await night(t);
    expect((await holderOf(t, "cfbdCoachId", NEW))?._id).toBe(id);
    expect(await holderOf(t, "cfbdCoachId", OLD)).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(id))).toEqual(before);
    expect(await suggestionsOf(t, id)).toHaveLength(0);
    expect((await coachRun(t))?.detail?.counts.idsSwapped).toBe(1);
    const stored = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(stored);
    expect((await coachRun(t))?.detail?.counts.idsSwapped).toBe(0);
  });

  test("a dry run writes nothing and counts the swap the apply will make", async () => {
    const t = convexTest(schema, modules);
    await mavis(t);
    installCfbd();
    const before = await snapshot(t);
    await night(t, { dryRun: true });
    expect(await snapshot(t)).toEqual(before);
    expect((await coachRun(t))?.detail?.counts.idsSwapped).toBe(1);
  });

  test("the old id on a zero-game row of the team asks (both ids are on the team); a question open about the new id is gone the night the old id leaves", async () => {
    const t = convexTest(schema, modules);
    const { mavis: id } = await mavis(t, { slot: ZERO_GAME });
    installCfbd();
    await night(t);
    expect(await holderOf(t, "cfbdCoachId", NEW)).toBeNull();
    expect((await holderOf(t, "cfbdCoachId", ZERO_GAME))?._id).toBe(id);
    const asked = await identityQuestions(t);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ sourceId: { slot: "cfbdCoachId", value: NEW } });
    expect((await coachRun(t))?.detail?.counts.idsSwapped).toBe(0);
    // The zero-game row leaves CFBD's list: the id swaps and the question is swept.
    installCfbd({ coachRows: (rows) => rows.filter((r) => r.id !== Number(ZERO_GAME)) });
    await night(t);
    expect((await holderOf(t, "cfbdCoachId", NEW))?._id).toBe(id);
    expect(await holderOf(t, "cfbdCoachId", ZERO_GAME)).toBeNull();
    expect(await identityQuestions(t)).toHaveLength(0);
    expect((await coachRun(t))?.detail?.counts.idsSwapped).toBe(1);
  });

  test("a stint on another team, one that misses the season, or a playing one asks", async () => {
    for (const stints of ["other", "stale", "playing"] as const) {
      const t = convexTest(schema, modules);
      const { mavis: id } = await mavis(t, { stints });
      installCfbd();
      await night(t);
      expect(await holderOf(t, "cfbdCoachId", NEW)).toBeNull();
      expect((await holderOf(t, "cfbdCoachId", OLD))?._id).toBe(id);
      expect(await identityQuestions(t)).toHaveLength(1);
      expect((await coachRun(t))?.detail?.counts.idsSwapped).toBe(0);
    }
  });

  test("a stint with no dates counts as covering the season", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const id = await seedPlayer(t, sportId, "Mavis Stonebrook", {
      slots: { cfbdCoachId: OLD },
      teamYears: [{ teamId: teamOf[9000104], role: "manager" }],
    });
    installCfbd();
    await night(t);
    expect((await holderOf(t, "cfbdCoachId", NEW))?._id).toBe(id);
  });

  test("two namesakes ask", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await mavis(t);
    await seedPlayer(t, sportId, "Mavis Stonebrook");
    installCfbd();
    await night(t);
    expect(await holderOf(t, "cfbdCoachId", NEW)).toBeNull();
    expect(await identityQuestions(t)).toHaveLength(1);
    expect((await coachRun(t))?.detail?.counts.idsSwapped).toBe(0);
  });

  test("a zero-game row of the team under the same name but another id ties: neither id is swapped in, on two nights", async () => {
    const t = convexTest(schema, modules);
    const { mavis: id } = await mavis(t);
    for (let night_ = 0; night_ < 2; night_++) {
      installCfbd({
        coachRows: (rows) =>
          rows.map((r) => (r.id === Number(ZERO_GAME) ? { ...r, firstName: "Mavis", lastName: "Stonebrook" } : r)),
      });
      await night(t);
      expect((await holderOf(t, "cfbdCoachId", OLD))?._id).toBe(id);
      expect(await holderOf(t, "cfbdCoachId", NEW)).toBeNull();
      expect((await coachRun(t))?.detail?.counts.idsSwapped).toBe(0);
      expect(await identityQuestions(t)).toHaveLength(1);
    }
  });

  test("a namesake too young at the season is not swapped onto: his id is left alone, no second coach is created, and it asks", async () => {
    const t = convexTest(schema, modules);
    const { mavis: id } = await mavis(t);
    await t.run((ctx) => ctx.db.patch(id, { birthYear: S - 14 }));
    installCfbd();
    await night(t);
    expect((await holderOf(t, "cfbdCoachId", OLD))?._id).toBe(id);
    // Nobody takes the incoming id: the loader creates no second Mavis for this row.
    expect(await holderOf(t, "cfbdCoachId", NEW)).toBeNull();
    expect(await playersNamed(t, "Mavis Stonebrook")).toHaveLength(1);
    const asked = await identityQuestions(t);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ reason: "holdsOtherId" });
    expect((await coachRun(t))?.detail?.counts.idsSwapped).toBe(0);
  });

  test("a call without the team's id list never swaps", async () => {
    const t = convexTest(schema, modules);
    const { mavis: id, teamOf } = await mavis(t);
    const args = {
      plan: false,
      season: S,
      teamId: teamOf[9000104],
      creates: true,
      loadStartedAt: Date.now(),
      entries: [{ coachId: Number(NEW), coachKey: NEW, name: "Mavis Stonebrook", cfbdTeamId: 9000104, games: 12 }],
    };
    await t.mutation(internal.collegeSyncWrites.applyCollegeCoaches, args);
    expect(await holderOf(t, "cfbdCoachId", NEW)).toBeNull();
    expect((await holderOf(t, "cfbdCoachId", OLD))?._id).toBe(id);
    await t.mutation(internal.collegeSyncWrites.applyCollegeCoaches, { ...args, fetchedIds: [NEW] });
    expect((await holderOf(t, "cfbdCoachId", NEW))?._id).toBe(id);
  });

  test("the college roster pass never swaps (cfbdAthleteId holds many)", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const id = await seedPlayer(t, sportId, "Rowan Pettibone", {
      slots: { cfbdAthleteId: "9100099" },
      teamYears: [{ teamId: teamOf[9000101], fromYear: S, toYear: S }],
    });
    installCfbd();
    await night(t);
    expect((await holderOf(t, "cfbdAthleteId", "9100099"))?._id).toBe(id);
    expect((await state(t)).collegeRosters.lastRun?.detail?.counts.idsSwapped ?? 0).toBe(0);
  });
});
