/**
 * NEO-871 / NEO-915 / NEO-1109 - the ONE reader of the tags a name prints
 * ("Brett Kennedy PC", "Jacoby Dale HC / TA", "Manny Machado, SP, VAR"), taken
 * off before the name is split into people and matched.
 *
 * NEO-1109 (Jason, 2026-12-31): "we should just look for all
 * tags/chips/attributes, whatever we called them, everywhere in the title. if
 * they are there as a standalone word then we should treat them as such". So
 * every tag in force (`attributeTags`, Catalog -> Tags) and every code-table
 * letter (`CODE_NAME_TAGS`) is read wherever it stands as its own word,
 * capitals, bounded by spaces, commas, slashes or brackets. It comes off the
 * name and is stored on the card (NEO-915, Jason: "we should store them all").
 * The tags in force are an argument, never a default: a caller that forgot to
 * read them would otherwise parse with a list nobody chose.
 *
 * One exception, in the same ruling: a tag that is the first word of a
 * person's name stays ("CM Punk", "John Cena / CM Punk", "AS Roma"). "Yes, if
 * we can identify that is the persons name we should keep it." We can only
 * identify it when the name needs the tag to have two words: it stays when
 * exactly ONE ordinary word is left in that name without it, and comes off
 * when two or more are ("AS Aaron Judge", "LL Batting Leaders"). "That name"
 * is the run of words up to the next name break or connector. Other tags, the
 * checklist's marker words and a generational suffix (Jr., Sr., II, III, IV)
 * are not ordinary words, and neither are words with no lowercase letter at the
 * end of the name ("CM Punk WC", "LL Cool J"), unless no word has one ("AS
 * AARON JUDGE"). Capitals before that are usually initials and count ("LL JT
 * Realmuto"). The card markers (`CARD_MARKERS`: RC, SP, VAR ...)
 * are never the start of a name.
 *
 * A text with no lowercase letter is different: its capitals say nothing about a
 * word being a tag. There a tag inside a name stays when an ordinary word
 * follows it in that name ("SUNSET AT WRIGLEY", "AARON JUDGE AS CAPTAIN"), and
 * comes off at the end of one ("BRETT KENNEDY PC"). A tag that starts a name
 * follows the first-word rule above, and the code-table letters
 * (`CODE_NAME_TAGS`) come off wherever they stand. Bracketed notes and marker
 * words are not looked at for that lowercase letter: the checklist parser drops
 * them before the name, so the claim and the name are judged alike.
 *
 * A name an operator TYPES (`takeNameTags`' `typed`) keeps any tag an ordinary
 * word follows, the first word included ("BC Place Stadium"), so a name can
 * always be corrected. The code-table letters still come off.
 *
 * "1ST" (and FBC) is read in capitals only: "1st" is a word of a name ("1st
 * Base"). The checklist parser claims its "1st" itself.
 *
 * Words not on the list ("WC", "ALDS") stay on the name. Team names are not
 * read by this (`takeTrailingChipTokens`, `./chip-name-tokens`).
 *
 * Linear (one split, then passes over the words): a name is a third party's,
 * never a backtracking regex. Pure module, browser-safe, shared by the BSC
 * and SportLots adapters, the published-checklist parser and the edit-names
 * mutation.
 *
 * NOT in `splitMarketplacePlayerNames`: that also reads SAVED cards (listing
 * titles, the "swap the spelling" offer), and a saved "Brett Kennedy PC" must
 * keep its code there.
 */

import { isGenerationalSuffix } from "../players/name-fragment";
import { HOBBY_MARKER_PATTERN } from "./print-run-markers";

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

/**
 * The code-table letters a name prints as tags, read whatever the Tags list
 * says (NEO-1109). The code table (`convex/lib/cardAttributes.ts`) owns what
 * each means.
 */
export const CODE_NAME_TAGS: readonly string[] = [
  "RC", "AU", "SP", "SSP", "VAR", "ERR", "UER", "EXCH", "FY", "MGR", "RELIC",
];

/**
 * The marker words the published checklist drops wherever they stand
 * (`HOBBY_MARKER_PATTERN`, `./print-run-markers`), with "1ST" (and FBC, read as
 * it). They mark the card, so a name never starts with one: the first-word
 * exception is not for these.
 */
const CARD_MARKERS: ReadonlySet<string> = new Set(["RC", "AU", "SP", "SSP", "VAR", "UER", "EXCH", "1ST"]);

/** `CODE_NAME_TAGS`, as the set the all-capitals and typed rules leave alone. */
const CODE_LETTERS: ReadonlySet<string> = new Set(CODE_NAME_TAGS);

