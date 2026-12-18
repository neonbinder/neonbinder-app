import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowTopRightOnSquareIcon, PrinterIcon } from "@heroicons/react/24/outline";
import NeonButton from "@/components/modules/NeonButton";
import { ConfirmDialog } from "@/components/modules/confirm-dialog";
import { printOrderSticker, type StickerCaption } from "@/lib/print/order-sticker-html";
import { orderNumbersPhrase } from "@/lib/shipping/order-numbers";
import { scanPageUrl } from "@/lib/shipping/scan-page-link";
import { FOCUS } from "../../../prototypes/p1/ui";
import { SkeletonBars } from "../../catalog/Skeleton";
import { cardLabel } from "../../data/labels";
import { useCards, useListing, type ListingExtension } from "../../data/store";
import { useSearchParams } from "react-router";
import type { Card, CardId, EbaySetupView, ListingPlatform, Sale, SaleItem, SaleMember, SalePlatform } from "../../data/types";
import {
  BSC_NAME,
  PLATFORM_NAME,
  IN_PERSON_CLAIMED_METHOD_NAME,
  IN_PERSON_METHOD_NAME,
  SALE_VENUE_NAME,
  inPersonCancelWords,
  inPersonConfirmWords,
  inPersonGoneLine,
  inPersonGoneSentence,
  dollars,
  BSC_ORDER_DETAIL_URL,
  ebayOrderUrl,
  myslabsSlabUrl,
  orderDay,
  orderStatus,
  ordersUrl,
  saleCondition,
  saleItemProblem,
  SALE_PARAM,
  unmatchedSale,
} from "./copy";

/** The order the platforms read in, wherever more than one shows. */
const PLATFORM_ORDER: ListingPlatform[] = ["bsc", "ebay", "myslabs"];

/**
 * What the QR sticker's caption calls a marketplace where the Sales row's full name is
 * too wide for a 1 inch sticker (Jason: "BSC to conserve space"). Only the caption; the
 * rest of the screen keeps `PLATFORM_NAME`.
 */
const STICKER_PLATFORM_NAME: Partial<Record<SalePlatform, string>> = { bsc: "BSC" };

/** The orders an entry holds: its combined orders, or itself. */
function ordersOf(sale: Sale): SaleMember[] {
  return sale.combined?.orders ?? [sale];
}

/** A one-order link may carry any order of an entry's id (the Pick List links the order it knows). */
function holds(sale: Sale, id: string): boolean {
  return sale.id === id || (sale.combined?.orders.some((order) => order.id === id) ?? false);
}

/** How many more pages a one-order link loads looking for its order. */
const SEEK_PAGES = 10;

/** A store without eBay has no setup to read. */
const noEbaySetup = (): EbaySetupView | undefined => undefined;

/** A store that can't say how many copies of a waiting sale are gone shows no count. */
const noInPersonGone = (_when: {
  waitingKey: string;
  confirmOpens: number;
}): ReadonlyMap<string, { gone: number; copies: number }> | undefined => undefined;

/** "BuySportsCards", "BuySportsCards or eBay". */
function either(platforms: ListingPlatform[]): string {
  return platforms.map((p) => PLATFORM_NAME[p]).join(" or ");
}

