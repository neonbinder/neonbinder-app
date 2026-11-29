/**
 * NEO-681 — how one SportLots REQUEST is named for the Set Up fetch cache.
 *
 * Like the BSC side (`bscChecklistRequests.ts`), the adapter seam
 * (`fetchSportLotsChecklist`, `probeSlListcardsBatch`) and the Fetch step's
 * `declareLine` must name a request one way, or a cached line is never found.
 * One SportLots request is one set's whole listing walk, named by its set
 * (radio) id; the walk's pages are not requests of their own.
 *
 * SportLots has no per-user namespace: its calls are in the deployment's
 * domain. **Pure by contract** (client-safe, imported by `"use node"` and
 * default-runtime modules alike): no `_generated/server`, no `process.env`.
 */

import { fetchCacheKey } from "./fetchCacheKey";

/** The domain every SportLots cache key carries. */
export const SL_CACHE_DOMAIN = "deployment";

/** The key of one set's listing walk, or null when it must not be cached. */
export function slChecklistCacheKey(setRadioId: string): string | null {
  return fetchCacheKey("sportlots", "checklist", SL_CACHE_DOMAIN, { setRadioId });
}

/**
 * The key of one options-list request (`fetchSportLotsSelectorOptions`): its
 * level, the slot ids that scope it, the brand scope that narrows the response
 * and the manufacturer label that cleans it. The kept answer is the cleaned
 * list, so everything that shapes it is in the key.
 */
export function slOptionsCacheKey(request: {
  level: string;
  platformFilters: Record<string, string> | undefined;
  brandScope: { setNamePrefix: string } | undefined;
  labelManufacturer: string | undefined;
}): string | null {
  return fetchCacheKey("sportlots", "options", SL_CACHE_DOMAIN, {
    level: request.level,
    filters: request.platformFilters ?? {},
    ...(request.brandScope ? { brandScope: request.brandScope } : {}),
    ...(request.labelManufacturer !== undefined ? { label: request.labelManufacturer } : {}),
  });
}