/** A marker word the checklist drops from a name (HOF and Exchange are no tags). */
const MARKER_WORD = new RegExp(`^(?:${HOBBY_MARKER_PATTERN})$`);

/** At most this many distinct codes come off one name; a longer run is left on the name. */
export const MAX_NAME_TAGS_PER_NAME = 24;

/** The set the rule takes: every tag that may come off a name, upper case. */
export type NameTagSet = ReadonlySet<string>;

/** A tag the rule can read off a name: capitals, two or more (and "N", below). */
const NAME_TAG_SHAPE = /^[A-Z]{2,}$/;

/** The first-card chip: never capitals only, and printed "1st" or "1ST" (or FBC). */
const FIRST_CARD_TOKEN = "1ST";

/** "N" is a code only right after another code ("MP / N"); on its own it is never taken off. */
const AFTER_CODE_ONLY = "N";

/**
 * The set the rule takes, from the tokens of the tags in force (the Tags list;
 * a starting-tag record counts as its token): each upper-cased, kept when it is
 * capitals of two or more (or "N", or "1ST"), plus the code-table letters,
 * which are always read.
 */
export function nameTagSetOf(tokens: Iterable<string | { readonly token: string }>): NameTagSet {
  const out = new Set<string>(CODE_NAME_TAGS);
  for (const entry of tokens) {
    const token = (typeof entry === "string" ? entry : entry.token).trim().toUpperCase();
    if (NAME_TAG_SHAPE.test(token) || token === AFTER_CODE_ONLY || token === FIRST_CARD_TOKEN) out.add(token);
  }
  return out;
}

/** The starting tags as the set the rule takes (the tests' and the demo's list). */
export const STARTING_NAME_TAGS: NameTagSet = nameTagSetOf(STARTING_TAGS);

/** What bounds a word: whitespace, a comma, a slash, a bar, a semicolon or a bracket. */
const SEPARATOR_RUN = /([\s,/|;()[\]{}]+)/;
/** A separator that ends one name and starts the next (anything but spacing). */
const NAME_BREAK = /[,/|;()[\]{}]/;
/** A separator between the pieces of a list of names. */
const LIST_BREAK = /[,/|;]/;
/** Words that stand between two names and are part of neither. */
const CONNECTORS: ReadonlySet<string> = new Set(["&", "and", "-", "\u2013", "\u2014"]);

type TagReading = {
  words: string[];
  /** `seps[i]` is what stands before `words[i]` ("" before the first). */
  seps: string[];
  /** The tag `words[i]` is, when it is one that comes off. */
  taken: Array<string | undefined>;
  /** The tags taken, each once, in the order printed. */
  codes: string[];
};

/** The tag one word is, "N" aside. */
function tagOfWord(word: string, nameTags: NameTagSet): string | undefined {
  if (word === AFTER_CODE_ONLY) return undefined;
  if (nameTags.has(word)) return word;
  // The other spellings the chip reader takes, unless a tag of their own.
  if (word === "FBC" && nameTags.has(FIRST_CARD_TOKEN)) return FIRST_CARD_TOKEN;
  return word === "ASR" && nameTags.has("AS") ? "AS" : undefined;
}

/**
 * Is exactly one ordinary word left in the name `words[i]` starts, without it?
 * Each name has one first word, so the walks over a text never overlap.
 */
function oneOrdinaryWordAfter(
  words: readonly string[],
  seps: readonly string[],
  i: number,
  nameTags: NameTagSet,
): boolean {
  let ordinary = 0;
  // How many of them stand up to the last one with a lowercase letter.
  let throughLowercase = 0;
  // Was the word before a tag, so that an "N" here is one too?
  let afterTag = true;
  for (let j = i + 1; j < words.length && throughLowercase < 2; j++) {
    const word = words[j];
    if (NAME_BREAK.test(seps[j]) || CONNECTORS.has(word)) break;
    if (word === "") continue;
    const codeN: boolean = afterTag && word === AFTER_CODE_ONLY && nameTags.has(AFTER_CODE_ONLY);
    const tag: boolean = codeN || tagOfWord(word, nameTags) !== undefined;
    afterTag = tag && !codeN;
    if (tag || !/\p{L}/u.test(word) || MARKER_WORD.test(word) || isGenerationalSuffix(word)) continue;
    ordinary++;
    if (/\p{Ll}/u.test(word)) throughLowercase = ordinary;
  }
  return (throughLowercase || ordinary) === 1;
}

/**
 * Has `text` no lowercase letter at all? Bracketed notes and marker words
 * ("1st", "Exchange") are not part of a name and are not looked at.
 */
