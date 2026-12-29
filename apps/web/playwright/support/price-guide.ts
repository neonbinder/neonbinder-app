/**
 * NEO-1098: market prices on a checklist's cards, for the specs that show them
 * (`collection/add-cards-run-shows-the-prices-seen`,
 * `collection/inventory-suggested-common-price`).
 */
import type { Page } from "@playwright/test";
import type { BscSheetPrice } from "./bscFake";
import { removeBscSignIn, saveBscSignIn } from "./credentials";
import { LAUNCH_GATE } from "./fixtures";

/** Said under a card's values, and only with them. */
export const NOT_EVERY_MARKETPLACE = "Doesn't cover every marketplace.";

/** How many cards need a last sold price before a checklist suggests a common one. */
export const SUGGESTION_CARDS = 10;

/**
 * Ten last sold prices, in dollars, whose median is 35¢ (the middle two are 0.34 and 0.36). No
 * card sold at 35¢, and the average is 85¢, so only the median reads 35¢.
 */
const LAST_SOLD = [0.46, 0.1, 0.15, 0.2, 0.3, 0.34, 0.36, 0.5, 0.75, 5.34] as const;

/**
 * Sheet prices for the first `SUGGESTION_CARDS` of `cards`: the first last sold at $0.46 and is
 * listed from $0.25, the others only have a last sold price.
 */
export function pricesSuggesting35(cards: readonly { id: string }[]): BscSheetPrice[] {
  return LAST_SOLD.map((lastSoldPrice, i) => ({
    nbCardId: cards[i].id,
    lastSoldPrice,
    ...(i === 0 ? { leastPriceForType: 0.25 } : {}),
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
