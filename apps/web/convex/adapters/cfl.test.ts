/**
 * NEO-1033: the cfl.ca adapter, on synthetic answers (invented names, player
 * ids 99 plus six digits, team ids 99 plus four) and an injected `fetch`,
 * `sleep` and clock. Nothing here reaches cfl.ca.
 */
import { describe, expect, test } from "vitest";
import { MAX_PLAYER_NAME_LENGTH } from "../../lib/players/name-limits";
import { CFL_CLUBS } from "../lib/cflSync/clubs";
import {
  CFL_URLS,
  MAX_BYTES,
  MAX_PLAYERS_PER_CLUB,
  MIN_INTERVAL_MS,
  RETRY_WAITS_MS,
  createCflClient,
  type CflOptions,
} from "./cfl";

type Call = { url: string; init: RequestInit | undefined };

const TEAM = "990001";

const player = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  ID: 99000001,
  firstname: "Abe",
  lastname: "QUILL",
  middlenames: "Middle",
  birthdate: "1999-02-03",
  headshot_url: "https://example.invalid/h.png",
  height_ft: 6,
  weight_lbs: 200,
  draft_year: 2020,
  team_id: 990001,
  ...over,
});

const roster = (teamId: number, players: unknown = [player()]): unknown => ({
  team: { ID: 3, team_id: teamId, team_logo: "https://example.invalid/l.png" },
  players,
});

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

/** A clock the fake sleep advances, so pacing is observable without waiting. */
function harness(answer: (call: Call, n: number) => Response | Promise<Response>, extra: CflOptions = {}) {
  const calls: Call[] = [];
  const starts: number[] = [];
  const sleeps: number[] = [];
  let clock = 1_000_000;
  const opts: CflOptions = {
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = { url: String(input), init };
      calls.push(call);
      starts.push(clock);
      return answer(call, calls.length);
    }) as typeof fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    now: () => clock,
    ...extra,
  };
  return { client: createCflClient(opts), calls, starts, sleeps };
}

/** The team id a call asked for. */
const asked = (call: Call): number => Number(new URL(call.url).searchParams.get("team_id"));

describe("request", () => {
  test("asks the club's active players, with a generic User-Agent, no redirects and a timeout", async () => {
    const h = harness(() => json(roster(990001)));
    await h.client.getRoster(TEAM);
    expect(h.calls[0].url).toBe(
      "https://cfl.ca/api/v1/content/data/players?limit=10000&team_id=990001&active_only=true",
    );
    expect(CFL_URLS.roster(TEAM)).toBe(h.calls[0].url);
    const headers = h.calls[0].init?.headers as Record<string, string>;
    expect(headers["User-Agent"]).toBe("NeonBinder/1.0 (https://neonbinder.io)");
    expect(h.calls[0].init?.redirect).toBe("error");
    expect(h.calls[0].init?.signal).toBeInstanceOf(AbortSignal);
  });

  test("a value that is not a team id never reaches the host", async () => {
    const h = harness(() => json(roster(990001)));
    for (const bad of ["", "0", "07", "7&active_only=false", "../x", "9900011"]) {
      expect((await h.client.getRoster(bad)).ok).toBe(false);
    }
    expect(h.calls).toHaveLength(0);
  });
});

describe("a good answer", () => {
  test("keeps the id as text, the name and the birth date, and nothing else", async () => {
    const h = harness(() => json(roster(990001)));
    expect(await h.client.getRoster(TEAM)).toEqual({
      ok: true,
      data: {
        players: [{ cflPlayerId: "99000001", fullName: "Abe Quill", birthDate: "1999-02-03" }],
        overLongIds: [],
      },
    });
  });

  test("an id written as text is the same id", async () => {
    const h = harness(() => json(roster(990001, [player({ ID: "99000002" })])));
    const r = await h.client.getRoster(TEAM);
    expect(r.ok && r.data.players[0].cflPlayerId).toBe("99000002");
  });

  test.each([null, undefined, "", "1999-2-3", "1999-02-30", "02/03/1999", "1999-02-03T00:00:00Z", 19990203])(
    "a birth date of %s is left out, and the player is kept",
    async (birthdate) => {
      const h = harness(() => json(roster(990001, [player({ birthdate })])));
      expect(await h.client.getRoster(TEAM)).toEqual({
        ok: true,
        data: { players: [{ cflPlayerId: "99000001", fullName: "Abe Quill" }], overLongIds: [] },
      });
    },
  );
});

