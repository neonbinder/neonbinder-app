/**
 * NEO-834 (A3): the ESPN coach adapter, against the synthetic fixtures
 * (`lib/basketballSync/__fixtures__`) and an injected `fetch`. Nothing here
 * reaches ESPN: the global `fetch` is replaced by a spy that fails the test if
 * it is ever called.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  D1_TEAMS_ESPN_OMITS,
  ESPN_COACH_URLS,
  ESPN_COLLEGE_URLS,
  getCoachDetail,
  getCollegeD1Teams,
  getCollegeHeadCoach,
  getCollegeRegularSeasonWindow,
  getCurrentCoaches,
  getRegularSeasonWindow,
  getTeamSeasonCoachIds,
  isInsideRegularSeason,
  type EspnCoachOptions,
} from "./espnCoaches";
import { getLatestAssetYear, getResponse } from "./releaseFiles";

const fixture = (name: string): string =>
  fs.readFileSync(path.join(__dirname, "..", "lib", "basketballSync", "__fixtures__", name), "utf8");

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

const opts = (f: { impl: typeof fetch }, extra: EspnCoachOptions = {}): EspnCoachOptions => ({
  fetch: f.impl,
  sleep: async () => undefined,
  ...extra,
});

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

describe("URLs: fixed hosts, ids only", () => {
  test("the current coach comes from the site.web.api host, the history from the core host", () => {
    expect(ESPN_COACH_URLS.siteRoster("wnba", "3")).toBe(
      "https://site.web.api.espn.com/apis/site/v2/sports/basketball/wnba/teams/3/roster",
    );
    expect(ESPN_COACH_URLS.teamSeasonCoaches("nba", 2015, "9")).toBe(
      "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/seasons/2015/teams/9/coaches",
    );
    expect(ESPN_COACH_URLS.coach("nba", 2015, "425")).toBe(
      "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/seasons/2015/coaches/425",
    );
  });

  test("every call has the generic User-Agent and a timeout signal", async () => {
    const f = serving("site-roster-coach.json");
    await getCurrentCoaches("wnba", "9000101", opts(f));
    const headers = f.calls[0].init?.headers as Record<string, string>;
    expect(headers["User-Agent"]).toBe("NeonBinder/1.0 (https://neonbinder.io)");
    expect(headers["User-Agent"]).not.toContain("@");
    expect(f.calls[0].init?.signal).toBeInstanceOf(AbortSignal);
    expect(realFetch).not.toHaveBeenCalled();
  });

  test("an id that is not digits makes no call", async () => {
    const f = serving("site-roster-coach.json");
    expect((await getCurrentCoaches("nba", "../x", opts(f))).ok).toBe(false);
    expect((await getTeamSeasonCoachIds("nba", 2015, "9?x=1", opts(f))).ok).toBe(false);
    expect((await getTeamSeasonCoachIds("nba", 15.5, "9", opts(f))).ok).toBe(false);
    expect((await getCoachDetail("nba", 2015, "425/../x", opts(f))).ok).toBe(false);
    expect(f.calls).toHaveLength(0);
  });
});

describe("ids are read with the slot guards", () => {
  test("a coach $ref with id 0 or a leading zero is skipped and counted; the rest of the list still reads", async () => {
    const ref = (id: string) => ({
      $ref: `http://sports.core.api.espn.com/v2/sports/basketball/leagues/wnba/seasons/2026/coaches/${id}?lang=en`,
    });
    const f = fakeFetch(() => json(JSON.stringify({ count: 4, items: [ref("0"), ref("0012"), ref("9100004"), ref("9100005")] })));
    const r = await getTeamSeasonCoachIds("wnba", 2026, "9000103", opts(f));
    expect(r).toEqual({ ok: true, data: { ids: ["9100004", "9100005"], skipped: 2 } });
  });

  test("a current coach with id 0 or a leading zero is skipped and counted", async () => {
    const body = JSON.stringify({
      coach: [
        { id: "0", firstName: "Zero", lastName: "Coach" },
        { id: "0042", firstName: "Padded", lastName: "Coach" },
        { id: 9100002, firstName: "Fine", lastName: "Coach" },
      ],
    });
    const r = await getCurrentCoaches("nba", "9000102", opts(fakeFetch(() => json(body))));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.coaches.map((c) => c.id)).toEqual(["9100002"]);
    expect(r.data.skipped).toBe(2);
  });

  test("a team or coach id of 0 or with a leading zero makes no call", async () => {
    const f = serving("site-roster-coach.json");
    expect((await getCurrentCoaches("nba", "0", opts(f))).ok).toBe(false);
    expect((await getCurrentCoaches("nba", "07", opts(f))).ok).toBe(false);
    expect((await getTeamSeasonCoachIds("nba", 2015, "0", opts(f))).ok).toBe(false);
    expect((await getCoachDetail("nba", 2015, "0", opts(f))).ok).toBe(false);
    expect((await getCoachDetail("nba", 2015, "0425", opts(f))).ok).toBe(false);
    expect(f.calls).toHaveLength(0);
  });
});

/** A response that says it was served from another host (what a followed redirect leaves in `url`). */
const answeredFrom = (url: string, body: string, status = 200): Response => {
  const response = json(body, status);
  Object.defineProperty(response, "url", { value: url });
  return response;
};

