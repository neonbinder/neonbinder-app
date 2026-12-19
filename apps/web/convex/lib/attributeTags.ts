/**
 * NEO-743 — the card-tag vocabulary the code chip table does not know.
 *
 * Jason, 2026-12-07: "We should keep the mapping in a table so that we can
 * update it on the fly. Tidy Up should present an unknown tag to the admin to
 * define. They should have the option to fill in a name for it or drop it from
 * the listings."
 *
 * A card's chips (`cardChecklist.attributes`) are the record; this is
 * vocabulary about them, global, like a league. A token with a row here is
 * `named` (out of the title, "Name (TOKEN)." in the description, the name in
 * eBay Features) or `dropped` (out of all three). A token with no row is
 * UNKNOWN: it reads as production reads it (raw in the title, "Attribute: X."
 * in the description, raw in Features) and Tidy Up asks the admin about it.
 * The code chip table (`ATTRIBUTE_TOKENS`, the named traits, `UNMATCHED-*`, a
 * print run) always wins: a code token is never defined here.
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
  cardTraits,
  isCodeAttributeToken,
} from "./cardAttributes";
import { STARTING_TAGS } from "../../lib/cards/staff-code-tokens";

/** The longest chip argument `mapToChip` looks at (padding included). */
export const CHIP_ARG_MAX = 16;

const CHIP_TARGET_MESSAGE = "Pick one of NeonBinder's card-type chips or Rookie Card for that tag.";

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

/** Structural twin of `attributeTagMeaningValidator` (schema.ts). */
export type AttributeTagMeaning =
  | { kind: "named"; name: string }
  | { kind: "dropped" }
  // The token IS one of NB's card-type chips (`chipTargetProblem`).
  | { kind: "chip"; chip: string };

/** One token and what it means. `token` is `normalizeTagToken`'d. */
export type AttributeTagEntry = { token: string; meaning: AttributeTagMeaning };

/** The vocabulary as the listing code reads it. See the module note. */
export type AttributeTagMap = AttributeTagEntry[];

/** What the readers accept: a map, or a read-only slice of one. */
export type AttributeTagEntries = ReadonlyArray<AttributeTagEntry>;

/** Control characters, newlines and the Unicode line separators. */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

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
  if (name.includes("(") || name.includes(")")) {
    return { ok: false, message: "A name can't hold brackets." };
  }
  if (name.includes("<") || name.includes(">")) {
    return { ok: false, message: "A name can't hold angle brackets." };
  }
  return { ok: true, name };
}

/**
 * NEO-743 (Jason, 2026-12-07: "Yes, offer chips too"; 2026-12-08: "plus RC, so
 * ROO → Rookie Card works everywhere RC does") — why `chip` cannot be the
 * target of a mapped tag, or null when it can. Only the card-type chips
 * (`CARD_TYPE_CHIP_TOKENS`: TC CL LL AS HL RB PS AW CO DP IR PB 1ST) and RC
 * (`MAPPABLE_CHIP_TOKENS`) are offered. RC reads through `cardTraits(...,
 * tags)` (`rookie`) like the card-type chips read through `other`. The others
 * (AU, SP ... NUM, VAR, ERR, UER, MGR, FY) have their own behaviour read
 * straight off the stored list in places a vocabulary does not reach (the
 * autograph format, the manager role, the career gaps, Tidy Up's checks), so a
 * mapped token would half behave as one. `chip` is the chip's token as
 * `MAPPABLE_CHIP_TOKENS` spells it (upper case).
 */
export function chipTargetProblem(chip: string): string | null {
  // A chip is a handful of characters. An argument past the bound is refused
  // before it is trimmed or upper-cased, so a huge string is never copied.
  if (chip.length > CHIP_ARG_MAX) return CHIP_TARGET_MESSAGE;
  return MAPPABLE_CHIP_TOKENS.includes(chip.trim().toUpperCase()) ? null : CHIP_TARGET_MESSAGE;
}

/** A stored row as the overlay reads it. */
export type StoredTagRow = {
  token: string;
  meaning: AttributeTagMeaning;
  lastUpdated: number;
  forgotten?: boolean;
};

/** A tag in force: a live row, or a starting tag's overlay (`lastUpdated` 0). */
export type TagInForce = { token: string; meaning: AttributeTagMeaning; lastUpdated: number };

/**
 * NEO-915 — the tags in force, in token order: the live rows (a stored row
 * always wins; a forgotten one is hidden and so is its starting tag) plus
 * `{kind: "dropped"}` for each starting tag (`STARTING_TAGS`) that has no row.
 * A token that appears twice keeps its first row, as `tagMapFromRows` does.
 * The ONE place the overlay is applied: every reader of the table goes through
 * `attributeTagStore.ts`, which calls this.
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
    out.push({ token, meaning: row.meaning, lastUpdated: row.lastUpdated });
  }
  for (const token of STARTING_TAGS) {
    if (!seen.has(token)) out.push({ token, meaning: { kind: "dropped" }, lastUpdated: 0 });
  }
  return out.sort((a, b) => (a.token < b.token ? -1 : a.token > b.token ? 1 : 0));
}

/**
 * What a token meant before a write, as the readers saw it: the stored row's
 * meaning; undefined when the row is forgotten or there is none, except that a
 * starting tag with no row was `dropped` (not absent).
 */
export function tagMeaningBeforeWrite(
  row: Pick<StoredTagRow, "meaning" | "forgotten"> | null,
  token: string,
): AttributeTagMeaning | undefined {
  if (row) return row.forgotten === true ? undefined : row.meaning;
  return STARTING_TAGS.includes(normalizeTagToken(token)) ? { kind: "dropped" } : undefined;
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
    // A chip row whose target is not an offered chip reads as no row at all.
    if (row.meaning.kind === "chip" && chipTargetProblem(row.meaning.chip) !== null) continue;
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
  // The vocabulary is passed on: a token mapped to a chip reads as that chip,
  // a code token, so it is never unknown.
  return cardTraits({ attributes }, map).other.filter(
    (token) =>
      !isCodeAttributeToken(token) &&
      // A chip no row could hold (over the bound, or with a control character)
      // could never be answered, so Tidy Up would hold the card for it forever.
      tagTokenProblem(token) === null &&
      tagMeaningOf(map, token) === undefined,
  );
}

/** The description line a named tag gets: "Name (TOKEN)." */
export function namedTagDescriptionLine(name: string, token: string): string {
  return `${name} (${token}).`;
}
