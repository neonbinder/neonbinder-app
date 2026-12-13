/**
 * NEO-772 (C2): the CFBD adapter, against invented bodies shaped like the V7-V9
 * samples and an injected `fetch`. Nothing here reaches CFBD: the global
 * `fetch` is replaced by a spy that fails the test if it is ever called.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  CFBD_BASE,
  MAX_RESPONSE_BYTES,
  PREFLIGHT_MARGIN,
  fetchCollegeSeason,
  fetchTeamsForLink,
  getCoachSeasons,
  getInfo,
  getRoster,
  getTeams,
  joinRosterToTeams,
  parseSeasonBlob,
  type CfbdOptions,
  type CfbdSeasonBlob,
} from "./cfbd";

const KEY = "test-key-NOT-A-REAL-KEY-0123456789";

type Call = { url: string; init: RequestInit | undefined };

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fetch that answers from a function and records every call. */
function fakeFetch(answer: (call: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return answer(call, calls.length);
  }) as typeof fetch;
  return { impl, calls };
}

/** A reserve hook that counts, and refuses from the `refuseFrom`-th call on. */
function budget(refuseFrom = Infinity) {
  const state = { reserved: 0 };
  const reserve = async () => {
    state.reserved += 1;
    return state.reserved < refuseFrom;
  };
  return { state, reserve };
}

const noSleep = async () => undefined;

const opts = (f: typeof fetch, b = budget(), extra: Partial<CfbdOptions> = {}): CfbdOptions => ({
  apiKey: KEY,
  fetch: f,
  reserve: b.reserve,
  sleep: noSleep,
  ...extra,
});

// Invented data: ids from 9,000,000 up, none from a real record.
const TEAMS = [
  { id: 9100001, school: "Test State", mascot: "Testers", alternateNames: ["TSU"], classification: "fbs", location: { city: "x" }, logos: ["a"] },
  { id: 9100002, school: "Sample Tech", classification: "fcs" },
  { id: 9100003, school: "Division Two College", classification: "ii" },
  { id: 9100004, school: "Division Three College", classification: "iii" },
];

const roster = (team: string, id: string, first = "Pat", last = "Example", extra: Record<string, unknown> = {}) => ({
  id,
  firstName: first,
  lastName: last,
  team,
  weight: 200,
  height: 72,
  jersey: 5,
  year: 2026,
  position: "QB",
  homeCity: "Nowhere",
  homeState: "ZZ",
  homeCountry: "USA",
  homeLatitude: 1.5,
  homeLongitude: 2.5,
  homeCountyFIPS: "99999",
  recruitIds: ["r1"],
  ...extra,
});

const coach = (id: number, first: string, last: string, seasons: Array<Record<string, unknown>>) => ({
  id,
  firstName: first,
  lastName: last,
  hireDate: "2020-01-01T00:00:00.000Z",
  seasons,
});

const INFO_OK = { remainingCalls: 900, monthlyLimit: 1000, usedCalls: 100 };

