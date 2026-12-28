import { useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { ArchiveBoxIcon, BanknotesIcon, CheckCircleIcon, ChevronDownIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import {
  EBAY_UNTITLED_ITEM,
  EBAY_UNTITLED_SALE,
  STUCK_MORE,
  STUCK_OPEN_CARD,
  stuckInstruction,
  stuckPositionLabel,
  stuckReasonLine,
  stuckSentence,
  stuckTitle,
} from "@/app/collection/final/inventory/listing/copy";
import {
  StuckFixedLine,
  StuckListingActions,
  StuckSortedLine,
  stuckPosition,
  stuckSuffix,
  type StuckRows,
} from "@/app/collection/final/StuckListingNotice";
import type { DashboardData, SaleLine, SaleProblem, SalesData, UnshippedSale } from "../fake-data";
import { daysAgoLabel, isLate, MARKETPLACES } from "../dash-labels";
import { CardTitle, count, MarketBadge, orderAnchor, RailHeading, Thumb } from "./bits";
import { PanelLink } from "./panelLink";

/**
 * NEO-464 combined dashboard — the to-do: Out the Door (every order still to
 * ship, oldest first) and Needs a Look (in-person sales to confirm, oversold
 * lines, listings a marketplace would not take down, boxed cards not listed).
 * The screen places them (`DashboardScreen`): Needs a Look full width under
 * the greeting (NEO-982), Out the Door in the top band. Each shows only when
 * the account's data has something for it: Out the Door when the account
 * sells (`data.sales`), Needs a Look when it has an item (`needsALook`) or a
 * stuck listing's done line. No persona.
 *
 * Every card an order names opens its card panel over the dashboard
 * (`./panelLink`), as stock for sale: its title on the order, each line when
 * the order is opened, and the card an oversold line names.
 *
 * NEO-590: all that matters here is that there was a sale. A line NB holds no
 * card for is named by the sale's own words (`SaleLine.title`), or "A sale
 * with no title" (inside an opened order, "An item with no title"), as plain
 * text; the screen never says the card is not in NB, and such a line is not a
 * problem. Only an oversold line is. The counts say "items" when an eBay or MySlabs order
 * has such a line, as the Sales tab does (BuySportsCards lines are always cards).
 *
 * With orders to ship, Out the Door also links to Inventory's Pick List, where
 * they are pulled. An account that sells has that tab (NEO-500: signed in, it
 * sits beside Sales, which every seller has; the demo shows its fixture's).
 */

/** An order's card, by its full listing title: opens the card's panel. */
const CARD_LINK =
  "block rounded-sm underline decoration-ink-3/60 underline-offset-2 hover:text-neon-blue-text hover:decoration-current focus-outline";

/**
 * "item" when an eBay or MySlabs order has a line NB holds no card for (it may
 * not be a card at all), else "card": the same word the Sales tab picks
 * (NEO-749). BuySportsCards and SportLots lines are always cards.
 */
export function unitOf(order: Pick<UnshippedSale, "marketplace" | "lines">): "card" | "item" {
  switch (order.marketplace) {
    case "bsc":
    case "sportlots":
      return "card";
    case "ebay":
    case "myslabs":
      return order.lines.some((l) => !l.card) ? "item" : "card";
    default: {
      const unreachable: never = order.marketplace;
      return unreachable;
    }
  }
}

/**
 * NEO-831: the Sales tab, as the page itself writes it (like `pickListHref`),
 * where a waiting in-person sale is confirmed.
 */
export function salesTabHref(pathname: string): string {
  return pathname.startsWith("/demo") ? "/demo/inventory?side=inventory&tab=sales" : "/inventory?tab=sales";
}

/** The most waiting in-person sales the dashboard counts exactly (the server's open-sale cap); more reads "20+". */
const IN_PERSON_COUNT_CAP = 20;

/** "3 in-person sales to confirm", "1 in-person sale to confirm", "20+ in-person sales to confirm". */
export function inPersonActionText(n: number): string {
  if (n > IN_PERSON_COUNT_CAP) return `${IN_PERSON_COUNT_CAP}+ in-person sales to confirm`;
  return `${n} in-person ${n === 1 ? "sale" : "sales"} to confirm`;
}

/** Whether Needs a Look has anything in it. */
export function needsALook(data: DashboardData): boolean {
  return lookItems(data) > 0;
}

function problemOrders(data: DashboardData): UnshippedSale[] {
  return (data.sales?.unshipped ?? []).filter((o) => o.hasProblem);
}

/**
 * How many Needs a Look items there are: in-person sales to confirm, problem orders, stuck listings
 * and boxes to list. Scans live in the hopper.
 */
function lookItems(data: DashboardData): number {
  const unlisted = data.unlistedBoxes.reduce((n, b) => n + b.unlisted, 0);
  return (
    problemOrders(data).length +
    (data.stuckListings?.items.length ?? 0) +
    (unlisted > 0 ? 1 : 0) +
    ((data.inPersonToConfirm ?? 0) > 0 ? 1 : 0)
  );
}

// ------------------------------------------------------------- Out the Door

/**
 * Inventory's Pick List, as the page itself writes it, so the link lands
 * with no rewrite (and no extra history step): signed in, `/inventory?tab=pick`
 * (the route is the side); in the demo, `side=inventory` first, then the tab,
 * as the demo's own tab links build it (`mode.tsx`, `useSideTarget`).
 */
export function pickListHref(pathname: string): string {
  return pathname.startsWith("/demo") ? "/demo/inventory?side=inventory&tab=pick" : "/inventory?tab=pick";
}


export function OutTheDoor({ sales }: { sales: SalesData }) {
  const { pathname } = useLocation();
  const orders = sales.unshipped;

  if (orders.length === 0) {
    // NEO-912: the all-shipped state is a tile in Out the Door's own shell, so it leads the top band like
    // any lead and the stat widgets fill the column beside it. It stands a little taller than the first
    // widget (heading 64px + body 48px + 2px border, about 115px, against a widget's 101px), so that widget fits.
    return (
      <section aria-labelledby="cb-ship-heading" className="shadow-offset min-w-0 overflow-hidden rounded-2xl border border-rule bg-raised">
        <div className="border-b-4 border-neon-green px-4 pt-4 pb-3 sm:px-5">
          <h2 id="cb-ship-heading" tabIndex={-1} className="rounded-sm text-2xl font-bold text-ink focus-outline">
            Out the Door
          </h2>
        </div>
        <p className="flex items-center gap-2 px-4 py-3 text-base font-semibold text-neon-green-text sm:px-5">
          <CheckCircleIcon aria-hidden="true" className="size-5 shrink-0" />
          All shipped. Nice!
        </p>
      </section>
    );
  }

  const cards = orders.reduce((n, o) => n + o.cardCount, 0);
  const unit = orders.some((o) => unitOf(o) === "item") ? "item" : "card";
  const late = orders.filter(isLate).length;

  return (
    <section aria-labelledby="cb-ship-heading" className="shadow-offset min-w-0 overflow-hidden rounded-2xl border border-rule bg-raised">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b-4 border-neon-green px-4 pt-4 pb-3 sm:px-5">
        <h2 id="cb-ship-heading" tabIndex={-1} className="rounded-sm text-2xl font-bold text-ink focus-outline">
          Out the Door
        </h2>
        <div className="flex flex-col gap-0.5 sm:items-end">
          <p className="text-sm text-ink-2">
            {count(orders.length, "order")}, {count(cards, unit)}. Oldest first
            {late > 0 ? `, ${late} waiting 2 days or more.` : "."}
          </p>
          <Link
            to={pickListHref(pathname)}
            className="inline-flex min-h-9 items-center gap-1 rounded-sm text-sm font-semibold text-neon-blue-text underline decoration-neon-blue-text/50 underline-offset-2 hover:decoration-current focus-outline max-sm:min-h-11"
          >
            Pull them on the Pick List
            <span aria-hidden="true">→</span>
          </Link>
        </div>
      </div>
      <ol className="divide-y-2 divide-dashed divide-rule">
        {orders.map((order) => (
          <li key={order.id}>
            <OrderRow order={order} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function OrderRow({ order }: { order: UnshippedSale }) {
  const [open, setOpen] = useState(false);
  const late = isLate(order);
  const market = MARKETPLACES[order.marketplace].name;
  const problems = order.lines.filter((l): l is SaleLine & { problem: SaleProblem } => Boolean(l.problem));
  // One line of several copies has nothing to open, so its count rides on the lead as "×N"
  // (as an opened line shows it); "and N more" is for an order of several lines.
  const single = order.lines.length === 1;
  const more = single ? 0 : order.cardCount - 1;
  const leadQuantity = single ? order.lines[0].quantity : 1;
  const unit = unitOf(order);
  const anchor = orderAnchor(order.id);
  // ↑ ↓ in a card's panel walk the order's cards.
  const orderIds = order.lines.flatMap((l) => (l.card ? [l.card.id] : []));
  const linesId = `${anchor}-lines`;

  return (
    <article id={anchor} aria-labelledby={`${anchor}-title`} className="flex scroll-mt-6">
      {/* The day block: how long it has sat. Warning colour from day 2. */}
      <div
        className={`flex w-16 shrink-0 flex-col items-center justify-center px-1 py-3 text-center sm:w-20 ${
          late ? "bg-notice-warn-bg text-notice-warn-ink" : "text-neon-green-text"
        }`}
      >
        <span aria-hidden="true" className="cb-numeral cb-glow text-4xl sm:text-5xl">
          {order.daysSinceSold}
        </span>
        <span aria-hidden="true" className="mt-1 text-xs font-semibold leading-tight">
          {order.daysSinceSold === 0 ? "today" : order.daysSinceSold === 1 ? "day" : "days"}
        </span>
      </div>

      <div className="flex min-w-0 flex-1 gap-3 py-3 pr-3 pl-1 sm:gap-4 sm:pr-5">
        {order.firstCard ? (
          <PanelLink cardId={order.firstCard.id} side="inventory" list={orderIds} twin className="block self-start">
            <Thumb card={order.firstCard} photo={order.firstCardPhoto} className="w-11 sm:w-14" />
          </PanelLink>
        ) : (
          <NoCardThumb className="w-11 self-start sm:w-14" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <MarketBadge marketplace={order.marketplace} />
            <h3 id={`${anchor}-title`} tabIndex={-1} className="rounded-sm text-sm font-bold tabular-nums text-ink focus-outline">
              <span className="sr-only">{market} order </span>#{order.orderNumber}
            </h3>
          </div>
          <div className="mt-1 text-sm font-semibold leading-snug text-ink">
            {order.firstCard ? (
              <PanelLink cardId={order.firstCard.id} side="inventory" list={orderIds} className={CARD_LINK}>
                <CardTitle card={order.firstCard} />
              </PanelLink>
            ) : (
              <span className="block [overflow-wrap:anywhere]">{order.lines[0]?.title ?? EBAY_UNTITLED_SALE}</span>
            )}
            {leadQuantity > 1 && <span className="block font-normal tabular-nums text-ink-3">×{leadQuantity}</span>}
            {more > 0 && <span className="block font-normal text-ink-2">and {count(more, `more ${unit}`)}</span>}
          </div>
          <p className="text-xs text-ink-3">
            {count(order.cardCount, unit)}. Sold {daysAgoLabel(order.daysSinceSold).toLowerCase()}.
          </p>

          {problems.length > 0 && (
            <ul className="mt-2 flex flex-col gap-1.5">
              {problems.map((line, i) => (
                <li
                  key={i}
                  className="flex items-start gap-2 rounded-md border border-notice-danger-rule bg-notice-danger-bg px-2 py-1.5 text-sm text-notice-danger-ink"
                >
                  <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <span>
                    <ProblemText line={line} list={orderIds} />
                  </span>
                </li>
              ))}
            </ul>
          )}

          {order.lines.length > 1 && (
            <>
              <button
                type="button"
                aria-expanded={open}
                aria-controls={linesId}
                onClick={() => setOpen((o) => !o)}
                className="mt-2 inline-flex min-h-9 items-center gap-1 rounded-md px-1 text-sm font-medium text-neon-blue-text hover:underline focus-outline max-sm:min-h-11"
              >
                <ChevronDownIcon
                  aria-hidden="true"
                  className={`size-4 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
                />
                {/* Visible words first, then a stable "which order" for a reader; aria-expanded says the state. */}
                {open ? `Hide the ${unit}s` : `Show all ${count(order.cardCount, unit)}`}
                <span className="sr-only">
                  {" "}
                  in {market} order {order.orderNumber}
                </span>
              </button>
              <ul id={linesId} hidden={!open} className="mt-1 flex flex-col gap-2">
                {order.lines.map((line, i) => (
                  <li key={i} className="flex items-center gap-3">
                    <LineRow line={line} list={orderIds} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </article>
  );
}

/** The sleeve a line with no card wears: an empty dashed outline, hidden from a reader (the words say it). */
function NoCardThumb({ className }: { className: string }) {
  return (
    <div
      aria-hidden="true"
      className={`aspect-[5/7] shrink-0 rounded border-2 border-dashed border-control ${className}`}
    />
  );
}

function LineRow({ line, list }: { line: SaleLine; list: readonly string[] }) {
  if (!line.card) {
    return (
      <>
        <NoCardThumb className="w-8" />
        <span className="min-w-0 text-sm text-ink [overflow-wrap:anywhere]">
          {line.title ?? EBAY_UNTITLED_ITEM}
          {line.quantity > 1 && <span className="tabular-nums text-ink-3"> ×{line.quantity}</span>}
        </span>
      </>
    );
  }
  const c = line.card;
  return (
    <>
      <PanelLink cardId={c.id} side="inventory" list={list} twin className="block">
        <Thumb card={c} photo={line.photo} className="w-8" />
      </PanelLink>
      <span className="min-w-0 text-sm">
        <PanelLink cardId={c.id} side="inventory" list={list} className={CARD_LINK}>
          <CardTitle card={c} className="text-ink" />
        </PanelLink>
        {line.quantity > 1 && <span className="tabular-nums text-ink-3"> ×{line.quantity}</span>}
        {line.problem && <span className="ml-1 font-semibold text-notice-danger-ink">Oversold</span>}
      </span>
    </>
  );
}

/**
 * One sentence per problem line, as `problemText` words it. An oversold
 * line's card is a link to its panel, where its boxes are put right.
 */
function ProblemText({ line, list }: { line: SaleLine & { problem: SaleProblem }; list: readonly string[] }) {
  const p = line.problem;
  if (!line.card) return <>{problemText(line)}</>;
  return (
    <>
      Oversold:{" "}
      <PanelLink
        cardId={line.card.id}
        side="inventory"
        list={list}
        className="rounded-sm font-semibold underline underline-offset-2 focus-outline"
      >
        {line.card.title}
      </PanelLink>{" "}
      sold {p.sold}, your boxes hold {p.inBoxes}.
    </>
  );
}

/** One sentence per problem line: only an oversold line is one. */
function problemText(line: SaleLine & { problem: SaleProblem }): string {
  const p = line.problem;
  const who = line.card ? line.card.title : "A card";
  return `Oversold: ${who} sold ${p.sold}, your boxes hold ${p.inBoxes}.`;
}

// ------------------------------------------------------------- Needs a Look

export function NeedsALook({ data, stuck }: { data: DashboardData; stuck: StuckRows }) {
  const orders = problemOrders(data);
  const unlisted = data.unlistedBoxes.reduce((n, b) => n + b.unlisted, 0);
  const { pathname } = useLocation();
  const toConfirm = data.inPersonToConfirm ?? 0;
  // The frame says the worst thing inside, as Sync status's does: pink for something wrong (an oversold order, a
  // stuck listing), yellow for something waiting, plain once only done lines are left.
  const wrong = orders.length > 0 || stuck.rows.some((r) => !r.fixed && !r.sorted);
  const frame = wrong ? "danger" : toConfirm > 0 || unlisted > 0 ? "warn" : "quiet";

  return (
    <section aria-labelledby="cb-look-heading" className={`shadow-offset min-w-0 rounded-2xl border bg-raised p-4 sm:p-5 ${FRAME_RULE[frame]}`}>
      <RailHeading id="cb-look-heading">Needs a Look</RailHeading>
      {/* Full width (NEO-982): a tile per snag, side by side where there is room; fewer than fit share the width. */}
      <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-3">
        {toConfirm > 0 && (
          <Snag tone="warn" icon={<BanknotesIcon className="size-5" />}>
            <Link
              to={salesTabHref(pathname)}
              // The margins take the tap height back out, so the words sit level with the tile's icon.
              className="-my-2 inline-flex min-h-9 items-center rounded-md text-sm font-semibold text-neon-blue-text underline focus-outline max-sm:-my-3 max-sm:min-h-11"
            >
              {inPersonActionText(toConfirm)}
            </Link>
          </Snag>
        )}
        {orders.map((order) => (
          <Snag key={order.id} tone="danger" icon={<ExclamationTriangleIcon className="size-5" />}>
            <p className="font-semibold text-notice-danger-ink">
              {MARKETPLACES[order.marketplace].name} order #{order.orderNumber}
            </p>
            {order.lines
              .filter((l): l is SaleLine & { problem: SaleProblem } => Boolean(l.problem))
              .map((line, i) => (
                <p key={i} className="text-sm text-ink-2">
                  <ProblemText line={line} list={order.lines.flatMap((l) => (l.card ? [l.card.id] : []))} />
                </p>
              ))}
            <a
              href={`#${orderAnchor(order.id)}`}
              className="mt-1 inline-flex min-h-9 items-center rounded-md text-sm font-medium text-neon-blue-text hover:underline focus-outline max-sm:min-h-11"
            >
              Jump to order #{order.orderNumber}
            </a>
          </Snag>
        ))}

        <StuckListings data={data} stuck={stuck} />

        {unlisted > 0 && (
          <Snag tone="warn" icon={<ArchiveBoxIcon className="size-5" />}>
            <p className="font-semibold text-ink">{count(unlisted, "boxed card")} not listed yet</p>
            <ul className="flex flex-wrap gap-x-4 text-sm text-ink-2 [overflow-wrap:anywhere]">
              {data.unlistedBoxes.map((b) => (
                <li key={b.id}>
                  {b.name}: {b.unlisted}
                </li>
              ))}
            </ul>
          </Snag>
        )}
      </ul>
    </section>
  );
}

/**
 * NEO-982 — a listing a marketplace would not take down (or lower), so it can
 * still sell there: one snag each. The card's title, and the action under the
 * sentence, open its panel, which holds the link to the listing and the way to
 * say it is fixed; a card that is gone has no panel, so its snag holds both
 * itself.
 */
function StuckListings({ data, stuck }: { data: DashboardData; stuck: StuckRows }) {
  const items = stuck.rows.map((r) => r.item);
  const cardIds = items.flatMap((i) => (i.cardId === null ? [] : [i.cardId]));
  const markFixed = data.stuckListings?.markFixed;

  return (
    <>
      {stuck.rows.map(({ item, fixed, sorted }, index) => {
        const { before, title, after } = stuckSentence(item);
        const reason = item.cardId === null ? stuckReasonLine(item) : null;
        const position = stuckPosition(items, item);
        const suffix = stuckSuffix(position);
        return (
          <Snag
            key={`stuck-${item.linkId}`}
            tone={fixed || sorted ? "quiet" : "danger"}
            icon={
              fixed ? (
                <CheckCircleIcon className="size-5 text-neon-green-text" />
              ) : sorted ? (
                <CheckCircleIcon className="size-5" />
              ) : (
                <ExclamationTriangleIcon className="size-5" />
              )
            }
          >
            {fixed ? (
              <StuckFixedLine item={item} />
            ) : sorted ? (
              <StuckSortedLine />
            ) : (
              <>
                {position && <p className="text-sm font-semibold text-ink">{stuckPositionLabel(position)}</p>}
                <p className="text-sm text-ink-2 [overflow-wrap:anywhere]">
                  {before}
                  {item.cardId !== null && (
                    <PanelLink
                      cardId={item.cardId}
                      side="inventory"
                      list={cardIds}
                      label={suffix ? `${title}${suffix}` : undefined}
                      className="rounded-sm font-semibold underline underline-offset-2 focus-outline"
                    >
                      {title}
                    </PanelLink>
                  )}
                  {after}
                </p>
                {reason && <p className="mt-1 text-sm text-ink-2 [overflow-wrap:anywhere]">{reason}</p>}
                {item.cardId === null && (
                  <p className="mt-1 text-sm font-medium text-ink [overflow-wrap:anywhere]">{stuckInstruction(item)}</p>
                )}
                {item.cardId !== null && (
                  <PanelLink
                    cardId={item.cardId}
                    side="inventory"
                    list={cardIds}
                    label={`${STUCK_OPEN_CARD}: ${stuckTitle(item)}${suffix}`}
                    className="mt-1 inline-flex min-h-9 items-center rounded-md text-sm font-medium text-neon-blue-text hover:underline focus-outline max-sm:min-h-11"
                  >
                    {STUCK_OPEN_CARD}
                  </PanelLink>
                )}
                {item.cardId === null && markFixed && (
                  <StuckListingActions
                    item={item}
                    suffix={suffix}
                    markFixed={markFixed}
                    onPress={() => stuck.press(item, index)}
                    onFixed={() => stuck.fixed(item.linkId)}
                    onRefused={() => stuck.refused(item.linkId)}
                  />
                )}
              </>
            )}
          </Snag>
        );
      })}
      {data.stuckListings?.more && <li className="col-span-full text-sm text-ink-2">{STUCK_MORE}</li>}
    </>
  );
}

/** The section's edge, by the worst snag in it. */
const FRAME_RULE = {
  danger: "border-notice-danger-rule",
  warn: "border-notice-warn-rule",
  quiet: "border-rule",
} as const;

/** A snag's kind rides on its tile's tint and its icon (and its words): pink wrong, yellow waiting, plain done. */
const TONE = {
  danger: { tile: "border-notice-danger-rule bg-notice-danger-bg", icon: "text-notice-danger-ink" },
  warn: { tile: "border-notice-warn-rule bg-notice-warn-bg", icon: "text-notice-warn-ink" },
  quiet: { tile: "border-rule", icon: "text-ink-3" },
} as const;

/** One snag: a tile with an icon coloured for its kind, and what to do. */
function Snag({ tone, icon, children }: { tone: keyof typeof TONE; icon: ReactNode; children: ReactNode }) {
  return (
    <li className={`flex min-w-0 gap-3 rounded-md border p-3 ${TONE[tone].tile}`}>
      <span aria-hidden="true" className={`mt-0.5 shrink-0 ${TONE[tone].icon}`}>
        {icon}
      </span>
      <div className="min-w-0 max-w-prose flex-1">{children}</div>
    </li>
  );
}
