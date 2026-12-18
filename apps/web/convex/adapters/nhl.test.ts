/**
 * NEO-907 (H1): the NHL adapter, against synthetic fixtures
 * (`__fixtures__/nhl-*.json`) and an injected `fetch`. Nothing here reaches the
 * NHL: the global `fetch` is replaced by a spy that fails the test if it is
 * ever called.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  NHL_URLS,
  getCoachFranchiseRecords,
  getCoaches,
  getDraft,
  getFranchiseCoachingHistories,
  getFranchiseTeams,
  getPlayerFacts,
  isNhlCoachId,
  isNhlFranchiseId,
  isNhlPlayerId,
  isNhlTeamId,
  seasonId,
  seasonOfId,
  type NhlOptions,
} from "./nhl";

const fixture = (name: string): string =>
  fs.readFileSync(path.join(__dirname, "__fixtures__", name), "utf8");

type Call = { url: string; init: RequestInit | undefined };

const json = (body: string, status = 200): Response =>
  new Response(body, { status, headers: { "content-type": "application/json" } });

function fakeFetch(answer: (call: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return answer(call, calls.length);
  }) as typeof fetch;
  return { impl, calls };
}
const serving = (name: string) => fakeFetch(() => json(fixture(name)));

const opts = (f: { impl: typeof fetch }, extra: NhlOptions = {}): NhlOptions => ({
  fetch: f.impl,
  sleep: async () => undefined,
  ...extra,
});

/** A response that says it was served from another host (what a followed redirect leaves in `url`). */
const answeredFrom = (url: string, body: string, status = 200): Response => {
  const response = json(body, status);
  Object.defineProperty(response, "url", { value: url });
  return response;
};

/** A records list as the source serves it: the rows from `start`, at most `cap` of them. */
function listOf(rows: unknown[], cap: number, total = rows.length) {
  return (call: Call): Response => {
    const start = Number(new URL(call.url).searchParams.get("start") ?? "0");
    return json(JSON.stringify({ data: rows.slice(start, start + cap), total }));
  };
}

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

describe("ids and seasons", () => {
  test("player ids are 8 and six digits; the other ids are plain digits with no leading zero", () => {
    expect(isNhlPlayerId("8999001")).toBe(true);
    for (const bad of ["899900", "89990011", "7999001", "08999001", "8999001 ", "../x", 8999001, null]) {
      expect(isNhlPlayerId(bad)).toBe(false);
    }
    expect(isNhlCoachId("901")).toBe(true);
    expect(isNhlCoachId("0")).toBe(false);
    expect(isNhlCoachId("0901")).toBe(false);
    expect(isNhlCoachId("9?x=1")).toBe(false);
    expect(isNhlFranchiseId("33")).toBe(true);
    expect(isNhlFranchiseId("1000")).toBe(false);
    expect(isNhlTeamId("68")).toBe(true);
    expect(isNhlTeamId("0")).toBe(false);
  });

  test("a season id is two consecutive years; its start year is the NB season", () => {
    expect(seasonOfId(20262027)).toBe(2026);
    expect(seasonOfId(19171918)).toBe(1917);
    for (const bad of [20262028, 20272026, 2026, 202620270, "20262027", null, 18991900, 20262026]) {
      expect(seasonOfId(bad)).toBeUndefined();
    }
    expect(seasonId(2026)).toBe(20262027);
    expect(seasonOfId(seasonId(1999))).toBe(1999);
  });
});

