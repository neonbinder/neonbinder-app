/**
 * The MCP call limits (NEO-928, D7) against the REAL rate-limiter component
 * registered in convex-test: 600 calls a minute (at most 200 at once) and 30
 * writes a minute, counted per Clerk user AND per credential.
 */
import { convexTest } from "convex-test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import {
  CLERK_SIGN_INS_PER_WINDOW,
  CLERK_SIGN_IN_WINDOW_MS,
  MCP_CALLS_BURST,
  MCP_CALLS_PER_MINUTE,
  MCP_SESSIONS_PER_MINUTE,
  MCP_SIGN_INS_PER_WINDOW,
  MCP_WRITES_PER_MINUTE,
  REFUSAL_WAIT_INTERVAL_MS,
  takeClerkSignIn,
  takeMcpCall,
  takeMcpRefusalReportWait,
  takeMcpSession,
} from "./limits";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../**/*.*s");

// The clock stands still, so a slow run cannot earn a token back between two calls.
beforeEach(() => {
  const now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
});

function newT() {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t, "rateLimiter");
  return t;
}

const take = (
  t: ReturnType<typeof newT>,
  who: { subject: string; credentialId: string },
  budget: "calls" | "writes",
) => t.run(async (ctx) => (await takeMcpCall(ctx as never, who, budget)).ok);

const takeFull = (
  t: ReturnType<typeof newT>,
  who: { subject: string; credentialId: string },
  budget: "calls" | "writes",
) => t.run(async (ctx) => takeMcpCall(ctx as never, who, budget));

const takeSession = (t: ReturnType<typeof newT>, subject: string) =>
  t.run(async (ctx) => takeMcpSession(ctx as never, subject));

// The budgets refill with time, so a slow machine could refill one mid-test:
// the clock stands still, and `later` alone moves it.
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 0, 1));
});
afterEach(() => {
  vi.restoreAllMocks();
});

const ME = { subject: "user_a", credentialId: "ak_a" };

describe("takeMcpCall", () => {
  test("the limits are 600 calls a minute, 200 at once, and 30 writes a minute", () => {
    expect(MCP_CALLS_PER_MINUTE).toBe(600);
    expect(MCP_CALLS_BURST).toBe(200);
    expect(MCP_WRITES_PER_MINUTE).toBe(30);
  });

  test("reads: the 201st call at once is refused, and a second later ten more pass", async () => {
    const t = newT();
    // The clock is held still: at 600 a minute the bucket refills while the loop runs.
    const real = Date.now;
    let now = real();
    Date.now = () => now;
    try {
      for (let i = 0; i < MCP_CALLS_BURST; i += 1) {
        expect(await take(t, ME, "calls")).toBe(true);
      }
      expect(await take(t, ME, "calls")).toBe(false);
      now += 1_000;
      for (let i = 0; i < MCP_CALLS_PER_MINUTE / 60; i += 1) {
        expect(await take(t, ME, "calls")).toBe(true);
      }
      expect(await take(t, ME, "calls")).toBe(false);
    } finally {
      Date.now = real;
    }
  });

  test("writes: the 31st write in a minute is refused, while reads still pass", async () => {
    const t = newT();
    for (let i = 0; i < MCP_WRITES_PER_MINUTE; i += 1) {
      expect(await take(t, ME, "writes")).toBe(true);
    }
    expect(await take(t, ME, "writes")).toBe(false);
    expect(await take(t, { subject: "user_b", credentialId: "ak_b" }, "calls")).toBe(true);
  });

  test("a second credential of the same user shares the user's budget", async () => {
    const t = newT();
    for (let i = 0; i < MCP_WRITES_PER_MINUTE; i += 1) {
      expect(await take(t, ME, "writes")).toBe(true);
    }
    expect(await take(t, { subject: "user_a", credentialId: "ak_other" }, "writes")).toBe(false);
  });

  test("a second user on the same credential shares the credential's budget", async () => {
    const t = newT();
    for (let i = 0; i < MCP_WRITES_PER_MINUTE; i += 1) {
      expect(await take(t, ME, "writes")).toBe(true);
    }
    expect(await take(t, { subject: "user_other", credentialId: "ak_a" }, "writes")).toBe(false);
  });
});

