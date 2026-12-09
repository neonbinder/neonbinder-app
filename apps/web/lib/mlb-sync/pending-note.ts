/**
 * NEO-771 — what a list row's suggestion mark says: which source is asking.
 *
 * `syncSource` is a pending row's own field (`mlbSyncSuggestions.pendingTargets`
 * returns one entry per target and source): absent is MLB. Sources are named in
 * a fixed order, MLB first, whatever order the rows came in.
 */
import { MLB_WORDS, sourceWordsOf } from "./source-words";

/** A source as a pending row carries it: `undefined` is MLB. */
export type PendingSource = string | undefined;

const MLB_LABEL = MLB_WORDS.name;

/** The source's display name, from the suggestion block's own words. */
const labelOf = (source: PendingSource): string => sourceWordsOf(source).name;

/** The source names, MLB first, each once. Empty input reads as MLB. */
function sourceNames(sources: ReadonlyArray<PendingSource>): string[] {
  const names = new Set(sources.map(labelOf));
  if (names.size === 0) return [MLB_LABEL];
  const rest = [...names].filter((n) => n !== MLB_LABEL).sort();
  return names.has(MLB_LABEL) ? [MLB_LABEL, ...rest] : rest;
}

/** The mark's tooltip: "MLB has a suggestion", "MLB and nflverse have a suggestion". */
export function pendingGlyphTitle(sources: ReadonlyArray<PendingSource>): string {
  const names = sourceNames(sources);
  if (names.length === 1) return `${names[0]} has a suggestion`;
  const head = names.slice(0, -1).join(", ");
  return `${head} and ${names[names.length - 1]} have a suggestion`;
}

/** The sentence the mark stands for, for the row's `sr-only` description. */
export function pendingNote(sources: ReadonlyArray<PendingSource>): string {
  return `${pendingGlyphTitle(sources)}.`;
}
