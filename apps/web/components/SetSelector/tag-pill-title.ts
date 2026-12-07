import { tagMeaningOf, type AttributeTagMap } from "../../convex/lib/attributeTags";

/** A read-only tag pill's hover while the tag has no vocabulary row (and for every code chip). */
export const TAG_PILL_UNKNOWN_TITLE = "Set when the card was made or matched — not editable here";

/** NEO-743 — a dropped tag's hover. */
export const TAG_PILL_DROPPED_TITLE = "Dropped from listings";

/**
 * NEO-743 — the hover of a card attribute pill the drawer shows read-only:
 * the name when the admin named the tag, "Dropped from listings" when they
 * dropped it, and the pill's own text when nothing defines it (unknown, a code
 * chip, or the vocabulary not read yet: `tagMeaningOf` is undefined for each).
 */
export function readOnlyTagTitle(map: AttributeTagMap | undefined, token: string): string {
  const meaning = tagMeaningOf(map, token);
  if (!meaning) return TAG_PILL_UNKNOWN_TITLE;
  return meaning.kind === "named" ? meaning.name : TAG_PILL_DROPPED_TITLE;
}

/**
 * NEO-743 — what a screen reader hears after a read-only tag pill's text, in
 * place of the hover (a `title` is not reliably announced): " (Black Star)" for
 * a named tag, " (dropped from listings)" for a dropped one, and nothing for an
 * unknown tag, a code chip or an unread vocabulary.
 */
export function readOnlyTagSrSuffix(map: AttributeTagMap | undefined, token: string): string {
  const meaning = tagMeaningOf(map, token);
  if (!meaning) return "";
  return meaning.kind === "named" ? ` (${meaning.name})` : " (dropped from listings)";
}
