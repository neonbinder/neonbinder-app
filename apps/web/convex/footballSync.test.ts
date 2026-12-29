/**
 * NEO-771 (S5) — the nightly football sync end to end on convex-test, with
 * nflverse answered from the synthetic fixtures in `lib/footballSync/__fixtures__`
 * (gsis ids `00-009xxxx`, invented names; nothing real). `fetch` is stubbed:
 * no test reaches the network.
 *
 * Every test asserts the rows left behind and the `footballSyncState` summary.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId, sourceIdsOfPlayer } from "./lib/playerSourceIds";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
const S = 2026;
const ADMIN = { subject: "admin", role: "admin" };

const fixture = (name: string) =>
  fs.readFileSync(path.join(__dirname, "lib", "footballSync", "__fixtures__", name), "utf8");

// ---------------------------------------------------------------------------
// The stubbed nflverse
// ---------------------------------------------------------------------------

type Mock = {
  /** Answer this file name with a 404. */
  fail?: (file: string) => boolean;
  /** Replace a file's body. */
  bodies?: Record<string, string>;
};

function installNflverse(mock: Mock = {}) {
  const calls: string[] = [];
  const fake = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const file = url.pathname.split("/").pop() ?? "";
    calls.push(`${init?.method ?? "GET"} ${file}`);
    if (mock.fail?.(file)) return new Response("nope", { status: 404 });
    let body = mock.bodies?.[file];
    if (body === undefined) {
      if (file === `roster_${S}.csv` || file === `roster_${S - 1}.csv` || file === "games.csv") body = fixture(file);
      else return new Response("nope", { status: 404 });
    }
    return new Response(init?.method === "HEAD" ? null : body, {
      status: 200,
      headers: { "content-type": "text/csv" },
    });
  });
  vi.stubGlobal("fetch", fake);
  return { calls, fake };
}

beforeEach(() => {
  vi.stubEnv("FOOTBALL_SYNC_ENABLED", "true");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Seeds and reads
// ---------------------------------------------------------------------------

/** Every code the 2026 fixtures name, except those in `leaveOut`. */
const CODES = ["ARI", "ATL", "BAL", "CHI", "DAL", "LA", "LV"];

async function seedWorld(t: T, leaveOut: string[] = []) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Football",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    const teamOf: Record<string, Id<"teams">> = {};
    for (const code of CODES) {
      if (leaveOut.includes(code)) continue;
      const name = `Fixture ${code}`;
      teamOf[code] = await ctx.db.insert("teams", {
        name,
        nameNormalized: normalizeTeamName(name),
        sportId,
        externalIds: { nflverseTeam: code },
        lastUpdated: 1_700_000_000_000,
      });
    }
    return { sportId, teamOf };
  });
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  extra: {
    gsisId?: string;
    birthDate?: string;
    birthYear?: number;
    teamYears?: Array<{ teamId: Id<"teams">; fromYear?: number; toYear?: number; role?: "manager" }>;
  } = {},
) {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(extra.birthDate !== undefined ? { birthDate: extra.birthDate } : {}),
      ...(extra.birthYear !== undefined ? { birthYear: extra.birthYear } : {}),
      ...(extra.teamYears ? { teamYears: extra.teamYears } : {}),
      lastUpdated: 1_700_000_000_000,
    });
    if (extra.gsisId) await linkPlayerSourceId(ctx, id, "gsisId", extra.gsisId);
    return id;
  });
}

const scheduled = (t: T) => t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());

