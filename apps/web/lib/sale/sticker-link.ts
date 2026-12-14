/**
 * NEO-831 — the link a card-show price sticker carries, and the one place that
 * decides its form.
 *
 * Everything the print test settles lives here, so the answer is a one-line
 * change to a constant: the link's form and the error correction level.
 * Nothing else reads the form:
 * the print engine sizes the code from the link's real length and level, and the
 * scanner takes either form, so stickers printed under one form keep working
 * after the switch.
 */

/** `full`: `https://neonbinder.io/u/<username>/sale?sku=<token>`; `short`: `https://neonbinder.io/s/<token>`. */
export const STICKER_LINK_FORM: "full" | "short" = "short";
/** The price sticker's error correction level. */
export const PRICE_STICKER_EC: "Q" | "H" = "H";

/** The host `/print/qr` writes its dollar-value links under (`app/print/qr/page.tsx`). */
const STICKER_HOST = "https://neonbinder.io";

/** A sticker token: 12 URL-safe characters (`convex/lib/inPersonSales.ts` holds the server's own). */
export const STICKER_TOKEN_RE = /^[A-Za-z0-9_-]{12}$/;

/** The link a sticker's code carries, in the form `STICKER_LINK_FORM` names. */
export function stickerUrl(username: string, token: string): string {
  return STICKER_LINK_FORM === "short"
    ? `${STICKER_HOST}/s/${token}`
    : `${STICKER_HOST}/u/${username}/sale?sku=${token}`;
}

/** The text `QrCodeSvg` draws in the centre: the bare digits, since it draws its own "$" (up to three digits), as the dollar-value QR does. */
export function priceCenterText(dollars: number): string {
  return String(dollars);
}

export type ScannedLink =
  | { kind: "sticker"; token: string; username?: string }
  | { kind: "amt"; dollars: number };

/**
 * What a scanned QR's text is: a sticker (either form, any host), a dollar-value
 * `?amt=` link (as `parseAmtFromUrl` reads it on the sale page), or neither.
 */
export function parseScannedLink(text: string): ScannedLink | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  const sku = url.searchParams.get("sku");
  if (sku && STICKER_TOKEN_RE.test(sku)) {
    const username = segments.length === 3 && segments[0] === "u" && segments[2] === "sale" ? decodeSegment(segments[1]) : undefined;
    return username ? { kind: "sticker", token: sku, username } : { kind: "sticker", token: sku };
  }
  if (segments.length === 2 && segments[0] === "s" && STICKER_TOKEN_RE.test(segments[1])) {
    return { kind: "sticker", token: segments[1] };
  }
  const amt = url.searchParams.get("amt");
  const amount = amt ? parseFloat(amt) : 0;
  if (!isNaN(amount) && amount > 0) return { kind: "amt", dollars: amount };
  return null;
}

function decodeSegment(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}
