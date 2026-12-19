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
  COLLEGE_MAX_BYTES,
  COLLEGE_SPORTSDATAVERSE_URLS,
  MAX_BYTES,
  SPORTSDATAVERSE_URLS,
  birthDateOf,
  collegeJerseyOf,
  collegePersonName,
  getCollegeGameRosterPairs,
  getCollegePlayerCore,
  getCollegeRoster,
  getLatestCollegeRosterLabel,
  getLatestRosterLabel,
  getPlayerCore,
  getRoster,
  getWnbaGameRosterPairs,
  heightInchesOf,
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

// ---------------------------------------------------------------------------
// College (NEO-835).

describe("college files", () => {
  const serve = (body: string) => fakeFetch(() => csv(body));
  const quiet = (f: { impl: typeof fetch }, extra: SportsdataverseOptions = {}): SportsdataverseOptions => ({
    fetch: f.impl,
    ...noWait,
    ...extra,
  });
  const rosters = () => fixture("mcbb_rosters_2027.csv");
  const games = () => fixture("wcbb_game_rosters_2024.csv");
  const core = () => fixture("mcbb_player_core_2005.csv");
  const READS = [
    ["rosters", (o: SportsdataverseOptions) => getCollegeRoster("mcbb", 2027, o), rosters, "birth_place_city"],
    ["game rosters", (o: SportsdataverseOptions) => getCollegeGameRosterPairs("wcbb", 2024, o), games, "athlete_jersey"],
    ["player_core", (o: SportsdataverseOptions) => getCollegePlayerCore("mcbb", 2005, o), core, "birth_state"],
  ] as const;

  afterEach(() => expect(realFetch).not.toHaveBeenCalled());

  test("each gender has its own release tags", () => {
    const base = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download";
    expect(COLLEGE_SPORTSDATAVERSE_URLS.roster("mcbb", 2027)).toBe(
      `${base}/espn_mens_college_basketball_rosters/rosters_2027.csv`,
    );
    expect(COLLEGE_SPORTSDATAVERSE_URLS.gameRosters("wcbb", 2024)).toBe(
      `${base}/espn_womens_college_basketball_game_rosters/game_rosters_2024.csv`,
    );
    expect(COLLEGE_SPORTSDATAVERSE_URLS.playerCore("wcbb", 2005)).toBe(
      `${base}/espn_womens_college_basketball_player_core/player_core_2005.csv`,
    );
  });

  test.each(["mcbb", "wcbb"] as const)("%s: the newest label is the newest file that exists", async (league) => {
    const f = fakeFetch((call) => csv("", call.url.endsWith("_2028.csv") ? 404 : 200));
    const now = () => Date.UTC(2027, 0, 10);
    expect(await getLatestCollegeRosterLabel(league, { ...quiet(f), now })).toEqual({ ok: true, data: 2027 });
    expect(f.calls.map((c) => [c.init?.method, c.url])).toEqual([
      ["HEAD", COLLEGE_SPORTSDATAVERSE_URLS.roster(league, 2028)],
      ["HEAD", COLLEGE_SPORTSDATAVERSE_URLS.roster(league, 2027)],
    ]);
  });

  test("no roster file for three years, or a refused check, is a failed label", async () => {
    const now = () => Date.UTC(2026, 11, 18);
    const none = await getLatestCollegeRosterLabel("wcbb", { ...quiet(fakeFetch(() => csv("", 404))), now });
    expect(none).toEqual({ ok: false, error: "sportsdataverse has no wcbb roster file for 2027, 2026 or 2025" });
    const refused = await getLatestCollegeRosterLabel("mcbb", { ...quiet(fakeFetch(() => csv("", 403))), now });
    expect(refused.ok).toBe(false);
  });

  test("a roster row keeps the listed fields only; unusable rows are skipped and counted", async () => {
    const r = await getCollegeRoster("mcbb", 2027, quiet(serve(rosters())));
    expect(r).toEqual({
      ok: true,
      data: {
        rows: [
          {
            label: 2027,
            athleteId: "9300001",
            teamId: "9000201",
            fullName: "Corwin Applegarth",
            jersey: "4",
            birthDate: "2006-03-14",
            birthCity: "Mirrorfield",
            birthState: "OH",
            heightInches: 79,
          },
          { label: 2027, athleteId: "9300002", teamId: "9000201", fullName: "Dashiell Quorne" },
          {
            label: 2027,
            athleteId: "9300003",
            teamId: "9000202",
            fullName: "Tobias Wrenlow Jr.",
            jersey: "0",
            birthCity: "St. Elmstead",
            heightInches: 71,
          },
          { label: 2027, athleteId: "9300009", teamId: "9000202", fullName: "Teamer Nullworth", jersey: "12" },
        ],
        // Three names that are nobody's, two bad athlete ids, one bad team id, one other label.
        skipped: 7,
      },
    });
  });

  test("game rosters collapse to one entry per athlete and team, with the row count", async () => {
    const r = await getCollegeGameRosterPairs("wcbb", 2024, quiet(serve(games())));
    const label = 2024;
    expect(r).toEqual({
      ok: true,
      data: {
        rows: [
          { label, athleteId: "9400001", teamId: "9000201", fullName: "Isolde Marchbank", jersey: "15", gameRows: 3 },
          // Never played: kept.
          { label, athleteId: "9400002", teamId: "9000201", fullName: "Philippa Thornquist", gameRows: 1 },
          { label, athleteId: "9400003", teamId: "9000201", fullName: "Beatrix Oldcastle", jersey: "22", gameRows: 1 },
          // Wore 5 once and 7 twice; one row has no jersey.
          { label, athleteId: "9400003", teamId: "9000202", fullName: "Beatrix Oldcastle", jersey: "7", gameRows: 4 },
        ],
        skipped: 5,
      },
    });
  });

  test("a retired team id reads as the school's current one, before rows are collapsed", async () => {
    // LIU: 2341 in the older women's files, 112358 now. Half of one player's games stand under each.
    const [header, first] = games().split("\n");
    const under = (id: string) => first.replace("9000201", id);
    expect(under("2341")).not.toBe(first);
    const r = await getCollegeGameRosterPairs("wcbb", 2024, quiet(serve([header, under("2341"), under("112358")].join("\n"))));
    expect(r.ok && r.data.rows.map((p) => [p.teamId, p.gameRows])).toEqual([["112358", 2]]);

    const roster = await getCollegeRoster("mcbb", 2027, quiet(serve(rosters().replaceAll("9000201", "2341"))));
    expect(roster.ok && [...new Set(roster.data.rows.map((p) => p.teamId))]).toEqual(["112358", "9000202"]);
  });

  test("a season where nobody played still returns everyone", async () => {
    const all = games().replace(/,(?:true|TRUE|false|FALSE),true,false,$/gm, ",true,true,false,");
    const r = await getCollegeGameRosterPairs("wcbb", 2024, quiet(serve(all)));
    expect(r.ok && r.data.rows).toHaveLength(4);
  });

  test("a large file streams in small pieces to the same counts", async () => {
    const [header, first] = games().split("\n");
    const encoder = new TextEncoder();
    const block = encoder.encode(`${first}\n`.repeat(500));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === 0) controller.enqueue(encoder.encode(`${header}\n`));
        // 13 bytes past a row each time, so pieces never line up with rows.
        else if (sent <= 40) {
          controller.enqueue(block.slice(0, 13));
          controller.enqueue(block.slice(13));
        } else controller.close();
        sent += 1;
      },
    });
    const r = await getCollegeGameRosterPairs("wcbb", 2024, quiet(fakeFetch(() => new Response(body))));
    expect(r.ok && r.data.rows.map((p) => p.gameRows)).toEqual([20_000]);
  });

  test("player_core keeps the evidence fields only, and a row with none still reads", async () => {
    const r = await getCollegePlayerCore("mcbb", 2005, quiet(serve(core())));
    expect(r).toEqual({
      ok: true,
      data: {
        rows: [
          {
            label: 2005,
            athleteId: "9300101",
            birthDate: "1984-06-02",
            birthCity: "Mirrorfield",
            birthState: "OH",
            heightInches: 79,
          },
          { label: 2005, athleteId: "9300102" },
          { label: 2005, athleteId: "9300103", birthCity: "Upper Elmstead" },
        ],
        skipped: 3,
      },
    });
  });

  describe.each(READS)("%s: a bad file fails as a whole", (_name, read, body, column) => {
    test("a missing column", async () => {
      const r = await read(quiet(serve(body().replace(column, `${column}_renamed`))));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain(`header has no "${column}" column`);
    });

    test("an oversize file, by its declared length and by its bytes", async () => {
      const declared = fakeFetch(
        () => new Response(body(), { headers: { "content-length": String(COLLEGE_MAX_BYTES.gameRosters + 1) } }),
      );
      for (const r of [await read(quiet(declared)), await read(quiet(serve(body()), { maxBytes: 600 }))]) {
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toContain("over the size limit");
      }
    });

    test("a file cut off mid-row, and a connection lost mid-file", async () => {
      const cut = await read(quiet(serve(body().slice(0, body().lastIndexOf("9000") + 2))));
      expect(cut.ok).toBe(false);
      if (!cut.ok) expect(cut.error).toContain("not the expected shape");
      const lost = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(body()));
        },
        pull(controller) {
          controller.error(new Error("terminated"));
        },
      });
      const dropped = await read(quiet(fakeFetch(() => new Response(lost))));
      expect(dropped.ok).toBe(false);
      if (!dropped.ok) expect(dropped.error).toContain("terminated");
    });

    test("a server error is retried once; a thrown fetch is a failure, not a throw", async () => {
      const f = fakeFetch((_call, n) => (n === 1 ? csv("busy", 503) : csv(body())));
      expect((await read(quiet(f))).ok).toBe(true);
      expect(f.calls).toHaveLength(2);
      const thrown = fakeFetch(() => {
        throw new Error("socket hang up");
      });
      expect((await read(quiet(thrown))).ok).toBe(false);
      expect(thrown.calls).toHaveLength(1);
    });
  });

  test("the retry does not count a game row twice", async () => {
    const f = fakeFetch((_call, n) => (n === 1 ? csv(games(), 500) : csv(games())));
    const r = await getCollegeGameRosterPairs("wcbb", 2024, quiet(f));
    expect(r.ok && r.data.rows[0].gameRows).toBe(3);
  });

  test("a label that is not a year makes no call", async () => {
    const f = serve(rosters());
    expect((await getCollegeRoster("mcbb", 27, quiet(f))).ok).toBe(false);
    expect((await getCollegeGameRosterPairs("wcbb", 2024.5, quiet(f))).ok).toBe(false);
    expect((await getCollegePlayerCore("mcbb", NaN, quiet(f))).ok).toBe(false);
    expect(f.calls).toHaveLength(0);
  });

  test("a name that is nobody's is absent, whatever shape it takes", () => {
    const nobody = [
      ...["", "-", "- ", "- 99", "-  07", "3 3"],
      ...["Team", " Team", "- Team", "-  team", "- Team2", "Team Team", "Team Player", "NULL", "- Null", "- Player"],
      ...["Unknown", "- Unknown", "Unknown Team", "Unknown Unknown", "Unknown Vance"],
      ...["Msu Team", "Marsh State Team"],
    ];
    for (const name of nobody) expect(collegePersonName(name), name).toBeUndefined();
  });

  test("a real name survives a placeholder's word or a digit in it", () => {
    for (const name of ["Orla Player", "Orla Null", "Orla Teamer", "Teamus Vance", "Player Vance", "R2 Quimby"]) {
      expect(collegePersonName(name), name).toBe(name);
    }
  });

  test("a leading dash is dropped from a real name, and a hyphen inside it is kept", () => {
    expect(collegePersonName("- Wickstead")).toBe("Wickstead");
    expect(collegePersonName("-  Maude  Fairlight")).toBe("Maude Fairlight");
    expect(collegePersonName("- Fairlight-Pim")).toBe("Fairlight-Pim");
    expect(collegePersonName("Orson Pim - Vance")).toBe("Orson Pim - Vance");
  });

  test("an apostrophe whose & was lost is repaired", () => {
    expect(collegePersonName("Orson Oapos;Fenn")).toBe("Orson O'Fenn");
    expect(collegePersonName("Dapos;Orla Vance")).toBe("D'Orla Vance");
    expect(collegePersonName("Orson Quimbeapos;")).toBe("Orson Quimbe'");
    expect(collegePersonName("Orson O&apos;Fenn")).toBe("Orson O'Fenn");
  });

  test.each([
    ["only placeholder words", ["Tbd Tbd", "Name Name", "- Bench", "Practice Player", "Random Player", "No Player", "X Test", "Test 2"]],
    ["a closing number word", ["Mystery Player One", "Mystery Player Two", "Player Ten"]],
    ["Test as the first word", ["Test Red", "Test3 Gold"]],
    ["only single letters", ["X", " X", "A A", "N A"]],
  ])("a name that is nobody's: %s", (_rule, names) => {
    for (const name of names) expect(collegePersonName(name), name).toBeUndefined();
  });

  test("a leading N/A is a missing first name, like the dash", () => {
    expect(collegePersonName("N/A Wickstead")).toBe("Wickstead");
    expect(collegePersonName("n/a  Maude Fairlight")).toBe("Maude Fairlight");
    expect(collegePersonName("N/A")).toBeUndefined();
    expect(collegePersonName("N/A Player")).toBeUndefined();
    expect(collegePersonName("N/Adair Wickstead")).toBe("N/Adair Wickstead");
  });

  test("a surname that is also a placeholder, a number word or one letter keeps its person", () => {
    const people = [
      ...["Orla Tester", "Orla Staff", "Orla No", "Orla Last", "Orla New", "New Wickstead", "Orla Guest"],
      ...["Orla Center", "Orla Coach", "Orla Test", "Orla Name", "Orla Bench", "Orla One", "X Wickstead"],
      ...["Wickstead", "Wick", "AJ Wickstead", "J. Wickstead", "J Wickstead", "A.J.", "Testa Wickstead"],
      ...["O'Fenn", "Orson Apostolou"],
    ];
    for (const name of people) expect(collegePersonName(name), name).toBe(name);
  });

  test("a jersey is one or two digits as printed; 0 and 00 differ", () => {
    for (const jersey of ["0", "00", "5", "05", "23"]) expect(collegeJerseyOf(jersey)).toBe(jersey);
    expect(collegeJerseyOf("15 ")).toBe("15");
    for (const bad of ["", "-1", "NA", "1.0", "123", "G"]) expect(collegeJerseyOf(bad), bad).toBeUndefined();
  });

  test.each(["mcbb", "wcbb"] as const)("%s: both files skip nobody's rows, drop the dash and blank a bad jersey", async (league) => {
    const people = [["9300021", "- Wickstead", "-1"], ["9300022", "Orla Player", "00"], ["9300023", "- 99", "99"], ["9300024", "Msu Team", "4"], ["9300025", "Orson Oapos;Fenn", "7"], ["9300026", "Mystery Player One", "8"]];
    const file = (nameColumn: string, jerseyColumn: string) =>
      [
        `season,team_id,athlete_id,${nameColumn},${jerseyColumn},date_of_birth,birth_place_city,birth_place_state,height`,
        ...people.map(([id, name, jersey]) => `2027,9000201,${id},${name},${jersey},,,,`),
      ].join("\n");
    const kept = [
      { label: 2027, athleteId: "9300021", teamId: "9000201", fullName: "Wickstead" },
      { label: 2027, athleteId: "9300022", teamId: "9000201", fullName: "Orla Player", jersey: "00" },
      { label: 2027, athleteId: "9300025", teamId: "9000201", fullName: "Orson O'Fenn", jersey: "7" },
    ];
    expect(await getCollegeRoster(league, 2027, quiet(serve(file("full_name", "jersey"))))).toEqual({
      ok: true,
      data: { rows: kept, skipped: 3 },
    });
    const games = serve(file("athlete_display_name", "athlete_jersey"));
    expect(await getCollegeGameRosterPairs(league, 2027, quiet(games))).toEqual({
      ok: true,
      data: { rows: kept.map((row) => ({ ...row, gameRows: 1 })), skipped: 3 },
    });
  });

  test("height reads in both files' forms and never guesses", () => {
    expect(heightInchesOf("79.0")).toBe(79);
    expect(heightInchesOf("6' 7\"")).toBe(79);
    expect(heightInchesOf("5' 11\"")).toBe(71);
    for (const bad of ["", "NA", "0.0", "6-7", "tall"]) expect(heightInchesOf(bad), bad).toBeUndefined();
  });
});
