import { tagMeaningOf, type AttributeTagMap } from "../../convex/lib/attributeTags";
import { isCodeAttributeToken } from "../../convex/lib/cardAttributes";
import { chipChoiceLabel } from "./tag-chip-choices";

/** A read-only pill's hover for a code chip the drawer shows but does not toggle, and while the vocabulary is unread. */
export const TAG_PILL_UNKNOWN_TITLE = "Set when the card was made or matched — not editable here";

/** A tag with no vocabulary row: it prints as it is until someone names it. */
export const TAG_PILL_NO_NAME_TITLE = "No name yet. Name it in Tidy Up.";

/** NEO-743 — a dropped tag's hover. */
export const TAG_PILL_DROPPED_TITLE = "Dropped from listings";

/**
 * NEO-743 — the hover of a card attribute pill the drawer shows read-only:
 *
 * - named: the name the admin gave it;
 * - dropped: "Dropped from listings";
 * - matched to a chip: "Matches chip: Coach (CO)" (the drawer shows no pill for
 *   such a tag, its chip's toggle is pressed instead; the row's hover keeps it);
 * - a tag nothing defines yet (a vocabulary that has been read and has no row
 *   for it): "No name yet. Name it in Tidy Up.";
 * - a code chip the drawer cannot toggle, or a vocabulary not read yet:
 *   "Set when the card was made or matched — not editable here".
 */
export function readOnlyTagTitle(map: AttributeTagMap | undefined, token: string): string {
  const meaning = tagMeaningOf(map, token);
  if (meaning?.kind === "named") return meaning.name;
  if (meaning?.kind === "dropped") return TAG_PILL_DROPPED_TITLE;
  if (meaning?.kind === "chip") return `Matches chip: ${chipChoiceLabel(meaning.chip)}`;
  if (map === undefined || isCodeAttributeToken(token)) return TAG_PILL_UNKNOWN_TITLE;
  return TAG_PILL_NO_NAME_TITLE;
}

/**
 * NEO-743 — what a screen reader hears after a read-only tag pill's text, in
 * place of the hover (a `title` is not reliably announced): " (dropped from
 * listings)" for a dropped tag, and nothing otherwise (a named tag's name is
 * in the pill's own text, see `readOnlyTagText`).
 */
export function readOnlyTagSrSuffix(map: AttributeTagMap | undefined, token: string): string {
  return tagMeaningOf(map, token)?.kind === "dropped" ? " (dropped from listings)" : "";
}

/** The pill's visible text: "HC · Head Coach" for a named tag, the token otherwise. */
export function readOnlyTagText(map: AttributeTagMap | undefined, token: string): string {
  const meaning = tagMeaningOf(map, token);
  return meaning?.kind === "named" ? `${token} · ${meaning.name}` : token;
}

/**
 * NEO-743 — the pill's look, neutral for every state so the colour is never the
 * signal: a named tag is a solid chip, a dropped tag is dashed and struck
 * through, one nothing defines is the plain chip.
 */
export function readOnlyTagClass(map: AttributeTagMap | undefined, token: string): string {
  const base = "rounded border px-2 py-0.5 text-xs text-ink-2";
  return tagMeaningOf(map, token)?.kind === "dropped"
    ? `${base} border-dashed border-control bg-transparent line-through`
    : `${base} border-control bg-chip`;
}

/**
 * NEO-743 — the room `LeftOutPills` may use to say "Not in the stored title."
 * instead of "Left out to fit": the characters the title has under its cap,
 * but only when every pill is a card tag with no definition of its own (a
 * token the card stores that no code chip owns), so a title missing a piece for
 * any other reason keeps its words. Undefined otherwise.
 */
export function tagRoomForLeftOut(
  items: readonly string[],
  attributes: readonly string[] | undefined,
  titleLength: number,
  cap: number,
): number | undefined {
  if (items.length === 0 || !attributes) return undefined;
  const tags = new Set(
    attributes.filter((a) => a.trim() !== "" && !isCodeAttributeToken(a)).map((a) => a.trim().toUpperCase()),
  );
  return items.every((item) => tags.has(item.trim().toUpperCase())) ? cap - titleLength : undefined;
}
