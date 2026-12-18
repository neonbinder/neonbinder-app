import { ArrowTopRightOnSquareIcon } from "@heroicons/react/24/outline";
import { useId } from "react";
import { CopyButton } from "@/components/primitives/CopyButton";
import { carrierLabel, carrierTrackingUrl, type TrackingCarrier } from "@/lib/shipping/carrier-links";
import { orderNumbersPhrase } from "@/lib/shipping/order-numbers";
import { TONE_CLASSES } from "./TrackingStatusPill";

/**
 * NEO-810 — an order's own shipping state, on the buyer's tracking page
 * (`/track/<token>` opened with the order's token, from the QR sticker in the
 * envelope).
 *
 * The seller's marketplace says where the order stands, and this card says it
 * the same way for every marketplace: preparing, shipped or cancelled. A shipped
 * order shows the day it shipped when the marketplace reports one, the tracking
 * number, and a link to the carrier's own tracking page, labelled with the
 * carrier's name. The link is there only when the carrier is known (the one the
 * marketplace named, else NB's guess from the number's shape, both decided in
 * `publicTracking.scanPage`); without one the number is shown and nothing is
 * linked. There is no buyer, address or price here: the answer carries none.
 *
 * NEO-903: eBay orders that ship on one tracking number arrive as one parcel, so
 * the heading names every one of them ("Orders A and B"); the answer's lines
 * already hold all of their cards. The state, date and tracking are the scanned
 * order's own (the same tracking number on every member).
 *
 * Words carry the state; the tone of the pill is a second channel.
 */

export type OrderShipState = "preparing" | "shipped" | "cancelled";

export interface OrderShipmentProps {
  orderNo: string;
  orderDate: number;
  shipState: OrderShipState;
  shippedAt?: number;
  tracking?: { number: string; carrier?: TrackingCarrier };
  /** NEO-903: every order that ships in the same parcel (this one too), in the order Sales names them; absent when it ships alone. */
  groupOrderNos?: string[];
}

/** The pill's words and tone, one place so the page's announcer says the same thing. */
export function describeShipState(state: OrderShipState): { label: string; tone: string } {
  switch (state) {
    case "shipped":
      return { label: "Shipped", tone: TONE_CLASSES.done };
    case "cancelled":
      return { label: "Cancelled", tone: TONE_CLASSES.warn };
    case "preparing":
      return { label: "Not marked shipped yet", tone: TONE_CLASSES.idle };
  }
}

function day(at: number) {
  const date = new Date(at);
  return <time dateTime={date.toISOString()}>{date.toLocaleDateString(undefined, { dateStyle: "medium" })}</time>;
}

export default function OrderShipment({
  orderNo,
  orderDate,
  shipState,
  shippedAt,
  tracking,
  groupOrderNos,
}: OrderShipmentProps) {
  const titleId = useId();
  const described = describeShipState(shipState);
  const shipped = shipState === "shipped";
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-4 rounded-lg border border-panel-rule bg-panel p-4 shadow-offset sm:p-5"
    >
      <div className="flex flex-col gap-0.5">
        <h2 id={titleId} className="wrap-anywhere text-lg font-semibold">
          {groupOrderNos && groupOrderNos.length > 1
            ? `Orders ${orderNumbersPhrase(groupOrderNos)}`
            : `Order ${orderNo}`}
        </h2>
        <p className="text-sm text-ink-3">Ordered {day(orderDate)}</p>
      </div>
      <p>
        <span className="sr-only">Shipping: </span>
        <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${described.tone}`}>
          {described.label}
        </span>
      </p>
      {shipped && (shippedAt !== undefined || tracking) && (
        <dl className="flex flex-col gap-3 text-sm">
          {shippedAt !== undefined && (
            <div className="flex flex-col gap-0.5">
              <dt className="text-ink-3">Shipped on</dt>
              <dd className="text-ink">{day(shippedAt)}</dd>
            </div>
          )}
          {tracking && (
            <div className="flex flex-col gap-0.5">
              <dt className="text-ink-3">Tracking number</dt>
              <dd className="flex items-center gap-1">
                <span className="wrap-anywhere select-all font-medium tabular-nums text-ink">{tracking.number}</span>
                <CopyButton value={tracking.number} label="tracking number" size="md" />
              </dd>
            </div>
          )}
        </dl>
      )}
      {shipped && tracking?.carrier && (
        <p>
          <a
            href={carrierTrackingUrl(tracking.carrier, tracking.number)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-sm text-sm font-semibold text-neon-blue-text underline underline-offset-4 focus-outline"
          >
            Track with {carrierLabel(tracking.carrier)}
            <ArrowTopRightOnSquareIcon aria-hidden="true" className="h-4 w-4" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </p>
      )}
    </section>
  );
}
