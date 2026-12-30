/** NEO-1098 — marks the "Common Prices" list, each of its rows and each price box, for the moves that land in it. */
export const COMMON_PRICES_ATTR = "data-common-prices";
export const PRICE_ROW_ATTR = "data-common-price-row";
export const PRICE_FIELD_ATTR = "data-price-field";

/**
 * Scrolls to the "Common Prices" list and puts focus on the box for
 * `variantId`, else the first empty box, else the first box, else its
 * heading. False when the list isn't on the page.
 */
export function goToCommonPrices(variantId?: string): boolean {
  const list = document.querySelector<HTMLElement>(`[${COMMON_PRICES_ATTR}]`);
  if (!list) return false;
  const fields = [...list.querySelectorAll<HTMLInputElement>(`input[${PRICE_FIELD_ATTR}]`)];
  const to =
    fields.find((field) => field.getAttribute(PRICE_FIELD_ATTR) === variantId) ??
    fields.find((field) => field.value === "") ??
    fields[0] ??
    list.querySelector<HTMLElement>("h3");
  list.scrollIntoView({ block: "start" });
  to?.focus();
  return true;
}
