/**
 * How often one caller may use the MCP (NEO-928, D7).
 *
 * Two budgets, each counted per Clerk user AND per credential, so one runaway
 * agent cannot starve the account's other connections and one account cannot
 * spread a flood over many keys:
 *
 *   - every request that passes verification (initialize, tools/list,
 *     tools/call, ping)         120 a minute
 *   - tool calls that write      30 a minute (on top of the above)
 *
 * and a third, per Clerk user only: how many NEW Clerk sessions the MCP may
 * open for one account (6 a minute). Opening one costs three Clerk calls, and a
 * client that never echoes `Mcp-Session-Id` would otherwise open one per call
 * and burn the Clerk instance's sign-in limit. Reusing an echoed session takes
 * no token.
 *
 * The counters live in the `@convex-dev/rate-limiter` component's own tables;
 * nothing of ours stores them. Not configurable at runtime (Jason: no knob).
 */

import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { components } from "../_generated/api";

export const MCP_CALLS_PER_MINUTE = 120;
export const MCP_WRITES_PER_MINUTE = 30;
export const MCP_SESSIONS_PER_MINUTE = 6;

const limiter = new RateLimiter(components.rateLimiter, {
  mcpCalls: {
    kind: "token bucket",
    rate: MCP_CALLS_PER_MINUTE,
    period: MINUTE,
    capacity: MCP_CALLS_PER_MINUTE,
  },
  mcpWrites: {
    kind: "token bucket",
    rate: MCP_WRITES_PER_MINUTE,
    period: MINUTE,
    capacity: MCP_WRITES_PER_MINUTE,
  },
  mcpSessions: {
    kind: "token bucket",
    rate: MCP_SESSIONS_PER_MINUTE,
    period: MINUTE,
    capacity: MCP_SESSIONS_PER_MINUTE,
  },
});

/** A token taken, or the whole seconds (rounded up, at least 1) until one is. */
export type Take = { ok: true } | { ok: false; retryAfterSeconds: number };

const refusal = (retryAfterMs: number): Take => ({
  ok: false,
  retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
});

type LimitCtx = Parameters<typeof limiter.limit>[0];

/**
 * Takes one token from one budget: `"calls"` for a request, `"writes"` for a
 * tool call that writes (taken as well as, never instead of, the request's
 * own `"calls"` token). `ok: false` means over the limit: the request must not
 * run, and `retryAfterSeconds` is the limiter's own answer.
 */
export async function takeMcpCall(
  ctx: LimitCtx,
  who: { subject: string; credentialId: string },
  budget: "calls" | "writes",
): Promise<Take> {
  const name = budget === "writes" ? "mcpWrites" : "mcpCalls";
  for (const key of [`user:${who.subject}`, `credential:${who.credentialId}`]) {
    const result = await limiter.limit(ctx, name, { key });
    if (!result.ok) return refusal(result.retryAfter);
  }
  return { ok: true };
}

/**
 * Takes one token to open a NEW Clerk session for `subject`. Taken only on the
 * create path, never when an echoed session is reused.
 */
export async function takeMcpSession(ctx: LimitCtx, subject: string): Promise<Take> {
  const result = await limiter.limit(ctx, "mcpSessions", { key: `user:${subject}` });
  return result.ok ? { ok: true } : refusal(result.retryAfter);
}