describe("redirects: an ESPN answer from another host is refused", () => {
  const coachesUrl = ESPN_COACH_URLS.teamSeasonCoaches("nba", 2015, "9000101");

  test("every ESPN read refuses an answer whose final URL is on another host, and says so", async () => {
    const f = fakeFetch(() => answeredFrom("https://elsewhere.invalid/x", fixture("core-team-9000103-2026.json")));
    const r = await getTeamSeasonCoachIds("nba", 2015, "9000101", opts(f));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("redirected to another host");
    expect((await getCurrentCoaches("nba", "9000101", opts(f))).ok).toBe(false);
    expect((await getCoachDetail("nba", 2015, "9100001", opts(f))).ok).toBe(false);
    expect((await getRegularSeasonWindow("nba", 2027, opts(f))).ok).toBe(false);
  });

  test("an answer from the other ESPN host is refused too: each request stays on the host it asked", async () => {
    const f = fakeFetch(() => answeredFrom(ESPN_COACH_URLS.siteRoster("nba", "9000101"), fixture("core-team-9000103-2026.json")));
    expect((await getTeamSeasonCoachIds("nba", 2015, "9000101", opts(f))).ok).toBe(false);
  });

  test("an answer from the asked host reads as before", async () => {
    const f = fakeFetch(() => answeredFrom(coachesUrl, fixture("core-team-9000103-2026.json")));
    expect((await getTeamSeasonCoachIds("nba", 2015, "9000101", opts(f))).ok).toBe(true);
  });

  test("the shared transport follows redirects unless asked not to: off by default, on for the ESPN reads", async () => {
    const away = () => answeredFrom("https://objects.example.invalid/file", "a,b\n");
    const url = "https://github.com/x/releases/download/t/file.csv";
    expect((await getResponse("src", url, "label", "text/csv", 1000, opts(fakeFetch(away)))).ok).toBe(true);
    expect((await getResponse("src", url, "label", "text/csv", 1000, opts(fakeFetch(away)), "GET", true)).ok).toBe(false);
    // The latest-file HEAD checks (release downloads) also follow.
    const head = fakeFetch(away);
    expect(await getLatestAssetYear("src", [2027], () => url, () => "label", 1000, opts(head), "none")).toEqual({ ok: true, data: 2027 });
  });
});

