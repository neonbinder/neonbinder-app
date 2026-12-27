/**
 * A set's stored BSC sync record as `bscListedOn` reads it
 * (`lib/collection/listed-on.ts`), and the two stored details that rule tells
 * apart. In its own module so `cardListedOn` and the take-down check
 * (`listingTakeDown`, NEO-973) read the record the same way. Pure and env-free.
 */
import type { Doc } from "../_generated/dataModel";
import type { BscSyncFacts } from "../../lib/collection/listed-on";

/** The problem stored for a photo refresh given up on (`listingDrain`). */
export const PHOTO_REFRESH_GAVE_UP_DETAIL =
  "NeonBinder couldn't send this card's new photo after several tries. Edit or replace the photo to try again.";
/** The problem stored for a `duplicate_sheet_row`; `bscListedOn` matches on it. */
export const DUPLICATE_SHEET_ROW_DETAIL =
  "BuySportsCards shows this card twice in one condition, so NeonBinder left it alone.";

export function bscSyncFactsOf(record: Doc<"marketplaceListingSyncs">): BscSyncFacts {
  return {
    lastSuccessAt: record.lastSuccessAt,
    status: record.status,
    problems: record.problems.map((p) => ({
      ...(p.cardId !== undefined ? { cardId: p.cardId } : {}),
      ...(p.platformCardId !== undefined ? { platformCardId: p.platformCardId } : {}),
      reason: p.reason,
      photoRefreshGaveUp: p.reason === "rejected" && p.detail === PHOTO_REFRESH_GAVE_UP_DETAIL,
      duplicateSheetRow: p.reason === "rejected" && p.detail === DUPLICATE_SHEET_ROW_DETAIL,
    })),
    problemsTotal: record.problemsTotal,
  };
}
