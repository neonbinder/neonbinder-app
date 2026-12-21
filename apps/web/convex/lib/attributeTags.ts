/**
 * NEO-743 / NEO-915 — the card-tag vocabulary the code chip table does not know.
 *
 * Jason, 2026-12-07: "We should keep the mapping in a table so that we can
 * update it on the fly." NEO-915, 2026-12-19: "If a tag has no name and no chip
 * then it is dropped. If a tag has a chip then we show it in the attributes
 * under that chip. Note that Chip here should be a free text field maxing at
 * say 4 characters. These can duplicate. If a tag has a name then it is printed
 * in the description. All Chips get added to the title of the card."
 *
 * A card's chips (`cardChecklist.attributes`) are the record; this is
 * vocabulary about them, global, like a league. A token with a row is a TAG
 * with an optional `chip` (short text, shown in the card's attributes and in its
 * title) and an optional `name` (printed in the description, sent to eBay
 * Features). A tag with neither is left out of listings. A token with no row is
 * UNKNOWN: it reads as production reads it (raw in the title, "Attribute: X."
 * in the description, raw in Features) and Tidy Up asks the admin about it.
 * The code chip table (`ATTRIBUTE_TOKENS`, the named traits, `UNMATCHED-*`, a
 * print run) always wins: a code token is never defined here.
 *
 * ## Two shapes
 *
 * The TABLE holds `StoredAttributeTagMeaning`, a union of four kinds (the three
 * written before NEO-915 and the `tag` it writes now). EVERY reader sees
 * `AttributeTagMeaning` = `{chip?, name?}`, which `readTagMeaning` makes of any
 * row. Nothing outside this module and the one writer looks at a `kind`.
 *
 * Pure: no Convex imports, no env reads. The server (`attributeTagStore.ts`
 * is the one reader of the table) and the browser (the title preview, the
 * attention check) share it, as they share `cardAttributes.ts`.
 *
 * ## The map is a list
 *
 * `AttributeTagMap` is a plain array of entries, not a `Map`, because it
 * crosses the Convex wire (`ListingCardInputs.attributeTags`, the title
 * context, the eBay facts) and a token is free text that need not be a legal
 * object key. It holds at most `MAX_ATTRIBUTE_TAGS` entries; a card's own
 * slice of it (`tagMapForTokens`) is a handful.
 */

import {
  MAPPABLE_CHIP_TOKENS,
  attributeShownText,
  cardTraits,
  isBuiltInChipText,
  isCodeAttributeToken,
} from "./cardAttributes";
import {
  STARTING_TAGS,
  startingTagOf,
} from "../../lib/cards/staff-code-tokens";

/** A chip is 1-4 characters (after trim). */
export const ATTRIBUTE_TAG_CHIP_MAX = 4;

/** A chip argument longer than this is refused before it is trimmed (a chip is a handful of characters). */
const CHIP_ARG_MAX = 32;

/** The most tags there can be in force; the writers refuse past it. */
export const MAX_ATTRIBUTE_TAGS = 500;

/**
 * NEO-915 — the rows one range read takes: every tag in force, plus the hidden
 * rows of forgotten starting tags (at most one per starting tag).
 */
export const ATTRIBUTE_TAG_RANGE = MAX_ATTRIBUTE_TAGS + STARTING_TAGS.length;

/** A token is 1-32 UTF-16 units (after trim and upper-casing). */
export const ATTRIBUTE_TAG_TOKEN_MAX = 32;

/** A name is 1-40 characters (after trim and the one trailing full stop is stripped). */
export const ATTRIBUTE_TAG_NAME_MAX = 40;

/** Structural twin of `attributeTagMeaningValidator` (schema.ts): a row as the table holds it. */
export type StoredAttributeTagMeaning =
  | { kind: "named"; name: string }
  | { kind: "dropped" }
  // Written before NEO-915: the token IS one of NB's card-type chips or RC.
  | { kind: "chip"; chip: string }
  // NEO-915: what new saves write.
  | { kind: "tag"; chip?: string; name?: string };

