/**
 * NEO-834 (A3): the sportsdataverse adapter, against the synthetic fixtures
 * (`lib/basketballSync/__fixtures__`) and an injected `fetch`. Nothing here
 * reaches GitHub: the global `fetch` is replaced by a spy that fails the test
 * if it is ever called.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  MAX_BYTES,
  SPORTSDATAVERSE_URLS,
  birthDateOf,
  getLatestRosterLabel,
  getPlayerCore,
  getRoster,
  getWnbaGameRosterPairs,
  stintYear,
  type SportsdataverseOptions,
} from "./sportsdataverse";

const fixture = (name: string): string =>
  fs.readFileSync(path.join(__dirname, "..", "lib", "basketballSync", "__fixtures__", name), "utf8");

type Call = { url: string; init: RequestInit | undefined };

const csv = (body: string, status = 200): Response =>
  new Response(body, { status, headers: { "content-type": "application/octet-stream" } });

function fakeFetch(answer: (call: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return answer(call, calls.length);
  }) as typeof fetch;
  return { impl, calls };
}

const FILES: Record<string, string> = {
  [SPORTSDATAVERSE_URLS.roster("nba", 2027)]: "nba_rosters_2027.csv",
  [SPORTSDATAVERSE_URLS.roster("wnba", 2026)]: "wnba_rosters_2026.csv",
  [SPORTSDATAVERSE_URLS.playerCore("nba", 2027)]: "nba_player_core_2027.csv",
  [SPORTSDATAVERSE_URLS.wnbaGameRosters(2003)]: "wnba_game_rosters_2003.csv",
  [SPORTSDATAVERSE_URLS.wnbaGameRosters(2024)]: "wnba_game_rosters_2024.csv",
};
const byUrl = (call: Call): Response => {
  const name = FILES[call.url];
  return name ? csv(fixture(name)) : csv("Not Found", 404);
};

const noWait = { sleep: async () => undefined };
const opts = (f: { impl: typeof fetch }, extra: SportsdataverseOptions = {}): SportsdataverseOptions => ({
  fetch: f.impl,
  ...noWait,
  ...extra,
});
const at = (iso: string) => () => Date.parse(iso);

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

describe("stintYear: the one label to NB-year conversion", () => {
  test("the NBA labels the ending year: NB's year is the label minus one", () => {
    expect(stintYear("nba", 2027)).toBe(2026);
    expect(stintYear("nba", 1995)).toBe(1994);
  });
  test("the WNBA label is the year", () => {
    expect(stintYear("wnba", 2026)).toBe(2026);
    expect(stintYear("wnba", 2003)).toBe(2003);
  });
});

describe("every call", () => {
  test("goes to the release file, with the generic User-Agent and a timeout signal", async () => {
    const f = fakeFetch(byUrl);
    await getRoster("nba", 2027, opts(f));
    await getRoster("wnba", 2026, opts(f));
    await getPlayerCore("nba", 2027, opts(f));
    await getWnbaGameRosterPairs(2003, opts(f));
    expect(f.calls.map((c) => c.url)).toEqual([
      "https://github.com/sportsdataverse/sportsdataverse-data/releases/download/espn_nba_rosters/rosters_2027.csv",
      "https://github.com/sportsdataverse/sportsdataverse-data/releases/download/espn_wnba_rosters/rosters_2026.csv",
      "https://github.com/sportsdataverse/sportsdataverse-data/releases/download/espn_nba_player_core/player_core_2027.csv",
      "https://github.com/sportsdataverse/sportsdataverse-data/releases/download/espn_wnba_game_rosters/game_rosters_2003.csv",
    ]);
    for (const c of f.calls) {
      const headers = c.init?.headers as Record<string, string>;
      expect(headers["User-Agent"]).toBe("NeonBinder/1.0 (https://neonbinder.io)");
      expect(headers["User-Agent"]).not.toContain("@");
      expect(c.init?.signal).toBeInstanceOf(AbortSignal);
    }
    expect(realFetch).not.toHaveBeenCalled();
  });
});

describe("getRoster", () => {
  test("reads id, name, team and birth date by header name; the date is the part before the T", async () => {
    const r = await getRoster("nba", 2027, opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.rows[0]).toEqual({
      label: 2027,
      athleteId: "9000001",
      fullName: "Corwin Ashbell",
      teamId: "9000101",
      birthDate: "2001-03-14",
    });
  });

  test("two people with one name stay two rows with their own ids and birth dates", async () => {
    const r = await getRoster("nba", 2027, opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    const ewans = r.data.rows.filter((x) => x.fullName === "Ewan Marlowe");
    expect(ewans.map((x) => [x.athleteId, x.birthDate, x.teamId])).toEqual([
      ["9000003", "1995-11-30", "9000101"],
      ["9000004", "2003-05-21", "9000102"],
    ]);
  });

  test("a blank birth date is absent, never an empty string", async () => {
    const r = await getRoster("nba", 2027, opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    const row = r.data.rows.find((x) => x.athleteId === "9000005");
    expect(row).toEqual({ label: 2027, athleteId: "9000005", fullName: "Fenwick Oddlaw", teamId: "9000102" });
    expect(row && "birthDate" in row).toBe(false);
  });

  test("a name is cleansed: junk deleted, spaces collapsed", async () => {
    const r = await getRoster("nba", 2027, opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.rows.find((x) => x.athleteId === "9000006")?.fullName).toBe("Gideon Pellmar");
  });

  test("a bad athlete id and a row of another label are skipped and counted", async () => {
    const r = await getRoster("nba", 2027, opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.rows).toHaveLength(6);
    expect(r.data.skipped).toBe(2);
    expect(r.data.rows.map((x) => x.athleteId)).not.toContain("abc");
    expect(r.data.rows.map((x) => x.athleteId)).not.toContain("9000007");
  });

  test("team 9000101 is a different club in each league: the id is read beside its league", async () => {
    const f = fakeFetch(byUrl);
    const nba = await getRoster("nba", 2027, opts(f));
    const wnba = await getRoster("wnba", 2026, opts(f));
    if (!nba.ok || !wnba.ok) throw new Error("fixture read failed");
    expect(nba.data.rows.some((x) => x.teamId === "9000101")).toBe(true);
    expect(wnba.data.rows.some((x) => x.teamId === "9000101")).toBe(true);
    expect(f.calls[0].url).toContain("espn_nba_rosters");
    expect(f.calls[1].url).toContain("espn_wnba_rosters");
  });

  test("nothing the sync does not read is returned", async () => {
    const r = await getRoster("nba", 2027, opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    for (const row of r.data.rows) {
      expect(Object.keys(row).sort()).toEqual(
        ["athleteId", "birthDate", "fullName", "label", "teamId"].filter(
          (k) => k !== "birthDate" || "birthDate" in row,
        ),
      );
    }
    expect(JSON.stringify(r.data)).not.toContain("example.invalid");
  });

  test("a label that is not a year makes no call", async () => {
    const f = fakeFetch(byUrl);
    for (const bad of [Number.NaN, 20.5, 12, 10000]) {
      const r = await getRoster("nba", bad, opts(f));
      expect(r.ok).toBe(false);
    }
    expect(f.calls).toHaveLength(0);
  });

  test("a missing file is a failure, not an empty roster", async () => {
    const r = await getRoster("nba", 2030, opts(fakeFetch(byUrl)));
    expect(r).toEqual({
      ok: false,
      error: "sportsdataverse request failed (espn_nba_rosters_2030.csv): HTTP 404",
    });
  });

  test("a renamed column fails the file: columns are read by header name", async () => {
    const body = fixture("nba_rosters_2027.csv").replace("athlete_id", "athlete_key");
    const r = await getRoster("nba", 2027, opts(fakeFetch(() => csv(body))));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('header has no "athlete_id" column');
  });

  test("a reordered file still reads", async () => {
    const lines = fixture("nba_rosters_2027.csv").trimEnd().split("\n");
    const head = lines[0].split(",");
    const swap = (cells: string[]) => {
      const out = cells.slice();
      [out[0], out[9]] = [out[9], out[0]];
      return out;
    };
    // Rows contain no quoted commas, so a plain split is safe here.
    const body = [swap(head), ...lines.slice(1).map((l) => swap(l.split(",")))].map((c) => c.join(",")).join("\n");
    const r = await getRoster("nba", 2027, opts(fakeFetch(() => csv(body))));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.rows).toHaveLength(6);
  });

  test("a ragged row fails the whole file", async () => {
    const body = `${fixture("nba_rosters_2027.csv")}2027,9000101,short\n`;
    const r = await getRoster("nba", 2027, opts(fakeFetch(() => csv(body))));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("was not the expected shape");
  });

  test("an HTML error page served as 200 fails, it is not an empty roster", async () => {
    const r = await getRoster("nba", 2027, opts(fakeFetch(() => csv("<html><body>Bad gateway</body></html>"))));
    expect(r.ok).toBe(false);
  });
});

describe("getPlayerCore", () => {
  test("reads id, name, birth date, college id and draft year", async () => {
    const r = await getPlayerCore("nba", 2027, opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.rows[0]).toEqual({
      label: 2027,
      athleteId: "9000001",
      fullName: "Corwin Ashbell",
      birthDate: "2001-03-14",
      collegeId: "9000201",
      draftYear: 2023,
    });
  });

  test("a blank college id, draft year or birth date is absent; a bad athlete id is skipped", async () => {
    const r = await getPlayerCore("nba", 2027, opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.rows.find((x) => x.athleteId === "9000003")).toEqual({
      label: 2027,
      athleteId: "9000003",
      fullName: "Ewan Marlowe",
      birthDate: "1995-11-30",
      draftYear: 2017,
    });
    expect(r.data.rows.find((x) => x.athleteId === "9000004")?.draftYear).toBeUndefined();
    expect(r.data.rows.find((x) => x.athleteId === "9000005")).toEqual({
      label: 2027,
      athleteId: "9000005",
      fullName: "Fenwick Oddlaw",
    });
    expect(r.data.skipped).toBe(1);
    expect(r.data.rows).toHaveLength(4);
  });
});

describe("getWnbaGameRosterPairs", () => {
  test("distinct athlete + team pairs, first-seen order and name, did-not-play dropped", async () => {
    const r = await getWnbaGameRosterPairs(2003, opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.rows).toEqual([
      { label: 2003, athleteId: "9000101", teamId: "9000101", fullName: "Juniper Kestrelby" },
      { label: 2003, athleteId: "9000103", teamId: "9000101", fullName: "Larkin Overmoor" },
      { label: 2003, athleteId: "9000103", teamId: "9000103", fullName: "Larkin Overmoor" },
    ]);
    expect(r.data.didNotPlay).toBe(1);
    // The row with no athlete id and the 2002 row.
    expect(r.data.skipped).toBe(2);
  });

  test("the flag is read in either case: true in 2003, TRUE in 2024", async () => {
    const r = await getWnbaGameRosterPairs(2024, opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.didNotPlay).toBe(1);
    expect(r.data.rows).toEqual([
      { label: 2024, athleteId: "9000101", teamId: "9000101", fullName: "Juniper Kestrelby" },
      { label: 2024, athleteId: "9000104", teamId: "9000103", fullName: "Marigold Underhill" },
    ]);
  });

  test("a pair carries no birth date: the file has none", async () => {
    const r = await getWnbaGameRosterPairs(2003, opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    for (const row of r.data.rows) expect(row).not.toHaveProperty("birthDate");
  });

  test("a missing season is a failure", async () => {
    const r = await getWnbaGameRosterPairs(1990, opts(fakeFetch(byUrl)));
    expect(r.ok).toBe(false);
  });
});

describe("ids are read with the slot guards", () => {
  const served = (body: string) => fakeFetch(() => csv(body));

  test("a roster row with id 0 or a leading zero is skipped and counted; the rest of the file still reads", async () => {
    const f = served(
      [
        "season,team_id,athlete_id,full_name,date_of_birth",
        "2027,9000101,0,Zero Athlete,2000-01-01T07:00Z",
        "2027,9000101,0012,Padded Athlete,2000-01-01T07:00Z",
        "2027,0,9000001,Zero Team,2000-01-01T07:00Z",
        "2027,09000101,9000002,Padded Team,2000-01-01T07:00Z",
        "2027,9000101,9000003,Fine Athlete,2000-01-01T07:00Z",
        "",
      ].join("\n"),
    );
    const r = await getRoster("nba", 2027, opts(f));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.rows.map((x) => [x.athleteId, x.teamId])).toEqual([["9000003", "9000101"]]);
    expect(r.data.skipped).toBe(4);
  });

  test("a player_core row with id 0 or a leading zero is skipped; a college id keeps its own plain-digits rule", async () => {
    const f = served(
      [
        "season,athlete_id,full_name,date_of_birth,college_id,draft_year",
        "2027,0,Zero Athlete,2000-01-01T07:00Z,,",
        "2027,0012,Padded Athlete,2000-01-01T07:00Z,,",
        "2027,9000003,Fine Athlete,2000-01-01T07:00Z,0450,2020",
        "",
      ].join("\n"),
    );
    const r = await getPlayerCore("nba", 2027, opts(f));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.rows.map((x) => [x.athleteId, x.collegeId])).toEqual([["9000003", "0450"]]);
    expect(r.data.skipped).toBe(2);
  });

  test("a game_rosters row with id 0 or a leading zero is skipped and counted; the rest of the file still reads", async () => {
    const f = served(
      [
        "season,team_id,athlete_id,athlete_display_name,did_not_play",
        "2003,9000101,0,Zero Athlete,false",
        "2003,0,9000001,Zero Team,false",
        "2003,07,9000002,Padded Team,false",
        "2003,9000101,9000003,Fine Athlete,false",
        "",
      ].join("\n"),
    );
    const r = await getWnbaGameRosterPairs(2003, opts(f));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.rows.map((x) => [x.athleteId, x.teamId])).toEqual([["9000003", "9000101"]]);
    expect(r.data.skipped).toBe(3);
  });
});

describe("redirects: GitHub release downloads still follow theirs", () => {
  test("an answer from another host is accepted for a release file", async () => {
    const f = fakeFetch(() => {
      const response = csv(fixture("nba_rosters_2027.csv"));
      Object.defineProperty(response, "url", { value: "https://release-assets.example.invalid/file.csv" });
      return response;
    });
    const r = await getRoster("nba", 2027, opts(f));
    expect(r.ok).toBe(true);
  });
});

describe("birthDateOf", () => {
  test.each([
    ["1998-09-02T07:00Z", "1998-09-02"],
    ["2003-03-17T08:00Z", "2003-03-17"],
    ["1998-09-02", "1998-09-02"],
    ["", undefined],
    ["1998-02-30T07:00Z", undefined],
    ["not a date", undefined],
  ])("%s", (input, want) => {
    expect(birthDateOf(input)).toBe(want);
  });
});

describe("getLatestRosterLabel", () => {
  test("the newest file wins, even a year ahead of the calendar (the NBA's 2027 file in 2026)", async () => {
    const f = fakeFetch(byUrl);
    const r = await getLatestRosterLabel("nba", { ...opts(f), now: at("2026-12-14T12:00:00Z") });
    expect(r).toEqual({ ok: true, data: 2027 });
    expect(f.calls.map((c) => [c.init?.method, c.url])).toEqual([
      ["HEAD", SPORTSDATAVERSE_URLS.roster("nba", 2027)],
    ]);
  });

  test("the WNBA has no 2027 file yet: 404 moves on to 2026", async () => {
    const f = fakeFetch(byUrl);
    const r = await getLatestRosterLabel("wnba", { ...opts(f), now: at("2026-12-14T12:00:00Z") });
    expect(r).toEqual({ ok: true, data: 2026 });
    expect(f.calls.map((c) => c.url)).toEqual([
      SPORTSDATAVERSE_URLS.roster("wnba", 2027),
      SPORTSDATAVERSE_URLS.roster("wnba", 2026),
    ]);
  });

  test("early in the new year, with no file for it yet, it falls back to the year before", async () => {
    const f = fakeFetch(byUrl);
    const r = await getLatestRosterLabel("wnba", { ...opts(f), now: at("2027-01-10T12:00:00Z") });
    expect(r).toEqual({ ok: true, data: 2026 });
    expect(f.calls).toHaveLength(3);
  });

  test("a 404 for every candidate is a failure after exactly three HEADs", async () => {
    const f = fakeFetch(() => csv("Not Found", 404));
    const r = await getLatestRosterLabel("nba", { ...opts(f), now: at("2030-06-01T00:00:00Z") });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("sportsdataverse has no nba roster file for 2031, 2030 or 2029");
    expect(f.calls).toHaveLength(3);
  });

  test("any other refusal is a failure, never a fall back to an older label", async () => {
    const f = fakeFetch(() => csv("Forbidden", 403));
    const r = await getLatestRosterLabel("nba", { ...opts(f), now: at("2026-12-14T12:00:00Z") });
    expect(r.ok).toBe(false);
    expect(f.calls).toHaveLength(1);
  });
});

describe("failure: never throws, retries a 429 or 5xx once", () => {
  test("a thrown fetch is { ok: false }, not a throw, and is not retried", async () => {
    const f = fakeFetch(() => {
      throw new Error("socket hang up");
    });
    const r = await getRoster("nba", 2027, opts(f));
    expect(r).toEqual({
      ok: false,
      error: "sportsdataverse request failed (espn_nba_rosters_2027.csv): socket hang up",
    });
    expect(f.calls).toHaveLength(1);
  });

  test.each([500, 503, 429])("HTTP %i then a good answer: one retry, ok", async (status) => {
    const f = fakeFetch((c, n) => (n === 1 ? csv("oops", status) : byUrl(c)));
    const r = await getRoster("nba", 2027, opts(f));
    expect(r.ok).toBe(true);
    expect(f.calls).toHaveLength(2);
  });

  test("two failures in a row: ok false after exactly two attempts", async () => {
    const f = fakeFetch(() => csv("oops", 502));
    const r = await getRoster("nba", 2027, opts(f));
    expect(r.ok).toBe(false);
    expect(f.calls).toHaveLength(2);
  });
});

describe("size caps", () => {
  test("every file's cap is 4 MB", () => {
    expect(MAX_BYTES).toEqual({ roster: 4 * 1024 * 1024, playerCore: 4 * 1024 * 1024, gameRosters: 4 * 1024 * 1024 });
  });

  test("a declared content-length over the cap is refused", async () => {
    const f = fakeFetch(
      () => new Response(fixture("nba_rosters_2027.csv"), { headers: { "content-length": String(MAX_BYTES.roster + 1) } }),
    );
    const r = await getRoster("nba", 2027, opts(f));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("over the size limit");
  });

  test("a body past the injected cap is cut off", async () => {
    const f = fakeFetch(() => csv(fixture("nba_rosters_2027.csv")));
    const r = await getRoster("nba", 2027, opts(f, { maxBytes: 200 }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("over the size limit");
  });
});
