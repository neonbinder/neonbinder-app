import { useEffect, useMemo, useState } from "react";
import { useConvex, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { rowCardCount, usableCountLines } from "@/convex/parallelGroupingCounts";

/**
 * NEO-681 — how many cards each row of the set has, as the wizard already knows
 * it by the Attributes step (Jason, 2026-11-26: Total Cards "should be filled in
 * for us"): the count of the checklist sections the row is linked to, else the
 * count its marketplace fetch brought back (the number the Fetch step showed;
 * BuySportsCards first, then SportLots, summed over the sets the row has on that
 * side). A row with neither has no entry. Read once the grid opens, never stored.
 * `rows` should be a stable (memoised) list.
 *
 * NEO-854 — the count rules live in `convex/parallelGroupingCounts.ts`, shared
 * with `applyParallelGroupings`, which re-checks a grouping with the same ones.
 * `useRowCardCountState` also says when the counts have SETTLED (every read the
 * counts need has answered), so a caller can tell "no count" from "not read yet".
 */

const NONE: ReadonlyMap<string, number> = new Map();

type RowId = Id<"selectorOptions">;

export function useRowCardCounts(
  setId: RowId,
  rows: readonly Pick<Doc<"selectorOptions">, "_id" | "platformData">[],
  enabled: boolean,
): ReadonlyMap<string, number> {
  return useRowCardCountState(setId, rows, enabled).counts;
}

export function useRowCardCountState(
  setId: RowId,
  rows: readonly Pick<Doc<"selectorOptions">, "_id" | "platformData">[],
  enabled: boolean,
): { counts: ReadonlyMap<string, number>; settled: boolean } {
  const convex = useConvex();
  const checklist = useQuery(api.publishedChecklists.getForSet, enabled ? { setId } : "skip");
  const fetched = useQuery(api.marketplaceFetchCache.statusForSet, enabled ? { setId } : "skip");

  // One read per row, once: a row's linked sections are bounded, and the links are settled by now.
  const rowKey = rows.map((row) => row._id).join(",");
  const ids = useMemo<RowId[]>(() => (rowKey === "" ? [] : (rowKey.split(",") as RowId[])), [rowKey]);
  const checklistId = checklist?.checklistId;
  const [fromChecklist, setFromChecklist] = useState<{ key: string; counts: ReadonlyMap<string, number> } | null>(null);
  useEffect(() => {
    if (!enabled || !checklistId || ids.length === 0) return;
    let cancelled = false;
    void (async () => {
      const counts = new Map<string, number>();
      await Promise.all(
        ids.map(async (id) => {
          try {
            const summary = await convex.query(api.publishedChecklists.leafChecklistSummary, { selectorOptionId: id });
            // `rowCount` is the sum of the linked sections' counts (what `checklistCountOf` is on the server).
            if (summary && summary.kind !== "none" && summary.rowCount > 0) counts.set(id, summary.rowCount);
          } catch {
            // No checklist count for this row; its marketplace count (if any) stands in.
          }
        }),
      );
      if (!cancelled) setFromChecklist({ key: `${checklistId}|${rowKey}`, counts });
    })();
    return () => {
      cancelled = true;
      // Reading again (the popup reopened): the links may have moved, so the last read does not stand in.
      setFromChecklist(null);
    };
  }, [enabled, checklistId, ids, rowKey, convex]);

  const counts = useMemo(() => {
    if (!enabled) return NONE;
    const checklistCounts = fromChecklist && fromChecklist.key === `${checklistId}|${rowKey}` ? fromChecklist.counts : NONE;
    const lines = usableCountLines(fetched?.lines ?? []);
    const out = new Map<string, number>();
    for (const row of rows) {
      const count = rowCardCount(checklistCounts.get(row._id), row, lines);
      if (count !== undefined) out.set(row._id, count);
    }
    return out;
  }, [enabled, fromChecklist, checklistId, rowKey, fetched, rows]);

  // Settled: both subscriptions have answered, and the one-off per-row checklist read (only
  // needed when the set has a ready checklist and the rows are known) is for these very rows.
  const checklistRead =
    checklistId === undefined || ids.length === 0 || (fromChecklist !== null && fromChecklist.key === `${checklistId}|${rowKey}`);
  const settled = enabled && checklist !== undefined && fetched !== undefined && checklistRead;
  return useMemo(() => ({ counts, settled }), [counts, settled]);
}
