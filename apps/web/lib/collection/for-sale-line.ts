/**
 * NEO-804 — "259 Cards for Sale": a box's tally in the owner's words, from its stored
 * count. Null when the box was never counted. The public box page and the profile's
 * box tile both say it, so one function words it.
 */
export function forSaleLine(count: { copies: number } | null): string | null {
  if (!count) return null;
  return `${count.copies.toLocaleString("en-US")} ${count.copies === 1 ? "Card" : "Cards"} for Sale`;
}
