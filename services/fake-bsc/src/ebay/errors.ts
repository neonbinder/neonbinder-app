/**
 * eBay's error body (CONTRACT.md, "Fake eBay"): `{errors: [ErrorDetailV3]}`,
 * as every eBay REST API answers a refusal. NB reads `errors[].errorId`, and
 * logs `message`, `longMessage`, `parameters` and `inputRefIds`. The OpenAPI
 * contracts type this body inconsistently (the Inventory contract names the
 * bare Error object), so it is built here from eBay's error-handling guide.
 * Messages are fixed text: never an echo of the request.
 */

export interface EbayErrorDetail {
  errorId: number;
  domain: string;
  category: "REQUEST" | "BUSINESS" | "APPLICATION";
  message: string;
  longMessage?: string;
  parameters?: Array<{ name: string; value: string }>;
}

/** The ids the fake answers, with the text eBay uses for them where known. */
const KNOWN: Record<number, { domain: string; category: EbayErrorDetail["category"]; message: string }> = {
  1001: { domain: "OAuth", category: "REQUEST", message: "Invalid access token" },
  2004: { domain: "ACCESS", category: "REQUEST", message: "Invalid request" },
  20400: { domain: "API_ACCOUNT", category: "REQUEST", message: "Invalid request. A policy with this name already exists." },
  20403: { domain: "API_ACCOUNT", category: "REQUEST", message: "Invalid programType. The seller is not opted in to business policies." },
  20409: { domain: "API_ACCOUNT", category: "REQUEST", message: "The seller is already opted in to this program." },
  25001: { domain: "API_INVENTORY", category: "APPLICATION", message: "A system error has occurred." },
  25002: { domain: "API_INVENTORY", category: "REQUEST", message: "A user error has occurred." },
  25007: { domain: "API_INVENTORY", category: "REQUEST", message: "Please add at least one valid shipping service option to your listing." },
  // The sandbox capture of NEO-798 (2026-12-11): publishOffer of an item whose packageType is PADDED_BAGS, on a CALCULATED USPS policy.
  // The sandbox gave the same for MAILING_BOX (NEO-1182, 2027-01-01).
  25101: { domain: "API_INVENTORY", category: "REQUEST", message: "Invalid <ShippingPackage>." },
  25702: { domain: "API_INVENTORY", category: "REQUEST", message: "SKU could not be found." },
  // Production, seen on updateOffer of an offer whose publish had been refused (NEO-801); eBay documents it as a catch-all.
  25604: { domain: "API_INVENTORY", category: "REQUEST", message: "Seller Inventory Service can not publish the data. Availability not found." },
  25709: { domain: "API_INVENTORY", category: "REQUEST", message: "Invalid value for a field in the request." },
  25710: { domain: "API_INVENTORY", category: "REQUEST", message: "We didn't find the resource/entity you are requesting." },
  25713: { domain: "API_INVENTORY", category: "REQUEST", message: "This Offer is not available." },
  25717: { domain: "API_INVENTORY", category: "REQUEST", message: "imageUrls cannot be null or empty." },
  25803: { domain: "API_INVENTORY", category: "REQUEST", message: "merchantLocationKey already exists." },
  25804: { domain: "API_INVENTORY", category: "REQUEST", message: "Location not found." },
  // Sell Fulfillment, documented for an order id eBay does not know (UNVERIFIED on the sandbox).
  32100: { domain: "API_FULFILLMENT", category: "REQUEST", message: "Invalid order ID." },
  190011: { domain: "API_MEDIA", category: "REQUEST", message: "The image was not found." },
  190202: { domain: "API_MEDIA", category: "REQUEST", message: "The 'image' part of the request is missing or invalid." },
  195000: { domain: "API_NOTIFICATION", category: "REQUEST", message: "The public key was not found." },
  // Subscriptions (NEO-1118): ids from eBay's OpenAPI contract v1.6.7, message text the fake's own (UNVERIFIED).
  195006: { domain: "API_NOTIFICATION", category: "REQUEST", message: "Invalid or missing subscription status." },
  195007: { domain: "API_NOTIFICATION", category: "REQUEST", message: "Invalid or missing destination id." },
  195008: { domain: "API_NOTIFICATION", category: "REQUEST", message: "Invalid or missing schema version." },
  195009: { domain: "API_NOTIFICATION", category: "REQUEST", message: "Invalid or missing payload format." },
  195010: { domain: "API_NOTIFICATION", category: "REQUEST", message: "Invalid or missing delivery protocol." },
  195011: { domain: "API_NOTIFICATION", category: "REQUEST", message: "Not authorized for this topic." },
  195012: { domain: "API_NOTIFICATION", category: "BUSINESS", message: "The subscription already exists." },
  195013: { domain: "API_NOTIFICATION", category: "REQUEST", message: "The subscription was not found." },
  195015: { domain: "API_NOTIFICATION", category: "BUSINESS", message: "The destination is not enabled." },
  195027: { domain: "API_NOTIFICATION", category: "REQUEST", message: "Invalid or missing topic id." },
};

export function ebayErrorDetail(errorId: number, longMessage?: string): EbayErrorDetail {
  const k = KNOWN[errorId] ?? { domain: "API_FAKE", category: "REQUEST" as const, message: "A fault injected by the fake eBay." };
  return { errorId, domain: k.domain, category: k.category, message: k.message, ...(longMessage ? { longMessage } : {}) };
}

export function ebayErrorBody(errorIds: readonly number[], longMessage?: string): { errors: EbayErrorDetail[] } {
  return { errors: errorIds.map((id) => ebayErrorDetail(id, longMessage)) };
}

/** The 401 eBay answers a missing, expired or foreign access token. */
export const UNAUTHORIZED_BODY = {
  errors: [
    {
      errorId: 1001,
      domain: "OAuth",
      category: "REQUEST",
      message: "Invalid access token",
      longMessage: "Invalid access token. Check the value of the Authorization HTTP request header.",
    },
  ],
};
