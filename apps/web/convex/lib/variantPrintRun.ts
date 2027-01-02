/**
 * NEO-616 — the print run a variant row carries ("/5"), read from its cards.
 *
 * Pure: no database. `convex/variantPrintRun.ts` reads a row's home cards and
 * writes what this returns; the armed backfill reads it the same way.
 *
 * ## The rule (Jason, 2026-11-19)
 *
 * A row (a variant type, an insert, a parallel: no level or name test) shows a
 * print run when at least `PRINT_RUN_SHARE` of its cards share one. The
 * denominator is EVERY home card on the row: variations count, and so do
 * unnumbered cards, which have no run to share. The most common run (the
 * plurality) must cover the share, so:
 *
 *   9 of 10 cards at /5   -> 5
 *   8 of 10 cards at /5   -> none (80% is under 90%)
 *   5 of 10 at /5, 5 at /10 -> none (a tie, and neither covers the share)
 *   no cards              -> none
 *
 * "None" means the row's `printRun` is cleared. A card's run counts only when
 * it is an integer 1..`MAX_BSC_PRINT_RUN`; anything else is an unnumbered card
 * for this purpose.
 *
 * NB data only: a marketplace never decides it.
 */
import {
  matchPublishedChecklist,
  type ChecklistRowInput,
} from "../../lib/checklists/match-published-checklist";
import {
  cardNumbersDifferByEnding,
  cardNumbersDifferOnlyByPrefix,
  inChecklistCapitals,
} from "../../lib/cards/card-number";
import { isUnnumberedPrintRun } from "../../lib/cards/unnumbered-print-run";
import { MAX_BSC_PRINT_RUN } from "./bscAttributeTokens";

/** The share of a row's cards one run must cover. */
export const PRINT_RUN_SHARE = 0.9;

/** A card's run when it is a real one, else `undefined`. */
export function validPrintRun(run: number | undefined): number | undefined {
  return run !== undefined && Number.isInteger(run) && run >= 1 && run <= MAX_BSC_PRINT_RUN
    ? run
    : undefined;
}

/**
 * The run at least `PRINT_RUN_SHARE` of `cards` share, or `undefined`.
 * `cards` is every home card of the row, numbered or not.
 */
export function sharedPrintRun(
  cards: ReadonlyArray<{ printRun?: number }>,
): number | undefined {
  const total = cards.length;
  if (total === 0) return undefined;
  const counts = new Map<number, number>();
  for (const card of cards) {
    const run = validPrintRun(card.printRun);
    if (run !== undefined) counts.set(run, (counts.get(run) ?? 0) + 1);
  }
  let best: number | undefined;
  let bestCount = 0;
  for (const [run, count] of counts) {
    if (count > bestCount) {
      best = run;
      bestCount = count;
    }
  }
  // Integer arithmetic: 9 * 10 >= 10 * 9 holds, 8 * 10 >= 10 * 9 does not, and
  // a float share never rounds a boundary the wrong way.
  return best !== undefined && bestCount * 10 >= total * 9 ? best : undefined;
}

/** What a card takes from the parallel's own linked checklist row. */
export type ChecklistRowFacts = {
  /** The row's run, when it is a real one. */
  printRun?: number;
  /**
   * NEO-714 — the row's own print run that is not serial numbered, when it is a
   * real one. Read only by the parallel build; a row's `printRun`
   * (`sharedPrintRun`) never reads it.
   */
  unnumberedPrintRun?: number;
  /**
   * NEO-616 — the row's own number, only when it differs from the card's in
   * the prefix alone (Jason, 2026-11-24: "if just the prefix varies then it is
   * still a prallel and should keep its proper number not reuse the base"), or
   * by extra letters at the end (NEO-917, `cardNumbersDifferByEnding`), or by
   * capitals alone (NEO-1109, Jason: "yes checklist").
   * A row whose remainder differs, or whose player differs, never sets it.
   */
  cardNumber?: string;
};

/**
 * What each source card takes from the parallel's own linked checklist rows
 * (its print run and, when only the prefix differs, its number), keyed by the
 * card's id.
 *
 * Cards and rows pair with `matchPublishedChecklist`, the one pairing the app
 * uses (rule 7: a name pairs only on an exactly-one match on each side; a
 * number agrees or does not, and a player with several cards is a tie that
 * pairs nothing). A parallel's numbers often differ from its source's (a Mini
 * numbered 89M-1 against a Base numbered 89B-1), so the name pairing is the
 * normal case. A pair whose players disagree is dropped: the row is about
 * someone else, so its run and number say nothing about this card. Teams do
 * not decide it. A row's run counts only when it is a real one
 * (`validPrintRun`).
 *
 * Nothing is written: this only reads which rows pair.
 */
export function checklistRowFactsForCards<Id extends string>(
  cards: ReadonlyArray<{ id: Id; cardNumber: string; players: readonly string[] }>,
  rows: ReadonlyArray<ChecklistRowInput & { printRun?: number; unnumberedPrintRun?: number }>,
): Map<Id, ChecklistRowFacts> {
  const facts = new Map<Id, ChecklistRowFacts>();
  if (cards.length === 0 || rows.length === 0) return facts;
  const result = matchPublishedChecklist(
    cards.map((c) => ({ cardNumber: c.cardNumber, players: c.players })),
    rows,
  );
  for (const match of result.matches) {
    if (match.conflict?.players) continue;
    const card = cards[match.cardIndex];
    const row = rows[match.rowIndex];
    const printRun = validPrintRun(row.printRun);
    const unnumberedPrintRun = isUnnumberedPrintRun(row.unnumberedPrintRun)
      ? row.unnumberedPrintRun
      : undefined;
    // NEO-917 — a row that adds letters to the end of the card's number is the
    // same card under its own printed number, as a different prefix is.
    const cardNumber =
      cardNumbersDifferOnlyByPrefix(card.cardNumber, row.number) ||
      cardNumbersDifferByEnding(card.cardNumber, row.number) ||
      inChecklistCapitals(card.cardNumber, row.number) !== card.cardNumber
      ? row.number.trim()
      : undefined;
    if (printRun === undefined && unnumberedPrintRun === undefined && cardNumber === undefined) {
      continue;
    }
    facts.set(card.id, {
      ...(printRun !== undefined ? { printRun } : {}),
      ...(unnumberedPrintRun !== undefined ? { unnumberedPrintRun } : {}),
      ...(cardNumber !== undefined ? { cardNumber } : {}),
    });
  }
  return facts;
}

/**
 * The print run each source card takes from the parallel's own linked
 * checklist rows, keyed by the card's id (see `checklistRowFactsForCards`).
 */
export function printRunsFromChecklistRows<Id extends string>(
  cards: ReadonlyArray<{ id: Id; cardNumber: string; players: readonly string[] }>,
  rows: ReadonlyArray<ChecklistRowInput & { printRun?: number }>,
): Map<Id, number> {
  const runs = new Map<Id, number>();
  for (const [id, fact] of checklistRowFactsForCards(cards, rows)) {
    if (fact.printRun !== undefined) runs.set(id, fact.printRun);
  }
  return runs;
}
