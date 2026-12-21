/**
 * The MCP call limits (NEO-928, D7) against the REAL rate-limiter component
 * registered in convex-test: 120 calls a minute and 30 writes a minute, counted
 * per Clerk user AND per credential.
 */
import { convexTest } from "convex-test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { MCP_CALLS_PER_MINUTE, MCP_WRITES_PER_MINUTE, takeMcpCall } from "./limits";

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
) => t.run(async (ctx) => takeMcpCall(ctx as never, who, budget));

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
