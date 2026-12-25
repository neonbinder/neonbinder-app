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
 * "Same condition" is each listing's own grouping: eBay's bucket, MySlabs'
 * condition letter, BSC's condition for the era. Pure and env-free.
 */
import type { NbCondition } from "./bscConditions";
import { ebayBucketOf } from "./ebayListing";
import { oldestCopy, type AgedCopy } from "./listingCopyOrder";
import { hasListingCondition } from "./listingReadiness";
import { myslabsConditionOf } from "./myslabsListing";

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
 * The copy whose photos a listing shows: the oldest boxed copy that has
 * photos, else the oldest lender, else none. `sortedBoxed` is oldest first;
 * `lenders` are the group's `canLendPhoto` copies.
 */
export function pickPhotoCopy<T extends AgedCopy & { hasPhotos: boolean }>(
  sortedBoxed: readonly T[],
  lenders: readonly T[] = [],
): T["copyId"] | null {
  return (sortedBoxed.find((c) => c.hasPhotos) ?? oldestCopy(lenders))?.copyId ?? null;
}

/**
 * Whether a change to this lender's photos (or to the lender itself) can
 * change a listing: under some marketplace's grouping its group has a raw copy
 * in a listed box and none of those has photos. Reads the lender's condition
 * only, so it also answers for a copy whose photos or line are already gone.
 */
export function lenderReachesListing(
  lender: { condition: NbCondition },
  boxedCopies: readonly LenderCopy[],
): boolean {
  const boxed = boxedCopies.filter((c) => c.homeIsBox).filter(isRawStock);
  // eBay's bucket (also BSC's modern grouping), MySlabs' letter, and the exact
  // condition (BSC vintage).
  const groupings: ReadonlyArray<(condition: NbCondition) => string> = [
    ebayBucketOf,
    myslabsConditionOf,
    (condition) => condition,
  ];
  return groupings.some((groupOf) => {
    const mine = groupOf(lender.condition);
    const group = boxed.filter((c) => groupOf(c.condition) === mine);
    return group.length > 0 && !group.some((c) => c.hasPhotos);
  });
}
