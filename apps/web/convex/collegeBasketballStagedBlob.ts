/**
 * NEO-835 (U1): the college basketball run's staged blob, recorded on the
 * `mcbbRosters` row of `basketballSyncState` (the row holding the college
 * lease). A port of the football record in `cfbdBudget.ts`.
 *
 * One run holds one blob: men's and women's rows go in it together, because
 * recording a second blob deletes the first. Callers clear with no `runId`
 * right after taking the lease (a crashed run's orphan), and with their
 * `runId` BEFORE releasing it, on success and on failure.
 *
 * Internal only: no public function here.
 */
import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { basketballPassRow } from "./basketballSyncWrites";
import { COLLEGE_BASKETBALL_LEASE_PASS } from "./lib/basketballSync/state";

/** A file that is already gone must not block clearing the record. */
async function deleteFile(ctx: MutationCtx, storageId: Id<"_storage">): Promise<void> {
  try {
    await ctx.storage.delete(storageId);
  } catch {
    // already deleted
  }
}

/**
 * Record the run's staged blob on the state row. An entry holding another file
 * is an orphan: its file is deleted first. Only the run the lease names may
 * record (only the runId is compared; expiresAt is not read). Any other caller,
 * including one that outlived its run so that no lease is left, is stale: its
 * own file is deleted, nothing else changes and `recorded` is false, so it must
 * fail its fetch. Football's also records with no lease; here that would leave
 * an orphan.
 */
export const recordStagedBlob = internalMutation({
  args: { runId: v.string(), storageId: v.id("_storage") },
  returns: v.object({ recorded: v.boolean() }),
  handler: async (ctx, args) => {
    const row = await basketballPassRow(ctx, COLLEGE_BASKETBALL_LEASE_PASS);
    if (row.lease?.runId !== args.runId) {
      await deleteFile(ctx, args.storageId);
      return { recorded: false };
    }
    const prev = row.stagedBlob;
    if (prev && prev.storageId !== args.storageId) {
      await deleteFile(ctx, prev.storageId);
    }
    await ctx.db.patch(row._id, {
      stagedBlob: { runId: args.runId, storageId: args.storageId },
    });
    return { recorded: true };
  },
});

/**
 * Delete the staged blob and clear the record. With `runId`, only that run's
 * own entry is cleared; without it, whatever entry is there (the orphan sweep).
 * A missing entry is a no-op, so a retry is safe; a missing row is not created.
 */
export const clearStagedBlob = internalMutation({
  args: { runId: v.optional(v.string()) },
  returns: v.object({ cleared: v.boolean() }),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("basketballSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", COLLEGE_BASKETBALL_LEASE_PASS))
      .first();
    const staged = row?.stagedBlob;
    if (!row || !staged) return { cleared: false };
    if (args.runId !== undefined && staged.runId !== args.runId) return { cleared: false };
    await deleteFile(ctx, staged.storageId);
    await ctx.db.patch(row._id, { stagedBlob: undefined });
    return { cleared: true };
  },
});
