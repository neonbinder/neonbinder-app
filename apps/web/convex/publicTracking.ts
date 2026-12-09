/**
 * NEO-764 — the buyer's scan page: the one anonymous read of a label's scans.
 *
 * PUBLIC BY INTENT. The anonymous caller is a buyer who was sent
 * `/track/<token>` by a seller and will never sign in. Nothing here loosens a
 * caller-scoped module, and nothing here writes.
 *
 * ## What a visitor can reach
 *
 *   - The status and the USPS scans of ONE `labelPurchases` row, the one whose
 *     `scanPageToken` they hold. The token is a bearer credential: 16 random
 *     bytes, 22 base64url characters (128 bits), minted at purchase.
 *   - Never the zip, country, recipient name or address, tracking code,
 *     postage cost, weight, owner, dates or estimated delivery, and never
 *     EasyPost's `publicTrackingUrl` (it arrives in a webhook body, so a
 *     seller can forge it).
 *
 * ## The steps the handler takes
 *
 *  1. Check the token's shape against `SCAN_PAGE_TOKEN_RE` before any read. A
 *     bad shape reads as not found.
 *  2. Look the row up through `by_scan_page_token` with `.first()`, never
 *     `.unique()`, so a duplicate could never turn into a throw.
 *  3. Answer the SAME `null` for a bad shape, an empty string and an unknown
 *     token. No throw and no `console.*`: the token never reaches a log or an
 *     error message.
 *  4. Build the answer field by field from an allowlist (`scanPageValidator`).
 *     Never a spread row.
 *
 * Only stored scans are read: a buyer's view never triggers a refresh. The
 * live query picks up whatever the webhooks write.
 */

import { v } from "convex/values";
import { query } from "./_generated/server";
import { SCAN_PAGE_TOKEN_RE } from "../lib/shipping/scan-page-link";

/** The scans, oldest first: the order Label History's timeline reads in (and the order the row stores them). */
const publicScanValidator = v.object({
  at: v.number(),
  message: v.string(),
  city: v.optional(v.string()),
  state: v.optional(v.string()),
});

export const scanPageValidator = v.union(
  v.null(),
  v.object({
    status: v.optional(v.string()),
    scans: v.array(publicScanValidator),
  }),
);

export const scanPage = query({
  args: { token: v.string() },
  returns: scanPageValidator,
  handler: async (ctx, args) => {
    if (!SCAN_PAGE_TOKEN_RE.test(args.token)) return null;

    const row = await ctx.db
      .query("labelPurchases")
      .withIndex("by_scan_page_token", (q) => q.eq("scanPageToken", args.token))
      .first();
    if (!row) return null;

    const scans = [...(row.scans ?? [])]
      .sort((a, b) => a.at - b.at)
      .map((scan) => ({
        at: scan.at,
        message: scan.message,
        ...(scan.city !== undefined ? { city: scan.city } : {}),
        ...(scan.state !== undefined ? { state: scan.state } : {}),
      }));

    return {
      ...(row.trackingStatus !== undefined ? { status: row.trackingStatus } : {}),
      scans,
    };
  },
});
