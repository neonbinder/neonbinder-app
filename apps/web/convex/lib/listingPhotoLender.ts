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
 */
import type { NbCondition } from "./bscConditions";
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
  return !copy.homeIsBox && copy.hasPhotos && isRawStock(copy);
}

/**
 * NEO-973: the copy that takes the photos of a departed one (sold or removed)
 * of this exact condition: the oldest boxed raw copy of it, and only when no
 * copy of that condition that is left has photos (a boxed one supplies its own
 * listing, one outside the listed boxes is a lender). Null when no one needs
 * them. `copies` are the owner's remaining lines of the card.
 */
export function pickPhotoHeir<T extends AgedCopy & LenderCopy>(
  copies: readonly T[],
  condition: NbCondition,
): T["copyId"] | null {
  const same = copies.filter(isRawStock).filter((c) => c.condition === condition);
  if (same.some((c) => c.hasPhotos)) return null;
  return oldestCopy(same.filter((c) => c.homeIsBox))?.copyId ?? null;
}

/**
 * The copy whose photos a listing shows: the oldest boxed copy that has
 * photos, else the oldest lender in the exact condition of one of them, else
 * none. `sortedBoxed` is the group's boxed copies, oldest first; `lenders` are
 * the group's `canLendPhoto` copies.
 */
export function pickPhotoCopy<T extends AgedCopy & { hasPhotos: boolean; condition?: NbCondition }>(
  sortedBoxed: readonly T[],
  lenders: readonly T[] = [],
): T["copyId"] | null {
  const own = sortedBoxed.find((c) => c.hasPhotos);
  if (own) return own.copyId;
  const boxed = new Set(sortedBoxed.map((c) => c.condition));
  return oldestCopy(lenders.filter((l) => boxed.has(l.condition)))?.copyId ?? null;
}

/**
 * Whether a change to this lender's photos (or to the lender itself) can
 * change a listing: a raw copy of its exact condition sits in a listed box and
 * none of those has photos. A marketplace's wider group may still have a
 * boxed photo, but BSC's vintage sheets group by the exact condition, so the
 * card is queued either way. Reads the lender's condition only, so it also
 * answers for a copy whose photos or line are already gone.
 */
export function lenderReachesListing(
  lender: { condition: NbCondition },
  boxedCopies: readonly LenderCopy[],
): boolean {
  const same = boxedCopies
    .filter((c) => c.homeIsBox)
    .filter(isRawStock)
    .filter((c) => c.condition === lender.condition);
  return same.length > 0 && !same.some((c) => c.hasPhotos);
}
