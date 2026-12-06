import { foldNameForCompare } from "../entities/normalize-name";

/**
 * NEO-742 (Jason: "the player edit on the tidy up screen is only for editing
 * the player"). The names the card's players printed, as one editable line:
 * each linked player's `nameOnCard` in stored order, then the names still
 * waiting (`pendingPlayerNames`), a name once under the shared name matcher's
 * fold (case, accents, dashes), joined with
 * " / " (the separator `splitMarketplacePlayerNames` splits on). A card with no
 * players reads "". Never the card's own `cardName`, which is a title text.
 *
 * Pure: the browser and tests import it.
 */
export type CardPlayerNamesRow = {
  playerLinks?: ReadonlyArray<{ nameOnCard: string }>;
  pendingPlayerNames?: readonly string[];
};

export function cardPlayerNamesText(row: CardPlayerNamesRow): string {
  const seen = new Set<string>();
  const names: string[] = [];
  const all = [
    ...(row.playerLinks ?? []).map((link) => link.nameOnCard),
    ...(row.pendingPlayerNames ?? []),
  ];
  for (const raw of all) {
    const name = raw.trim();
    const key = foldNameForCompare(name);
    if (name === "" || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names.join(" / ");
}
