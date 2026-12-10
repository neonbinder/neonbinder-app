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
