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
 *   - The date the label was bought (`purchasedAt`) and the seller's public
 *     store identity, so a buyer waiting on several envelopes can tell which
 *     one a link is for: the name (`displayName`, else `username`) and logo
 *     (`photoUrl`) from the seller's `publicProfiles` row, which is public on
 *     `/u/<username>` already. Nothing else of the profile, and the username is never rendered as a link.
 *   - Never the zip, country, recipient name or address, tracking code,
 *     postage cost, weight, owner, estimated delivery or any other date, and
 *     never EasyPost's `publicTrackingUrl` (it arrives in a webhook body, so
 *     a seller can forge it).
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
 *  5. Filter the free text at THIS read, never at storage. A scan's message,
 *     city and state come from a webhook body a seller can forge, so each is
 *     normalised and held to a closed character set, and a message that looks
 *     like a link, an address or a phone number is replaced by the words for
 *     its scan status. The status is mapped onto a closed set of literals, so
 *     a forged one reads as absent.
 *
 * Only stored scans are read: a buyer's view never triggers a refresh. The
 * live query picks up whatever the webhooks write.
 */

import { v } from "convex/values";
import { query } from "./_generated/server";
import { SCAN_PAGE_TOKEN_RE } from "../lib/shipping/scan-page-link";
import { describeTrackingStatus } from "../lib/shipping/tracking-status";

/**
 * The statuses a buyer's page can be told: the keys of `STATUS_WORDS` in
 * `lib/shipping/tracking-status.ts`, which the page maps to words. Anything
 * else the row holds reads as absent.
 */
export const PUBLIC_TRACKING_STATUSES = [
  "unknown",
  "pre_transit",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "available_for_pickup",
  "return_to_sender",
  "failure",
  "error",
  "cancelled",
] as const;

export type PublicTrackingStatus = (typeof PUBLIC_TRACKING_STATUSES)[number];

export const publicTrackingStatusValidator = v.union(
  v.literal("unknown"),
  v.literal("pre_transit"),
  v.literal("in_transit"),
  v.literal("out_for_delivery"),
  v.literal("delivered"),
  v.literal("available_for_pickup"),
  v.literal("return_to_sender"),
  v.literal("failure"),
  v.literal("error"),
  v.literal("cancelled"),
);

function toPublicStatus(status: string | undefined): PublicTrackingStatus | undefined {
  const key = status?.trim().toLowerCase();
  return PUBLIC_TRACKING_STATUSES.find((known) => known === key);
}

/** A dotted domain-shape: `evil.com`. The message and the city both refuse it. */
const DOMAIN_SHAPE_RE = /[A-Za-z0-9-]{2,}\.[A-Za-z]{2,}(?![A-Za-z])/;

/**
 * A domain spaced out to dodge DOMAIN_SHAPE_RE. Two branches:
 *
 * - ` \.` (a space before a dot, "evil .com") is complete: any such text is refused.
 * - `\.\s*<ending>` (a dot, optional spaces, a TLD word, "evil. com") is a best-effort
 *   list of common endings, not a closed class. A spaced domain on an ending not listed
 *   here gets through. That leftover risk is accepted: refused text falls back to the
 *   status label, the character allowlist is closed (no `@`, `/` runs into a scheme,
 *   etc.), `://` and `www` are refused, and the page renders text only, never a link.
 *
 * The full TLD list is deliberately not used: it would refuse ordinary text after a
 * period ("Hub. In", "Left. To"). `to` and `me` are left off for the same reason, since
 * they refuse real USPS sentences such as "Delivery Attempted. To schedule redelivery".
 * The list is not to keep growing.
 */
const SPACED_DOMAIN_RE = / \.|\.\s*(?:com|net|org|io|co|us|info|biz|xyz|app|site|online|shop|link|ly|ru|cn|tk|top|click|ai|gg|cc|pw|de)\b/i;

/** A dotted-quad address: `192.168.0.1`. */
const IP_ADDRESS_RE = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;

const normalise = (text: string) => text.normalize("NFKC").replace(/\s+/g, " ").trim();

/**
 * A message is kept only if, once normalised, it is plain USPS wording: a
 * closed character set, no link, no domain (spaced out or not), no IP address,
 * no run of seven or more digits (a phone number or a tracking code). Otherwise the status's own words stand
 * in for it.
 */
function publicMessage(message: string, status: string): string {
  const text = normalise(message);
  if (
    /^[A-Za-z0-9 ,.'&()\/:-]{1,200}$/.test(text) &&
    !/:\/\/|\bwww\b/i.test(text) &&
    !DOMAIN_SHAPE_RE.test(text) &&
    !SPACED_DOMAIN_RE.test(text) &&
    !IP_ADDRESS_RE.test(text) &&
    !/\d(?:[\s().-]*\d){6,}/.test(text)
  ) {
    return text;
  }
  return describeTrackingStatus(status).label;
}

function publicCity(city: string | undefined): string | undefined {
  if (city === undefined) return undefined;
  const text = normalise(city);
  return /^[A-Za-z .'-]{1,40}$/.test(text) && !DOMAIN_SHAPE_RE.test(text) && !SPACED_DOMAIN_RE.test(text)
    ? text : undefined;
}

function publicState(state: string | undefined): string | undefined {
  if (state === undefined) return undefined;
  const text = state.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(text) ? text : undefined;
}

/** The scans, oldest first: the order Label History's timeline reads in (and the order the row stores them). */
const publicScanValidator = v.object({
  at: v.number(),
  message: v.string(),
  city: v.optional(v.string()),
  state: v.optional(v.string()),
});

/**
 * The seller's store identity: a name and, when the profile has one a page can
 * show, a logo. Never the userId, the username as a link, or any other field.
 */
const publicSellerValidator = v.object({
  name: v.string(),
  photoUrl: v.optional(v.string()),
});

/**
 * A logo is returned only in a shape `/u/<username>` would render: an uploaded
 * image (`https:`) or a staged one (`data:image/`). Anything else is omitted.
 */
function publicPhotoUrl(photoUrl: string | undefined): string | undefined {
  const url = photoUrl?.trim();
  return url !== undefined && /^(?:https:\/\/|data:image\/)/i.test(url) ? url : undefined;
}

export const scanPageValidator = v.union(
  v.null(),
  v.object({
    status: v.optional(publicTrackingStatusValidator),
    purchasedAt: v.number(),
    seller: v.optional(publicSellerValidator),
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
      .map((scan) => {
        const city = publicCity(scan.city);
        const state = publicState(scan.state);
        return {
          at: scan.at,
          message: publicMessage(scan.message, scan.status),
          ...(city !== undefined ? { city } : {}),
          ...(state !== undefined ? { state } : {}),
        };
      });

    const profile = await ctx.db
      .query("publicProfiles")
      .withIndex("by_user", (q) => q.eq("userId", row.userId))
      .first();
    const name = profile?.displayName?.trim() || profile?.username?.trim() || "";
    const photoUrl = publicPhotoUrl(profile?.photoUrl);

    const status = toPublicStatus(row.trackingStatus);
    return {
      ...(status !== undefined ? { status } : {}),
      purchasedAt: row.purchasedAt,
      ...(name !== "" ? { seller: { name, ...(photoUrl !== undefined ? { photoUrl } : {}) } } : {}),
      scans,
    };
  },
});
