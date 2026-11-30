/**
 * NEO-694 — a pending player name that a linked name on the same card already
 * covers.
 *
 * A card keeps the player names it printed in two places: `playerLinks[].nameOnCard`
 * (answered) and `pendingPlayerNames` (waiting). "Wikelman González" linked and
 * "Wikelman Gonzalez" waiting are one name under the shared fold
 * (`normalizeEntityName`: accents, case, edge space), so the card showed a
 * further Player row for a name it had already answered. The answer paths
 * (`tidyCardWrites.planNameChange`) drop the pending spelling when they link;
 * a writer that ADDS a pending name uses this to avoid adding one the card's
 * links already hold. Pure.
 */

import { normalizeEntityName } from "../../lib/entities/normalize-name";

/** `pending` without the names a link in `links` already covers (order kept). */
export function withoutLinkedNames(
  pending: readonly string[],
  links: ReadonlyArray<{ nameOnCard: string }> | undefined,
): string[] {
  if (!links || links.length === 0) return [...pending];
  const linked = new Set(links.map((l) => normalizeEntityName(l.nameOnCard)));
  return pending.filter((name) => !linked.has(normalizeEntityName(name)));
}
