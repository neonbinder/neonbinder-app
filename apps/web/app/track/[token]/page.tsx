import { useState, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { useParams } from "react-router";
import { api } from "@/convex/_generated/api";
import { Loading, PublicNotFound, Shell } from "@/components/modules/PublicShell";
import DeliveryRail from "@/components/modules/DeliveryRail";
import MailEnvelope from "@/components/modules/MailEnvelope";
import OrderShipment, { describeShipState } from "@/components/modules/OrderShipment";
import PackingList from "@/components/modules/PackingList";
import ScanHistory from "@/components/modules/ScanHistory";
import { sortScansOldestFirst } from "@/components/modules/ScanTimeline";
import TrackingStatusPill from "@/components/modules/TrackingStatusPill";
import { SCAN_PAGE_TOKEN_RE } from "@/lib/shipping/scan-page-link";
import { describeTrackingStatus } from "@/lib/shipping/tracking-status";

/**
 * NEO-764 — the buyer's scan page: `/track/<token>`, logged out, read-only.
 *
 * A seller sends this link in place of EasyPost's. It shows the letter as an
 * envelope (the seller's store, a stamp, a postmark from the first scan), a
 * four-stop progress rail, the scans by day (time, USPS's words, town) and one
 * note on what USPS scans mean, read live from the label row the webhooks
 * already fill. The answer comes from `convex/publicTracking.ts`, which returns only
 * those fields, plus the seller's public store name and logo and the day the
 * label was bought: no recipient, address, tracking number, cost or weight, so
 * nothing here can show one.
 *
 * The token is a bearer credential: it never reaches a log, a title or an
 * error, and a bad shape never reaches the query at all. Every dead end (a
 * mistyped link, an unknown token) is the same not-found screen. `noindex`
 * comes with the shared shell. The view is one URL, so a refresh or a pasted
 * link shows the same thing. NEO-800: the one thing a buyer can add to it is
 * `?order=<number>`, which opens that order's packing list under the scans
 * (`PackingList`); the scan timeline above it is unchanged.
 *
 * NEO-810: the same page and the same query also answer an order's own token
 * (the QR sticker a seller puts inside the envelope). The answer then carries
 * `order`, and the page adds the order's number and date, its shipping state
 * (`OrderShipment`: preparing, shipped with the tracking number and the
 * carrier's link, or cancelled) and its cards (`PackingList`, straight from
 * the answer). An order on no NB label has no label view: no rail, no scans. An
 * order on one of the seller's NB labels shows today's label view as well. A
 * label's token answers with no `order`, and the page is exactly what it was.
 *
 * NEO-903: eBay orders the seller shipped together (one tracking number) open
 * as one: the answer's `groupOrderNos` names every order (newest
 * first, as Sales does), the heading names all of them and the list holds every order's cards.
 */

/** A small line icon in a quiet tile, beside a note. Decorative. */
function NoteIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="mt-0.5 h-6 w-6 shrink-0 text-neon-blue-text"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

const NOTE_CARD = "flex gap-3 rounded-lg border border-panel-rule bg-panel p-4 shadow-offset";

/** What a buyer is told it is looking at, after the scans. Not shown for a problem. */
function Expectation() {
  return (
    <div className={NOTE_CARD}>
      <NoteIcon>
        <path d="M4 10a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v10H4z" />
        <path d="M12 6V3h3" />
        <path d="M9 20v-5h6v5" />
      </NoteIcon>
      <p className="text-sm text-ink-2">
        Heads up: USPS scans letters in their sorting machines, not at your mailbox. Once your post office marks it{" "}
        <span className="font-medium text-ink">out for delivery</span>, that&apos;s the last scan you&apos;ll get. Go
        check the mailbox!
      </p>
    </div>
  );
}

/**
 * Says the new status aloud when it changes while the page is open (a webhook
 * landing a scan), never on the first load: the page's own reading covers that.
 * The region is mounted empty and filled on a change.
 */
function StatusAnnouncer({ text }: { text: string }) {
  const [seen, setSeen] = useState(text);
  const [announcement, setAnnouncement] = useState("");
  if (text !== seen) {
    setSeen(text);
    setAnnouncement(text);
  }
  return (
    <div role="status" aria-live="polite" className="sr-only">
      {announcement}
    </div>
  );
}

export default function BuyerScanPage() {
  const { token = "" } = useParams<{ token: string }>();
  const wellFormed = SCAN_PAGE_TOKEN_RE.test(token);
  const page = useQuery(api.publicTracking.scanPage, wellFormed ? { token } : "skip");

  if (!wellFormed || page === null) {
    return (
      <Shell username="" title="Can't find that envelope" narrow>
        <PublicNotFound
          title="Can't find that envelope"
          message="This link isn't quite right. Ask your seller to send it again."
        />
      </Shell>
    );
  }

  if (page === undefined) {
    return (
      <Shell username="" narrow>
        <Loading />
      </Shell>
    );
  }

  const order = page.order;
  // The label view (envelope postmark, rail, scans) is there when the label is:
  // always for a label's token, and for an order only when it sits on one.
  const hasLabel = page.purchasedAt !== undefined;
  // A cancelled order has nothing in the mail: its label's status, rail and scans
  // are not shown even when the order sits on a label.
  const cancelled = order?.shipState === "cancelled";
  const showLabel = hasLabel && !cancelled;
  const scans = sortScansOldestFirst(page.scans);
  const described = describeTrackingStatus(page.status, "buyer");
  const problem = showLabel && described.tone === "warn";
  // The right-hand column holds the scans (or the no-scans note) and the "what
  // USPS scans mean" note. A problem with no scans leaves it empty, so it is not
  // rendered then and the left column takes the whole width.
  const hasScans = scans.length > 0;
  const rightColumn = !showLabel ? null : hasScans || !problem ? (
      <>
        {hasScans ? (
          <section className="flex flex-col gap-4 rounded-lg border border-panel-rule bg-panel p-4 shadow-offset sm:p-5">
            <h2 className="text-lg font-semibold">Every scan</h2>
            <ScanHistory scans={scans} />
          </section>
        ) : (
          <div className={NOTE_CARD}>
            <NoteIcon>
              <circle cx="12" cy="12" r="8.5" />
              <path d="M12 7.5V12l3 2" />
            </NoteIcon>
            <p className="text-sm text-ink-2">
              No scans yet. USPS usually scans a letter within a day or two of mailing. Check back tomorrow!
            </p>
          </div>
        )}
        {!problem && <Expectation />}
      </>
    ) : null;
  const shipping = order ? describeShipState(order.shipState) : undefined;
  // An order's token is scanned from the sticker after the envelope is open, so its
  // heading is about what came in it. A label's token keeps the mail wording.
  const storeName = page.seller?.name;
  const heading = order
    ? cancelled
      ? "This order was cancelled"
      : storeName
        ? `Your cards from ${storeName}`
        : "Here's what came in your envelope"
    : problem
      ? "Your envelope hit a snag"
      : "Your cards are in the mail";
  return (
    <Shell username="" title={order ? "Your order" : "Mail tracking"}>
      <article
        className={`grid grid-cols-[minmax(0,1fr)] gap-6 lg:gap-x-10 ${rightColumn ? "lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]" : "lg:mx-auto lg:w-full lg:max-w-2xl"}`}
      >
        <h1 className="text-2xl font-bold lg:col-span-full">{heading}</h1>
        <div className="flex flex-col gap-6">
          <MailEnvelope
            seller={page.seller}
            purchasedAt={showLabel ? page.purchasedAt : undefined}
            firstScan={showLabel ? scans[0] : undefined}
          />
          {showLabel && (
            <div className="flex flex-col gap-5 rounded-lg border border-panel-rule bg-panel p-3 shadow-offset min-[360px]:p-4 sm:p-5">
              <p>
                <span className="sr-only">Status: </span>
                <TrackingStatusPill status={page.status} audience="buyer" />
              </p>
              <DeliveryRail status={page.status} scanCount={scans.length} problem={problem} />
            </div>
          )}
          {order && (
            <OrderShipment
              orderNo={order.orderNo}
              orderDate={order.orderDate}
              shipState={order.shipState}
              shippedAt={order.shippedAt}
              tracking={order.tracking}
              groupOrderNos={order.groupOrderNos}
            />
          )}
          <StatusAnnouncer text={[showLabel && described.label, shipping?.label].filter(Boolean).join(". ")} />
        </div>
        {rightColumn && <div className="flex flex-col gap-6">{rightColumn}</div>}
        <PackingList token={token} order={order} />
      </article>
    </Shell>
  );
}
