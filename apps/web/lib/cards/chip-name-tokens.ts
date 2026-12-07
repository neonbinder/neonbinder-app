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
 * Pure leaf module, browser-safe: imported by
 * `lib/checklists/parse-published-checklist.ts` and by the BSC adapter. The
 * chip catalogue itself is `convex/lib/cardAttributes.ts` (`CARD_TYPE_CHIP_TOKENS`);
 * this list is its client-side copy, as the parser's always was.
 */

/**
 * The card-type chip tokens, in the order a row carries them. "1ST" is the
 * shown "1st".
 */
export const CHIP_ORDER = ["TC", "CL", "LL", "AS", "HL", "RB", "PS", "AW", "CO", "DP", "1ST"] as const;
/** Capitals tokens, bounded as the RC token is; ASR and FBC are the BSC spellings of AS and 1ST. */
const CHIP_TOKEN = /(?:^|[\s,/;()[\]{}])(TC|CL|LL|AS|ASR|HL|RB|PS|AW|CO|DP|FBC)(?=$|[\s,/;()[\]{}])/g;
/** "1st" in any case, bounded the same way. */
const FIRST_TOKEN = /(?:^|[\s,/;()[\]{}])1st(?=$|[\s,/;()[\]{}])/i;

/**
 * The card-type chips a cell, line or line part prints (NEO-743): "Smith LL",
 * "(CL)", "[AS, RC]", "1st", "1ST", "ASR" (as AS) and "FBC" (as 1ST), each as
 * a whole token the way `rookieClaimOf` reads RC. Removes nothing. A card
 * number ("PPR-LL"), a name that merely holds the letters ("Alassan", "Costa")
 * and title or lower case ("Cl", "as") are no claim; "1st" is read in any
 * case. Nothing is guessed from a card's name: a printed token is the
 * source's claim. Upper case, in `CHIP_ORDER`, each once; empty when there is
 * none.
 */
export function chipClaimsOf(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(CHIP_TOKEN)) {
    found.add(match[1] === "ASR" ? "AS" : match[1] === "FBC" ? "1ST" : match[1]);
  }
  if (FIRST_TOKEN.test(text)) found.add("1ST");
  return CHIP_ORDER.filter((token) => found.has(token));
}

/** The chip tokens `CHIP_TOKEN` claims (but "1st" and FBC, which the parser's marker list already takes), bounded the same way. */
export const CHIP_NAME_TOKENS = /(^|[\s,/;()[\]{}])(?:TC|CL|LL|AS|ASR|HL|RB|PS|AW|CO|DP)(?=$|[\s,/;()[\]{}])/g;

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
 * empty, as a bare "RC" does.
 */
export function dropChipTokens(name: string): string {
  return trimEndSpacesAndCommas(
    name.replace(CHIP_NAME_TOKENS, "$1").replace(/\s+/g, " ").replace(/^[\s,]+/, ""),
  );
}

/**
 * A marketplace's name for a card, taken the way the checklist parser takes
 * its own: the chip tokens come out (`dropChipTokens`) and are returned as the
 * card's claim. Only what is removed is claimed (not "1st" or FBC, which this
 * strip leaves). A name with no chip token comes back untouched. A name that
 * is nothing but a chip comes back empty with its claim, as a bare "RC" does
 * in the parser, and the caller leaves an empty name out.
 */
export function takeChipTokens(name: string): { name: string; chips: string[] } {
  const chips = chipClaimsOf(name).filter((token) => token !== "1ST");
  return chips.length === 0 ? { name, chips: [] } : { name: dropChipTokens(name), chips };
}

/** The chip tokens a marketplace name may END in, each as the chip it claims (ASR is the BSC spelling of AS). */
const TRAILING_CHIP_TOKENS: ReadonlyMap<string, (typeof CHIP_ORDER)[number]> = new Map([
  ["TC", "TC"],
  ["CL", "CL"],
  ["LL", "LL"],
  ["AS", "AS"],
  ["ASR", "AS"],
  ["HL", "HL"],
  ["RB", "RB"],
  ["PS", "PS"],
  ["AW", "AW"],
  ["CO", "CO"],
  ["DP", "DP"],
]);

/** One character that bounds a token, as `CHIP_TOKEN` bounds it. */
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
 */
export function takeTrailingChipTokens(name: string): { name: string; chips: string[] } {
  const found = new Set<string>();
  let end = name.length;
  for (;;) {
    while (end > 0 && SPACE_OR_COMMA.test(name[end - 1])) end--;
    let start = end;
    while (start > 0 && !TOKEN_BOUNDARY.test(name[start - 1])) start--;
    const chip = TRAILING_CHIP_TOKENS.get(name.slice(start, end));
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