/**
 * NEO-370 — the Sales tab on the inventory (`/inventory?tab=sales`): every
 * order the collector received, newest first, a page at a time ("Show more
 * sales" stays in place: paging is not a Back step). When a page lands, focus
 * moves to its first order and a quiet status says how many show.
 * Read-only: shipping and the pull list come later. Sales come in while the
 * sign-in is saved and the platform isn't paused; removing it stops them
 * (Profile).
 *
 * Each order shows its platform, number, day, the platform's status, its
 * total and its lines (the NB card when NB matched it, how many, the price
 * each). A line NB could not take out of the boxes says why, in plain words.
 * NEO-415: every platform's sales show together. An eBay order links to
 * itself in Seller Hub; BSC has no link to one order, so each BSC order links
 * to BSC's order-detail page, where its number is searched. Each platform the collector is
 * connected to (or has a sale from) gets its orders-page link up top.
 *
 * NEO-500: `?sorder=<sale id>` (the Pick List's link for a line NB couldn't
 * match) brings that order into view, marked, with focus on its heading;
 * an order past the first page loads more pages to reach it.
 *
 * NEO-520: every eBay line shows, listed by NB or not. A line with no NB
 * card is named by the listing's own title (never called a card), and an
 * order with such a line counts "items", not "cards".
 *
 * NEO-810: each order's header has "Print QR sticker": a 1 inch thermal sticker for
 * the envelope, whose code opens the order on the buyer's tracking page
 * (`/track/<token>`). The press asks the store for the order's token (made the
 * first time) and shop logo, then prints; it changes no URL. A store that
 * can't make one leaves the button out; a refusal says so beside the button.
 *
 * NEO-831: an in-person sale (a buyer at the seller's table, through a price
 * sticker) sits in the same list as "In person order <no>", with how the buyer
 * said they paid and, when the agreed total differs, the list total beside it.
 * It has no marketplace link and no QR sticker (nothing ships). A waiting one
 * ("Waiting for you") carries Confirm, which takes the cards out of the boxes
 * and queues the takedowns, and Not paid, which drops it; each reports in the
 * status line above the list (a dropped sale leaves the list, so the line can't
 * live in its row). Neither can be undone.
 *
 * NEO-903: eBay orders the seller shipped together (one tracking number) are one
 * entry: "eBay orders A and B", every order's lines under its own number, one
 * total after refunds (the server's `amount`) with the refund beside it, and one
 * "Print QR sticker" (its code opens the whole parcel). `?sorder=` finds the entry
 * by any of its orders. An order with a refund shows its net total and the refund.
 *
 * Hidden in a store with no listing (the demo): the page leaves the tab out.
 */
export default function SalesTab() {
  const listing = useListing();
  if (!listing) return null;
  return <Sales listing={listing} />;
}

