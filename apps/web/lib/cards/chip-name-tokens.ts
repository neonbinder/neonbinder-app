/**
 * NEO-743 — the card-type chip letters a source prints beside a card's name
 * ("Steve Bartkowski LL", "Checklist 1-132 CL"), kept in ONE place so the
 * published-checklist parser and the marketplace adapters read the same
 * vocabulary and cannot drift apart.
 *
 * Jason: the chip letters come out of the card's name the way RC does, and the
 * card keeps the chip. A published checklist and a marketplace both print them
 * in the name, so both strip them (`dropChipTokens`) and claim them
 * (`chipClaimsOf`); otherwise the two names would differ by "LL" alone.
 *
 * NEO-915 (Jason: "the 13 fixed card-type chips become starting tags"): the
 * chips are tags on the Tags list now. Every reader here takes the tags in force
 * (`NameTagSet`, `nameTagSetOf` over `api.attributeTags.list`) and reads ONLY the
 * chips on it: a chip the admin has forgotten stays on the name and claims
 * nothing. ASR follows AS; FBC and "1st" follow 1ST.
 *
 * Pure leaf module, browser-safe: imported by
 * `lib/checklists/parse-published-checklist.ts` and by the BSC adapter. The
 * chip catalogue itself is `convex/lib/cardAttributes.ts` (`CARD_TYPE_CHIP_TOKENS`);
 * this list is its client-side copy, as the parser's always was.
 */

import type { NameTagSet } from "./staff-code-tokens";

/**
 * The card-type chip tokens, in the order a row carries them. "1ST" is the
 * shown "1st".
 */
export const CHIP_ORDER = ["TC", "CL", "LL", "AS", "HL", "RB", "PS", "AW", "CO", "DP", "IR", "PB", "1ST"] as const;

/** A chip token of the catalogue. */
type ChipToken = (typeof CHIP_ORDER)[number];

/** The twelve capitals chips (everything but "1ST"). */
const LETTER_CHIPS: readonly string[] = CHIP_ORDER.filter((token) => token !== "1ST");

/** The two spellings BSC and the checklists add: ASR is AS, FBC is 1ST. */
const SPELLING_OF: Readonly<Record<string, ChipToken>> = { ASR: "AS", FBC: "1ST" };

/** Characters that bound a token in a cell or line. */
const BOUND_BEFORE = "(?:^|[\\s,/;()[\\]{}])";
const BOUND_AFTER = "(?=$|[\\s,/;()[\\]{}])";

/** What the tag set lets the readers read, built once per set. */
type ChipReader = {
  /** Capitals tokens a claim reads (global), or null when no letter chip is on the list. */
  claim: RegExp | null;
  /** The same tokens without FBC, as a name drops them (global; "1st" and FBC are the marker list's). */
  drop: RegExp | null;
  /** "1st" in any case, when 1ST is on the list. */
  first: RegExp | null;
  /** The tokens a name may END in, each as the chip it claims. */
  trailing: ReadonlyMap<string, ChipToken>;
};

const readers = new WeakMap<ReadonlySet<string>, ChipReader>();

function readerOf(tags: NameTagSet): ChipReader {
  const known = readers.get(tags);
  if (known) return known;
  const onList = LETTER_CHIPS.filter((token) => tags.has(token));
  const trailing = new Map<string, ChipToken>(onList.map((token) => [token, token as ChipToken]));
  const dropTokens = [...onList];
  if (tags.has("AS")) {
    trailing.set("ASR", "AS");
    dropTokens.push("ASR");
  }
  const claimTokens = [...dropTokens];
  if (tags.has("1ST")) claimTokens.push("FBC");
  const reader: ChipReader = {
    claim:
      claimTokens.length > 0
        ? new RegExp(`${BOUND_BEFORE}(${claimTokens.join("|")})${BOUND_AFTER}`, "g")
        : null,
    drop:
      dropTokens.length > 0
        ? new RegExp(`(^|[\\s,/;()[\\]{}])(?:${dropTokens.join("|")})${BOUND_AFTER}`, "g")
        : null,
    first: tags.has("1ST") ? new RegExp(`${BOUND_BEFORE}1st${BOUND_AFTER}`, "i") : null,
    trailing,
  };
  readers.set(tags, reader);
  return reader;
}

/**
 * The card-type chips a cell, line or line part prints (NEO-743): "Smith LL",
 * "(CL)", "[AS, RC]", "1st", "1ST", "ASR" (as AS) and "FBC" (as 1ST), each as
 * a whole token the way `rookieClaimOf` reads RC. Removes nothing. A card
 * number ("PPR-LL"), a name that merely holds the letters ("Alassan", "Costa")
 * and title or lower case ("Cl", "as") are no claim; "1st" is read in any
 * case. Nothing is guessed from a card's name: a printed token is the
 * source's claim. NEO-915: only the chips ON THE LIST (`tags`) are read; a
 * forgotten chip claims nothing. Upper case, in `CHIP_ORDER`, each once; empty
 * when there is none.
 */
export function chipClaimsOf(text: string, tags: NameTagSet): string[] {
  const reader = readerOf(tags);
  const found = new Set<string>();
  if (reader.claim) {
    for (const match of text.matchAll(reader.claim)) found.add(SPELLING_OF[match[1]] ?? match[1]);
  }
  if (reader.first?.test(text)) found.add("1ST");
  return CHIP_ORDER.filter((token) => found.has(token));
}