describe("URLs: two fixed hosts, ids and years only", () => {
  test("each read has one URL on one of the two hosts", () => {
    expect(NHL_URLS.landing("8999001")).toBe("https://api-web.nhle.com/v1/player/8999001/landing");
    expect(NHL_URLS.draft(2026)).toBe("https://records.nhl.com/site/api/draft?cayenneExp=draftYear=2026&start=0");
    expect(NHL_URLS.coaches(0)).toBe("https://records.nhl.com/site/api/coach?start=0");
    expect(NHL_URLS.coachFranchiseRecords({}, 1000)).toBe(
      "https://records.nhl.com/site/api/coach-franchise-records?cayenneExp=gameTypeId=2&include=coach.id&include=coach.playerId&start=1000",
    );
    expect(NHL_URLS.coachFranchiseRecords({ endSeason: 2026 }, 0)).toBe(
      "https://records.nhl.com/site/api/coach-franchise-records?cayenneExp=gameTypeId=2%20and%20endSeason=20262027&include=coach.id&include=coach.playerId&start=0",
    );
    expect(NHL_URLS.franchiseDetail()).toBe("https://records.nhl.com/site/api/franchise-detail?start=0");
    expect(NHL_URLS.franchiseTeams()).toBe(
      "https://records.nhl.com/site/api/franchise-team-totals?cayenneExp=gameTypeId=2&start=0",
    );
  });

  test("every call has the generic User-Agent, a JSON accept and a timeout signal", async () => {
    const f = serving("nhl-landing-8999001.json");
    await getPlayerFacts("8999001", opts(f));
    const headers = f.calls[0].init?.headers as Record<string, string>;
    expect(headers["User-Agent"]).toBe("NeonBinder/1.0 (https://neonbinder.io)");
    expect(headers["User-Agent"]).not.toContain("@");
    expect(headers.Accept).toBe("application/json");
    expect(f.calls[0].init?.signal).toBeInstanceOf(AbortSignal);
    expect(realFetch).not.toHaveBeenCalled();
  });

  test("an id or year that is not valid makes no call", async () => {
    const f = serving("nhl-landing-8999001.json");
    expect((await getPlayerFacts("../x", opts(f))).ok).toBe(false);
    expect((await getPlayerFacts("8999001/../../x", opts(f))).ok).toBe(false);
    expect((await getPlayerFacts("899900", opts(f))).ok).toBe(false);
    expect((await getDraft(20.5, opts(f))).ok).toBe(false);
    expect((await getDraft(Number.NaN, opts(f))).ok).toBe(false);
    expect((await getCoachFranchiseRecords({ endSeason: 1800 }, opts(f))).ok).toBe(false);
    expect(f.calls).toHaveLength(0);
  });
});

describe("getPlayerFacts", () => {
  test("reads names and birth date from the player's own page, nothing else", async () => {
    const f = serving("nhl-landing-8999001.json");
    const r = await getPlayerFacts("8999001", opts(f));
    expect(r).toEqual({
      ok: true,
      data: { nhlPlayerId: "8999001", firstName: "Brannock", lastName: "Veldt", birthDate: "2001-02-03" },
    });
    expect(f.calls[0].url).toBe(NHL_URLS.landing("8999001"));
    expect(JSON.stringify(r)).not.toContain("example.invalid");
  });

  test("a missing or unreal birth date is null, not a failure", async () => {
    for (const birthDate of [undefined, null, "", "2001-02-30", "soon"]) {
      const body = JSON.stringify({
        playerId: 8999001,
        firstName: { default: "Brannock" },
        lastName: { default: "Veldt" },
        ...(birthDate === undefined ? {} : { birthDate }),
      });
      const r = await getPlayerFacts("8999001", opts(fakeFetch(() => json(body))));
      expect(r).toEqual({
        ok: true,
        data: { nhlPlayerId: "8999001", firstName: "Brannock", lastName: "Veldt", birthDate: null },
      });
    }
  });

  test("a name is cleansed", async () => {
    const body = JSON.stringify({
      playerId: 8999001,
      firstName: { default: "  Brannock  Jr " },
      lastName: { default: "Veldt" },
      birthDate: "2001-02-03",
    });
    const r = await getPlayerFacts("8999001", opts(fakeFetch(() => json(body))));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.firstName).toBe("Brannock Jr");
  });

  test("the answer's own id must be the one asked for; a name must be there", async () => {
    const other = await getPlayerFacts("8999002", opts(serving("nhl-landing-8999001.json")));
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.error).toContain("not the player asked for");
    for (const body of [
      JSON.stringify({ playerId: 8999001, firstName: { default: "Brannock" } }),
      JSON.stringify({ playerId: 8999001, firstName: "Brannock", lastName: "Veldt" }),
      JSON.stringify({ playerId: 8999001, firstName: { default: " " }, lastName: { default: "Veldt" } }),
    ]) {
      expect((await getPlayerFacts("8999001", opts(fakeFetch(() => json(body))))).ok).toBe(false);
    }
  });

  test("a 404 is a failure for this player, with its status, and is not retried", async () => {
    const f = fakeFetch(() => json('{"message":"Not Found"}', 404));
    const r = await getPlayerFacts("8999001", opts(f));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(404);
    expect(f.calls).toHaveLength(1);
  });
});

