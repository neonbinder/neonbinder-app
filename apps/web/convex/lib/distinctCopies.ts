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

export function isDistinctCopy(copy: {
  graded: boolean;
  serialNumber?: string | null;
  /** The card's own print run (`cardChecklist.printRun`). */
  printRun?: number | null;
}): boolean {
  if (copy.graded) return false;
  return copy.printRun === 1 || (copy.serialNumber ?? "").trim().length > 0;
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
 *   - ordinary copies remain: they do, and each distinct copy lists by itself;
 *   - only distinct copies remain and it is out there: the copy it pictures.
 *
 * A copy with a live listing of its own is never handed a second one: leave it
 * out of `distinct`. With none left the card's listing comes down.
 */
export function keeperOfCardListing(input: {
  ownerCopyId: string | null;
  /** The listing is up (or being made), so it is worth handing on. */
  out: boolean;
  hasShared: boolean;
  /** The distinct copies with no live listing of their own. */
  distinct: readonly PicturedCopy[];
  /** Whether the listing carries this copy's photos, when NB can tell. */
  isPictured?: (copyId: string) => boolean;
}): { copyId: string | null; sharedMoves: boolean } {
  if (input.ownerCopyId !== null) return { copyId: input.ownerCopyId, sharedMoves: true };
  if (input.hasShared || !input.out) return { copyId: null, sharedMoves: false };
  const pictured = input.distinct.find((c) => input.isPictured?.(c.copyId));
  const keeper = pictured ?? [...input.distinct].sort(comparePicturedFirst)[0];
  return { copyId: keeper?.copyId ?? null, sharedMoves: false };
}

/**
 * The copies a sale takes on a card's listing no copy owns yet, when some of the
 * matching copies are distinct. Ordinary copies are what such a listing stands
 * for, so a distinct one is taken only when the listing pictured it, or when
 * there are only distinct ones (a listing made before NEO-979, not synced since).
 */
export function chooseUnownedSaleCopies(
  copies: ReadonlyArray<PicturedCopy & { quantity: number; distinct: boolean; pictured: boolean }>,
  sold: number,
): { decrements: Array<{ copyId: string; by: number }>; shortfall: number } {
  if (!Number.isInteger(sold) || sold < 1) return { decrements: [], shortfall: 0 };
  const inStock = copies.filter((c) => Number.isInteger(c.quantity) && c.quantity > 0);
  const hasOrdinary = inStock.some((c) => !c.distinct);
  const sorted = inStock
    .filter((c) => !hasOrdinary || !c.distinct || c.pictured)
    .sort((a, b) => (a.pictured !== b.pictured ? (a.pictured ? -1 : 1) : comparePicturedFirst(a, b)));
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
