/**
 * NEO-871 - the tags a minor-league staff card prints after the name ("Brett
 * Kennedy PC", "Jacoby Dale HC / TA", "Caitlin Haworth MP / N"), taken off
 * before the name is split into people and matched.
 *
 * NEO-871 (Jason): "When a name ends in a run of known staff codes, take the
 * whole run off before the name is split into people and matched." NEO-915
 * (Jason, 2026-12-19: "I'm still unclear why we don't want them to work the
 * same?", "we should store them all"): the codes ARE tags (`attributeTags`,
 * Catalog -> Tags), and a code taken off the end of a name is stored in the card's
 * `attributes`, as a trailing "LL" is. The tags in force are an argument, never
 * a default: a caller that forgot to read them would otherwise parse with a list
 * nobody chose.
 *
 * Same shape as `takeTrailingChipTokens` (`./chip-name-tokens`): capitals only,
 * whole tokens, spaces and commas tolerated, slashes between codes part of the
 * run, index-based and linear (a name is a third party's), never a backtracking
 * regex. Pure leaf module, browser-safe, shared by the BSC and SportLots
 * adapters, the published-checklist parser and the edit-names mutation.
 *
 * NOT in `splitMarketplacePlayerNames`: that also reads SAVED cards (listing
 * titles, the "swap the spelling" offer), and a saved "Brett Kennedy PC" must
 * keep its code there.
 */

/**
 * A starting tag as a record: the token a card stores, and the two things the
 * Tags page lets an admin say about it (NEO-915, Jason, 2026-12-19: "If a tag
 * has no name and no chip then it is dropped"; "If a tag has a name then it is
 * printed in the description"; every chip is shown in the card's attributes and
 * in its title). `chip` is the short text (at most 4 characters); `name` is the
 * description's words. A record with neither is a staff code: stored on the
 * card, left out of listings until the admin gives it a chip or a name.
 */
export type StartingTag = { readonly token: string; readonly chip?: string; readonly name?: string };

/**
 * The tags a fresh deployment starts with. They are an overlay in the one
 * reader of the table (`convex/lib/attributeTagStore.ts`), not a seed: a tag
 * with no row reads as this record until the admin edits it or forgets it.
 *
 * NEO-915 (Jason: "the 13 fixed card-type chips become starting tags with chip
 * and name filled in, editable"): the first 17 are the staff codes (neither
 * field); the last 13 are the card-type chips with today's words, in the order
 * the drawer has always listed them. `1ST` prints "1st", as it always has.
 */
export const STARTING_TAGS: readonly StartingTag[] = [
  { token: "AT" }, { token: "SCO" }, { token: "HC" }, { token: "PC" }, { token: "BC" },
  { token: "CM" }, { token: "GM" }, { token: "ACO" }, { token: "MP" }, { token: "TA" },
  { token: "MAS" }, { token: "SC" }, { token: "INH" }, { token: "GA" }, { token: "KYU" },
  { token: "SAGM" }, { token: "N" },
  { token: "TC", chip: "TC", name: "Team Card" },
  { token: "CL", chip: "CL", name: "Checklist" },
  { token: "LL", chip: "LL", name: "League Leaders" },
  { token: "AS", chip: "AS", name: "All-Star" },
  { token: "HL", chip: "HL", name: "Highlight" },
  { token: "RB", chip: "RB", name: "Record Breaker" },
  { token: "PS", chip: "PS", name: "Postseason" },
  { token: "AW", chip: "AW", name: "Award Winner" },
  { token: "CO", chip: "CO", name: "Coach" },
  { token: "DP", chip: "DP", name: "Draft Pick" },
  { token: "IR", chip: "IR", name: "Instant Replay" },
  { token: "PB", chip: "PB", name: "Pro Bowl" },
  { token: "1ST", chip: "1st", name: "First Card" },
];

/** The starting tags' tokens, in the order above. */
export const STARTING_TAG_TOKENS: readonly string[] = STARTING_TAGS.map((tag) => tag.token);

/** The starting tag for `token` (trimmed, upper-cased), or undefined. */
export function startingTagOf(token: string): StartingTag | undefined {
  const want = token.trim().toUpperCase();
  return STARTING_TAGS.find((tag) => tag.token === want);
}

/** Code-table chips that always come off a name's end, whatever the Tags list says. */
export const ALWAYS_NAME_TAGS: readonly string[] = ["MGR"];

/** At most this many distinct codes come off one name; a longer run is left on the name. */
export const MAX_NAME_TAGS_PER_NAME = 24;

