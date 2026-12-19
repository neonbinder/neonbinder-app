import {
  cardChips,
  isTagLeftOut,
  normalizeTagToken,
  tagMeaningOf,
  type AttributeTagMap,
} from "../../convex/lib/attributeTags";
import {
  attributeShownText,
  chipAliasOf,
  isCodeAttributeToken,
} from "../../convex/lib/cardAttributes";
import { readOnlyTagSrSuffix, readOnlyTagTitle } from "./tag-pill-title";

/**
 * Map raw attribute tokens to display-friendly badge content. Each attribute
 * wears one hue's fill, edge and ink (`pick-*` roles, app/theme.css), the same
 * family the collection demo's badges use.
 * "unmatched-bsc" / "unmatched-sl" indicate cards that only appeared on
 * one side during reconciliation — surfaced to the user as a review tag.
 */
export function badgeLabel(token: string): { label: string; cls: string } {
  switch (token) {
    case "RC":
      return { label: "RC", cls: "bg-pick-amber text-pick-amber-ink border-pick-amber-rule" };
    case "AU":
      return { label: "AU", cls: "bg-pick-purple text-pick-purple-ink border-pick-purple-rule" };
    case "RELIC":
      return { label: "RELIC", cls: "bg-pick-pink text-pick-pink-ink border-pick-pink-rule" };
    case "SP":
    case "SSP":
      return { label: token, cls: "bg-pick-red text-pick-red-ink border-pick-red-rule" };
    case "NUM":
      return { label: "#'d", cls: "bg-pick-emerald text-pick-emerald-ink border-pick-emerald-rule" };
    case "unmatched-bsc":
    case "unmatched-sl":
      return { label: token === "unmatched-bsc" ? "SL only" : "BSC only", cls: "bg-pick-orange/40 text-pick-orange-ink border-pick-orange-rule" };
    default:
      return { label: attributeShownText(token), cls: "bg-chip text-ink-2 border-control" };
  }
}

export type RowBadge = { key: string; label: string; cls: string; title?: string; spoken: string };

/**
 * NEO-743 / NEO-915 — the badges one row prints. A tag with a chip is that
 * chip's badge (`cardChips`): the chip text once however many of the card's
 * tags share it, the tags' names on hover and, for a screen reader, in
 * `spoken`. A token the vocabulary matches to RC is the RC badge (once, with the chip when it is stored too); a tag with a
 * name and no chip reads "HC · Head Coach"; one left out of listings (no chip,
 * no name) is dashed and struck through; one nothing defines yet is the plain
 * badge with "No name yet" on hover. A code chip is as it was.
 */
export function rowBadges(attributes: readonly string[], tags: AttributeTagMap | undefined): RowBadge[] {
  const out: RowBadge[] = [];
  const seen = new Set<string>();
  const chips = cardChips(attributes, tags);
  for (const attr of attributes) {
    const token = chipAliasOf(tags, attr) ?? attr;
    const chip = chips.find((entry) => entry.tokens.some((t) => normalizeTagToken(t) === normalizeTagToken(attr)));
    if (chip) {
      const key = chip.chip.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        label: chip.chip,
        cls: badgeLabel(key).cls,
        title: chip.names.length > 0 ? chip.names.join(", ") : undefined,
        // The hover is not reliably announced, so a screen reader hears the names too
        // (the way a read-only tag's "(dropped from listings)" is). No name, nothing.
        spoken: chip.names.length > 0 ? ` (${chip.names.join(", ")})` : "",
      });
      continue;
    }
    if (seen.has(token)) continue;
    seen.add(token);
    const { label, cls } = badgeLabel(token);
    const isTag = token === attr && attr.trim() !== "" && !isCodeAttributeToken(attr);
    if (!isTag) {
      out.push({ key: token, label, cls, spoken: "" });
      continue;
    }
    const meaning = tagMeaningOf(tags, attr);
    out.push({
      key: token,
      label: meaning?.name !== undefined ? `${label} · ${meaning.name}` : label,
      cls: meaning !== undefined && isTagLeftOut(meaning) ? `${cls} border-dashed line-through` : cls,
      title: tags === undefined ? undefined : readOnlyTagTitle(tags, attr),
      spoken: readOnlyTagSrSuffix(tags, attr),
    });
  }
  return out;
}

/**
 * NEO-797 — what a re-sync's attributes change looks like in badge words.
 *
 * The same words the Set Builder row prints (`rowBadges`), compared by badge
 * key: a badge only the old tokens wear is `removed`, one only the new tokens
 * wear is `added`, and a badge both wear is left out.
 */
export function badgeWordDiff(
  oldTokens: readonly string[],
  newTokens: readonly string[],
  tags: AttributeTagMap | undefined,
): { removed: RowBadge[]; added: RowBadge[] } {
  const oldBadges = rowBadges(oldTokens, tags);
  const newBadges = rowBadges(newTokens, tags);
  const oldKeys = new Set(oldBadges.map((b) => b.key));
  const newKeys = new Set(newBadges.map((b) => b.key));
  return {
    removed: oldBadges.filter((b) => !newKeys.has(b.key)),
    added: newBadges.filter((b) => !oldKeys.has(b.key)),
  };
}
