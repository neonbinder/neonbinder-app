/**
 * NEO-854 — the server's side of "may these two inserts be grouped
 * automatically": a row's card count read from stored data, never from what the
 * client sent. The count rules are `parallelGroupingCounts.ts`, the same file
 * `useRowCardCounts` reads, so a count here is the count the operator saw.
 *
 * One load per call, not per row: the set's ready checklist header, its
 * sections (at most `MAX_SECTIONS`), the set's links (at most
 * `MAX_LINKS_PER_SET`) and its fetch headers (at most 500) are four range
 * reads whatever the number of rows asked about. Indexes only.
 */
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { fetchLinesForCounts } from "./marketplaceFetchCache";
import {
  checklistCountOf,
  rowCardCount,
  usableCountLines,
} from "./parallelGroupingCounts";
import { findSetForSelectorOption } from "./lib/selectorAncestry";
import {
  MAX_SECTIONS,
  linksUnderSet,
  readyChecklistForSet,
} from "./lib/publishedChecklistSections";

/** A row's card count (undefined = unknown), for the rows of one variant type's set. */
export type GroupingCountReader = (
  row: Pick<Doc<"selectorOptions">, "_id" | "platformData">,
) => number | undefined;

export async function loadGroupingCountReader(
  ctx: Pick<QueryCtx, "db">,
  variantTypeId: Id<"selectorOptions">,
  now: number,
): Promise<GroupingCountReader> {
  const setId = await findSetForSelectorOption(ctx, variantTypeId);
  // No set above the variant type: nothing to count from, every count unknown.
  if (!setId) return () => undefined;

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
