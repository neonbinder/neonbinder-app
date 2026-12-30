/**
 * NEO-1098 — price guidance, the pure half: what one condition sheet says about
 * a checklist's cards, the suggested common price, and the one log line a save
 * writes.
 *
 * Pure and env-free. A sheet row is matched to an NB card ONLY through the
 * card's own `platformData.bsc.ref`, exactly one (product invariant: never by
 * name or number), the same guards `planBscSheet` puts on a push. These values
 * are guidance to show their owner, never a price NB sets.
 */
import type { Id } from "../_generated/dataModel";
import type { BscSheetRow, NbVariantCard } from "./bscSheetPlan";

/** A checklist suggests no common price with fewer cards than this holding a value. */
export const PRICE_SUGGESTION_MIN_CARDS = 10;

/** Cards one `priceGuide.forCards` call may ask about; the web asks in pages of this. */
export const MAX_PRICE_CARDS_READ = 100;
/** Checklists one `priceGuide.forChecklists` call may ask about. */
export const MAX_PRICE_CHECKLISTS_READ = 200;

/**
 * A suggestion this low or lower is suggested as `SUGGEST_FLOOR_CENTS` (Jason,
 * 2026-12-30: "28¢ or less we should set it to 18¢. Anything 29¢ and up we
 * should set it to whatever value we actually computed"). 18¢ also suits
 * SportLots for when it is back. The suggestion only: a price the collector
 * types or picks is left alone.
 */
export const SUGGEST_FLOOR_UP_TO_CENTS = 28;
export const SUGGEST_FLOOR_CENTS = 18;

/**
 * The quick common prices, in dollars: one tap sets one (NEO-844; $2, $5 and
 * $10 are Jason, 2026-12-30).
 */
export const QUICK_PRICES = [0.18, 0.25, 0.99, 1.99, 4.99, 9.99] as const;

/** What a quick price's button reads: "18¢" under a dollar, else the dollar it is a penny short of ("$2"). */
export function quickPriceLabel(dollars: number): string {
  return dollars < 1 ? `${Math.round(dollars * 100)}¢` : `$${Math.ceil(dollars)}`;
}

/**
 * How a screen shows a checklist's suggested common price: the quick price that
 * is it is marked as the suggestion (`quick`), else it has a button of its own.
 */
export type SuggestedPriceOffer = "quick" | "button";

export function suggestedPriceOffer(suggestedCents: number): SuggestedPriceOffer {
  return QUICK_PRICES.some((dollars) => Math.round(dollars * 100) === suggestedCents) ? "quick" : "button";
}

/** What one card's saved values say: each absent when there is none. */
export interface CardSaleValues {
  lastSoldCents?: number;
  lowestListedCents?: number;
}

/**
 * The suggested common price, cents, or undefined with fewer than
 * `PRICE_SUGGESTION_MIN_CARDS` cards holding a value (Jason, 2026-12-30:
 * "suggested price should include lowest listed values in its calculation").
 * Each card counts once, at the lower of its last sold and lowest listed, else
 * the one it has: either can be stale (an old sale, a newer listing under it).
 * A 0 is no value. The suggestion is the median of those (an even count
 * averages the middle two), rounded to a whole cent; `SUGGEST_FLOOR_UP_TO_CENTS`
 * or less is suggested as `SUGGEST_FLOOR_CENTS`.
 */
export function suggestedPriceCents(cards: readonly CardSaleValues[]): number | undefined {
  const values: number[] = [];
  for (const { lastSoldCents, lowestListedCents } of cards) {
    const seen = [lastSoldCents, lowestListedCents].filter((cents): cents is number => cents !== undefined && cents > 0);
    if (seen.length > 0) values.push(Math.min(...seen));
  }
  if (values.length < PRICE_SUGGESTION_MIN_CARDS) return undefined;
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  const median = Math.round(values.length % 2 === 1 ? values[middle] : (values[middle - 1] + values[middle]) / 2);
  return median <= SUGGEST_FLOOR_UP_TO_CENTS ? SUGGEST_FLOOR_CENTS : median;
}

/** What the sheet says about one card. An absent key = BSC sent no value. */
export interface SheetPriceValue {
  cardId: Id<"cardChecklist">;
  lastSoldCents?: number;
  lowestListedCents?: number;
}

/** Counts only: the drift check cannot see an optional field go away, a log can. */
export interface SheetPriceCounts {
  rows: number;
  withLastSold: number;
  withLowestListed: number;
}

/**
 * One condition's values from a sheet: a value for every NB card whose ref has
 * exactly one row there. A ref two NB cards share, and a ref with two rows, are
 * left out (their stored values stay as they are), as is a card not on the
 * sheet. A row that is not a raw one is never read.
 */
export function sheetPriceValues(input: {
  rows: readonly BscSheetRow[];
  cards: readonly NbVariantCard[];
  condition: string;
}): { values: SheetPriceValue[]; counts: SheetPriceCounts } {
  const counts: SheetPriceCounts = { rows: 0, withLastSold: 0, withLowestListed: 0 };
  const rowByRef = new Map<string, BscSheetRow | null>();
  for (const row of input.rows) {
    if (row.condition !== input.condition) continue;
    if (row.productType !== null && row.productType !== "raw") continue;
    counts.rows += 1;
    if (row.lastSoldCents !== null && row.lastSoldCents > 0) counts.withLastSold += 1;
    // A lowest listed of 0 says nothing is listed, so it is no value.
    if (row.lowestListedCents !== null && row.lowestListedCents > 0) counts.withLowestListed += 1;
    rowByRef.set(row.bscCardId, rowByRef.has(row.bscCardId) ? null : row);
  }

  const holders = new Map<string, number>();
  for (const card of input.cards) {
    if (card.bscRef) holders.set(card.bscRef, (holders.get(card.bscRef) ?? 0) + 1);
  }

  const values: SheetPriceValue[] = [];
  for (const card of input.cards) {
    if (!card.bscRef || holders.get(card.bscRef) !== 1) continue;
    const row = rowByRef.get(card.bscRef);
    if (!row) continue;
    values.push({
      cardId: card.cardId,
      ...(row.lastSoldCents !== null ? { lastSoldCents: row.lastSoldCents } : {}),
      ...(row.lowestListedCents !== null ? { lowestListedCents: row.lowestListedCents } : {}),
    });
  }
  return { values, counts };
}

/** Which of the two readers saved the sheet's prices. */
export type SheetPricePath = "priceRead" | "drain";

/** One line per sheet whose prices are saved: counts only, no ids and no prices. */
export function logSheetPrices(path: SheetPricePath, counts: SheetPriceCounts): void {
  console.log(
    JSON.stringify({
      msg: "price_guide_sheet",
      platform: "bsc",
      operation: "saveSheetPrices",
      path,
      rows: counts.rows,
      withLastSold: counts.withLastSold,
      withLowestListed: counts.withLowestListed,
    }),
  );
}

/** eBay's sold and completed listings search for these words (NEO-1098). */
export function soldSearchUrlOf(words: string): string {
  const search = new URLSearchParams({ _nkw: words, LH_Sold: "1", LH_Complete: "1" });
  return `https://www.ebay.com/sch/i.html?${search.toString()}`;
}
