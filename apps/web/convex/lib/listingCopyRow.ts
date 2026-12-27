/**
 * A stored copy line as the listing folds read it (`lib/ebayListing`,
 * `lib/myslabsListing`, `lib/bscSheetPlan`). One mapping, so the drain
 * (`listingDrain.variantCopiesPage`) and the take-down check
 * (`listingTakeDown`, NEO-973) fold the very same facts. Pure and env-free.
 */
import type { Doc, Id } from "../_generated/dataModel";
import { isDistinctCopy } from "./distinctCopies";
import type { MyslabsListingCopy } from "./myslabsListing";

/** Every fold's fields at once: a `MyslabsListingCopy` is the widest of them. */
export function listingCopyOf(
  row: Doc<"collectionCopies">,
  cardId: Id<"cardChecklist">,
  homeIsBox: boolean,
  /** The card's own print run: with it, a raw copy of a 1/1 is distinct (NEO-979). */
  printRun: number | undefined,
): MyslabsListingCopy & { distinct?: true; oneOfOne?: true } {
  const distinct = isDistinctCopy({ graded: row.grading !== undefined, serialNumber: row.serialNumber, printRun });
  return {
    ...(distinct ? { distinct: true as const } : {}),
    ...(distinct && printRun === 1 ? { oneOfOne: true as const } : {}),
    ...(row.listingLabel !== undefined ? { listingLabel: row.listingLabel } : {}),
    copyId: row._id,
    homeId: row.homeId,
    cardId,
    homeIsBox,
    graded: row.grading !== undefined,
    quantity: row.quantity,
    ...(row.condition !== undefined ? { condition: row.condition } : {}),
    ...(row.minPriceCents !== undefined ? { minPriceCents: row.minPriceCents } : {}),
    ...(row.acquiredOn !== undefined ? { acquiredOn: row.acquiredOn } : {}),
    creationTime: row._creationTime,
    hasPhotos: row.hasPhotos === true,
    ...(row.serialNumber !== undefined ? { serialNumber: row.serialNumber } : {}),
    ...(row.grading !== undefined ? { grading: row.grading } : {}),
  };
}
