/**
 * NEO-903 — order numbers as a sentence part: "A", "A and B", "A, B and C".
 * The Sales tab and the buyer's tracking page name every order of a combined
 * parcel with it, so both read the same.
 */
export function orderNumbersPhrase(orderNos: ReadonlyArray<string>): string {
  if (orderNos.length <= 1) return orderNos[0] ?? "";
  return `${orderNos.slice(0, -1).join(", ")} and ${orderNos[orderNos.length - 1]}`;
}
