/**
 * NEO-827: the npb.jp adapter, on synthetic pages (invented names and ids) and
 * an injected `fetch`, `sleep` and clock. Nothing here reaches npb.jp.
 */
import { describe, expect, test } from "vitest";
import { MAX_BYTES, MIN_INTERVAL_MS, NPB_URLS, RETRY_WAITS_MS, createNpbClient, type NpbOptions } from "./npb";

type Call = { url: string; init: RequestInit | undefined };

const html = (body: string, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { "content-type": "text/html", ...headers } });

const listBody = `<section id="pl_result_list"><a href="/bis/players/11111111.html" class="player_unit_1 ">x</a></section>`;
const enBody = `<li id="pc_v_name">Yamakawa, Taro</li><table><tr><th>Born</th><td>May 5, 1990</td></tr></table>`;

/** A clock the fake sleep advances, so pacing is observable without waiting. */
function harness(answer: (call: Call, n: number) => Response | Promise<Response>, extra: NpbOptions = {}) {
  const calls: Call[] = [];
  const starts: number[] = [];
  const sleeps: number[] = [];
  let clock = 1_000_000;
  const opts: NpbOptions = {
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
  return { client: createNpbClient(opts), calls, starts, sleeps };
}

describe("urls and ids", () => {
  test("each read asks the right page", async () => {
    const h = harness(() => html(listBody));
    await h.client.getYearTeamList(1950, "1950001");
    expect(h.calls[0].url).toBe("https://npb.jp/bis/players/search/yearly/1950/1950001/");
    expect(NPB_URLS.playerJa("01234567")).toBe("https://npb.jp/bis/players/01234567.html");
    expect(NPB_URLS.playerEn("01234567")).toBe("https://npb.jp/bis/eng/players/01234567.html");
    expect(NPB_URLS.roster("g")).toBe("https://npb.jp/bis/eng/teams/rst_g.html");
    expect(NPB_URLS.allIndex).toBe("https://npb.jp/bis/players/all/");
  });

  test("a value that is not an npb.jp id never reaches the host", async () => {
    const h = harness(() => html(listBody));
    expect((await h.client.getPlayerJa("1234")).ok).toBe(false);
    expect((await h.client.getPlayerEn("../etc/passwd")).ok).toBe(false);
    expect((await h.client.getYearTeamList(1950, "12")).ok).toBe(false);
    expect((await h.client.getYearTeamList(1066, "1950001")).ok).toBe(false);
    expect((await h.client.getRoster("../x")).ok).toBe(false);
    expect(h.calls).toHaveLength(0);
  });

  test("a request carries a generic User-Agent and a timeout signal", async () => {
    const h = harness(() => html(listBody));
    await h.client.getYearTeamList(1950, "1950001");
    const headers = h.calls[0].init?.headers as Record<string, string>;
    expect(headers["User-Agent"]).toBe("NeonBinder/1.0 (https://neonbinder.io)");
    expect(h.calls[0].init?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("answers", () => {
  test("a page is parsed", async () => {
    const h = harness(() => html(listBody));
    expect(await h.client.getYearTeamList(1950, "1950001")).toEqual({ ok: true, data: ["11111111"] });
  });

  test("a page of the wrong shape is a failure, not an empty answer", async () => {
    const h = harness(() => html("<html>maintenance</html>"));
    const r = await h.client.getYearTeamList(1950, "1950001");
    expect(r).toMatchObject({ ok: false });
    expect(r.ok === false && r.error).toContain("not the expected shape");
  });

  test("a 404 reports its status; it is not retried", async () => {
    const h = harness(() => html("nope", 404));
    const r = await h.client.getPlayerEn("11111111");
    expect(r).toEqual({ ok: false, error: "npb.jp request failed (player 11111111 en): HTTP 404", status: 404 });
    expect(h.calls).toHaveLength(1);
  });

  test("a request never follows a redirect, so a redirect off npb.jp is a failed read", async () => {
    // A real fetch with redirect: "error" throws on a redirect; the stand-in does the same.
    const h = harness(({ init }) => {
      if (init?.redirect === "error") throw new TypeError("redirect mode is set to error");
      return html(listBody);
    });
    const r = await h.client.getYearTeamList(1950, "1950001");
    expect(h.calls[0].init?.redirect).toBe("error");
    expect(r.ok === false && r.error).toContain("redirect mode is set to error");
    expect(h.calls).toHaveLength(1);
  });

  test("a thrown fetch is a failure and is not retried", async () => {
    const h = harness(() => {
      throw new Error("socket hang up");
    });
    const r = await h.client.getPlayerEn("11111111");
    expect(r.ok).toBe(false);
    expect(h.calls).toHaveLength(1);
  });

  test("an over-size body is refused, declared or streamed", async () => {
    const declared = harness(() => html("x", 200, { "content-length": String(MAX_BYTES + 1) }));
    expect((await declared.client.getAllIndex()).ok).toBe(false);
    const streamed = harness(() => html("x".repeat(100)), { maxBytes: 50 });
    const r = await streamed.client.getAllIndex();
    expect(r.ok === false && r.error).toContain("size limit");
  });
});

describe("pacing and retries", () => {
  test("requests start at least 2 s apart, in the order asked, even when asked together", async () => {
    const h = harness(() => html(enBody));
    await Promise.all([h.client.getPlayerEn("11111111"), h.client.getPlayerEn("22222222"), h.client.getPlayerEn("33333333")]);
    expect(h.calls.map((c) => c.url.slice(-13))).toEqual(["11111111.html", "22222222.html", "33333333.html"]);
    expect(h.starts[1] - h.starts[0]).toBeGreaterThanOrEqual(MIN_INTERVAL_MS);
    expect(h.starts[2] - h.starts[1]).toBeGreaterThanOrEqual(MIN_INTERVAL_MS);
  });

  test("the first request does not wait", async () => {
    const h = harness(() => html(enBody));
    await h.client.getPlayerEn("11111111");
    expect(h.sleeps).toEqual([]);
  });

  test("a 429 is retried after the backoff, and the retry is paced too", async () => {
    const h = harness((_c, n) => (n === 1 ? html("slow down", 429) : html(enBody)));
    const r = await h.client.getPlayerEn("11111111");
    expect(r.ok).toBe(true);
    expect(h.calls).toHaveLength(2);
    expect(h.sleeps[0]).toBe(RETRY_WAITS_MS[0]);
    expect(h.starts[1] - h.starts[0]).toBeGreaterThanOrEqual(RETRY_WAITS_MS[0]);
  });

  test("a persistent 5xx stops after two retries, with growing waits", async () => {
    const h = harness(() => html("down", 503));
    const r = await h.client.getPlayerEn("11111111");
    expect(r).toMatchObject({ ok: false, status: 503 });
    expect(h.calls).toHaveLength(3);
    expect(h.sleeps.filter((s) => s >= RETRY_WAITS_MS[0])).toEqual([...RETRY_WAITS_MS]);
  });

  test("Retry-After is honoured, and one over a minute stops instead of waiting", async () => {
    const short = harness((_c, n) => (n === 1 ? html("x", 429, { "retry-after": "7" }) : html(enBody)));
    await short.client.getPlayerEn("11111111");
    expect(short.sleeps[0]).toBe(7000);
    const long = harness(() => html("x", 429, { "retry-after": "3600" }));
    expect(await long.client.getPlayerEn("11111111")).toMatchObject({ ok: false, status: 429 });
    expect(long.calls).toHaveLength(1);
  });

  test("a failed call does not stop the next one in the queue", async () => {
    const h = harness((_c, n) => (n === 1 ? html("gone", 404) : html(enBody)));
    const [a, b] = await Promise.all([h.client.getPlayerEn("11111111"), h.client.getPlayerEn("22222222")]);
    expect(a.ok).toBe(false);
    expect(b.ok).toBe(true);
  });
});
