/**
 * Dropping some of one card's problems from a variant's sync record and
 * recounting it. One home for NEO-774's `mayBeListed` hold (`lib/myslabsHold`)
 * and NEO-982's "I fixed it" (`stuckListings.markFixed`), so the two cannot
 * count differently.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export type SyncProblemRow = Doc<"marketplaceListingSyncs">["problems"][number];

/**
 * Drops the card's problems that `matches` picks and recounts: the stored
 * total falls by what was dropped, and `skipped` (the drain counts distinct
 * cards with a problem, but the stored list is capped) falls by one only when
 * none of the card's other problems is in what is kept.
 */
export async function dropCardProblems(
  ctx: Pick<MutationCtx, "db">,
  sync: Doc<"marketplaceListingSyncs">,
  cardId: Id<"cardChecklist">,
  matches: (problem: SyncProblemRow) => boolean,
  now: number,
): Promise<void> {
  const kept = sync.problems.filter((p) => !(p.cardId === cardId && matches(p)));
  const dropped = sync.problems.length - kept.length;
  await ctx.db.patch(sync._id, {
    problems: kept,
    ...(sync.problemsTotal !== undefined ? { problemsTotal: Math.max(0, sync.problemsTotal - dropped) } : {}),
    ...(sync.counts
      ? { counts: { ...sync.counts, skipped: Math.max(0, sync.counts.skipped - (kept.some((p) => p.cardId === cardId) ? 0 : 1)) } }
      : {}),
    lastUpdated: now,
  });
}
