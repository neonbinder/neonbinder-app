/**
 * NEO-1029 — the one check a card number passes before it is written over a
 * stored one: trimmed, never blank, never over `MAX_CARD_NUMBER_LENGTH`.
 * `selectorOptions.updateCardImpl` calls it; `cardEdits` calls it first, so a
 * bad number refuses the call before any card is touched. The refusal carries
 * the length and the limit, never the number.
 *
 * Pure.
 */

import { ConvexError } from "convex/values";
import { MAX_CARD_NUMBER_LENGTH } from "../../../lib/cards/card-number";

export const BLANK_CARD_NUMBER_REFUSAL = "A card needs a number.";

export function cleanCardNumberForWrite(raw: string): string {
  const number = raw.trim();
  if (number === "") throw new ConvexError(BLANK_CARD_NUMBER_REFUSAL);
  if (number.length > MAX_CARD_NUMBER_LENGTH) {
    throw new ConvexError(
      `Card number is ${number.length} characters; the limit is ${MAX_CARD_NUMBER_LENGTH}.`,
    );
  }
  return number;
}