describe("getCurrentCoaches", () => {
  test("reads the coach list: id and name, nothing else", async () => {
    const f = serving("site-roster-coach.json");
    const r = await getCurrentCoaches("wnba", "9000101", opts(f));
    expect(r).toEqual({
      ok: true,
      data: {
        coaches: [{ id: "9100001", fullName: "Rowena Thistledown", firstName: "Rowena", lastName: "Thistledown" }],
        skipped: 0,
      },
    });
    expect(f.calls[0].url).toBe(ESPN_COACH_URLS.siteRoster("wnba", "9000101"));
    expect(JSON.stringify(r)).not.toContain("example.invalid");
  });

  test("an empty coach list and a missing coach key are no coach, not an error", async () => {
    expect(await getCurrentCoaches("nba", "9000102", opts(serving("site-roster-no-coach.json")))).toEqual({
      ok: true,
      data: { coaches: [], skipped: 0 },
    });
    expect(await getCurrentCoaches("nba", "9000102", opts(serving("site-roster-missing-coach.json")))).toEqual({
      ok: true,
      data: { coaches: [], skipped: 0 },
    });
  });

  test("an entry with no usable id is skipped and counted; a numeric id and a noisy name are read", async () => {
    const r = await getCurrentCoaches("nba", "9000102", opts(serving("site-roster-bad-coach.json")));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.skipped).toBe(2);
    expect(r.data.coaches).toEqual([
      { id: "9100002", fullName: "Aldous Wrenfield", firstName: "Aldous", lastName: "Wrenfield" },
      { id: "9100003", fullName: "Numeric Id Coach", firstName: "Numeric Id", lastName: "Coach" },
    ]);
  });

  test("a failed call is an error for that team only, with its status", async () => {
    const f = fakeFetch(() => json("nope", 404));
    const r = await getCurrentCoaches("nba", "9000102", opts(f));
    expect(r).toEqual({
      ok: false,
      error: "espn request failed (nba team 9000102 roster): HTTP 404",
      status: 404,
    });
  });

  test("a body that is not JSON, or not an object, is a failure", async () => {
    expect((await getCurrentCoaches("nba", "1", opts(fakeFetch(() => json("<html>"))))).ok).toBe(false);
    expect((await getCurrentCoaches("nba", "1", opts(fakeFetch(() => json("[1]"))))).ok).toBe(false);
    expect((await getCurrentCoaches("nba", "1", opts(fakeFetch(() => json('{"coach":"x"}'))))).ok).toBe(false);
  });
});

describe("getTeamSeasonCoachIds", () => {
  test("parses the coach id out of each $ref, never following it", async () => {
    const f = serving("core-team-9000103-2026.json");
    const r = await getTeamSeasonCoachIds("wnba", 2026, "9000103", opts(f));
    expect(r).toEqual({ ok: true, data: { ids: ["9100004", "9100005"], skipped: 0 } });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toBe(ESPN_COACH_URLS.teamSeasonCoaches("wnba", 2026, "9000103"));
  });

  test("a coach listed for two teams in one season is one id on each team's list", async () => {
    const a = await getTeamSeasonCoachIds("wnba", 2026, "9000101", opts(serving("core-team-9000101-2026.json")));
    const b = await getTeamSeasonCoachIds("wnba", 2026, "9000103", opts(serving("core-team-9000103-2026.json")));
    if (!a.ok || !b.ok) throw new Error("fixture read failed");
    expect(a.data.ids).toEqual(["9100004"]);
    expect(b.data.ids).toContain("9100004");
  });

  test("count 0 (a season ESPN has no coach for) is an empty list, not an error", async () => {
    const r = await getTeamSeasonCoachIds("wnba", 2011, "9000103", opts(serving("core-team-9000103-2011.json")));
    expect(r).toEqual({ ok: true, data: { ids: [], skipped: 0 } });
  });

  test("an item with no coach id in its $ref is skipped; a repeated id is listed once", async () => {
    const f = serving("core-team-bad-refs.json");
    const r = await getTeamSeasonCoachIds("wnba", 2026, "9000103", opts(f));
    expect(r).toEqual({ ok: true, data: { ids: ["9100004"], skipped: 2 } });
    // Only the one fixed URL was asked for: no $ref was followed.
    expect(f.calls).toHaveLength(1);
  });

  test("a refusal is a failure with its status", async () => {
    const r = await getTeamSeasonCoachIds("nba", 1950, "9", opts(fakeFetch(() => json("", 404))));
    expect(r).toMatchObject({ ok: false, status: 404 });
  });
});

