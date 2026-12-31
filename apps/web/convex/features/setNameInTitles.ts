/**
 * NEO-645 (moved from NEO-637's client rules in `card-titles.ts`) — what a
 * change of the set name in titles does to ONE stored card's title.
 *
 * "Shorten the set name for every card" (`tidyCards.applySetNameToTitles`)
 * writes the leaf's short name and then retitles the leaf's cards in pages.
 * The page decides per card with `retitleForSetName`, which is pure so the
 * unit tests pin each case without a database:
 *
 *  - a GENERATED title (the stored title equals what the generator built for
 *    the card under the OLD set name) is rebuilt under the new one;
 *  - a HAND EDIT that shows "Left out to fit" (the generator would have cut
 *    words the operator's own title is also missing) gets the new set name
 *    swapped in for the old one, the rest of the edit kept
 *    (`swapSetNameInTitle`); when the old text cannot be found, or is there
 *    more than once with none at the start, the builder's own description is
 *    tried, and failing that the edit is dropped and the title is the
 *    generated one;
 *  - ANY OTHER hand edit is left exactly as typed.
 *
 * A rebuilt title carries the same `listingTitleTruncated` flag every generated
 * title does (`generatedTitleTruncatedFlag`: the core did not fit), and its
 * NEO-711 cut reason (`titleCutFields`), so the set name box rebuilds a card
 * exactly as insert and Regenerate do. A swapped hand edit is not the
 * generator's title, so its writer clears the reason.
 *
 * Pure and browser-safe: no Convex imports beyond types.
 */

import {
  assessListingTitle,
  leftOutOfTitle,
  earlierBuildInputs,
  titleDescription,
  titleDescriptionForms,
  effectiveLevels,
  preNeo864Inputs,
  preNeo1099Inputs,
  titleBoxText,
  leavesDroppedAutographWord,
  autographWordCount,
  withOneAutographWord,
  type ListingCardInputs,
} from "./generateListing";
import { titleCutFields } from "./listingInputs";
import type { ListingTitleCutReason } from "./cardAttention";
import { ASPECT_VALUE_MAX } from "./listingLimits";

/** A title (or the box) is one line: each run of line breaks reads as one space. */
export function oneLine(raw: string): string {
  return raw.replace(/\s*[\r\n]+\s*/g, " ");
}

/**
 * `text` with the run of `oldName` swapped for `newName`, the rest of the words
 * kept as typed. Case is ignored when finding the run; the replacement is
 * `newName` as written. The run is the one at the start of the title (a set
 * name opens a title); failing that, the only one. Undefined when `oldName` is
 * not in `text` as whole words, is blank, or is in it more than once with none
 * at the start: which copy is the set name is a guess, so the caller tries
 * something else or rebuilds instead.
 */
export function swapSetNameInTitle(
  text: string,
  oldName: string,
  newName: string,
  /** NEO-904 — the words after the match, when a match there is no match. */
  refuses?: (following: string) => boolean,
): string | undefined {
  const old = oldName.trim();
  if (!old) return undefined;
  const lower = text.toLowerCase();
  const want = old.toLowerCase();
  const isWordChar = (ch: string | undefined) => !!ch && /[\p{L}\p{N}]/u.test(ch);
  const runs: number[] = [];
  for (let at = lower.indexOf(want); at >= 0; at = lower.indexOf(want, at + 1)) {
    const end = at + want.length;
    // Whole words only: "Score" is not found inside "Scorecard".
    if (isWordChar(text[at - 1]) && isWordChar(old[0])) continue;
    if (isWordChar(text[end]) && isWordChar(old[old.length - 1])) continue;
    runs.push(at);
  }
  const opening = text.length - text.trimStart().length;
  const at = runs.includes(opening) ? opening : runs.length === 1 ? runs[0] : undefined;
  if (at === undefined) return undefined;
  if (refuses?.(text.slice(at + want.length))) return undefined;
  return oneLine(`${text.slice(0, at)}${newName.trim()}${text.slice(at + want.length)}`);
}

/**
 * NEO-1099 — `inputs` with no type name and no Base level, for the forms of a
 * description a hand edit is matched against: "Insert", "Parallel" and "Base"
 * are not part of it and stay in the operator's title.
 */
function wordsOnly(inputs: ListingCardInputs): ListingCardInputs {
  return {
    ...inputs,
    titleLevels: effectiveLevels(inputs)
      .filter((level) => !level.base)
      .map(({ name }) => ({ name })),
  };
}

/**
 * `inputs` without the names a card prints that are still waiting for an answer
 * (a player or team not made yet). A title is built without them (the commit
 * stores the title it wrote, and the name joins it once answered), so they are
 * never "left out to fit": reading them as left out put a "Left out to fit:
 * Dave Stewart" on a card whose player does not exist yet, and made a hand-typed
 * title look like it showed the line.
 */
export function withoutWaitingNames(
  inputs: ListingCardInputs,
  waiting: ReadonlyArray<string> | undefined,
): ListingCardInputs {
  const names = new Set((waiting ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean));
  if (names.size === 0) return inputs;
  const answered = (list: string[] | undefined) =>
    list?.filter((n) => !names.has(n.trim().toLowerCase()));
  return {
    ...inputs,
    playerNames: answered(inputs.playerNames) ?? [],
    ...(inputs.teamNames ? { teamNames: answered(inputs.teamNames) } : {}),
  };
}

/**
 * Does the stored title show a "Left out to fit" line under `inputs`? The
 * words the generator would have cut that the title is ALSO missing, less an
 * over-length variation (which has its own field). Read from the text the field
 * holds now, never the generator's own assessment.
 *
 * The card's own words count: a title that lost the team, the number or a first
 * name shows the line, as the tile's "Left out to fit" does (NEO-637 read it the
 * same way; "Klesko #3" loses "Ryan" and the team and so takes the new set name).
 * Only the GROUPING of cards on the old step ignored them, never this test.
 */
