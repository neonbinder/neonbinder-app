/**
 * NEO-774 — dropping a card's `mayBeListed` hold from a MySlabs sync record.
 * One home for what `releaseMyslabsPosting` (the collector's "Not on MySlabs?
 * List it") and the connect/disconnect purge (which deletes the `posting` link
 * the hold stands for) both do, so the two cannot count differently.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

/** True for the lost-create hold on this card. */
function isHoldOn(cardId: Id<"cardChecklist">) {
  return (p: { cardId?: Id<"cardChecklist">; reason: string }) => p.cardId === cardId && p.reason === "mayBeListed";
}

/** Whether the sync record names this card `mayBeListed`. */
export function hasMyslabsHold(sync: Doc<"marketplaceListingSyncs">, cardId: Id<"cardChecklist">): boolean {
  return sync.problems.some(isHoldOn(cardId));
}

/**
 * Drops the card's `mayBeListed` problem from the record and recounts: the
 * stored total falls by what was dropped, and `skipped` (the drain counts
 * distinct cards with a problem, but the stored list is capped) falls by one
 * only when none of the card's other problems is in what is kept.
 */
export async function dropMyslabsHold(
  ctx: Pick<MutationCtx, "db">,
  sync: Doc<"marketplaceListingSyncs">,
  cardId: Id<"cardChecklist">,
  now: number,
): Promise<void> {
  const kept = sync.problems.filter((p) => !isHoldOn(cardId)(p));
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