async function settle(t: T) {
  for (let i = 0; i < 200; i++) {
    await drainScheduled(t);
    const open = (await scheduled(t)).filter((s) => s.state.kind === "pending" || s.state.kind === "inProgress");
    if (open.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("The sync chain did not finish.");
}

async function night(t: T, args: { dryRun?: boolean; override?: boolean } = {}) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = await t.action(internal.footballSync.runNow, args);
  await settle(t);
  return started;
}

const state = async (t: T) => {
  const rows = await t.query(internal.footballSyncWrites.readState, {});
  return Object.fromEntries(rows.map((r) => [r.pass, r]));
};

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

const holderOf = (t: T, slot: "gsisId" | "espnAthleteId" | "nflverseCoach", value: string) =>
  t.run(async (ctx) => {
    const rows = await ctx.db
      .query("playerSourceIds")
      .withIndex("by_slot_and_value", (q) => q.eq("slot", slot).eq("value", value))
      .collect();
    return rows.length === 1 ? await ctx.db.get(rows[0].playerId) : null;
  });

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("footballSync: the flag", () => {
  test("flag off: the cron entry starts nothing and fetches nothing", async () => {
    vi.stubEnv("FOOTBALL_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const { fake } = installNflverse();
    const started = await t.action(internal.footballSync.nightly, {});
    expect(started).toEqual({ started: false, reason: "FOOTBALL_SYNC_ENABLED is not true." });
    await settle(t);
    expect(fake).not.toHaveBeenCalled();
    expect(await scheduled(t)).toHaveLength(0);
    const real = await t.action(internal.footballSync.runNow, {});
    expect(real.started).toBe(false);
    expect(fake).not.toHaveBeenCalled();
  });
});

describe("footballSync: a night", () => {
  test("a dry run writes nothing but its summary, flag or no flag", async () => {
    vi.stubEnv("FOOTBALL_SYNC_ENABLED", "");
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    await seedPlayer(t, sportId, "Marlo Zinnwald", {
      gsisId: "00-0090002",
      teamYears: [{ teamId: teamOf.BAL, fromYear: 2024 }],
    });
    installNflverse();
    const before = await snapshot(t);
    const started = await night(t, { dryRun: true });
    expect(started.started).toBe(true);
    expect(await snapshot(t)).toEqual(before);
    const s = await state(t);
    expect(s.nflRosters.lastRun?.outcome).toBe("ok");
    expect(s.nflRosters.lastRun?.detail?.dryRun).toBe(true);
    // The plan saw the work it would do.
    expect(s.nflRosters.lastRun?.counts.created).toBeGreaterThan(0);
    expect(s.nflRosters.lastSuccessStartedAt).toBeUndefined();
  });

  test("first night: creates and links the roster and its head coaches; a rerun writes nothing", async () => {
    const t = convexTest(schema, modules);
    const { teamOf } = await seedWorld(t);
    installNflverse();
    const started = await night(t);
    expect(started.started).toBe(true);
    const s = await state(t);
    expect(s.nflRosters.lastRun?.outcome).toBe("ok");
    expect(s.nflCoaches.lastRun?.outcome).toBe("ok");
    // F3: the season the night read is kept, for the take-off to undo.
    expect(s.nflRosters.lastRun?.season).toBe(S);

    // A roster person: created, linked by gsis id and by espn id, one {S,S} stint.
    const dexter = await holderOf(t, "gsisId", "00-0090001");
    expect(dexter?.name).toBe("Dexter Quillfeather");
    expect(dexter?.birthDate).toBe("1999-03-14");
    expect(dexter?.teamYears).toEqual([{ teamId: teamOf.ATL, fromYear: S, toYear: S }]);
    expect((await holderOf(t, "espnAthleteId", "9000001"))?._id).toBe(dexter?._id);
    // No espn id: linked by gsis id only.
    expect((await holderOf(t, "gsisId", "00-0090003"))?.name).toBe("Orville Brantwhistle");
    // Two people of one name and different birth dates: two rows.
    const ruperts = await t.run(async (ctx) =>
      (await ctx.db.query("players").collect()).filter((p) => p.name === "Rupert Glimmerstone"),
    );
    expect(ruperts).toHaveLength(2);

    // A head coach of a played 2026 game: created with a head-coach stint and the coach slot.
    const coach = await holderOf(t, "nflverseCoach", "Gideon Fairweather");
    expect(coach?.teamYears).toEqual([{ teamId: teamOf.ATL, fromYear: S, toYear: S, role: "manager" }]);
    // A coach named only on an unplayed game is never written.
    expect(await holderOf(t, "nflverseCoach", "Ottoline Brightwater")).toBeNull();

    const before = await snapshot(t);
    await night(t);
    expect(await snapshot(t)).toEqual(before);
    const again = await state(t);
    for (const pass of ["nflRosters", "nflCoaches"] as const) {
      const c = again[pass].lastRun?.counts;
      expect(again[pass].lastRun?.outcome).toBe("ok");
      expect(c?.created).toBe(0);
      expect(c?.updated).toBe(0);
      expect(c?.raised).toBe(0);
    }
  });
});

describe("footballSync: rosters on rows NB already holds", () => {
  test("a CUT row ends the open stint at S; a missing row closes nothing", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const marlo = await seedPlayer(t, sportId, "Marlo Zinnwald", {
      gsisId: "00-0090002",
      birthDate: "1998-08-30",
      teamYears: [{ teamId: teamOf.BAL, fromYear: 2024 }],
    });
    // Winslow is in no 2026 roster: his open stint stays open.
    const winslow = await seedPlayer(t, sportId, "Winslow Gradley", {
      gsisId: "00-0090011",
      teamYears: [{ teamId: teamOf.DAL, fromYear: 2023 }],
    });
    installNflverse();
    await night(t);
    const [m, w] = await t.run(async (ctx) => [await ctx.db.get(marlo), await ctx.db.get(winslow)]);
    expect(m?.teamYears).toEqual([{ teamId: teamOf.BAL, fromYear: 2024, toYear: S }]);
    expect(w?.teamYears).toEqual([{ teamId: teamOf.DAL, fromYear: 2023 }]);
    expect((await state(t)).nflRosters.lastRun?.detail?.counts.stintsEnded).toBe(1);
  });

  test("a held player's season extends his stint; a different birth date and name become nflverse questions", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const dex = await seedPlayer(t, sportId, "Dex Quillfeather", {
      gsisId: "00-0090001",
      birthDate: "1999-03-15",
      birthYear: 1999,
      teamYears: [{ teamId: teamOf.ATL, fromYear: 2024, toYear: S - 1 }],
    });
    installNflverse();
    await night(t);
    const row = await t.run(async (ctx) => ctx.db.get(dex));
    expect(row?.name).toBe("Dex Quillfeather");
    expect(row?.birthDate).toBe("1999-03-15");
    expect(row?.teamYears).toEqual([{ teamId: teamOf.ATL, fromYear: 2024, toYear: S }]);
    const asked = await t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => r.targetId === dex),
    );
    expect(asked.map((r) => [r.kind, r.syncSource]).sort()).toEqual([
      ["playerBirthDate", "nflverse"],
      ["playerName", "nflverse"],
    ]);
  });

  test("the ESPN id bridge: an NB player holding the row's espn id and the same name is that person", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const tobias = await seedPlayer(t, sportId, "Tobias Fennimore");
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, tobias, "espnAthleteId", "9000004");
    });
    installNflverse();
    await night(t);
    expect((await holderOf(t, "gsisId", "00-0090004"))?._id).toBe(tobias);
    const row = await t.run(async (ctx) => ctx.db.get(tobias));
    expect(row?.teamYears).toEqual([{ teamId: teamOf.DAL, fromYear: S, toYear: S }]);
    const tobiases = await t.run(async (ctx) =>
      (await ctx.db.query("players").collect()).filter((p) => p.name === "Tobias Fennimore"),
    );
    expect(tobiases).toHaveLength(1);
  });
});