describe("a name over NB's player name limit", () => {
  /** A surname making `Abe <surname>` exactly `length` long. */
  const surname = (length: number): string => `Q${"u".repeat(length - "Abe Q".length)}`;

  test("drops that row only and reports its id; the club does not fail", async () => {
    const rows = [
      player(),
      player({ ID: 99000002, lastname: surname(MAX_PLAYER_NAME_LENGTH + 1) }),
      player({ ID: 99000003, lastname: surname(MAX_PLAYER_NAME_LENGTH) }),
    ];
    const h = harness(() => json(roster(990001, rows)));
    const r = await h.client.getRoster(TEAM);
    expect(r.ok && r.data.players.map((p) => p.cflPlayerId)).toEqual(["99000001", "99000003"]);
    expect(r.ok && r.data.overLongIds).toEqual(["99000002"]);
  });

  test("does not fail the club even when it was the only row", async () => {
    const rows = [player({ lastname: surname(MAX_PLAYER_NAME_LENGTH + 1) })];
    const h = harness(() => json(roster(990001, rows)));
    expect(await h.client.getRoster(TEAM)).toEqual({
      ok: true,
      data: { players: [], overLongIds: ["99000001"] },
    });
  });

  test("its id is reported once however often the feed repeats it", async () => {
    const long = player({ lastname: surname(MAX_PLAYER_NAME_LENGTH + 1) });
    const h = harness(() => json(roster(990001, [long, long, player()])));
    expect(await h.client.getRoster(TEAM)).toEqual({
      ok: true,
      data: { players: [], overLongIds: ["99000001"] },
    });
  });

  test("still fails the club when the same row has no valid id", async () => {
    const rows = [player({ ID: 0, lastname: surname(MAX_PLAYER_NAME_LENGTH + 1) })];
    const h = harness(() => json(roster(990001, rows)));
    expect((await h.client.getRoster(TEAM)).ok).toBe(false);
  });
});

/** `count` rows with distinct ids from 99000001. */
const squad = (count: number): Record<string, unknown>[] =>
  Array.from({ length: count }, (_, i) => player({ ID: 99000001 + i }));

describe("a repeated player id", () => {
  test.each([
    ["near the start", 1],
    ["past row 25", 40],
  ])("%s keeps the first row and drops the repeat", async (_where, at) => {
    const rows = squad(50);
    rows.splice(at, 0, player({ lastname: "FERRENT", birthdate: "2000-01-01" }));
    const h = harness(() => json(roster(990001, rows)));
    const r = await h.client.getRoster(TEAM);
    expect(r.ok && r.data.players).toHaveLength(50);
    expect(r.ok && r.data.players.filter((p) => p.cflPlayerId === "99000001")).toEqual([
      { cflPlayerId: "99000001", fullName: "Abe Quill", birthDate: "1999-02-03" },
    ]);
  });

  test("is skipped before its name is read, so a nameless repeat does not fail the club", async () => {
    const h = harness(() => json(roster(990001, [player(), player({ firstname: undefined, lastname: null })])));
    const r = await h.client.getRoster(TEAM);
    expect(r.ok && r.data.players).toHaveLength(1);
  });

  test("is the same id whether written as a number or as text", async () => {
    const h = harness(() => json(roster(990001, [player(), player({ ID: "99000001" })])));
    const r = await h.client.getRoster(TEAM);
    expect(r.ok && r.data.players).toHaveLength(1);
  });
});