/** Answers each CFBD path with a body; unknown paths fail the test loudly. */
function server(bodies: {
  info?: unknown;
  rosters?: Record<number, unknown>;
  teams?: unknown;
  coaches?: unknown;
  coachesStatus?: number;
}) {
  return fakeFetch(({ url }) => {
    const path = url.slice(CFBD_BASE.length);
    if (path === "/info") return json(bodies.info ?? INFO_OK);
    const roster = /^\/roster\?year=(\d+)$/.exec(path);
    if (roster) return json(bodies.rosters?.[Number(roster[1])] ?? []);
    if (path.startsWith("/teams")) return json(bodies.teams ?? TEAMS);
    if (path.startsWith("/coaches")) {
      return bodies.coachesStatus ? json({}, bodies.coachesStatus) : json(bodies.coaches ?? []);
    }
    throw new Error(`unexpected CFBD path ${path}`);
  });
}

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = (() => {
    throw new Error("the global fetch must not be reached");
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe("transport", () => {
  test("a missing key is a failed read before any request or reserve", async () => {
    const f = fakeFetch(() => json([]));
    const b = budget();
    for (const apiKey of [undefined, "", "   "]) {
      const r = await getTeams(2026, { apiKey, fetch: f.impl, reserve: b.reserve });
      expect(r).toEqual({ ok: false, error: "CFBD_API_KEY is not set" });
    }
    expect(await getInfo({ apiKey: undefined, fetch: f.impl })).toEqual({ ok: false, error: "CFBD_API_KEY is not set" });
    expect(await fetchCollegeSeason({ apiKey: undefined, fetch: f.impl, reserve: b.reserve })).toEqual({
      ok: false,
      error: "CFBD_API_KEY is not set",
    });
    expect(f.calls).toHaveLength(0);
    expect(b.state.reserved).toBe(0);
  });

  test("the key goes only as a bearer header, to the CFBD host", async () => {
    const f = server({});
    await getTeams(2026, opts(f.impl));
    expect(f.calls[0].url).toBe(`${CFBD_BASE}/teams?year=2026`);
    const headers = f.calls[0].init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(f.calls[0].url).not.toContain(KEY);
    expect(headers["User-Agent"]).toBe("NeonBinder/1.0 (https://neonbinder.io)");
  });

  test("a counted call reserves before every attempt: a retry is a second call", async () => {
    const b = budget();
    const f = fakeFetch((_c, n) => (n === 1 ? json({}, 429) : json(TEAMS)));
    const r = await getTeams(2026, opts(f.impl, b));
    expect(r.ok).toBe(true);
    expect(f.calls).toHaveLength(2);
    expect(b.state.reserved).toBe(2);
  });

  test("the reserve is awaited before the request, and a refusal makes no request", async () => {
    const order: string[] = [];
    const f = fakeFetch(() => {
      order.push("fetch");
      return json(TEAMS);
    });
    const r = await getTeams(2026, {
      apiKey: KEY,
      fetch: f.impl,
      reserve: async () => {
        order.push("reserve");
        return true;
      },
    });
    expect(r.ok).toBe(true);
    expect(order).toEqual(["reserve", "fetch"]);

    const refused = fakeFetch(() => json(TEAMS));
    const b = budget(1);
    const r2 = await getTeams(2026, opts(refused.impl, b));
    expect(r2.ok).toBe(false);
    expect(refused.calls).toHaveLength(0);
  });

  test("a retry the budget refuses is not made", async () => {
    const f = fakeFetch(() => json({}, 503));
    const b = budget(2); // the first attempt reserves; the retry is refused
    const r = await getTeams(2026, opts(f.impl, b));
    expect(r).toMatchObject({ ok: false });
    expect(f.calls).toHaveLength(1);
    expect(b.state.reserved).toBe(2);
  });

  test("no reserve hook refuses a counted call; a throwing hook refuses too", async () => {
    const f = fakeFetch(() => json(TEAMS));
    expect((await getTeams(2026, { apiKey: KEY, fetch: f.impl })).ok).toBe(false);
    const thrown = await getTeams(2026, {
      apiKey: KEY,
      fetch: f.impl,
      reserve: async () => {
        throw new Error("db down");
      },
    });
    expect(thrown.ok).toBe(false);
    expect(f.calls).toHaveLength(0);
  });

  test("/info is free: no reserve, and its retry is free too", async () => {
    const b = budget();
    const f = fakeFetch((_c, n) => (n === 1 ? json({}, 500) : json(INFO_OK)));
    const r = await getInfo(opts(f.impl, b));
    expect(r).toEqual({ ok: true, data: { remainingCalls: 900, monthlyLimit: 1000 } });
    expect(b.state.reserved).toBe(0);
  });

  test("one retry only, on 429 or 5xx; 4xx and a thrown fetch are not retried", async () => {
    const twice = fakeFetch(() => json({}, 503));
    expect((await getTeams(2026, opts(twice.impl))).ok).toBe(false);
    expect(twice.calls).toHaveLength(2);

    const four = fakeFetch(() => json({}, 401));
    const r = await getTeams(2026, opts(four.impl));
    expect(r).toEqual({ ok: false, error: "CFBD request failed (/teams?year=2026): HTTP 401" });
    expect(four.calls).toHaveLength(1);

    const boom = fakeFetch(() => {
      throw new Error("socket hang up");
    });
    expect((await getTeams(2026, opts(boom.impl))).ok).toBe(false);
    expect(boom.calls).toHaveLength(1);
  });

  describe("a timeout takes the one retry", () => {
    const TIMEOUT_MESSAGE = "The operation was aborted due to timeout";
    /** What `AbortSignal.timeout` raises, from a fetch or from a body read. */
    const timeoutError = () => new DOMException(TIMEOUT_MESSAGE, "TimeoutError");
    /** A 200 whose body times out when it is read. */
    const stalledBody = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(timeoutError());
          },
        }),
        { status: 200 },
      );
    const sleeps = () => {
      const waits: number[] = [];
      const sleep = async (ms: number) => {
        waits.push(ms);
      };
      return { waits, sleep };
    };

    test("a timeout, then an answer: one pause, two requests", async () => {
      const s = sleeps();
      const f = fakeFetch((_c, n) => {
        if (n === 1) throw timeoutError();
        return json(TEAMS);
      });
      const r = await getTeams(2026, opts(f.impl, budget(), { sleep: s.sleep, retryDelayMs: 7 }));
      expect(r.ok).toBe(true);
      expect(f.calls).toHaveLength(2);
      expect(s.waits).toEqual([7]);
    });

    test("two timeouts fail with the timeout message after exactly two requests", async () => {
      const s = sleeps();
      const f = fakeFetch(() => {
        throw timeoutError();
      });
      const r = await getTeams(2026, opts(f.impl, budget(), { sleep: s.sleep }));
      expect(r).toEqual({ ok: false, error: `CFBD request failed (/teams?year=2026): ${TIMEOUT_MESSAGE}` });
      expect(f.calls).toHaveLength(2);
      expect(s.waits).toHaveLength(1);
    });

    test("a timeout while the body is read, then an answer", async () => {
      const s = sleeps();
      const f = fakeFetch((_c, n) => (n === 1 ? stalledBody() : json(TEAMS)));
      const r = await getTeams(2026, opts(f.impl, budget(), { sleep: s.sleep, retryDelayMs: 7 }));
      expect(r.ok).toBe(true);
      expect(f.calls).toHaveLength(2);
      expect(s.waits).toEqual([7]);
    });

    test("a body timeout twice fails after two requests", async () => {
      const s = sleeps();
      const f = fakeFetch(() => stalledBody());
      const r = await getTeams(2026, opts(f.impl, budget(), { sleep: s.sleep }));
      expect(r).toEqual({ ok: false, error: `CFBD request failed (/teams?year=2026): ${TIMEOUT_MESSAGE}` });
      expect(f.calls).toHaveLength(2);
      expect(s.waits).toHaveLength(1);
    });

    test("one retry per request, not per stage: a timeout then a 503, and a 503 then a body timeout, stop at two requests", async () => {
      const a = fakeFetch((_c, n) => (n === 1 ? stalledBody() : json({}, 503)));
      const ra = await getTeams(2026, opts(a.impl));
      expect(ra).toEqual({ ok: false, error: "CFBD request failed (/teams?year=2026): HTTP 503" });
      expect(a.calls).toHaveLength(2);

      const b = fakeFetch((_c, n) => (n === 1 ? json({}, 503) : stalledBody()));
      const rb = await getTeams(2026, opts(b.impl));
      expect(rb).toEqual({ ok: false, error: `CFBD request failed (/teams?year=2026): ${TIMEOUT_MESSAGE}` });
      expect(b.calls).toHaveLength(2);

      const c = fakeFetch((_c, n) => {
        if (n === 1) throw timeoutError();
        return stalledBody();
      });
      expect(await getTeams(2026, opts(c.impl))).toEqual({ ok: false, error: `CFBD request failed (/teams?year=2026): ${TIMEOUT_MESSAGE}` });
      expect(c.calls).toHaveLength(2);
    });

    test("a network error that is not a timeout, at the fetch or in the body, is not retried", async () => {
      const boom = fakeFetch(() => {
        throw new TypeError("fetch failed");
      });
      expect((await getTeams(2026, opts(boom.impl))).ok).toBe(false);
      expect(boom.calls).toHaveLength(1);

      const aborted = fakeFetch(() => {
        throw new DOMException("The operation was aborted", "AbortError");
      });
      expect((await getTeams(2026, opts(aborted.impl))).ok).toBe(false);
      expect(aborted.calls).toHaveLength(1);

      const cut = fakeFetch(
        () =>
          new Response(
            new ReadableStream({
              pull(controller) {
                controller.error(new TypeError("terminated"));
              },
            }),
            { status: 200 },
          ),
      );
      expect((await getTeams(2026, opts(cut.impl))).ok).toBe(false);
      expect(cut.calls).toHaveLength(1);
    });

    test("a thrown string or null is not a timeout and is not retried", async () => {
      for (const thrown of ["boom", null]) {
        const f = fakeFetch(() => {
          throw thrown;
        });
        expect((await getTeams(2026, opts(f.impl))).ok).toBe(false);
        expect(f.calls).toHaveLength(1);
      }
    });

    test("a body timeout, then a timeout at the retry's fetch, fails after exactly two requests", async () => {
      const s = sleeps();
      const f = fakeFetch((_c, n) => {
        if (n === 1) return stalledBody();
        throw timeoutError();
      });
      const r = await getTeams(2026, opts(f.impl, budget(), { sleep: s.sleep }));
      expect(r).toEqual({ ok: false, error: `CFBD request failed (/teams?year=2026): ${TIMEOUT_MESSAGE}` });
      expect(f.calls).toHaveLength(2);
      expect(s.waits).toHaveLength(1);
    });

    test("a counted call reserves before both attempts, at the fetch and in the body", async () => {
      const b = budget();
      const f = fakeFetch((_c, n) => {
        if (n === 1) throw timeoutError();
        return json(TEAMS);
      });
      expect((await getTeams(2026, opts(f.impl, b))).ok).toBe(true);
      expect(b.state.reserved).toBe(2);

      const b2 = budget();
      const g = fakeFetch((_c, n) => (n === 1 ? stalledBody() : json(TEAMS)));
      expect((await getTeams(2026, opts(g.impl, b2))).ok).toBe(true);
      expect(b2.state.reserved).toBe(2);
    });

    test("a budget refusal of the second reserve makes no second request", async () => {
      const b = budget(2); // the first attempt reserves; the retry is refused
      const f = fakeFetch(() => {
        throw timeoutError();
      });
      const r = await getTeams(2026, opts(f.impl, b));
      expect(r).toMatchObject({ ok: false });
      expect((r as { error: string }).error).toContain("budget refused");
      expect(f.calls).toHaveLength(1);
      expect(b.state.reserved).toBe(2);

      const b2 = budget(2);
      const g = fakeFetch(() => stalledBody());
      const r2 = await getTeams(2026, opts(g.impl, b2));
      expect((r2 as { error: string }).error).toContain("budget refused");
      expect(g.calls).toHaveLength(1);
      expect(b2.state.reserved).toBe(2);
    });

    test("/info is free and its timeout retry is free too", async () => {
      const b = budget();
      const f = fakeFetch((_c, n) => {
        if (n === 1) throw timeoutError();
        return json(INFO_OK);
      });
      expect((await getInfo(opts(f.impl, b))).ok).toBe(true);
      expect(f.calls).toHaveLength(2);
      expect(b.state.reserved).toBe(0);
    });
  });

  test("the key is never in an error, even when the host echoes it", async () => {
    const f = fakeFetch(() => {
      throw new Error(`connect failed for Bearer ${KEY}`);
    });
    const r = await getTeams(2026, opts(f.impl));
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect(JSON.stringify(r)).toContain("[redacted]");

    const bad = fakeFetch(() => new Response(`token ${KEY}`, { status: 200 }));
    const r2 = await getTeams(2026, opts(bad.impl));
    expect(r2.ok).toBe(false);
    expect(JSON.stringify(r2)).not.toContain(KEY);
  });

  test("a body over the cap is refused by its declared length, and by a running count", async () => {
    const declared = fakeFetch(
      () => new Response("[]", { status: 200, headers: { "content-length": String(MAX_RESPONSE_BYTES + 1) } }),
    );
    const r = await getTeams(2026, opts(declared.impl));
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toContain("size limit");

    const stream = fakeFetch(() => json(TEAMS));
    const small = await getTeams(2026, opts(stream.impl, budget(), { maxBytes: 100 }));
    expect(small).toMatchObject({ ok: false });
    expect((small as { error: string }).error).toContain("size limit");
  });

  test("a truncated body, a non-list and a non-JSON body are failed reads, not empty answers", async () => {
    const cut = fakeFetch(() => new Response(JSON.stringify(TEAMS).slice(0, 60), { status: 200 }));
    expect(await getTeams(2026, opts(cut.impl))).toMatchObject({ ok: false });
    const obj = fakeFetch(() => json({ error: "nope" }));
    expect(await getTeams(2026, opts(obj.impl))).toMatchObject({ ok: false });
    expect(await getRoster(2026, opts(obj.impl))).toMatchObject({ ok: false });
    expect(await getCoachSeasons(2026, opts(obj.impl))).toMatchObject({ ok: false });
    const bad = fakeFetch(() => new Response("<html>", { status: 200 }));
    expect(await getInfo(opts(bad.impl))).toMatchObject({ ok: false });
  });

  test("a season that is not a year is refused without a call", async () => {
    const f = server({});
    expect(await getRoster(26, opts(f.impl))).toMatchObject({ ok: false });
    expect(await getTeams(99999, opts(f.impl))).toMatchObject({ ok: false });
    expect(await getCoachSeasons(1.5, opts(f.impl))).toMatchObject({ ok: false });
    expect(f.calls).toHaveLength(0);
  });
});

