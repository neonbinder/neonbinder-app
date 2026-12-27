/**
 * NEO-973 — a boxed copy without a photo uses the one from the collector's
 * other raw copy of the same card in the same condition. Jason: "letting a
 * boxed copy without a photo use the one from your other raw copy of the same
 * card in the same condition... stock photos still wouldn't count."
 *
 * The LENDER is a copy that is not in a listed box (a binder or an in-person
 * box copy). It only ever supplies the listing's photos: never its quantity,
 * price, SKU or a hold, and it never makes a listing exist.
 *
 * "Same condition" is the exact NB condition, not a marketplace's grouping: a
 * Mint copy never lends to a Near Mint one, though a listing may hold both.
 * (Boxed copies still share photos within their listing's group.) Pure and
 * env-free.
 *
 * NEO-973, part 2 — when a photographed copy sells or is removed, `pickPhotoHeir`
 * names the boxed copy that takes its photos (`copyPhotos.passPhotosOn`).
 *
 * A distinct copy (`distinctCopies.isDistinctCopy`: a raw 1/1, or one with a
 * serial number) is one of a kind, and its photo shows which one. Jason: "we
 * should not use one serial numbered photo for a different listing. We should
 * however keep it as a stock photo." So it never lends or passes its photo on,
 * and never borrows or is given another copy's. On eBay and MySlabs it lists by
 * itself (NEO-979), so its photos serve no other boxed copy either; boxed
 * copies of one BuySportsCards row still share photos, and the stock photo path
 * is not this rule's.
 */
import type { NbCondition } from "./bscConditions";
import { isDistinctCopy } from "./distinctCopies";
import { oldestCopy, type AgedCopy } from "./listingCopyOrder";
import { hasListingCondition } from "./listingReadiness";

/** A copy as the lender rules read it. */
export interface LenderCopy {
  /** Its home is a LISTED box (`listingOutbox.listsOnMarketplaces`). */
  homeIsBox: boolean;
  graded: boolean;
  quantity: number;
  condition?: NbCondition;
  hasPhotos: boolean;
  serialNumber?: string;
  /** `isDistinctCopy`'s answer with the card's print run: one of a kind, so its photo is its own. */
  distinct?: boolean;
}

/**
 * One of a kind (see above). `distinct` is the answer with the card's print run
 * (the only way an unnumbered 1/1 is known); a copy read without it is still
 * answered for by its serial number.
 */
function isOwnItem(copy: { distinct?: boolean; serialNumber?: string }): boolean {
  return copy.distinct === true || isDistinctCopy({ graded: false, serialNumber: copy.serialNumber });
}

function isRawStock(copy: LenderCopy): copy is LenderCopy & { condition: NbCondition } {
  return (
    !copy.graded &&
    copy.condition !== undefined &&
    hasListingCondition(copy.condition) &&
    Number.isInteger(copy.quantity) &&
    copy.quantity >= 1
  );
}

/** A copy whose photos a boxed listing may use. */
export function canLendPhoto<T extends LenderCopy>(copy: T): copy is T & { condition: NbCondition } {
  return !copy.homeIsBox && copy.hasPhotos && !isOwnItem(copy) && isRawStock(copy);
}

/**
 * NEO-973: the copy that takes the photos of a departed one (sold or removed)
 * of this exact condition: the oldest boxed raw copy of it that is not one of a
 * kind, and only when no copy of that condition that is left supplies photos
 * to it (a boxed one supplies their listing, one outside the listed boxes is a
 * lender; a distinct copy supplies only itself). Null when no one needs them.
 * `copies` are the owner's remaining lines of the card. A serial-numbered
 * departed copy passes nothing on: the caller never asks for one
 * (`copyPhotos.lendingCondition`); a departed 1/1 finds no taker, as every raw
 * copy of its card is distinct.
 */
export function pickPhotoHeir<T extends AgedCopy & LenderCopy>(
  copies: readonly T[],
  condition: NbCondition,
): T["copyId"] | null {
  const same = copies.filter(isRawStock).filter((c) => c.condition === condition);
  if (same.some((c) => c.hasPhotos && !isOwnItem(c))) return null;
  return oldestCopy(same.filter((c) => c.homeIsBox && !isOwnItem(c)))?.copyId ?? null;
}

/**
 * The copy whose photos a listing shows: the oldest boxed copy that has
 * photos, else the oldest lender in the exact condition of one of them that
 * is not distinct, else none. `sortedBoxed` is the group's boxed copies, oldest
 * first; `lenders` are the group's `canLendPhoto` copies.
 */
export function pickPhotoCopy<
  T extends AgedCopy & { hasPhotos: boolean; condition?: NbCondition; serialNumber?: string; distinct?: boolean },
>(
  sortedBoxed: readonly T[],
  lenders: readonly T[] = [],
): T["copyId"] | null {
  const own = sortedBoxed.find((c) => c.hasPhotos);
  if (own) return own.copyId;
  const boxed = new Set(sortedBoxed.filter((c) => !isOwnItem(c)).map((c) => c.condition));
  return oldestCopy(lenders.filter((l) => boxed.has(l.condition)))?.copyId ?? null;
}

/**
 * Whether a change to this lender's photos (or to the lender itself) can
 * change a listing: a raw copy of its exact condition that is not distinct
 * sits in a listed box and none of that condition's boxed ordinary copies has
 * photos (a distinct copy's are its own listing's). A marketplace's wider group
 * may still have a boxed photo, but BSC's vintage sheets group by the exact
 * condition, so the card is queued either way. Reads the lender's condition
 * only, so it also answers for a copy whose photos or line are already gone.
 */
export function lenderReachesListing(
  lender: { condition: NbCondition },
  boxedCopies: readonly LenderCopy[],
): boolean {
  const same = boxedCopies
    .filter((c) => c.homeIsBox)
    .filter(isRawStock)
    .filter((c) => c.condition === lender.condition);
  const ordinary = same.filter((c) => !isOwnItem(c));
  return ordinary.length > 0 && !ordinary.some((c) => c.hasPhotos);
}
