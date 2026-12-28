/**
 * NEO-774 — dropping a card's `mayBeListed` hold from a MySlabs sync record.
 * One home for what `releaseMyslabsPosting` (the collector's "Not on MySlabs?
 * List it") and the connect/disconnect purge (which deletes the `posting` link
 * the hold stands for) both do, so the two cannot count differently.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { dropCardProblems } from "./syncProblemDrop";

/** Whether the sync record names this card `mayBeListed`. */
export function hasMyslabsHold(sync: Doc<"marketplaceListingSyncs">, cardId: Id<"cardChecklist">): boolean {
  return sync.problems.some((p) => p.cardId === cardId && p.reason === "mayBeListed");
}

/** Drops the card's `mayBeListed` problem from the record and recounts (`dropCardProblems`). */
export async function dropMyslabsHold(
  ctx: Pick<MutationCtx, "db">,
  sync: Doc<"marketplaceListingSyncs">,
  cardId: Id<"cardChecklist">,
  now: number,
): Promise<void> {
  await dropCardProblems(ctx, sync, cardId, (p) => p.reason === "mayBeListed", now);
}