describe("rows", () => {
  test("the roster keeps id, name and team; the class year is never read; the rest is dropped", async () => {
    const f = server({
      rosters: { 2026: [roster("Test State", "9000001", "Pat", "Example", { year: 2026 }), roster("Test State", "9000002", "Lee", "Other", { year: 2 })] },
    });
    const r = await getRoster(2026, opts(f.impl));
    expect(r).toEqual({
      ok: true,
      data: {
        rawRows: 2,
        skipped: 0,
        rows: [
          { cfbdId: "9000001", name: "Pat Example", team: "Test State" },
          { cfbdId: "9000002", name: "Lee Other", team: "Test State" },
        ],
      },
    });
    expect(JSON.stringify(r)).not.toMatch(/Nowhere|homeCity|recruit|weight|jersey/);
  });

  test("a row with no usable id, name or team is skipped and counted; a numeric id is read as its text", async () => {
    const f = server({
      rosters: {
        2026: [
          roster("Test State", "0123"), // leading zero
          roster("Test State", "12.0"),
          roster("Test State", "9000003", "", ""),
          roster("", "9000004"),
          { id: 9000005, firstName: "Sol", lastName: "Only", team: "Test State" },
          { id: "9000006", firstName: "Mono", team: "Test State" },
          "not a row",
        ],
      },
    });
    const r = await getRoster(2026, opts(f.impl));
    expect(r).toMatchObject({ ok: true, data: { rawRows: 7, skipped: 5 } });
    expect((r as { data: { rows: unknown[] } }).data.rows).toEqual([
      { cfbdId: "9000005", name: "Sol Only", team: "Test State" },
      { cfbdId: "9000006", name: "Mono", team: "Test State" },
    ]);
  });

  test("a repeated id is kept in order: the first-wins rule is the pure rules'", async () => {
    const f = server({
      rosters: { 2026: [roster("Test State", "9000001"), roster("Sample Tech", "9000001")] },
    });
    const r = await getRoster(2026, opts(f.impl));
    expect((r as { data: { rows: unknown[] } }).data.rows).toHaveLength(2);
  });

  test("teams keep id, school and classification; the link read also keeps mascot and alternate names", async () => {
    const f = server({ teams: [...TEAMS, { id: "x", school: "Bad Id" }, { id: 9100009, school: "" }, { id: 9100010, school: "No Class" }] });
    const r = await getTeams(2026, opts(f.impl));
    expect(r).toMatchObject({ ok: true, data: { skipped: 2 } });
    const teams = (r as { data: { teams: Array<Record<string, unknown>> } }).data.teams;
    expect(teams[0]).toEqual({ cfbdTeamId: 9100001, school: "Test State", classification: "fbs", mascot: "Testers", alternateNames: ["TSU"] });
    expect(teams.at(-1)).toEqual({ cfbdTeamId: 9100010, school: "No Class", classification: "" });
    expect(JSON.stringify(teams)).not.toMatch(/location|logos/);
  });

  test("classification is CFBD's word, trimmed and lower-cased", async () => {
    const f = server({ teams: [{ id: 9100001, school: "A", classification: " II/III " }] });
    const r = await getTeams(2026, opts(f.impl));
    expect((r as { data: { teams: Array<{ classification: string }> } }).data.teams[0].classification).toBe("ii/iii");
  });

  test("coaches: one entry per season row of that year; a zero-game row and an interim split are kept; other years are not", async () => {
    const f = server({
      coaches: [
        coach(9200001, "Ann", "Head", [{ teamId: 9100001, school: "Test State", year: 2026, games: 12, wins: 9 }]),
        coach(9200002, "Bo", "Interim", [
          { teamId: 9100001, year: 2026, games: 2 },
          { teamId: 9100002, year: 2026, games: 0 },
          { teamId: 9100002, year: 2025, games: 13 },
        ]),
        coach(9200003, "", "", [{ teamId: 9100001, year: 2026, games: 1 }]),
        coach(0, "Zero", "Id", [{ teamId: 9100001, year: 2026, games: 1 }]),
        coach(9200004, "Bad", "Team", [{ teamId: "x", year: 2026, games: 1 }]),
      ],
    });
    const r = await getCoachSeasons(2026, opts(f.impl));
    expect(r).toEqual({
      ok: true,
      data: {
        skipped: 3,
        coaches: [
          { coachId: 9200001, name: "Ann Head", teamId: 9100001, games: 12 },
          { coachId: 9200002, name: "Bo Interim", teamId: 9100001, games: 2 },
          { coachId: 9200002, name: "Bo Interim", teamId: 9100002, games: 0 },
        ],
      },
    });
  });
});

