/**
 * NEO-956: the ESPN soccer adapter, against made-up answers and an injected
 * `fetch`. Nothing here reaches ESPN: the global `fetch` is replaced by a spy
 * that fails the test if it is ever called.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { isInsideRegularSeason } from "./espnCoaches";
import {
  createEspnSoccerClient,
  ESPN_SOCCER_CLUB_NAME_MAX,
  ESPN_SOCCER_LEAGUES,
  ESPN_SOCCER_MAX_IN_FLIGHT,
  ESPN_SOCCER_URLS,
  type EspnSoccerLeagueSlug,
  type EspnSoccerOptions,
} from "./espnSoccer";

type Call = { url: string; init: RequestInit | undefined };

const json = (body: unknown, status = 200): Response =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function fakeFetch(answer: (call: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return answer(call, calls.length);
  }) as typeof fetch;
  return { impl, calls };
}
const serving = (body: unknown, status = 200) => fakeFetch(() => json(body, status));

const client = (f: { impl: typeof fetch }, extra: EspnSoccerOptions = {}) =>
  createEspnSoccerClient({ fetch: f.impl, sleep: async () => undefined, ...extra });

const athlete = (id: string, displayName: string, more: Record<string, unknown> = {}) => ({
  id,
  displayName,
  ...more,
});
const roster = (athletes: unknown[], year = 2026) => ({
  season: { year, displayName: `${year} Made Up League` },
  athletes,
});
const teamList = (teams: unknown[]) => ({
  sports: [{ leagues: [{ teams: teams.map((team) => ({ team })) }] }],
});

let realFetch: ReturnType<typeof vi.fn>;
beforeEach(() => {
  realFetch = vi.fn(() => {
    throw new Error("the real fetch must never be called in a unit test");
  });
  vi.stubGlobal("fetch", realFetch);
});
afterEach(() => {
  expect(realFetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("leagues and URLs", () => {
  test("club leagues only, each listed once, domestic before continental in each gender", () => {
    const slugs = ESPN_SOCCER_LEAGUES.map((l) => l.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(slugs.filter((s) => s.startsWith("fifa."))).toEqual([]);
    for (const gender of ["men", "women"] as const) {
      const kinds = ESPN_SOCCER_LEAGUES.filter((l) => l.gender === gender).map((l) => l.kind);
      expect(kinds.indexOf("continental")).toBe(kinds.length - 1);
    }
    expect(ESPN_SOCCER_LEAGUES.filter((l) => l.gender === "women").map((l) => l.slug)).toEqual([
      "usa.nwsl",
      "usa.w.usl.1",
      "eng.w.1",
      "esp.w.1",
      "fra.w.1",
      "mex.w.1",
      "aus.w.1",
      "uefa.wchampions",
    ]);
    expect(ESPN_SOCCER_LEAGUES.filter((l) => l.gender === "men")).toHaveLength(27);
  });

  test("clubs and rosters come from the site.web.api host, season dates from the core host", () => {
    expect(ESPN_SOCCER_URLS.teams("eng.1")).toBe(
      "https://site.web.api.espn.com/apis/site/v2/sports/soccer/eng.1/teams?limit=200",
    );
    expect(ESPN_SOCCER_URLS.roster("usa.nwsl", "900")).toBe(
      "https://site.web.api.espn.com/apis/site/v2/sports/soccer/usa.nwsl/teams/900/roster",
    );
    expect(ESPN_SOCCER_URLS.season("swe.1", 2027)).toBe(
      "https://sports.core.api.espn.com/v2/sports/soccer/leagues/swe.1/seasons/2027",
    );
  });

  test("every request has a generic browser User-Agent and a timeout signal", async () => {
    const f = serving(roster([athlete("900001", "Test Player")]));
    await client(f).getRoster("eng.1", "900");
    const headers = new Headers(f.calls[0].init?.headers);
    expect(headers.get("user-agent")).toBe("Mozilla/5.0");
    expect([...headers.values()].join(" ")).not.toMatch(/neonbinder|@/i);
    expect(f.calls[0].init?.signal).toBeInstanceOf(AbortSignal);
  });

  test("an id, year or league that is not one makes no call", async () => {
    const f = serving(roster([]));
    const c = client(f);
    expect((await c.getRoster("eng.1", "../x")).ok).toBe(false);
    expect((await c.getRoster("eng.1", "0")).ok).toBe(false);
    expect((await c.getRoster("fifa.world" as EspnSoccerLeagueSlug, "900")).ok).toBe(false);
    expect((await c.listClubs("../x" as EspnSoccerLeagueSlug)).ok).toBe(false);
    expect((await c.getSeasonDates("eng.1", 20.5)).ok).toBe(false);
    expect((await c.getSeasonDates("x" as EspnSoccerLeagueSlug, 2026)).ok).toBe(false);
    expect(f.calls).toHaveLength(0);
  });
});

describe("listClubs", () => {
  test("returns ids and cleansed, decoded names; unusable and repeated entries are dropped", async () => {
    const f = serving(
      teamList([
        { id: "900", displayName: "Made Up &amp; Sons " },
        { id: 901, displayName: "B\\ois FC" },
        { id: "900", displayName: "Made Up & Sons" },
        { id: "abc", displayName: "No Id" },
        { id: "902", displayName: " " },
      ]),
    );
    expect(await client(f).listClubs("eng.1")).toEqual({
      ok: true,
      data: {
        clubs: [
          { teamId: "900", name: "Made Up & Sons" },
          { teamId: "901", name: "Bois FC" },
        ],
        skipped: 2,
      },
    });
  });

  test(`a club named past ${ESPN_SOCCER_CLUB_NAME_MAX} characters is skipped and counted`, async () => {
    expect(ESPN_SOCCER_CLUB_NAME_MAX).toBe(120);
    const fits = "a".repeat(120);
    const f = serving(
      teamList([
        { id: "900", displayName: fits },
        { id: "901", displayName: "b".repeat(121) },
      ]),
    );
    expect(await client(f).listClubs("eng.1")).toEqual({
      ok: true,
      data: { clubs: [{ teamId: "900", name: fits }], skipped: 1 },
    });
  });

  test("no team list, or a list naming no team, is an error", async () => {
    for (const body of [{}, { sports: [] }, teamList([]), teamList([{ id: "x" }])]) {
      expect((await client(serving(body)).listClubs("eng.1")).ok).toBe(false);
    }
  });
});

describe("getRoster", () => {
  test("types each athlete with the season year the answer gives", async () => {
    const f = serving(
      roster(
        [
          athlete("900001", "Alex Example", { dateOfBirth: "1998-09-28T07:00Z", gender: "FEMALE" }),
          athlete("900002", "Sam Sample"),
          athlete("900003", "Bad Date", { dateOfBirth: "1998-02-31T07:00Z" }),
        ],
        2027,
      ),
    );
    const result = await client(f).getRoster("swe.1", "900");
    expect(result).toEqual({
      ok: true,
      data: {
        empty: false,
        seasonYear: 2027,
        skipped: 0,
        players: [
          { athleteId: "900001", fullName: "Alex Example", birthDate: "1998-09-28", seasonYear: 2027 },
          { athleteId: "900002", fullName: "Sam Sample", seasonYear: 2027 },
          { athleteId: "900003", fullName: "Bad Date", seasonYear: 2027 },
        ],
      },
    });
  });

  test("names are entity-decoded and cleansed; fullName stands in for a missing displayName", async () => {
    const f = serving(
      roster([
        athlete("900001", "Stefan Exampl&#269;"),
        athlete("900002", "Sam O&#x27;Sample"),
        athlete("900003", "Wil\\mer   Te\u00adst"),
        athlete("900004", "Odd &nothing; &#0; Name"),
        { id: "900005", fullName: "Only Full" },
      ]),
    );
    const result = await client(f).getRoster("eng.1", "900");
    if (!result.ok) throw new Error(result.error);
    expect(result.data.players.map((p) => p.fullName)).toEqual([
      "Stefan Exampl\u010d",
      "Sam O'Sample",
      "Wilmer Test",
      "Odd &nothing; &#0; Name",
      "Only Full",
    ]);
  });

  test("an entry with no usable id or name is counted; a repeated athlete is listed once", async () => {
    const f = serving(
      roster([
        athlete("900001", "Alex Example"),
        athlete("900001", "Alex Example"),
        athlete("abc", "No Id"),
        { id: "900002" },
        null,
      ]),
    );
    const result = await client(f).getRoster("eng.1", "900");
    expect(result).toMatchObject({ ok: true, data: { skipped: 3, players: [{ athleteId: "900001" }] } });
  });

  test("an empty roster is a valid, empty result, with or without a season", async () => {
    expect(await client(serving(roster([]))).getRoster("nor.1", "900")).toEqual({
      ok: true,
      data: { empty: true, seasonYear: 2026, players: [], skipped: 0 },
    });
    expect(await client(serving({ athletes: [] })).getRoster("nor.1", "900")).toEqual({
      ok: true,
      data: { empty: true, players: [], skipped: 0 },
    });
  });

  test.each([
    ["not JSON", "<html>"],
    ["not an object", []],
    ["no athletes list", { season: { year: 2026 } }],
    ["athletes not a list", { season: { year: 2026 }, athletes: {} }],
    ["players but no season year", { athletes: [athlete("900001", "Alex Example")] }],
    ["a season year that is not a year", { season: { year: "2026" }, athletes: [athlete("900001", "A B")] }],
    ["nobody usable", roster([{ items: [athlete("900001", "Alex Example")] }])],
  ])("a malformed roster is an error: %s", async (_what, body) => {
    const result = await client(serving(body)).getRoster("eng.1", "900");
    expect(result.ok).toBe(false);
  });

  test("a failed club is an error for that club only", async () => {
    const f = fakeFetch((call) =>
      call.url.includes("/900/") ? json({ code: 404 }, 404) : json(roster([athlete("900001", "A B")])),
    );
    const c = client(f);
    expect(await c.getRoster("eng.1", "900")).toMatchObject({ ok: false, status: 404 });
    expect((await c.getRoster("eng.1", "901")).ok).toBe(true);
    expect(c.refusal()).toBeUndefined();
  });

  test("an answer over the size limit, or from another host, is refused", async () => {
    const big = await client(serving(roster([])), { maxBytes: 5 }).getRoster("eng.1", "900");
    expect(big).toMatchObject({ ok: false, error: expect.stringContaining("size limit") });
    const moved = fakeFetch(() => {
      const response = json(roster([]));
      Object.defineProperty(response, "url", { value: "https://elsewhere.example/x" });
      return response;
    });
    expect((await client(moved).getRoster("eng.1", "900")).ok).toBe(false);
  });

  test("a thrown fetch is a result, never a throw", async () => {
    const f = fakeFetch(() => {
      throw new Error("socket closed");
    });
    expect(await client(f).getRoster("eng.1", "900")).toMatchObject({
      ok: false,
      error: expect.stringContaining("socket closed"),
    });
  });
});

describe("getSeasonDates", () => {
  const season = { year: 2026, startDate: "2026-06-01T04:00Z", endDate: "2027-06-01T03:59Z" };

  test("returns the dates as written and as instants, for the caller's window check", async () => {
    const result = await client(serving(season)).getSeasonDates("eng.1", 2026);
    if (!result.ok) throw new Error(result.error);
    expect(result.data).toEqual({
      startDate: season.startDate,
      endDate: season.endDate,
      startsAt: Date.parse(season.startDate),
      endsAt: Date.parse(season.endDate),
    });
    expect(isInsideRegularSeason(result.data, Date.parse("2026-12-29T00:00Z"))).toBe(true);
    expect(isInsideRegularSeason(result.data, Date.parse("2026-05-31T00:00Z"))).toBe(false);
  });

  test.each([
    ["not an object", []],
    ["another year", { ...season, year: 2025 }],
    ["no start", { year: 2026, endDate: season.endDate }],
    ["an unreadable end", { ...season, endDate: "June 2027" }],
    ["end before start", { ...season, endDate: "2026-01-01T00:00Z" }],
  ])("is a failed read, never a guess: %s", async (_what, body) => {
    expect((await client(serving(body)).getSeasonDates("eng.1", 2026)).ok).toBe(false);
  });
});

describe("limits", () => {
  /** A fetch whose answers are released by hand. */
  function held() {
    const open: ((response: Response) => void)[] = [];
    const f = fakeFetch(() => new Promise<Response>((resolve) => open.push(resolve)));
    return { ...f, open };
  }
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const many = (c: ReturnType<typeof createEspnSoccerClient>, n: number) =>
    Array.from({ length: n }, (_, i) => c.getRoster("eng.1", String(900 + i)));

  test(`at most ${ESPN_SOCCER_MAX_IN_FLIGHT} requests are in flight`, async () => {
    expect(ESPN_SOCCER_MAX_IN_FLIGHT).toBe(4);
    const f = held();
    const reads = many(client(f), 10);
    await flush();
    expect(f.calls).toHaveLength(4);
    for (let released = 0; released < 10; released++) {
      f.open[released](json(roster([])));
      await flush();
      expect(f.calls.length).toBe(Math.min(10, released + 1 + 4));
    }
    expect((await Promise.all(reads)).every((r) => r.ok)).toBe(true);
  });

  test("a 403 stops the client: nothing waiting or later is sent", async () => {
    const f = held();
    const c = client(f);
    const reads = many(c, 10);
    await flush();
    f.open[0](json({}, 403));
    for (const release of f.open.slice(1)) release(json(roster([])));
    const results = await Promise.all(reads);
    expect(f.calls).toHaveLength(4);
    expect(c.refusal()).toBe(403);
    expect(results[0]).toMatchObject({ ok: false, status: 403 });
    expect(results.slice(1, 4).every((r) => r.ok)).toBe(true);
    for (const result of results.slice(4)) expect(result).toMatchObject({ ok: false, status: 403 });
    expect(await c.listClubs("eng.1")).toMatchObject({ ok: false, status: 403 });
    expect(await c.getSeasonDates("eng.1", 2026)).toMatchObject({ ok: false, status: 403 });
    expect(f.calls).toHaveLength(4);
  });

  test("a 429 is not retried and stops the client", async () => {
    const f = serving({}, 429);
    const c = client(f);
    expect(await c.getRoster("eng.1", "900")).toMatchObject({ ok: false, status: 429 });
    expect(c.refusal()).toBe(429);
    expect(await c.getRoster("eng.1", "901")).toMatchObject({ ok: false, status: 429 });
    expect(f.calls).toHaveLength(1);
  });

  test("a 5xx is retried once and does not stop the client", async () => {
    const recovers = fakeFetch((_call, n) => (n === 1 ? json({}, 503) : json(roster([]))));
    expect((await client(recovers).getRoster("eng.1", "900")).ok).toBe(true);
    expect(recovers.calls).toHaveLength(2);

    const down = serving({}, 500);
    const c = client(down);
    expect(await c.getRoster("eng.1", "900")).toMatchObject({ ok: false, status: 500 });
    expect(down.calls).toHaveLength(2);
    expect(c.refusal()).toBeUndefined();
  });

  test("a stop belongs to its own client", async () => {
    const refused = client(serving({}, 403));
    await refused.getRoster("eng.1", "900");
    expect((await client(serving(roster([]))).getRoster("eng.1", "900")).ok).toBe(true);
  });
});

