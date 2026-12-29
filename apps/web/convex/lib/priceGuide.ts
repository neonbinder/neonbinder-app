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

/** A checklist suggests no common price with fewer cards than this holding a last sold. */
export const PRICE_SUGGESTION_MIN_CARDS = 10;

/** Cards one `priceGuide.forCards` call may ask about; the web asks in pages of this. */
export const MAX_PRICE_CARDS_READ = 100;
/** Checklists one `priceGuide.forChecklists` call may ask about. */
export const MAX_PRICE_CHECKLISTS_READ = 200;

/** The quick common prices, in dollars: one tap sets one (NEO-844). */
export const QUICK_PRICES = [0.18, 0.25, 0.99] as const;

/**
 * What a screen offers beside a checklist's suggested common price: nothing
 * (it is the price already set), the line alone (a quick price already sets
 * it), or the line and a button of its own.
 */
export type SuggestedPriceOffer = "none" | "line" | "button";

/** `savedCents` is the collector's common price for the checklist; `null`: none set. */
export function suggestedPriceOffer(suggestedCents: number, savedCents: number | null): SuggestedPriceOffer {
  if (savedCents === suggestedCents) return "none";
  return QUICK_PRICES.some((dollars) => Math.round(dollars * 100) === suggestedCents) ? "line" : "button";
}

/**
 * The median of the cards' last sold prices, cents, or undefined under
 * `PRICE_SUGGESTION_MIN_CARDS`. An even count averages the middle two, rounded.
 */
export function suggestedPriceCents(lastSoldCents: readonly number[]): number | undefined {
  if (lastSoldCents.length < PRICE_SUGGESTION_MIN_CARDS) return undefined;
  const sorted = [...lastSoldCents].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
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
