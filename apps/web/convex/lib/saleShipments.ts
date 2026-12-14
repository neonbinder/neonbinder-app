/**
 * NEO-810 — what NB keeps of the shipments a marketplace reports for an order
 * (`marketplaceSales.shipments`): the tracking number, the carrier only when
 * the marketplace names one, and when it shipped when the marketplace says.
 * Pure and env-free; the three parsers (`bscOrders`, `ebayListing`,
 * `adapters/myslabsSeller`) share it so the bounds are one rule.
 *
 * Never read: a buyer address, name or email, or BSC's `shippingLabel`.
 */

/** The most shipments one order stores; the rest are dropped, never merged. */
export const SALE_SHIPMENTS_MAX = 5;

/** A tracking number NB stores: 8 to 40 letters and digits. Anything else is dropped, never cut. */
const TRACKING_NUMBER = /^[A-Za-z0-9]{8,40}$/;

export type SaleShipmentCarrier = "usps" | "ups" | "fedex" | "dhl" | "other";

/** Same shape as `saleShipmentValidator` (schema.ts). */
export interface SaleShipment {
  trackingNumber: string;
  /** Only when the marketplace names one; a guess is never stored. */
  carrier?: SaleShipmentCarrier;
  shippedAt?: number;
}

/** The tracking number when it is a string within the allowed shape, else null. */
export function readTrackingNumber(value: unknown): string | null {
  return typeof value === "string" && TRACKING_NUMBER.test(value) ? value : null;
}

/** eBay's `shippingCarrierCode`, case-folded: the four named carriers, anything else `other`. Null when absent. */
export function carrierFromCode(value: unknown): SaleShipmentCarrier | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const folded = value.trim().toLowerCase();
  return folded === "usps" || folded === "ups" || folded === "fedex" || folded === "dhl" ? folded : "other";
}

/**
 * The list a parser hands the store: at most `SALE_SHIPMENTS_MAX`, and an
 * empty list is absent (`undefined`), so a read that found none never wipes
 * the numbers an earlier read stored.
 */
export function boundShipments(list: readonly SaleShipment[]): SaleShipment[] | undefined {
  const bounded = list.slice(0, SALE_SHIPMENTS_MAX);
  return bounded.length > 0 ? bounded : undefined;
}
