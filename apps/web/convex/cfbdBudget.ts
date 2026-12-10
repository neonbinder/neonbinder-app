/**
 * NEO-772 (C2, P3): the CFBD monthly call budget, and the staged-blob record
 * the fetch step writes (P2). Both live on the `collegeRosters` row of
 * `footballSyncState` (`cfbdCalls`, `cfbdStagedBlob`).
 *
 * The budget is reserve-then-call: a mutation adds one to the month's count
 * BEFORE every HTTP attempt (the single retry included) and nothing ever gives
 * a call back, so a crash between the reserve and the request over-counts
 * rather than under-counts. It refuses once the month holds
 * `CFBD_MONTHLY_BUDGET` (800 of the Free tier's 1,000). CFBD resets on the 1st
 * UTC, so a reserve in a new month restarts the count at 0 (`cfbdMonthKey`).
 *
 * The counter is per deployment; the allowance is a pool shared with other
 * deployments and products, which is what the `/info` preflight in
 * `adapters/cfbd.ts` covers.
 *
 * Internal only: no public function here.
 */
import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { cfbdMonthKey, type CfbdCalls } from "./lib/footballSync/state";

/** The most CFBD calls a UTC month may reserve (the Free tier allows 1,000). */
export const CFBD_MONTHLY_BUDGET = 800;

/** The pass row that carries the college lease, the month counter and the staged blob. */
const COLLEGE_PASS = "collegeRosters" as const;

/**
 * Pure: the count after one more reserve, or a refusal. A count from an
 * OLDER month (or none) restarts at 0; a newer stored month is never erased.
 * A refusal does not change the count.
 */
export function reserveCall(
  prev: CfbdCalls | undefined,
  now: number,
  budget: number = CFBD_MONTHLY_BUDGET,
): { ok: true; next: CfbdCalls } | { ok: false; calls: number } {
  // `YYYY-MM` keys order as text. A stored month newer than `now`'s (a clock read just before
  // midnight UTC, committed after another run's reserve) keeps its count and its month.
  const month = prev && prev.month > cfbdMonthKey(now) ? prev.month : cfbdMonthKey(now);
  const used = prev && prev.month === month ? prev.calls : 0;
  if (used >= budget) return { ok: false, calls: used };
  return { ok: true, next: { month, calls: used + 1 } };
}

async function collegeRow(ctx: MutationCtx): Promise<Doc<"footballSyncState">> {
  const row = await ctx.db
    .query("footballSyncState")
    .withIndex("by_pass", (q) => q.eq("pass", COLLEGE_PASS))
    .first();
  if (row) return row;
  const id = await ctx.db.insert("footballSyncState", { pass: COLLEGE_PASS });
  return (await ctx.db.get(id)) as Doc<"footballSyncState">;
}

/** A file that is already gone must not block clearing the record. */
async function deleteFile(ctx: MutationCtx, storageId: Id<"_storage">): Promise<void> {
  try {
    await ctx.storage.delete(storageId);
  } catch {
    // already deleted
  }
}

/**
 * Reserve one CFBD call. `{ ok: true }` means the caller may make exactly one
 * HTTP attempt; `{ ok: false }` means the month's budget is spent and it must
 * not. `calls` is the month's count after this call.
 */
export const reserveCfbdCall = internalMutation({
  args: { now: v.number() },
  returns: v.object({ ok: v.boolean(), calls: v.number() }),
  handler: async (ctx, args) => {
    const row = await collegeRow(ctx);
    const got = reserveCall(row.cfbdCalls, args.now);
    if (!got.ok) return { ok: false, calls: got.calls };
    await ctx.db.patch(row._id, { cfbdCalls: got.next });
    return { ok: true, calls: got.next.calls };
  },
});

/**
 * Record the run's staged blob on the state row (P2). An entry from another
 * run (or another file) is an orphan: its file is deleted first, so a crashed
 * run's blob does not outlive the next run's. When the lease belongs to ANOTHER
 * run, nothing of that run's is deleted or overwritten (the caller is stale) and
 * `recorded` is false: the caller's file is gone, so the caller must fail its fetch.
 */
export const recordStagedBlob = internalMutation({
  args: { runId: v.string(), storageId: v.id("_storage") },
  returns: v.object({ recorded: v.boolean() }),
  handler: async (ctx, args) => {
    const row = await collegeRow(ctx);
    const prev = row.cfbdStagedBlob;
    if (row.lease && row.lease.runId !== args.runId) {
      // The state row's lease names another run (only the runId is compared; expiresAt is not
      // read): this caller is the stale one. Its file goes, and the other run's blob and record
      // stay as they are.
      await deleteFile(ctx, args.storageId);
      return { recorded: false };
    }
    if (prev && prev.storageId !== args.storageId) {
      await deleteFile(ctx, prev.storageId);
    }
    await ctx.db.patch(row._id, {
      cfbdStagedBlob: { runId: args.runId, storageId: args.storageId },
    });
    return { recorded: true };
  },
});

/**
 * Delete the staged blob and clear the record (the run's end, P2). With
 * `runId`, only that run's own entry is cleared; without it, whatever entry is
 * there (the orphan sweep). A missing entry is a no-op, so a retry is safe.
 */
export const clearStagedBlob = internalMutation({
  args: { runId: v.optional(v.string()) },
  returns: v.object({ cleared: v.boolean() }),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("footballSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", COLLEGE_PASS))
      .first();
    const staged = row?.cfbdStagedBlob;
    if (!row || !staged) return { cleared: false };
    if (args.runId !== undefined && staged.runId !== args.runId) return { cleared: false };
    await deleteFile(ctx, staged.storageId);
    await ctx.db.patch(row._id, { cfbdStagedBlob: undefined });
    return { cleared: true };
  },
});