describe("getCoachDetail", () => {
  test("id, names and birth date (the date part), nothing else", async () => {
    const f = serving("core-coach-9100004-2026.json");
    const r = await getCoachDetail("wnba", 2026, "9100004", opts(f));
    expect(r).toEqual({
      ok: true,
      data: {
        id: "9100004",
        fullName: "Penrose Hallowell",
        firstName: "Penrose",
        lastName: "Hallowell",
        birthDate: "1971-02-28",
      },
    });
    expect(f.calls[0].url).toBe(ESPN_COACH_URLS.coach("wnba", 2026, "9100004"));
    expect(JSON.stringify(r)).not.toMatch(/example\.invalid|Invented City/);
  });

  test("no birth date is absent, never an empty string", async () => {
    const r = await getCoachDetail("wnba", 2026, "9100005", opts(serving("core-coach-9100005-2026.json")));
    if (!r.ok) throw new Error(r.error);
    expect("birthDate" in r.data).toBe(false);
    expect(r.data.fullName).toBe("Quill Ravensworth");
  });

  test("an answer for another id is a failed read", async () => {
    const r = await getCoachDetail("wnba", 2026, "9100004", opts(serving("core-coach-9100004-2026-wrong-id.json")));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("id is not the coach asked for");
  });

  test("a coach with no name is a failed read", async () => {
    const r = await getCoachDetail("wnba", 2026, "9100004", opts(fakeFetch(() => json('{"id":"9100004"}'))));
    expect(r.ok).toBe(false);
  });
});

describe("getRegularSeasonWindow", () => {
  test("reads the regular season's dates from season type 2 on the core host", async () => {
    const f = serving("core-season-nba-2027-type2.json");
    const r = await getRegularSeasonWindow("nba", 2027, opts(f));
    expect(r).toEqual({
      ok: true,
      data: {
        startDate: "2026-10-20T07:00Z",
        endDate: "2027-04-12T06:59Z",
        startsAt: Date.UTC(2026, 9, 20, 7, 0),
        endsAt: Date.UTC(2027, 3, 12, 6, 59),
      },
    });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toBe(
      "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/seasons/2027/types/2",
    );
    expect(realFetch).not.toHaveBeenCalled();
  });

  test("the WNBA reads its own league and label", async () => {
    const f = serving("core-season-wnba-2026-type2.json");
    const r = await getRegularSeasonWindow("wnba", 2026, opts(f));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.startsAt).toBe(Date.UTC(2026, 4, 16, 7, 0));
    expect(f.calls[0].url).toBe(ESPN_COACH_URLS.regularSeason("wnba", 2026));
    expect(f.calls[0].url).toContain("/leagues/wnba/seasons/2026/types/2");
  });

  test("a date it cannot read is a failed read, not a guess", async () => {
    const r = await getRegularSeasonWindow("nba", 2027, opts(serving("core-season-bad-dates.json")));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("no usable start or end date");
  });

  test("an end before its start, a missing date and a non-object body are failed reads", async () => {
    const backwards = JSON.stringify({ startDate: "2027-04-12T06:59Z", endDate: "2026-10-20T07:00Z" });
    const a = await getRegularSeasonWindow("nba", 2027, opts(fakeFetch(() => json(backwards))));
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.error).toContain("ends before it starts");
    const b = await getRegularSeasonWindow("nba", 2027, opts(fakeFetch(() => json("{}"))));
    expect(b.ok).toBe(false);
    const c = await getRegularSeasonWindow("nba", 2027, opts(fakeFetch(() => json("[]"))));
    expect(c.ok).toBe(false);
  });

  test("a season that is not a year makes no call; a refusal and a thrown fetch are { ok: false }", async () => {
    const f = serving("core-season-nba-2027-type2.json");
    expect((await getRegularSeasonWindow("nba", 15.5, opts(f))).ok).toBe(false);
    expect(f.calls).toHaveLength(0);
    const refused = await getRegularSeasonWindow("wnba", 2030, opts(fakeFetch(() => json("nope", 404))));
    expect(refused.ok).toBe(false);
    const thrown = await getRegularSeasonWindow(
      "nba",
      2027,
      opts(
        fakeFetch(() => {
          throw new Error("socket hang up");
        }),
      ),
    );
    expect(thrown).toEqual({ ok: false, error: "espn request failed (nba 2027 regular season): socket hang up" });
  });
});

