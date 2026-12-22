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
  MCP_CALLS_PER_MINUTE,
  MCP_SESSIONS_PER_MINUTE,
  MCP_WRITES_PER_MINUTE,
  REFUSAL_WAIT_INTERVAL_MS,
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

describe("takeMcpSession", () => {
  test("6 new sessions a minute per user: the 7th is refused, another user is not", async () => {
    const t = newT();
    expect(MCP_SESSIONS_PER_MINUTE).toBe(6);
    for (let i = 0; i < MCP_SESSIONS_PER_MINUTE; i += 1) {
      expect((await takeSession(t, "user_a")).ok).toBe(true);
    }
    const refused = await takeSession(t, "user_a");
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(refused.retryAfterSeconds).toBeLessThanOrEqual(60);
    }
    expect((await takeSession(t, "user_b")).ok).toBe(true);
  });

  test("the session budget is separate from the call budgets", async () => {
    const t = newT();
    for (let i = 0; i < MCP_SESSIONS_PER_MINUTE; i += 1) await takeSession(t, "user_a");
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
