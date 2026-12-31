/**
 * NEO-535 — the title a PARALLEL copy of a card is born with, in Jason's order
 * (2026-11-14):
 *
 *   1. The builder's own title for the parallel card (`assessListingTitle`,
 *      the parallel row's box chain included). When it fits with every first
 *      name kept, that is the title.
 *   2. Otherwise the source card's HAND-EDITED title, re-headed: its
 *      description swapped for the parallel's, its `/N` swapped for the
 *      parallel's. Used when that comes to 80 or under.
 *   3. Otherwise the builder's flagged result is stored, and the card goes to
 *      the Card titles dialog.
 *
 * "Failing" is the builder's title over 80 after every cut, or one that
 * sits in Tidy Up (NEO-609: a Tidy Up cut, which includes a lost first name,
 * is still out). A title built from the box that fits with full names is NOT
 * failing: the box is the operator's own answer and it worked (the builder
 * takes the box when its title leaves something out, NEO-637).
 *
 * Pure and browser-safe (the dialog reruns the same order when the operator
 * edits the box). Imports only the generator, the cap and the suffix list.
 *
 * ## Reading a hand edit (`carriedTitleRest`)
 *
 * The source title is the operator's, so it is read cautiously, and any doubt
 * means "nothing to carry":
 *
 *   - a source title that is itself flagged (over 80, or cut short) is not an
 *     answer worth copying;
 *   - a source title the builder would write today word for word is not a
 *     hand edit: the parallel's own builder already tried everything it says;
 *   - the description must be found exactly once, as a run of whole words
 *     (case-folded, whitespace-normalised), trying the box text that applied
 *     to the source and each form the builder writes, longest first
 *     (`titleDescriptionForms`);
 *   - the rest may hold no `/digits` token besides the source's own print run
 *     (which is swapped later), so a hand-typed "/25" is never carried onto a
 *     parallel of a different run; NEO-714: the same holds for a "PR 25812"
 *     (the source's own unnumbered print run, swapped later);
 *   - the rest must still carry every player's surname. Titles written before
 *     the NEO-535 builder could cut surnames; those are not copied.
 */

import {
  assessListingTitle,
  leftOutOfTitle,
  earlierBuildInputs,
  titleDescription,
  titleDescriptionForms,
  preNeo864Inputs,
  preNeo1099Inputs,
  titleUnnumberedPrintRun,
  titleBoxText,
  leavesDroppedAutographWord,
  autographWordCount,
  withOneAutographWord,
  type ListingCardInputs,
  type ListingTitleAssessment,
} from "./generateListing";
import { LISTING_TITLE_MAX } from "./listingLimits";
import { isGenerationalSuffix } from "../../lib/players/name-fragment";
import { saysNoNumber } from "../../lib/cards/card-number";

/** A `/N` print-run token ("/25"). */
const PRINT_RUN_TOKEN = /^\/\d+$/;
/** NEO-714 — the digits of an unnumbered print run, the word after "PR". */
const PR_DIGITS = /^\d+$/;

/** Where each "PR <digits>" pair (an unnumbered print run) starts in `words`. */
function unnumberedRunAt(words: readonly string[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < words.length; i += 1) {
    if (fold(words[i]) === "pr" && PR_DIGITS.test(words[i + 1])) out.push(i);
  }
  return out;
}