describe("failure: never throws, retries a 429 or 5xx once", () => {
  test("a thrown fetch is { ok: false }, not a throw, and is not retried", async () => {
    const f = fakeFetch(() => {
      throw new Error("socket hang up");
    });
    const r = await getCurrentCoaches("nba", "9", opts(f));
    expect(r).toEqual({ ok: false, error: "espn request failed (nba team 9 roster): socket hang up" });
    expect(f.calls).toHaveLength(1);
  });

  test.each([500, 503, 429])("HTTP %i then a good answer: one retry, ok", async (status) => {
    const f = fakeFetch((_c, n) => (n === 1 ? json("oops", status) : json(fixture("site-roster-coach.json"))));
    const r = await getCurrentCoaches("nba", "9", opts(f));
    expect(r.ok).toBe(true);
    expect(f.calls).toHaveLength(2);
  });

  test("two failures in a row: ok false after exactly two attempts", async () => {
    const f = fakeFetch(() => json("oops", 502));
    expect((await getCurrentCoaches("nba", "9", opts(f))).ok).toBe(false);
    expect(f.calls).toHaveLength(2);
  });

  test("a body over the cap is refused", async () => {
    const f = serving("site-roster-coach.json");
    const r = await getCurrentCoaches("nba", "9", opts(f, { maxBytes: 50 }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("over the size limit");
  });
});

// ---------------------------------------------------------------------------
// College (NEO-835).

describe("college: the current head coach", () => {
  const coachList = (coach: unknown) => fakeFetch(() => json(JSON.stringify({ coach })));
  const first = { id: "9100011", firstName: "Orson", lastName: "Wickstead" };
  const second = { id: "9100012", firstName: "Maude", lastName: "Fairlight" };
  const asked = (coach: unknown) => getCollegeHeadCoach("mcbb", "9000201", opts(coachList(coach)));

  test.each([
    ["mcbb", "mens-college-basketball"],
    ["wcbb", "womens-college-basketball"],
  ] as const)("%s reads its own league's site roster", async (league, slug) => {
    const f = serving("site-roster-coach.json");
    expect(await getCollegeHeadCoach(league, "9000201", opts(f))).toEqual({
      ok: true,
      data: { coach: { id: "9100001", fullName: "Rowena Thistledown", firstName: "Rowena", lastName: "Thistledown" } },
    });
    expect(f.calls.map((c) => c.url)).toEqual([
      `https://site.web.api.espn.com/apis/site/v2/sports/basketball/${slug}/teams/9000201/roster`,
    ]);
    expect(realFetch).not.toHaveBeenCalled();
  });

  test("no coach, no key and nobody's name all skip the team", async () => {
    const skip = { ok: true, data: { coach: null, skip: "noCoach" } };
    expect(await asked([])).toEqual(skip);
    expect(await asked(undefined)).toEqual(skip);
    expect(await asked([{ id: "9100013", firstName: "-", lastName: "Null" }])).toEqual(skip);
  });

  test("two coaches skip the team, also when one entry is unreadable; one coach listed twice is one", async () => {
    const skip = { ok: true, data: { coach: null, skip: "severalCoaches" } };
    expect(await asked([first, second])).toEqual(skip);
    expect(await asked([first, { firstName: "Maude", lastName: "Fairlight" }])).toEqual(skip);
    expect(await asked([first, first])).toMatchObject({ ok: true, data: { coach: { id: "9100011" } } });
  });

  test("a failed team is an error naming that team; an id that is not one makes no call", async () => {
    const f = fakeFetch(() => json("nope", 404));
    expect(await getCollegeHeadCoach("wcbb", "9000202", opts(f))).toEqual({
      ok: false,
      error: "espn request failed (wcbb team 9000202 roster): HTTP 404",
      status: 404,
    });
    expect((await getCollegeHeadCoach("wcbb", "../x", opts(f))).ok).toBe(false);
    expect(f.calls).toHaveLength(1);
  });
});

describe("college: the regular season", () => {
  test.each([
    ["mcbb", "mens-college-basketball"],
    ["wcbb", "womens-college-basketball"],
  ] as const)("%s reads its dates, and now is inside or outside them", async (league, slug) => {
    const f = serving(`core-season-${league}-2027-type2.json`);
    const r = await getCollegeRegularSeasonWindow(league, 2027, opts(f));
    if (!r.ok) throw new Error(r.error);
    expect(f.calls[0].url).toBe(
      `https://sports.core.api.espn.com/v2/sports/basketball/leagues/${slug}/seasons/2027/types/2`,
    );
    const { startsAt, endsAt } = r.data;
    expect([startsAt, endsAt]).toEqual([Date.UTC(2026, 10, 1, 7, 0), Date.UTC(2027, 2, 16, 6, 59)]);
    expect([startsAt, Date.UTC(2026, 11, 18), endsAt].map((t) => isInsideRegularSeason(r.data, t))).toEqual([true, true, true]);
    expect([startsAt - 1, endsAt + 1].map((t) => isInsideRegularSeason(r.data, t))).toEqual([false, false]);
  });

  test("unreadable dates, a refusal and a label that is not a year are failures", async () => {
    expect((await getCollegeRegularSeasonWindow("mcbb", 2027, opts(serving("core-season-bad-dates.json")))).ok).toBe(false);
    const f = fakeFetch(() => json("nope", 404));
    expect((await getCollegeRegularSeasonWindow("wcbb", 2027, opts(f))).ok).toBe(false);
    expect((await getCollegeRegularSeasonWindow("wcbb", 27, opts(f))).ok).toBe(false);
    expect(f.calls).toHaveLength(1);
  });
});

describe("college: the D1 list", () => {
  const list = (teams: unknown) => JSON.stringify({ sports: [{ leagues: [{ teams }] }] });
  const listed = (f: { impl: typeof fetch }, extra?: EspnCoachOptions) => getCollegeD1Teams("wcbb", opts(f, extra));

  test.each(["mcbb", "wcbb"] as const)("%s: ids and names, once each, plus the school ESPN leaves out", async (league) => {
    const f = serving("college-teams.json");
    expect(await getCollegeD1Teams(league, opts(f))).toEqual({
      ok: true,
      data: {
        teams: [
          { teamId: "9000201", displayName: "Marsh State Herons" },
          { teamId: "9000202", displayName: "Quarry Tech Lanterns" },
          ...D1_TEAMS_ESPN_OMITS,
        ],
        skipped: 3,
      },
    });
    expect(f.calls.map((c) => c.url)).toEqual([ESPN_COLLEGE_URLS.teams(league)]);
  });

  test("a left-out school ESPN starts listing again appears once", async () => {
    const [{ teamId, displayName }] = D1_TEAMS_ESPN_OMITS;
    const r = await listed(fakeFetch(() => json(list([{ team: { id: teamId, displayName } }]))));
    expect(r.ok && r.data.teams).toHaveLength(1);
  });

  test("a failed, empty, unusable, misshapen, cut-off or oversize list is a failure, never a short list", async () => {
    const bodies = [list([]), list([{}, { team: { id: "0", displayName: "Zero" } }]), list("x"), list(undefined), "{}", "[]"];
    for (const body of [...bodies, fixture("college-teams.json").slice(0, 300)]) {
      expect((await listed(fakeFetch(() => json(body)))).ok, body).toBe(false);
    }
    expect((await listed(serving("college-teams.json"), { maxBytes: 100 })).ok).toBe(false);
    expect(await listed(fakeFetch(() => json("nope", 403)))).toMatchObject({ ok: false, status: 403 });
    const thrown = fakeFetch(() => {
      throw new Error("socket hang up");
    });
    expect(await listed(thrown)).toEqual({
      ok: false,
      error: "espn request failed (wcbb D1 team list): socket hang up",
    });
  });
});
