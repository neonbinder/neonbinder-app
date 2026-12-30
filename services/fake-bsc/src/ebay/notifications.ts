/**
 * The fake eBay's Commerce Notification API (NEO-1118, CONTRACT.md "Order
 * notices"): one topic (ORDER_CONFIRMATION), one destination id, one
 * subscription per seller and topic, and the signed notice a test control
 * asks for. Modelled from eBay's OpenAPI contract v1.6.7; nothing here has
 * been captured from real eBay yet (UNVERIFIED in CONTRACT.md).
 *
 * The destination itself (config, createDestination) is not modelled: the app
 * never calls it, only the recorder's `ebay-notice setup` does, on real eBay.
 */
import { randomUUID } from "node:crypto";
import { ebayErrorBody } from "./errors";
import type { EbaySellerState, EbaySubscription } from "./state";

/** The one topic the fake knows. */
export const EBAY_ORDER_TOPIC_ID = "ORDER_CONFIRMATION";
export const EBAY_ORDER_NOTICE_SCHEMA_VERSION = "1.0";
/** The only destination id `createSubscription` accepts. Public on purpose, like the fake's app id. */
export const FAKE_EBAY_NOTIFICATION_DESTINATION_ID = "fa4e0000-0000-4000-8000-00000000de57";

const SUBSCRIPTION_PATH = "/commerce/notification/v1/subscription";

export interface NotificationAnswer {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

const err = (status: number, id: number): NotificationAnswer => ({ status, body: ebayErrorBody([id]) });
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** `GET topic/{topic_id}`, or null when the fake does not know the topic. */
export function topicAnswer(topicId: string): NotificationAnswer | null {
  if (topicId !== EBAY_ORDER_TOPIC_ID) return null;
  return {
    status: 200,
    // `authorizationScopes` and `context` are left out until a real capture says what they hold.
    body: {
      topicId: EBAY_ORDER_TOPIC_ID,
      description: "An order was confirmed (fake eBay).",
      status: "ENABLED",
      scope: "USER",
      filterable: false,
      supportedPayloads: [{ deliveryProtocol: "HTTPS", format: ["JSON"], schemaVersion: EBAY_ORDER_NOTICE_SCHEMA_VERSION, deprecated: false }],
    },
  };
}

export function listSubscriptions(s: EbaySellerState): NotificationAnswer {
  const subscriptions = [...s.subscriptions.values()].map((x) => ({
    subscriptionId: x.subscriptionId,
    topicId: x.topicId,
    destinationId: x.destinationId,
    status: x.status,
    creationDate: x.creationDate,
    payload: { deliveryProtocol: "HTTPS", format: "JSON", schemaVersion: x.schemaVersion },
  }));
  return { status: 200, body: { href: `${SUBSCRIPTION_PATH}?limit=20`, limit: 20, total: subscriptions.length, subscriptions } };
}

export function createSubscription(s: EbaySellerState, body: unknown, now: number): NotificationAnswer {
  const b = isObj(body) ? body : {};
  if (b.topicId !== EBAY_ORDER_TOPIC_ID) return err(400, 195027);
  if (b.destinationId !== FAKE_EBAY_NOTIFICATION_DESTINATION_ID) return err(400, 195007);
  if (b.status !== "ENABLED" && b.status !== "DISABLED") return err(400, 195006);
  const payload = isObj(b.payload) ? b.payload : {};
  if (payload.deliveryProtocol !== "HTTPS") return err(400, 195010);
  if (payload.format !== "JSON") return err(400, 195009);
  if (payload.schemaVersion !== EBAY_ORDER_NOTICE_SCHEMA_VERSION) return err(400, 195008);
  for (const x of s.subscriptions.values()) if (x.topicId === b.topicId) return err(409, 195012);
  const sub: EbaySubscription = {
    subscriptionId: randomUUID(),
    topicId: b.topicId,
    destinationId: b.destinationId,
    status: b.status,
    schemaVersion: payload.schemaVersion,
    creationDate: new Date(now).toISOString(),
  };
  s.subscriptions.set(sub.subscriptionId, sub);
  // A path on the fake, never an eBay host; the id is its last segment.
  return { status: 201, headers: { location: `/ebay/api${SUBSCRIPTION_PATH}/${sub.subscriptionId}` } };
}

export function enableSubscription(s: EbaySellerState, subscriptionId: string): NotificationAnswer {
  const sub = s.subscriptions.get(subscriptionId);
  if (!sub) return err(404, 195013);
  sub.status = "ENABLED";
  return { status: 204 };
}

export function deleteSubscription(s: EbaySellerState, subscriptionId: string): NotificationAnswer {
  return s.subscriptions.delete(subscriptionId) ? { status: 204 } : err(404, 195013);
}

/**
 * The ORDER_CONFIRMATION notice for one of the seller's orders, as the exact
 * JSON string to be signed. Refused (409) unless the seller has an ENABLED
 * subscription, as eBay sends nothing without one.
 */
export function orderNoticeBody(s: EbaySellerState, orderId: string, now: number): { ok: true; body: string } | { ok: false; status: 404 | 409; error: string } {
  const enabled = [...s.subscriptions.values()].some((x) => x.topicId === EBAY_ORDER_TOPIC_ID && x.status === "ENABLED");
  if (!enabled) return { ok: false, status: 409, error: `the seller has no ENABLED ${EBAY_ORDER_TOPIC_ID} subscription` };
  const order = s.orders.get(orderId);
  if (!order) return { ok: false, status: 404, error: "unknown order" };
  const sentAt = new Date(now).toISOString();
  return {
    ok: true,
    body: JSON.stringify({
      metadata: { topic: EBAY_ORDER_TOPIC_ID, schemaVersion: EBAY_ORDER_NOTICE_SCHEMA_VERSION, deprecated: false },
      notification: {
        notificationId: randomUUID(),
        eventDate: order.creationDate,
        publishDate: sentAt,
        publishAttemptCount: 1,
        data: {
          user: { userId: s.userId, username: s.username },
          order: {
            orderId: order.orderId,
            orderLineItems: order.lines.map((l) => ({ orderLineItemId: l.lineItemId, listingId: l.legacyItemId, quantity: l.quantity })),
          },
        },
      },
    }),
  };
}
