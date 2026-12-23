/**
 * NEO-942 — the browser's Match Cards Confirm holds the row with a confirm lease (`matchCards.claimBrowserConfirm`)
 * and renews it before each write. A renew answers before the write starts, so a lease can still lapse (and an
 * agent's confirm claim the row) in the gap. The browser therefore hands the lease it holds to the commit's own
 * mutations, and each compares it in its own transaction: the write happens only while the row is parked and
 * held by a browser with exactly that lease, still live.
 *
 * The server's tail commits with no browser lease: it passes nothing, and nothing is checked.
 */

import { ConvexError, v } from "convex/values";
import type { DatabaseReader } from "../../_generated/server";

/** What the browser holds: the row's job and the lease the last claim or renew answered. A number, never an identity. */
export const browserConfirmLeaseValidator = v.object({
  jobId: v.id("setUpJobs"),
  lease: v.number(),
});

export type BrowserConfirmLease = typeof browserConfirmLeaseValidator.type;

/** Why a write was refused: the row is no longer this browser's to save. */
export const CONFIRM_LEASE_LOST_REFUSAL =
  "Match Cards no longer holds this row, so nothing more was saved.";

/**
 * Refuses (throws) unless `held` is absent (the tail's commit) or the row is parked, held by a browser, and
 * `confirmingUntil === held.lease` with that lease still live. Call it first in each writing mutation.
 */
export async function requireBrowserConfirmLease(
  ctx: { db: DatabaseReader },
  held: BrowserConfirmLease | undefined,
): Promise<void> {
  if (held === undefined) return;
  const job = await ctx.db.get(held.jobId);
  if (
    !job ||
    job.status !== "parked" ||
    job.confirmingBy !== "browser" ||
    job.confirmingUntil !== held.lease ||
    held.lease <= Date.now()
  ) {
    throw new ConvexError(CONFIRM_LEASE_LOST_REFUSAL);
  }
}
