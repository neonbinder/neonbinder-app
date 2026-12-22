/**
 * NEO-936: a BSC checklist request that answers with a server error is sent
 * ONE more time, and the second answer stands. Nothing else is retried: no
 * timeout, network throw, 4xx, 429 or refusal by our own call gate. With the
 * 401 re-auth in either order, one request is sent at most three times.
 *
 * `fetch` is stubbed, so the adapter's own request path runs. Lives at the
 * convex/ root for the import.meta.glob reason in `sportlots.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { BSC_BREAKER_HEADER } from "./lib/bscHttp";
import { BSC_PROBE_DEADLINE_MS } from "./lib/baseMatchProbe";
import { bscGateWindowRow } from "../lib/testing/bsc-gate-stub";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo936",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo936",
  name: "Admin",
  role: "admin",
};

const STALE = "STALE-TOKEN";
const FRESH = "FRESH-TOKEN";

const st = vi.hoisted(() => ({
  token: "STALE-TOKEN",
  authCalls: 0,
}));

vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  const getSiteToken = internalAction({
    args: { site: v.string() },
    returns: v.any(),
    handler: async () => ({ token: st.token }),
  });
  return {
    ...actual,
    getSiteToken,
    siteTokenForCurrentUser: (ctx: unknown, site: string) =>
      (getSiteToken as unknown as { _handler: (c: unknown, a: { site: string }) => unknown })._handler(ctx, { site }),
    authenticateBsc: internalAction({
      args: { userId: v.optional(v.string()), tokenRefused: v.optional(v.boolean()) },
      returns: v.any(),
      handler: async () => {
        st.authCalls += 1;
        st.token = "FRESH-TOKEN";
        return { success: true };
      },
    }),
  };
});

// Warm the mocked module once (see `fetchBscChecklist.fanOut.test.ts`).
await import("./credentials");

/** Milliseconds a stub has moved `Date.now` forward. */
const clock = { skew: 0 };

beforeEach(() => {
  st.token = STALE;
  st.authCalls = 0;
  clock.skew = 0;
  const realNow = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(() => realNow() + clock.skew);
  for (const m of ["log", "warn", "error", "info"] as const) {
    vi.spyOn(console, m).mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type T = ReturnType<typeof convexTest>;

const SCOPE = {
  sport: ["baseball"],
  year: ["2024"],
  setName: ["bowman"],
  variant: ["insert"],
  variantName: ["anime"],
};

type Sent = { token: string; body: string; at: number };
type Step = number | "ok" | "timeout" | "network" | (() => Response);

/** Each checklist request takes the next step; one past the list fails the test. */
function stubSteps(steps: Step[]): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal("fetch", (async (_url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    sent.push({
      token: (headers.authorization ?? "").replace(/^Bearer /, ""),
      body: String(init.body),
      at: Date.now(),
    });
    const step = steps.shift();
    if (step === undefined) throw new Error("unexpected request");
    if (step === "timeout") {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }
    if (step === "network") throw new TypeError("fetch failed");
    if (typeof step === "function") return step();
    if (step === "ok") {
      return new Response(
        JSON.stringify([{ id: `r-${sent.length}`, cardNo: "1", players: "Ada Base" }]),
        { status: 200 },
      );
    }
    return new Response("boom", { status: step });
  }) as unknown as typeof fetch);
  return sent;
}

/** The clock stands still but for timers: each fires at once and moves it by exactly its own delay. */
function onlyTimersMoveTheClock() {
  const start = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => start + clock.skew);
  const realSetTimeout = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) =>
    realSetTimeout(() => {
      clock.skew += ms;
      run();
    }, 0)) as unknown as typeof setTimeout);
}

const fetchChecklist = (t: T, facetFilters: Record<string, string[]> = SCOPE) =>
  t.withIdentity(ADMIN).action(api.adapters.buysportscards.fetchBscChecklist, {
    parentFilters: {},
    facetFilters,
  });

const failedWith = (status: number, extra: Record<string, unknown> = {}) => ({
  success: false,
  cards: [],
  message: expect.stringContaining(`BSC API error: ${status}`),
  failure: {
    kind: "http_error",
    httpStatus: status,
    timedOut: false,
    requests: 1,
    requestsOk: 0,
    ...extra,
  },
});

