/**
 * NEO-831 — the minimum price to print a QR sticker, a dealer's own setting.
 *
 * Jason, 2026-12-14: "most users are not going to spend the money and time on
 * QR codes for things that are less than a dollar ... lets put something in the
 * users profile that is "minimum price to print a QR" and default it to 90¢ and
 * that will allow the user to change it if they'd like to."
 *
 * Stored on `userProfiles.minStickerPriceCents` in cents; absent means the
 * default below. Pure and browser-safe: no Convex imports.
 */

/** What a dealer who never set one gets: 90 cents. */
export const DEFAULT_MIN_STICKER_PRICE_CENTS = 90;

/** `$0.90`: cents as the dealer reads them. */
export function centsAsDollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