// NEO-1033: a CFL club has no nflverse code, so the NFL name link must not read
// it as part of the NFL world. The CFL league's level is `international` for
// exactly this reason.
describe("footballSync: an NFL roster man with a CFL stint (NEO-1033)", () => {
  async function seedCflCareer(level: "international" | "major") {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const club = await t.run(async (ctx) => {
      const leagueId = await ctx.db.insert("leagues", {
        name: "Canadian Football League",
        nameNormalized: "canadian football league",
        sportId,
        level,
        lastUpdated: 1_700_000_000_000,
      });
      return ctx.db.insert("teams", {
        name: "Brightwater Larks",
        nameNormalized: normalizeTeamName("Brightwater Larks"),
        sportId,
        leagueId,
        externalIds: { cflTeamId: "990001" },
        lastUpdated: 1_700_000_000_000,
      });
    });
    const dexter = await seedPlayer(t, sportId, "Dexter Quillfeather", {
      birthYear: 1999,
      teamYears: [{ teamId: club, fromYear: S - 1, toYear: S - 1 }],
    });
    installNflverse();
    await night(t);
    const namesakes = await t.run(async (ctx) =>
      (await ctx.db.query("players").collect()).filter((p) => p.name === "Dexter Quillfeather"),
    );
    return { t, dexter, club, teamOf, namesakes };
  }

  test("still links by name: the id is attached, the season added, nothing asked", async () => {
    const { t, dexter, club, teamOf, namesakes } = await seedCflCareer("international");
    expect((await holderOf(t, "gsisId", "00-0090001"))?._id).toBe(dexter);
    expect(namesakes).toHaveLength(1);
    expect(namesakes[0].teamYears).toEqual(
      expect.arrayContaining([
        { teamId: club, fromYear: S - 1, toYear: S - 1 },
        { teamId: teamOf.ATL, fromYear: S, toYear: S },
      ]),
    );
    const asked = await t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => r.targetId === dexter),
    );
    expect(asked).toEqual([]);
  });

  test("control: at level major the same stint would hold him back", async () => {
    const { t, dexter } = await seedCflCareer("major");
    expect((await holderOf(t, "gsisId", "00-0090001"))?._id).not.toBe(dexter);
  });
});

// NEO-772 (P10): the bridge also reads the row's espn_id in `cfbdAthleteId`,
// because CFBD's athlete id is ESPN's: a player the college night made is found.
describe("footballSync: the id bridge's CFBD half (P10)", () => {
  const slotsOf = (t: T, id: Id<"players">) =>
    t.run(async (ctx) =>
      (await ctx.db.query("playerSourceIds").collect())
        .filter((r) => r.playerId === id)
        .map((r) => `${r.slot}:${r.value}`)
        .sort(),
    );

  test("an espn_id equal to a college-only player's cfbdAthleteId, with the name agreeing, adopts him", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const tobias = await seedPlayer(t, sportId, "Tobias Fennimore");
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, tobias, "cfbdAthleteId", "9000004");
    });
    installNflverse();
    await night(t);
    expect((await holderOf(t, "gsisId", "00-0090004"))?._id).toBe(tobias);
    expect((await t.run(async (ctx) => ctx.db.get(tobias)))?.teamYears).toEqual([
      { teamId: teamOf.DAL, fromYear: S, toYear: S },
    ]);
    expect(await slotsOf(t, tobias)).toEqual(["cfbdAthleteId:9000004", "espnAthleteId:9000004", "gsisId:00-0090004"]);
    expect(
      await t.run(async (ctx) => (await ctx.db.query("players").collect()).filter((p) => p.name === "Tobias Fennimore")),
    ).toHaveLength(1);
  });

  test("a college-only holder whose name disagrees is a question, never an adopt", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    const other = await seedPlayer(t, sportId, "Tobias Wrenfield");
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, other, "cfbdAthleteId", "9000004");
    });
    installNflverse();
    await night(t);
    expect(await holderOf(t, "gsisId", "00-0090004")).toBeNull();
    const asked = await t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => r.targetId === other),
    );
    expect(asked).toEqual([
      expect.objectContaining({
        kind: "playerIdentity",
        syncSource: "nflverse",
        reason: "nameTie",
        sourceId: { slot: "gsisId", value: "00-0090004" },
      }),
    ]);
  });

  test("two distinct holders of the id (one ESPN, one CFBD) are a question listing both, never the first", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    const a = await seedPlayer(t, sportId, "Tobias Fennimore");
    const b = await seedPlayer(t, sportId, "Tobias Fennimore");
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, a, "espnAthleteId", "9000004");
      await linkPlayerSourceId(ctx, b, "cfbdAthleteId", "9000004");
    });
    installNflverse();
    await night(t);
    expect(await holderOf(t, "gsisId", "00-0090004")).toBeNull();
    const [low, high] = [a, b].sort((x, y) => String(x).localeCompare(String(y)));
    // The fixture's coach questions are not this id's: keep the gsis one.
    const ofThisId = (rows: Array<{ kind: string; sourceId?: { slot: string; value: string } }>) =>
      rows.filter((r) => r.kind === "playerIdentity" && r.sourceId?.slot === "gsisId" && r.sourceId.value === "00-0090004");
    const asked = ofThisId(await t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect()));
    expect(asked).toEqual([
      expect.objectContaining({
        targetId: low,
        otherPlayerIds: [high],
        syncSource: "nflverse",
        reason: "nameTie",
        sourceId: { slot: "gsisId", value: "00-0090004" },
      }),
    ]);
    // Asked once: the open question holds him back the next night.
    await night(t);
    expect(ofThisId(await t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect()))).toHaveLength(1);
    expect(await holderOf(t, "gsisId", "00-0090004")).toBeNull();
  });
});

