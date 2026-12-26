/**
 * NEO-976 — stock photos that show what a version looks like
 * (`stockReferences`). This module is the table's ONLY writer (the global reset
 * aside).
 *
 * One row per card with a live front stock photo (`catalogCardPhotos`), filed
 * under the card's checklist, so the version check can compare a scan against
 * examples of each version. Only stock photos: a collector's private scan is
 * never one.
 *
 * The row is DERIVED from the card and its live front. `syncStockReference`
 * rebuilds it, so every write that changes either calls it in the same
 * transaction: a stock photo going live, replaced, edited, removed, undone,
 * swapped, approved or rejected (`catalogPhotos.ts`), the card deleted
 * (`cardRowDelete.ts`) and the card moved to another row (`setShapeMove.ts`).
 *
 * The rank (`STOCK_REFERENCE_RANK`), highest tried first:
 *   2 `reviewed`    an admin approved the photo, or added it;
 *   1 `unreviewed`  live, but no admin has reviewed it
 *                   (`catalogCardPhotos.needsReview`).
 * A photo still waiting for review (`submitted`) is not live, so it has no row.
 */

import type { Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import type { stockReferenceRankValidator } from "./schema";

export type StockReferenceRow = Doc<"stockReferences">;
export type StockReferenceRank = Infer<typeof stockReferenceRankValidator>;

/**
 * Make the card's row match its live front stock photo: written, re-pointed,
 * re-ranked, or deleted when there is none or the card is gone. Safe to call
 * for any card, any number of times.
 *
 * TODO(NEO-976 S2): a stub, so the callers can be wired first. It writes nothing yet.
 */
export async function syncStockReference(_ctx: MutationCtx, _cardId: Id<"cardChecklist">): Promise<void> {}
