/**
 * NEO-1098 — what recent sales say about one card, as quick prices: the amount
 * on a dashed button, purple for last sold and yellow for lowest listed, last
 * sold always first. Which is which is said under each button, or once by a key
 * (`SeenPriceKey`) over a column of them, where each value also keeps its side.
 * A press fills the price field it sits by and never saves. That this is not
 * every marketplace is said once a page (`PriceCaveat`).
 */
import { useLayoutEffect, useState, type RefObject } from "react";
import NeonButton from "@/components/modules/NeonButton";
import { useCardPrices, cardPricesKey, type CardPrices, type Condition } from "../data/store";
import "./price-caveat.css";

/** Said once a page, with the seen prices or the suggested common price. */
export const NOT_EVERY_MARKETPLACE = "Doesn't cover every marketplace.";

const SEEN = [
  { key: "lastSoldCents", caption: "Last sold", variant: "tertiary", swatch: "border-neon-purple-text", dotted: false },
  {
    key: "lowestListedCents",
    caption: "Lowest listed",
    variant: "quaternary",
    swatch: "border-neon-yellow-text forced-colors-dotted",
    // Forced colours takes the hues away, so this one's edge is dotted there.
    dotted: true,
  },
] as const;

/** The values there are to show, last sold first; none for no value. */
export function seenPrices(prices: CardPrices | undefined) {
  return SEEN.flatMap((of) => {
    const cents = prices?.[of.key];
    return cents ? [{ ...of, cents }] : [];
  });
}

/**
 * One button per value, the two kept together so they wrap as a pair. Nothing
 * at all with no value, and while one loads. `captions` says which is which
 * under each button; a column with a key turns them off, and a missing value
 * then keeps its slot, so last sold is always the left one. The caption is for
 * the eye: the button's name already says it. So is the tooltip.
 */
export default function SeenPriceButtons({
  prices,
  card,
  disabled = false,
  captions = true,
  onFill,
}: {
  prices: CardPrices | undefined;
  /** Which card, for the button's name. */
  card: string;
  disabled?: boolean;
  /** `false` where a `SeenPriceKey` says which colour is which. */
  captions?: boolean;
  /** Put this exact amount in the price field. */
  onFill: (cents: number) => void;
}) {
  if (seenPrices(prices).length === 0) return null;
  return (
    <span className="flex items-start gap-1.5">
      {SEEN.map(({ key, caption, variant, dotted }) => {
        const cents = prices?.[key];
        // About a price button wide.
        if (!cents) return captions ? null : <span key={key} aria-hidden="true" data-seen-price-slot className="invisible w-12 shrink-0" />;
        const amount = (cents / 100).toFixed(2);
        const button = (
          <NeonButton
            key={key}
            type="button"
            size="1"
            variant={variant}
            outline
            dashed
            forcedColorsDotted={dotted}
            disabled={disabled}
            aria-label={`$${amount} ${caption.toLowerCase()}, fills ${amount}, for ${card}`}
            className="tabular-nums max-sm:min-h-11 sm:min-h-8"
            onClick={() => onFill(cents)}
          >
            ${amount}
            {/* The tooltip sits over the button, on a child a screen reader never meets:
                on the button itself it would be read out after the name. */}
            <span aria-hidden="true" title={caption} className="absolute inset-0" />
          </NeonButton>
        );
        if (!captions) return button;
        return (
          <span key={key} className="flex flex-col items-center gap-0.5">
            {button}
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
 * Which colour is which, once over a column of cards: a swatch drawn like the
 * button, then its words. Only what some card there shows is seen. The room for
 * both is always taken, so nothing below moves when the prices land; an unseen
 * entry goes first, leaving the seen one at the edge. For the eye: each button's
 * name already says which it is.
 */
export function SeenPriceKey({
  cards,
  className = "",
}: {
  cards: readonly (CardPrices | undefined)[];
  className?: string;
}) {
  const used = new Set<string>(cards.flatMap((prices) => seenPrices(prices).map((p) => p.key)));
  return (
    <p aria-hidden="true" data-seen-price-key className={`m-0 flex flex-wrap justify-end gap-x-3 gap-y-1 text-xs text-ink-3 ${className}`}>
      {SEEN.map(({ key, caption, swatch }) => (
        <span key={key} className={`inline-flex items-center gap-1.5 whitespace-nowrap ${used.has(key) ? "" : "invisible -order-1"}`}>
          <span className={`h-3 w-4.5 rounded-sm border border-dashed ${swatch}`} />
          {caption}
        </span>
      ))}
    </p>
  );
}

/**
 * `NOT_EVERY_MARKETPLACE`, once a page (an open dialog is its own). `place` is
 * what `price-caveat.css` goes by: the "suggestion" one (by the suggested
 * common price) wins, so a "footnote" (a run's lane) or a "form" one (by a
 * price field's buttons) steps aside while it shows. It takes no room unless it is said: a caller
 * renders it only with something to say it about.
 */
export function PriceCaveat({
  place,
  className = "",
}: {
  place: "suggestion" | "footnote" | "form";
  className?: string;
}) {
  return (
    <p data-price-caveat={place} className={`m-0 text-xs text-ink-3 ${className}`}>
      {NOT_EVERY_MARKETPLACE}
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