describe("footballSync: the ESPN id bridge outside football (F5)", () => {
  test("an ESPN holder outside football is asked about as outside the sport, never adopted", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    const baseballId = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        platformData: {},
        children: [],
        lastUpdated: 1_700_000_000_000,
      }),
    );
    const tobias = await seedPlayer(t, baseballId, "Tobias Fennimore");
    await t.run(async (ctx) => {
      await linkPlayerSourceId(ctx, tobias, "espnAthleteId", "9000004");
    });
    installNflverse();
    await night(t);
    expect((await state(t)).nflRosters.lastRun?.outcome).toBe("ok");
    expect(await holderOf(t, "gsisId", "00-0090004")).toBeNull();
    const row = await t.run(async (ctx) => ctx.db.get(tobias));
    expect(row?.teamYears).toBeUndefined();
    const asked = await t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => r.targetId === tobias),
    );
    expect(asked).toEqual([
      expect.objectContaining({
        kind: "playerIdentity",
        syncSource: "nflverse",
        reason: "holderOutsideSport",
        sourceId: { slot: "espnAthleteId", value: "9000004" },
        otherPlayerIds: [],
      }),
    ]);
  });
});

describe("footballSync: head coaches the loader decides (F2)", () => {
  test("a coach create carries no decision: the loader's own rule holds a second string for the same name", async () => {
    const t = convexTest(schema, modules);
    const { teamOf } = await seedWorld(t);
    const entry = (coach: string) => ({ coach, firstWeek: 1, lastWeek: 1, games: 1 });
    const res = await t.mutation(internal.footballSyncWrites.applyCoaches, {
      plan: false,
      season: S,
      teamId: teamOf.ATL,
      teamCode: "ATL",
      loadStartedAt: Date.now(),
      entries: [entry("Hollis Tamberlane"), entry("Hollis  Tamberlane")],
    });
    const hollises = await t.run(async (ctx) =>
      (await ctx.db.query("players").collect()).filter(
        (p) => p.nameNormalized === normalizePlayerName("Hollis Tamberlane"),
      ),
    );
    // Old code forced a create for each string: two players of one name.
    expect(hollises).toHaveLength(1);
    expect(res.counts.playersCreated).toBe(1);
    expect(res.counts.held).toBe(1);
  });
});

describe("footballSync: what waits and what fails", () => {
  test("a code no NB team holds waits: its rows are not written and the code is listed", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t, ["LA"]);
    installNflverse();
    await night(t);
    expect(await holderOf(t, "gsisId", "00-0090006")).toBeNull();
    expect(await holderOf(t, "gsisId", "00-0090010")).toBeNull();
    expect((await holderOf(t, "gsisId", "00-0090001"))?.name).toBe("Dexter Quillfeather");
    const r = (await state(t)).nflRosters.lastRun;
    expect(r?.outcome).toBe("ok");
    expect(r?.detail?.counts.teamsWaiting).toBe(1);
    expect(r?.detail?.failures.join(" ")).toContain("Waiting: no single NB team holds nflverse code(s) LA");
  });

  test("a failed games.csv read writes no coach and leaves the rosters written", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNflverse({ fail: (file) => file === "games.csv" });
    await night(t);
    expect(await holderOf(t, "nflverseCoach", "Gideon Fairweather")).toBeNull();
    expect((await holderOf(t, "gsisId", "00-0090001"))?.name).toBe("Dexter Quillfeather");
    const s = await state(t);
    expect(s.nflRosters.lastRun?.outcome).toBe("ok");
    expect(s.nflCoaches.lastRun?.outcome).toBe("failed");
    // Each pass keeps its own success mark: the failed one does not move.
    expect(s.nflCoaches.lastSuccessStartedAt).toBeUndefined();
    expect(s.nflRosters.lastSuccessStartedAt).toBeDefined();
  });
});

describe("footballSync: a failed season read", () => {
  test("fails the coach pass as it fails the roster pass, and writes nothing", async () => {
    const t = convexTest(schema, modules);
    await seedWorld(t);
    installNflverse({ fail: (file) => file.startsWith("roster_") });
    const before = await snapshot(t);
    await night(t);
    expect((await snapshot(t)).players).toEqual(before.players);
    const s = await state(t);
    expect(s.nflRosters.lastRun?.outcome).toBe("failed");
    expect(s.nflCoaches.lastRun?.outcome).toBe("failed");
    expect(s.nflCoaches.lastRun?.detail?.failures.join(" ")).toContain("season read failed");
    expect(s.nflCoaches.lastSuccessStartedAt).toBeUndefined();
  });
});

