/**
 * NEO-1098 — what recent sales say about one card, as quick prices: the amount
 * on a button with "Last sold" or "Lowest listed" under it. A press fills the
 * price field it sits by and never saves. That this is not every marketplace is
 * said once a page (`PriceCaveat`).
 */
import { useLayoutEffect, useState, type RefObject } from "react";
import NeonButton from "@/components/modules/NeonButton";
import { useCardPrices, cardPricesKey, type CardPrices, type Condition } from "../data/store";
import "./price-caveat.css";

/** Said once a page, with the seen prices or the suggested common price. */
export const NOT_EVERY_MARKETPLACE = "Doesn't cover every marketplace.";

const SEEN = [
  { key: "lastSoldCents", caption: "Last sold" },
  { key: "lowestListedCents", caption: "Lowest listed" },
] as const;

/** The values there are to show, last sold first; none for no value. */
export function seenPrices(prices: CardPrices | undefined) {
  return SEEN.flatMap(({ key, caption }) => {
    const cents = prices?.[key];
    return cents ? [{ key, caption, cents }] : [];
  });
}

/**
 * One captioned button per value, the two kept together so they wrap as a pair.
 * Nothing at all with no value, and while one loads. The caption is for the
 * eye: the button's name already says it.
 */
export default function SeenPriceButtons({
  prices,
  card,
  disabled = false,
  onFill,
}: {
  prices: CardPrices | undefined;
  /** Which card, for the button's name. */
  card: string;
  disabled?: boolean;
  /** Put this exact amount in the price field. */
  onFill: (cents: number) => void;
}) {
  const seen = seenPrices(prices);
  if (seen.length === 0) return null;
  return (
    <span className="flex items-start gap-1.5">
      {seen.map(({ key, caption, cents }) => {
        const amount = (cents / 100).toFixed(2);
        return (
          <span key={key} className="flex flex-col items-center gap-0.5">
            <NeonButton
              type="button"
              size="1"
              variant="secondary"
              outline
              disabled={disabled}
              aria-label={`$${amount} ${caption.toLowerCase()}, fills ${amount}, for ${card}`}
              className="tabular-nums max-sm:min-h-11 sm:min-h-8"
              onClick={() => onFill(cents)}
            >
              ${amount}
            </NeonButton>
            {/* `w-min` stacks the two words, so the caption is never wider than its button. */}
            <span aria-hidden="true" className="w-min text-center text-xs leading-3.5 text-ink-3">
              {caption}
            </span>
          </span>
        );
      })}
    </span>
  );
}

/**
 * `NOT_EVERY_MARKETPLACE`, once a page. `place` is what `price-caveat.css` goes
 * by: the "suggestion" one (by the suggested common price) wins, so a
 * "footnote" (a run's lane) or a "form" one (under a price field's buttons)
 * steps aside while it shows. With nothing to say it holds its line empty, so
 * what is under it never moves when the prices land.
 */
export function PriceCaveat({
  place,
  empty = false,
  className = "",
}: {
  place: "suggestion" | "footnote" | "form";
  empty?: boolean;
  className?: string;
}) {
  return (
    <p data-price-caveat={empty ? undefined : place} className={`m-0 min-h-4 text-xs text-ink-3 ${className}`}>
      {empty ? null : NOT_EVERY_MARKETPLACE}
    </p>
  );
}

/**
 * For the field a press fills: call the result with each fill, and the field is
 * focused with its new text selected, so typing replaces it.
 */
export function useSelectAfterFill(field: RefObject<HTMLInputElement | null>): () => void {
  const [fills, setFills] = useState(0);
  // After the new text is committed.
  useLayoutEffect(() => {
    if (fills === 0) return;
    field.current?.focus();
    field.current?.select();
  }, [fills, field]);
  return () => setFills((n) => n + 1);
}

/**
 * The seen prices for the card a price editor is open on, in the condition in
 * hand. No card asks for nothing; a graded one is asked about as graded, and
 * gets no value. For one editor, never for a list of rows: a list asks once for
 * all of them (`useCardPrices`).
 */
export function useSalesSeen(
  cardId: string | undefined,
  /** The copy's; absent = the collector's default. */
  condition: Condition | undefined,
  graded: boolean,
): CardPrices | undefined {
  const seen = useCardPrices(cardId === undefined ? [] : [{ cardId, condition, graded }]);
  return cardId === undefined ? undefined : seen.get(cardPricesKey(cardId, condition, graded));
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
