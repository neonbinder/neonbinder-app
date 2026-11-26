/**
 * NEO-681 — how one BSC checklist REQUEST's filters are made, in one place.
 *
 * The Set Up wizard caches a BSC checklist answer per request
 * (`marketplaceFetchCache`, one key = one request). Three callers must agree on
 * which request a row of NB's tree turns into, or the cache silently misses
 * (a second BSC request, which is exactly what the cache exists to prevent) or,
 * worse, hits for a different request:
 *
 *   - the adapter seam (`bscChecklistWithSession`'s `runOne`), which sends the
 *     request and keys the cache entry on it;
 *   - `fetchCardChecklist` / `buildParallelChecklist`, which hand the adapter
 *     their chain's facet plan;
 *   - the Fetch step, which fetches one line per option BEFORE any row exists
 *     for it (`bscLineFilters`).
 *
 * `bscChecklistFilters` and `bscCallFilters` are the adapter's own two steps,
 * moved here unchanged so the seam and the Fetch step call the same code. The
 * adapter's required-facet refusal and its fan-out cap stay in the adapter.
 *
 * **Pure by contract** (client-safe, imported by `"use node"` and default-runtime
 * modules alike): no `_generated/server`, no `process.env`, no I/O.
 */

import {
  LEVEL_TO_BSC_FACET,
  MAX_BSC_FAN_OUT,
  legacyBscFacetForLevel,
  planBscFanOut,
  resolveBscFacetFilters,
  type FacetBearingRow,
} from "../bscFacets";

/** The part of `fetchBscChecklist`'s arguments that decides the request. */
export type BscChecklistFilterArgs = {
  platformFilters?: Record<string, string[]>;
  facetFilters?: Record<string, string[]>;
};

/**
 * The facet filters one checklist fetch asks BSC for, before the fan-out:
 * `facetFilters` in full when sent (authoritative and complete), else the
 * level-keyed `platformFilters` with each level's facet derived. Empty value
 * lists and levels with no facet contribute nothing.
 */
export function bscChecklistFilters(
  args: BscChecklistFilterArgs,
): Record<string, string[]> {
  const filters: Record<string, string[]> = {};
  const facetSource = args.facetFilters
    ? Object.entries(args.facetFilters).map(
        ([facet, values]) => [facet, values] as const,
      )
    : Object.entries(args.platformFilters ?? {}).map(
        ([lvl, values]) => [legacyBscFacetForLevel(lvl), values] as const,
      );
  for (const [facet, values] of facetSource) {
    if (!facet) continue;
    if (values.length > 0) filters[facet] = values;
  }
  return filters;
}

/**
 * The filters ONE outgoing request carries: the fetch's filters with every
 * facet the fan-out pinned (`combo`) cut down to that single value. The
 * request body is these filters and a constant; so this is the request.
 */
export function bscCallFilters(
  filters: Record<string, string[]>,
  combo: Record<string, string>,
): Record<string, string[]> {
  const callFilters: Record<string, string[]> = { ...filters };
  for (const [facet, value] of Object.entries(combo)) {
    callFilters[facet] = [value];
  }
  return callFilters;
}

/** Every request one fetch sends, as the filters each carries (fan-out applied, capped). */
export function bscRequestFilterSets(
  filters: Record<string, string[]>,
): Array<Record<string, string[]>> {
  return planBscFanOut(filters, MAX_BSC_FAN_OUT).combos.map((combo) =>
    bscCallFilters(filters, combo),
  );
}

/**
 * The facet filters the Fetch step computes for one LINE, before any NB row
 * exists for it: the variant type's chain (root → variant type) plus the
 * marketplace's own id for the line, as the `variantName` the insert-level
 * sync would store on a row (an insert-level row, the slot untagged). `Base`
 * has no line id: pass none and this is the chain's own plan.
 *
 * It feeds the chain through `resolveBscFacetFilters`, the function
 * `fetchCardChecklist` and `buildParallelChecklist` use, so a line and the row
 * it becomes resolve through one rule; `bscCacheKeyEquality.test.ts` pins that
 * the requests agree for every row kind.
 */
export function bscLineFilters(
  chainToVariantType: readonly FacetBearingRow[],
  platformValue?: string,
): Record<string, string[]> {
  const chain: FacetBearingRow[] = [...chainToVariantType];
  if (platformValue !== undefined) {
    chain.push({
      level: "insert",
      platformData: { bsc: { b0: platformValue } },
    });
  }
  return resolveBscFacetFilters(chain).filters;
}

/**
 * The `filters` of one selector-options request (`fetchBscSelectorOptions`):
 * each level's slot ids under the facet the level maps to; a level with no
 * facet or no ids contributes nothing. The adapter's own loop, moved here so
 * the options cache keys on the request it sends.
 */
export function bscOptionsFilters(
  platformFilters: Record<string, string[]> | undefined,
): Record<string, string[]> {
  const filters: Record<string, string[]> = {};
  for (const [lvl, values] of Object.entries(platformFilters ?? {})) {
    const facet = LEVEL_TO_BSC_FACET[lvl];
    if (facet && values.length > 0) {
      filters[facet] = values;
    }
  }
  return filters;
}