/**
 * What a tag means, as every reader sees it (NEO-915): the chip it shows in the
 * card's attributes and title, and the name its description line says. Neither
 * set: the tag is left out of listings (`isTagLeftOut`). Never a `kind`.
 */
export type AttributeTagMeaning = { chip?: string; name?: string };

/** One token and what it means. `token` is `normalizeTagToken`'d. */
export type AttributeTagEntry = { token: string; meaning: AttributeTagMeaning };

/** The vocabulary as the listing code reads it. See the module note. */
export type AttributeTagMap = AttributeTagEntry[];

/** What the readers accept: a map, or a read-only slice of one. */
export type AttributeTagEntries = ReadonlyArray<AttributeTagEntry>;

/** Control characters, newlines and the Unicode line separators. */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * Format, surrogate and separator characters nobody can see (zero-widths, bidi
 * overrides, the soft hyphen, a lone surrogate). The same Unicode-property test
 * `normalizeListingShortName` uses; that module imports Convex, this one stays
 * pure, so the pattern is written here too. No literal invisible character
 * appears in this source.
 */
const INVISIBLE_CHARS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

/** A chip as `cardTraits` compares it: trimmed and upper-cased, nothing else. */
export function normalizeTagToken(raw: string): string {
  return raw.trim().toUpperCase();
}

/**
 * Why `raw` cannot be a vocabulary token, or null when it can. The message is
 * the operator's, so it names no internals.
 */
export function tagTokenProblem(raw: string): string | null {
  const token = normalizeTagToken(raw);
  if (token.length === 0) return "A tag needs some text.";
  if (token.length > ATTRIBUTE_TAG_TOKEN_MAX) {
    return `A tag is at most ${ATTRIBUTE_TAG_TOKEN_MAX} characters.`;
  }
  if (CONTROL_CHARS.test(token)) return "A tag can't hold line breaks or control characters.";
  return null;
}

/**
 * The name the operator typed as it is stored: trimmed, ONE trailing full
 * stop stripped (the description line adds its own: "Name (TOKEN)."), then
 * trimmed again. Refused when empty, over `ATTRIBUTE_TAG_NAME_MAX`, carrying a
 * control character or newline, or carrying a bracket (the description's
 * "Name (TOKEN)." shape is how Regenerate recognises a generated line) or an
 * angle bracket.
 */
export function normalizeTagName(
  raw: string,
): { ok: true; name: string } | { ok: false; message: string } {
  let name = raw.trim();
  if (name.endsWith(".")) name = name.slice(0, -1).trim();
  if (name.length === 0) return { ok: false, message: "A name can't be blank." };
  if (name.length > ATTRIBUTE_TAG_NAME_MAX) {
    return { ok: false, message: `A name is at most ${ATTRIBUTE_TAG_NAME_MAX} characters.` };
  }
  if (CONTROL_CHARS.test(name)) {
    return { ok: false, message: "A name can't hold line breaks or control characters." };
  }
  if (INVISIBLE_CHARS.test(name)) {
    return { ok: false, message: "A name can't hold zero-width or invisible characters." };
  }
  if (name.includes("(") || name.includes(")")) {
    return { ok: false, message: "A name can't hold brackets." };
  }
  if (name.includes("<") || name.includes(">")) {
    return { ok: false, message: "A name can't hold angle brackets." };
  }
  return { ok: true, name };
}

/** Characters a chip cannot hold: round, square, curly and angle brackets. */
const CHIP_BRACKETS = /[()[\]{}<>]/;

/**
 * NEO-915 (Jason: "Chip here should be a free text field maxing at say 4
 * characters. These can duplicate") — the chip the operator typed as it is
 * stored: trimmed, 1 to `ATTRIBUTE_TAG_CHIP_MAX` characters, the case as typed
 * (a space inside is fine). Refused when blank, too long, carrying a bracket, an
 * angle bracket, a control character or an invisible one (zero-width, bidi, soft
 * hyphen, lone surrogate), or when it is the text of a chip
 * NeonBinder prints itself (SP, AU, AUTO, ... `isBuiltInChipText`): those are
 * read straight off the stored list, so a tag sharing the text would half work.
 * RC is the one built-in a tag may take; it keeps its alias (`chipAliasOf`:
 * "ROO" with the chip "RC" is the rookie trait). Duplicates among tags are
 * allowed.
 */
