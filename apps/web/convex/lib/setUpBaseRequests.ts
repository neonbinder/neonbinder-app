/**
 * NEO-681 — which marketplace requests the Set Up wizard makes for a set's
 * BASE, from the Base variant type's own chain. Shared by the Fetch step
 * (`setUpFetch.fetchOptions` declares a line per request) and the Base check
 * (`baseMatchProbe.baseSignatureFromCache` reads the same requests), so the
 * two ask for the same thing and share one cached answer.
 *
 * The Base has no marketplace "option" to read a line id from: its request is
 * the chain's own. BSC: the chain's facet plan (`bscLineFilters` with no line
 * id), judged by the same gate the checklist fetch uses (`resolvableSides`,
 * `bscScope: "checklist"`, `leafGate`). SportLots: the radio id the checklist
 * fetch would walk, from the deepest of the variant type and the set that
 * carries SportLots ids (`fetchSportLotsChecklist`'s own precedence), several
 * ids fanning out one walk each, capped as `fetchCardChecklist` caps them.
 *
 * Pure: no `_generated/server`, no `process.env`; the pause is passed in.
 */

import type { PlatformSide } from "../platformSlots";
import { slotIds } from "../platformSlots";
import { resolvableSides, type ResolvableRow } from "../marketplaceResolvability";
import type { FacetBearingRow } from "../bscFacets";
import { bscLineFilters, bscRequestFilterSets } from "./bscChecklistRequests";

/** `fetchCardChecklist`'s `MAX_SL_FAN_OUT`: SportLots sets walked for one row. */
export const MAX_BASE_SL_IDS = 10;

export type BaseRequests = {
  /** One filter set per BSC request (the fan-out applied), when BSC is resolvable. */
  bsc: Array<Record<string, string[]>>;
  /** The BSC filters before the fan-out: what `fetchBscChecklist` is sent. */
  bscFilters: Record<string, string[]>;
  /** One SportLots set (radio) id per walk, when SportLots is resolvable. */
  sportlots: string[];
};

type ChainRow = ResolvableRow & FacetBearingRow;

/** The SportLots set ids a Base chain walks: the deepest level that carries any. */
function baseSlRadioIds(chain: readonly ChainRow[]): string[] {
  for (const level of ["variantType", "setName"]) {
    const row = chain.find((r) => r.level === level);
    const ids = row ? slotIds(row, "sportlots") : [];
    if (ids.length > 0) return ids.slice(0, MAX_BASE_SL_IDS);
  }
  return [];
}

/**
 * The requests a Base's chain makes, per side the gate lets through. A paused
 * side, or one the chain cannot scope, has none. Empty on both sides is a Base
 * with nothing to fetch.
 */
export function baseRequestsOf(
  chain: readonly ChainRow[],
  paused: ReadonlySet<PlatformSide>,
): BaseRequests {
  const resolution = resolvableSides(chain, {
    bscScope: "checklist",
    paused,
    leafGate: true,
  });
  const bscFilters = bscLineFilters(chain);
  return {
    bsc: resolution.bsc.resolvable ? bscRequestFilterSets(bscFilters) : [],
    bscFilters,
    sportlots: resolution.sportlots.resolvable ? baseSlRadioIds(chain) : [],
  };
}
