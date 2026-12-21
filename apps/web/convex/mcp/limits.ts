/**
 * How often one caller may use the MCP (NEO-928, D7).
 *
 * Two budgets, each counted per Clerk user AND per credential, so one runaway
 * agent cannot starve the account's other connections and one account cannot
 * spread a flood over many keys:
 *
 *   - every `tools/call`        120 a minute
 *   - calls that write           30 a minute (on top of the above)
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
 * Takes one call's tokens. `false` means over a limit: the call must not run.
 * Stops at the first budget that refuses.
 */
export async function takeMcpCall(
  ctx: LimitCtx,
  who: { subject: string; credentialId: string },
  writes: boolean,
): Promise<boolean> {
  const keys = [`user:${who.subject}`, `credential:${who.credentialId}`];
  const names = writes ? (["mcpCalls", "mcpWrites"] as const) : (["mcpCalls"] as const);
  for (const name of names) {
    for (const key of keys) {
      const result = await limiter.limit(ctx, name, { key });
      if (!result.ok) return false;
    }
  }
  return true;
}
