import { useMemo } from "react";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { tagMapFromRows, type AttributeTagMap } from "../../convex/lib/attributeTags";

/**
 * NEO-743 — the card-tag vocabulary (`api.attributeTags.list`) as the pure
 * attention rule reads it (`LiveAttention.knownTags`).
 *
 * ONE subscription per screen: the checklist (or the walk's host) calls this
 * once and passes the map down, so the "N need you" pill, the row badge, the
 * walk, the search word and the drawer's tag hover all read the same answer.
 * `undefined` until the first answer arrives: an unread vocabulary raises
 * nothing (missing data is not a claim). An empty array is an answer: every
 * non-code chip is then unknown.
 *
 * The map is built by `tagMapFromRows`, the function the server reads the same
 * table through, so the client and the listing code hold one vocabulary: a
 * code token's row or a duplicate reads as no row at all here too. A meaning
 * is `{chip?, name?}` (NEO-915); the list is live, so a chip an admin gives a
 * tag reaches every screen that reads this map, an open drawer included.
 *
 * Admin only (`api.attributeTags.list` is `requireAdmin`): the set builder
 * reads it, the collector-facing pages never do.
 */
export function useKnownTags(): AttributeTagMap | undefined {
  const rows = useQuery(api.attributeTags.list, {});
  return useMemo(
    () => (Array.isArray(rows) ? tagMapFromRows(rows) : undefined),
    [rows],
  );
}
