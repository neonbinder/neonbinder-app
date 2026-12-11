/**
 * NEO-345 / NEO-790 - the pure core of the BSC attribute fill: what a card's
 * attribute list, print run and unnumbered print run become when BSC's tokens
 * are read into them. FILL-EMPTY, NEVER OVERWRITE.
 *
 * The one set of rules for every place a BSC answer fills a card:
 * `applyBscAttributeFill` (a stored `cardChecklist` row: the background team
 * lane, the autograph cascade, the stored-row backfill) and
 * `resolveCandidateTeams` (a fresh sync's candidate row, so a token BSC prints
 * only in a card's team value reaches the card without waiting for the
 * background lane). Takes plain values and writes nothing.
 */

import { unnumberedPrintRunFromToken } from "../../lib/cards/unnumbered-print-run";
import {
  boundBscAttributeTokens,
  MAX_BSC_PRINT_RUN,
  normalizeBscAttributeTokensDetailed,
  printRunFromToken,
} from "./bscAttributeTokens";

function hasToken(list: ReadonlyArray<string>, token: string): boolean {
  const key = token.toUpperCase();
  return list.some((t) => t.trim().toUpperCase() === key);
}

export type BscAttributeFillRow = {
  attributes?: string[];
  printRun?: number;
  unnumberedPrintRun?: number;
};

export type BscAttributeFill = {
  /** The attribute list the row should hold. */
  merged: string[];
  /** The row's print run after the fill (its own when it had one). */
  printRun: number | undefined;
  /** The row's unnumbered print run after the fill (its own when it had one). */
  unnumberedPrintRun: number | undefined;
  /** BSC's run (or a stored token's) differs from the row's. */
  printRunDisagreement: boolean;
};

export function mergeBscAttributeFill(
  row: BscAttributeFillRow,
  opts: { tokens: ReadonlyArray<string>; printRun?: number },
): BscAttributeFill {
  const incoming = normalizeBscAttributeTokensDetailed(
    boundBscAttributeTokens(opts.tokens).tokens,
  );
  const callerPrintRun =
    opts.printRun !== undefined &&
    Number.isInteger(opts.printRun) &&
    opts.printRun >= 1 &&
    opts.printRun <= MAX_BSC_PRINT_RUN
      ? opts.printRun
      : undefined;
  const incomingPrintRun = callerPrintRun ?? incoming.printRun;

  const stored = row.attributes ?? [];
  // The row's own raw print-run tokens (a pre-NEO-345 parse stored "SN25").
  const storedRuns = new Set<number>();
  for (const t of stored) {
    const n = printRunFromToken(t);
    if (n !== undefined) storedRuns.add(n);
  }
  const storedRun = storedRuns.size === 1 ? [...storedRuns][0] : undefined;

  // ── print run ──────────────────────────────────────────────────────────
  const offeredRun = incomingPrintRun ?? storedRun;
  let printRun = row.printRun;
  let printRunDisagreement = false;
  if (offeredRun !== undefined) {
    if (printRun === undefined) {
      printRun = offeredRun;
    } else if (printRun !== offeredRun) {
      printRunDisagreement = true;
    }
  }
  // A stored token that disagrees with the row's run is a disagreement too.
  if (printRun !== undefined) {
    for (const n of storedRuns) if (n !== printRun) printRunDisagreement = true;
  }

  // ── attributes ─────────────────────────────────────────────────────────
  // A raw print-run token stays only while it disagrees with the row's run
  // (or no single run could be settled); `NUM` says the rest.
  const keepRawRun = (t: string): boolean => {
    const n = printRunFromToken(t);
    return n !== undefined && (printRun === undefined || n !== printRun);
  };
  // NEO-790: the same for a raw "PR<n>" token: it stays only while it
  // disagrees with the row's unnumbered run (the fill-empty one the result carries);
  // a token that names the row's run leaves, the column says it.
  const unnumberedRun = row.unnumberedPrintRun ?? incoming.unnumberedPrintRun;
  const isRedundantUnnumberedRun = (t: string): boolean =>
    unnumberedRun !== undefined && unnumberedPrintRunFromToken(t) === unnumberedRun;
  const merged: string[] = [];
  const add = (t: string) => {
    const trimmed = t.trim();
    if (trimmed && !hasToken(merged, trimmed)) merged.push(trimmed);
  };
  let numbered = false;
  for (const t of stored) {
    if (printRunFromToken(t) !== undefined) {
      numbered = true;
      if (keepRawRun(t)) add(t);
      continue;
    }
    if (isRedundantUnnumberedRun(t)) continue;
    add(t);
  }
  for (const t of incoming.attributes) {
    if (printRunFromToken(t) !== undefined) {
      numbered = true;
      if (keepRawRun(t)) add(t);
      continue;
    }
    if (isRedundantUnnumberedRun(t)) continue;
    add(t);
  }
  if (incoming.printRun !== undefined || incoming.printRunTokens.length > 0) {
    numbered = true;
    for (const t of incoming.printRunTokens) if (keepRawRun(t)) add(t);
  }
  if (callerPrintRun !== undefined) {
    numbered = true;
    if (printRun !== undefined && callerPrintRun !== printRun) {
      add(`SN${callerPrintRun}`);
    }
  }
  // NEO-790: BSC's unnumbered run that disagrees with the row's own is kept
  // as a raw token, the way a disagreeing serial run is kept as "SN<n>".
  if (
    row.unnumberedPrintRun !== undefined &&
    incoming.unnumberedPrintRun !== undefined &&
    incoming.unnumberedPrintRun !== row.unnumberedPrintRun
  ) {
    add(`PR${incoming.unnumberedPrintRun}`);
  }
  if (numbered) add("NUM");

  return { merged, printRun, unnumberedPrintRun: unnumberedRun, printRunDisagreement };
}
