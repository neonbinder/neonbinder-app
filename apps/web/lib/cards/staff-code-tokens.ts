/**
 * NEO-871 - the staff role codes a minor-league staff card prints after the
 * name ("Brett Kennedy PC", "Jacoby Dale HC / TA", "Caitlin Haworth MP / N"),
 * taken off before the name is split into people and matched.
 *
 * Jason: "When a name ends in a run of known staff codes, take the whole run off
 * before the name is split into people and matched." A code is never tied to one
 * person and is dropped, not stored.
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

/** The staff codes a trailing run may hold. */
const STAFF_CODES: ReadonlySet<string> = new Set([
  "AT", "SCO", "HC", "PC", "BC", "CM", "GM", "ACO", "MP", "TA", "MAS", "SC", "INH", "GA", "KYU", "CO", "SAGM",
]);

/** "N" is a code only right after another code ("MP / N"); on its own it is never taken off. */
const AFTER_CODE_ONLY = "N";

/** The longest token worth reading: the longest code. A longer token cannot be one. */
const LONGEST_CODE = 4;

/** A character that bounds a token in a run: whitespace, a comma or a slash. */
function isSeparator(ch: string): boolean {
  return ch === "/" || ch === "," || /\s/.test(ch);
}

/**
 * The name without its trailing run of staff codes, and the codes taken (in the
 * order printed, each once). A name with no trailing run comes back untouched
 * with no codes. A value that is only codes has no name for them to follow, so it
 * also comes back untouched. A separator left dangling at the end ("Smith /")
 * goes with the run.
 */
export function takeTrailingStaffCodes(name: string): { name: string; codes: string[] } {
  // Tokens from the right, as [start, end) offsets, while each is a code or "N".
  const tokens: Array<{ start: number; end: number; text: string }> = [];
  let end = name.length;
  for (;;) {
    while (end > 0 && isSeparator(name[end - 1])) end--;
    let start = end;
    while (start > 0 && end - start <= LONGEST_CODE && !isSeparator(name[start - 1])) start--;
    if (end === start || end - start > LONGEST_CODE) break;
    const text = name.slice(start, end);
    if (!STAFF_CODES.has(text) && text !== AFTER_CODE_ONLY) break;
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
  return { name: name.slice(0, rest), codes };
}
