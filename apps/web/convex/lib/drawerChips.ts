/**
 * NEO-915 — the chip toggles the card drawer's "Subset attributes" group shows,
 * and what pressing one does. Pure, in `convex/lib` beside `cardChips` so every
 * client reads the Tags list the same way (a native client calls the same
 * function when it ships a drawer).
 *
 * Jason: "If a tag has a chip then we show it in the attributes under that
 * chip." Chips are free text and can repeat across tags, so there is ONE toggle
 * per chip text (ignoring case), and pressing it acts on every tag that has the
 * chip.
 */

import { CARD_TYPE_CHIPS, isBuiltInChipText } from "./cardAttributes";
import {
  cardChips,
  normalizeTagToken,
  startingTagMap,
  type AttributeTagEntries,
} from "./attributeTags";

/** One toggle: a chip text and the tags that carry it. */
export type DrawerChip = {
  /** The chip upper-cased: what two spellings of one chip share. */
  key: string;
  /** The chip as the first tag using it spells it (list order): the toggle's text. */
  chip: string;
  /** The tags that carry this chip, in list order (their tokens). */
  tokens: string[];
  /** The distinct names of those tags, in the same order: the tooltip and the long form. */
  names: string[];
  /** The tag pressing the toggle ON adds: the one spelled like the chip, else the first using it. */
  addToken: string;
};

/**
 * The toggles for `tags`, in the drawer's order: the thirteen starting chips in
 * the order the drawer has always listed them (each only while some tag still
 * has it), then every other chip A to Z. A chip NeonBinder prints itself (RC
 * belongs to its own toggle in "Card attributes"; the server refuses the rest)
 * never gets a second toggle. With no list yet, the starting tags stand in, so
 * the group has its shape before the list loads.
 */
export function drawerChips(tags: AttributeTagEntries | undefined): DrawerChip[] {
  const list = tags ?? startingTagMap();
  const byKey = new Map<string, DrawerChip>();
  for (const entry of list) {
    const chip = entry.meaning.chip;
    if (chip === undefined || isBuiltInChipText(chip)) continue;
    const key = chip.toUpperCase();
    let found = byKey.get(key);
    if (!found) {
      found = { key, chip, tokens: [], names: [], addToken: entry.token };
      byKey.set(key, found);
    }
    found.tokens.push(entry.token);
    if (entry.meaning.name !== undefined && !found.names.includes(entry.meaning.name)) {
      found.names.push(entry.meaning.name);
    }
  }
  for (const found of byKey.values()) {
    // The tag spelled like the chip, else the first tag using it (`tokens[0]`).
    const spelled = normalizeTagToken(found.chip);
    found.addToken = found.tokens.includes(spelled) ? spelled : found.tokens[0]!;
  }
  const startingOrder = CARD_TYPE_CHIPS.map((t) => t.shown.toUpperCase());
  const starting = startingOrder.flatMap((key) => {
    const found = byKey.get(key);
    return found ? [found] : [];
  });
  const rest = [...byKey.values()]
    .filter((found) => !startingOrder.includes(found.key))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return [...starting, ...rest];
}

/** Is this chip on the card? (`cardChips` is the one reading of it.) */
export function isDrawerChipOn(
  chip: DrawerChip,
  attributes: ReadonlyArray<string> | null | undefined,
  tags: AttributeTagEntries | undefined,
): boolean {
  return cardChips(attributes, tags).some((entry) => entry.chip.toUpperCase() === chip.key);
}

/**
 * The card's attributes after pressing `chip`: on adds `addToken`; off removes
 * every tag on the card that has the chip. Order kept.
 */
export function toggledDrawerChip(
  chip: DrawerChip,
  attributes: ReadonlyArray<string>,
  tags: AttributeTagEntries | undefined,
): string[] {
  const on = cardChips(attributes, tags).find((entry) => entry.chip.toUpperCase() === chip.key);
  if (!on) return [...attributes, chip.addToken];
  const gone = new Set(on.tokens.map(normalizeTagToken));
  return attributes.filter((a) => !gone.has(normalizeTagToken(a)));
}
