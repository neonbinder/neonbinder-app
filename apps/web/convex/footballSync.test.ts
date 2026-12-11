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
import type { Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId } from "./lib/playerSourceIds";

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
