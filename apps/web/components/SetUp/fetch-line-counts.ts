/**
 * NEO-729 — how many cards each marketplace set has, from the Fetch step's own
 * lines (`marketplaceFetchCache.statusForSet`), for the Reconcile steps. Pure.
 *
 * A key is `"bsc:<id>"` or `"sportlots:<id>"`, the marketplace's id for the set.
 * Only lines that fetched ok count, and one set that was asked for in several
 * requests (a fan-out) sums them. Lines under the variant type being
 * reconciled win; another type's lines stand in only when exactly one other
 * type holds that id. Two types holding it is a tie, and a tie has no count.
 */

export interface FetchCountLine {
  side: "bsc" | "sportlots";
  /** Only a checklist line counts cards; an options line (the set list) carries none. */
  kind: "checklist" | "options";
  status: string;
  platformValue?: string;
  variantTypeId?: string;
  rowCount?: number;
}

export function fetchLineCounts(
  lines: readonly FetchCountLine[],
  variantTypeId: string,
): Map<string, number> {
  // key -> variant type (or "" for a line with none) -> summed rowCount
  const byKey = new Map<string, Map<string, number>>();
  for (const line of lines) {
    if (line.kind !== "checklist" || line.status !== "ok" || line.platformValue === undefined || line.rowCount === undefined) continue;
    const key = `${line.side}:${line.platformValue}`;
    const type = line.variantTypeId ?? "";
    const types = byKey.get(key) ?? new Map<string, number>();
    types.set(type, (types.get(type) ?? 0) + line.rowCount);
    byKey.set(key, types);
  }
  const counts = new Map<string, number>();
  for (const [key, types] of byKey) {
    const own = types.get(variantTypeId);
    if (own !== undefined) {
      counts.set(key, own);
      continue;
    }
    if (types.size === 1) counts.set(key, [...types.values()][0]);
  }
  return counts;
}