describe("the team join", () => {
  const teams = [
    { cfbdTeamId: 1, school: "Alpha", classification: "fbs" },
    { cfbdTeamId: 2, school: "Beta", classification: "fcs" },
    { cfbdTeamId: 3, school: "Twin", classification: "fbs" },
    { cfbdTeamId: 4, school: "Twin", classification: "fcs" },
  ];
  const row = (team: string, cfbdId = "1") => ({ cfbdId, name: "N", team });

  test("an exact school matches and carries the id and classification", () => {
    const j = joinRosterToTeams([row("Alpha"), row("Beta", "2")], teams);
    expect(j.roster).toEqual([
      { cfbdId: "1", name: "N", cfbdTeamId: 1, classification: "fbs" },
      { cfbdId: "2", name: "N", cfbdTeamId: 2, classification: "fcs" },
    ]);
    expect(j.unmatchedRows).toBe(0);
  });

  test("no case folding, no alias, no guess: an unmatched string is reported, its rows skipped", () => {
    const j = joinRosterToTeams([row("alpha"), row("Alpha State"), row("Alpha State", "2"), row("Alpha")], teams);
    expect(j.roster).toHaveLength(1);
    expect(j.unmatchedRows).toBe(3);
    expect(j.unmatchedTeams).toEqual([
      { team: "Alpha State", rows: 2 },
      { team: "alpha", rows: 1 },
    ]);
  });

  test("a school two teams share matches neither (never the first)", () => {
    const j = joinRosterToTeams([row("Twin")], teams);
    expect(j.roster).toEqual([]);
    expect(j.unmatchedTeams).toEqual([{ team: "Twin", rows: 1 }]);
  });

  test("the cut never ends in a lone surrogate when an emoji straddles position 80", () => {
    const straddle = `${"L".repeat(79)}😀tail`;
    const j = joinRosterToTeams([row(straddle)], teams);
    const listed = j.unmatchedTeams[0].team;
    expect(listed).toBe("L".repeat(79) + "😀");
    expect(/\p{Cs}/u.test(listed)).toBe(false);
    expect(Array.from(listed)).toHaveLength(80);
  });

  test("a roster team string is cut to 80 characters once, before it is counted", () => {
    const long = "L".repeat(10_000);
    const j = joinRosterToTeams([row(long), row(`${long}tail`, "2"), row("Short Ghost", "3")], teams);
    // The two long strings differ only past the cut, so they count as one name.
    expect(j.unmatchedTeams).toEqual([
      { team: "L".repeat(80), rows: 2 },
      { team: "Short Ghost", rows: 1 },
    ]);
    expect(j.unmatchedRows).toBe(3);
  });

  test("the unmatched list is capped, the row count is not", () => {
    const rows = Array.from({ length: 400 }, (_, i) => row(`Ghost ${i}`, String(i + 1)));
    const j = joinRosterToTeams(rows, teams);
    expect(j.unmatchedTeams).toHaveLength(300);
    expect(j.unmatchedRows).toBe(400);
  });
});

