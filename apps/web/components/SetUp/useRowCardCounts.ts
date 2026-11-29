import { useEffect, useMemo, useState } from "react";
import { useConvex, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { slotIds, type PlatformSide } from "@/convex/platformSlots";

/**
 * NEO-681 — how many cards each row of the set has, as the wizard already knows
 * it by the Attributes step (Jason, 2026-11-26: Total Cards "should be filled in
 * for us"): the count of the checklist sections the row is linked to, else the
 * count its marketplace fetch brought back (the number the Fetch step showed;
 * BuySportsCards first, then SportLots, summed over the sets the row has on that
 * side). A row with neither has no entry. Read once the grid opens, never stored.
 * `rows` should be a stable (memoised) list.
 */

const SIDES: readonly PlatformSide[] = ["bsc", "sportlots"];
const NONE: ReadonlyMap<string, number> = new Map();

type RowId = Id<"selectorOptions">;

export function useRowCardCounts(
  setId: RowId,
  rows: readonly Pick<Doc<"selectorOptions">, "_id" | "platformData">[],
  enabled: boolean,
): ReadonlyMap<string, number> {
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
    };
  }, [enabled, checklistId, ids, rowKey, convex]);

  return useMemo(() => {
    if (!enabled) return NONE;
    const checklistCounts = fromChecklist && fromChecklist.key === `${checklistId}|${rowKey}` ? fromChecklist.counts : NONE;
    const lines = (fetched?.lines ?? []).filter(
      (line) => line.kind === "checklist" && line.status === "ok" && line.rowCount !== undefined && line.platformValue !== undefined,
    );
    const out = new Map<string, number>();
    for (const row of rows) {
      const fromList = checklistCounts.get(row._id);
      if (fromList !== undefined) {
        out.set(row._id, fromList);
        continue;
      }
      for (const side of SIDES) {
        const held = new Set(slotIds(row, side));
        const matching = lines.filter((line) => line.side === side && held.has(line.platformValue as string));
        if (matching.length === 0) continue;
        const total = matching.reduce((sum, line) => sum + (line.rowCount ?? 0), 0);
        if (total > 0) {
          out.set(row._id, total);
          break;
        }
      }
    }
    return out;
  }, [enabled, fromChecklist, checklistId, rowKey, fetched, rows]);
}