function isAllCapitals(words: readonly string[], seps: readonly string[]): boolean {
  let depth = 0;
  for (let i = 0; i < words.length; i++) {
    for (const ch of seps[i]) {
      if ("([{".includes(ch)) depth++;
      else if (")]}".includes(ch) && depth > 0) depth--;
    }
    if (depth === 0 && !MARKER_WORD.test(words[i]) && /\p{Ll}/u.test(words[i])) return false;
  }
  return true;
}

/**
 * For each word, does an ordinary word (no tag, marker or suffix) follow it in
 * the same name? One pass forward to know the tags, one back.
 */
function ordinaryWordFollows(
  words: readonly string[],
  seps: readonly string[],
  nameTags: NameTagSet,
): boolean[] {
  // Was the word before a tag, so that an "N" here is one too?
  let afterTag = false;
  const ordinary = words.map((word) => {
    if (word === "") return false;
    const codeN: boolean = afterTag && word === AFTER_CODE_ONLY && nameTags.has(AFTER_CODE_ONLY);
    const tag: boolean = codeN || tagOfWord(word, nameTags) !== undefined;
    afterTag = tag && !codeN;
    return !tag && /\p{L}/u.test(word) && !MARKER_WORD.test(word) && !isGenerationalSuffix(word);
  });
  const follows: boolean[] = new Array(words.length).fill(false);
  let found = false;
  for (let i = words.length - 1; i >= 0; i--) {
    follows[i] = found;
    if (CONNECTORS.has(words[i])) found = false;
    else {
      found ||= ordinary[i];
      if (NAME_BREAK.test(seps[i])) found = false;
    }
  }
  return follows;
}

function readTags(text: string, nameTags: NameTagSet, typed = false): TagReading {
  const parts = text.split(SEPARATOR_RUN);
  const words: string[] = [];
  const seps: string[] = [""];
  for (let i = 0; i < parts.length; i += 2) {
    words.push(parts[i]);
    if (i + 1 < parts.length) seps.push(parts[i + 1]);
  }
  const taken: Array<string | undefined> = new Array(words.length).fill(undefined);
  const codes: string[] = [];
  const seen = new Set<string>();
  const allCapitals = isAllCapitals(words, seps);
  // Read only where a tag can be held back by what follows it.
  const follows = typed || allCapitals ? ordinaryWordFollows(words, seps, nameTags) : undefined;
  // The last word that was not empty.
  let previous = -1;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === "") continue;
    let code = tagOfWord(word, nameTags);
    if (word === AFTER_CODE_ONLY && nameTags.has(AFTER_CODE_ONLY)) {
      const before = previous >= 0 ? taken[previous] : undefined;
      if (before !== undefined && before !== AFTER_CODE_ONLY) code = AFTER_CODE_ONLY;
    }
    // The first word of a person's name, when that name needs it.
    const starts = previous < 0 || NAME_BREAK.test(seps[i]) || CONNECTORS.has(words[previous]);
    if (code !== undefined && !CARD_MARKERS.has(code)) {
      if (starts && oneOrdinaryWordAfter(words, seps, i, nameTags)) code = undefined;
    }
    // All capitals, or typed: a word of the name when an ordinary word follows.
    if (code !== undefined && !CODE_LETTERS.has(code) && follows?.[i] && (typed || !starts)) {
      code = undefined;
    }
    previous = i;
    if (code === undefined) continue;
    taken[i] = code;
    if (!seen.has(code)) {
      seen.add(code);
      codes.push(code);
    }
  }
  return { words, seps, taken, codes };
}

/**
 * The tags a piece of name text prints, each once, in the order printed: the
 * claim, read from the raw text (brackets and all). Removes nothing, and reads
 * a text that is only tags too. More than `MAX_NAME_TAGS_PER_NAME` distinct
 * codes is no tag run: none are claimed, as `takeNameTags` takes none.
 */
export function tagWordsIn(text: string, nameTags: NameTagSet): string[] {
  const { codes } = readTags(text, nameTags);
  return codes.length > MAX_NAME_TAGS_PER_NAME ? [] : codes;
}

/** Is `text` nothing but tags (and the separators between them)? */
export function isOnlyNameTags(text: string, nameTags: NameTagSet): boolean {
  const { words, taken, codes } = readTags(text, nameTags);
  return codes.length > 0 && words.every((w, i) => w === "" || taken[i] !== undefined || CONNECTORS.has(w));
}

/** `text` without its leading and trailing spacing and list separators. Index loops: linear. */
function trimSeparators(text: string): string {
  const separator = (c: string) => c === "," || c === "/" || c === "|" || c === ";" || /\s/.test(c);
  let start = 0;
  let end = text.length;
  while (end > start && separator(text[end - 1])) end--;
  while (start < end && separator(text[start])) start++;
  return text.slice(start, end);
}

