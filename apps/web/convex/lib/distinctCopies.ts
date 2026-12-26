/**
 * NEO-979 — which raw copies are their own item, never a unit of a stack.
 *
 * Two copies of a 1/1 can only be different items (the "Slideshow of America"
 * 1/1s share one checklist row, each with another slide in it), and a copy with
 * its own serial number is the only 12/50 there is. So (Jason, 2026-12-26) a
 * raw copy of a card with a print run of 1, or one with a serial number, is
 * DISTINCT: on eBay and MySlabs it lists by itself, with its own photos, price
 * and title, and a sale of that listing takes that copy and no other. Every
 * other raw copy still counts in with its twins. A graded copy lists its own
 * way and is never distinct here.
 *
 * BuySportsCards lists against its own checklist, one row per card and
 * condition, so copies stay a quantity there (Jason): it never asks this file.
 *
 * Pure and env-free. NB data only.
 */
import { compareCopiesOldestFirst, type AgedCopy } from "./listingCopyOrder";
import { STACKED_NUMBERED_DETAIL, STACKED_ONE_OF_ONE_DETAIL } from "../../lib/collection/sync-report";

export function isDistinctCopy(copy: {
  graded: boolean;
  serialNumber?: string | null;
  /** The card's own print run (`cardChecklist.printRun`). */
  printRun?: number | null;
}): boolean {
  if (copy.graded) return false;
  return copy.printRun === 1 || (copy.serialNumber ?? "").trim().length > 0;
}

/** The `sharedTitle` detail for a distinct line holding more than one copy. */
export function stackedDetailOf(copy: { oneOfOne?: boolean; serialNumber?: string }): string {
  // Distinct with no serial number is a 1/1 by the rule above.
  return copy.oneOfOne || !copy.serialNumber?.trim() ? STACKED_ONE_OF_ONE_DETAIL : STACKED_NUMBERED_DETAIL;
}

export interface PicturedCopy extends AgedCopy {
  hasPhotos: boolean;
}

/** Whose photos a listing shared by several copies carried: a copy with photos first, then the oldest. */
export function comparePicturedFirst(a: PicturedCopy, b: PicturedCopy): number {
  if (a.hasPhotos !== b.hasPhotos) return a.hasPhotos ? -1 : 1;
  return compareCopiesOldestFirst(a, b);
}

/**
 * Who keeps the listing NB made for the CARD (before NEO-979 it stood for every
 * copy), so one already live is revised, never ended and listed again:
 *
 *   - it already belongs to a distinct copy (`ownerCopyId`): that copy, and
 *     ordinary copies of the card list under a second key (`sharedMoves`);
 *   - ordinary copies remain AND one of them has a photo: they do, and each
 *     distinct copy lists by itself;
 *   - ordinary copies remain with no photo of their own, and it is out there:
 *     the distinct copy it pictures takes it and they move to the second key,
 *     or the listing would keep that copy's photos beside its own listing;
 *   - only distinct copies remain and it is out there: the copy it pictures.
 *
 * A live listing whose stored pictures are none of theirs goes to none of
 * them: ordinary copies keep it, else it comes down and each lists by itself.
 * Pictured means its pictures are stored on the listing, or were the last sent
 * (a retaken or removed photo). With no ordinary copy, one distinct copy left
 * behind a listing of one, whose photos were not another copy's, takes it too.
 *
 * A copy with a live listing of its own is never handed a second one: leave it
 * out of `distinct`. With none left the card's listing comes down.
 */
export function keeperOfCardListing(input: {
  ownerCopyId: string | null;
  /** The listing is up (or being made), so it is worth handing on. */
  out: boolean;
  hasShared: boolean;
  /** Whether an ordinary copy behind the card's listing has a photo of its own. */
  sharedHasPhotos: boolean;
  /** The distinct copies with no live listing of their own. */
  distinct: readonly PicturedCopy[];
  /** Whether the listing carries this copy's photos, when NB can tell. */
  isPictured?: (copyId: string) => boolean;
  /** The listing is live and NB stored its pictures, so `isPictured` speaks for it. */
  onlyPictured?: boolean;
  /** How many the listing was last sent offering. */
  pushedQuantity?: number;
  /** The copy whose photos the listing carries, when NB knows. */
  photoCopyId?: string | null;
}): { copyId: string | null; sharedMoves: boolean } {
  if (input.ownerCopyId !== null) return { copyId: input.ownerCopyId, sharedMoves: true };
  const stays = { copyId: null, sharedMoves: false };
  if (!input.out || (input.hasShared && input.sharedHasPhotos)) return stays;
  const pictured =
    input.distinct.find((c) => input.isPictured?.(c.copyId)) ??
    input.distinct.find((c) => c.copyId === input.photoCopyId);
  const loneCopy =
    input.distinct.length === 1 &&
    input.pushedQuantity === 1 &&
    (!input.photoCopyId || input.photoCopyId === input.distinct[0].copyId);
  if (!pictured && input.onlyPictured && (input.hasShared || !loneCopy)) return stays;
  const keeper = pictured ?? [...input.distinct].sort(comparePicturedFirst)[0];
  // A copy with no photo is not pictured, so it takes nothing from ordinary copies.
  if (!keeper || (input.hasShared && !keeper.hasPhotos)) return stays;
  return { copyId: keeper.copyId, sharedMoves: input.hasShared };
}

export interface UnownedSaleCopy extends PicturedCopy {
  quantity: number;
  distinct: boolean;
  /** The listing that sold shows this copy. */
  pictured: boolean;
  /** Another of the owner's listings is this copy's, so this sale is not of it. */
  hasOwnListing: boolean;
}

/**
 * The copies a sale takes on a card's listing no copy owns yet, when some of the
 * matching copies are distinct: the pictured one first, then ordinary copies,
 * then distinct copies with no listing of their own. `ordinaryOnly` is a
 * listing made for ordinary copies (`NB4-`, MySlabs `-S`): a distinct copy
 * only when that listing shows it (a serial typed just before the sale). What
 * can't be taken is the shortfall (oversold).
 */
export function chooseUnownedSaleCopies(
  copies: ReadonlyArray<UnownedSaleCopy>,
  sold: number,
  { ordinaryOnly = false }: { ordinaryOnly?: boolean } = {},
): { decrements: Array<{ copyId: string; by: number }>; shortfall: number } {
  if (!Number.isInteger(sold) || sold < 1) return { decrements: [], shortfall: 0 };
  const sorted = copies
    .filter((c) => Number.isInteger(c.quantity) && c.quantity > 0)
    .filter((c) => !c.distinct || (!c.hasOwnListing && (!ordinaryOnly || c.pictured)))
    .sort((a, b) => {
      if (a.pictured !== b.pictured) return a.pictured ? -1 : 1;
      if (a.distinct !== b.distinct) return a.distinct ? 1 : -1;
      return comparePicturedFirst(a, b);
    });
  const decrements: Array<{ copyId: string; by: number }> = [];
  let remaining = sold;
  for (const copy of sorted) {
    if (remaining === 0) break;
    const by = Math.min(copy.quantity, remaining);
    decrements.push({ copyId: copy.copyId, by });
    remaining -= by;
  }
  return { decrements, shortfall: remaining };
}
