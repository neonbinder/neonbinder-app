/**
 * NEO-677: the MLB Stats API adapter, against synthetic fixtures
 * (`lib/mlbSync/__fixtures__`) and an injected `fetch`. Nothing here reaches the
 * real API: the global `fetch` is replaced by a spy that fails the test if it
 * is ever called.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import coachRosters from "../lib/mlbSync/__fixtures__/roster-coach.json";
import drafts from "../lib/mlbSync/__fixtures__/draft.json";
import peopleChanges from "../lib/mlbSync/__fixtures__/people-changes.json";
import people from "../lib/mlbSync/__fixtures__/people.json";
import rosters from "../lib/mlbSync/__fixtures__/roster-fullSeason.json";
import seasons from "../lib/mlbSync/__fixtures__/seasons.json";
import teams from "../lib/mlbSync/__fixtures__/teams.json";
import transactions from "../lib/mlbSync/__fixtures__/transactions.json";
import {
  MAX_RESPONSE_BYTES,
  MAX_PEOPLE_CHANGES_PAGES,
  MAX_PEOPLE_IDS_PER_CALL,
  MAX_CAREER_TEAM_IDS,
  PEOPLE_CHANGES_PAGE_SIZE,
  getCareerTeams,
  getCoachRoster,
  getDraft,
  getPeople,
  getPeopleChanges,
  getRoster,
  getSeason,
  getTeams,
  getTransactions,
} from "./mlbStatsApi";

type Call = { url: string; init: RequestInit | undefined };

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fetch that answers from a queue (or a function) and records every call. */
function fakeFetch(answer: (call: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return answer(call, calls.length);
  }) as typeof fetch;
  return { impl, calls };
}

const noWait = { sleep: async () => undefined };

