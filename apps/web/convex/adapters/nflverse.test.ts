/**
 * NEO-771 (S3): the nflverse adapter, against the synthetic fixtures
 * (`lib/footballSync/__fixtures__`) and an injected `fetch`. Nothing here
 * reaches GitHub: the global `fetch` is replaced by a spy that fails the test
 * if it is ever called.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  MAX_BYTES,
  NFLVERSE_URLS,
  getGames,
  getLatestRosterSeason,
  getPlayersFile,
  getSeasonRoster,
  getTeams,
  type NflverseOptions,
} from "./nflverse";

const fixture = (name: string): string =>
  fs.readFileSync(path.join(__dirname, "..", "lib", "footballSync", "__fixtures__", name), "utf8");

type Call = { url: string; init: RequestInit | undefined };

const csv = (body: string, status = 200): Response =>
  new Response(body, { status, headers: { "content-type": "application/octet-stream" } });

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

/** Answers each nflverse URL with its fixture. */
const byUrl = (call: Call): Response => {
  const files: Record<string, string> = {
    [NFLVERSE_URLS.roster(2025)]: "roster_2025.csv",
    [NFLVERSE_URLS.roster(2026)]: "roster_2026.csv",
    [NFLVERSE_URLS.games]: "games.csv",
    [NFLVERSE_URLS.teams]: "teams.csv",
    [NFLVERSE_URLS.players]: "players.csv",
  };
  const name = files[call.url];
  return name ? csv(fixture(name)) : csv("Not Found", 404);
};

