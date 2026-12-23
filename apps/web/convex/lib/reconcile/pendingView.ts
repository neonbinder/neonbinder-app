/**
 * NEO-941 (P2-C2) — which Pending rows the Reconcile dialog lists when its search boxes are empty,
 * copied from `ReconciliationModal` (its `defaultSlPrefixes` and `scopedPending` memos) so the server
 * lists the same rows to the agent. The dialog keeps its own memos; `ReconciliationModal.serverParity.test.tsx`
 * renders the real dialog on the same data and fails if the two lists differ, so a change to either
 * is made to both.
 *
 * Pure: no React, no Convex.
 */
import {
  bySource,
  type BySource,
  type PlatformItem,
  type ReconciliationState,
} from "./reconciliationSources";
import type { ReconcileChecklist } from "./reconcileTypes";

/**
 * The SportLots default prefixes: the set's name, the name without the manufacturer's, and any caller's
 * extras (the Base's SportLots labels). De-duped and lowercased.
 */
export function defaultSlPrefixes(setName: string, manufacturer: string, extra: readonly string[]): string[] {
  const setNorm = setName.trim().toLowerCase();
  const mfgNorm = manufacturer.trim().toLowerCase();
  const prefixes: string[] = [];
  const seen = new Set<string>();
  const push = (p: string) => {
    const value = p.trim().toLowerCase();
    if (value && !seen.has(value)) {
      seen.add(value);
      prefixes.push(value);
    }
  };
  if (setNorm) push(setNorm);
  if (mfgNorm && setNorm.startsWith(`${mfgNorm} `)) push(setNorm.slice(mfgNorm.length + 1).trim());
  for (const e of extra) push(e);
  return prefixes;
}

export type PendingViewOptions = {
  /** Ids rows elsewhere in the set already hold, per marketplace (`used*PlatformValues`). */
  usedBsc: readonly string[] | undefined;
  usedSl: readonly string[] | undefined;
  setName: string;
  manufacturer: string;
  extraSlPrefixes: readonly string[];
  /** "Show all SportLots items" (the dialog's `showAllSl`). */
  showAllSl: boolean;
  /** "Show all checklist sections" (the dialog's `showAllChecklist`). */
  showAllChecklist: boolean;
  checklist: Pick<ReconcileChecklist, "sections" | "scope"> | undefined;
};

/**
 * What a column lists with its search box empty. Ids another level of the set holds are left out,
 * SportLots names that don't open with this set's name are left out unless "Show all", and a checklist
 * section of the other kind is left out unless "Show all checklist sections".
 */
export function scopedPendingOf(
  state: Pick<ReconciliationState, "pending">,
  o: PendingViewOptions,
): BySource<PlatformItem[]> {
  const usedBySource: BySource<ReadonlySet<string>> = {
    bsc: new Set(o.usedBsc ?? []),
    sportlots: new Set(o.usedSl ?? []),
    checklist: new Set<string>(),
  };
  const activeSlPrefixes = o.showAllSl ? [] : defaultSlPrefixes(o.setName, o.manufacturer, o.extraSlPrefixes);
  const sectionKindByKey = new Map((o.checklist?.sections ?? []).map((s) => [s.sectionKey, s.kind]));
  const checklistScope = o.checklist?.scope ?? "all";
  return bySource((source) =>
    state.pending[source].filter((item) => {
      if (usedBySource[source].has(item.platformValue)) return false;
      if (source === "sportlots") {
        const value = item.value.toLowerCase();
        if (activeSlPrefixes.length > 0 && !activeSlPrefixes.some((p) => value.startsWith(p))) return false;
      }
      if (source === "checklist" && !o.showAllChecklist && checklistScope !== "all") {
        const kind = sectionKindByKey.get(item.platformValue);
        if (kind !== undefined && kind !== checklistScope) return false;
      }
      return true;
    }),
  );
}
