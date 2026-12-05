import { BSC_SOURCE_FACETS, legacyBscFacetForLevel } from "../../convex/bscFacets";
import { slotEntries, slotFacet, type SlotBearingRow } from "../../convex/platformSlots";

/**
 * NEO-729 — the BSC ids on `row` that name a SOURCE of cards.
 *
 * A row can also carry a `variant`-tagged id: the BSC variant axis it was
 * filed under, which narrows a query and is never a set of its own. Reconcile
 * speaks sources only, so that id must not show up as a mapped BSC set. The
 * facet rule is the one the panel's chips use (`bscSourceView`): the slot's
 * own tag, else what the row's level implies, and a source is a facet in
 * `BSC_SOURCE_FACETS`. `level` is the row's NB level (an untagged slot's facet
 * follows from it).
 */
export function bscSourceIds(
  row: Pick<SlotBearingRow, "platformData" | "platformFacets">,
  level: string,
): string[] {
  return slotEntries(row, "bsc")
    .filter(({ slot }) => {
      const facet = slotFacet(row, "bsc", slot) ?? legacyBscFacetForLevel(level);
      return facet !== undefined && BSC_SOURCE_FACETS.has(facet);
    })
    .map(({ id }) => id);
}
