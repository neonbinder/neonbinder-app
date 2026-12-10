/**
 * NEO-779 — which marketplace sides the Set Up wizard could still LINK for a set
 * that already has cards.
 *
 * Jason: "the wizard should function anytime 1 or more marketplaces (that are
 * not paused) have cards that are not yet listed." Chosen reading (D2, option a):
 * side S counts when all three hold:
 *
 *   1. S is not paused;
 *   2. the set resolves on S at set level: its chain carries the ids S needs
 *      (BSC: sport, year and the set, the set's id sitting on the set row or, as
 *      the NEO-189 split has it, on the Base; SportLots: sport and year);
 *   3. some leaf (the Base, an insert or a parallel) holds cards while its OWN
 *      checklist fetch would skip S (`resolvableSides` with `bscScope:
 *      "checklist"` and `leafGate`, the gate `fetchCardChecklist` reads).
 *
 * Rows only: a card's `src` names a slot on its own parent row, so a leaf that
 * holds cards and no id of its own on S has cards that were never linked to S.
 * No card is read.
 *
 * Pure and env-free (no `_generated/server`, no `process.env`): the pause is an
 * argument, so the client may import this module. The one predicate behind
 * `setUp.eligibility`, `ensureRun` and the entry tab.
 */

import type { PlatformSide } from "../platformSlots";
import { resolvableSides, type ResolvableRow } from "../marketplaceResolvability";
import {
  missingBscChecklistScope,
  resolveBscFacetFilters,
  type FacetBearingRow,
} from "../bscFacets";

type ChainRow = ResolvableRow & FacetBearingRow;

/** One card-bearing level of the set: its ancestor chain (root first, the leaf last) and whether it holds cards. */
export type LinkableLeaf = {
  chain: readonly ChainRow[];
  hasCards: boolean;
  /** The set's Base. It is passed whether or not it holds cards: the BSC set-level check reads its chain. */
  isBase?: boolean;
};

/** The sides, in the stable `["bsc", "sportlots"]` order. */
const SIDES: readonly PlatformSide[] = ["bsc", "sportlots"];

/** SportLots' set-level scope: its `sprt` and `yr` form fields. */
const SL_SET_LEVEL_SCOPE: ReadonlySet<string> = new Set(["sport", "year"]);

/**
 * The sides a set with cards could still be linked on.
 *
 * `setChain` is the set's ancestor chain, sport down to the set row. `leaves`
 * holds every leaf that holds cards plus the Base (flagged `isBase`); a set
 * with no Base has none to link (production sets up a set with exactly one).
 */
export function linkableSides(
  setChain: readonly ChainRow[],
  leaves: readonly LinkableLeaf[],
  paused: ReadonlySet<PlatformSide>,
): PlatformSide[] {
  const base = leaves.find((leaf) => leaf.isBase);
  if (!base) return [];
  const baseRow = base.chain[base.chain.length - 1];
  const withCards = leaves.filter((leaf) => leaf.hasCards);
  if (withCards.length === 0) return [];

  // Set level, once per side. BSC reads the facet plan of the set's chain plus the Base row (the
  // NEO-189 set id may sit there); every checklist facet but `variant` must be present. The Base's
  // `variant` tag is written only by the variant-type sync (the Variant Types column; Fetch runs it
  // in a linking run), never by Map Base, which writes the `setName` slot. SportLots needs sport
  // and year.
  const resolvesAtSetLevel: Record<PlatformSide, boolean> = {
    bsc:
      missingBscChecklistScope(resolveBscFacetFilters([...setChain, baseRow]).filters).filter(
        (facet) => facet !== "variant",
      ).length === 0,
    sportlots: resolvableSides(setChain, { slRequired: SL_SET_LEVEL_SCOPE }).sportlots.resolvable,
  };

  const out: PlatformSide[] = [];
  for (const side of SIDES) {
    if (paused.has(side) || !resolvesAtSetLevel[side]) continue;
    const skipped = withCards.some(
      (leaf) =>
        !resolvableSides(leaf.chain, { bscScope: "checklist", leafGate: true })[side].resolvable,
    );
    if (skipped) out.push(side);
  }
  return out;
}
