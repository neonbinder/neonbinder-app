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
  retryUnread?: boolean,
): Promise<void> {
  if (run.defaults?.grading !== undefined) return;
  try {
    await ctx.scheduler.runAfter(0, internal.priceGuide.queueRead, {
      ownerId: run.userId,
      checklistId,
      ...(run.defaults?.condition !== undefined ? { condition: run.defaults.condition } : {}),
      since: run.createdAt,
      ...(retryUnread ? { retryUnread } : {}),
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
  await scheduleRunReads(ctx, run._id);
}

async function scheduleRunReads(ctx: MutationCtx, runId: Id<"intakeRuns">, retryUnread?: boolean): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.priceGuide.queueRunReads, {
      runId,
      ...(retryUnread ? { retryUnread } : {}),
    });
  } catch (err) {
    logScheduleFailed("queueRunReads", err);
  }
}

/**
 * Queue reads in a run's new condition when its defaults change the condition,
 * or go from graded to raw: the run's checklist, or for a wide run those its
 * matched cards are on. A checklist tried but not read since the run started is
 * asked about again. `run` is the run before the change.
 */
export async function schedulePriceReadsOnDefaults(
  ctx: MutationCtx,
  run: Pick<Doc<"intakeRuns">, "_id" | "userId" | "defaults" | "createdAt" | "variantId">,
  defaults: Doc<"intakeRuns">["defaults"],
): Promise<void> {
  if (defaults?.grading !== undefined) return;
  if (run.defaults?.grading === undefined && run.defaults?.condition === defaults?.condition) return;
  if (run.variantId) return await schedulePriceRead(ctx, { ...run, defaults }, run.variantId, true);
  await scheduleRunReads(ctx, run._id, true);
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
 * more may remain. With `before`, only rows created before then.
 */
export async function clearPriceGuidePage(ctx: MutationCtx, ownerId: string, before?: number): Promise<number> {
  const until = before ?? Number.MAX_SAFE_INTEGER;
  const checklists = await ctx.db
    .query("priceGuideChecklists")
    .withIndex("by_owner_queued", (q) => q.eq("ownerId", ownerId))
    .filter((q) => q.lt(q.field("_creationTime"), until))
    .take(PRICE_GUIDE_CLEAR_ROWS);
  for (const row of checklists) await ctx.db.delete(row._id);
  const room = PRICE_GUIDE_CLEAR_ROWS - checklists.length;
  if (room === 0) return checklists.length;
  const values = await ctx.db
    .query("priceGuideValues")
    .withIndex("by_owner_card", (q) => q.eq("ownerId", ownerId))
    .filter((q) => q.lt(q.field("_creationTime"), until))
    .take(room);
  for (const row of values) await ctx.db.delete(row._id);
  return checklists.length + values.length;
}
