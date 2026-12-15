/**
 * NEO-779 — which marketplace sides the Set Up wizard could still LINK for a set
 * that already has cards.
 *
 * Jason (Q1, option a): "some part of it (Base, an insert or a parallel) has cards but has
 * never been linked to that marketplace." Side S counts when all of these hold:
 *
 *   1. S is not paused;
 *   2. the set resolves on S at set level: its chain carries the ids S needs
 *      (BSC: sport, year and the set, the set's id sitting on the set row or, as
 *      the NEO-189 split has it, on the Base; SportLots: sport and year);
 *   3. some part (the Base, an insert or a parallel) holds cards and none of its cards
 *      holds a ref on S.
 *
 * "Never linked" reads the cards, not the row's slots: a sync may give a row a slot (the
 * Base's `variant` tag) while its cards still hold no ref. A card's `src` names a slot on its
 * own parent row, so the Base, when its row has no slot at all on S, cannot hold a card with a
 * ref on S, and S counts without reading a card. NEO-828 (Jason, 2026-12-14, "Skip unlinkable
 * parts"): any other part with no id of its own on S can't be linked on S (Fetch never gives it a
 * ref, e.g. a checklist-only insert), so it is left out of S's decision, neither counted nor
 * probed; its cards are built from the checklist. For a part that does hold a slot on S the
 * injected `probe` reads its cards (the `by_selector_option` index) and stops at the first card
 * holding a ref on S: that part is linked, and the next is probed. Reaching the end of a part's
 * cards means it was never linked and S counts. The Base is probed first. Every probe draws on one budget of
 * `LINK_PROBE_CARD_BUDGET` card reads; when it runs out S counts (a false door costs a link run
 * that writes nothing new, a false "no door" would strand cards) and a warning is logged.
 *
 * Env-free (no `_generated/server`, no `process.env`): the pause and the probe are arguments, so
 * the client may import this module. The one predicate behind `setUp.eligibility`, `ensureRun`
 * and the entry tab.
 */

import { slotEntries, type PlatformSide } from "../platformSlots";
import { resolvableSides, type ResolvableRow } from "../marketplaceResolvability";
import {
  missingBscChecklistScope,
  resolveBscFacetFilters,
  type FacetBearingRow,
} from "../bscFacets";

type ChainRow = ResolvableRow & FacetBearingRow;

/** One card-bearing level of the set: its ancestor chain (root first, the leaf last) and whether it holds cards. */
export type LinkableLeaf<Id extends string = string> = {
  /** The leaf row's id: what the probe reads its cards by. */
  id: Id;
  chain: readonly ChainRow[];
  hasCards: boolean;
  /** The set's Base. It is passed whether or not it holds cards: the BSC set-level check reads its chain. */
  isBase?: boolean;
};

/** What one probe of a leaf's cards found. */
export type LinkProbeResult = {
  /** The asked sides on which a card of the leaf holds a ref. */
  linked: readonly PlatformSide[];
  /** Cards read. */
  read: number;
  /** True when every asked side not in `linked` was scanned to the end of the leaf's cards. */
  complete: boolean;
};

/**
 * Reads a leaf's cards until each asked side has met a card holding a ref, or the end, or `limit`
 * cards. `sides` is never empty.
 */
export type LinkProbe<Id extends string = string> = (
  leafId: Id,
  sides: readonly PlatformSide[],
  limit: number,
) => Promise<LinkProbeResult>;

/** Card reads one `linkableSides` call may spend probing; past it every undecided side counts. */
export const LINK_PROBE_CARD_BUDGET = 1000;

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
export async function linkableSides<Id extends string>(
  setChain: readonly ChainRow[],
  leaves: readonly LinkableLeaf<Id>[],
  paused: ReadonlySet<PlatformSide>,
  probe: LinkProbe<Id>,
  budget: number = LINK_PROBE_CARD_BUDGET,
): Promise<PlatformSide[]> {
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

  const counts = new Set<PlatformSide>();
  let undecided = SIDES.filter((side) => !paused.has(side) && resolvesAtSetLevel[side]);

  // The Base whose own row has no slot on S holds no card with a ref on S: it counts unread.
  const hasSlot = (leaf: LinkableLeaf<Id>, side: PlatformSide): boolean =>
    slotEntries(leaf.chain[leaf.chain.length - 1], side).length > 0;
  for (const side of undecided) {
    if (withCards.some((leaf) => leaf.isBase && !hasSlot(leaf, side))) counts.add(side);
  }
  undecided = undecided.filter((side) => !counts.has(side));

  // Otherwise read the part's cards, the Base first. A non-Base part with no id of its own on S
  // can't be linked on S (Fetch never gives it a ref), so it is left out of S's decision: neither
  // counted nor probed for S. Its cards are built from the checklist.
  const probed = [...withCards.filter((leaf) => leaf.isBase), ...withCards.filter((leaf) => !leaf.isBase)];
  let remaining = budget;
  let ranOut = false;
  for (const leaf of probed) {
    if (undecided.length === 0) break;
    const asked = undecided.filter((side) => leaf.isBase || hasSlot(leaf, side));
    if (asked.length === 0) continue;
    if (remaining <= 0) {
      // Budget spent: stop probing but keep walking the leaves, so every later part's own asked
      // sides still count (main counted every undecided side here).
      for (const side of asked) counts.add(side);
      ranOut = true;
      undecided = undecided.filter((side) => !counts.has(side));
      continue;
    }
    const found = await probe(leaf.id, asked, remaining);
    remaining -= found.read;
    for (const side of asked) {
      if (found.linked.includes(side)) continue;
      counts.add(side);
      if (!found.complete) ranOut = true;
    }
    undecided = undecided.filter((side) => !counts.has(side));
  }
  if (ranOut) {
    console.warn(
      `[setUp] linkableSides: the ${budget}-card probe budget ran out; the unread sides count as linkable.`,
    );
  }
  return SIDES.filter((side) => counts.has(side));
}
