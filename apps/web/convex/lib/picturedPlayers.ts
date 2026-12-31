/**
 * NEO-1052, NEO-1107 — does a variation picture the same player(s) as its plain
 * card? One rule for the checklist commit (`commitCardChecklist`) and the
 * parallel build (`rookieFromPlainCard`). Pure.
 */

import { rosterCompareKey } from "../../lib/entities/normalize-name";

/** Who a card pictures. */
export type PicturedPlayers = {
  linkedIds: ReadonlyArray<string>;
  /** The names it prints, linked or still pending. */
  names: ReadonlyArray<string>;
  /** Whether any printed name has no player behind it yet. */
  pending: boolean;
};

/**
 * The same linked players when both cards are wholly linked, else the same
 * printed names through the shared name matcher. A card naming nobody pictures
 * no one in particular.
 */
export function picturesSamePlayers(a: PicturedPlayers, b: PicturedPlayers): boolean {
  if (a.linkedIds.length > 0 && b.linkedIds.length > 0 && !a.pending && !b.pending) {
    const ids = new Set(a.linkedIds);
    const others = new Set(b.linkedIds);
    return ids.size === others.size && [...ids].every((id) => others.has(id));
  }
  const key = rosterCompareKey(a.names);
  return key !== "" && key === rosterCompareKey(b.names);
}
