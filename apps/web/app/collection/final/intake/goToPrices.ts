/** NEO-939 — marks the "Prices needed" list and each of its price fields, for "Go to Prices needed". */
export const PRICES_NEEDED_ATTR = "data-prices-needed";
export const PRICE_FIELD_ATTR = "data-price-field";

/**
 * Scrolls to the "Prices needed" list and puts focus on its first empty price
 * field, else its first field, else its heading. False when the list isn't on
 * the page.
 */
export function goToPricesNeeded(): boolean {
  const list = document.querySelector<HTMLElement>(`[${PRICES_NEEDED_ATTR}]`);
  if (!list) return false;
  const fields = [...list.querySelectorAll<HTMLInputElement>(`input[${PRICE_FIELD_ATTR}]`)];
  const to = fields.find((field) => field.value === "") ?? fields[0] ?? list.querySelector<HTMLElement>("h3");
  list.scrollIntoView({ block: "start" });
  to?.focus();
  return true;
}
