/**
 * NEO-701 / NEO-699 — the nightly MLB sync after "Undo link". Same harness as
 * `mlbSync.test.ts` (the API mocked from the synthetic fixtures; ids from
 * 900001, invented names).
 *
 * An undone link leaves an open `nameTie` question for the person. That open
 * row marks his id asked, so the nightly leaves him alone. Once an operator
 * dismisses it, the nightly behaves as it always has: it re-asks when two
 * same-name players could be him, and (D8, existing behaviour) re-adopts the
 * one when a lone undated same-name player is his only candidate.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { normalizePlayerName } from "./players";
import seasonsFixture from "./lib/mlbSync/__fixtures__/seasons.json";
import teamsFixture from "./lib/mlbSync/__fixtures__/teams.json";
import rosterFixture from "./lib/mlbSync/__fixtures__/roster-fullSeason.json";
import transactionsFixture from "./lib/mlbSync/__fixtures__/transactions.json";
import peopleChangesFixture from "./lib/mlbSync/__fixtures__/people-changes.json";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
const ADMIN = { subject: "admin", role: "admin" };

type Tx = Record<string, unknown> & { person?: { id: number } };
type Mock = {
  /** Path suffixes (after /api/v1) to answer with an HTTP 404. */
  fail?: (path: string, url: URL) => boolean;
  /** Replace a team's roster response by MLB team id. */
  rosters?: Record<string, unknown>;
  /** Replace the transactions answer; `playerId` is set for the per-person read. */
  transactions?: (url: URL) => Tx[];
  people?: unknown;
};

function installMlb(mock: Mock = {}) {
  const calls: string[] = [];
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  const fake = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    const path = url.pathname.replace("/api/v1", "");
    calls.push(path);
    if (mock.fail?.(path, url)) return new Response("nope", { status: 404 });
    if (path === "/seasons") {
      // The fixture holds four sports; the other minor levels run the same season.
      const seasons = seasonsFixture as Record<string, unknown>;
      const id = url.searchParams.get("sportId") ?? "";
      return json(seasons[id] ?? seasons["11"]);
    }
    if (path === "/teams") {
      // Like the API, answer only the sports asked for.
      const wanted = new Set(
        (url.searchParams.get("sportIds") ?? "").split(","),
      );
      return json({
        teams: teamsFixture.teams.filter((x) =>
          wanted.has(String((x as { sport: { id: number } }).sport.id)),
        ),
      });
    }
    const roster = /^\/teams\/(\d+)\/roster$/.exec(path);
    if (roster) {
      const all = {
        ...(rosterFixture as Record<string, unknown>),
        ...(mock.rosters ?? {}),
      };
      return json(all[roster[1]] ?? {});
    }
    if (path === "/transactions") {
      if (mock.transactions)
        return json({ transactions: mock.transactions(url) });
      return json(transactionsFixture);
    }
    if (path === "/people/changes")
      return json(mock.people ?? peopleChangesFixture);
    return new Response("nope", { status: 404 });
  });
  vi.stubGlobal("fetch", fake);
  return { calls, fake };
}


beforeEach(() => {
  vi.stubEnv("MLB_SYNC_ENABLED", "true");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function seedWorld(t: T) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1_700_000_000_000,
    });
    await ctx.db.insert("leagues", {
      name: "Major League Baseball",
      nameNormalized: "major league baseball",
      sportId,
      level: "major",
      lastUpdated: 1_700_000_000_000,
    });
    return { sportId };
  });
}

async function seedPlayer(
  t: T,
  sportId: Id<"selectorOptions">,
  name: string,
  mlbamId?: number,
) {
  return t.run(async (ctx) =>
    ctx.db.insert("players", {
      name,
      nameNormalized: normalizePlayerName(name),
      sportId,
      ...(mlbamId !== undefined ? { externalIds: { mlbamId } } : {}),
      lastUpdated: 1_700_000_000_000,
    }),
  );
}

const players = (t: T) => t.run(async (ctx) => ctx.db.query("players").collect());
const identityRows = async (t: T) =>
  (await t.run(async (ctx) => ctx.db.query("mlbSyncSuggestions").collect())).filter(
    (r) => r.kind === "playerIdentity",
  );
const scheduled = (t: T) =>
  t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
const get = (t: T, id: Id<"players">) =>
  t.run(async (ctx) => ctx.db.get(id) as Promise<Doc<"players"> | null>);
const holders = async (t: T, mlbamId: number) =>
  (await players(t)).filter((p) => p.externalIds?.mlbamId === mlbamId);

