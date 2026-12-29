/**
 * NEO-1098 — what recent sales say about one card, in words: "Last sold we've
 * seen $0.46 · Lowest listed we've seen $0.25", and under it that this is not
 * every marketplace. Read-only guidance: it sits beside a price field and
 * never fills one.
 */
import { Fragment, useId } from "react";
import { cardPricesKey, useCardPrices, type CardPrices, type Condition } from "../data/store";

/** Said under the values, and only with them. */
export const NOT_EVERY_MARKETPLACE = "Doesn't cover every marketplace.";

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

// A no-break space before the dot: a wrapped line never starts with it.
const BETWEEN = "\u00a0· ";

const salesSeenValues = (prices: CardPrices | undefined): string[] =>
  [
    prices?.lastSoldCents ? `Last sold we've seen ${dollars(prices.lastSoldCents)}` : null,
    prices?.lowestListedCents ? `Lowest listed we've seen ${dollars(prices.lowestListedCents)}` : null,
  ].filter((value): value is string => value !== null);

/** The values' line, one value or both; `null` when there is neither. */
export function salesSeenLine(prices: CardPrices | undefined): string | null {
  const values = salesSeenValues(prices);
  return values.length ? values.join(BETWEEN) : null;
}

/**
 * Nothing at all with no value, and while one loads. `valuesId` goes on the
 * values, for the price field they sit by to be described by.
 */
export default function SalesSeen({
  prices,
  valuesId,
  className = "",
}: {
  prices: CardPrices | undefined;
  valuesId?: string;
  className?: string;
}) {
  const values = salesSeenValues(prices);
  if (values.length === 0) return null;
  return (
    <div className={`text-xs text-pretty ${className}`}>
      <p id={valuesId} className="m-0 tabular-nums text-ink-2">
        {values.map((value, n) => (
          // Each value stays whole: the line breaks only after the dot.
          <Fragment key={value}>
            {n > 0 && BETWEEN}
            <span className="whitespace-nowrap">{value}</span>
          </Fragment>
        ))}
      </p>
      <p className="m-0 text-ink-3">{NOT_EVERY_MARKETPLACE}</p>
    </div>
  );
}

/**
 * What `SalesSeen` shows for the card a price editor is open on, in the
 * condition in hand. `valuesId` is for the field's `aria-describedby`, and is
 * `undefined` while no value shows. No card asks for nothing; a graded one is
 * asked about as graded, and gets no value. For one editor, never for a list of
 * rows: a list asks once for all of them (`useCardPrices`).
 */
export function useSalesSeen(
  cardId: string | undefined,
  /** The copy's; absent = the collector's default. */
  condition: Condition | undefined,
  graded: boolean,
): { prices: CardPrices | undefined; valuesId: string | undefined } {
  const id = useId();
  const seen = useCardPrices(cardId === undefined ? [] : [{ cardId, condition, graded }]);
  const prices = cardId === undefined ? undefined : seen.get(cardPricesKey(cardId, condition, graded));
  return { prices, valuesId: salesSeenLine(prices) === null ? undefined : id };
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
      // On a phone the 44px of tap height is pulled back out of the row, above and below.
      className={`inline-block shrink-0 whitespace-nowrap rounded-sm py-1 text-xs text-neon-blue-text underline focus-outline max-sm:-my-3 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center ${className}`}
    >
      eBay sold
    </a>
  );
}
