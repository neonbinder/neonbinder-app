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
import { findSetForSelectorOption } from "./lib/selectorAncestry";
import { loadRowCardCounts } from "./lib/rowCardCounts";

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
  // The load itself is `lib/rowCardCounts` (NEO-940), shared with the Set Up Total Cards fill.
  return await loadRowCardCounts(ctx, setId, now);
}
