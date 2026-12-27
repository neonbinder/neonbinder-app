/**
 * NEO-976 — the queue a shared card photo waits on to be rendered as a stock
 * photo (`photoEdits.renderCatalogPhoto`).
 *
 * Kept in its own module for the reason placeholderPool.ts is: this is the only
 * file that touches `components.stockPhotoPool`.
 *
 * WHY IT EXISTS: a saved run can share hundreds of photos at once, each one
 * call on the FAST preprocess service. Nobody is waiting on them, so they get a
 * lane of their own rather than delay the photos (`intakePhotoPool`) or checks
 * (`intakeCheckPool`) a collector is watching.
 *
 * WHY THE WIDTH: background work, so two lanes where the FAST ceiling is large
 * (prod, 20) and one where it is small (dev and previews, 3).
 *
 * NO RETRIES BY DEFAULT: `renderCatalogPhoto` never throws and has its own
 * tries, so this pool's would never fire.
 */

import { Workpool } from "@convex-dev/workpool";
import { components } from "./_generated/api";
import { PREPROCESS_MAX_PARALLELISM } from "./preprocessCapacity";

/** The pool's width for a FAST ceiling: a tenth of it, one lane at least and two at most. */
export function stockPhotoParallelism(fastCeiling: number): number {
  return Math.min(2, Math.max(1, Math.floor(fastCeiling / 10)));
}

export const STOCK_PHOTO_MAX_PARALLELISM = stockPhotoParallelism(PREPROCESS_MAX_PARALLELISM);

export const stockPhotoPool = new Workpool(components.stockPhotoPool, {
  maxParallelism: STOCK_PHOTO_MAX_PARALLELISM,
  retryActionsByDefault: false,
});
