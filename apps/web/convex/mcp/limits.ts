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
 * The counters live in the `@convex-dev/rate-limiter` component's own tables;
 * nothing of ours stores them. Not configurable at runtime (Jason: no knob).
 */

import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { components } from "../_generated/api";

export const MCP_CALLS_PER_MINUTE = 120;
export const MCP_WRITES_PER_MINUTE = 30;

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
});

type LimitCtx = Parameters<typeof limiter.limit>[0];

/**
 * Takes one token from one budget: `"calls"` for a request, `"writes"` for a
 * tool call that writes (taken as well as, never instead of, the request's
 * own `"calls"` token). `false` means over the limit: the request must not run.
 */
export async function takeMcpCall(
  ctx: LimitCtx,
  who: { subject: string; credentialId: string },
  budget: "calls" | "writes",
): Promise<boolean> {
  const name = budget === "writes" ? "mcpWrites" : "mcpCalls";
  for (const key of [`user:${who.subject}`, `credential:${who.credentialId}`]) {
    const result = await limiter.limit(ctx, name, { key });
    if (!result.ok) return false;
  }
  return true;
}
