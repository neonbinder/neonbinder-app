/**
 * NEO-1098: market prices on a checklist's cards, for the specs that show them
 * (`collection/add-cards-run-shows-the-prices-seen`,
 * `collection/inventory-suggested-common-price`).
 */
import type { Locator, Page } from "@playwright/test";
import type { BscSheetPrice } from "./bscFake";
import { removeBscSignIn, saveBscSignIn } from "./credentials";
import { LAUNCH_GATE } from "./fixtures";

/** Said once on a screen that shows prices seen, or a common price suggested from them. */
export const NOT_EVERY_MARKETPLACE = "Doesn't cover every marketplace.";

/** The caveat where it can be read: a copy that steps aside for another stays in the page, hidden. */
export function visibleCaveat(scope: Page | Locator): Locator {
  return scope.getByText(NOT_EVERY_MARKETPLACE, { exact: true }).filter({ visible: true });
}

/** Every button that fills a price seen for a card, whichever price and card. */
export const SEEN_PRICE_BUTTON = /(last sold|lowest listed), fills/;

/** The button that fills one price seen for `card`: `amount` as the field takes it ("0.46"). */
export function seenPriceButton(scope: Locator, kind: "last sold" | "lowest listed", amount: string, card: string): Locator {
  return scope.getByRole("button", { name: `$${amount} ${kind}, fills ${amount}, for ${card}`, exact: true });
}

/** How many cards need a price seen before a checklist suggests a common one. */
export const SUGGESTION_CARDS = 10;

/**
 * The suggested common price's button in `scope`, when it is none of the quick prices: `amount`
 * as it reads ("32¢"). One that is a quick price is `quickPrice(..., { suggested: true })`.
 */
export function suggestedPriceButton(scope: Locator, title: string, amount: string): Locator {
  return scope.getByRole("button", {
    name: `Set the common price for ${title} to ${amount}, the suggested common price`,
    exact: true,
  });
}

/**
 * Sheet prices for the first `SUGGESTION_CARDS` of `cards`. The first last sold at $0.46 and is
 * listed from $0.25. Each card counts once, at the lower of its two prices, and the suggestion
 * is their median: 32¢ (the middle two are 0.30 and 0.34). No card has 32¢ and the average is
 * 83¢; with the first card at its last sold price the median would be 35¢.
 */
export function pricesSuggesting32(cards: readonly { id: string }[]): BscSheetPrice[] {
  const others = [0.1, 0.15, 0.2, 0.3, 0.34, 0.36, 0.5, 0.75, 5.34];
  return [
    { nbCardId: cards[0].id, lastSoldPrice: 0.46, leastPriceForType: 0.25 },
    ...others.map((lastSoldPrice, i) => ({ nbCardId: cards[i + 1].id, lastSoldPrice })),
  ];
}

/**
 * Sheet prices for the same cards whose median is 28¢ (the middle two are 0.27 and 0.29), which
 * is suggested as 18¢: 28¢ and under always is, and 29¢ and up as it comes out.
 */
export function pricesSuggesting18(cards: readonly { id: string }[]): BscSheetPrice[] {
  return [0.1, 0.15, 0.2, 0.25, 0.27, 0.29, 0.36, 0.5, 0.75, 5.34].map((leastPriceForType, i) => ({
    nbCardId: cards[i].id,
    leastPriceForType,
  }));
}

/**
 * Connect the worker's seller afresh, listing: only a seller who lists has prices read, and
 * removing the sign-in first drops every price saved for them, so a spec starts with none.
 * Put every other box in-person first (`putOtherBoxesInPerson`): connecting lists what the
 * boxes hold. Pair it with `disconnectPriceSeller` in a `finally`.
 */
export async function connectPriceSeller(page: Page): Promise<void> {
  await removeBscSignIn(page, LAUNCH_GATE);
  await saveBscSignIn(page, { listing: true });
}

/** Stop listing (the sign-in removed, the saved prices with it) and leave the worker its sign-in, not syncing (R7). */
export async function disconnectPriceSeller(page: Page): Promise<void> {
  try {
    await removeBscSignIn(page, LAUNCH_GATE);
  } finally {
    await saveBscSignIn(page);
  }
}
