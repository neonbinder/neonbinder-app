/**
 * NEO-941 (S3) — one checklist read in flight per user.
 *
 * Reading a link or a file spends the action's CPU and memory (a 20 MB PDF is
 * the worst case), so a user gets one read at a time. The slot is a one-token
 * bucket on the rate-limiter component: taken when a read starts, put back
 * (`reset`) when it ends, and refilled by the clock if the action dies first
 * (`CHECKLIST_READ_SLOT_MS`, longer than any read can run: the PDF reader's
 * deadline is 60 s, the fetch's 30 s).
 */
import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { components } from "../../_generated/api";

export const CHECKLIST_READ_SLOT_MS = 3 * MINUTE;

const limiter = new RateLimiter(components.rateLimiter, {
  checklistRead: { kind: "token bucket", rate: 1, period: CHECKLIST_READ_SLOT_MS, capacity: 1 },
});

type LimitCtx = Parameters<typeof limiter.limit>[0];

/** Said when the user's one slot is taken. */
export const READ_IN_FLIGHT =
  "Another checklist is still being read for you. Wait for it to finish, then try again.";

/** True when the slot was free and is now yours; give it back with `releaseChecklistRead`. */
export async function takeChecklistRead(ctx: LimitCtx, userId: string): Promise<boolean> {
  const result = await limiter.limit(ctx, "checklistRead", { key: `user:${userId}` });
  return result.ok;
}

export async function releaseChecklistRead(ctx: LimitCtx, userId: string): Promise<void> {
  await limiter.reset(ctx, "checklistRead", { key: `user:${userId}` });
}