function Sales({ listing }: { listing: ListingExtension }) {
  const page = listing.useSales();
  const settings = listing.useSettings();
  const useEbaySetup = listing.useEbaySetup ?? noEbaySetup;
  const sandbox = useEbaySetup()?.sandbox ?? false;
  // The sales waiting for the seller: the already-sold counts are read for these, on demand, not subscribed.
  const waitingKey = useMemo(
    () =>
      (page.sales ?? [])
        .filter((sale) => sale.inPerson?.pending)
        .map((sale) => sale.id)
        .sort()
        .join(","),
    [page.sales],
  );
  // Counts the Confirm dialogs raised: each one reads the counts afresh.
  const [confirmOpens, setConfirmOpens] = useState(0);
  const goneBy = (listing.useInPersonGone ?? noInPersonGone)({ waitingKey, confirmOpens });
  const listHeadingId = useId();
  // The platforms in play: connected ones, and any a sale came from.
  const platforms = useMemo(() => {
    const on = new Set<ListingPlatform>();
    for (const p of PLATFORM_ORDER) if (settings?.[p]?.connected) on.add(p);
    // NEO-831: an in-person sale is no marketplace, so it never adds a platform chip.
    for (const sale of page.sales ?? []) if (sale.platform !== "inPerson") on.add(sale.platform);
    return PLATFORM_ORDER.filter((p) => on.has(p));
  }, [settings, page.sales]);
  const cardIds = useMemo(() => {
    const ids = new Set<CardId>();
    for (const sale of page.sales ?? [])
      for (const order of ordersOf(sale)) for (const item of order.items) if (item.cardId) ids.add(item.cardId);
    return [...ids];
  }, [page.sales]);
  const cards = useCards(cardIds.length > 0 ? cardIds : null);
  const byId = useMemo(() => {
    const out = new Map<CardId, Card>();
    cards?.forEach((card, i) => {
      if (card) out.set(cardIds[i], card);
    });
    return out;
  }, [cards, cardIds]);

  // "Show more sales": where the new page starts, until it lands; then focus
  // its first order and say how many show. `sawLoading` tells a page that
  // brought nothing apart from a click the store has not answered yet.
  const listRef = useRef<HTMLOListElement>(null);
  const asked = useRef<{ from: number; sawLoading: boolean } | null>(null);
  const [moreNote, setMoreNote] = useState("");
  const shown = page.sales?.length ?? 0;
  useEffect(() => {
    const ask = asked.current;
    if (!ask) return;
    if (page.loadingMore) {
      ask.sawLoading = true;
      return;
    }
    if (shown <= ask.from && !ask.sawLoading) return;
    asked.current = null;
    const heads = listRef.current?.querySelectorAll<HTMLElement>("h3");
    if (heads && heads.length > 0) heads[Math.min(ask.from, heads.length - 1)].focus();
    setMoreNote(page.canLoadMore ? `Showing ${shown} sales.` : `Showing ${shown} sales. That's every sale.`);
  }, [page.loadingMore, page.canLoadMore, shown]);
  // A one-order link: load on until the order shows (or the pages run out).
  const [params] = useSearchParams();
  const wanted = params.get(SALE_PARAM);
  const found = wanted !== null && (page.sales ?? []).some((sale) => holds(sale, wanted));
  const sought = useRef(0);
  const { canLoadMore, loadingMore, loadMore } = page;
  const loaded = page.sales !== undefined;
  useEffect(() => {
    if (!wanted || found || !loaded || !canLoadMore || loadingMore || sought.current >= SEEK_PAGES) return;
    sought.current += 1;
    loadMore();
  }, [wanted, found, loaded, canLoadMore, loadingMore, loadMore]);

  // "Print QR sticker": the token and logo from the store, then the sticker's print dialog.
  const makeSticker = listing.orderSticker;
  const printSticker = useMemo(
    () =>
      makeSticker
        ? async (saleId: string, caption: StickerCaption) => {
            const { token, logoUrl } = await makeSticker(saleId);
            await printOrderSticker({ url: scanPageUrl(window.location.origin, token), logoUrl, caption });
          }
        : undefined,
    [makeSticker],
  );

  // NEO-831: Confirm / Not paid on a waiting in-person sale. Each asks first (neither can be undone), one at
  // a time; the line above the list says how it went.
  const confirmInPerson = listing.confirmInPersonSale;
  const cancelInPerson = listing.cancelInPersonSale;
  const [working, setWorking] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [failed, setFailed] = useState("");
  // The sale the seller was asked about, as they saw it: the confirm binds to its `lastUpdated`.
  const [asking, setAsking] = useState<{ kind: "confirm" | "cancel"; sale: Sale } | null>(null);
  const saidRef = useRef<HTMLParagraphElement>(null);
  // The button that raised the dialog. Raising it makes the list inert, which blurs the button, so
  // the dialog cannot hand focus back itself: an effect below does, once the list is live again.
  const opener = useRef<HTMLElement | null>(null);
  const restoreOpener = useRef(false);
  const focusSaid = useRef(false);
  // Runs after the dialog has gone (its own cleanup puts focus back first), so what is chosen here stands.
  useEffect(() => {
    if (asking !== null) return;
    if (focusSaid.current) {
      focusSaid.current = false;
      saidRef.current?.focus();
    } else if (restoreOpener.current) {
      restoreOpener.current = false;
      if (opener.current?.isConnected) opener.current.focus();
    }
  }, [asking]);
  const ask = (kind: "confirm" | "cancel", sale: Sale) => {
    opener.current = document.activeElement as HTMLElement | null;
    if (kind === "confirm") setConfirmOpens((n) => n + 1);
    setAsking({ kind, sale });
  };
  const dismiss = () => {
    restoreOpener.current = true;
    setAsking(null);
  };
  const settleInPerson = async (sale: Sale, run: () => Promise<string>, couldnt: string) => {
    if (working !== null) return;
    setWorking(sale.id);
    setFailed("");
    let ok = false;
    try {
      setSaid(await run());
      ok = true;
    } catch {
      setSaid("");
      setFailed(couldnt);
    } finally {
      setWorking(null);
      setAsking(null);
      // The row's buttons are gone once it settles, so the line is where focus lands. A refusal leaves
      // the sale in place: focus goes back to the button that was pressed, so the seller can try again.
      if (ok) focusSaid.current = true;
      else restoreOpener.current = true;
    }
  };
  const onConfirm = confirmInPerson
    ? (sale: Sale) => ask("confirm", sale)
    : undefined;
  const onCancel = cancelInPerson
    ? (sale: Sale) => ask("cancel", sale)
    : undefined;
  const settleAsked = () => {
    if (asking === null) return;
    const { kind, sale } = asking;
    if (kind === "confirm" && confirmInPerson && sale.inPerson) {
      const seen = sale.inPerson.lastUpdated;
      void settleInPerson(
        sale,
        async () => inPersonConfirmWords(sale.orderNo, await confirmInPerson(sale.id, seen)),
        `Couldn't confirm order ${sale.orderNo}. Try again.`,
      );
    } else if (kind === "cancel" && cancelInPerson) {
      void settleInPerson(
        sale,
        async () => inPersonCancelWords(sale.orderNo, await cancelInPerson(sale.id)),
        `Couldn't drop order ${sale.orderNo}. Try again.`,
      );
    }
  };

  const askedGone = asking === null ? undefined : goneBy?.get(asking.sale.id);

  const showMore = () => {
    if (page.loadingMore) return;
    asked.current = { from: shown, sawLoading: false };
    page.loadMore();
  };

  return (
    <div className="space-y-6">
      <section aria-labelledby={listHeadingId} className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id={listHeadingId} className="text-lg font-semibold">
            What sold
          </h2>
          {platforms.length > 0 && (
            <ul aria-label="Orders pages" className="flex flex-wrap gap-x-4 gap-y-1">
              {platforms.map((p) => (
                <li key={p}>
                  <a
                    href={ordersUrl(p, sandbox)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-6 items-center gap-1 rounded-sm py-0.5 text-sm font-medium text-neon-blue-text underline focus-outline max-sm:min-h-11"
                  >
                    Open {PLATFORM_NAME[p]} orders
                    <ArrowTopRightOnSquareIcon aria-hidden="true" className="h-4 w-4" />
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
        {platforms.includes("bsc") && (
          <p className="text-sm text-ink-3">
            {BSC_NAME} has no link to a single order. Search its orders page for the order number.
          </p>
        )}

        <p
          ref={saidRef}
          aria-live="polite"
          aria-atomic="true"
          tabIndex={-1}
          className={said ? "rounded-sm text-sm font-medium text-neon-green-text focus-outline" : "sr-only"}
        >
          {said}
        </p>
        {failed && (
          <p role="alert" className="text-sm text-notice-danger-ink">
            {failed}
          </p>
        )}

        {page.sales === undefined ? (
          <div aria-busy="true">
            <SkeletonBars rows={4} />
          </div>
        ) : page.sales.length === 0 ? (
          <p className="rounded-md border border-dashed border-rule-strong px-3 py-2 text-sm text-ink-3">
            No sales yet. When a card sells on {platforms.length > 0 ? either(platforms) : "a marketplace you list on"}, the
            order shows up here within about 15 minutes.
          </p>
        ) : (
          <ol ref={listRef} aria-label="Orders, newest first" inert={asking !== null} className="space-y-3">
            {page.sales.map((sale) => (
              <Order
                key={sale.id}
                sale={sale}
                cards={byId}
                sandbox={sandbox}
                picked={wanted !== null && holds(sale, wanted)}
                printSticker={printSticker}
                onConfirm={onConfirm}
                onCancel={onCancel}
                working={working}
                gone={goneBy?.get(sale.id)}
              />
            ))}
          </ol>
        )}

        {page.canLoadMore || page.loadingMore ? (
          <NeonButton
            type="button"
            variant="secondary"
            outline
            aria-disabled={page.loadingMore || undefined}
            aria-busy={page.loadingMore || undefined}
            onClick={showMore}
            className={`${FOCUS} max-sm:min-h-11`}
          >
            Show more sales
          </NeonButton>
        ) : null}
        <p role="status" className="sr-only">
          {moreNote}
        </p>
      </section>
      {asking !== null && (
        <ConfirmDialog
          title={asking.kind === "confirm" ? `Mark order ${asking.sale.orderNo} paid?` : `Drop order ${asking.sale.orderNo}?`}
          description={
            asking.kind === "confirm"
              ? `${askedGone !== undefined && askedGone.gone > 0 ? `${inPersonGoneSentence(askedGone.gone, askedGone.copies)} ` : ""}The cards in this order come out of your boxes and come down from every listing. This can't be undone.`
              : "Nothing comes off your boxes. The buyer's order is deleted. This can't be undone."
          }
          confirmLabel={asking.kind === "confirm" ? "Yes, I got paid" : "Yes, remove it"}
          confirmVariant={asking.kind === "confirm" ? "primary" : "negative"}
          busyLabel={asking.kind === "confirm" ? "Marking paid…" : "Removing…"}
          busy={working !== null}
          onConfirm={settleAsked}
          onCancel={dismiss}
        />
      )}
    </div>
  );
}

/**
 * NEO-520: an eBay line with no NB card may not be a card at all, so the count
 * says items. NEO-749: MySlabs reads the same way (a sale NB didn't list is a
 * slab we hold no card for). BuySportsCards lines are always cards. Same rule
 * as the dashboard's Out the Door (`unitOf`).
 */
function unitOf(platform: SalePlatform, items: ReadonlyArray<SaleItem>): "card" | "item" {
  switch (platform) {
    case "bsc":
    case "inPerson":
      return "card";
    case "ebay":
    case "myslabs":
      return items.some((item) => item.cardId === undefined) ? "item" : "card";
    default: {
      const unreachable: never = platform;
      return unreachable;
    }
  }
}

const STICKER_FAILED = "Couldn't print that QR. Try again.";

function Order({
  sale,
  cards,
  sandbox,
  picked,
  printSticker,
  onConfirm,
  onCancel,
  working,
  gone,
}: {
  sale: Sale;
  cards: ReadonlyMap<CardId, Card>;
  sandbox: boolean;
  /** The order a one-order link asked for: marked, its heading focused once it shows. */
  picked: boolean;
  /** Prints the order's QR sticker; absent where the store can't make one. */
  printSticker?: (saleId: string, caption: StickerCaption) => Promise<void>;
  /** NEO-831: a waiting in-person sale's Confirm / Not paid; absent where the store has none. */
  onConfirm?: (sale: Sale) => void;
  onCancel?: (sale: Sale) => void;
  /** The in-person sale being confirmed or dropped right now, if any. */
  working: string | null;
  /** A waiting in-person sale: its copies the boxes no longer hold, of those it asks for. */
  gone?: { gone: number; copies: number };
}) {
  const titleId = useId();
  const printFailedId = useId();
  const [printing, setPrinting] = useState(false);
  const [printFailed, setPrintFailed] = useState(false);
  const print = async () => {
    if (!printSticker || printing) return;
    setPrinting(true);
    setPrintFailed(false);
    try {
      // A parcel's sticker is made from its head order: any order's token opens the whole parcel.
      await printSticker(sale.id, { platform: STICKER_PLATFORM_NAME[sale.platform] ?? name, orderNo: sale.orderNo });
    } catch {
      setPrintFailed(true);
    } finally {
      setPrinting(false);
    }
  };
  const headRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (picked) headRef.current?.focus();
  }, [picked]);
  const name = SALE_VENUE_NAME[sale.platform];
  // NEO-903: an entry holds one order, or every order of a parcel shipped together.
  const orders = ordersOf(sale);
  const combined = sale.combined !== undefined;
  const title = combined
    ? `${name} orders ${orderNumbersPhrase(orders.map((order) => order.orderNo))}`
    : `${name} order ${sale.orderNo}`;
  // The server's total is after refunds, for one order or the whole parcel. A parcel with an order that
  // has no total states none (never an amount NB can't back).
  const refunded = sale.amount?.refundedCents;
  // A refunded order with no total states none: the card subtotal is before the refund, so it is no fallback.
  const total =
    combined || refunded !== undefined
      ? sale.amount?.totalCents
      : (sale.amount?.totalCents ?? sale.totals.totalCents ?? sale.totals.subtotalCents);
  const copies = orders.reduce((n, order) => n + order.items.reduce((m, item) => m + item.quantity, 0), 0);
  const unit = unitOf(sale.platform, orders.flatMap((order) => order.items));
  const inPerson = sale.platform === "inPerson" ? sale.inPerson : undefined;
  const agreed = inPerson !== undefined && total !== undefined && total !== inPerson.listCents;
  const busy = working !== null;
  return (
    <li>
      <article
        aria-labelledby={titleId}
        aria-current={picked || undefined}
        className={`rounded-lg bg-raised text-ink shadow-offset ${picked ? "ring-2 ring-neon-blue" : ""}`}
      >
        <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-3 pb-2.5">
          {/* The marketplace is in the name: BSC and eBay orders share one list. */}
          <h3 ref={headRef} id={titleId} tabIndex={-1} className="rounded-sm text-base font-semibold tabular-nums focus-outline">
            {title}
          </h3>
          {/* A parcel's orders each carry their own status and day, under their own number. */}
          {!combined && <StatusPill sale={sale} />}
          {inPerson && (
            <span className="rounded-full border border-rule-strong px-2 py-0.5 text-xs font-medium text-ink-2">
              {(inPerson.pending ? IN_PERSON_CLAIMED_METHOD_NAME : IN_PERSON_METHOD_NAME)[inPerson.method]}
            </span>
          )}
          {!combined && <span className="text-sm text-ink-3">{orderDay(sale.orderDate)}</span>}
          <span className="ml-auto text-sm text-ink-2">
            {copies} {copies === 1 ? unit : `${unit}s`}
            {total !== undefined && (
              <>
                {agreed ? ", agreed " : ", "}
                <span className="font-semibold tabular-nums text-ink">{dollars(total)}</span>
                {agreed && <span className="text-ink-3"> (list {dollars(inPerson.listCents)})</span>}
              </>
            )}
            {refunded !== undefined && (
              <span className="text-ink-3">
                {total !== undefined ? " (" : ", "}
                {total !== undefined ? "after " : ""}
                {dollars(refunded)} refunded{total !== undefined ? ")" : ""}
              </span>
            )}
            {!combined && sale.totals.netCents !== undefined && (
              <span className="text-ink-3">, you keep {dollars(sale.totals.netCents)}</span>
            )}
          </span>
          {printSticker && sale.platform !== "inPerson" && (
            <NeonButton
              type="button"
              variant="secondary"
              outline
              size="2"
              aria-label={`Print QR sticker for ${title}`}
              aria-describedby={printFailed ? printFailedId : undefined}
              aria-disabled={printing || undefined}
              aria-busy={printing || undefined}
              onClick={() => void print()}
              className={`${FOCUS} max-sm:min-h-11`}
            >
              <PrinterIcon aria-hidden="true" className="h-4 w-4" />
              Print QR sticker
            </NeonButton>
          )}
          {inPerson?.pending && gone !== undefined && gone.gone > 0 && (
            <p className="basis-full text-sm text-neon-yellow-text">{inPersonGoneLine(gone.gone, gone.copies)}</p>
          )}
          {inPerson?.pending && (onConfirm || onCancel) && (
            <div className="flex basis-full flex-wrap gap-4">
              {onConfirm && (
                <NeonButton
                  type="button"
                  variant="primary"
                  size="2"
                  aria-label={`Confirm in-person sale ${sale.orderNo}`}
                  aria-disabled={busy || undefined}
                  aria-busy={working === sale.id || undefined}
                  onClick={() => {
                    if (!busy) onConfirm(sale);
                  }}
                  className={`${FOCUS} max-sm:min-h-11`}
                >
                  Confirm
                </NeonButton>
              )}
              {onCancel && (
                <NeonButton
                  type="button"
                  variant="negative"
                  outline
                  size="2"
                  aria-label={`Not paid, drop in-person sale ${sale.orderNo}`}
                  aria-disabled={busy || undefined}
                  aria-busy={working === sale.id || undefined}
                  onClick={() => {
                    if (!busy) onCancel(sale);
                  }}
                  className={`${FOCUS} max-sm:min-h-11`}
                >
                  Not paid
                </NeonButton>
              )}
            </div>
          )}
          {printFailed && (
            <p id={printFailedId} role="alert" className="basis-full text-sm text-notice-danger-ink">
              {STICKER_FAILED}
            </p>
          )}
          {!combined && <OrderLinks sale={sale} name={name} sandbox={sandbox} />}
        </header>
        {combined ? (
          // NEO-903: each order of the parcel under its own number and status, its lines below it.
          orders.map((order) => (
            <div
              key={order.id}
              role="group"
              aria-labelledby={`${titleId}-${order.id}`}
              className="space-y-2 border-t border-dashed border-rule-strong px-4 pt-2.5 pb-3"
            >
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h4 id={`${titleId}-${order.id}`} className="text-sm font-semibold tabular-nums">
                  {name} order {order.orderNo}
                </h4>
                <StatusPill sale={order} />
                <span className="text-sm text-ink-3">{orderDay(order.orderDate)}</span>
                <OrderLinks sale={order} name={name} sandbox={sandbox} />
              </div>
              <Lines sale={order} cards={cards} />
            </div>
          ))
        ) : (
          <Lines sale={sale} cards={cards} className="border-t border-dashed border-rule-strong px-4 pt-2.5 pb-3" />
        )}
      </article>
    </li>
  );
}

function StatusPill({ sale }: { sale: SaleMember }) {
  return (
    <span className="rounded-full border border-rule-strong px-2 py-0.5 text-xs font-medium text-ink-2">
      {orderStatus(sale.status, sale.platform)}
    </span>
  );
}

const ORDER_LINK =
  "inline-flex min-h-6 basis-full items-center gap-1 rounded-sm py-0.5 text-sm font-medium text-neon-blue-text underline focus-outline max-sm:min-h-11";

/** The link from an order to itself on its marketplace: MySlabs' slab, BSC's order-detail page, eBay's Seller Hub. */
function OrderLinks({ sale, name, sandbox }: { sale: SaleMember; name: string; sandbox: boolean }) {
  if (sale.platform === "myslabs") {
    return (
      <a href={myslabsSlabUrl(sale.orderNo)} target="_blank" rel="noopener noreferrer" className={ORDER_LINK}>
        Open slab {sale.orderNo} on {name}
        <ArrowTopRightOnSquareIcon aria-hidden="true" className="h-4 w-4" />
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    );
  }
  if (sale.platform === "bsc") {
    return (
      <a href={BSC_ORDER_DETAIL_URL} target="_blank" rel="noopener noreferrer" className={ORDER_LINK}>
        Open order {sale.orderNo} on {name}
        <ArrowTopRightOnSquareIcon aria-hidden="true" className="h-4 w-4" />
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    );
  }
  if (sale.platform === "ebay") {
    return (
      <a href={ebayOrderUrl(sale.orderNo, sandbox)} target="_blank" rel="noopener noreferrer" className={ORDER_LINK}>
        Open order {sale.orderNo} on {name}
        <ArrowTopRightOnSquareIcon aria-hidden="true" className="h-4 w-4" />
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    );
  }
  return null;
}

/** An order's lines. */
function Lines({ sale, cards, className }: { sale: SaleMember; cards: ReadonlyMap<CardId, Card>; className?: string }) {
  return (
    <ul className={`space-y-2 ${className ?? ""}`}>
      {sale.items.map((item, i) => (
        <Line
          key={`${item.cardId ?? "unmatched"}-${item.condition}-${i}`}
          item={item}
          platform={sale.platform}
          card={item.cardId ? cards.get(item.cardId) : undefined}
        />
      ))}
    </ul>
  );
}

function Line({ item, platform, card }: { item: SaleItem; platform: SalePlatform; card: Card | undefined }) {
  const problem = saleItemProblem(item, platform);
  // No NB card: the listing's own title when the platform sent one (eBay), else plain words that never guess.
  const name = card
    ? cardLabel(card)
    : item.cardId
      ? "A card that has left the catalog"
      : item.title?.trim() || unmatchedSale(platform);
  const condition = saleCondition(item.condition, platform);
  return (
    <li className="text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="min-w-0 flex-1 break-words text-ink">
          <span className="font-semibold tabular-nums">{item.quantity}×</span> {name}
          {condition && <span className="text-ink-3"> ({condition})</span>}
        </span>
        <span className="tabular-nums text-ink-2">{dollars(item.priceCents)} each</span>
      </div>
      {problem && <p className="mt-0.5 text-neon-yellow-text">{problem}</p>}
    </li>
  );
}
