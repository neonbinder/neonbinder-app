/**
 * NEO-800 — what a catalog row's variant IS, in words: its kind, its own name
 * and the insert above it. The core of the collection's `toVariantRef`
 * (`app/collection/final/data/convexStore.ts`), pulled out so the buyer's
 * packing list reads the server's raw words the same way the signed-in
 * screens do. Pure and browser-safe; ids and drill paths stay with the caller.
 *
 * NEO-816 — also the one place a label's SHOWN parts are decided
 * (`variantShownParts`): the Display Name an operator typed in place of a full
 * name, and no insert said twice.
 */

import { foldWord } from "../../convex/listingShortName";

/** Mirrors `VariantKind` in `app/collection/final/data/types.ts`. */
export type VariantWordsKind = "base" | "insert" | "parallel" | "other";

export interface VariantWordsInput {
  /** The row's level in the selector tree. */
  level: "sport" | "year" | "manufacturer" | "setName" | "variantType" | "insert" | "parallel";
  /** The kind of the row's variant type (`convex/variantRole.ts`); null when none. */
  kind: "base" | "insert" | "parallel" | null | undefined;
  name: string;
  /** The insert a sub-parallel sits under; null otherwise. */
  insertName: string | null;
  /** NEO-816 — the operator-typed Display Name on the row; absent or null when none. */
  displayName?: string | null;
  /** NEO-816 — the Display Name of the insert a sub-parallel sits under; absent or null when none. */
  insertDisplayName?: string | null;
}

export interface VariantWords {
  kind: VariantWordsKind;
  /** The insert or parallel's name ("Pennant Flyers"); null for Base. */
  name: string | null;
  /** A sub-parallel's insert; else null. */
  insertName: string | null;
  /** NEO-816 — the row's own Display Name; null when none was typed (and always for Base). */
  displayName: string | null;
  /** NEO-816 — a sub-parallel's insert's Display Name; null when none (or no insert). */
  insertDisplayName: string | null;
}

export function variantWords(raw: VariantWordsInput): VariantWords {
  const typeKind = raw.kind;
  if (raw.level === "variantType") {
    const kind: VariantWordsKind = typeKind === "base" ? "base" : (typeKind ?? "other");
    return { kind, name: kind === "base" ? null : raw.name, insertName: null, displayName: null, insertDisplayName: null };
  }
  const displayName = raw.displayName ?? null;
  if (raw.level === "parallel") {
    return {
      kind: "parallel",
      name: raw.name,
      insertName: raw.insertName,
      displayName,
      insertDisplayName: raw.insertDisplayName ?? null,
    };
  }
  const kind: VariantWordsKind = typeKind === "parallel" ? "parallel" : typeKind === "insert" ? "insert" : "other";
  return { kind, name: raw.name, insertName: null, displayName, insertDisplayName: null };
}

/** A name's words: split at every run of non-letter/non-digit characters, each folded as production folds a word. */
function foldedWordsOf(text: string): string[] {
  return text.split(/[^\p{L}\p{N}]+/u).map(foldWord).filter(Boolean);
}

/**
 * NEO-816 — does the parallel's shown name open with the insert's WHOLE shown
 * name? Both are split at runs of non-letter/non-digit characters (so a missing
 * space before a quote or a parenthesis still splits) and each word is folded
 * with production's `foldWord` (`convex/listingShortName.ts`: case, edge
 * punctuation, a plural "s", the autograph spellings). True when the
 * parallel's words begin with ALL of the insert's words: "Anime Kanji" under
 * "Anime" does, "Gold Refractor" under "Gold Prospects" does not. Whole name
 * only (Jason, 2026-12-13): a trailing "(Series One)" is never stripped off
 * the insert first. An insert with no words repeats nothing.
 */
export function parallelRepeatsInsert(insertShown: string, parallelShown: string): boolean {
  const insertWords = foldedWordsOf(insertShown);
  if (insertWords.length === 0) return false;
  const parallelWords = foldedWordsOf(parallelShown);
  if (parallelWords.length < insertWords.length) return false;
  return insertWords.every((word, i) => parallelWords[i] === word);
}

export interface ShownPartsInput {
  /** The row's own full name. */
  name: string;
  displayName?: string | null;
  /** The insert a sub-parallel sits under (its full name); null otherwise. */
  insertName?: string | null;
  insertDisplayName?: string | null;
}

/**
 * NEO-816 — a variant label's two parts as a collector sees them: the insert
 * (null when none, or when the parallel already says it) and the row's own
 * shown name. A shown name is the Display Name when one was typed, else the
 * full name. The insert is dropped when the parallel's shown name opens with
 * the insert's whole full name OR its whole Display Name.
 */
export function variantShownParts(raw: ShownPartsInput): { insert: string | null; parallel: string } {
  const parallel = raw.displayName?.trim() || raw.name;
  const insertFull = raw.insertName?.trim() || null;
  if (!insertFull) return { insert: null, parallel };
  const insertDisplay = raw.insertDisplayName?.trim() || null;
  if (parallelRepeatsInsert(insertFull, parallel) || (insertDisplay && parallelRepeatsInsert(insertDisplay, parallel))) {
    return { insert: null, parallel };
  }
  return { insert: insertDisplay ?? insertFull, parallel };
}