describe("getDraft", () => {
  test("reads the picks in order; a pick with no id is returned with a null id", async () => {
    const f = serving("nhl-draft-2026.json");
    const r = await getDraft(2026, opts(f));
    if (!r.ok) throw new Error(r.error);
    expect(f.calls[0].url).toBe(NHL_URLS.draft(2026));
    expect(r.data.picks).toEqual([
      { nhlPlayerId: "8999101", fullName: "Alder Quill", birthDate: "2008-01-02", draftYear: 2026, overallPick: 1 },
      { nhlPlayerId: null, fullName: "FORFEIT", birthDate: null, draftYear: 2026, overallPick: 63 },
      // An id that does not fit is no id; an unreal birth date is none; a pick number of 0 is none.
      { nhlPlayerId: null, fullName: "Bad Id Pick", birthDate: null, draftYear: 2026, overallPick: null },
      // No playerName: the first and last name are joined. A date-time keeps its date.
      { nhlPlayerId: "8999106", fullName: "Corin Mallow", birthDate: "2008-07-08", draftYear: 2026, overallPick: 7 },
    ]);
  });

  test("a pick of another year and a pick with no name are dropped and counted", async () => {
    const r = await getDraft(2026, opts(serving("nhl-draft-2026.json")));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.skipped).toBe(2);
  });

  test("an empty list is a valid answer: a draft that has not happened", async () => {
    const f = fakeFetch(() => json('{"data":[],"total":0}'));
    expect(await getDraft(2027, opts(f))).toEqual({ ok: true, data: { picks: [], skipped: 0 } });
    expect(f.calls).toHaveLength(1);
  });

  test("a draft longer than one page is read to its total", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({
      playerId: 8999200 + i,
      playerName: `Pick Number${i}`,
      birthDate: "2008-01-01",
      draftYear: 2026,
      overallPickNumber: i + 1,
    }));
    const f = fakeFetch(listOf(rows, 2));
    const r = await getDraft(2026, opts(f));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.picks.map((p) => p.overallPick)).toEqual([1, 2, 3, 4, 5]);
    expect(f.calls.map((c) => new URL(c.url).searchParams.get("start"))).toEqual(["0", "2", "4"]);
  });
});

describe("getCoaches", () => {
  test("reads id, player id, name and birth date; a date-time keeps its date", async () => {
    const r = await getCoaches(opts(serving("nhl-coach.json")));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.coaches).toEqual([
      { nhlCoachId: "901", nhlPlayerId: "8999201", fullName: "Hollis Brandt", birthDate: "1960-04-12" },
      { nhlCoachId: "902", nhlPlayerId: null, fullName: "Ines Corwell", birthDate: null },
      // An unusable player id is null, never a guess.
      { nhlCoachId: "904", nhlPlayerId: null, fullName: "Pax Dunmore", birthDate: "1975-09-09" },
    ]);
  });

  test("an entry with id 0 or no name is dropped and counted; biography text is never returned", async () => {
    const r = await getCoaches(opts(serving("nhl-coach.json")));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.skipped).toBe(2);
    expect(JSON.stringify(r)).not.toContain("biography");
  });

  test("a list the source says is longer than it sent fails, never a partial list", async () => {
    const first = { id: 901, fullName: "Hollis Brandt" };
    const r = await getCoaches(opts(fakeFetch(listOf([first], 1000, 3))));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("list ended at 1 rows, total says 3");
  });
});