describe("footballSync: head coaches", () => {
  test("a coach whose name an NB player holds is asked about once, never linked by name; approving links him", async () => {
    const t = convexTest(schema, modules);
    const { sportId, teamOf } = await seedWorld(t);
    const gideon = await seedPlayer(t, sportId, "Gideon Fairweather", {
      teamYears: [{ teamId: teamOf.BAL, fromYear: 2004, toYear: 2010 }],
    });
    installNflverse();
    await night(t);
    expect(await holderOf(t, "nflverseCoach", "Gideon Fairweather")).toBeNull();
    const questions = await t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => r.kind === "playerIdentity"),
    );
    const q = questions.find((r) => r.targetId === gideon);
    expect(q).toMatchObject({
      syncSource: "nflverse",
      source: "manager",
      sourceId: { slot: "nflverseCoach", value: "Gideon Fairweather" },
      rosterTeamId: teamOf.ATL,
      weeks: { first: 1, last: 1 },
    });
    // The open question holds the coach back on the next night: no second question, no create.
    await night(t);
    expect(
      (await t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect())).filter(
        (r) => r.kind === "playerIdentity" && r.targetId === gideon,
      ),
    ).toHaveLength(1);

    const res = await t
      .withIdentity(ADMIN)
      .mutation(api.mlbSyncSuggestions.approve, { suggestionId: q!._id, choice: gideon });
    expect(res.status).toBe("approved");
    expect((await holderOf(t, "nflverseCoach", "Gideon Fairweather"))?._id).toBe(gideon);
    const row = await t.run(async (ctx) => ctx.db.get(gideon));
    expect(row?.teamYears).toContainEqual({ teamId: teamOf.ATL, fromYear: S, toYear: S, role: "manager" });

    // Linked: the next night writes nothing for him.
    const before = await snapshot(t);
    await night(t);
    expect((await snapshot(t)).players).toEqual(before.players);
  });
});

// ---------------------------------------------------------------------------
// NEO-817: a person whose nflverse id (or coach key) changed takes the newest
// one. The nightly takes it when the rule's every condition holds
// (`lib/newestId.ts`) and asks as before otherwise. Names and ids are the
// fixtures' invented ones.
// ---------------------------------------------------------------------------

