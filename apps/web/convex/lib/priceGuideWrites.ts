/**
 * NEO-1098 — price guidance, the two hooks other modules call: queueing a
 * checklist's read from an Add Cards run, and dropping an owner's saved values.
 *
 * In `lib/` so `listingOutbox` and `intakeRuns` can use them without importing
 * `priceGuide`, which imports the drainer (a cycle).
 */
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

/** Rows one page of an owner's clear deletes, across both tables. */
export const PRICE_GUIDE_CLEAR_ROWS = 500;

/**
 * Queue a read of `checklistId`'s prices for an Add Cards run. Only schedules,
 * and never throws: a failure here must never delay or fail a run. A graded run
 * reads nothing. Whether anything is read at all is `priceGuide.queueRead`'s.
 */
export async function schedulePriceRead(
  ctx: MutationCtx,
  run: Pick<Doc<"intakeRuns">, "userId" | "defaults" | "createdAt">,
  checklistId: Id<"selectorOptions">,
): Promise<void> {
  if (run.defaults?.grading !== undefined) return;
  try {
    await ctx.scheduler.runAfter(0, internal.priceGuide.queueRead, {
      ownerId: run.userId,
      checklistId,
      ...(run.defaults?.condition !== undefined ? { condition: run.defaults.condition } : {}),
      since: run.createdAt,
    });
  } catch (err) {
    logScheduleFailed("queueRead", err);
  }
}

/**
 * The same for a run with cards matched, from its match sync. A run on one
 * checklist reads that one; a wide run's cards name their own checklists, which
 * `priceGuide.queueRunReads` reads in its own transaction, so the sync reads no
 * more than it did.
 */
export async function schedulePriceReadsOnMatch(
  ctx: MutationCtx,
  run: Pick<Doc<"intakeRuns">, "_id" | "userId" | "defaults" | "createdAt" | "variantId">,
  rows: ReadonlyArray<Pick<Doc<"intakeMatches">, "cardId">>,
): Promise<void> {
  if (run.defaults?.grading !== undefined) return;
  if (!rows.some((row) => row.cardId !== undefined)) return;
  if (run.variantId) return await schedulePriceRead(ctx, run, run.variantId);
  try {
    await ctx.scheduler.runAfter(0, internal.priceGuide.queueRunReads, { runId: run._id });
  } catch (err) {
    logScheduleFailed("queueRunReads", err);
  }
}

function logScheduleFailed(operation: string, err: unknown): void {
  console.warn(
    JSON.stringify({
      msg: "price_guide_schedule_failed",
      platform: "bsc",
      operation,
      error: err instanceof Error ? err.name : "unknown",
    }),
  );
}

/**
 * Deletes one page of the owner's price guidance, checklist rows first, then
 * values, and answers how many. A full page (`PRICE_GUIDE_CLEAR_ROWS`) means
 * more may remain.
 */
export async function clearPriceGuidePage(ctx: MutationCtx, ownerId: string): Promise<number> {
  const checklists = await ctx.db
    .query("priceGuideChecklists")
    .withIndex("by_owner_queued", (q) => q.eq("ownerId", ownerId))
    .take(PRICE_GUIDE_CLEAR_ROWS);
  for (const row of checklists) await ctx.db.delete(row._id);
  const room = PRICE_GUIDE_CLEAR_ROWS - checklists.length;
  if (room === 0) return checklists.length;
  const values = await ctx.db
    .query("priceGuideValues")
    .withIndex("by_owner_card", (q) => q.eq("ownerId", ownerId))
    .take(room);
  for (const row of values) await ctx.db.delete(row._id);
  return checklists.length + values.length;
}