let realFetch: ReturnType<typeof vi.fn>;
beforeEach(() => {
  realFetch = vi.fn(() => {
    throw new Error("the real fetch must never be called in a unit test");
  });
  vi.stubGlobal("fetch", realFetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const queryOf = (url: string): URLSearchParams => new URL(url).searchParams;

describe("every call", () => {
  test("narrows with fields=, sends a generic UA, and never touches the global fetch", async () => {
    const f = fakeFetch(() => json({ seasons: seasons["1"].seasons, teams: [], roster: [], transactions: [], people: [] }));
    const opts = { fetch: f.impl, ...noWait };
    await getSeason(1, opts);
    await getTeams([1, 11], 2026, opts);
    await getRoster(900001, 2026, opts);
    await getTransactions("2026-06-01", "2026-06-07", opts);
    await getPeopleChanges("2026-11-21T00:00:00Z", opts);
    await getPeople([900101], opts);
    await getCoachRoster(900001, 2026, opts);
    await getDraft(2026, opts);
    expect(f.calls).toHaveLength(8);
    for (const c of f.calls) {
      expect(queryOf(c.url).get("fields"), c.url).toBeTruthy();
      expect(c.url.startsWith("https://statsapi.mlb.com/api/v1/")).toBe(true);
      const headers = c.init?.headers as Record<string, string>;
      expect(headers["User-Agent"]).toBe("NeonBinder/1.0 (https://neonbinder.io)");
      expect(headers["User-Agent"]).not.toContain("@");
      expect(c.init?.signal).toBeInstanceOf(AbortSignal);
    }
    expect(realFetch).not.toHaveBeenCalled();
  });

  test("keeps the API's list and hydrate syntax literal in the URL", async () => {
    const f = fakeFetch(() => json({ teams: [], roster: [] }));
    await getTeams([1, 11, 12], 2026, { fetch: f.impl });
    await getRoster(900001, 2026, { fetch: f.impl });
    expect(f.calls[0].url).toContain("sportIds=1,11,12&");
    expect(f.calls[0].url).toContain("season=2026");
    expect(f.calls[1].url).toContain("hydrate=person(birthDate,fullName)");
    expect(f.calls[1].url).toContain("rosterType=fullSeason");
    expect(f.calls[1].url).toContain("/teams/900001/roster?");
  });
});

describe("failure: never throws, retries a 429 or 5xx once", () => {
  test("a thrown fetch is { ok: false }, not a throw, and is not retried", async () => {
    const f = fakeFetch(() => {
      throw new Error("socket hang up");
    });
    const r = await getSeason(1, { fetch: f.impl, ...noWait });
    expect(r).toEqual({ ok: false, error: expect.stringContaining("socket hang up") });
    expect(f.calls).toHaveLength(1);
  });

  test.each([500, 502, 429])("HTTP %i then a good answer: one retry, ok", async (status) => {
    const f = fakeFetch((_c, n) => (n === 1 ? json({}, status) : json(seasons["1"])));
    const sleep = vi.fn(async () => undefined);
    const r = await getSeason(1, { fetch: f.impl, sleep });
    expect(r.ok).toBe(true);
    expect(f.calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  test("two failures in a row: ok false after exactly two attempts", async () => {
    const f = fakeFetch(() => json({}, 503));
    const r = await getTeams([1], 2026, { fetch: f.impl, ...noWait });
    expect(r).toEqual({ ok: false, error: expect.stringContaining("HTTP 503") });
    expect(f.calls).toHaveLength(2);
  });

  test("a 400 or 414 is not retried", async () => {
    for (const status of [400, 404, 414]) {
      const f = fakeFetch(() => json({ message: "bad" }, status));
      const r = await getRoster(1, 2026, { fetch: f.impl, ...noWait });
      expect(r.ok).toBe(false);
      expect(f.calls).toHaveLength(1);
    }
  });

  test("a non-JSON body and a wrong shape are failures, not an empty answer", async () => {
    const html = fakeFetch(() => new Response("<html>", { status: 200 }));
    expect((await getTransactions("2026-06-01", "2026-06-02", { fetch: html.impl })).ok).toBe(false);
    const wrong = fakeFetch(() => json({ nothing: true }));
    expect((await getTeams([1], 2026, { fetch: wrong.impl })).ok).toBe(false);
    expect((await getTransactions("2026-06-01", "2026-06-02", { fetch: wrong.impl })).ok).toBe(false);
    expect((await getSeason(1, { fetch: wrong.impl })).ok).toBe(false);
    const badId = fakeFetch(() => json({ seasons: [{ seasonId: "soon" }] }));
    expect((await getSeason(1, { fetch: badId.impl })).ok).toBe(false);
  });
});

describe("getSeason", () => {
  test("parses the string seasonId; winter keeps the year it started", async () => {
    const f = fakeFetch((c) => json(seasons[queryOf(c.url).get("sportId") as "1" | "17"]));
    const mlb = await getSeason(1, { fetch: f.impl });
    expect(mlb).toEqual({
      ok: true,
      data: expect.objectContaining({ seasonId: 2026, regularSeasonStartDate: "2026-03-25", seasonStartDate: "2026-02-20" }),
    });
    const winter = await getSeason(17, { fetch: f.impl });
    expect(winter.ok && winter.data.seasonId).toBe(2026);
    expect(winter.ok && winter.data.regularSeasonEndDate).toBe("2027-02-10");
  });
});

describe("getTeams", () => {
  test("parses the fixture teams, tolerating a missing league and a trailing space", async () => {
    const f = fakeFetch(() => json(teams));
    const r = await getTeams([1, 11, 12, 13, 14, 16, 17, 23], 2026, { fetch: f.impl });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data).toHaveLength(teams.teams.length);
    const lanterns = r.data.find((t) => t.id === 900001);
    expect(lanterns).toMatchObject({ name: "Harbor City Lanterns", leagueId: 103, sportId: 1, teamName: "Lanterns" });
    expect(lanterns?.parentOrgId).toBeUndefined();
    expect(r.data.find((t) => t.id === 900011)?.parentOrgId).toBe(900001);
    const noLeague = r.data.find((t) => t.id === 900042);
    expect(noLeague?.leagueId).toBeUndefined();
    expect(noLeague?.active).toBe(false);
    expect(r.data.find((t) => t.id === 900012)?.locationName).toBe("Millbrook ");
  });
});

describe("getRoster", () => {
  test("parses a fullSeason roster: status kept, a missing birth date stays absent", async () => {
    const f = fakeFetch((c) => {
      const id = c.url.match(/teams\/(\d+)\/roster/)?.[1] as keyof typeof rosters;
      return json(rosters[id]);
    });
    const r = await getRoster(900011, 2026, { fetch: f.impl });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.find((p) => p.personId === 900103)).toMatchObject({ statusCode: "RA", birthDate: "1991-12-01" });
    const nobirth = r.data.find((p) => p.personId === 900113);
    expect(nobirth?.fullName).toBe("Merrick Nobirth");
    expect(nobirth?.birthDate).toBeUndefined();
  });

  test("an empty roster (no roster key, or an empty list) is [] and ok, not a failure", async () => {
    const empty = fakeFetch(() => json({}));
    expect(await getRoster(900051, 2026, { fetch: empty.impl })).toEqual({ ok: true, data: [] });
    const f = fakeFetch(() => json(rosters["900051"]));
    expect(await getRoster(900051, 2026, { fetch: f.impl })).toEqual({ ok: true, data: [] });
  });
});

describe("getCoachRoster", () => {
  const coachFetch = () =>
    fakeFetch((c) => {
      const id = c.url.match(/teams\/(\d+)\/roster/)?.[1] as keyof typeof coachRosters;
      return json(coachRosters[id]);
    });

  test("asks for the coach roster with a fields= list of facts only", async () => {
    const f = coachFetch();
    await getCoachRoster(900001, 2026, { fetch: f.impl });
    const q = queryOf(f.calls[0].url);
    expect(f.calls[0].url).toContain("/teams/900001/roster?");
    expect(q.get("rosterType")).toBe("coach");
    expect(q.get("season")).toBe("2026");
    expect(q.get("hydrate")).toBe("person(birthDate,fullName)");
    expect(q.get("fields")).toBe("roster,person,id,fullName,birthDate,jobId");
  });

  test("parses every row with a person id, name and job code; a repeated row is kept for the caller to dedupe", async () => {
    const f = coachFetch();
    const r = await getCoachRoster(900001, 2026, { fetch: f.impl });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.map((c) => [c.personId, c.jobId])).toEqual([
      [910201, "MNGR"],
      [910202, "COAB"],
      [910203, "ASSM"],
      [910204, "COAP"],
      [910205, "NTRM"],
      [910201, "MNGR"],
    ]);
    expect(r.data[0]).toEqual({ personId: 910201, fullName: "Wendell Brightwater", jobId: "MNGR", birthDate: "1971-05-09" });
    expect(r.data.find((c) => c.personId === 910205)?.birthDate).toBeUndefined();
  });

  test("a row with no person id, or no job code, is dropped", async () => {
    const f = coachFetch();
    const r = await getCoachRoster(900011, 2026, { fetch: f.impl });
    expect(r.ok && r.data.map((c) => c.personId)).toEqual([910206, 910207]);
  });

  test("an empty roster (no roster key) is [] and ok; a non-object body is a failure", async () => {
    const f = coachFetch();
    expect(await getCoachRoster(900051, 2026, { fetch: f.impl })).toEqual({ ok: true, data: [] });
    const wrong = fakeFetch(() => json([1, 2]));
    expect((await getCoachRoster(900001, 2026, { fetch: wrong.impl })).ok).toBe(false);
  });

  test("a failed read is { ok: false }, never an empty roster", async () => {
    const f = fakeFetch(() => json({}, 503));
    const r = await getCoachRoster(900001, 2026, { fetch: f.impl, ...noWait });
    expect(r).toEqual({ ok: false, error: expect.stringContaining("HTTP 503") });
    expect(f.calls).toHaveLength(2);
    expect(realFetch).not.toHaveBeenCalled();
  });
});

describe("getDraft", () => {
  test("asks for /draft/{year} with a fields= list of facts only (no school, bonus or blurbs)", async () => {
    const f = fakeFetch(() => json(drafts["2026"]));
    await getDraft(2026, { fetch: f.impl });
    expect(f.calls[0].url).toContain("/draft/2026?");
    expect(queryOf(f.calls[0].url).get("fields")).toBe(
      "drafts,draftYear,rounds,picks,person,id,fullName,birthDate",
    );
  });

  test("parses the picks in order; a missing birth date stays absent; a pass, an id-less pick and a round with no picks are skipped", async () => {
    const f = fakeFetch(() => json(drafts["2026"]));
    const r = await getDraft(2026, { fetch: f.impl });
    expect(r).toEqual({
      ok: true,
      data: [
        { personId: 910301, fullName: "Ferris Lakemont", birthDate: "2005-04-07" },
        { personId: 910302, fullName: "Cass Underbrook", birthDate: "2004-12-19" },
        { personId: 910303, fullName: "Dorian Pellmoor" },
      ],
    });
  });

  test("a year with no picks yet (rounds: []) is [] and ok", async () => {
    const f = fakeFetch(() => json(drafts["2027"]));
    expect(await getDraft(2027, { fetch: f.impl })).toEqual({ ok: true, data: [] });
  });

  test("no drafts object is a failure, not an empty draft; a failed read is { ok: false }", async () => {
    const wrong = fakeFetch(() => json({ nothing: true }));
    expect((await getDraft(2026, { fetch: wrong.impl })).ok).toBe(false);
    const down = fakeFetch(() => json({}, 500));
    expect((await getDraft(2026, { fetch: down.impl, ...noWait })).ok).toBe(false);
    expect(realFetch).not.toHaveBeenCalled();
  });
});

describe("getTransactions", () => {
  test("parses person / from / to, and keeps a personless row without a person", async () => {
    const f = fakeFetch(() => json(transactions));
    const r = await getTransactions("2026-06-01", "2026-06-07", { fetch: f.impl });
    expect(f.calls[0].url).toContain("startDate=2026-06-01&endDate=2026-06-07");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.find((t) => t.id === 900204)).toMatchObject({
      personId: 900110,
      toTeamId: 900011,
      typeCode: "REL",
    });
    expect(r.data.find((t) => t.id === 900204)?.fromTeamId).toBeUndefined();
    expect(r.data.find((t) => t.id === 900201)).toMatchObject({ personId: 900107, fromTeamId: 900001, toTeamId: 900011 });
    const cashLeg = r.data.filter((t) => t.id === 900205 && t.personId === undefined);
    expect(cashLeg).toHaveLength(1);
  });
});

describe("getPeopleChanges", () => {
  test("a short page ends it: one call", async () => {
    const f = fakeFetch(() => json(peopleChanges));
    const r = await getPeopleChanges("2026-11-21T00:00:00Z", { fetch: f.impl });
    expect(f.calls).toHaveLength(1);
    expect(queryOf(f.calls[0].url).get("updatedSince")).toBe("2026-11-21T00:00:00Z");
    expect(f.calls[0].url).toContain("updatedSince=2026-11-21T00:00:00Z");
    expect(r.ok && r.data.map((p) => p.id)).toEqual([900101, 900104, 900113, 900114]);
    expect(r.ok && r.data.find((p) => p.id === 900113)?.birthDate).toBeUndefined();
  });

  test("pages with limit/offset until a short page", async () => {
    const page = (n: number) => ({
      people: Array.from({ length: n }, (_, i) => ({ id: 910000 + i, fullName: `Pager ${i}` })),
    });
    const f = fakeFetch((c) => {
      const offset = Number(queryOf(c.url).get("offset"));
      return json(offset === 0 || offset === PEOPLE_CHANGES_PAGE_SIZE ? page(PEOPLE_CHANGES_PAGE_SIZE) : page(3));
    });
    const r = await getPeopleChanges("2026-11-21", { fetch: f.impl });
    expect(f.calls.map((c) => queryOf(c.url).get("offset"))).toEqual(["0", "500", "1000"]);
    expect(queryOf(f.calls[0].url).get("limit")).toBe(String(PEOPLE_CHANGES_PAGE_SIZE));
    expect(r.ok && r.data).toHaveLength(2 * PEOPLE_CHANGES_PAGE_SIZE + 3);
  });

  test("a page that fails fails the whole read (a half list must not move a cursor)", async () => {
    const f = fakeFetch((c) =>
      queryOf(c.url).get("offset") === "0"
        ? json({ people: Array.from({ length: PEOPLE_CHANGES_PAGE_SIZE }, (_, i) => ({ id: 920000 + i })) })
        : json({}, 500),
    );
    const r = await getPeopleChanges("2026-11-21", { fetch: f.impl, ...noWait });
    expect(r.ok).toBe(false);
  });

  test("a response that ignores offset cannot page for ever", async () => {
    const f = fakeFetch(() =>
      json({ people: Array.from({ length: PEOPLE_CHANGES_PAGE_SIZE }, (_, i) => ({ id: 930000 + i })) }),
    );
    const r = await getPeopleChanges("2026-11-21", { fetch: f.impl });
    expect(r.ok).toBe(false);
    expect(f.calls).toHaveLength(MAX_PEOPLE_CHANGES_PAGES);
  });
});

describe("getPeople", () => {
  test("splits ids into chunks of at most 500 and joins the answers", async () => {
    const ids = Array.from({ length: 1001 }, (_, i) => 940000 + i);
    const f = fakeFetch((c) => {
      const asked = (queryOf(c.url).get("personIds") ?? "").split(",").map(Number);
      return json({ people: asked.map((id) => ({ id, fullName: `P${id}` })) });
    });
    const r = await getPeople(ids, { fetch: f.impl });
    expect(f.calls).toHaveLength(3);
    for (const c of f.calls) {
      expect((queryOf(c.url).get("personIds") ?? "").split(",").length).toBeLessThanOrEqual(MAX_PEOPLE_IDS_PER_CALL);
    }
    expect(r.ok && r.data).toHaveLength(1001);
  });

  test("parses the fixture; an unknown id is simply absent; no ids is no call", async () => {
    const f = fakeFetch(() => json(people));
    const r = await getPeople([900101, 900104, 900113, 1], { fetch: f.impl });
    expect(r.ok && r.data.map((p) => p.id)).toEqual([900101, 900104, 900113]);
    expect(r.ok && r.data[1]).toEqual({ id: 900104, fullName: "Dorie Ashgrove", birthDate: "2002-02-28" });
    const none = fakeFetch(() => json(people));
    expect(await getPeople([], { fetch: none.impl })).toEqual({ ok: true, data: [] });
    expect(none.calls).toHaveLength(0);
  });

  test("one failed chunk fails the whole read", async () => {
    const f = fakeFetch((_c, n) => (n === 1 ? json(people) : json({}, 400)));
    const r = await getPeople(Array.from({ length: 600 }, (_, i) => 950000 + i), { fetch: f.impl, ...noWait });
    expect(r.ok).toBe(false);
  });
});

describe("getCareerTeams", () => {
  const entries = (...teamIds: unknown[]) => teamIds.map((id) => ({ team: { id } }));

  test("parses each person's roster-entry team ids, asking for the hydrate and narrowing fields", async () => {
    const f = fakeFetch(() =>
      json({
        people: [
          { id: 900101, rosterEntries: entries(119, 147) },
          { id: 900104, rosterEntries: [] },
          { id: 900113 },
        ],
      }),
    );
    const r = await getCareerTeams([900101, 900104, 900113], { fetch: f.impl });
    expect(r).toEqual({
      ok: true,
      data: [
        { id: 900101, teamIds: [119, 147] },
        { id: 900104, teamIds: [] },
        { id: 900113, teamIds: [] },
      ],
    });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toContain("/people?");
    expect(f.calls[0].url).toContain("personIds=900101,900104,900113");
    expect(queryOf(f.calls[0].url).get("hydrate")).toBe("rosterEntries");
    expect(queryOf(f.calls[0].url).get("fields")).toBe("people,id,rosterEntries,team");
  });

  test("splits ids into chunks of at most 500 and joins the answers; no ids is no call", async () => {
    const ids = Array.from({ length: 1001 }, (_, i) => 940000 + i);
    const f = fakeFetch((c) => {
      const asked = (queryOf(c.url).get("personIds") ?? "").split(",").map(Number);
      return json({ people: asked.map((id) => ({ id, rosterEntries: entries(119) })) });
    });
    const r = await getCareerTeams(ids, { fetch: f.impl });
    expect(f.calls.map((c) => (queryOf(c.url).get("personIds") ?? "").split(",").length)).toEqual([500, 500, 1]);
    expect(r.ok && r.data).toHaveLength(1001);
    const none = fakeFetch(() => json({ people: [] }));
    expect(await getCareerTeams([], { fetch: none.impl })).toEqual({ ok: true, data: [] });
    expect(none.calls).toHaveLength(0);
  });

  test("dedupes, drops values that are not MLBAM ids, and caps at 128", async () => {
    const many = Array.from({ length: 200 }, (_, i) => 1000 + i);
    const f = fakeFetch(() =>
      json({
        people: [
          { id: 1, rosterEntries: entries(119, 147, 119, 0, -3, 1.5, "121", null, 147, 121) },
          { id: 2, rosterEntries: [...entries(...many), ...entries(...many)] },
          { id: 3, rosterEntries: [{}, { team: null }, { team: {} }, "x", null, ...entries(110)] },
        ],
      }),
    );
    const r = await getCareerTeams([1, 2, 3], { fetch: f.impl });
    expect(r.ok && r.data[0].teamIds).toEqual([119, 147, 121]);
    expect(r.ok && r.data[1].teamIds).toHaveLength(MAX_CAREER_TEAM_IDS);
    expect(r.ok && r.data[1].teamIds).toEqual(many.slice(0, MAX_CAREER_TEAM_IDS));
    expect(r.ok && r.data[2].teamIds).toEqual([110]);
  });

  test("a person MLB leaves out is absent, not an empty row", async () => {
    const f = fakeFetch(() => json({ people: [{ id: 900101, rosterEntries: entries(119) }] }));
    const r = await getCareerTeams([900101, 1], { fetch: f.impl });
    expect(r.ok && r.data.map((p) => p.id)).toEqual([900101]);
  });

  test("a malformed body is a failure result, not a throw", async () => {
    for (const body of [[], "text", null]) {
      const f = fakeFetch(() => json(body));
      const r = await getCareerTeams([900101], { fetch: f.impl });
      expect(r).toEqual({ ok: false, error: expect.stringContaining("not the expected shape") });
    }
  });

  test("an HTTP error is a failure result, one failed chunk fails the whole read", async () => {
    const bad = fakeFetch(() => json({}, 404));
    const r = await getCareerTeams([900101], { fetch: bad.impl, ...noWait });
    expect(r).toEqual({ ok: false, error: expect.stringContaining("HTTP 404") });
    const f = fakeFetch((_c, n) => (n === 1 ? json({ people: [] }) : json({}, 400)));
    const r2 = await getCareerTeams(Array.from({ length: 600 }, (_, i) => 950000 + i), { fetch: f.impl, ...noWait });
    expect(r2.ok).toBe(false);
    expect(f.calls).toHaveLength(2);
  });
});

describe("a response past the size ceiling (S2)", () => {
  const opts = (f: { impl: typeof fetch }, extra: object = {}) => ({ fetch: f.impl, ...noWait, ...extra });

  test("the default ceiling is 8 MB", () => {
    expect(MAX_RESPONSE_BYTES).toBe(8 * 1024 * 1024);
  });

  test("a declared content-length over the ceiling is refused, and the body is dropped unread", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode("{}"));
      },
      cancel() {
        cancelled = true;
      },
    });
    const f = fakeFetch(
      () => new Response(body, { status: 200, headers: { "content-length": String(MAX_RESPONSE_BYTES + 1) } }),
    );
    const res = await getTransactions("2026-06-01", "2026-06-30", opts(f));
    expect(res).toEqual({ ok: false, error: expect.stringMatching(/over the size limit/) });
    expect(cancelled).toBe(true);
    expect(f.calls).toHaveLength(1);
  });

  test("a body with no content-length is counted as it streams and cut off past the ceiling", async () => {
    let pulled = 0;
    const chunk = new TextEncoder().encode("x".repeat(1024));
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(chunk);
      },
    });
    const f = fakeFetch(() => new Response(body, { status: 200 }));
    const res = await getTransactions("2026-06-01", "2026-06-30", opts(f, { maxBytes: 10 * 1024 }));
    expect(res).toEqual({ ok: false, error: expect.stringMatching(/over the size limit/) });
    // It stopped reading at the ceiling instead of draining the endless stream.
    expect(pulled).toBeLessThan(40);
  });

  test("a multi-byte character split across stream chunks is decoded whole", async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ people: [{ id: 900001, fullName: "Zoë Ñandú" }] }));
    // Cut inside the two-byte "ë" (and again inside "Ñ"), so a per-chunk decode would corrupt it.
    const at = bytes.indexOf(0xc3) + 1;
    const at2 = bytes.lastIndexOf(0xc3) + 1;
    const parts = [bytes.slice(0, at), bytes.slice(at, at2), bytes.slice(at2)];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    });
    const f = fakeFetch(() => new Response(body, { status: 200 }));
    const res = await getPeople([900001], opts(f));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data[0].fullName).toBe("Zoë Ñandú");
  });

  test("a body exactly at the ceiling is read; one byte over is not", async () => {
    const payload = JSON.stringify({ transactions: [], pad: "" });
    const exact = payload.length;
    const f = fakeFetch(() => new Response(payload, { status: 200 }));
    expect((await getTransactions("2026-06-01", "2026-06-30", opts(f, { maxBytes: exact }))).ok).toBe(true);
    const g = fakeFetch(() => new Response(payload, { status: 200 }));
    const over = await getTransactions("2026-06-01", "2026-06-30", opts(g, { maxBytes: exact - 1 }));
    expect(over.ok).toBe(false);
  });

  test("an oversize answer is not retried and is the same refusal for every call", async () => {
    const f = fakeFetch(() => new Response("x".repeat(2000), { status: 200 }));
    for (const call of [
      () => getSeason(1, opts(f, { maxBytes: 100 })),
      () => getTeams([1], 2026, opts(f, { maxBytes: 100 })),
      () => getRoster(900001, 2026, opts(f, { maxBytes: 100 })),
    ]) {
      const res = await call();
      expect(res.ok).toBe(false);
    }
    expect(f.calls).toHaveLength(3);
  });

  test("an ordinary answer is parsed as before", async () => {
    const f = fakeFetch(() => json({ seasons: seasons["1"].seasons }));
    expect((await getSeason(1, opts(f))).ok).toBe(true);
  });
});
