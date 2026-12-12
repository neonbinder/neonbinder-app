// NEO-800: query-string parser for the test-only seed-pick-order page's packing `card` params.

export type PackingCard = { cardNumber: string; quantity: number; insert?: string };

/**
 * `["2:3", "FS-1:1:Future Stars"]` →
 * `[{cardNumber:"2",quantity:3},{cardNumber:"FS-1",quantity:1,insert:"Future Stars"}]`:
 * the card number, the quantity, and (optional) the Insert row's name when the
 * card is on an insert and not the set's Base. The number and the insert may
 * not hold ":"; the insert is the text after the second ":". Null when any
 * entry is malformed; an empty list is `[]` (a packing order may carry only
 * described lines).
 */
export function parsePackingCards(raws: readonly string[]): PackingCard[] | null {
  const out: PackingCard[] = [];
  for (const raw of raws) {
    const first = raw.indexOf(":");
    if (first <= 0) return null;
    const second = raw.indexOf(":", first + 1);
    const cardNumber = raw.slice(0, first).trim();
    const quantity = Number(raw.slice(first + 1, second < 0 ? undefined : second));
    if (!cardNumber || !Number.isInteger(quantity)) return null;
    const insert = second < 0 ? "" : raw.slice(second + 1).trim();
    if (second >= 0 && !insert) return null;
    out.push(insert ? { cardNumber, quantity, insert } : { cardNumber, quantity });
  }
  return out;
}
