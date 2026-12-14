/**
 * NEO-810 — a carrier's own tracking page for a tracking number.
 *
 * Browser-safe and env-free: the Convex read (`publicTracking.scanPage`) picks
 * the carrier and the buyer's page builds the link from it, so both import the
 * one set of shapes and the one set of URLs.
 *
 * The carrier is, in order:
 *   1. the one the marketplace named (eBay's `shippingCarrierCode`, stored on
 *      the order): `usps | ups | fedex | dhl`;
 *   2. none, when the marketplace named a carrier NB has no page for
 *      (stored `other`). A stated carrier holds back a guess (CLAUDE.md rule 8);
 *   3. else NB's guess from the number's shape (`guessCarrier`). BSC and
 *      MySlabs name no carrier. A guess is derived at read time and never stored.
 */

/** The carriers NB can link to. */
export type TrackingCarrier = "usps" | "ups" | "fedex" | "dhl";

/** The carrier as stored on an order's shipment: a marketplace's own word, `other` when NB has no page for it. */
export type StoredShipmentCarrier = TrackingCarrier | "other";

/** Uppercase, no whitespace: the form every shape below is written against. */
function normaliseNumber(number: string): string {
  return number.toUpperCase().replace(/\s+/g, "");
}

const SHAPES: ReadonlyArray<{ carrier: TrackingCarrier; re: RegExp }> = [
  // USPS: IMpb 91-95 prefix (20-22 digits), the same behind a ZIP routing prefix
  // (420 + 5, optionally +4), and the S10 form ("EA123456789US").
  { carrier: "usps", re: /^9[1-5]\d{18,20}$/ },
  { carrier: "usps", re: /^420\d{5}(\d{4})?9[1-5]\d{18,20}$/ },
  { carrier: "usps", re: /^[A-Z]{2}\d{9}US$/ },
  // UPS: "1Z" + 16.
  { carrier: "ups", re: /^1Z[0-9A-Z]{16}$/ },
  // FedEx: Express 12, Ground 15, SmartPost/Ground 96 + 20.
  { carrier: "fedex", re: /^\d{12}$/ },
  { carrier: "fedex", re: /^\d{15}$/ },
  { carrier: "fedex", re: /^96\d{20}$/ },
  // DHL Express: 10 digits.
  { carrier: "dhl", re: /^\d{10}$/ },
];

/**
 * The carrier a tracking number's shape names, or `undefined` when no shape
 * fits or more than one carrier's shape does (a tie is never given to the
 * first candidate).
 */
export function guessCarrier(number: string): TrackingCarrier | undefined {
  const text = normaliseNumber(number);
  const hits = new Set<TrackingCarrier>();
  for (const { carrier, re } of SHAPES) {
    if (re.test(text)) hits.add(carrier);
  }
  if (hits.size !== 1) return undefined;
  return [...hits][0];
}

/**
 * The carrier to show for a shipment: the marketplace's own when it named one
 * NB can link (`other` means none, and is never guessed over), else the guess.
 */
export function resolveCarrier(
  stored: StoredShipmentCarrier | undefined,
  number: string,
): TrackingCarrier | undefined {
  if (stored === "other") return undefined;
  if (stored !== undefined) return stored;
  return guessCarrier(number);
}

/** The carrier's own tracking page for a number. */
export function carrierTrackingUrl(carrier: TrackingCarrier, number: string): string {
  const n = encodeURIComponent(normaliseNumber(number));
  switch (carrier) {
    case "usps":
      return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`;
    case "ups":
      return `https://www.ups.com/track?tracknum=${n}`;
    case "fedex":
      return `https://www.fedex.com/fedextrack/?trknbr=${n}`;
    case "dhl":
      return `https://www.dhl.com/us-en/home/tracking/tracking-express.html?submit=1&tracking-id=${n}`;
  }
}

/** The carrier's name as the page shows it. */
export function carrierLabel(carrier: TrackingCarrier): string {
  switch (carrier) {
    case "usps":
      return "USPS";
    case "ups":
      return "UPS";
    case "fedex":
      return "FedEx";
    case "dhl":
      return "DHL";
  }
}