function tokensOf(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

const fold = (word: string) => word.toLowerCase();

/** A word with its leading and trailing punctuation removed, case-folded. */
function bare(word: string): string {
  return word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

/** Start indexes where `needle` occurs in `haystack`, as whole folded words. */
function occurrences(haystack: readonly string[], needle: readonly string[]): number[] {
  const out: number[] = [];
  if (needle.length === 0) return out;
  const hay = haystack.map(fold);
  const want = needle.map(fold);
  for (let i = 0; i + want.length <= hay.length; i += 1) {
    if (want.every((w, j) => hay[i + j] === w)) out.push(i);
  }
  return out;
}

/** A player's surname word: the last word, a trailing Jr./Sr./II/III/IV set aside. */
function surnameOf(name: string): string | undefined {
  const words = tokensOf(name);
  if (words.length > 1 && isGenerationalSuffix(words[words.length - 1])) words.pop();
  const last = words[words.length - 1];
  return last ? bare(last) || undefined : undefined;
}

export type CarriedTitleSource = {
  /** The source card's stored `listingTitle`. */
  sourceTitle: string;
  /**
   * The source card is flagged: `listingTitleTruncated`, or a title over the
   * cap. Its title is then no answer to copy.
   */
  sourceFlagged: boolean;
  /** The source card's generator inputs as stored today (`listingInputsForStoredCard`). */
  sourceInputs: ListingCardInputs;
};

/**
 * What a source card's hand-edited title says beyond its description: the
 * words to re-head with a parallel's description, or undefined when there is
 * nothing safe to carry (see the module notes). The source's own `/N`, when
 * the title carries it, is left in place for `assessParallelCopyTitle` to
 * swap; it is the only `/digits` token the answer can hold.
 */
export function carriedTitleRest({
  sourceTitle,
  sourceFlagged,
  sourceInputs,
}: CarriedTitleSource): string | undefined {
  const title = sourceTitle.trim();
  if (!title || sourceFlagged || title.length > LISTING_TITLE_MAX) return undefined;
  // Not a hand edit: the builder would write exactly this today, or wrote it
  // under an earlier rule (`earlierBuildInputs`; D15: existing text is never
  // rewritten, so a stored title is still the builder's own when it equals an
  // earlier build).
  if (assessListingTitle(sourceInputs).title === title) return undefined;
  if (earlierBuildInputs(sourceInputs).some((b) => assessListingTitle(b).title === title)) {
    return undefined;
  }

  const words = tokensOf(title);
  const box = sourceInputs.setShortName?.trim();
  // NEO-864: a hand edit written around the description as it read before the
  // set's last words were said once still holds the old wording.
  // NEO-904: and the text as an earlier build said it (the whole box, the longer
  // descriptions); today's shorter form of it is no match when the hand edit
  // goes on with an autograph word the shorter one dropped.
  // NEO-1099: the text as it was said before that ticket's title rules is one of
  // those earlier builds, beside the pre-NEO-864 one.
  const production = preNeo1099Inputs(sourceInputs);
  const wholes = [
    ...(box ? [box] : []),
    ...titleDescriptionForms(production),
    ...titleDescriptionForms(preNeo864Inputs(sourceInputs)),
  ];
  const candidates = [
    ...new Set([
      // NEO-904: the box text as a title says it (its first autograph word only),
      // and whole as an earlier build wrote it.
      ...(box ? [box, titleBoxText(box, sourceInputs), titleBoxText(box, production)] : []),
      ...titleDescriptionForms(sourceInputs),
      ...wholes,
    ]),
  ]
    .map((text) => ({ text, words: tokensOf(text) }))
    .filter((c) => c.words.length > 0)
    .sort((a, b) => b.words.length - a.words.length || b.text.length - a.text.length);
  let rest: string[] | undefined;
  for (const { text, words: candidate } of candidates) {
    const at = occurrences(words, candidate);
    if (at.length === 0) continue;
    // Twice is ambiguous: which copy is the description, which the operator's?
    if (at.length > 1) return undefined;
    const following = words.slice(at[0] + candidate.length).join(" ");
    if (leavesDroppedAutographWord(sourceInputs, text, wholes, following)) continue;
    rest = [...words.slice(0, at[0]), ...words.slice(at[0] + candidate.length)];
    break;
  }
  if (!rest) return undefined;

  // The source's own print run may appear once; any other `/digits` token is
  // a run the parallel may not share.
  const ownRun = sourceInputs.printRun ? `/${sourceInputs.printRun}` : undefined;
  const runTokens = rest.filter((w) => PRINT_RUN_TOKEN.test(w));
  const ownCount = ownRun ? runTokens.filter((w) => w === ownRun).length : 0;
  if (ownCount > 1 || runTokens.length > ownCount) return undefined;
  // NEO-714 — the same for the print run that is not numbered ("PR 25812"),
  // only when the source has one: a source without the field reads exactly as
  // it did before the field existed, so a hand-typed "PR 25812" is just words.
  if (sourceInputs.unnumberedPrintRun) {
    const ownUnnumbered = String(sourceInputs.unnumberedPrintRun);
    const unnumberedRuns = unnumberedRunAt(rest);
    const ownUnnumberedCount = unnumberedRuns.filter((i) => rest![i + 1] === ownUnnumbered).length;
    if (ownUnnumberedCount > 1 || unnumberedRuns.length > ownUnnumberedCount) return undefined;
  }

  // Every player's surname must still be there.
  const present = new Set(rest.map(bare).filter(Boolean));
  for (const name of sourceInputs.playerNames ?? []) {
    const surname = surnameOf(name);
    if (surname && !present.has(surname)) return undefined;
  }
  // NEO-1075: a title never says "NNO", a carried one included.
  return rest.filter((word) => !saysNoNumber(word)).join(" ");
}

/** `rest` with its `/N` swapped for `printRun`: in place, dropped when unnumbered, appended when missing. */
function withPrintRun(rest: string, printRun: number | undefined): string {
  const words = tokensOf(rest);
  const at = words.findIndex((w) => PRINT_RUN_TOKEN.test(w));
  if (printRun) {
    if (at >= 0) words[at] = `/${printRun}`;
    else words.push(`/${printRun}`);
  } else if (at >= 0) {
    words.splice(at, 1);
  }
  return words.join(" ");
}

/**
 * NEO-714 — `rest` with its "PR N" swapped for `run`, as `withPrintRun` does
 * `/N`: in place, dropped when the copy has none, appended when missing.
 * NEO-1099: a copy whose "PR N" equals its `/N` says none
 * (`titleUnnumberedPrintRun`).
 */
function withUnnumberedPrintRun(rest: string, run: number | undefined): string {
  const words = tokensOf(rest);
  const [at] = unnumberedRunAt(words);
  if (run) {
    if (at !== undefined) words[at + 1] = String(run);
    else words.push("PR", String(run));
  } else if (at !== undefined) {
    words.splice(at, 2);
  }
  return words.join(" ");
}

export type ParallelCopyTitle = ListingTitleAssessment & {
  /** The title is the source's hand edit, re-headed (step 2). Stored as the operator's own. */
  carried?: true;
  /** Step 3: the builder's result is stored as it stands and the card goes to the dialog. */
  failing: boolean;
};

/**
 * A parallel copy's title, by the three-step order in the module notes.
 * `inputs` are the parallel card's (its own parallel name, print run and box
 * chain); `carriedRest` is `carriedTitleRest` over its source card, when the
 * caller has one; `sourceUnnumberedPrintRun` is that source card's own
 * `unnumberedPrintRun` (NEO-714), so a "PR N" the source carried is swapped.
 * A source and a copy that both lack the field leave the carried words as they
 * are, exactly as before the field existed.
 *
 * Step 2 is reached only when the builder's title needs Tidy Up (or is over
 * 80). Its description is the box text when the parallel has one and the
 * title headed by the builder's description leaves something out (NEO-637:
 * the same rule as `assessListingTitle`, read off the carried words) or runs
 * over 80; otherwise the builder's own.
 */
export function assessParallelCopyTitle(
  inputs: ListingCardInputs,
  carriedRest?: string,
  sourceUnnumberedPrintRun?: number,
): ParallelCopyTitle {
  const builder = assessListingTitle(inputs);
  // NEO-609 — "works" is: fits, and nothing from the Tidy Up line is still
  // out (a whole team, the number, RELIC, a first name, AUTO; NEO-746: Case Hit,
  // SP and RC are cut above the line, so they are not Tidy Up).
  if (builder.fits && !builder.tidyUp) return { ...builder, failing: false };
  if (carriedRest !== undefined) {
    const withRun = withPrintRun(carriedRest, inputs.printRun);
    const rest =
      sourceUnnumberedPrintRun !== undefined || inputs.unnumberedPrintRun !== undefined
        ? withUnnumberedPrintRun(withRun, titleUnnumberedPrintRun(inputs))
        : withRun;
    // NEO-904: the heading says its autograph word once, and the words carried
    // behind it add no second one (the first in reading order stays).
    const headed = (description: string) =>
      [
        description,
        withOneAutographWord(inputs, rest, autographWordCount(inputs, description) > 0),
      ]
        .filter(Boolean)
        .join(" ");
    let description = titleDescription(inputs);
    // NEO-1099 (ruling 7): "-27" is dropped when it does not fit, so words that
    // only fit behind the plain year are kept.
    if (headed(description).length > LISTING_TITLE_MAX) {
      description = titleDescription({ ...inputs, splitSeason: undefined });
    }
    let title = headed(description);
    const box = inputs.setShortName?.trim();
    if (box && (title.length > LISTING_TITLE_MAX || leftOutOfTitle(inputs, title, { codes: false }).length > 0)) {
      title = headed(titleBoxText(box, inputs));
    }
    if (title && title.length <= LISTING_TITLE_MAX) {
      return {
        title,
        fits: true,
        // The operator's own words: whatever they left out was their call.
        firstNameLost: false,
        dropped: leftOutOfTitle(inputs, title, { codes: false }),
        tidyUp: false,
        // NEO-711: a carried title is the operator's own words; no step cut it.
        tidyUpSteps: [],
        coreFits: true,
        carried: true,
        failing: false,
      };
    }
  }
  return { ...builder, failing: true };
}

/**
 * A stored title the Card titles dialog lists: over the cap, or flagged cut
 * short. The one reading the dialog's query, its save and its rewrite share.
 */
export function storedTitleFails(row: {
  listingTitle?: string;
  listingTitleTruncated?: boolean;
}): boolean {
  return (row.listingTitle?.length ?? 0) > LISTING_TITLE_MAX || row.listingTitleTruncated === true;
}