describe("takeMcpCall refusals", () => {
  test("a refusal carries the limiter's own wait, in whole seconds, at least 1", async () => {
    const t = newT();
    const refused = await later(0, async () => {
      for (let i = 0; i < MCP_CALLS_BURST; i += 1) await take(t, ME, "calls");
      return takeFull(t, ME, "calls");
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(Number.isInteger(refused.retryAfterSeconds)).toBe(true);
      expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(refused.retryAfterSeconds).toBeLessThanOrEqual(60);
    }
  });
});

/** Moves the clock `ms` on for one block (the limiter reads `Date.now`). */
async function later<T>(ms: number, body: () => Promise<T>): Promise<T> {
  const real = Date.now;
  const base = real();
  Date.now = () => base + ms;
  try {
    return await body();
  } finally {
    Date.now = real;
  }
}

describe("takeMcpSession", () => {
  const exec = (t: ReturnType<typeof newT>) => t.run(async (ctx) => takeClerkSignIn(ctx as never));

  test("the budgets: 6 a minute per user, 2 per 10 s for the MCP over every user, 4 per 10 s shared with the executor", () => {
    expect(MCP_SESSIONS_PER_MINUTE).toBe(6);
    expect(MCP_SIGN_INS_PER_WINDOW).toBe(2);
    expect(CLERK_SIGN_INS_PER_WINDOW).toBe(4);
    expect(CLERK_SIGN_IN_WINDOW_MS).toBe(10_000);
    // The MCP can never take more than half of the shared bucket.
    expect(MCP_SIGN_INS_PER_WINDOW * 2).toBeLessThanOrEqual(CLERK_SIGN_INS_PER_WINDOW);
  });

  test("the MCP-wide sub-cap: two sessions per 10 s across every user, then the wait; a window later it opens again", async () => {
    const t = newT();
    for (const user of ["user_a", "user_b"]) expect((await takeSession(t, user)).ok).toBe(true);
    const refused = await takeSession(t, "user_c");
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(refused.retryAfterSeconds).toBeLessThanOrEqual(10);
      expect(refused.retryAfterMs).toBeGreaterThan(0);
    }
    await later(CLERK_SIGN_IN_WINDOW_MS + 100, async () => {
      expect((await takeSession(t, "user_c")).ok).toBe(true);
    });
  });

  test("a user's own budget counts every attempt: six in a minute, the seventh is his own refusal", async () => {
    const t = newT();
    // user_a asks six times at once: two are let through by the MCP sub-cap, four are refused by it, and
    // all six cost him a token of his own.
    const answers: boolean[] = [];
    for (let i = 0; i < MCP_SESSIONS_PER_MINUTE; i += 1) answers.push((await takeSession(t, "user_a")).ok);
    expect(answers).toEqual([true, true, false, false, false, false]);
    expect((await takeSession(t, "user_a")).ok).toBe(false);
    // The MCP-wide cap is back after a window; user_a has one token of his own back, no more.
    await later(CLERK_SIGN_IN_WINDOW_MS + 100, async () => {
      expect((await takeSession(t, "user_a")).ok).toBe(true);
      expect((await takeSession(t, "user_a")).ok).toBe(false);
      // His refusal spent nothing of the MCP cap (the user's budget is asked FIRST): another user still
      // gets the second of the window's two.
      expect((await takeSession(t, "user_b")).ok).toBe(true);
      expect((await takeSession(t, "user_c")).ok).toBe(false);
    });
  });

  test("the order: the user's budget, then the MCP sub-cap, then the shared bucket; a refusal spends nothing after its step", async () => {
    const t = newT();
    // Sub-cap before shared: the third MCP ask is refused by the sub-cap and takes no shared token, so the
    // executor still has exactly the two the MCP did not use.
    expect((await takeSession(t, "user_a")).ok).toBe(true);
    expect((await takeSession(t, "user_b")).ok).toBe(true);
    expect((await takeSession(t, "user_c")).ok).toBe(false);
    expect((await takeSession(t, "user_d")).ok).toBe(false);
    expect((await exec(t)).ok).toBe(true);
    expect((await exec(t)).ok).toBe(true);
    expect((await exec(t)).ok).toBe(false);
  });

  test("the shared bucket still refuses an MCP ask the sub-cap allowed, with the bucket's own wait", async () => {
    const t = newT();
    for (let i = 0; i < CLERK_SIGN_INS_PER_WINDOW; i += 1) expect((await exec(t)).ok).toBe(true);
    const refused = await takeSession(t, "user_a");
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(refused.retryAfterSeconds).toBeLessThanOrEqual(10);
    }
    await later(CLERK_SIGN_IN_WINDOW_MS + 100, async () => {
      expect((await takeSession(t, "user_a")).ok).toBe(true);
    });
  });

  test("MCP traffic at its cap, from any number of accounts, leaves the executor able to take", async () => {
    const t = newT();
    const oks: boolean[] = [];
    for (let i = 0; i < 12; i += 1) oks.push((await takeSession(t, `user_non_admin_${i}`)).ok);
    expect(oks.filter(Boolean)).toHaveLength(MCP_SIGN_INS_PER_WINDOW);
    // Half of the shared bucket is still there for the executor and the fetch driver.
    for (let i = 0; i < CLERK_SIGN_INS_PER_WINDOW - MCP_SIGN_INS_PER_WINDOW; i += 1) {
      expect((await exec(t)).ok).toBe(true);
    }
    expect((await exec(t)).ok).toBe(false);
  });

  test("a user at his own per-user budget is refused first and spends nothing downstream: the executor gets every token his two passed asks left", async () => {
    const t = newT();
    // Six asks use his minute budget (the first two pass the sub-cap and take a shared token each); the
    // next six are refused by his own budget, before the sub-cap and the shared bucket are asked.
    for (let i = 0; i < MCP_SESSIONS_PER_MINUTE; i += 1) await takeSession(t, "user_a");
    for (let i = 0; i < 6; i += 1) expect((await takeSession(t, "user_a")).ok).toBe(false);
    // Had a refusal spent a shared token the executor would have none: it has the other two, exactly.
    for (let i = 0; i < CLERK_SIGN_INS_PER_WINDOW - MCP_SIGN_INS_PER_WINDOW; i += 1) expect((await exec(t)).ok).toBe(true);
    expect((await exec(t)).ok).toBe(false);
    // And the next window gives the executor its full 4 again while user_a is still at his own cap
    // (nothing asks the sub-cap for him: his budget refuses first).
    await later(CLERK_SIGN_IN_WINDOW_MS + 100, async () => {
      for (let i = 0; i < CLERK_SIGN_INS_PER_WINDOW; i += 1) expect((await exec(t)).ok).toBe(true);
      expect((await exec(t)).ok).toBe(false);
    });
  });

  test("the executor and the MCP take from the same bucket", async () => {
    const t = newT();
    expect((await exec(t)).ok).toBe(true);
    expect((await exec(t)).ok).toBe(true);
    expect((await takeSession(t, "user_a")).ok).toBe(true);
    // Three taken: one left, and the MCP's own cap still has a token. The executor takes the last, so the
    // MCP's ask passes its own cap and is refused by the shared bucket.
    expect((await exec(t)).ok).toBe(true);
    expect((await takeSession(t, "user_b")).ok).toBe(false);
    expect((await exec(t)).ok).toBe(false);
  });

  test("the session budget is separate from the call budgets", async () => {
    const t = newT();
    for (let i = 0; i < 2; i += 1) await takeSession(t, "user_a");
    expect(await take(t, { subject: "user_a", credentialId: "ak_a" }, "calls")).toBe(true);
  });
});

describe("takeMcpRefusalReportWait", () => {
  const takeWait = (t: ReturnType<typeof newT>) =>
    t.run(async (ctx) => takeMcpRefusalReportWait(ctx as never));

  test("one refusal in ten seconds is granted; the next is not", async () => {
    expect(REFUSAL_WAIT_INTERVAL_MS).toBe(10_000);
    const t = newT();
    expect(await takeWait(t)).toBe(true);
    expect(await takeWait(t)).toBe(false);
    expect(await takeWait(t)).toBe(false);
  });

  test("the token comes back after the interval", async () => {
    const t = newT();
    expect(await takeWait(t)).toBe(true);
    expect(await takeWait(t)).toBe(false);
    const real = Date.now;
    const base = real();
    Date.now = () => base + REFUSAL_WAIT_INTERVAL_MS + 100;
    try {
      expect(await takeWait(t)).toBe(true);
    } finally {
      Date.now = real;
    }
  });

  test("a limiter that fails is not granted, and does not throw", async () => {
    // No rate-limiter component registered: every call into it fails.
    const t = convexTest(schema, modules);
    expect(await takeWait(t)).toBe(false);
  });
});