describe("footballSync: the newest id (NEO-817)", () => {
  type Years = NonNullable<Parameters<typeof seedPlayer>[3]>["teamYears"];
  type Seeded = Awaited<ReturnType<typeof seedWorld>>;
  const idsOf = (t: T, id: Id<"players">) => t.run((ctx) => sourceIdsOfPlayer(ctx, id));
  const getPlayer = (t: T, id: Id<"players">) => t.run((ctx) => ctx.db.get(id));
  const identities = (t: T) =>
    t.run(async (ctx) => (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => r.kind === "playerIdentity"));
  const setYears = (t: T, id: Id<"players">, teamYears: Years) =>
    t.run((ctx) => ctx.db.patch(id, { teamYears: teamYears as Doc<"players">["teamYears"] }));
  const swaps = async (t: T, pass: "nflRosters" | "nflCoaches") => ({
    apply: (await state(t))[pass].lastRun?.detail?.counts.idsSwapped ?? 0,
    plan: (await state(t))[pass].lastRun?.detail?.planCounts?.idsSwapped ?? 0,
  });

  // The roster person: Quentin Vossberg, ATL; the file's id is NEW, NB holds OLD.
  const NEW = "00-0090012";
  const OLD = "00-0090112";
  const NAME = "Quentin Vossberg";
  const lineOf = (csv: string, gsis: string) => csv.split("\n").find((l) => l.includes(gsis))!;
  /** The 2026 roster with extra lines for Quentin under other ids (and optionally another name). */
  const rosterWith = (...extra: Array<{ gsis: string; espn?: string; name?: string }>) => {
    const csv = fixture("roster_2026.csv");
    const base = lineOf(csv, NEW);
    const added = extra.map((e) => {
      let line = base.replace(NEW, e.gsis);
      if (e.espn !== undefined) line = line.replace("9000012", e.espn);
      if (e.name !== undefined) line = line.replace(NAME, e.name);
      return line;
    });
    return csv.replace(/\n$/, "") + "\n" + added.join("\n") + "\n";
  };
  async function seedQuentin(t: T, years: (w: Seeded) => Years, extra: { birthYear?: number; espn?: boolean } = {}) {
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, NAME, {
      gsisId: OLD,
      birthDate: "1998-06-21",
      birthYear: extra.birthYear ?? 1998,
      teamYears: years(w),
    });
    await t.run((ctx) => ctx.db.patch(id, { aliases: ["Q. Vossberg"] }));
    // His own ESPN id too (the row's espn_id), as a player the sync has already seen holds it.
    if (extra.espn !== false) await t.run((ctx) => linkPlayerSourceId(ctx, id, "espnAthleteId", "9000012"));
    return { w, id };
  }
  const atl = (w: Seeded): Years => [{ teamId: w.teamOf.ATL, fromYear: 2025, toYear: 2026 }];

  describe("a roster person with an nflverse question already open", () => {
    test("takes the new id; the question is gone after one night; nothing else on him changes", async () => {
      const t = convexTest(schema, modules);
      const { w, id } = await seedQuentin(t, (x) => [{ teamId: x.teamOf.ATL, fromYear: 2023, toYear: 2024 }]);
      installNflverse();
      await night(t);
      const open = (await identities(t)).filter((r) => r.targetId === id);
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ syncSource: "nflverse", sourceId: { slot: "gsisId", value: NEW } });
      expect((await idsOf(t, id)).gsisId).toBe(OLD);

      await setYears(t, id, atl(w));
      const before = (await getPlayer(t, id))!;
      const count = (await t.run((ctx) => ctx.db.query("players").collect())).length;
      installNflverse();
      await night(t);

      expect((await idsOf(t, id)).gsisId).toBe(NEW);
      expect(await holderOf(t, "gsisId", OLD)).toBeNull();
      expect((await identities(t)).filter((r) => r.targetId === id)).toEqual([]);
      const { lastUpdated: _a, ...was } = before;
      const { lastUpdated: _b, ...now } = (await getPlayer(t, id))!;
      expect(now).toEqual(was);
      expect((await t.run((ctx) => ctx.db.query("players").collect())).length).toBe(count);
      expect(await swaps(t, "nflRosters")).toEqual({ apply: 1, plan: 1 });
      expect((await state(t)).nflRosters.lastRun?.counts.cleared).toBeGreaterThanOrEqual(1);
    });

    test("a second night writes nothing; a dry run writes nothing and counts the swap it would make", async () => {
      const t = convexTest(schema, modules);
      await seedQuentin(t, atl);
      installNflverse();
      const first = await snapshot(t);
      await night(t, { dryRun: true });
      expect(await snapshot(t)).toEqual(first);
      expect((await swaps(t, "nflRosters")).apply).toBe(1);
      await night(t);
      const after = await snapshot(t);
      installNflverse();
      await night(t);
      expect(await snapshot(t)).toEqual(after);
      expect(await swaps(t, "nflRosters")).toEqual({ apply: 0, plan: 0 });
    });
  });

  describe("a roster person it does not swap: asks as before", () => {
    type Case = {
      title: string;
      years?: (w: Seeded) => Years;
      roster?: string;
      birthYear?: number;
      espn?: boolean;
      extra?: (t: T, w: Seeded) => Promise<unknown>;
    };
    const cases: Case[] = [
      { title: "the old id is on the team's roster the same night", roster: rosterWith({ gsis: OLD, espn: "9000112" }) },
      {
        // The row is dropped by the name filter, but it was fetched: it counts.
        title: "the old id is on the team's file under an unusable name",
        roster: rosterWith({ gsis: OLD, espn: "9000112", name: "Overlong ".repeat(40).trim() }),
      },
      { title: "his career has no stint on this team", years: (w) => [{ teamId: w.teamOf.BAL, fromYear: 2025, toYear: 2026 }] },
      { title: "his stint ended before the season", years: (w) => [{ teamId: w.teamOf.ATL, fromYear: 2023, toYear: 2024 }] },
      {
        title: "his stint on this team is a manager stint",
        years: (w) => [{ teamId: w.teamOf.ATL, fromYear: 2025, toYear: 2026, role: "manager" }],
      },
      { title: "birth years conflict", birthYear: 1990 },
      { title: "another player of his name exists", extra: async (t, w) => seedPlayer(t, w.sportId, NAME, { birthYear: 1999 }) },
      {
        title: "the row's espn id is held in a bridge slot by a different player",
        espn: false,
        extra: async (t, w) => {
          const other = await seedPlayer(t, w.sportId, "Ottilie Bramblecote");
          await t.run((ctx) => linkPlayerSourceId(ctx, other, "espnAthleteId", "9000012"));
        },
      },
    ];
    test.each(cases)("$title", async ({ years, roster, birthYear, espn, extra }) => {
      const t = convexTest(schema, modules);
      const { w, id } = await seedQuentin(t, years ?? atl, {
        ...(birthYear !== undefined ? { birthYear } : {}),
        ...(espn !== undefined ? { espn } : {}),
      });
      if (extra) await extra(t, w);
      installNflverse(roster !== undefined ? { bodies: { "roster_2026.csv": roster } } : {});
      await night(t);
      expect((await idsOf(t, id)).gsisId).toBe(OLD);
      expect((await holderOf(t, "gsisId", NEW))?._id).not.toBe(id);
      expect(await swaps(t, "nflRosters")).toEqual({ apply: 0, plan: 0 });
    });
  });

  // ---- ids on one team in different write chunks (25 rows a call) ----

  /** The 2026 file without Quentin's own line, with ATL rows appended in this order: [gsis, name] (ids and ESPN ids invented, distinct). */
  const rosterOrdered = (rows: ReadonlyArray<readonly [gsis: string, name: string]>) => {
    const csv = fixture("roster_2026.csv");
    const base = lineOf(csv, NEW);
    const kept = csv.replace(/\n$/, "").split("\n").filter((l) => !l.includes(NEW));
    const added = rows.map(([gsis, name], i) =>
      base.replace(NEW, gsis).replace("9000012", `95${String(i).padStart(5, "0")}`).replace(NAME, name),
    );
    return [...kept, ...added].join("\n") + "\n";
  };
  const fillers = Array.from({ length: 28 }, (_, i): [string, string] => [
    `00-0095${String(i).padStart(3, "0")}`,
    `Fixture Filler${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`,
  ]);
  const A = "00-0090201";
  const B = "00-0090202";
  const askedValues = async (t: T) =>
    (await identities(t))
      .map((r) => (r.kind === "playerIdentity" && r.sourceId?.slot === "gsisId" ? r.sourceId.value : undefined))
      .filter((v): v is string => v !== undefined)
      .sort();

  describe("both of his ids on the team's roster, in different chunks: asks, on two nights", () => {
    const cases: Array<[string, Array<[string, string]>]> = [
      ["new id first, old id in a later chunk", [[NEW, NAME], ...fillers, [OLD, NAME]]],
      ["old id first, new id in a later chunk", [[OLD, NAME], ...fillers, [NEW, NAME]]],
    ];
    for (const [label, rows] of cases) {
      test(label, async () => {
        const t = convexTest(schema, modules);
        const { id } = await seedQuentin(t, atl);
        for (let night_ = 0; night_ < 2; night_++) {
          installNflverse({ bodies: { "roster_2026.csv": rosterOrdered(rows) } });
          await night(t);
          expect((await idsOf(t, id)).gsisId).toBe(OLD);
          expect(await swaps(t, "nflRosters")).toEqual({ apply: 0, plan: 0 });
        }
      });
    }
  });

  describe("his old id on the team's roster under his alias, in a different chunk from the new id: no swap, he is asked about, on two nights", () => {
    // The alias is another normalised name, so no tie holds the swap: only the team's whole list does.
    const ALIAS = "Q. Vossberg";
    const cases: Array<[string, Array<[string, string]>]> = [
      ["old id (alias) first, new id in a later chunk", [[OLD, ALIAS], ...fillers, [NEW, NAME]]],
      ["new id first, old id (alias) in a later chunk", [[NEW, NAME], ...fillers, [OLD, ALIAS]]],
    ];
    for (const [label, rows] of cases) {
      test(label, async () => {
        const t = convexTest(schema, modules);
        const { id } = await seedQuentin(t, atl);
        for (let night_ = 0; night_ < 2; night_++) {
          installNflverse({ bodies: { "roster_2026.csv": rosterOrdered(rows) } });
          await night(t);
          expect((await idsOf(t, id)).gsisId).toBe(OLD);
          expect(await swaps(t, "nflRosters")).toEqual({ apply: 0, plan: 0 });
          expect(await askedValues(t)).toEqual([NEW]);
        }
      });
    }
  });

  test("two different ids with his name on the team, in different chunks: neither is swapped in", async () => {
    const t = convexTest(schema, modules);
    const { id } = await seedQuentin(t, atl);
    for (let night_ = 0; night_ < 2; night_++) {
      installNflverse({ bodies: { "roster_2026.csv": rosterOrdered([[A, NAME], ...fillers, [B, NAME]]) } });
      await night(t);
      expect((await idsOf(t, id)).gsisId).toBe(OLD);
      expect(await swaps(t, "nflRosters")).toEqual({ apply: 0, plan: 0 });
      expect(await askedValues(t)).toEqual([A, B]);
    }
  });

  test("one person listed twice under ONE id is not a tie", async () => {
    const t = convexTest(schema, modules);
    const { id } = await seedQuentin(t, atl);
    installNflverse({ bodies: { "roster_2026.csv": rosterOrdered([[NEW, NAME], ...fillers, [NEW, NAME]]) } });
    await night(t);
    expect((await idsOf(t, id)).gsisId).toBe(NEW);
    expect(await swaps(t, "nflRosters")).toEqual({ apply: 1, plan: 1 });
  });

  test("a namesake too young at the season is not swapped onto: the loader's new player follows", async () => {
    const t = convexTest(schema, modules);
    const { id } = await seedQuentin(t, atl, { birthYear: S - 14, espn: false });
    // The file's birth date agrees with his (2012): only the loader's age rule stands in the way.
    // (He holds no ESPN id: the row's espn_id would otherwise route it to him and create no one.)
    installNflverse({ bodies: { "roster_2026.csv": fixture("roster_2026.csv").replace(lineOf(fixture("roster_2026.csv"), NEW), (l) => l.replace("1998-06-21", `${S - 14}-06-21`)) } });
    await night(t);
    expect((await idsOf(t, id)).gsisId).toBe(OLD);
    expect(await swaps(t, "nflRosters")).toEqual({ apply: 0, plan: 0 });
    // The loader's new player follows, created with the incoming id.
    const created = await holderOf(t, "gsisId", NEW);
    expect(created).not.toBeNull();
    expect(created?._id).not.toBe(id);
  });

  describe("the roster writer's own list", () => {
    test("a call with no list never swaps; the same call with the team's list does", async () => {
      const t = convexTest(schema, modules);
      const { w, id } = await seedQuentin(t, atl);
      const call = (fetchedIds?: string[]) =>
        t.mutation(internal.footballSyncWrites.applyRoster, {
          plan: false,
          season: S,
          teamId: w.teamOf.ATL,
          teamCode: "ATL",
          loadStartedAt: Date.now(),
          rows: [{ gsisId: NEW, fullName: NAME, birthDate: "1998-06-21" }],
          cuts: [],
          ...(fetchedIds !== undefined ? { fetchedIds } : {}),
        });
      expect((await call()).counts.idsSwapped).toBeUndefined();
      expect((await idsOf(t, id)).gsisId).toBe(OLD);
      expect((await call([NEW])).counts.idsSwapped).toBe(1);
      expect((await idsOf(t, id)).gsisId).toBe(NEW);
    });
  });

  // The head coach: Gideon Fairweather coaches ATL in 2026; NB holds him under another spelling.
  const COACH = "Gideon Fairweather";
  const RESPELLED = "G. Fairweather";
  async function seedGideon(t: T, years: (w: Seeded) => Years) {
    const w = await seedWorld(t);
    const id = await seedPlayer(t, w.sportId, COACH, { birthYear: 1965, teamYears: years(w) });
    await t.run((ctx) => linkPlayerSourceId(ctx, id, "nflverseCoach", RESPELLED));
    return { w, id };
  }
  const manager2026 = (w: Seeded): Years => [{ teamId: w.teamOf.ATL, fromYear: 2026, toYear: 2026, role: "manager" }];
  /** games.csv with a second played ATL game in which the home coach carries the other spelling. */
  const gamesWithBoth = () => {
    const csv = fixture("games.csv");
    const line = lineOf(csv, "2026_01_ARI_ATL");
    const extra = line
      .replace("2026_01_ARI_ATL", "2026_02_ARI_ATL")
      .replace(",1,2026-09-13,", ",2,2026-09-20,")
      .replace(COACH, RESPELLED);
    return csv.replace(/\n$/, "") + "\n" + extra + "\n";
  };

  describe("a head coach with an nflverse question already open", () => {
    test("takes the new key; the question is gone after one night; nothing else on him changes", async () => {
      const t = convexTest(schema, modules);
      const { w, id } = await seedGideon(t, (x) => [{ teamId: x.teamOf.ATL, fromYear: 2019, toYear: 2019, role: "manager" }]);
      installNflverse();
      await night(t);
      const open = (await identities(t)).filter((r) => r.targetId === id);
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ sourceId: { slot: "nflverseCoach", value: COACH } });
      expect((await idsOf(t, id)).nflverseCoach).toBe(RESPELLED);

      await setYears(t, id, manager2026(w));
      const before = (await getPlayer(t, id))!;
      installNflverse();
      await night(t);

      expect((await idsOf(t, id)).nflverseCoach).toBe(COACH);
      expect(await holderOf(t, "nflverseCoach", RESPELLED)).toBeNull();
      expect((await identities(t)).filter((r) => r.targetId === id)).toEqual([]);
      const { lastUpdated: _a, ...was } = before;
      const { lastUpdated: _b, ...now } = (await getPlayer(t, id))!;
      expect(now).toEqual(was);
      expect(await swaps(t, "nflCoaches")).toEqual({ apply: 1, plan: 1 });
      // The one sweep of the night is tallied under the roster pass.
      expect((await state(t)).nflRosters.lastRun?.counts.cleared).toBeGreaterThanOrEqual(1);
    });

    test("a second night writes nothing; a dry run writes nothing and counts the swap it would make", async () => {
      const t = convexTest(schema, modules);
      const { w } = await seedGideon(t, manager2026);
      installNflverse();
      const first = await snapshot(t);
      await night(t, { dryRun: true });
      expect(await snapshot(t)).toEqual(first);
      expect((await swaps(t, "nflCoaches")).apply).toBe(1);
      expect(w.teamOf.ATL).toBeDefined();
      await night(t);
      const after = await snapshot(t);
      installNflverse();
      await night(t);
      expect(await snapshot(t)).toEqual(after);
      expect(await swaps(t, "nflCoaches")).toEqual({ apply: 0, plan: 0 });
    });
  });

  describe("a head coach it does not swap: asks as before", () => {
    type Case = {
      title: string;
      years?: (w: Seeded) => Years;
      games?: string;
      extra?: (t: T, w: Seeded) => Promise<unknown>;
    };
    const cases: Case[] = [
      { title: "both spellings coach the team in the season", games: gamesWithBoth() },
      { title: "his manager stint is on another team", years: (w) => [{ teamId: w.teamOf.BAL, fromYear: 2026, toYear: 2026, role: "manager" }] },
      { title: "his manager stint is another season", years: (w) => [{ teamId: w.teamOf.ATL, fromYear: 2024, toYear: 2025, role: "manager" }] },
      { title: "his stint on this team is a playing stint", years: (w) => [{ teamId: w.teamOf.ATL, fromYear: 2026, toYear: 2026 }] },
      { title: "another player of his name exists", extra: async (t, w) => seedPlayer(t, w.sportId, COACH, { birthYear: 1970 }) },
    ];
    test.each(cases)("$title", async ({ years, games, extra }) => {
      const t = convexTest(schema, modules);
      const { w, id } = await seedGideon(t, years ?? manager2026);
      if (extra) await extra(t, w);
      installNflverse(games !== undefined ? { bodies: { "games.csv": games } } : {});
      await night(t);
      expect((await idsOf(t, id)).nflverseCoach).toBe(RESPELLED);
      expect((await holderOf(t, "nflverseCoach", COACH))?._id).not.toBe(id);
      expect(await swaps(t, "nflCoaches")).toEqual({ apply: 0, plan: 0 });
    });
  });

  test("two coach keys with one normalised name on the team: neither is swapped in", async () => {
    const t = convexTest(schema, modules);
    const { id } = await seedGideon(t, manager2026);
    // The file lists the coach under two spellings of one name (letter case only), in two games.
    const csv = fixture("games.csv");
    const line = lineOf(csv, "2026_01_ARI_ATL");
    const extra = line
      .replace("2026_01_ARI_ATL", "2026_02_ARI_ATL")
      .replace(",1,2026-09-13,", ",2,2026-09-20,")
      .replace(COACH, COACH.toLowerCase());
    installNflverse({ bodies: { "games.csv": csv.replace(/\n$/, "") + "\n" + extra + "\n" } });
    await night(t);
    expect((await idsOf(t, id)).nflverseCoach).toBe(RESPELLED);
    expect(await swaps(t, "nflCoaches")).toEqual({ apply: 0, plan: 0 });
  });

  describe("the coach writer's own list", () => {
    test("a call with no list never swaps; the same call with the team's list does", async () => {
      const t = convexTest(schema, modules);
      const { w, id } = await seedGideon(t, manager2026);
      const call = (fetchedIds?: string[]) =>
        t.mutation(internal.footballSyncWrites.applyCoaches, {
          plan: false,
          season: S,
          teamId: w.teamOf.ATL,
          teamCode: "ATL",
          loadStartedAt: Date.now(),
          entries: [{ coach: COACH, firstWeek: 1, lastWeek: 1, games: 1 }],
          ...(fetchedIds !== undefined ? { fetchedIds } : {}),
        });
      expect((await call()).counts.idsSwapped).toBeUndefined();
      expect((await idsOf(t, id)).nflverseCoach).toBe(RESPELLED);
      expect((await call([COACH])).counts.idsSwapped).toBe(1);
      expect((await idsOf(t, id)).nflverseCoach).toBe(COACH);
    });
  });
});