/**
 * What stands between two kept words once the words between them are gone: one
 * list separator, and any bracket still wrapping something that stayed. A pair
 * of brackets left with nothing inside goes.
 */
function joinSeparators(runs: readonly string[]): string {
  if (runs.length === 1) return runs[0];
  const all = runs.join("");
  const open: number[] = [];
  const gone = new Set<number>();
  for (let i = 0; i < all.length; i++) {
    if ("([{".includes(all[i])) open.push(i);
    else if (")]}".includes(all[i]) && open.length > 0) {
      gone.add(open.pop()!);
      gone.add(i);
    }
  }
  const left: number[] = [];
  for (let i = 0; i < all.length; i++) {
    if ("()[]{}".includes(all[i]) && !gone.has(i)) left.push(i);
  }
  const plain = (part: string) => part.replace(/[()[\]{}]/g, "");
  if (left.length === 0) {
    const listed = runs.find((run) => LIST_BREAK.test(run));
    return listed === undefined ? " " : plain(listed);
  }
  const brackets = left.map((i) => all[i]).join("").replace(/([)\]}])(?=[([{])/g, "$1 ");
  const side = (part: string) => {
    const kept = plain(part);
    return LIST_BREAK.test(kept) ? kept : " ";
  };
  // A separator outside the bracket stays; one inside it went with the words.
  const before = "([{".includes(all[left[0]]) ? side(all.slice(0, left[0])) : "";
  const after = ")]}".includes(all[left[left.length - 1]]) ? side(all.slice(left[left.length - 1] + 1)) : "";
  return `${before}${brackets}${after}`;
}

/**
 * The name without its tags, and the codes taken (in the order printed, each
 * once). A name with no tag comes back untouched with no codes, and so does a
 * name that is only tags ("PC", "HC / TA"): there is no name for the codes to
 * follow. Beside a name, a piece that is only tags goes with them, so it is
 * never a player.
 *
 * `leave` are tags that stay on the name (and out of `codes`) while still being
 * read as tags, so the words beside them are judged the same either way.
 * `typed` marks a name an operator typed: a tag an ordinary word follows stays
 * on it (the code-table letters aside).
 */
export function takeNameTags(
  name: string,
  nameTags: NameTagSet,
  { leave, typed }: { leave?: ReadonlySet<string>; typed?: boolean } = {},
): { name: string; codes: string[] } {
  const read = readTags(name, nameTags, typed);
  const { words, seps } = read;
  const left = (code: string | undefined) => code === undefined || leave?.has(code) === true;
  const taken = read.taken.map((code) => (left(code) ? undefined : code));
  const codes = read.codes.filter((code) => !left(code));
  // A run of more than `MAX_NAME_TAGS_PER_NAME` distinct codes is not a tag
  // run: it stays on the name, so a card can never be handed more tags than it holds.
  if (codes.length === 0 || read.codes.length > MAX_NAME_TAGS_PER_NAME) return { name, codes: [] };
  // Nothing but tags: there is no name, so the value is left as it is.
  if (!words.some((w, i) => w !== "" && taken[i] === undefined && !CONNECTORS.has(w))) {
    return { name, codes: [] };
  }
  // Which name each word sits in, and which of those names are tags alone.
  const nameOf: number[] = [];
  let current = 0;
  words.forEach((word, i) => {
    if (NAME_BREAK.test(seps[i]) || CONNECTORS.has(word) || CONNECTORS.has(words[i - 1] ?? "")) current++;
    nameOf.push(current);
  });
  const hasTag = new Set<number>();
  const hasOther = new Set<number>();
  words.forEach((word, i) => {
    if (word === "") return;
    (taken[i] !== undefined ? hasTag : hasOther).add(nameOf[i]);
  });
  const emptied = (i: number) => hasTag.has(nameOf[i]) && !hasOther.has(nameOf[i]);
  let out = "";
  let pending: string[] = [];
  words.forEach((word, i) => {
    if (i > 0) pending.push(seps[i]);
    if (word === "" || taken[i] !== undefined) return;
    // An "&" beside a name that was only tags joins nothing now.
    if (CONNECTORS.has(word) && ((i > 0 && emptied(i - 1)) || (i + 1 < words.length && emptied(i + 1)))) return;
    out += joinSeparators(pending.length > 0 ? pending : [""]) + word;
    pending = [];
  });
  if (pending.length > 0) out += joinSeparators(pending);
  return { name: trimSeparators(out.replace(/\s+/g, " ")), codes };
}