const noWait = { sleep: async () => undefined };
const opts = (f: { impl: typeof fetch }, extra: NflverseOptions = {}): NflverseOptions => ({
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

describe("every call", () => {
  test("goes to the nflverse file, with the generic User-Agent and a timeout signal", async () => {
    const f = fakeFetch(byUrl);
    await getSeasonRoster(2026, opts(f));
    await getGames(opts(f));
    await getTeams(opts(f));
    await getPlayersFile(opts(f));
    await getLatestRosterSeason({ ...opts(f), now: at("2026-12-09T12:00:00Z") });
    expect(f.calls.map((c) => c.url)).toEqual([
      "https://github.com/nflverse/nflverse-data/releases/download/rosters/roster_2026.csv",
      "https://raw.githubusercontent.com/nflverse/nfldata/master/data/games.csv",
      "https://github.com/nflverse/nflverse-data/releases/download/teams/teams_colors_logos.csv",
      "https://github.com/nflverse/nflverse-data/releases/download/players/players.csv",
      "https://github.com/nflverse/nflverse-data/releases/download/rosters/roster_2026.csv",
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

describe("getSeasonRoster", () => {
  test("parses roster_2026: one row per player, quoted fields read whole", async () => {
    const f = fakeFetch(byUrl);
    const r = await getSeasonRoster(2026, opts(f));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.skipped).toBe(0);
    expect(r.data.rows).toHaveLength(10);
    expect(r.data.rows[0]).toEqual({
      season: 2026,
      team: "ATL",
      status: "ACT",
      fullName: "Dexter Quillfeather",
      gsisId: "00-0090001",
      espnId: "9000001",
      birthDate: "1999-03-14",
    });
    // The row whose college is quoted with a comma still lines up.
    expect(r.data.rows.find((x) => x.gsisId === "00-0090006")).toEqual({
      season: 2026,
      team: "LA",
      status: "ACT",
      fullName: "Rupert Glimmerstone",
      gsisId: "00-0090006",
      espnId: "9000006",
      birthDate: "2001-11-19",
    });
  });

  test("a blank espn_id is absent, never an empty id; CUT is kept as written", async () => {
    const r = await getSeasonRoster(2026, opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    const orville = r.data.rows.find((x) => x.gsisId === "00-0090003");
    expect(orville && "espnId" in orville).toBe(false);
    expect(r.data.rows.find((x) => x.gsisId === "00-0090002")?.status).toBe("CUT");
  });

  test("the traded player is on his team of each season's file", async () => {
    const f = fakeFetch(byUrl);
    const [y25, y26] = [await getSeasonRoster(2025, opts(f)), await getSeasonRoster(2026, opts(f))];
    if (!y25.ok || !y26.ok) throw new Error("fixture read failed");
    expect(y25.data.rows.find((x) => x.gsisId === "00-0090001")?.team).toBe("ARI");
    expect(y26.data.rows.find((x) => x.gsisId === "00-0090001")?.team).toBe("ATL");
    expect(y25.data.rows.map((x) => x.status)).toEqual(expect.arrayContaining(["DEV", "RES"]));
  });

  test("a row with no gsis id, a bad team code or another season is skipped and counted", async () => {
    const header = fixture("roster_2026.csv").split("\n")[0];
    const good = fixture("roster_2026.csv").split("\n")[1];
    const fields = good.split(",");
    const variant = (i: number, value: string) => fields.map((v, j) => (j === i ? value : v)).join(",");
    const cols = header.split(",");
    const body = [
      header,
      good,
      variant(cols.indexOf("gsis_id"), ""),
      variant(cols.indexOf("gsis_id"), "WIL176897"),
      variant(cols.indexOf("team"), "chi"),
      variant(cols.indexOf("season"), "2025"),
      variant(cols.indexOf("full_name"), ""),
      variant(cols.indexOf("birth_date"), "NA"),
      variant(cols.indexOf("espn_id"), "4431611.0"),
    ].join("\n");
    const r = await getSeasonRoster(2026, opts(fakeFetch(() => csv(body))));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.skipped).toBe(5);
    expect(r.data.rows).toHaveLength(3);
    // An unreadable birth date or espn id drops that field, not the row.
    expect(r.data.rows[1]).not.toHaveProperty("birthDate");
    expect(r.data.rows[2]).not.toHaveProperty("espnId");
  });

  test("a season that is not a year makes no call", async () => {
    const f = fakeFetch(byUrl);
    for (const season of [2026.5, 0, -1, Number.NaN]) {
      expect((await getSeasonRoster(season, opts(f))).ok).toBe(false);
    }
    expect(f.calls).toHaveLength(0);
  });

  test("a missing file (no roster yet) is a failure, not an empty roster", async () => {
    const f = fakeFetch(byUrl);
    const r = await getSeasonRoster(2027, opts(f));
    expect(r).toEqual({ ok: false, error: expect.stringContaining("HTTP 404") });
    expect(f.calls).toHaveLength(1);
  });

  test("a renamed column fails the file: the parser reads by header name", async () => {
    const body = fixture("roster_2026.csv").replace("gsis_id", "player_id");
    const r = await getSeasonRoster(2026, opts(fakeFetch(() => csv(body))));
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/not the expected shape.*"gsis_id"/) });
  });

  test("a reordered file still reads", async () => {
    const r = await getSeasonRoster(
      2026,
      opts(fakeFetch(() => csv("gsis_id,full_name,birth_date,espn_id,status,team,season\n00-0012345,A B,,,ACT,NE,2026\n"))),
    );
    expect(r).toEqual({
      ok: true,
      data: { rows: [{ season: 2026, team: "NE", status: "ACT", fullName: "A B", gsisId: "00-0012345" }], skipped: 0 },
    });
  });

  test("a ragged row fails the whole file (a half-read list writes nothing)", async () => {
    const body = `${fixture("roster_2026.csv")}2026,NE,QB\n`;
    expect((await getSeasonRoster(2026, opts(fakeFetch(() => csv(body))))).ok).toBe(false);
  });

  test("an HTML error page served as 200 fails, it is not an empty roster", async () => {
    const r = await getSeasonRoster(2026, opts(fakeFetch(() => csv("<html><body>rate limited</body></html>"))));
    expect(r.ok).toBe(false);
  });
});

describe("getGames", () => {
  test("parses every game; unplayed games are kept with no scores, coaches exactly as written", async () => {
    const r = await getGames(opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.skipped).toBe(0);
    expect(r.data.rows).toHaveLength(12);
    expect(r.data.rows[0]).toEqual({
      gameId: "2025_01_ATL_ARI",
      season: 2025,
      week: 1,
      gameType: "REG",
      awayTeam: "ATL",
      homeTeam: "ARI",
      awayScore: 21,
      homeScore: 24,
      awayCoach: "Gideon Fairweather",
      homeCoach: "Barnaby Thistlewood",
    });
    expect(r.data.rows.find((g) => g.gameId === "2026_14_ARI_ATL")).toEqual({
      gameId: "2026_14_ARI_ATL",
      season: 2026,
      week: 14,
      gameType: "REG",
      awayTeam: "ARI",
      homeTeam: "ATL",
      awayCoach: "Cornelius Ashgrove",
      homeCoach: "Ottoline Brightwater",
    });
    expect(r.data.rows.map((g) => g.gameType)).toEqual(expect.arrayContaining(["WC", "SB"]));
  });

  test("a coach name is kept untrimmed (it is the nflverseCoach key)", async () => {
    const header = fixture("games.csv").split("\n")[0];
    const row = fixture("games.csv").split("\n")[1].replace(",Barnaby Thistlewood,", ',"Barnaby Thistlewood ",');
    const r = await getGames(opts(fakeFetch(() => csv(`${header}\n${row}\n`))));
    expect(r.ok && r.data.rows[0].homeCoach).toBe("Barnaby Thistlewood ");
  });
});

describe("getTeams", () => {
  test("parses code, name and nickname", async () => {
    const r = await getTeams(opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.rows).toHaveLength(12);
    expect(r.data.rows[0]).toEqual({ abbr: "ARI", name: "Arizona Cardinals", nick: "Cardinals" });
    expect(r.data.rows.map((t) => t.abbr)).toEqual(expect.arrayContaining(["LA", "LV"]));
  });
});

describe("getPlayersFile", () => {
  test("parses players.csv with the link script's columns", async () => {
    const r = await getPlayersFile(opts(fakeFetch(byUrl)));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.rows).toHaveLength(12);
    expect(r.data.rows[0]).toEqual({
      gsisId: "00-0090001",
      displayName: "Dexter Quillfeather",
      firstName: "Dexter",
      lastName: "Quillfeather",
      espnId: "9000001",
      birthDate: "1999-03-14",
      position: "QB",
      rookieSeason: 2022,
      lastSeason: 2026,
      latestTeam: "ATL",
      status: "ACT",
    });
    const rupert = r.data.rows.filter((p) => p.displayName === "Rupert Glimmerstone");
    expect(rupert.map((p) => p.birthDate)).toEqual(["1996-07-02", "2001-11-19"]);
    expect(r.data.rows.find((p) => p.gsisId === "00-0090003")).not.toHaveProperty("espnId");
  });

  test("an ESB id in the gsis_id column is not a gsis id: the row is skipped and counted", async () => {
    const text = fixture("players.csv");
    const [header, first] = text.split("\n");
    const r = await getPlayersFile(opts(fakeFetch(() => csv(`${header}\n${first.replace("00-0090001", "ABB498348")}\n`))));
    expect(r).toEqual({ ok: true, data: { rows: [], skipped: 1 } });
  });
});

describe("getLatestRosterSeason", () => {
  /** Answers a HEAD per roster year: the years listed exist, every other is a 404. */
  const rosters = (...years: number[]) =>
    fakeFetch((c) =>
      years.some((y) => c.url === NFLVERSE_URLS.roster(y)) ? csv("") : csv("Not Found", 404),
    );

  test("the calendar year's file exists: that season, one HEAD on its download URL", async () => {
    const f = rosters(2025, 2026);
    expect(await getLatestRosterSeason({ ...opts(f), now: at("2026-12-09T12:00:00Z") })).toEqual({
      ok: true,
      data: 2026,
    });
    expect(f.calls.map((c) => [c.init?.method, c.url])).toEqual([["HEAD", NFLVERSE_URLS.roster(2026)]]);
    expect(realFetch).not.toHaveBeenCalled();
  });

  test("in the new year, before that year's file exists (404), it falls back to last season", async () => {
    const f = rosters(2025, 2026);
    expect(await getLatestRosterSeason({ ...opts(f), now: at("2027-01-15T12:00:00Z") })).toEqual({
      ok: true,
      data: 2026,
    });
    expect(f.calls.map((c) => c.url)).toEqual([NFLVERSE_URLS.roster(2027), NFLVERSE_URLS.roster(2026)]);
    expect(f.calls.every((c) => c.init?.method === "HEAD")).toBe(true);
  });

  test("it moves forward once that year's file exists, and never asks past the calendar year", async () => {
    const f = rosters(2026, 2027, 2028);
    expect(await getLatestRosterSeason({ ...opts(f), now: at("2027-03-01T00:00:00Z") })).toEqual({
      ok: true,
      data: 2027,
    });
    expect(f.calls.map((c) => c.url)).toEqual([NFLVERSE_URLS.roster(2027)]);
  });

  test("a 404 for both years is a failure, after exactly two HEADs", async () => {
    const f = rosters(2024);
    expect(await getLatestRosterSeason({ ...opts(f), now: at("2026-12-09T00:00:00Z") })).toEqual({
      ok: false,
      error: expect.stringContaining("no roster file for 2026 or 2025"),
    });
    expect(f.calls).toHaveLength(2);
  });

  test("any other refusal is a failure, never a fall back to last season", async () => {
    for (const status of [400, 403, 410]) {
      const f = fakeFetch(() => csv("no", status));
      expect(await getLatestRosterSeason({ ...opts(f), now: at("2026-12-09T00:00:00Z") })).toEqual({
        ok: false,
        error: expect.stringContaining(`HTTP ${status}`),
      });
      expect(f.calls).toHaveLength(1);
    }
    const thrown = fakeFetch(() => {
      throw new Error("socket hang up");
    });
    expect(await getLatestRosterSeason(opts(thrown))).toEqual({
      ok: false,
      error: expect.stringContaining("socket hang up"),
    });
    expect(thrown.calls).toHaveLength(1);
  });

  test("a 429 or 5xx is retried once, then answers as usual", async () => {
    const f = fakeFetch((c, n) => (n === 1 ? csv("busy", 503) : rosters(2026).impl(c.url, c.init)));
    expect(await getLatestRosterSeason({ ...opts(f), now: at("2026-12-09T00:00:00Z") })).toEqual({
      ok: true,
      data: 2026,
    });
    expect(f.calls).toHaveLength(2);
    const busy = fakeFetch((_c, n) => (n === 1 ? csv("Not Found", 404) : csv("busy", 429)));
    expect(await getLatestRosterSeason({ ...opts(busy), now: at("2027-01-15T00:00:00Z") })).toEqual({
      ok: false,
      error: expect.stringContaining("HTTP 429"),
    });
    expect(busy.calls).toHaveLength(3);
  });
});

describe("failure: never throws, retries a 429 or 5xx once", () => {
  test("a thrown fetch is { ok: false }, not a throw, and is not retried", async () => {
    const f = fakeFetch(() => {
      throw new Error("socket hang up");
    });
    const r = await getSeasonRoster(2026, opts(f));
    expect(r).toEqual({ ok: false, error: expect.stringContaining("socket hang up") });
    expect(f.calls).toHaveLength(1);
  });

  test.each([500, 502, 503, 429])("HTTP %i then a good answer: one retry, ok", async (status) => {
    const f = fakeFetch((c, n) => (n === 1 ? csv("busy", status) : byUrl(c)));
    const sleep = vi.fn(async () => undefined);
    const r = await getGames({ fetch: f.impl, sleep });
    expect(r.ok).toBe(true);
    expect(f.calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(1_000);
  });

  test("two failures in a row: ok false after exactly two attempts", async () => {
    const f = fakeFetch(() => csv("busy", 503));
    const r = await getTeams(opts(f));
    expect(r).toEqual({ ok: false, error: expect.stringContaining("HTTP 503") });
    expect(f.calls).toHaveLength(2);
  });

  test("a 403, 404 or 400 is not retried", async () => {
    for (const status of [400, 403, 404]) {
      const f = fakeFetch(() => csv("no", status));
      expect((await getTeams(opts(f))).ok).toBe(false);
      expect(f.calls).toHaveLength(1);
    }
  });

  test("a body that fails mid-stream is a failure, not a throw", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`${fixture("roster_2026.csv").split("\n")[0]}\n`));
        controller.error(new Error("connection reset"));
      },
    });
    const r = await getSeasonRoster(2026, opts(fakeFetch(() => new Response(body, { status: 200 }))));
    expect(r).toEqual({ ok: false, error: expect.stringContaining("connection reset") });
  });

  test("the retry delay and the timeout are injectable", async () => {
    const f = fakeFetch((c, n) => (n === 1 ? csv("busy", 500) : byUrl(c)));
    const sleep = vi.fn(async () => undefined);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await getTeams({ fetch: f.impl, sleep, retryDelayMs: 5, timeoutMs: 1234 });
    expect(sleep).toHaveBeenCalledWith(5);
    expect(timeout).toHaveBeenCalledWith(1234);
    timeout.mockRestore();
  });
});