export function normalizeTagChip(
  raw: string,
): { ok: true; chip: string } | { ok: false; message: string } {
  // A huge argument is refused before it is trimmed or copied.
  if (raw.length > CHIP_ARG_MAX) {
    return { ok: false, message: `A chip is at most ${ATTRIBUTE_TAG_CHIP_MAX} characters.` };
  }
  const chip = raw.trim();
  if (chip.length === 0) return { ok: false, message: "A chip can't be blank." };
  if (Array.from(chip).length > ATTRIBUTE_TAG_CHIP_MAX) {
    return { ok: false, message: `A chip is at most ${ATTRIBUTE_TAG_CHIP_MAX} characters.` };
  }
  if (CONTROL_CHARS.test(chip)) {
    return { ok: false, message: "A chip can't hold line breaks or control characters." };
  }
  if (INVISIBLE_CHARS.test(chip)) {
    return { ok: false, message: "A chip can't hold zero-width or invisible characters." };
  }
  if (CHIP_BRACKETS.test(chip)) {
    return { ok: false, message: "A chip can't hold brackets or angle brackets." };
  }
  if (chip.toUpperCase() !== "RC" && isBuiltInChipText(chip)) {
    return {
      ok: false,
      message: `NeonBinder already uses ${chip} for its own chip. Pick different letters.`,
    };
  }
  return { ok: true, chip };
}

/** Does this tag say nothing to print: no chip and no name? Then it is left out of listings. */
export function isTagLeftOut(meaning: AttributeTagMeaning): boolean {
  return meaning.chip === undefined && meaning.name === undefined;
}

/** `{chip?, name?}` with each field only when it says something (a blank is none). */
function cleanMeaning(chip: string | undefined, name: string | undefined): AttributeTagMeaning {
  const c = chip?.trim();
  const n = name?.trim();
  return {
    ...(c ? { chip: c } : {}),
    ...(n ? { name: n } : {}),
  };
}

/**
 * NEO-915 — the ONE reading of a stored row: any kind becomes `{chip?, name?}`.
 * - `tag`: its chip and name.
 * - `named`: the name alone (it had no chip).
 * - `dropped`: neither (left out).
 * - `chip`: the old alias of a card-type chip or RC. A card-type chip reads as
 *   that chip's starting tag (the chip as it prints, "1st" for 1ST, and its
 *   starting name: "CO" is chip CO, name "Coach"); RC reads as the chip RC.
 *   A target the old code never offered reads as neither.
 */
export function readTagMeaning(stored: StoredAttributeTagMeaning): AttributeTagMeaning {
  switch (stored.kind) {
    case "tag":
      return cleanMeaning(stored.chip, stored.name);
    case "named":
      return cleanMeaning(undefined, stored.name);
    case "dropped":
      return {};
    case "chip": {
      const target = stored.chip.trim().toUpperCase();
      if (!MAPPABLE_CHIP_TOKENS.includes(target)) return {};
      if (target === "RC") return { chip: "RC" };
      const starting = startingTagOf(target);
      return starting ? cleanMeaning(starting.chip, starting.name) : {};
    }
  }
}

/** A meaning as the table stores it (NEO-915: always the `tag` kind). */
export function storedTagMeaning(meaning: AttributeTagMeaning): StoredAttributeTagMeaning {
  return {
    kind: "tag",
    ...(meaning.chip !== undefined ? { chip: meaning.chip } : {}),
    ...(meaning.name !== undefined ? { name: meaning.name } : {}),
  };
}

/** Do two meanings say the same chip and name? */
export function sameTagMeaning(a: AttributeTagMeaning, b: AttributeTagMeaning): boolean {
  return a.chip === b.chip && a.name === b.name;
}

/** A stored row as the overlay reads it. */
export type StoredTagRow = {
  token: string;
  meaning: StoredAttributeTagMeaning;
  lastUpdated: number;
  forgotten?: boolean;
};

/** A tag in force: a live row, or a starting tag's overlay (`lastUpdated` 0). */
export type TagInForce = { token: string; meaning: AttributeTagMeaning; lastUpdated: number };

