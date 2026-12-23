/**
 * NEO-940 — how many cards each row of a set has, read from stored data on the server: the
 * combination `components/SetUp/useRowCardCounts.ts` makes in the browser (the count of the
 * checklist sections the row is linked to, else the count its marketplace fetch brought back), moved
 * here so the Attributes step's Total Cards fill (`setUpTotals.fillOfferedTotals`) and the grouping
 * re-check (`parallelGroupingEligibility`) read ONE definition. Never stored (invariant 9).
 *
 * The count rules themselves are `parallelGroupingCounts.ts` (`checklistCountOf`, `usableCountLines`,
 * `rowCardCount`), the file the hook reads too. One load per call, not per row: the set's ready
 * checklist header, its sections (at most `MAX_SECTIONS`), the set's links (at most
 * `MAX_LINKS_PER_SET`) and its fetch headers are four range reads whatever the number of rows asked
 * about. Indexes only.
 */

import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { fetchLinesForCounts } from "../marketplaceFetchCache";
import { checklistCountOf, rowCardCount, usableCountLines } from "../parallelGroupingCounts";
import { MAX_SECTIONS, linksUnderSet, readyChecklistForSet } from "./publishedChecklistSections";

/** A row's card count (undefined = unknown), for the rows of one set. */
export type RowCardCountReader = (
  row: Pick<Doc<"selectorOptions">, "_id" | "platformData">,
) => number | undefined;

/** Loads the set's checklist links and fetch lines once; the reader answers for any of its rows. */
export async function loadRowCardCounts(
  ctx: Pick<QueryCtx, "db">,
  setId: Id<"selectorOptions">,
  now: number,
): Promise<RowCardCountReader> {
  const ready = await readyChecklistForSet(ctx.db, setId);
  const rowCountByKey = new Map<string, number>();
  const keysByRow = new Map<Id<"selectorOptions">, Set<string>>();
  if (ready) {
    const sections = await ctx.db
      .query("publishedChecklistSections")
      .withIndex("by_checklist_and_ordinal", (q) => q.eq("checklistId", ready._id))
      .take(MAX_SECTIONS);
    for (const section of sections) rowCountByKey.set(section.sectionKey, section.rowCount);
    for (const link of await linksUnderSet(ctx.db, setId)) {
      const keys = keysByRow.get(link.selectorOptionId) ?? new Set<string>();
      keys.add(link.sectionKey);
      keysByRow.set(link.selectorOptionId, keys);
    }
  }
  const lines = usableCountLines(await fetchLinesForCounts(ctx, setId, now));

  return (row) => {
    const sections = [...(keysByRow.get(row._id) ?? [])].flatMap((key) => {
      const rowCount = rowCountByKey.get(key);
      return rowCount === undefined ? [] : [{ rowCount }];
    });
    return rowCardCount(checklistCountOf(sections), row, lines);
  };
}
