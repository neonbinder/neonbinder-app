/**
 * NEO-764 — the buyer's scan page link, `/track/<token>`.
 *
 * Browser-safe and env-free: the page, the Label History link and the Convex
 * query all import the one shape, so the three cannot disagree about what a
 * token looks like. The token is a bearer credential (16 random bytes as 22
 * base64url characters); see `labelPurchases.scanPageToken` in
 * `convex/schema.ts`.
 */

/** 22 base64url characters: 16 bytes, 128 bits. */
export const SCAN_PAGE_TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;

/** The in-app path for a token: `/track/<token>`. */
export function scanPagePath(token: string): string {
  return `/track/${token}`;
}

/** The full link a seller copies. `origin` is the page's own origin, so a preview copies a preview link. */
export function scanPageUrl(origin: string, token: string): string {
  return `${origin}${scanPagePath(token)}`;
}

/**
 * NEO-800 — the query parameter that carries the buyer's order number
 * (`/track/<token>?order=1234`). The page and the Convex read share it.
 */
export const PACKING_ORDER_PARAM = "order";

/** Longest order number the packing list read accepts, once normalised. */
export const PACKING_ORDER_MAX = 64;

/**
 * An order number as the buyer typed it, made ready to compare: trimmed, a
 * leading `#` dropped (the number's own sign, as in "#1234"), and held to 1-64
 * characters. Null when nothing is left or it is too long. The comparison
 * against a stored order number is case-insensitive and happens where the
 * orders are read (`publicTracking.packingList`).
 */
export function normalisePackingOrder(raw: string): string | null {
  const text = raw.trim().replace(/^#/, "").trim();
  return text.length >= 1 && text.length <= PACKING_ORDER_MAX ? text : null;
}
