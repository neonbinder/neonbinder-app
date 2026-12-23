/**
 * NEO-942 — a parked row's confirm lease (`matchCards.claimConfirm` for an agent's tail,
 * `matchCards.claimBrowserConfirm` for the admin's own Match Cards) keeps two commits off one row. A renew answers
 * before a write starts, so a lease can still lapse (and another confirm claim the row) in the gap. So the commit
 * itself checks it, in each writing mutation's own transaction (prelude, chunk, card counts, finalize):
 *
 *  - The leaf's job (`setUpJobs.by_leaf`) is parked with a live lease: the write lands only when the caller presents
 *    exactly that lease. A commit that presents none (the Set Builder's own screen, a browser's refetch) is refused.
 *  - A caller that presents a lease (the browser's Confirm, the server's tail) lands only while the row is parked,
 *    held with exactly that lease, still live, and the job is this leaf's own.
 *  - No lease presented and none live: nothing is checked, as before.
 */

import { ConvexError, v } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import type { DatabaseReader } from "../../_generated/server";
import { effectiveActorOf } from "../setUpRunState";

/** What a holder carries: the row's job and the lease its claim or renew answered. A number, never an identity. */
export const confirmLeaseValidator = v.object({
  jobId: v.id("setUpJobs"),
  lease: v.number(),
});

export type ConfirmLease = typeof confirmLeaseValidator.type;

/** Why a write was refused: the row is no longer this caller's to save, or is held by another confirm. */
export const CONFIRM_LEASE_LOST_REFUSAL =
  "Match Cards no longer holds this row, so nothing more was saved.";

/**
 * A leaf has one job per run and a set has one run; the bound only keeps the read finite. A read that fills it means
 * that invariant is broken, so the check cannot say no job is live and refuses (it fails closed).
 */
export const JOBS_PER_LEAF_READ = 8;

/**
 * Refuses (throws) unless the write may land on `selectorOptionId`'s row:
 *  - `held` present: the job it names is this leaf's, parked, holding exactly `held.lease`, still live;
 *  - `held` absent: no job of this leaf is parked with a live lease (newest first; a leaf with as many jobs as the
 *    read takes is refused, since the read cannot then show that none is live).
 * Call it first in each writing mutation.
 */
export async function requireConfirmLease(
  ctx: { db: DatabaseReader },
  selectorOptionId: Id<"selectorOptions">,
  held: ConfirmLease | undefined,
): Promise<void> {
  const now = Date.now();
  if (held !== undefined) {
    const job = await ctx.db.get(held.jobId);
    if (
      !job ||
      job.leafId !== selectorOptionId ||
      job.status !== "parked" ||
      job.confirmingUntil !== held.lease ||
      held.lease <= now
    ) {
      throw new ConvexError(CONFIRM_LEASE_LOST_REFUSAL);
    }
    return;
  }
  const jobs = await ctx.db
    .query("setUpJobs")
    .withIndex("by_leaf", (q) => q.eq("leafId", selectorOptionId))
    .order("desc")
    .take(JOBS_PER_LEAF_READ);
  if (jobs.length === JOBS_PER_LEAF_READ) throw new ConvexError(CONFIRM_LEASE_LOST_REFUSAL);
  for (const job of jobs) {
    if (job.status === "parked" && job.confirmingUntil !== undefined && job.confirmingUntil > now) {
      throw new ConvexError(CONFIRM_LEASE_LOST_REFUSAL);
    }
  }
}

/**
 * Whether `userId` is the row's run actor: the admin whose session the commit runs as. The lease mutations answer only
 * to that admin, as `gateFor` does for the MCP, so another admin cannot take, extend, free or settle on a lease on a
 * row fetched as someone else (a run whose actor was cleared answers `true` to any admin). A row that is gone
 * answers `true`, so the caller's own compare-and-set says why it cannot proceed; an admin is never told anything
 * about a row that is not theirs.
 */
export async function isRunActor(
  ctx: { db: DatabaseReader },
  jobId: Id<"setUpJobs">,
  userId: string,
): Promise<boolean> {
  const job = await ctx.db.get(jobId);
  if (!job) return true;
  const run = await ctx.db.get(job.runId);
  if (run === null) return false;
  // A run with no actor (tombstoned after a refused actor) belongs to no one in particular: any admin may take, extend
  // or free its browser lease, as the browser's Confirm could before this check. The MCP's `gateFor` is unchanged.
  const actor = effectiveActorOf(run);
  return actor === null || actor === userId;
}
