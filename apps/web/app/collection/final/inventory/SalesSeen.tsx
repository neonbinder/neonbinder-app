/**
 * NEO-1098 — what recent sales say about one card, in words: "Last sold we've
 * seen $0.46 · Lowest listed we've seen $0.25", and under it that this is not
 * every marketplace. Read-only guidance: it sits beside a price field and
 * never fills one.
 */
import { cardPricesKey, useCardPrices, type CardPrices, type Condition } from "../data/store";

/** Said under the values, and only with them. */
export const NOT_EVERY_MARKETPLACE = "Doesn't cover every marketplace.";

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** The values' line, one value or both; `null` when there is neither. */
export function salesSeenLine(prices: CardPrices | undefined): string | null {
  const parts = [
    prices?.lastSoldCents ? `Last sold we've seen ${dollars(prices.lastSoldCents)}` : null,
    prices?.lowestListedCents ? `Lowest listed we've seen ${dollars(prices.lowestListedCents)}` : null,
  ].filter(Boolean);
  // A no-break space before the dot: a wrapped line never starts with it.
  return parts.length ? parts.join("\u00a0· ") : null;
}

/** Nothing at all with no value, and while one loads. */
export default function SalesSeen({ prices, className = "" }: { prices: CardPrices | undefined; className?: string }) {
  const line = salesSeenLine(prices);
  if (line === null) return null;
  return (
    <div className={`text-xs text-pretty ${className}`}>
      <p className="m-0 tabular-nums text-ink-2">{line}</p>
      <p className="m-0 text-ink-3">{NOT_EVERY_MARKETPLACE}</p>
    </div>
  );
}

/**
 * `SalesSeen` for the card a price editor is open on, in the condition in
 * hand. A graded card asks for nothing. For one editor, never for a list of
 * rows: a list asks once for all of them (`useCardPrices`).
 */
export function CardSalesSeen({
  cardId,
  condition,
  graded,
  className,
}: {
  cardId: string;
  /** The copy's; absent = the collector's default. */
  condition: Condition | undefined;
  graded: boolean;
  className?: string;
}) {
  const prices = useCardPrices(graded ? [] : [{ cardId, condition }]);
  return <SalesSeen prices={graded ? undefined : prices.get(cardPricesKey(cardId, condition))} className={className} />;
}

/**
 * eBay's sold listings for a card (the server builds the search from the same
 * words as the copy button), in a new tab. Its name says which card, and that
 * it leaves this tab.
 */
export function EbaySoldLink({ href, card, className = "" }: { href: string; card: string; className?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`eBay sold listings for ${card}, opens in a new tab`}
      className={`inline-block shrink-0 whitespace-nowrap rounded-sm py-1 text-xs text-neon-blue-text underline focus-outline ${className}`}
    >
      eBay sold
    </a>
  );
}