/** The set the rule takes: every tag that may come off a name's end, upper case. */
export type NameTagSet = ReadonlySet<string>;

/** A tag the rule can read off a name's end: capitals, two or more (and "N", below). */
const NAME_TAG_SHAPE = /^[A-Z]{2,}$/;

/**
 * "1ST" is a tag (the first-card chip) but never capitals only: it is in the
 * set, so the chip reader knows it is on the list ("1st" and FBC follow it),
 * and the end-of-name reader skips it.
 */
const FIRST_CARD_TOKEN = "1ST";

/** "N" is a code only right after another code ("MP / N"); on its own it is never taken off. */
const AFTER_CODE_ONLY = "N";

/**
 * The set the rule takes, from the tokens of the tags in force (the Tags list;
 * a starting-tag record counts as its token): each upper-cased, kept when it is
 * capitals of two or more (or "N", or "1ST", which the end-of-name reader
 * itself never takes), plus MGR, which is always read.
 */
export function nameTagSetOf(tokens: Iterable<string | { readonly token: string }>): NameTagSet {
  const out = new Set<string>(ALWAYS_NAME_TAGS);
  for (const entry of tokens) {
    const token = (typeof entry === "string" ? entry : entry.token).trim().toUpperCase();
    if (NAME_TAG_SHAPE.test(token) || token === AFTER_CODE_ONLY || token === FIRST_CARD_TOKEN) out.add(token);
  }
  return out;
}

/** The starting tags as the set the rule takes (the tests' and the demo's list). */
export const STARTING_NAME_TAGS: NameTagSet = nameTagSetOf(STARTING_TAGS);

/**
 * The longest token worth reading for a set of tags: its longest tag (never
 * under "N"'s one letter). A longer token cannot be one. A pass over the set,
 * which is small, once per name.
 */
function longestCode(codes: NameTagSet): number {
  let longest = AFTER_CODE_ONLY.length;
  for (const code of codes) longest = Math.max(longest, code.length);
  return longest;
}

/** A character that bounds a token in a run: whitespace, a comma or a slash. */
function isSeparator(ch: string): boolean {
  return ch === "/" || ch === "," || /\s/.test(ch);
}

/**
 * The name without its trailing run of tags, and the codes taken (in the
 * order printed, each once). A name with no trailing run comes back untouched
 * with no codes. A value that is only codes has no name for them to follow, so it
 * also comes back untouched. A separator left dangling at the end ("Smith /")
 * goes with the run.
 */
export function takeTrailingStaffCodes(
  name: string,
  nameTags: NameTagSet,
): { name: string; codes: string[] } {
  const longest = longestCode(nameTags);
  // Tokens from the right, as [start, end) offsets, while each is a code or "N".
  const tokens: Array<{ start: number; end: number; text: string }> = [];
  let end = name.length;
  for (;;) {
    while (end > 0 && isSeparator(name[end - 1])) end--;
    let start = end;
    while (start > 0 && end - start <= longest && !isSeparator(name[start - 1])) start--;
    if (end === start || end - start > longest) break;
    const text = name.slice(start, end);
    // "N" is read only while it is on the list, and (below) only right after a code.
    // "1ST" is on the list for the chip reader but is never read here: capitals only.
    if (!nameTags.has(text) || text === FIRST_CARD_TOKEN) break;
    tokens.push({ start, end, text });
    end = start;
  }
  // `tokens` runs right to left. The run is the longest suffix that starts with
  // a real code and in which every "N" has a real code just before it.
  let kept = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].text === AFTER_CODE_ONLY) {
      const before = tokens[i + 1];
      if (before === undefined || before.text === AFTER_CODE_ONLY) break;
      continue;
    }
    kept = i + 1;
  }
  // A trailing "N" alone, or run of N's, was never a code.
  if (kept === 0) return { name, codes: [] };
  const first = tokens[kept - 1];
  let rest = first.start;
  while (rest > 0 && isSeparator(name[rest - 1])) rest--;
  if (rest === 0) return { name, codes: [] };
  const seen = new Set<string>();
  const codes: string[] = [];
  for (let i = kept - 1; i >= 0; i--) {
    const code = tokens[i].text;
    if (!seen.has(code)) {
      seen.add(code);
      codes.push(code);
    }
  }
  // A run of more than `MAX_NAME_TAGS_PER_NAME` distinct codes is not a staff
  // run: it stays on the name, so a card can never be handed more tags than it holds.
  if (codes.length > MAX_NAME_TAGS_PER_NAME) return { name, codes: [] };
  return { name: name.slice(0, rest), codes };
}
