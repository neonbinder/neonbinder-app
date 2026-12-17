/**
 * NEO-854 — when two inserts may be grouped automatically: their card counts.
 *
 * Jason: "Require equal checklist card counts before automatic grouping.
 * Compare distinct cards in each group, not serial print runs or the number of
 * player rows. Keep existing matching criteria. Equal counts alone cannot
 * establish a parallel." Equal counts only ALLOW a pair the name prefix already
 * suggests; they never make one.
 *
 * Two hosts, two modes (Jason's later ruling):
 *  - `"strict"` (the Set Up wizard's Group Parallels step): suggest only when
 *    BOTH counts are known and equal.
 *  - `"mismatch"` (the Set Builder's Group Parallels popup): drop a suggestion
 *    only when BOTH counts are known and differ; a missing count still suggests
 *    by name, as before.
 *
 * Env-free and import-light on purpose, like `parallelGroupingPlan.ts`: the
 * dialog bundles it, `useRowCardCounts` reads its count rules, and
 * `applyParallelGroupings` re-checks with the same functions, so the three can
 * never disagree about what a row's count is or what makes a pair eligible.
 *
 * ## What a row's count is (the rule `useRowCardCounts` already had)
 *
 * The cards of the checklist sections the row is linked to (summed), else the
 * count its marketplace fetch brought back: BuySportsCards first, then
 * SportLots, summed over the sets the row holds on that side. A row with
 * neither has NO count: unknown, never zero.
 *
 * A section's `rowCount` is the number of rows stored for it. The parser makes
 * one row per listed card line and never merges two lines that share a number,
 * so a card listed on two lines (one per player) counts twice. The count is
 * therefore "rows in the linked sections", the number the Attributes step has
 * always offered as Total Cards.
 */
import type { Doc } from "./_generated/dataModel";
import { slotIds, type PlatformSide } from "./platformSlots";

export type GroupingCountMode = "strict" | "mismatch";

const SIDES: readonly PlatformSide[] = ["bsc", "sportlots"];

/**
 * May `child` go under `parent` automatically, by their counts? `undefined` is
 * an unknown count.
 */
export function pairEligible(
  parentCount: number | undefined,
  childCount: number | undefined,
  mode: GroupingCountMode,
): boolean {
  if (parentCount === undefined || childCount === undefined) return mode === "mismatch";
  return parentCount === childCount;
}

/** The cards of a row's linked checklist sections, or undefined when that is none. */
export function checklistCountOf(
  sections: ReadonlyArray<{ rowCount: number }>,
): number | undefined {
  let total = 0;
  for (const section of sections) total += section.rowCount;
  return total > 0 ? total : undefined;
}

/** One marketplace fetch line, as far as a count needs it. */
export type CountLine = {
  side: PlatformSide;
  kind: string;
  status: string;
  rowCount?: number;
  platformValue?: string;
};

/** The lines a count may read: a checklist fetch that finished and said how many. */
export function usableCountLines(lines: ReadonlyArray<CountLine>): CountLine[] {
  return lines.filter(
    (line) =>
      line.kind === "checklist" &&
      line.status === "ok" &&
      line.rowCount !== undefined &&
      line.platformValue !== undefined,
  );
}

/** What a row's marketplace fetches brought back (`usableCountLines` of the set). */
export function marketplaceCountOf(
  row: Pick<Doc<"selectorOptions">, "platformData">,
  lines: ReadonlyArray<CountLine>,
): number | undefined {
  for (const side of SIDES) {
    const held = new Set(slotIds(row, side));
    const matching = lines.filter(
      (line) => line.side === side && held.has(line.platformValue as string),
    );
    if (matching.length === 0) continue;
    const total = matching.reduce((sum, line) => sum + (line.rowCount ?? 0), 0);
    if (total > 0) return total;
  }
  return undefined;
}

/** A row's count: its checklist's when it has one, else its marketplace's. */
export function rowCardCount(
  checklistCount: number | undefined,
  row: Pick<Doc<"selectorOptions">, "platformData">,
  usableLines: ReadonlyArray<CountLine>,
): number | undefined {
  return checklistCount ?? marketplaceCountOf(row, usableLines);
}
