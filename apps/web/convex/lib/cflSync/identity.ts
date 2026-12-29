/**
 * NEO-1033 - cfl.ca roster identity, pure: which incoming people the night may
 * link to an existing NB player and which go to an operator as a
 * `playerIdentity` question. It CALLS the football night's rule, which calls
 * production's (`lib/mlbSync/identity.ts`); nothing here is a matcher.
 *
 * `planCflPlayerLinks` is `planNflPlayerLinks` over the loader's preview: a row
 * the loader found by the `cflPlayerId` slot is "already linked by id". The
 * questions themselves are `nflIdentityDrafts`, which the shared roster path
 * (`applyRosterRows`) stamps with the source it is given.
 *
 * Pure and env-free.
 */
import { NFL_ROSTER_SLOT, planNflPlayerLinks, type LinkPlan, type RosterLinkResult } from "../footballSync/identity";
import type { PlayerSourceSlot } from "../sourceSlots";

export type { LinkPlan, RosterLinkResult };

/** The slot a cfl.ca player's own id lives in (`playerSourceIds`). */
export const CFL_ROSTER_SLOT = "cflPlayerId" satisfies PlayerSourceSlot;

export function planCflPlayerLinks(
  results: ReadonlyArray<RosterLinkResult>,
  nightShared: ReadonlySet<string> = new Set(),
): LinkPlan {
  const asFootball = results.map((r) => (r.matchedBy === CFL_ROSTER_SLOT ? { ...r, matchedBy: NFL_ROSTER_SLOT } : r));
  return planNflPlayerLinks(asFootball, nightShared);
}
