/**
 * How often one caller may use the MCP (NEO-928, D7).
 *
 * Two budgets, each counted per Clerk user AND per credential, so one runaway
 * agent cannot starve the account's other connections and one account cannot
 * spread a flood over many keys:
 *
 *   - every request that passes verification (initialize, tools/list,
 *     tools/call, ping)         600 a minute, at most 200 at once
 *   - tool calls that write      30 a minute (on top of the above)
 *
 * and a third, per Clerk user only: how many NEW Clerk sessions the MCP may
 * open for one account (6 a minute). Opening one costs three Clerk calls, and
 * opening one per call would burn the Clerk instance's sign-in limit. Reusing a
 * session, echoed by the client or stored for the user (NEO-1185), takes no
 * token. Over every user together the MCP may open at most 2 per 10 s
 * (NEO-940), half of the deployment's shared Clerk sign-in bucket, so MCP
 * traffic can never take the executor's share of it.
 *
 * and one global gate (NEO-928, S1): at most one refusal in REFUSAL_WAIT_INTERVAL_MS
 * may wait for Clerk's report gather (about a second). Convex rebuilds module state
 * for every HTTP request, so the gate has to live here, with the other counters.
 *
 * The counters live in the `@convex-dev/rate-limiter` component's own tables;
 * nothing of ours stores them. Not configurable at runtime (Jason: no knob).
 */

import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { components } from "../_generated/api";

/** 600, not 120 (NEO-1185): room for several agents of one account building at once. */
export const MCP_CALLS_PER_MINUTE = 600;
/**
 * The most one account may send at once (NEO-1185), under the per-minute rate on purpose: Clerk's Backend
 * API limit is for the whole instance. 200 at once plus the refill is about 300 requests in 10 s, up to
 * 3 Clerk Backend API calls each, so about 900, against Clerk's published 2,000 per 10 s for a production
 * instance (clerk.com/docs, system limits).
 */
export const MCP_CALLS_BURST = 200;
export const MCP_WRITES_PER_MINUTE = 30;
export const MCP_SESSIONS_PER_MINUTE = 6;
/**
 * NEO-940: Clerk's Create SignIn limit is 5 per 10 seconds, effectively per IP, so every Convex action
 * shares it. This is ONE deployment-wide budget a little under it (4 per 10 s) that the Set Up executor,
 * the fetch driver and the MCP's `openSession` take from. A taker the bucket refuses waits
 * (`retryAfter`); it never fails on that alone.
 *
 * It covers only the callers that take from it. The machine-token exchange
 * (`machineAuth.exchangeMachineToken`, `/machine/token`) signs in outside the bucket, so what actually
 * keeps the executor inside Clerk's limit when that route is busy is the executor's own wait on a
 * Clerk 429 (`Retry-After`, back-off, uncounted laps), not this bucket.
 */
export const CLERK_SIGN_INS_PER_WINDOW = 4;
export const CLERK_SIGN_IN_WINDOW_MS = 10_000;
/**
 * The MCP's own share of that bucket, over every user: at most half, so MCP traffic (admin or not, a
 * client that never echoes its session) can never leave the executor with nothing.
 */
export const MCP_SIGN_INS_PER_WINDOW = 2;

/** The shortest gap between two refusals that wait for their Clerk report. */
export const REFUSAL_WAIT_INTERVAL_MS = 10_000;

const limiter = new RateLimiter(components.rateLimiter, {
  mcpCalls: {
    kind: "token bucket",
    rate: MCP_CALLS_PER_MINUTE,
    period: MINUTE,
    capacity: MCP_CALLS_BURST,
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
  clerkSignIn: {
    kind: "token bucket",
    rate: CLERK_SIGN_INS_PER_WINDOW,
    period: CLERK_SIGN_IN_WINDOW_MS,
    capacity: CLERK_SIGN_INS_PER_WINDOW,
  },
  // The MCP's half of the above: one global key, taken before the shared bucket.
  mcpSignIn: {
    kind: "token bucket",
    rate: MCP_SIGN_INS_PER_WINDOW,
    period: CLERK_SIGN_IN_WINDOW_MS,
    capacity: MCP_SIGN_INS_PER_WINDOW,
  },
  // One token, one global key: whichever refusal takes it waits for its report.
  mcpRefusalReportWait: {
    kind: "token bucket",
    rate: 1,
    period: REFUSAL_WAIT_INTERVAL_MS,
    capacity: 1,
  },
});

/** Which of the three new-session budgets refused (`takeMcpSession`), for the log line. */
export type SessionBudget = "mcpSessions" | "mcpSignIn" | "clerkSignIn";

/** A `Take` of a new session: a refusal also says which budget. */
export type SessionTake =
  | { ok: true }
  | { ok: false; retryAfterSeconds: number; retryAfterMs?: number; budget: SessionBudget };

/**
 * A token taken, or the whole seconds (rounded up, at least 1) until one is. `retryAfterMs` is the
 * limiter's own answer unrounded, for a caller that reschedules rather than answers.
 */
export type Take = { ok: true } | { ok: false; retryAfterSeconds: number; retryAfterMs?: number };

const refusal = (retryAfterMs: number) => ({
  ok: false as const,
  retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
  retryAfterMs,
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
 * Takes one token to open a NEW Clerk session for `subject`, in this order: the user's own budget, the
 * MCP-wide sub-cap (2 per 10 s over every user), then the deployment-wide Clerk sign-in bucket every
 * caller shares (NEO-940). A refusal at one step takes nothing from the next. Taken only on the create
 * path, never when an echoed or stored session is reused.
 */
export async function takeMcpSession(ctx: LimitCtx, subject: string): Promise<SessionTake> {
  const result = await limiter.limit(ctx, "mcpSessions", { key: `user:${subject}` });
  if (!result.ok) return { ...refusal(result.retryAfter), budget: "mcpSessions" };
  // Tradeoff: the sub-cap is shared, so two non-admins each at their per-user cap can fill it for a moment.
  const share = await limiter.limit(ctx, "mcpSignIn", { key: "global" });
  if (!share.ok) return { ...refusal(share.retryAfter), budget: "mcpSignIn" };
  const shared = await takeClerkSignIn(ctx);
  return shared.ok ? { ok: true } : { ...shared, budget: "clerkSignIn" };
}

/**
 * Takes one token of the deployment-wide Clerk sign-in bucket (4 per 10 s, one global key): the Set Up
 * executor and fetch driver before a session is created, and the MCP's `openSession` through
 * `takeMcpSession`. `ok: false` carries the limiter's own wait.
 */
export async function takeClerkSignIn(ctx: LimitCtx): Promise<Take> {
  const result = await limiter.limit(ctx, "clerkSignIn", { key: "global" });
  return result.ok ? { ok: true } : refusal(result.retryAfter);
}

/**
 * Whether this refusal may wait for Clerk's report gather: true when it took the
 * one token the bucket refills every REFUSAL_WAIT_INTERVAL_MS. A limiter error
 * counts as not granted, so the answer is never delayed or changed by it.
 */
export async function takeMcpRefusalReportWait(ctx: LimitCtx): Promise<boolean> {
  try {
    const result = await limiter.limit(ctx, "mcpRefusalReportWait");
    return result.ok;
  } catch {
    return false;
  }
}