describe("a server error is sent once more", () => {
  test.each([500, 502, 503, 504])("%i then 200: success, the same request twice, 500 ms or more apart", async (status) => {
    onlyTimersMoveTheClock();
    const t = convexTest(schema, modules);
    const sent = stubSteps([status, "ok"]);

    const out = await fetchChecklist(t);

    expect(out.success).toBe(true);
    expect(out.cards).toHaveLength(1);
    expect(sent).toHaveLength(2);
    const [first, second] = sent;
    expect(second).toEqual({ ...first, at: second.at });
    expect(second.at - first.at).toBeGreaterThanOrEqual(500);
    expect(st.authCalls).toBe(0);
  });

  test("500 then 500: today's failure, two sends and no third", async () => {
    const t = convexTest(schema, modules);
    const sent = stubSteps([500, 500]);

    const out = await fetchChecklist(t);

    expect(out).toMatchObject(failedWith(500));
    expect(out.failure).not.toHaveProperty("reauthAttempted");
    expect(sent).toHaveLength(2);
  });

  test("the second answer stands, whatever it is: 500 then 404 fails with the 404", async () => {
    const t = convexTest(schema, modules);
    const sent = stubSteps([500, 404]);

    expect(await fetchChecklist(t)).toMatchObject(failedWith(404));
    expect(sent).toHaveLength(2);
  });

  test("500 then a timeout: the timeout is the failure, and no third send", async () => {
    const t = convexTest(schema, modules);
    const sent = stubSteps([500, "timeout"]);

    const out = await fetchChecklist(t);

    expect(out.failure).toMatchObject({ kind: "timeout", timedOut: true, timeoutMs: 30_000 });
    expect(out.failure).not.toHaveProperty("reauthAttempted");
    expect(out.message).toContain("BSC API request timed out after 30s");
    expect(sent).toHaveLength(2);
  });

  test("each request of a fan-out has its own one retry", async () => {
    const t = convexTest(schema, modules);
    const sent = stubSteps([500, "ok", 500, "ok"]);

    const out = await fetchChecklist(t, { ...SCOPE, variantName: ["anime", "chrome"] });

    expect(out.success).toBe(true);
    expect(sent).toHaveLength(4);
  });
});

describe("nothing else is retried", () => {
  test.each([400, 403, 404, 429])("%i is sent once", async (status) => {
    const t = convexTest(schema, modules);
    const sent = stubSteps([status]);

    expect(await fetchChecklist(t)).toMatchObject(failedWith(status));
    expect(sent).toHaveLength(1);
  });

  test.each(["timeout", "network"] as const)("a %s is sent once", async (kind) => {
    const t = convexTest(schema, modules);
    const sent = stubSteps([kind]);

    const out = await fetchChecklist(t);

    expect(out.failure).toMatchObject({ kind });
    expect(sent).toHaveLength(1);
  });

  test("our gate's 503 refusal is not a server error: not retried", async () => {
    const t = convexTest(schema, modules);
    const sent = stubSteps([
      () => new Response(null, { status: 503, headers: { [BSC_BREAKER_HEADER]: "gate_unavailable" } }),
    ]);

    expect((await fetchChecklist(t)).failure).toMatchObject({ kind: "paced" });
    expect(sent).toHaveLength(1);
  });

  test("an open gate refuses without a send, and is not retried", async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    await t.run(async (ctx) =>
      ctx.db.insert("marketplaceCallGates", bscGateWindowRow(now + 60_000, now)),
    );
    const sent = stubSteps([]);

    expect((await fetchChecklist(t)).failure).toMatchObject({ kind: "paced" });
    expect(sent).toHaveLength(0);
  });

  test("when the 500 itself opens the gate, the retry is refused and the answer is paced", async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    // Four failures in a run: the next one opens the breaker.
    await t.run(async (ctx) =>
      ctx.db.insert("marketplaceCallGates", {
        ...bscGateWindowRow(0, now),
        openUntil: 0,
        streak: 0,
        lastOpenedAt: 0,
        consecutiveFailures: 4,
        lastFailureAt: now,
      }),
    );
    const sent = stubSteps([500]);

    expect((await fetchChecklist(t)).failure).toMatchObject({ kind: "paced" });
    expect(sent).toHaveLength(1);
  });
});