/**
 * The tokens `chipClaimsOf` claims (but "1st" and FBC, which the parser's marker
 * list already takes), bounded the same way, as a global pattern whose first
 * group is the boundary; null when no letter chip is on the list. Fresh state
 * per call is not needed: `replace` and `matchAll` reset a global pattern.
 */
export function chipNameTokensOf(tags: NameTagSet): RegExp | null {
  return readerOf(tags).drop;
}

/** One character that `[\s,]` matches. */
const SPACE_OR_COMMA = /^[\s,]$/;

/**
 * Trailing whitespace and commas go. An index loop, never `/[\s,]+$/`: the
 * regex retries the run from every start in it and is quadratic on a cell
 * like "a , , , … x" (a 2 MB file of such cells took 31 s).
 */
export function trimEndSpacesAndCommas(text: string): string {
  let end = text.length;
  while (end > 0 && SPACE_OR_COMMA.test(text[end - 1])) end--;
  return end === text.length ? text : text.slice(0, end);
}

/**
 * NEO-743: a name without the chip tokens printed beside it, the way the
 * parser's marker list takes RC and SP out ("Steve Bartkowski LL" → "Steve
 * Bartkowski", "Checklist 1-132 CL" → "Checklist 1-132"). The chip is still
 * claimed (`chipClaimsOf` reads the raw text). Called on a card's name only,
 * never a team, which claims nothing. A name that is only a chip comes out
 * empty, as a bare "RC" does. NEO-915: only chips on the list come off.
 */
export function dropChipTokens(name: string, tags: NameTagSet): string {
  const drop = readerOf(tags).drop;
  const cleaned = drop ? name.replace(drop, "$1") : name;
  return trimEndSpacesAndCommas(cleaned.replace(/\s+/g, " ").replace(/^[\s,]+/, ""));
}

/** One character that bounds a token, as `chipClaimsOf` bounds it. */
const TOKEN_BOUNDARY = /^[\s,/;()[\]{}]$/;

/**
 * A marketplace's name for a card with only its TRAILING run of chip tokens
 * taken off and claimed ("Steve Bartkowski LL" -> "Steve Bartkowski", LL;
 * "Smith AS TC" -> "Smith", TC and AS). A marketplace prints the chip after
 * the name, so a token at the front or in the middle is part of the name and
 * claims nothing ("AS Roma", "CO Smith"). Trailing spaces and commas around the
 * run are tolerated, as `dropChipTokens` tolerates them. A name that is only
 * chip letters comes back empty with its claim; a name with no trailing chip
 * comes back untouched. Index-based, never a backtracking regex: a name is a
 * third party's. The checklist parser keeps `dropChipTokens` / `chipClaimsOf`.
 * NEO-915: only chips on the list are read (ASR follows AS).
 */
export function takeTrailingChipTokens(
  name: string,
  tags: NameTagSet,
): { name: string; chips: string[] } {
  const trailing = readerOf(tags).trailing;
  if (trailing.size === 0) return { name, chips: [] };
  const found = new Set<string>();
  let end = name.length;
  for (;;) {
    while (end > 0 && SPACE_OR_COMMA.test(name[end - 1])) end--;
    let start = end;
    while (start > 0 && !TOKEN_BOUNDARY.test(name[start - 1])) start--;
    const chip = trailing.get(name.slice(start, end));
    if (!chip) break;
    found.add(chip);
    end = start;
  }
  if (found.size === 0) return { name, chips: [] };
  return {
    name: trimEndSpacesAndCommas(name.slice(0, end).replace(/\s+/g, " ").replace(/^[\s,]+/, "")),
    chips: CHIP_ORDER.filter((token) => found.has(token)),
  };
}

/** The tags minus the eleven card-type letters a staff-code run never held (CO was a staff code and stays). */
const staffOnlySets = new WeakMap<ReadonlySet<string>, ReadonlySet<string>>();

/**
 * NEO-915 — the tag set as the name rule read it BEFORE the card-type letters
 * joined the list: every tag but TC CL LL AS HL RB PS AW DP IR PB. Used for ONE
 * thing, so a team card is judged exactly as origin/main judged it: "Mets TC"
 * and "Royals Team LL" are decided on the text with those letters still on it
 * (`takeTrailingStaffCodes` reads the whole run, the judgement does not).
 */
export function withoutCardTypeLetters(tags: NameTagSet): NameTagSet {
  const known = staffOnlySets.get(tags);
  if (known) return known;
  const staffOnly = new Set([...tags].filter((token) => token === "CO" || !LETTER_CHIPS.includes(token)));
  staffOnlySets.set(tags, staffOnly);
  return staffOnly;
}

/**
 * NEO-915 — tags as a card stores them: each once, the card-type chips first in
 * `CHIP_ORDER` (the order every row has carried them), then the other tags in
 * the order they were met. The one ordering the checklist parser, the BSC
 * adapter and the SportLots adapter share, so a name read on any path stores
 * the same list.
 */
export function inChipOrder(tokens: Iterable<string>): string[] {
  const all = new Set(tokens);
  return [
    ...CHIP_ORDER.filter((token) => all.has(token)),
    ...[...all].filter((token) => !(CHIP_ORDER as readonly string[]).includes(token)),
  ];
}