describe("getCoachFranchiseRecords", () => {
  test("reads regular-season records with ids, names and seasons as start years", async () => {
    const f = serving("nhl-coach-franchise-records.json");
    const r = await getCoachFranchiseRecords({}, opts(f));
    if (!r.ok) throw new Error(r.error);
    expect(f.calls[0].url).toBe(NHL_URLS.coachFranchiseRecords());
    expect(r.data.records).toEqual([
      {
        nhlCoachId: "901",
        nhlPlayerId: "8999201",
        coachName: "Hollis Brandt",
        franchiseId: "91",
        startSeason: 2019,
        endSeason: 2026,
        seasons: 8,
      },
      // 2000 to 2010 is eleven seasons: nine of them is a gap the rules must find.
      {
        nhlCoachId: "902",
        nhlPlayerId: null,
        coachName: "Ines Corwell",
        franchiseId: "92",
        startSeason: 2000,
        endSeason: 2010,
        seasons: 9,
      },
      {
        nhlCoachId: "906",
        nhlPlayerId: null,
        coachName: "Odd Player Id",
        franchiseId: "93",
        startSeason: 2012,
        endSeason: 2012,
        seasons: 1,
      },
    ]);
  });

  test("a playoff row, a row with no coach id, an inverted span, no name or no seasons is dropped and counted", async () => {
    const r = await getCoachFranchiseRecords({}, opts(serving("nhl-coach-franchise-records.json")));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.skipped).toBe(5);
  });

  test("the nightly read filters by end season, in the URL", async () => {
    const f = serving("nhl-coach-franchise-records.json");
    await getCoachFranchiseRecords({ endSeason: 2026 }, opts(f));
    expect(f.calls[0].url).toContain("cayenneExp=gameTypeId=2%20and%20endSeason=20262027");
    expect(f.calls[0].url).toContain("include=coach.id&include=coach.playerId");
  });

  test("more rows than one page are read with start= until total, in order, with no row twice", async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({
      id: i + 1,
      coach: { id: 1000 + (i % 900), playerId: null },
      coachName: `Coach Number${i}`,
      franchiseId: 1 + (i % 40),
      gameTypeId: 2,
      startSeason: seasonId(2000 + (i % 20)),
      endSeason: seasonId(2000 + (i % 20)),
      seasons: 1,
    }));
    const f = fakeFetch(listOf(rows, 1000));
    const r = await getCoachFranchiseRecords({}, opts(f));
    if (!r.ok) throw new Error(r.error);
    expect(f.calls.map((c) => new URL(c.url).searchParams.get("start"))).toEqual(["0", "1000", "2000"]);
    expect(r.data.skipped).toBe(0);
    expect(r.data.records).toHaveLength(2500);
    expect(r.data.records.map((x) => x.coachName)).toEqual(rows.map((x) => x.coachName));
  });

  test("the rows read must equal total: a page that comes back empty early fails", async () => {
    const rows = Array.from({ length: 3 }, (_, i) => ({ id: i + 1 }));
    const r = await getCoachFranchiseRecords({}, opts(fakeFetch(listOf(rows, 1000, 1090))));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("total says 1090");
  });

  test("more rows than total fails", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ id: i + 1 }));
    const r = await getCoachFranchiseRecords({}, opts(fakeFetch(listOf(rows, 1000, 4))));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("read 5 rows, total says 4");
  });

  test("a total that changes between pages fails", async () => {
    const f = fakeFetch((call) => {
      const start = Number(new URL(call.url).searchParams.get("start"));
      return json(JSON.stringify({ data: [{ id: start + 1 }, { id: start + 2 }], total: start === 0 ? 6 : 7 }));
    });
    const r = await getCoachFranchiseRecords({}, opts(f));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("total changed between pages");
  });

  test("a list that never ends is stopped by a page limit", async () => {
    const f = fakeFetch(() => json(JSON.stringify({ data: [{ id: 1 }], total: 10_000 })));
    const r = await getCoachFranchiseRecords({}, opts(f));
    expect(r.ok).toBe(false);
    expect(f.calls.length).toBeLessThanOrEqual(20);
  });

  test("a total that is absent, negative or huge fails", async () => {
    for (const body of ['{"data":[]}', '{"data":[],"total":-1}', '{"data":[],"total":"3"}', '{"data":[],"total":999999999}']) {
      expect((await getCoachFranchiseRecords({}, opts(fakeFetch(() => json(body))))).ok).toBe(false);
    }
  });
});

describe("getFranchiseCoachingHistories", () => {
  test("returns each franchise's coaching history as the raw HTML, and nothing else of the franchise", async () => {
    const r = await getFranchiseCoachingHistories(opts(serving("nhl-franchise-detail.json")));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.histories).toEqual([
      {
        franchiseId: "91",
        html: '<ul class="striped-list">\r\n\t<li>Hollis Brandt: Oct. 3, 2019&nbsp;&ndash; Present</li>\r\n</ul>',
      },
      { franchiseId: "92", html: "" },
      { franchiseId: "93", html: "" },
    ]);
    expect(JSON.stringify(r)).not.toContain("Ignored");
  });

  test("an entry with no usable franchise id is dropped and counted", async () => {
    const r = await getFranchiseCoachingHistories(opts(serving("nhl-franchise-detail.json")));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.skipped).toBe(1);
  });
});