describe("with the 401 re-auth, one request is sent at most three times", () => {
  test("401, re-auth, 500, 200: success", async () => {
    const t = convexTest(schema, modules);
    const sent = stubSteps([401, 500, "ok"]);

    const out = await fetchChecklist(t);

    expect(out.success).toBe(true);
    expect(sent.map((s) => s.token)).toEqual([STALE, FRESH, FRESH]);
    expect(st.authCalls).toBe(1);
  });

  test("401, re-auth, 500, 500: the 500, marked as after a re-auth", async () => {
    const t = convexTest(schema, modules);
    const sent = stubSteps([401, 500, 500]);

    expect(await fetchChecklist(t)).toMatchObject(failedWith(500, { reauthAttempted: true }));
    expect(sent).toHaveLength(3);
  });

  test("500, 401, re-auth, 200: success", async () => {
    const t = convexTest(schema, modules);
    const sent = stubSteps([500, 401, "ok"]);

    const out = await fetchChecklist(t);

    expect(out.success).toBe(true);
    expect(sent.map((s) => s.token)).toEqual([STALE, STALE, FRESH]);
    expect(st.authCalls).toBe(1);
  });

  test("500, 401, re-auth, 500: no second server-error retry", async () => {
    const t = convexTest(schema, modules);
    const sent = stubSteps([500, 401, 500]);

    expect(await fetchChecklist(t)).toMatchObject(failedWith(500, { reauthAttempted: true }));
    expect(sent).toHaveLength(3);
  });

  test("401, re-auth, 500, 401: signed out, one login", async () => {
    const t = convexTest(schema, modules);
    const sent = stubSteps([401, 500, 401]);

    const out = await fetchChecklist(t);

    expect(out.failure).toMatchObject({ kind: "signed_out", httpStatus: 401 });
    expect(sent).toHaveLength(3);
    expect(st.authCalls).toBe(1);
  });
});

describe("the probe batch's deadline bounds the retry", () => {
  /** sport > year > setName > a parallel variant type with every BSC slot. */
  async function seedParallel(t: T): Promise<Id<"selectorOptions">> {
    return t.run(async (ctx) => {
      const ins = (f: Record<string, unknown>) =>
        ctx.db.insert("selectorOptions", {
          platformData: {},
          children: [],
          lastUpdated: 1,
          ...f,
        } as never);
      const sport = await ins({ level: "sport", value: "Baseball", platformData: { bsc: { b0: "baseball" } } });
      const year = await ins({ level: "year", value: "2024", parentId: sport, platformData: { bsc: { b0: "2024" } } });
      const brand = await ins({ level: "manufacturer", value: "Topps", parentId: year });
      const set = await ins({
        level: "setName",
        value: "Topps Chrome",
        parentId: brand,
        platformData: { bsc: { b0: "topps-chrome" } },
      });
      return ins({
        level: "variantType",
        value: "Parallel",
        parentId: set,
        platformData: { bsc: { b0: "parallel" } },
        platformFacets: { bsc: { b0: "variant" } },
      });
    });
  }

  /** One probed id whose first answer is a 500 arriving `leftMs` before the deadline. */
  async function probeWithTimeLeft(leftMs: number) {
    const t = convexTest(schema, modules);
    const variantTypeId = await seedParallel(t);
    const sent = stubSteps([
      () => {
        clock.skew = BSC_PROBE_DEADLINE_MS - leftMs;
        return new Response("boom", { status: 500 });
      },
      "ok",
    ]);
    const out = await t
      .withIdentity(ADMIN)
      .action(api.baseMatchProbe.probeBscSets, { variantTypeId, variantNameIds: ["a"] });
    return { out, sent };
  }

  test("no time for the pause and the retry: not sent, the 500 is the failure", async () => {
    const { out, sent } = await probeWithTimeLeft(300);

    expect(sent).toHaveLength(1);
    expect(out).toEqual([{ id: "a", status: "failed", kind: "http_error" }]);
  });

  test("time enough: the retry is sent", async () => {
    const { out, sent } = await probeWithTimeLeft(20_000);

    expect(sent).toHaveLength(2);
    expect(out).toMatchObject([{ id: "a", status: "ok" }]);
  });
});