describe("the player cap", () => {
  test("a club at the cap is read", async () => {
    expect(MAX_PLAYERS_PER_CLUB).toBe(250);
    const h = harness(() => json(roster(990001, squad(MAX_PLAYERS_PER_CLUB))));
    const r = await h.client.getRoster(TEAM);
    expect(r.ok && r.data.players).toHaveLength(MAX_PLAYERS_PER_CLUB);
  });

  test("one row over it fails the club", async () => {
    const h = harness(() => json(roster(990001, squad(MAX_PLAYERS_PER_CLUB + 1))));
    expect(await h.client.getRoster(TEAM)).toEqual({
      ok: false,
      error: "cfl.ca response was not usable (roster 990001): players is over the size limit",
    });
  });
});

describe("a club fails whole", () => {
  const failure = async (body: unknown, status = 200): Promise<string> => {
    const h = harness(() => json(body, status));
    const r = await h.client.getRoster(TEAM);
    expect(r.ok).toBe(false);
    return r.ok ? "" : r.error;
  };
  const good = player();

  test("an error status, reported with it", async () => {
    const h = harness(() => json({ message: "no", statusCode: 404 }, 404));
    expect(await h.client.getRoster(TEAM)).toEqual({
      ok: false,
      error: "cfl.ca request failed (roster 990001): HTTP 404",
      status: 404,
    });
    expect(h.calls).toHaveLength(1);
  });

  test("an error body on a 200, without the feed's own words", async () => {
    const error = await failure({ message: "Secret words", error: "Internal Server Error", statusCode: 500 });
    expect(error).toContain("the body was an error (statusCode 500)");
    expect(error).not.toContain("Secret");
    expect(await failure({ ...(roster(990001) as object), error: "partial" })).toContain("the body was an error");
  });

  test("a body that is not JSON or not the expected shape", async () => {
    expect(await failure("<html>maintenance</html>")).toContain("not JSON");
    expect(await failure([])).toContain("not an object");
    expect(await failure({ players: [good] })).toContain("not for this team");
    expect(await failure(roster(990001, null))).toContain("players is not a list");
  });

  test("another team's answer, even when the feed's row number matches", async () => {
    expect(await failure(roster(990002))).toContain("not for this team");
    expect(await failure({ team: { ID: 990001 }, players: [good] })).toContain("not for this team");
  });

  test("no players", async () => {
    expect(await failure(roster(990001, []))).toContain("players is empty");
  });

  test.each([
    ["no id", { ID: undefined }],
    ["a zero id", { ID: 0 }],
    ["a negative id", { ID: -1000 }],
    ["a fractional id", { ID: 99000001.5 }],
    ["a text id that is not digits", { ID: "abc" }],
    ["an over-long id", { ID: 990000011 }],
  ])("one row with %s", async (_what, over) => {
    expect(await failure(roster(990001, [good, player(over)]))).toContain("row 2 of 2 has no valid player id");
  });

  test.each([
    ["no first name", { firstname: undefined }],
    ["an empty last name", { lastname: " " }],
    ["a last name that is not text", { lastname: 12 }],
  ])("one row with %s", async (_what, over) => {
    expect(await failure(roster(990001, [good, player({ ID: 99000002, ...over })]))).toContain("row 2 of 2 has no valid name");
  });

  test("a row that is not an object", async () => {
    expect(await failure(roster(990001, [good, null]))).toContain("row 2 of 2 is not an object");
  });

  test("an over-size body, declared or streamed", async () => {
    const declared = harness(() => json(roster(990001), 200, { "content-length": String(MAX_BYTES + 1) }));
    expect((await declared.client.getRoster(TEAM)).ok).toBe(false);
    const streamed = harness(() => json(roster(990001)), { maxBytes: 50 });
    const r = await streamed.client.getRoster(TEAM);
    expect(r.ok === false && r.error).toContain("size limit");
  });

  test("a thrown fetch (a timeout or a refused redirect) is not retried", async () => {
    const h = harness(() => {
      throw new TypeError("redirect mode is set to error");
    });
    const r = await h.client.getRoster(TEAM);
    expect(r.ok === false && r.error).toContain("redirect mode is set to error");
    expect(h.calls).toHaveLength(1);
  });
});

