/**
 * NEO-816 — the ONE rule for `selectorOptions.metadata.displayName`, the name
 * a collector sees for an insert or parallel in place of its full name.
 *
 * Operator-typed in the set attributes panel and blank until typed by hand:
 * never pre-filled, derived, copied down or written by a sync. Listing titles
 * never read it. Same shape as the short name's rule
 * (`normalizeListingShortName`, `listingShortName.ts`).
 *
 * Pure and dependency-light on purpose (`convex/values` only), so the SPA may
 * import the cap and the rule.
 */

import { ConvexError } from "convex/values";

/** Ceiling on a Display Name; a label is a short name, never a sentence. */
export const MAX_DISPLAY_NAME_LENGTH = 80;

/** The levels a Display Name may live on: an insert or a parallel. */
export const DISPLAY_NAME_LEVELS: ReadonlySet<string> = new Set(["insert", "parallel"]);

/**
 * Trim `raw` and return the Display Name to store, or `undefined` when it is
 * blank: `""` is never stored.
 *
 * Throws a STRING `ConvexError` (the shape `userFacingMessage` shows
 * verbatim) for a line break, a control character or an invisible character,
 * or for a name over the ceiling.
 */
export function normalizeDisplayName(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  // Cc: C0/C1 controls; Zl/Zp: line and paragraph separators; Cf: format
  // characters (zero-widths, bidi controls, soft hyphen, BOM, tag characters).
  const forbidden = trimmed.match(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  if (forbidden) {
    throw new ConvexError(
      /\p{Cf}/u.test(forbidden[0])
        ? "Display Name can't hold zero-width or invisible characters."
        : "Display Name can't hold line breaks or control characters.",
    );
  }
  if (trimmed.length > MAX_DISPLAY_NAME_LENGTH) {
    throw new ConvexError(`Display Name tops out at ${MAX_DISPLAY_NAME_LENGTH} characters.`);
  }
  return trimmed;
}

/**
 * The Display Name a row carries, or `undefined`: only an insert or parallel
 * row has one, and a blank is no name.
 */
export function typedDisplayName(
  row: { level: string; metadata?: { displayName?: string } | undefined } | null | undefined,
): string | undefined {
  if (!row || !DISPLAY_NAME_LEVELS.has(row.level)) return undefined;
  const name = row.metadata?.displayName?.trim();
  return name ? name : undefined;
}
