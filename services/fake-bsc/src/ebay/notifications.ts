/**
 * The fake eBay's Commerce Notification API (NEO-1118, CONTRACT.md "Order
 * notices"): two topics (ORDER_CONFIRMATION and, NEO-1124,
 * ITEM_MARKED_SHIPPED), one destination id, one subscription per seller and
 * topic, and the signed notices a test control asks for. Modelled from eBay's OpenAPI contract v1.6.7; nothing here has
 * been captured from real eBay yet (UNVERIFIED in CONTRACT.md). One shape has
 * been observed: the shipped notice's `data.itemMarkedShipped` wrapper.
 *
 * The destination itself (config, createDestination) is not modelled: the app
 * never calls it, only the recorder's `ebay-notice setup` does, on real eBay.
 */
import { randomUUID } from "node:crypto";
import { ebayErrorBody } from "./errors";
import { SHIPPING_SCOPE } from "./oauth";
import type { EbaySellerState, EbaySubscription } from "./state";

export const EBAY_ORDER_TOPIC_ID = "ORDER_CONFIRMATION";
export const EBAY_SHIPPED_TOPIC_ID = "ITEM_MARKED_SHIPPED";
export type EbayTopicId = typeof EBAY_ORDER_TOPIC_ID | typeof EBAY_SHIPPED_TOPIC_ID;
const TOPIC_DESCRIPTIONS: Record<EbayTopicId, string> = {
  [EBAY_ORDER_TOPIC_ID]: "An order was confirmed (fake eBay).",
  [EBAY_SHIPPED_TOPIC_ID]: "An item was marked shipped (fake eBay).",
};
export function isEbayTopicId(v: unknown): v is EbayTopicId {
  return v === EBAY_ORDER_TOPIC_ID || v === EBAY_SHIPPED_TOPIC_ID;
}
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
  if (!isEbayTopicId(topicId)) return null;
  return {
    status: 200,
    // `authorizationScopes` and `context` are left out until a real capture says what they hold.
    body: {
      topicId,
      description: TOPIC_DESCRIPTIONS[topicId],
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

export function createSubscription(s: EbaySellerState, body: unknown, now: number, scopes?: readonly string[]): NotificationAnswer {
  const b = isObj(body) ? body : {};
  if (!isEbayTopicId(b.topicId)) return err(400, 195027);
  if (b.topicId === EBAY_SHIPPED_TOPIC_ID && !scopes?.includes(SHIPPING_SCOPE)) return err(403, 195011);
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

type NoticeBody = { ok: true; body: string } | { ok: false; status: 404 | 409; error: string };

const hasEnabled = (s: EbaySellerState, topicId: EbayTopicId): boolean => [...s.subscriptions.values()].some((x) => x.topicId === topicId && x.status === "ENABLED");
const noSubscription = (topicId: EbayTopicId): NoticeBody => ({ ok: false, status: 409, error: `the seller has no ENABLED ${topicId} subscription` });

/**
 * The ORDER_CONFIRMATION notice for one of the seller's orders, as the exact
 * JSON string to be signed. Refused (409) unless the seller has an ENABLED
 * subscription, as eBay sends nothing without one.
 */
export function orderNoticeBody(s: EbaySellerState, orderId: string, now: number): NoticeBody {
  if (!hasEnabled(s, EBAY_ORDER_TOPIC_ID)) return noSubscription(EBAY_ORDER_TOPIC_ID);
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

/**
 * The ITEM_MARKED_SHIPPED notice (NEO-1124) for a FULFILLED order, under the
 * same subscription rule as the order notice. It names one line (the order's
 * first) and its latest shipping fulfilment. Its fields sit in
 * `data.itemMarkedShipped`: that wrapper is observed on production
 * (2026-12-31); the field names inside it are from eBay's published spec and
 * UNVERIFIED. There is no `data.user`: `publicUserId` is the id
 * ORDER_CONFIRMATION carries as `data.user.userId`.
 * An order injected as FULFILLED has no fulfilment: tracking and carrier are
 * empty and it shipped when it was last modified.
 */
export function shippedNoticeBody(s: EbaySellerState, orderId: string, now: number): NoticeBody {
  if (!hasEnabled(s, EBAY_SHIPPED_TOPIC_ID)) return noSubscription(EBAY_SHIPPED_TOPIC_ID);
  const order = s.orders.get(orderId);
  if (!order) return { ok: false, status: 404, error: "unknown order" };
  if (order.fulfillmentStatus !== "FULFILLED") return { ok: false, status: 409, error: "the order is not FULFILLED" };
  const line = order.lines[0];
  const shipment = order.fulfillments[order.fulfillments.length - 1];
  const shippedDate = shipment?.shippedDate ?? order.lastModifiedDate;
  return {
    ok: true,
    body: JSON.stringify({
      metadata: { topic: EBAY_SHIPPED_TOPIC_ID, schemaVersion: EBAY_ORDER_NOTICE_SCHEMA_VERSION, deprecated: false },
      notification: {
        notificationId: randomUUID(),
        eventDate: shippedDate,
        publishDate: new Date(now).toISOString(),
        publishAttemptCount: 1,
        data: {
          itemMarkedShipped: {
            publicUserId: s.userId,
            username: s.username,
            orderId: order.orderId,
            lineItemId: line.lineItemId,
            itemId: line.legacyItemId,
            transactionId: line.lineItemId,
            trackingNumber: shipment?.shipmentTrackingNumber ?? "",
            carrier: shipment?.shippingCarrierCode ?? "",
            shippedDate,
          },
        },
      },
    }),
  };
}
