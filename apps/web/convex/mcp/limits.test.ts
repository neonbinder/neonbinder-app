/**
 * The MCP call limits (NEO-928, D7) against the REAL rate-limiter component
 * registered in convex-test: 120 calls a minute and 30 writes a minute, counted
 * per Clerk user AND per credential.
 */
import { convexTest } from "convex-test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import {
  CLERK_SIGN_INS_PER_WINDOW,
  CLERK_SIGN_IN_WINDOW_MS,
  MCP_CALLS_PER_MINUTE,
  MCP_SESSIONS_PER_MINUTE,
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

const ME = { subject: "user_a", credentialId: "ak_a" };

describe("takeMcpCall", () => {
  test("the limits are 120 calls and 30 writes a minute", () => {
    expect(MCP_CALLS_PER_MINUTE).toBe(120);
    expect(MCP_WRITES_PER_MINUTE).toBe(30);
  });

  test("reads: the 121st call in a minute is refused", async () => {
    const t = newT();
    for (let i = 0; i < MCP_CALLS_PER_MINUTE; i += 1) {
      expect(await take(t, ME, "calls")).toBe(true);
    }
    expect(await take(t, ME, "calls")).toBe(false);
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
    for (let i = 0; i < MCP_CALLS_PER_MINUTE; i += 1) await take(t, ME, "calls");
    const refused = await takeFull(t, ME, "calls");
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
  test("6 new sessions a minute per user (one token back every 10 s): the next is refused, another user is not", async () => {
    const t = newT();
    expect(MCP_SESSIONS_PER_MINUTE).toBe(6);
    // The shared bucket is 4 per 10 s, so the first four take one window; the user's own budget refills
    // one token in that time, so seven in all are allowed before the eighth is refused.
    for (let i = 0; i < 4; i += 1) expect((await takeSession(t, "user_a")).ok).toBe(true);
    await later(CLERK_SIGN_IN_WINDOW_MS + 100, async () => {
      for (let i = 4; i < MCP_SESSIONS_PER_MINUTE + 1; i += 1) expect((await takeSession(t, "user_a")).ok).toBe(true);
      const refused = await takeSession(t, "user_a");
      expect(refused.ok).toBe(false);
      if (!refused.ok) {
        expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
        expect(refused.retryAfterSeconds).toBeLessThanOrEqual(60);
      }
      expect((await takeSession(t, "user_b")).ok).toBe(true);
    });
  });

  test("the session budget is separate from the call budgets", async () => {
    const t = newT();
    for (let i = 0; i < 4; i += 1) await takeSession(t, "user_a");
    expect(await take(t, { subject: "user_a", credentialId: "ak_a" }, "calls")).toBe(true);
  });

  test("openSession waits on the SHARED Clerk bucket: 4 per 10 s across every user, refused with the wait, refilled after", async () => {
    const t = newT();
    expect(CLERK_SIGN_INS_PER_WINDOW).toBe(4);
    expect(CLERK_SIGN_IN_WINDOW_MS).toBe(10_000);
    // Four users, one each: the bucket is the deployment's, not the user's.
    for (const user of ["user_a", "user_b", "user_c", "user_d"]) expect((await takeSession(t, user)).ok).toBe(true);
    const refused = await takeSession(t, "user_e");
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(refused.retryAfterSeconds).toBeLessThanOrEqual(10);
      expect(refused.retryAfterMs).toBeGreaterThan(0);
    }
    await later(CLERK_SIGN_IN_WINDOW_MS + 100, async () => {
      expect((await takeSession(t, "user_e")).ok).toBe(true);
    });
  });

  test("the executor and the MCP take from the same bucket", async () => {
    const t = newT();
    const exec = () => t.run(async (ctx) => takeClerkSignIn(ctx as never));
    expect((await exec()).ok).toBe(true);
    expect((await exec()).ok).toBe(true);
    expect((await takeSession(t, "user_a")).ok).toBe(true);
    expect((await takeSession(t, "user_b")).ok).toBe(true);
    // Four taken between them: the next of either kind waits.
    expect((await exec()).ok).toBe(false);
    expect((await takeSession(t, "user_c")).ok).toBe(false);
  });

  test("a user the per-user budget refuses spends nothing of the shared bucket", async () => {
    const t = newT();
    const exec = () => t.run(async (ctx) => takeClerkSignIn(ctx as never));
    // user_a spends his own budget over two windows (seven, as above), then is refused by it.
    for (let i = 0; i < 4; i += 1) await takeSession(t, "user_a");
    await later(CLERK_SIGN_IN_WINDOW_MS + 100, async () => {
      for (let i = 4; i < 7; i += 1) await takeSession(t, "user_a");
      expect((await takeSession(t, "user_a")).ok).toBe(false);
      // Three of the four shared tokens of this window are gone; the refused one took none.
      expect((await exec()).ok).toBe(true);
      expect((await exec()).ok).toBe(false);
    });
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
