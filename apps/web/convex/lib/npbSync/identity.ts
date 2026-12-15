/**
 * NEO-827 — npb.jp roster identity, pure: which incoming people the night may
 * link to an existing NB player and which go to an operator as a
 * `playerIdentity` question. Both functions CALL the football night's, which
 * call production's (`lib/mlbSync/identity.ts`); nothing here is a matcher.
 *
 *  - `planNpbPlayerLinks` is `planPlayerLinks` over the loader's preview: a row
 *    the loader found by the `npbPlayerId` slot is "already linked by id", as an
 *    MLB row found by `mlbamId` is.
 *  - `npbIdentityDrafts` is `identityDrafts` for another source's people, its
 *    drafts stamped `syncSource: "npb"` and keyed by `sourceId`.
 */
import { planPlayerLinks } from "../mlbSync/identity";
import { nflIdentityDrafts, type NflIncomingPerson } from "../footballSync/identity";
import type { PlayerSourceSlot, SyncSource } from "../sourceSlots";
import type { IdentityFacts, LinkPlan, RosterLinkResult } from "../mlbSync/identity";

export type { IdentityFacts, LinkPlan, RosterLinkResult };

export const NPB_SOURCE: SyncSource = "npb";

/** The slot a roster person's own id lives in: `matchedBy` on a loader row found by it. */
export const NPB_ROSTER_SLOT = "npbPlayerId" satisfies PlayerSourceSlot;

export function planNpbPlayerLinks(
  results: ReadonlyArray<RosterLinkResult>,
  nightShared: ReadonlySet<string> = new Set(),
): LinkPlan {
  const asMlb = results.map((r) => (r.matchedBy === NPB_ROSTER_SLOT ? { ...r, matchedBy: "mlbamId" } : r));
  return planPlayerLinks(asMlb, nightShared, new Set());
}

export type NpbIncomingPerson = NflIncomingPerson;

export function npbIdentityDrafts(
  plan: LinkPlan,
  incomingByKey: ReadonlyMap<string, NpbIncomingPerson>,
  season: number,
  facts: IdentityFacts = {},
) {
  return nflIdentityDrafts(plan, incomingByKey, season, facts, NPB_SOURCE);
}