async function settle(t: T) {
  for (let i = 0; i < 200; i++) {
    await drainScheduled(t);
    const open = (await scheduled(t)).filter(
      (s) => s.state.kind === "pending" || s.state.kind === "inProgress",
    );
    if (open.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("The sync chain did not finish.");
}

async function night(t: T) {
  // Rows seeded by the test must be older than the run.
  await new Promise((resolve) => setTimeout(resolve, 5));
  await t.action(internal.mlbSync.runNow, { override: true });
  await settle(t);
}

// What the client sends: the preview it showed.
const undo = async (t: T, playerId: Id<"players">) => {
  const admin = t.withIdentity(ADMIN);
  const preview = await admin.query(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId });
  return admin.mutation(api.mlbSyncSuggestions.removeSyncLinks, {
    playerId,
    expect: {
      ...(preview?.birthDate !== undefined ? { birthDate: preview.birthDate } : {}),
      stints: (preview?.stints ?? []).map((s) => ({ teamId: s.team._id, fromYear: s.fromYear, toYear: s.toYear })),
    },
  });
};
const dismissIdentity = async (t: T) => {
  const [row] = await identityRows(t);
  await t.withIdentity(ADMIN).mutation(api.mlbSyncSuggestions.dismiss, { suggestionId: row._id });
};

// ---------------------------------------------------------------------------

describe("the nightly after Remove Sync Links", () => {
  test("two same-name candidates: the person is left alone while the question is open", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    installMlb();
    const a = await seedPlayer(t, sportId, "Alden Quillfeather", 900101);
    const b = await seedPlayer(t, sportId, "Alden Quillfeather");
    await undo(t, a);
    const [asked] = await identityRows(t);
    expect(asked).toMatchObject({ reason: "nameTie", mlbamId: 900101, targetId: a });

    await night(t);

    // Nobody holds him, nobody was made, and the same single question stands.
    expect(await holders(t, 900101)).toEqual([]);
    expect((await players(t)).filter((p) => p.name === "Alden Quillfeather")).toHaveLength(2);
    expect((await get(t, a))?.externalIds).toBeUndefined();
    expect((await get(t, b))?.externalIds).toBeUndefined();
    const rows = await identityRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]._id).toBe(asked._id);
  });

  test("two same-name candidates: after a dismiss the nightly asks again and never adopts", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    installMlb();
    const a = await seedPlayer(t, sportId, "Alden Quillfeather", 900101);
    const b = await seedPlayer(t, sportId, "Alden Quillfeather");
    await undo(t, a);
    await dismissIdentity(t);
    expect(await identityRows(t)).toHaveLength(0);

    await night(t);

    expect(await holders(t, 900101)).toEqual([]);
    expect((await players(t)).filter((p) => p.name === "Alden Quillfeather")).toHaveLength(2);
    const rows = await identityRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: "nameTie", mlbamId: 900101 });
    expect([a, b]).toContain((rows[0] as { targetId: Id<"players"> }).targetId);
  });

  test("one lone candidate: left alone while the question is open", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    installMlb();
    const merrick = await seedPlayer(t, sportId, "Merrick Nobirth", 900113);
    await undo(t, merrick);
    const [asked] = await identityRows(t);
    expect(asked).toMatchObject({ reason: "nameTie", mlbamId: 900113, otherPlayerIds: [] });

    await night(t);

    expect((await get(t, merrick))?.externalIds).toBeUndefined();
    expect(await holders(t, 900113)).toEqual([]);
    expect((await players(t)).filter((p) => p.name === "Merrick Nobirth")).toHaveLength(1);
    const rows = await identityRows(t);
    expect(rows.map((r) => r._id)).toEqual([asked._id]);
  });

  // Documents existing D8 behaviour (mlbSyncWrites): a lone undated same-name
  // candidate is adopted. An undo followed by a dismiss re-links him.
  test("one lone candidate: after a dismiss the nightly adopts him again (existing D8 behaviour)", async () => {
    const t = convexTest(schema, modules);
    const { sportId } = await seedWorld(t);
    installMlb();
    const merrick = await seedPlayer(t, sportId, "Merrick Nobirth", 900113);
    await undo(t, merrick);
    await dismissIdentity(t);

    await night(t);

    expect((await get(t, merrick))?.externalIds?.mlbamId).toBe(900113);
    expect((await players(t)).filter((p) => p.name === "Merrick Nobirth")).toHaveLength(1);
    expect(await identityRows(t)).toHaveLength(0);
  });
});