describe("the preflight and the season", () => {
  const nightly = (f: ReturnType<typeof server>, b = budget(), now = Date.UTC(2026, 9, 15)) =>
    fetchCollegeSeason({ ...opts(f.impl, b), now: () => now });
  const paths = (f: { calls: Call[] }) => f.calls.map((c) => c.url.slice(CFBD_BASE.length));

  test("a pool under what the run needs plus the margin refuses: only /info is called, nothing reserved", async () => {
    const b = budget();
    const f = server({ info: { remainingCalls: 4 + PREFLIGHT_MARGIN - 1 } });
    const r = await nightly(f, b);
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toContain("not started");
    expect(paths(f)).toEqual(["/info"]);
    expect(b.state.reserved).toBe(0);
  });

  test("exactly needed plus the margin runs; a given season needs only 3", async () => {
    const f = server({ info: { remainingCalls: 4 + PREFLIGHT_MARGIN }, rosters: { 2026: [roster("Test State", "9000001")] } });
    expect((await nightly(f)).ok).toBe(true);
    const g = server({ info: { remainingCalls: 3 + PREFLIGHT_MARGIN }, rosters: { 2010: [roster("Test State", "9000001")] } });
    const r = await fetchCollegeSeason({ ...opts(g.impl), season: 2010 });
    expect(r.ok).toBe(true);
    const h = server({ info: { remainingCalls: 3 + PREFLIGHT_MARGIN - 1 } });
    expect((await fetchCollegeSeason({ ...opts(h.impl), season: 2010 })).ok).toBe(false);
  });

  test("a failed or malformed /info fails the run before any counted call", async () => {
    const b = budget();
    const f = fakeFetch(() => json({}, 500));
    expect((await nightly(f, b)).ok).toBe(false);
    expect(b.state.reserved).toBe(0);
    const g = server({ info: { nothing: 1 } });
    expect((await nightly(g, b)).ok).toBe(false);
    expect(b.state.reserved).toBe(0);
  });

  test("P4: the calendar year when its roster has rows: 3 counted calls", async () => {
    const b = budget();
    const f = server({
      rosters: { 2026: [roster("Test State", "9000001")], 2025: [roster("Test State", "9000009")] },
      coaches: [coach(9200001, "Ann", "Head", [{ teamId: 9100001, year: 2026, games: 12 }])],
    });
    const r = await nightly(f, b);
    expect(r.ok).toBe(true);
    expect(paths(f)).toEqual(["/info", "/roster?year=2026", "/teams?year=2026", "/coaches?year=2026"]);
    expect(b.state.reserved).toBe(3);
    expect((r as { data: { season: number } }).data.season).toBe(2026);
  });

  test("P4: an empty calendar-year roster falls back to the year before: 4 counted calls", async () => {
    const b = budget();
    const f = server({ rosters: { 2026: [roster("Test State", "9000009")] } });
    const r = await nightly(f, b, Date.UTC(2027, 0, 20));
    expect(r.ok).toBe(true);
    expect(paths(f)).toEqual(["/info", "/roster?year=2027", "/roster?year=2026", "/teams?year=2026", "/coaches?year=2026"]);
    expect(b.state.reserved).toBe(4);
  });

  test("P4: both years empty is a failed read, not an empty season", async () => {
    const f = server({});
    const r = await nightly(f);
    expect(r).toEqual({ ok: false, error: "CFBD has no roster for 2026 or 2025" });
  });

  test("P4: a list of only unusable rows is still a season CFBD has", async () => {
    const f = server({ rosters: { 2026: [{ id: "x" }] } });
    const r = await nightly(f);
    expect(r).toMatchObject({ ok: true, data: { season: 2026, roster: [], skipped: { roster: 1 } } });
  });

  test("P4: a failed calendar-year read does not fall back to the year before", async () => {
    const f = fakeFetch(({ url }) => (url.endsWith("/info") ? json(INFO_OK) : json({}, 400)));
    const r = await nightly(f);
    expect(r.ok).toBe(false);
    expect(f.calls.map((c) => c.url)).not.toContainEqual(expect.stringContaining("year=2025"));
  });

  test("a given season is read as is, even when empty (an answer, not a failure)", async () => {
    const f = server({});
    const r = await fetchCollegeSeason({ ...opts(f.impl), season: 2004 });
    expect(r).toMatchObject({ ok: true, data: { season: 2004, roster: [], coaches: [] } });
    expect(paths(f)).toEqual(["/info", "/roster?year=2004", "/teams?year=2004", "/coaches?year=2004"]);
  });

  test("the blob joins roster to the season's own teams, slims it and lists what did not match", async () => {
    const f = server({
      rosters: {
        2026: [
          roster("Test State", "9000001"),
          roster("Sample Tech", "9000002", "Kim", "Fcs"),
          roster("Division Two College", "9000003"),
          roster("Gone University", "9000004"),
        ],
      },
      coaches: [coach(9200001, "Ann", "Head", [{ teamId: 9100001, year: 2026, games: 12 }])],
    });
    const r = await nightly(f);
    expect(r.ok).toBe(true);
    const blob = (r as { data: CfbdSeasonBlob }).data;
    expect(blob.teams).toHaveLength(4);
    expect(blob.teams[0]).toEqual({ cfbdTeamId: 9100001, school: "Test State", classification: "fbs" });
    expect(blob.roster).toEqual([
      { cfbdId: "9000001", name: "Pat Example", cfbdTeamId: 9100001, classification: "fbs" },
      { cfbdId: "9000002", name: "Kim Fcs", cfbdTeamId: 9100002, classification: "fcs" },
      { cfbdId: "9000003", name: "Pat Example", cfbdTeamId: 9100003, classification: "ii" },
    ]);
    expect(blob.unmatchedTeams).toEqual([{ team: "Gone University", rows: 1 }]);
    expect(blob.unmatchedRows).toBe(1);
    expect(blob.coaches).toEqual([{ coachId: 9200001, name: "Ann Head", teamId: 9100001, games: 12 }]);
    expect(JSON.stringify(blob)).not.toMatch(/Nowhere|homeCity|recruit|logos|Testers|KEY/);
    expect(parseSeasonBlob(JSON.stringify(blob))).toEqual(blob);
  });

  test("a failed /coaches leaves the blob with coaches null and its reason; roster and teams stand", async () => {
    const f = server({ rosters: { 2026: [roster("Test State", "9000001")] }, coachesStatus: 400 });
    const r = await nightly(f);
    expect(r).toMatchObject({ ok: true, data: { coaches: null, coachesError: expect.stringContaining("HTTP 400") } });
    expect((r as { data: { roster: unknown[] } }).data.roster).toHaveLength(1);
  });

  test("a failed /teams fails the whole fetch: nothing is returned to stage", async () => {
    const f = fakeFetch(({ url }) => {
      const p = url.slice(CFBD_BASE.length);
      if (p === "/info") return json(INFO_OK);
      if (p.startsWith("/roster")) return json([roster("Test State", "9000001")]);
      return json({}, 400);
    });
    expect((await nightly(f)).ok).toBe(false);
  });

  test("a budget refused part-way fails the fetch and stops the calls", async () => {
    const b = budget(2); // roster reserved; /teams refused
    const f = server({ rosters: { 2026: [roster("Test State", "9000001")] } });
    const r = await nightly(f, b);
    expect(r.ok).toBe(false);
    expect(paths(f)).toEqual(["/info", "/roster?year=2026"]);
  });

  test("link teams: preflighted with one call, counted once, slim list returned", async () => {
    const b = budget();
    const f = server({ info: { remainingCalls: 1 + PREFLIGHT_MARGIN } });
    const r = await fetchTeamsForLink(undefined, opts(f.impl, b));
    expect(r.ok).toBe(true);
    expect(paths(f)).toEqual(["/info", "/teams"]);
    expect(b.state.reserved).toBe(1);
    const low = server({ info: { remainingCalls: PREFLIGHT_MARGIN } });
    expect((await fetchTeamsForLink(2005, opts(low.impl))).ok).toBe(false);
    expect(paths(low)).toEqual(["/info"]);
    const yr = server({});
    await fetchTeamsForLink(2005, opts(yr.impl));
    expect(paths(yr)).toEqual(["/info", "/teams?year=2005"]);
  });
});

describe("parseSeasonBlob", () => {
  test("another version or a broken body is null", () => {
    expect(parseSeasonBlob("{")).toBeNull();
    expect(parseSeasonBlob(JSON.stringify({ version: 2 }))).toBeNull();
    expect(parseSeasonBlob(JSON.stringify([]))).toBeNull();
  });
});
