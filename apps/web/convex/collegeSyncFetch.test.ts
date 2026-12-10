/**
 * NEO-772 (C2, P2, P14): the fetch-and-stage action, with `fetch` stubbed.
 * Nothing here reaches CFBD.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { CFBD_BASE, parseSeasonBlob } from "./adapters/cfbd";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const KEY = "test-key-NOT-A-REAL-KEY-0123456789";
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const TEAMS = [
  { id: 9100001, school: "Test State", classification: "fbs", logos: ["x"] },
  { id: 9100002, school: "Sample Tech", classification: "fcs" },
];

type Stub = { urls: string[]; headers: Array<Record<string, string>> };

function stubCfbd(over: { remaining?: number; roster?: unknown[] } = {}): Stub {
  const seen: Stub = { urls: [], headers: [] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).slice(CFBD_BASE.length);
      seen.urls.push(path);
      seen.headers.push((init?.headers ?? {}) as Record<string, string>);
      if (path === "/info") return json({ remainingCalls: over.remaining ?? 900 });
      if (path.startsWith("/roster")) {
        return json(
          over.roster ?? [
            { id: "9000001", firstName: "Pat", lastName: "Example", team: "Test State", homeCity: "Nowhere", year: 2026 },
            { id: "9000002", firstName: "Kim", lastName: "Ghost", team: "Gone University", year: 2026 },
          ],
        );
      }
      if (path.startsWith("/teams")) return json(TEAMS);
      if (path.startsWith("/coaches")) {
        return json([{ id: 9200001, firstName: "Ann", lastName: "Head", seasons: [{ teamId: 9100001, year: 2026, games: 12 }] }]);
      }
      return json({}, 404);
    }),
  );
  return seen;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 9, 15) });
  vi.stubEnv("CFBD_API_KEY", KEY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const callsOf = (t: T) =>
  t.run(async (ctx) => {
    const row = await ctx.db
      .query("footballSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", "collegeRosters"))
      .first();
    return { calls: row?.cfbdCalls, staged: row?.cfbdStagedBlob ?? null };
  });

const makeT = () => convexTest(schema, modules);
type T = ReturnType<typeof makeT>;

describe("fetchSeason", () => {
  test("stores the slim blob, records it on the state row, counts 3 calls and returns the id", async () => {
    const t = convexTest(schema, modules);
    const seen = stubCfbd();
    const r = await t.action(internal.collegeSyncFetch.fetchSeason, { runId: "run-1" });
    expect(r).toMatchObject({
      ok: true,
      season: 2026,
      summary: { teams: 2, roster: 1, coaches: 1, unmatchedTeams: 1, unmatchedRows: 1 },
    });
    if (!r.ok) throw new Error("unreachable");
    expect(seen.urls).toEqual(["/info", "/roster?year=2026", "/teams?year=2026", "/coaches?year=2026"]);
    expect(seen.headers[0].Authorization).toBe(`Bearer ${KEY}`);
    const state = await callsOf(t);
    expect(state.calls).toEqual({ month: "2026-10", calls: 3 });
    expect(state.staged).toEqual({ runId: "run-1", storageId: r.storageId });
    const body = await t.run(async (ctx) => (await ctx.storage.get(r.storageId))?.text());
    const blob = parseSeasonBlob(body ?? "");
    expect(blob?.roster).toEqual([{ cfbdId: "9000001", name: "Pat Example", cfbdTeamId: 9100001, classification: "fbs" }]);
    expect(blob?.unmatchedTeams).toEqual([{ team: "Gone University", rows: 1 }]);
    expect(body).not.toMatch(/Nowhere|logos|KEY/);
    expect(JSON.stringify(r)).not.toContain(KEY);
  });

  test("another run's lease: the blob is not recorded, the fetch fails plainly, the key never shows", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) =>
      ctx.db.insert("footballSyncState", {
        pass: "collegeRosters",
        lease: { runId: "other-run", expiresAt: Date.now() + 60_000 },
      }),
    );
    stubCfbd();
    const r = await t.action(internal.collegeSyncFetch.fetchSeason, { runId: "run-1" });
    expect(r).toEqual({ ok: false, error: "CFBD blob was not recorded: another run holds the lease" });
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect((await callsOf(t)).staged).toBeNull();
    const files = await t.run(async (ctx) => (await ctx.db.system.query("_storage").collect()).length);
    expect(files).toBe(0);
  });

  test("a missing key is a failed pass: no fetch, no reserve, no blob, no throw", async () => {
    vi.stubEnv("CFBD_API_KEY", "");
    const t = convexTest(schema, modules);
    const seen = stubCfbd();
    const r = await t.action(internal.collegeSyncFetch.fetchSeason, { runId: "run-1" });
    expect(r).toEqual({ ok: false, error: "CFBD_API_KEY is not set" });
    expect(seen.urls).toEqual([]);
    expect(await callsOf(t)).toEqual({ calls: undefined, staged: null });
  });

  test("a pool under the run's need refuses after /info alone; nothing counted or staged", async () => {
    const t = convexTest(schema, modules);
    const seen = stubCfbd({ remaining: 20 });
    const r = await t.action(internal.collegeSyncFetch.fetchSeason, { runId: "run-1" });
    expect(r).toMatchObject({ ok: false });
    expect(seen.urls).toEqual(["/info"]);
    expect(await callsOf(t)).toEqual({ calls: undefined, staged: null });
  });

  test("the month's budget spent refuses before any counted call", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) =>
      ctx.db.insert("footballSyncState", { pass: "collegeRosters", cfbdCalls: { month: "2026-10", calls: 800 } }),
    );
    const seen = stubCfbd();
    const r = await t.action(internal.collegeSyncFetch.fetchSeason, { runId: "run-1" });
    expect(r).toMatchObject({ ok: false });
    expect(seen.urls).toEqual(["/info"]);
    expect((await callsOf(t)).calls).toEqual({ month: "2026-10", calls: 800 });
  });

  test("a history season is read as given", async () => {
    const t = convexTest(schema, modules);
    const seen = stubCfbd();
    const r = await t.action(internal.collegeSyncFetch.fetchSeason, { runId: "run-h", season: 2005 });
    expect(r).toMatchObject({ ok: true, season: 2005 });
    expect(seen.urls).toEqual(["/info", "/roster?year=2005", "/teams?year=2005", "/coaches?year=2005"]);
  });
});

describe("teamsForLink", () => {
  test("returns the slim list through the deployment, counted once", async () => {
    const t = convexTest(schema, modules);
    const seen = stubCfbd();
    const r = await t.action(internal.collegeSyncFetch.teamsForLink, {});
    expect(r).toEqual({
      ok: true,
      teams: [
        { cfbdTeamId: 9100001, school: "Test State", classification: "fbs" },
        { cfbdTeamId: 9100002, school: "Sample Tech", classification: "fcs" },
      ],
    });
    expect(seen.urls).toEqual(["/info", "/teams"]);
    expect((await callsOf(t)).calls).toEqual({ month: "2026-10", calls: 1 });
  });

  test("a missing key is a failed read", async () => {
    vi.stubEnv("CFBD_API_KEY", "");
    const t = convexTest(schema, modules);
    stubCfbd();
    expect(await t.action(internal.collegeSyncFetch.teamsForLink, { year: 2005 })).toEqual({
      ok: false,
      error: "CFBD_API_KEY is not set",
    });
  });
});
