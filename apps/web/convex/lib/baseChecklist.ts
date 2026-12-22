/**
 * NEO-941 — which checklist sections the Base picker offers. Moved here,
 * unchanged, out of `components/SetSelector/BaseMappingForm.tsx`, so Convex
 * functions (the MCP's Map Base tools) run the same code the form does. The
 * form imports and re-exports it.
 */
import type { BaseChecklistSection } from "./baseSetScore";

/**
 * The checklist part of `fetchRawOptions`'s result (what the form reads as
 * `RawOptionsResult["checklist"]`).
 */
export type BaseChecklistOptions =
  | {
      sections: Array<BaseChecklistSection & { sectionKey: string; name: string }>;
      rowLinks?: Array<{
        rowId: string;
        sections: Array<{ sectionKey: string; name: string; rowCount?: number }>;
      }>;
    }
  | undefined;

/**
 * NEO-496 — the checklist the Base picker offers: the sections the Base links
 * now first, then every section no row links. `null` when there is nothing to
 * offer, or when the Base's own links did not come back (`rowLinks` absent):
 * saving a pick would REPLACE links nobody here could see, so the list is
 * left out rather than risk dropping one. Exported for its tests.
 */
export function baseChecklistOf(
  checklist: BaseChecklistOptions,
  baseRowId: string,
): { sections: BaseChecklistSection[]; linkedKeys: string[] } | null {
  if (!checklist || !checklist.rowLinks) return null;
  const linked =
    checklist.rowLinks.find((r) => String(r.rowId) === baseRowId)?.sections ?? [];
  const linkedKeys = linked.map((s) => s.sectionKey);
  const seen = new Set(linkedKeys);
  const sections: BaseChecklistSection[] = [
    // The count rides along, so a ticked section shows it like the rest.
    ...linked.map((s) => ({
      sectionKey: s.sectionKey,
      name: s.name,
      ...(s.rowCount !== undefined ? { rowCount: s.rowCount } : {}),
    })),
    ...checklist.sections.filter((s) => !seen.has(s.sectionKey)),
  ];
  if (sections.length === 0) return null;
  return { sections, linkedKeys };
}
