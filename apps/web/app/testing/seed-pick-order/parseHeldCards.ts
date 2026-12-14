// NEO-816: query-string parser for the test-only seed-pick-order page's packing `held` params.

export type HeldCard = { cardId: string; quantity: number };

/**
 * `["jh7abc:2", "jh7def:1"]` → `[{cardId:"jh7abc",quantity:2},{cardId:"jh7def",quantity:1}]`:
 * the id of a card the caller holds, then the quantity. The id may not hold
 * ":". Null when any entry is malformed; an empty list is `[]`.
 */
export function parseHeldCards(raws: readonly string[]): HeldCard[] | null {
  const out: HeldCard[] = [];
  for (const raw of raws) {
    const at = raw.indexOf(":");
    if (at <= 0) return null;
    const cardId = raw.slice(0, at).trim();
    const quantityText = raw.slice(at + 1).trim();
    const quantity = Number(quantityText);
    if (!cardId || quantityText === "" || !Number.isInteger(quantity)) return null;
    out.push({ cardId, quantity });
  }
  return out;
}