describe("what an answer says about itself", () => {
  const read = async (body: unknown) => {
    const res = await client(serving(body)).getRoster("eng.1", "9400001");
    if (!res.ok) throw new Error(res.error);
    return res.data;
  };

  test("a squad from another season than the label is passed on as dataFromSeason", async () => {
    const body = { ...roster([athlete("9400101", "Invented Person")]), dataFromSeason: 2027 };
    expect(await read(body)).toMatchObject({ seasonYear: 2026, dataFromSeason: 2027 });
    expect(await read(roster([athlete("9400101", "Invented Person")]))).not.toHaveProperty("dataFromSeason");
    expect(await read({ ...roster([]), dataFromSeason: 2027 })).toMatchObject({ empty: true, dataFromSeason: 2027 });
  });

  test("a capital straight after a lower-case letter written as an entity marks the name", async () => {
    const data = await read(
      roster([
        athlete("9400101", "Invented Dem&#305;R"),
        athlete("9400102", "Ba&#287;Li Invented"),
        // An entity that leaves the capitals right is not marked, and neither is
        // a capital inside a word written without an entity.
        athlete("9400103", "Invented Kova&#269;"),
        athlete("9400104", "Invented McPerson"),
        athlete("9400105", "&#199;a Invented"),
      ]),
    );
    expect(data.players.map((p) => [p.athleteId, p.miscased ?? false])).toEqual([
      ["9400101", true],
      ["9400102", true],
      ["9400103", false],
      ["9400104", false],
      ["9400105", false],
    ]);
    expect(data.players[0].fullName).toBe("Invented DemıR");
  });
});