export function titleShowsLeftOut(inputs: ListingCardInputs, title: string): boolean {
  const variation = inputs.cardVariation?.trim();
  const overCapVariation =
    variation && variation.length > ASPECT_VALUE_MAX ? variation : undefined;
  return leftOutOfTitle(inputs, title.trim(), { codes: false }).some((entry) => entry !== overCapVariation);
}

export type SetNameRetitle =
  | { kind: "leave" }
  | {
      kind: "generated";
      title: string;
      truncated: true | undefined;
      /** NEO-711 — why the rebuilt title waits (`titleCutFields`), written beside it. */
      reason: ListingTitleCutReason | undefined;
    }
  | { kind: "swapped"; title: string };

/**
 * Decide one card's title when the set name in effect changes.
 *
 * `inputsAfter` are the card's listing inputs with the NEW set name in effect;
 * `oldShortName` is the leaf's short name before the change (undefined when it
 * had none). `newShortName` is the one just written (undefined when cleared).
 */
export function retitleForSetName(args: {
  storedTitle: string | undefined;
  inputsAfter: ListingCardInputs;
  oldShortName: string | undefined;
  newShortName: string | undefined;
  /** Printed names still waiting for an answer: the title is built without them. */
  waitingNames?: ReadonlyArray<string>;
}): SetNameRetitle {
  const { storedTitle } = args;
  const inputsAfter = withoutWaitingNames(args.inputsAfter, args.waitingNames);
  const inputsBefore: ListingCardInputs = {
    ...inputsAfter,
    setShortName: args.oldShortName?.trim() || undefined,
  };
  const before = assessListingTitle(inputsBefore);
  const after = assessListingTitle(inputsAfter);
  const generated = (): SetNameRetitle => {
    const cut = titleCutFields(inputsAfter, after, after.title);
    return {
      kind: "generated",
      title: after.title,
      truncated: cut.listingTitleTruncated,
      reason: cut.listingTitleCutReason,
    };
  };
  const stored = storedTitle?.trim() ?? "";
  // No title yet, or the one the generator built under the old name: today's
  // build, or one it wrote under an earlier rule (`earlierBuildInputs`;
  // existing text is never rewritten, so a card written then is still the
  // builder's own).
  if (
    stored === "" ||
    stored === before.title ||
    earlierBuildInputs(inputsBefore).some((b) => stored === assessListingTitle(b).title)
  ) {
    return stored === after.title ? { kind: "leave" } : generated();
  }
  // A hand edit: only one that shows the line is touched.
  if (!titleShowsLeftOut(inputsBefore, stored)) return { kind: "leave" };
  // NEO-904: box text goes into a title as the title says it.
  const nameUnder = (inputs: ListingCardInputs) =>
    args.newShortName
      ? titleBoxText(args.newShortName, inputs) || titleDescription(inputs)
      : titleDescription(inputs);
  // NEO-1099: what goes into a hand edit has the plain year, as in
  // `setDescriptionForTitles` (no "-27" added to the operator's own title),
  // and is never longer than the text production would put there.
  const plain = nameUnder({ ...inputsAfter, splitSeason: undefined });
  const before1099 = nameUnder(preNeo1099Inputs(inputsAfter));
  const newName = before1099.length < plain.length ? before1099 : plain;
  // NEO-904: the text as an earlier build said it (the whole box, the longer
  // description); today's shorter form of it is no match when the hand edit
  // goes on with an autograph word the shorter one dropped.
  // NEO-1099: the text as it was said before that ticket's title rules is one of
  // those earlier builds, beside the pre-NEO-864 one.
  const production = preNeo1099Inputs(inputsBefore);
  const wholes = [
    ...(args.oldShortName ? [args.oldShortName] : []),
    titleDescription(production),
    titleDescription(preNeo864Inputs(inputsBefore)),
  ];
  const swap = (name: string) =>
    swapSetNameInTitle(stored, name, newName, (following) =>
      leavesDroppedAutographWord(inputsBefore, name, wholes, following),
    );
  // The longest text first, so none of a longer one is left over.
  const swapLongest = (texts: string[]) =>
    texts
      .sort((a, b) => b.length - a.length)
      .map(swap)
      .find((result) => result !== undefined);
  const swapped =
    (args.oldShortName ? swap(args.oldShortName) : undefined) ??
    // NEO-904: a title built from the box says its first autograph word only.
    // NEO-1099: today's reading of the box, or the one before that ticket.
    (args.oldShortName
      ? swapLongest([
          titleBoxText(args.oldShortName, inputsBefore),
          titleBoxText(args.oldShortName, production),
        ])
      : undefined) ??
    // NEO-864, NEO-904, NEO-1099: a title written around the description as it
    // read before (words said twice, a second autograph word) holds another
    // one, which may contain today's words.
    swapLongest([
      // NEO-1099: today's title can also say words held back until they fit
      // ("Team Finest") and can have cut a split season's end.
      ...titleDescriptionForms(wordsOnly(inputsBefore)),
      titleDescription(production),
      titleDescription(preNeo864Inputs(inputsBefore)),
    ]);
  if (swapped === undefined) return generated();
  // NEO-904: words the hand edit carries on must not add a second autograph
  // word to the title; the first in reading order stays.
  const once =
    autographWordCount(inputsAfter, newName) > 0 && autographWordCount(inputsAfter, swapped) > 1
      ? withOneAutographWord(inputsAfter, swapped, false)
      : swapped;
  return once === stored ? { kind: "leave" } : { kind: "swapped", title: once };
}
