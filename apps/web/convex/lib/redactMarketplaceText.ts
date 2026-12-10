/**
 * NEO-762: the one redaction floor for a marketplace's own words before they
 * are stored on a card's sync problem (`detail`) or read back from it. Pure
 * and runtime-neutral (no "use node"), so both marketplaces' adapters
 * (`redactEbayText` in `adapters/ebaySeller.ts`, `myslabsErrorDetail` in
 * `adapters/myslabsSeller.ts`) hold their stored text to the same standard.
 *
 * `redactSensitive` takes out what could be the seller's data or a
 * credential: an email address, a copy-photo capability path, a bare
 * 32-hex token, any unbroken run of 33+ characters that is not a dotted
 * field path (a token, a URL, base64), any run of 33+ letters and digits
 * even inside a path, and any run of 5+ digits (a ZIP, a phone number, an
 * order or item id). Lone surrogates are dropped, so no stored value can be
 * an invalid Unicode string. The marketplace's own wording and field paths
 * such as `DomesticItemShippingService[0].shippingService` pass through.
 */

export const REDACTED = "[redacted]";

/** A dotted field path, optionally indexed: `A[0].b.c`. */
const FIELD_PATH = /^[A-Za-z0-9_.[\]]+$/;
const LONG_WORD = /[A-Za-z0-9_]{33,}/;

/** The placeholder a copy-photo capability token is replaced with. */
export const COPY_PHOTO_TOKEN_PLACEHOLDER = "<token>";

/** A copy-photo path carries a 32-hex capability token, with or without a scheme in front of it. */
const COPY_PHOTO_TOKEN = /copy-photo\/[0-9a-f]{32,}/gi;

export function redactSensitive(text: string): string {
  return text
    .replace(/\p{Cs}/gu, "")
    .replace(/\S+@\S+/g, REDACTED)
    .replace(COPY_PHOTO_TOKEN, `copy-photo/${COPY_PHOTO_TOKEN_PLACEHOLDER}`)
    .replace(/\S{33,}/g, (run) => (FIELD_PATH.test(run) && !LONG_WORD.test(run) ? run : REDACTED))
    .replace(/\b[0-9a-f]{32}\b/gi, REDACTED)
    .replace(/\d{5,}/g, REDACTED);
}

/** `text` cut to at most `max` code points, never inside a surrogate pair. */
export function cutCodePoints(text: string, max: number): string {
  return Array.from(text).slice(0, max).join("");
}

/**
 * A marketplace's text redacted (`redactSensitive`), whitespace collapsed
 * and capped to `max` code points ending in `…`. Null when nothing is left.
 */
export function redactMarketplaceText(raw: unknown, max: number): string | null {
  if (typeof raw !== "string") return null;
  // The pre-cut can split a surrogate pair; `redactSensitive` drops the half.
  const text = redactSensitive(raw.slice(0, 4 * max)).replace(/\s+/g, " ").trim();
  if (text === "") return null;
  return Array.from(text).length > max ? `${cutCodePoints(text, max - 1)}…` : text;
}