/** A starting tag's record as a meaning (a staff code has neither field). */
function startingMeaning(tag: { chip?: string; name?: string }): AttributeTagMeaning {
  return cleanMeaning(tag.chip, tag.name);
}

/**
 * NEO-915 — the tags in force, in token order: the live rows (a stored row
 * always wins; a forgotten one is hidden and so is its starting tag) plus the
 * starting record (`STARTING_TAGS`) of each starting tag that has no row. A
 * token that appears twice keeps its first row, as `tagMapFromRows` does. The
 * ONE place the overlay is applied: every reader of the table goes through
 * `attributeTagStore.ts`, which calls this. Every meaning is read through
 * `readTagMeaning`, so a row of any kind gives `{chip?, name?}`.
 */
export function tagsInForce(rows: ReadonlyArray<StoredTagRow>): TagInForce[] {
  const seen = new Set<string>();
  const out: TagInForce[] = [];
  for (const row of rows) {
    const token = normalizeTagToken(row.token);
    if (seen.has(token)) continue;
    seen.add(token);
    // The code table wins: a row whose token later became one of NB's own chips
    // is not in force, or the parser would claim it and the upload refuse it.
    if (row.forgotten === true || isCodeAttributeToken(token)) continue;
    out.push({ token, meaning: readTagMeaning(row.meaning), lastUpdated: row.lastUpdated });
  }
  for (const tag of STARTING_TAGS) {
    if (!seen.has(tag.token)) out.push({ token: tag.token, meaning: startingMeaning(tag), lastUpdated: 0 });
  }
  return out.sort((a, b) => (a.token < b.token ? -1 : a.token > b.token ? 1 : 0));
}

/**
 * What a token meant before a write, as the readers saw it: the stored row's
 * meaning (read through `readTagMeaning`); undefined when the row is forgotten
 * or there is none, except that a starting tag with no row was its starting
 * record (not absent).
 */
export function tagMeaningBeforeWrite(
  row: Pick<StoredTagRow, "meaning" | "forgotten"> | null,
  token: string,
): AttributeTagMeaning | undefined {
  if (row) return row.forgotten === true ? undefined : readTagMeaning(row.meaning);
  const starting = startingTagOf(normalizeTagToken(token));
  return starting ? startingMeaning(starting) : undefined;
}

/**
 * The starting tags as the vocabulary a reader with no database gets (the Set
 * Up demo, the rename overlay's `get`-only readers): production's reading of a
 * fresh deployment. A new array each call, so a caller may not change another's.
 */
export function startingTagMap(): AttributeTagMap {
  return tagMapFromRows(tagsInForce([]));
}

/**
 * The vocabulary from the table's rows, in the order given (the table's
 * `by_token` order). A token that appears twice keeps its first row (the
 * readers are `.first()`, so a duplicate can never brick a page). A row for a
 * token the code now knows is dropped: the code wins.
 */
export function tagMapFromRows(
  rows: ReadonlyArray<{ token: string; meaning: AttributeTagMeaning }>,
): AttributeTagMap {
  const seen = new Set<string>();
  const out: AttributeTagEntry[] = [];
  for (const row of rows) {
    const token = normalizeTagToken(row.token);
    if (token.length === 0 || seen.has(token) || isCodeAttributeToken(token)) continue;
    seen.add(token);
    out.push({ token, meaning: row.meaning });
  }
  return out;
}

/** What `token` means in `map`; undefined when it is unknown (or a code token). */
export function tagMeaningOf(
  map: AttributeTagEntries | undefined,
  token: string,
): AttributeTagMeaning | undefined {
  if (!map || map.length === 0) return undefined;
  const want = normalizeTagToken(token);
  if (isCodeAttributeToken(want)) return undefined;
  return map.find((entry) => entry.token === want)?.meaning;
}

/**
 * The slice of `map` that `tokens` use, in the tokens' order, once each: what
 * a card's listing inputs carry (`ListingCardInputs.attributeTags`). Empty
 * when no token has a row.
 */
