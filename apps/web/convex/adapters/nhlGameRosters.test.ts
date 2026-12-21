/**
 * NEO-907 (H1): the NHL game-rosters adapter, against the synthetic fixture
 * (`__fixtures__/nhl-game-rosters-2027.csv`) and an injected `fetch`. Nothing
 * here reaches GitHub: the global `fetch` is replaced by a spy that fails the
 * test if it is ever called.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  MAX_BYTES,
  NHL_GAME_ROSTER_URL,
  getNhlSeasonPlayers,
  labelSeason,
  newestRosterLabel,
  seasonLabel,
  type NhlGameRosterOptions,
} from "./nhlGameRosters";

const fixture = (name: string): string =>
  fs.readFileSync(path.join(__dirname, "__fixtures__", name), "utf8");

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

const opts = (f: { impl: typeof fetch }, extra: NhlGameRosterOptions = {}): NhlGameRosterOptions => ({
  fetch: f.impl,
  sleep: async () => undefined,
  ...extra,
});
const serving = () => fakeFetch(() => csv(fixture("nhl-game-rosters-2027.csv")));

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

describe("labels: the file is the season's ending year, NB's season is the start year", () => {
  test("season 2026 is label 2027 and back", () => {
    expect(seasonLabel(2026)).toBe(2027);
    expect(labelSeason(2027)).toBe(2026);
    expect(NHL_GAME_ROSTER_URL(seasonLabel(2026))).toBe(
      "https://github.com/sportsdataverse/sportsdataverse-data/releases/download/nhl_game_rosters/game_rosters_2027.csv",
    );
  });

  test("the file read for season 2026 is the 2027 file, with a timeout signal and a generic User-Agent", async () => {
    const f = serving();
    await getNhlSeasonPlayers(2026, opts(f));
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toBe(NHL_GAME_ROSTER_URL(2027));
    const headers = f.calls[0].init?.headers as Record<string, string>;
    expect(headers["User-Agent"]).toBe("NeonBinder/1.0 (https://neonbinder.io)");
    expect(headers["User-Agent"]).not.toContain("@");
    expect(f.calls[0].init?.signal).toBeInstanceOf(AbortSignal);
    expect(realFetch).not.toHaveBeenCalled();
  });

  test("a season that is not a year makes no call", async () => {
    const f = serving();
    for (const bad of [Number.NaN, 2026.5, 1899, 10_000]) {
      expect((await getNhlSeasonPlayers(bad, opts(f))).ok).toBe(false);
    }
    expect(f.calls).toHaveLength(0);
  });
});

describe("getNhlSeasonPlayers: one entry per player, team and season", () => {
  test("distinct pairs in first-seen order, each with its latest game date", async () => {
    const r = await getNhlSeasonPlayers(2026, opts(serving()));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.rows).toEqual([
      {
        nhlPlayerId: "8999001",
        fullName: "Brannock Veldt",
        firstName: "Brannock",
        lastName: "Veldt",
        nhlTeamId: "91",
        teamAbbrev: "PAA",
        season: 2026,
        // Seen on 09-29, then 10-12, then 10-05: the latest wins, not the last row.
        lastGameDate: "2026-10-12",
      },
      {
        nhlPlayerId: "8999002",
        fullName: "Corvin Tamsey",
        firstName: "Corvin",
        lastName: "Tamsey",
        nhlTeamId: "92",
        teamAbbrev: "PAB",
        season: 2026,
        lastGameDate: "2026-09-29",
      },
      // The same player with another team is his own entry (a trade).
      {
        nhlPlayerId: "8999001",
        fullName: "Brannock Veldt",
        firstName: "Brannock",
        lastName: "Veldt",
        nhlTeamId: "92",
        teamAbbrev: "PAB",
        season: 2026,
        lastGameDate: "2026-11-05",
      },
      {
        nhlPlayerId: "8999003",
        fullName: "Odalys Frenn",
        firstName: "Odalys",
        lastName: "Frenn",
        nhlTeamId: "91",
        teamAbbrev: "PAA",
        season: 2026,
        lastGameDate: null,
      },
      {
        nhlPlayerId: "8999004",
        fullName: "Pell Marrowby",
        firstName: null,
        lastName: null,
        nhlTeamId: "92",
        teamAbbrev: "PAB",
        season: 2026,
        lastGameDate: "2027-04-20",
      },
      {
        nhlPlayerId: "8999009",
        fullName: "Unreal Date",
        firstName: "Unreal",
        lastName: "Date",
        nhlTeamId: "91",
        teamAbbrev: "PAA",
        season: 2026,
        lastGameDate: null,
      },
    ]);
  });

  test("repeats are counted apart from skipped rows", async () => {
    const r = await getNhlSeasonPlayers(2026, opts(serving()));
    if (!r.ok) throw new Error(r.error);
    // Brannock's second and third games for the first team.
    expect(r.data.repeats).toBe(2);
    // A short id, no id, team id 0, a lower-case abbreviation, last season's row, a blank name.
    expect(r.data.skipped).toBe(6);
  });

  test("a preseason or all-star game never makes a player: its rows are skipped and counted", async () => {
    const lines = fixture("nhl-game-rosters-2027.csv").split("\n");
    const row = (id: string, game: string, date: string) =>
      `${id},Pre Season,Pre,Season,PAA,91,C,11,${game},20262027,${date},L`;
    const extra = [
      row("8999777", "2026010003", "2026-09-25"), // only ever a preseason game: no stint
      row("8999001", "2026010004", "2026-12-30"), // a real player's later preseason date must not move his last game
      row("8999778", "2026040001", "2027-02-01"), // all-star
      row("8999779", "preseason", "2026-10-01"), // not a game id
    ];
    const withExtra = [...lines.filter((l) => l !== ""), ...extra].join("\n") + "\n";
    const base = await getNhlSeasonPlayers(2026, opts(serving()));
    const r = await getNhlSeasonPlayers(2026, opts(fakeFetch(() => csv(withExtra))));
    if (!base.ok || !r.ok) throw new Error("the read failed");
    expect(r.data.rows.map((x) => x.nhlPlayerId)).not.toContain("8999777");
    expect(r.data.rows.map((x) => x.nhlPlayerId)).not.toContain("8999778");
    expect(r.data.rows.map((x) => x.nhlPlayerId)).not.toContain("8999779");
    expect(r.data.rows).toEqual(base.data.rows);
    expect(r.data.skipped).toBe(base.data.skipped + extra.length);
  });

  test("a name is cleansed, and the first name it was seen under is kept", async () => {
    const r = await getNhlSeasonPlayers(2026, opts(serving()));
    if (!r.ok) throw new Error(r.error);
    // The first row writes "Brannock  Veldt" with two spaces.
    expect(r.data.rows[0].fullName).toBe("Brannock Veldt");
  });

  test("a game of any type is read as it comes: a playoff-only player is listed", async () => {
    const r = await getNhlSeasonPlayers(2026, opts(serving()));
    if (!r.ok) throw new Error(r.error);
    expect(r.data.rows.map((x) => x.nhlPlayerId)).toContain("8999004");
  });

  test("a row carries nothing beyond the facts: no position, number or hand", async () => {
    const r = await getNhlSeasonPlayers(2026, opts(serving()));
    if (!r.ok) throw new Error(r.error);
    for (const row of r.data.rows) {
      expect(Object.keys(row).sort()).toEqual(
        ["firstName", "fullName", "lastGameDate", "lastName", "nhlPlayerId", "nhlTeamId", "season", "teamAbbrev"].sort(),
      );
    }
  });

  test("a rerun of the same body is the same answer", async () => {
    const a = await getNhlSeasonPlayers(2026, opts(serving()));
    const b = await getNhlSeasonPlayers(2026, opts(serving()));
    expect(a).toEqual(b);
  });
});

describe("failures are results, never throws", () => {
  const failing = async (f: { impl: typeof fetch }, extra: NhlGameRosterOptions = {}) =>
    getNhlSeasonPlayers(2026, opts(f, extra));

  test("a missing file (404) is a failed read, not an empty season, and is not retried", async () => {
    const f = fakeFetch(() => csv("Not Found", 404));
    const r = await failing(f);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("HTTP 404");
    expect(f.calls).toHaveLength(1);
  });

  test("a 503 is retried once and then read", async () => {
    const f = fakeFetch((_c, n) => (n === 1 ? csv("busy", 503) : csv(fixture("nhl-game-rosters-2027.csv"))));
    const r = await failing(f);
    expect(r.ok).toBe(true);
    expect(f.calls).toHaveLength(2);
  });

  test("a second 503 fails", async () => {
    const f = fakeFetch(() => csv("busy", 503));
    expect((await failing(f)).ok).toBe(false);
    expect(f.calls).toHaveLength(2);
  });

  test("a thrown fetch is a failed read", async () => {
    const f = fakeFetch(() => {
      throw new Error("socket closed");
    });
    const r = await failing(f);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("socket closed");
  });

  test("a body over the size limit is refused, by its declared length and by its bytes", async () => {
    expect(MAX_BYTES).toBe(8 * 1024 * 1024);
    const declared = fakeFetch(
      () => new Response("x", { status: 200, headers: { "content-length": String(MAX_BYTES + 1) } }),
    );
    const a = await failing(declared);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.error).toContain("over the size limit");
    const b = await failing(serving(), { maxBytes: 100 });
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.error).toContain("over the size limit");
  });

  test("a missing column fails the whole file", async () => {
    const body = fixture("nhl-game-rosters-2027.csv").replace("game_date", "played_on");
    const r = await failing(fakeFetch(() => csv(body)));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("was not the expected shape");
  });

  test("a ragged row fails the whole file", async () => {
    const r = await failing(fakeFetch(() => csv(`${fixture("nhl-game-rosters-2027.csv")}8999010,Short Row\n`)));
    expect(r.ok).toBe(false);
  });

  test("an HTML error page served as 200 fails, it is not an empty season", async () => {
    const r = await failing(fakeFetch(() => csv("<html><body>Bad gateway</body></html>")));
    expect(r.ok).toBe(false);
  });

  test("a file with only a header is a valid empty season", async () => {
    const header = fixture("nhl-game-rosters-2027.csv").split("\n")[0];
    const r = await failing(fakeFetch(() => csv(`${header}\n`)));
    expect(r).toEqual({ ok: true, data: { rows: [], skipped: 0, repeats: 0 } });
  });

  test("the file may follow GitHub's redirect to its storage host", async () => {
    const away = () => {
      const response = csv(fixture("nhl-game-rosters-2027.csv"));
      Object.defineProperty(response, "url", { value: "https://objects.example.invalid/file" });
      return response;
    };
    expect((await failing(fakeFetch(away))).ok).toBe(true);
  });
});

describe("newestRosterLabel: a missing file is a failed read, never a quiet nothing", () => {
  const head = (found: number[]) =>
    vi.fn(async (input: RequestInfo | URL) => {
      const label = Number(/game_rosters_(\d+)\.csv$/.exec(String(input))?.[1]);
      return found.includes(label) ? new Response("", { status: 200 }) : new Response("nope", { status: 404 });
    });

  test("all three candidate years answering 404 is an error", async () => {
    const fake = head([]);
    vi.stubGlobal("fetch", fake);
    const r = await newestRosterLabel(Date.UTC(2026, 11, 14));
    expect(r).toEqual({ ok: false, error: "No NHL roster file for any candidate year" });
    expect(fake).toHaveBeenCalledTimes(3);
  });

  test("in the weeks before a new season's file exists, last season's file is still found", async () => {
    vi.stubGlobal("fetch", head([2027]));
    expect(await newestRosterLabel(Date.UTC(2027, 8, 15))).toEqual({ ok: true, label: 2027 });
  });
});