describe("getFranchiseTeams", () => {
  test("reads which team id each franchise played under, by season; null means current", async () => {
    const f = serving("nhl-franchise-team-totals.json");
    const r = await getFranchiseTeams(opts(f));
    if (!r.ok) throw new Error(r.error);
    expect(f.calls[0].url).toBe(NHL_URLS.franchiseTeams());
    expect(r.data.teams).toEqual([
      { franchiseId: "91", nhlTeamId: "911", firstSeason: 1967, lastSeason: 1992 },
      { franchiseId: "91", nhlTeamId: "912", firstSeason: 1993, lastSeason: null },
    ]);
  });

  test("a playoff row, an inverted span, team id 0 and an unreal season are dropped and counted", async () => {
    const r = await getFranchiseTeams(opts(serving("nhl-franchise-team-totals.json")));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.skipped).toBe(4);
  });
});

describe("every read fails as a result, never a throw", () => {
  const reads: Array<[string, (o: NhlOptions) => Promise<{ ok: boolean; error?: string }>]> = [
    ["player", (o) => getPlayerFacts("8999001", o)],
    ["draft", (o) => getDraft(2026, o)],
    ["coaches", (o) => getCoaches(o)],
    ["coach records", (o) => getCoachFranchiseRecords({}, o)],
    ["franchise histories", (o) => getFranchiseCoachingHistories(o)],
    ["franchise teams", (o) => getFranchiseTeams(o)],
  ];

  test.each(reads)("%s: an answer from another host is refused, and says so", async (_name, read) => {
    const f = fakeFetch(() => answeredFrom("https://elsewhere.invalid/x", fixture("nhl-landing-8999001.json")));
    const r = await read(opts(f));
    expect(r.ok).toBe(false);
    expect(r.error).toContain("redirected to another host");
  });

  test.each(reads)("%s: the other NHL host is refused too: each request stays on the host it asked", async (_name, read) => {
    const f = fakeFetch((call) =>
      answeredFrom(
        call.url.startsWith("https://records.nhl.com") ? "https://api-web.nhle.com/v1/x" : "https://records.nhl.com/x",
        "{}",
      ),
    );
    expect((await read(opts(f))).ok).toBe(false);
  });

  test.each(reads)("%s: a thrown fetch is a failed read", async (_name, read) => {
    const f = fakeFetch(() => {
      throw new Error("socket closed");
    });
    const r = await read(opts(f));
    expect(r.ok).toBe(false);
    expect(r.error).toContain("socket closed");
  });

  test.each(reads)("%s: a 500 is retried once, then fails", async (_name, read) => {
    const f = fakeFetch(() => json("{}", 500));
    expect((await read(opts(f))).ok).toBe(false);
    expect(f.calls).toHaveLength(2);
  });

  test.each(reads)("%s: a body that is not JSON fails", async (_name, read) => {
    const r = await read(opts(fakeFetch(() => json("<html>Bad gateway</html>"))));
    expect(r.ok).toBe(false);
    expect(r.error).toContain("not JSON");
  });

  test.each(reads)("%s: a body over the size limit fails, by its bytes and by its declared length", async (_name, read) => {
    const big = fakeFetch(() => json(fixture("nhl-landing-8999001.json")));
    const a = await read(opts(big, { maxBytes: 20 }));
    expect(a.ok).toBe(false);
    expect(a.error).toContain("over the size limit");
    const declared = fakeFetch(
      () => new Response("{}", { status: 200, headers: { "content-length": String(50 * 1024 * 1024) } }),
    );
    expect((await read(opts(declared))).ok).toBe(false);
  });

  test.each(reads.slice(1))("%s: a body of the wrong shape fails (a list is not a page)", async (_name, read) => {
    for (const body of ["[]", "null", '"x"', '{"data":{},"total":0}']) {
      expect((await read(opts(fakeFetch(() => json(body))))).ok).toBe(false);
    }
  });

  test("an object where the player page was expected, or an array, fails", async () => {
    expect((await getPlayerFacts("8999001", opts(fakeFetch(() => json("[]"))))).ok).toBe(false);
    expect((await getPlayerFacts("8999001", opts(fakeFetch(() => json("null"))))).ok).toBe(false);
  });
});
