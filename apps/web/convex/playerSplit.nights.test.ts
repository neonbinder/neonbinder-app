/**
 * NEO-848 — after a split, one nightly pass settles each man on his own player
 * and raises no question. The college night is driven as in `collegeSync.test.ts`
 * and the NFL night as in `footballSync.test.ts` (their synthetic fixtures,
 * `fetch` stubbed, nothing reaches a network). Names and ids are invented.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { linkPlayerSourceId } from "./lib/playerSourceIds";
import { CFBD_BASE } from "./adapters/cfbd";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;

beforeEach(() => {
  vi.stubEnv("ALLOW_BULK_LOAD", "true");
  vi.stubEnv("COLLEGE_SYNC_ENABLED", "true");
  vi.stubEnv("CFBD_API_KEY", "test-key-NOT-A-REAL-KEY-0123456789");
  vi.stubEnv("FOOTBALL_SYNC_ENABLED", "true");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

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

const holderOf = (t: T, slot: "cfbdAthleteId" | "gsisId" | "espnAthleteId", value: string) =>
  t.run(async (ctx) => {
    const rows = await ctx.db
      .query("playerSourceIds")
      .withIndex("by_slot_and_value", (q) => q.eq("slot", slot).eq("value", value))
      .collect();
    return rows.length === 1 ? await ctx.db.get(rows[0].playerId) : null;
  });
const playersNamed = (t: T, name: string) =>
  t.run(async (ctx) => (await ctx.db.query("players").collect()).filter((p) => p.name === name));
const questionsOn = (t: T, ids: Array<Id<"players">>) =>
  t.run(async (ctx) =>
    (await ctx.db.query("mlbSyncSuggestions").collect()).filter((r) => ids.includes(r.targetId as Id<"players">)),
  );
const slotsOf = (t: T, playerId: Id<"players">) =>
  t.run(async (ctx) =>
    (
      await ctx.db
        .query("playerSourceIds")
        .withIndex("by_player_and_slot", (q) => q.eq("playerId", playerId))
        .collect()
    )
      .map((r) => `${r.slot}:${r.value}`)
      .sort(),
  );

// ---------------------------------------------------------------------------
// The college night
// ---------------------------------------------------------------------------

describe("after a split, the college night", () => {
  const S = new Date().getUTCFullYear();
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fixture = (name: string): unknown[] =>
    JSON.parse(fs.readFileSync(path.join(__dirname, "lib", "collegeSync", "__fixtures__", name), "utf8"));

  function installCfbd(roster: unknown[]) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        const p = url.slice(CFBD_BASE.length);
        if (p === "/info") return json({ remainingCalls: 900 });
        const file = Number(new URL(url).searchParams.get("year")) === 2024 ? "2024" : "2025";
        if (p.startsWith("/roster")) return json(roster);
        if (p.startsWith("/teams")) return json(fixture(`teams_${file}.json`));
        if (p.startsWith("/coaches")) {
          const coaches = fixture(`coaches_${file}.json`) as Array<{ seasons: Array<{ year: number }> }>;
          return json(coaches.map((c) => ({ ...c, seasons: c.seasons.map((x) => ({ ...x, year: S })) })));
        }
        return json({}, 404);
      }),
    );
  }

  test("each id settles on its own player, one name on both, and no question is raised", async () => {
    const t = convexTest(schema, modules);
    const w = await t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport", value: "Football", platformData: {}, children: [], lastUpdated: 1,
      });
      const leagueId = await ctx.db.insert("leagues", {
        name: "NCAA Fixture", nameNormalized: "ncaa fixture", sportId, level: "college", lastUpdated: 1,
      });
      const plinth = await ctx.db.insert("teams", {
        name: "Northern Plinth",
        nameNormalized: normalizeTeamName("Northern Plinth"),
        sportId,
        leagueId,
        externalIds: { cfbdTeamId: 9000101 },
        lastUpdated: 1,
      });
      const player = await ctx.db.insert("players", {
        name: "Zed Yarrowby",
        nameNormalized: normalizePlayerName("Zed Yarrowby"),
        sportId,
        teamYears: [{ teamId: plinth, fromYear: S - 2, toYear: S - 1 }],
        lastUpdated: 1,
      });
      await linkPlayerSourceId(ctx, player, "cfbdAthleteId", "9500010");
      await linkPlayerSourceId(ctx, player, "cfbdAthleteId", "9500011");
      return { plinth, player };
    });

    // Two men of one name at one school: his first year to the first id, his second to the second.
    const out = await t.mutation(internal.playerSplit.splitPlayer, {
      confirm: "BULK_LOAD",
      apply: true,
      playerId: w.player,
      expect: {
        name: "Zed Yarrowby",
        cfbdIds: ["9500010", "9500011"],
        teamYears: [{ teamId: w.plinth, fromYear: S - 2, toYear: S - 1 }],
        aliases: [],
      },
      keep: { name: "Zed Yarrowby", aliases: [], teamYears: [{ teamId: w.plinth, fromYear: S - 2, toYear: S - 2 }] },
      people: [
        { name: "Zed Yarrowby", aliases: [], cfbdIds: ["9500011"], teamYears: [{ teamId: w.plinth, fromYear: S - 1, toYear: S - 1 }] },
      ],
    });
    expect(out.status).toBe("applied");
    const newId = out.people[0].playerId as Id<"players">;

    installCfbd([
      { id: "9500010", firstName: "Zed", lastName: "Yarrowby", team: "Northern Plinth" },
      { id: "9500011", firstName: "Zed", lastName: "Yarrowby", team: "Northern Plinth" },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const started = await t.action(internal.collegeSync.runNow, {});
    expect(started.started).toBe(true);
    await settle(t);

    expect((await holderOf(t, "cfbdAthleteId", "9500010"))?._id).toBe(w.player);
    expect((await holderOf(t, "cfbdAthleteId", "9500011"))?._id).toBe(newId);
    expect(await playersNamed(t, "Zed Yarrowby")).toHaveLength(2);
    expect(await questionsOn(t, [w.player, newId])).toEqual([]);
    const twoQuestions = await t.run(async (ctx) =>
      (await ctx.db.query("mlbSyncSuggestions").collect()).filter(
        (r) => r.kind === "playerIdentity" && ["9500010", "9500011"].includes(r.sourceId?.value ?? ""),
      ),
    );
    expect(twoQuestions).toEqual([]);
    // Each man got the season on his own row: his own year, and this one.
    const stintsOf = async (id: Id<"players">) =>
      ((await t.run(async (ctx) => ctx.db.get(id))) as Doc<"players">).teamYears;
    expect(await stintsOf(w.player)).toEqual([
      { teamId: w.plinth, fromYear: S - 2, toYear: S - 2 },
      { teamId: w.plinth, fromYear: S, toYear: S },
    ]);
    expect(await stintsOf(newId)).toEqual([{ teamId: w.plinth, fromYear: S - 1, toYear: S }]);
  });
});

// ---------------------------------------------------------------------------
// The NFL night
// ---------------------------------------------------------------------------

describe("after a pro move, the NFL night", () => {
  const S = 2026;
  const CODES = ["ARI", "ATL", "BAL", "CHI", "DAL", "LA", "LV"];
  const fixture = (name: string) =>
    fs.readFileSync(path.join(__dirname, "lib", "footballSync", "__fixtures__", name), "utf8");

  function installNflverse() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        const file = url.pathname.split("/").pop() ?? "";
        if (file === `roster_${S}.csv` || file === `roster_${S - 1}.csv` || file === "games.csv") {
          return new Response(init?.method === "HEAD" ? null : fixture(file), {
            status: 200,
            headers: { "content-type": "text/csv" },
          });
        }
        return new Response("nope", { status: 404 });
      }),
    );
  }

  test("his gsis id settles him on the new player; the college man is untouched; no question is raised", async () => {
    const t = convexTest(schema, modules);
    const w = await t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport", value: "Football", platformData: {}, children: [], lastUpdated: 1,
      });
      const teamOf: Record<string, Id<"teams">> = {};
      for (const code of CODES) {
        const name = `Fixture ${code}`;
        teamOf[code] = await ctx.db.insert("teams", {
          name,
          nameNormalized: normalizeTeamName(name),
          sportId,
          externalIds: { nflverseTeam: code },
          lastUpdated: 1,
        });
      }
      const plinth = await ctx.db.insert("teams", {
        name: "Northern Plinth",
        nameNormalized: normalizeTeamName("Northern Plinth"),
        sportId,
        lastUpdated: 1,
      });
      const player = await ctx.db.insert("players", {
        name: "Dexter Quillfeather",
        nameNormalized: normalizePlayerName("Dexter Quillfeather"),
        sportId,
        birthDate: "1999-03-14",
        birthYear: 1999,
        teamYears: [
          { teamId: plinth, fromYear: 2018, toYear: 2021 },
          { teamId: teamOf.ATL, fromYear: 2024, toYear: S - 1 },
        ],
        lastUpdated: 1,
      });
      await linkPlayerSourceId(ctx, player, "cfbdAthleteId", "9000001");
      await linkPlayerSourceId(ctx, player, "cfbdAthleteId", "9000999");
      await linkPlayerSourceId(ctx, player, "gsisId", "00-0090001");
      await linkPlayerSourceId(ctx, player, "espnAthleteId", "9000001");
      return { plinth, atl: teamOf.ATL, player };
    });

    const out = await t.mutation(internal.playerSplit.splitPlayer, {
      confirm: "BULK_LOAD",
      apply: true,
      playerId: w.player,
      expect: {
        name: "Dexter Quillfeather",
        cfbdIds: ["9000001", "9000999"],
        teamYears: [
          { teamId: w.plinth, fromYear: 2018, toYear: 2021 },
          { teamId: w.atl, fromYear: 2024, toYear: S - 1 },
        ],
        aliases: [],
        gsisId: "00-0090001",
        espnAthleteId: "9000001",
        birthDate: "1999-03-14",
        birthYear: 1999,
      },
      keep: { name: "Dexter Quillfeather", aliases: [], teamYears: [{ teamId: w.plinth, fromYear: 2018, toYear: 2021 }] },
      people: [
        {
          name: "Dexter Quillfeather",
          aliases: [],
          cfbdIds: ["9000001"],
          pro: true,
          teamYears: [{ teamId: w.atl, fromYear: 2024, toYear: S - 1 }],
        },
      ],
    });
    expect(out.status).toBe("applied");
    const newId = out.people[0].playerId as Id<"players">;

    installNflverse();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const started = await t.action(internal.footballSync.runNow, {});
    expect(started.started).toBe(true);
    await settle(t);

    // Found by his gsis id: the new player, his pro stint carried to this season.
    expect((await holderOf(t, "gsisId", "00-0090001"))?._id).toBe(newId);
    expect((await holderOf(t, "espnAthleteId", "9000001"))?._id).toBe(newId);
    const born = (await t.run(async (ctx) => ctx.db.get(newId))) as Doc<"players">;
    expect(born.teamYears).toEqual([{ teamId: w.atl, fromYear: 2024, toYear: S }]);
    // The college man is the original: his id, his years, nothing else.
    expect(await slotsOf(t, w.player)).toEqual(["cfbdAthleteId:9000999"]);
    const original = (await t.run(async (ctx) => ctx.db.get(w.player))) as Doc<"players">;
    expect(original.teamYears).toEqual([{ teamId: w.plinth, fromYear: 2018, toYear: 2021 }]);
    expect(original.birthDate).toBeUndefined();
    expect(await playersNamed(t, "Dexter Quillfeather")).toHaveLength(2);
    expect(await questionsOn(t, [w.player, newId])).toEqual([]);
  });
});
