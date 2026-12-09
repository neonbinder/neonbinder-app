/**
 * NEO-749 — a collector's MySlabs listing settings: their defaults, the shape
 * of the webhook token and URL. Pure: no I/O, no Convex imports, safe from any
 * runtime.
 *
 * Every setting is optional on `myslabsSellerSettings` and its absence IS its
 * default (Jason: the minimum "should default to $10", offers "should default
 * to on", shipping one amount defaulting to $0). The minimum offer is a percent
 * of the price, default 70 (Jason, 2026-12-08: "we said no minimum, but since
 * its required lets set as a percent. Default it to 70% and make it editable
 * in the MySlabs settings").
 */

/** The smallest price NB lists a card at on MySlabs when the collector set none: $10. */
export const MYSLABS_DEFAULT_MINIMUM_CENTS = 1000;
/** Offers are allowed unless the collector turned them off. */
export const MYSLABS_DEFAULT_ALLOW_OFFERS = true;
/** The one shipping amount NB sends on every slab unless the collector set one: $0. */
export const MYSLABS_DEFAULT_SHIPPING_CENTS = 0;
/** The lowest offer MySlabs will take, as a whole percent of the slab's price, unless the collector set one: 70. */
export const MYSLABS_DEFAULT_MINIMUM_OFFER_PERCENT = 70;

export interface MyslabsSettingsView {
  minimumCents: number;
  allowOffers: boolean;
  shippingCents: number;
  /** Whole percent of the price, 1 to 100. */
  minimumOfferPercent: number;
}

/** The four settings with defaults applied to whatever the owner's row (if any) holds. */
export function myslabsSettingsOf(
  row:
    | { minimumCents?: number; allowOffers?: boolean; shippingCents?: number; minimumOfferPercent?: number }
    | null
    | undefined,
): MyslabsSettingsView {
  return {
    minimumCents: row?.minimumCents ?? MYSLABS_DEFAULT_MINIMUM_CENTS,
    allowOffers: row?.allowOffers ?? MYSLABS_DEFAULT_ALLOW_OFFERS,
    shippingCents: row?.shippingCents ?? MYSLABS_DEFAULT_SHIPPING_CENTS,
    minimumOfferPercent: row?.minimumOfferPercent ?? MYSLABS_DEFAULT_MINIMUM_OFFER_PERCENT,
  };
}

/** A price or amount in whole cents: a safe integer, zero or more. */
export function isValidMyslabsCents(cents: number): boolean {
  return Number.isSafeInteger(cents) && cents >= 0;
}

/** A minimum offer percent: a whole number from 1 to 100. */
export function isValidMyslabsPercent(percent: number): boolean {
  return Number.isInteger(percent) && percent >= 1 && percent <= 100;
}

/** The webhook token's shape: base64url of 32 random bytes is 43 characters. */
export const MYSLABS_WEBHOOK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** 32 random bytes as 43 base64url characters (hand-rolled: only `crypto.getRandomValues`, which every Convex runtime has). */
export function newMyslabsWebhookToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const remaining = bytes.length - i;
    const b0 = bytes[i];
    const b1 = remaining > 1 ? bytes[i + 1] : 0;
    const b2 = remaining > 2 ? bytes[i + 2] : 0;
    out += BASE64URL[b0 >> 2];
    out += BASE64URL[((b0 & 0b11) << 4) | (b1 >> 4)];
    if (remaining > 1) out += BASE64URL[((b1 & 0b1111) << 2) | (b2 >> 6)];
    if (remaining > 2) out += BASE64URL[b2 & 0b111111];
  }
  return out;
}

/** The URL the owner pastes into MySlabs: `<convex site url>/webhooks/myslabs/<token>`; null when the site URL is unknown. */
export function myslabsWebhookUrl(siteUrl: string | undefined, token: string): string | null {
  const site = siteUrl?.trim().replace(/\/+$/, "");
  if (!site) return null;
  return `${site}/webhooks/myslabs/${token}`;
}
