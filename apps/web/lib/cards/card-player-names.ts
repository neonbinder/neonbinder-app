import { splitMarketplacePlayerNames, splitSavedPlayerNames } from "../../convex/lib/splitPlayerNames";
import { foldNameForCompare } from "../entities/normalize-name";

/**
 * NEO-742 (Jason: "the player edit on the tidy up screen is only for editing
 * the player"). The names the card's players printed, as one editable line:
 * each linked player's `nameOnCard` in stored order, then the names still
 * waiting (`pendingPlayerNames`), a name once under the shared name matcher's
 * fold (case, accents, dashes), joined with
 * " / " (the separator `splitMarketplacePlayerNames` splits on). A card with no
 * players reads "". Never the card's own `cardName`, which is a title text.
 *
 * Pure: the browser and tests import it.
 */
export type CardPlayerNamesRow = {
  playerLinks?: ReadonlyArray<{ nameOnCard: string }>;
  pendingPlayerNames?: readonly string[];
};

export function cardPlayerNamesText(row: CardPlayerNamesRow): string {
  const seen = new Set<string>();
  const names: string[] = [];
  const all = [
    ...(row.playerLinks ?? []).map((link) => link.nameOnCard),
    ...(row.pendingPlayerNames ?? []),
  ];
  for (const raw of all) {
    const name = raw.trim();
    const key = foldNameForCompare(name);
    if (name === "" || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names.join(" / ");
}

/** Each word of a text with where it starts and ends, folded as the shared name matcher folds. */
function wordSpans(text: string): Array<{ word: string; start: number; end: number }> {
  const spans: Array<{ word: string; start: number; end: number }> = [];
  for (const match of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const start = match.index ?? 0;
    const word = foldNameForCompare(match[0]).replace(/\s+/g, "");
    if (word !== "") spans.push({ word, start, end: start + match[0].length });
  }
  return spans;
}

/**
 * NEO-742 (Jason: "Swap the spelling") — the card name after the spelling the
 * "Edit names" pencil just fixed is swapped into it, or `null` when there is
 * nothing to swap.
 *
 * `before` and `after` are the players' names text as it stood before the edit
 * and as it was saved. Both are split with the split the server uses
 * (`splitMarketplacePlayerNames`; the old one as it was saved, NEO-1109, so
 * "Ta''Niya" fixed to "Ta'Niya" is a change) and paired by position, and only when the two
 * lists are the same length. For each pair whose old and new differ, the part of
 * the card name that holds the old name as whole words (case and accents
 * folded, as the shared name matcher folds) is replaced by the new name; every
 * other word of the card name stays. "Pete Rsoe MGR" with Pete Rsoe -> Pete Rose
 * is "Pete Rose MGR". `null` when no pair matched, the counts differ, or the
 * result is the card name it started as.
 *
 * Pure: the Tidy Up tile and the card drawer both import it.
 */
export function cardNameWithSpellingSwapped(
  cardName: string,
  before: string,
  after: string,
): string | null {
  const olds = splitSavedPlayerNames(before).names;
  const news = splitMarketplacePlayerNames(after).names;
  if (olds.length === 0 || olds.length !== news.length) return null;

  const said = wordSpans(cardName);
  const swaps: Array<{ start: number; end: number; text: string }> = [];
  olds.forEach((old, index) => {
    const next = news[index];
    if (old === next) return;
    const phrase = wordSpans(old).map((s) => s.word);
    if (phrase.length === 0) return;
    for (let i = 0; i + phrase.length <= said.length; i += 1) {
      if (!phrase.every((word, j) => said[i + j].word === word)) continue;
      const start = said[i].start;
      const end = said[i + phrase.length - 1].end;
      // Two names that read the same part of the card name swap it once.
      if (!swaps.some((s) => start < s.end && s.start < end)) {
        swaps.push({ start, end, text: next });
      }
      return;
    }
  });
  if (swaps.length === 0) return null;

  let result = cardName;
  for (const swap of swaps.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, swap.start) + swap.text + result.slice(swap.end);
  }
  return result === cardName ? null : result;
}