describe("pacing and retries", () => {
  test("requests start at least 2 s apart, in the order asked, and the first does not wait", async () => {
    const h = harness((call) => json(roster(asked(call))));
    await Promise.all(["990001", "990002", "990003"].map((id) => h.client.getRoster(id)));
    expect(h.calls.map(asked)).toEqual([990001, 990002, 990003]);
    expect(MIN_INTERVAL_MS).toBe(2000);
    expect(h.starts[1] - h.starts[0]).toBeGreaterThanOrEqual(MIN_INTERVAL_MS);
    expect(h.starts[2] - h.starts[1]).toBeGreaterThanOrEqual(MIN_INTERVAL_MS);
    expect(h.sleeps).toHaveLength(2);
  });

  test("a 429 is retried after the backoff, and the retry is paced too", async () => {
    const h = harness((_c, n) => (n === 1 ? json({}, 429) : json(roster(990001))));
    expect((await h.client.getRoster(TEAM)).ok).toBe(true);
    expect(h.calls).toHaveLength(2);
    expect(h.sleeps[0]).toBe(RETRY_WAITS_MS[0]);
  });

  test("a persistent 5xx stops after two retries, with growing waits", async () => {
    const h = harness(() => json({ statusCode: 500 }, 500));
    expect(await h.client.getRoster(TEAM)).toMatchObject({ ok: false, status: 500 });
    expect(h.calls).toHaveLength(3);
    expect(h.sleeps.filter((s) => s >= RETRY_WAITS_MS[0])).toEqual([...RETRY_WAITS_MS]);
  });

  test("Retry-After is honoured, and one over a minute stops instead of waiting", async () => {
    const short = harness((_c, n) => (n === 1 ? json({}, 429, { "retry-after": "7" }) : json(roster(990001))));
    await short.client.getRoster(TEAM);
    expect(short.sleeps[0]).toBe(7000);
    const long = harness(() => json({}, 429, { "retry-after": "3600" }));
    expect(await long.client.getRoster(TEAM)).toMatchObject({ ok: false, status: 429 });
    expect(long.calls).toHaveLength(1);
  });
});

describe("several clubs through one client", () => {
  test("one club failing does not stop the others, and the calls stay paced", async () => {
    const h = harness((call) => (asked(call) === 990002 ? json({}, 404) : json(roster(asked(call)))));
    const results = [];
    for (const id of ["990001", "990002", "990003"]) results.push(await h.client.getRoster(id));
    expect(results.map((r) => r.ok)).toEqual([true, false, true]);
    expect(results[1]).toEqual({ ok: false, error: "cfl.ca request failed (roster 990002): HTTP 404", status: 404 });
    expect(h.starts[1] - h.starts[0]).toBeGreaterThanOrEqual(MIN_INTERVAL_MS);
    expect(h.starts[2] - h.starts[1]).toBeGreaterThanOrEqual(MIN_INTERVAL_MS);
  });

  test("a bad row fails its own club only, with no status", async () => {
    const h = harness((call) =>
      json(roster(asked(call), asked(call) === 990001 ? [player({ ID: null })] : [player()])),
    );
    const bad = await h.client.getRoster("990001");
    expect(bad.ok).toBe(false);
    expect(bad).not.toHaveProperty("status");
    expect((await h.client.getRoster("990002")).ok).toBe(true);
  });

  test("each of the nine club ids is asked for", async () => {
    const h = harness((call) => json(roster(asked(call))));
    for (const club of CFL_CLUBS) expect((await h.client.getRoster(club.teamId)).ok).toBe(true);
    expect(h.calls.map(asked)).toEqual([1, 6, 7, 8, 11, 13, 17, 19, 20]);
  });
});
