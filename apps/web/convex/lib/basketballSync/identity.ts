/**
 * NEO-834 (A4) - basketball roster identity, pure: the link rule over the
 * loader's preview, with the league's own athlete slot read as "found by his
 * own id". Calls football's `planNflPlayerLinks` (itself production's
 * `planPlayerLinks`), translating the one slot name at the boundary, so the
 * rules stay MLB's exactly.
 *
 * Pure and env-free.
 */
import type { PlayerSourceSlot } from "../sourceSlots";
import {
  NFL_ROSTER_SLOT,
  planNflPlayerLinks,
  type LinkPlan,
  type RosterLinkResult,
} from "../footballSync/identity";

/**
 * `planNflPlayerLinks` over a basketball loader preview: a row the loader found
 * by `slot` is "already linked by id"; every other `matchedBy` passes through.
 */
export function planBasketballPlayerLinks(
  slot: PlayerSourceSlot,
  results: ReadonlyArray<RosterLinkResult>,
  nightShared: ReadonlySet<string> = new Set(),
): LinkPlan {
  const asFootball = results.map((r) => (r.matchedBy === slot ? { ...r, matchedBy: NFL_ROSTER_SLOT } : r));
  return planNflPlayerLinks(asFootball, nightShared);
}