describe("size caps", () => {
  test("the per-file caps follow the plan (D13)", () => {
    expect(MAX_BYTES.roster).toBe(4 * 1024 * 1024);
    expect(MAX_BYTES.games).toBe(6 * 1024 * 1024);
    expect(MAX_BYTES.players).toBe(12 * 1024 * 1024);
  });

  test("a declared content-length over the cap is refused, and the body is dropped unread", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode("a,b\n"));
      },
      cancel() {
        cancelled = true;
      },
    });
    const f = fakeFetch(
      () => new Response(body, { status: 200, headers: { "content-length": String(MAX_BYTES.roster + 1) } }),
    );
    const r = await getSeasonRoster(2026, opts(f));
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/over the size limit/) });
    expect(cancelled).toBe(true);
    expect(f.calls).toHaveLength(1);
  });

  test("a body with no content-length is counted as it streams and cut off past the cap", async () => {
    let pulled = 0;
    const header = new TextEncoder().encode(`${fixture("games.csv").split("\n")[0]}\n`);
    const row = new TextEncoder().encode(`${fixture("games.csv").split("\n")[1]}\n`);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(pulled === 1 ? header : row);
      },
    });
    const r = await getGames(opts(fakeFetch(() => new Response(body, { status: 200 })), { maxBytes: 10 * 1024 }));
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/over the size limit/) });
    expect(pulled).toBeLessThan(60);
  });

  test("a body exactly at the cap is read; one byte over is not", async () => {
    const text = fixture("teams.csv");
    const exact = new TextEncoder().encode(text).byteLength;
    expect((await getTeams(opts(fakeFetch(() => csv(text)), { maxBytes: exact }))).ok).toBe(true);
    expect((await getTeams(opts(fakeFetch(() => csv(text)), { maxBytes: exact - 1 }))).ok).toBe(false);
  });

  test("a multi-byte character split across stream chunks is decoded whole", async () => {
    const text = "season,team,status,full_name,birth_date,gsis_id,espn_id\n2026,NE,ACT,Zoë Ñandú,,00-0012345,\n";
    const bytes = new TextEncoder().encode(text);
    const cut1 = bytes.indexOf(0xc3) + 1;
    const cut2 = bytes.lastIndexOf(0xc3) + 1;
    const parts = [bytes.slice(0, cut1), bytes.slice(cut1, cut2), bytes.slice(cut2)];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    });
    const r = await getSeasonRoster(2026, opts(fakeFetch(() => new Response(body, { status: 200 }))));
    expect(r.ok && r.data.rows[0].fullName).toBe("Zoë Ñandú");
  });

  test("a parse failure stops reading the stream", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new TextEncoder().encode(pulled === 1 ? "season,team\n" : "1,2,3\n"));
      },
    });
    const r = await getSeasonRoster(2026, opts(fakeFetch(() => new Response(body, { status: 200 }))));
    expect(r.ok).toBe(false);
    expect(pulled).toBeLessThan(5);
  });
});