export function tagMapForTokens(
  map: AttributeTagEntries | undefined,
  tokens: ReadonlyArray<string>,
): AttributeTagEntry[] {
  if (!map || map.length === 0) return [];
  const out: AttributeTagEntry[] = [];
  const seen = new Set<string>();
  for (const raw of tokens) {
    const want = normalizeTagToken(raw);
    if (seen.has(want)) continue;
    seen.add(want);
    const meaning = tagMeaningOf(map, want);
    if (meaning) out.push({ token: want, meaning });
  }
  return out;
}

/**
 * `map` with `token` set to `meaning` (or removed when `meaning` is
 * undefined). How a page reads a card "as it was" before a define.
 */
export function withTagMeaning(
  map: AttributeTagEntries | undefined,
  token: string,
  meaning: AttributeTagMeaning | undefined,
): AttributeTagMap {
  const want = normalizeTagToken(token);
  const rest = (map ?? []).filter((entry) => entry.token !== want);
  return meaning ? [...rest, { token: want, meaning }] : rest;
}

/**
 * The chips on a card that nothing defines: in `cardTraits().other` (so not a
 * named trait, `UNMATCHED-*` or a print run), not a code chip, and without a
 * row in `map`, and that a row could hold (`tagTokenProblem`). As stored
 * (trimmed), in stored order, once each. The attention item `unknownTag` is
 * exactly this.
 */
export function unknownTagTokens(
  attributes: ReadonlyArray<string> | null | undefined,
  map: AttributeTagEntries | undefined,
): string[] {
  if (!attributes || attributes.length === 0) return [];
  // The vocabulary is passed on: a token whose tag has the chip RC reads as the
  // RC chip, a code token, so it is never unknown.
  return cardTraits({ attributes }, map).other.filter(
    (token) =>
      !isCodeAttributeToken(token) &&
      // A chip no row could hold (over the bound, or with a control character)
      // could never be answered, so Tidy Up would hold the card for it forever.
      tagTokenProblem(token) === null &&
      tagMeaningOf(map, token) === undefined,
  );
}

/**
 * The description line a tag with a name gets: "Name (TOKEN)." The token reads
 * as its shown text ("1ST" is "1st": "First Card (1st).").
 */
export function namedTagDescriptionLine(name: string, token: string): string {
  return `${name} (${attributeShownText(token)}).`;
}

/** One chip on a card: its text, the stored tags that show it, and their names. */
export type CardChip = {
  /** The chip as the first tag using it spells it. */
  chip: string;
  /** The card's stored tokens whose tag has this chip, in stored order, once each. */
  tokens: string[];
  /** The names of those tags, in the same order, each once (for a hover or a search). */
  names: string[];
};

/**
 * NEO-915 — the chips a card shows, from its stored tokens and the tags: ONE
 * entry per chip text, ignoring case ("ll" and "LL" are one chip), in the order
 * its first tag appears on the card. The single reading the title, the row
 * badges, the drawer and the search share, so two tags with one chip show it
 * once. Only a stored token whose tag has a chip counts: an unknown token, a
 * tag with a name only and a left-out tag have none; a token mapped to the RC
 * chip is the rookie trait (`cardTraits`), not an entry here; a code chip (AU,
 * SP ...) has no tag. `tags` is the vocabulary (`AttributeTagMap`, or a
 * card's slice of it).
 */
export function cardChips(
  attributes: ReadonlyArray<string> | null | undefined,
  tags: AttributeTagEntries | undefined,
): CardChip[] {
  if (!attributes || attributes.length === 0 || !tags || tags.length === 0) return [];
  const byKey = new Map<string, CardChip>();
  for (const token of cardTraits({ attributes }, tags).other) {
    const meaning = tagMeaningOf(tags, token);
    if (meaning?.chip === undefined) continue;
    const key = meaning.chip.toUpperCase();
    let entry = byKey.get(key);
    if (!entry) {
      entry = { chip: meaning.chip, tokens: [], names: [] };
      byKey.set(key, entry);
    }
    entry.tokens.push(token);
    if (meaning.name !== undefined && !entry.names.includes(meaning.name)) entry.names.push(meaning.name);
  }
  return [...byKey.values()];
}
