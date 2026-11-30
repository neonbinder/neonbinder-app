/**
 * NEO-706 — the sentence for one name an Edit names save linked: "Linked X to
 * Y." when the card printed X and the player is Y, and "Linked X." when the two
 * are the same text (a card printed "Mike Trout" and linked to Mike Trout).
 * Used by the Tidy Up tile and the card panel; `linkOnOpen`'s own note is
 * unchanged.
 */
export function linkedNameNote(l: { printed: string; player: string }): string {
  return l.printed === l.player ? `Linked ${l.player}.` : `Linked ${l.printed} to ${l.player}.`;
}
