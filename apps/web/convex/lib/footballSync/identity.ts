/**
 * NEO-771 (S4) — football roster and coach identity, pure (D5, D18): which
 * incoming nflverse people the night may link to an existing NB player, and
 * which go to an operator as a `playerIdentity` question.
 *
 * Both functions CALL production's (`lib/mlbSync/identity.ts`), never copy
 * them, so the rules stay MLB's exactly:
 *  - `planNflPlayerLinks` is `planPlayerLinks` (59-117). The one MLB-specific
 *    read there is "the loader found him by his own id"
 *    (`matchedBy === "mlbamId"`, line 79); the football loader reports that as
 *    `matchedBy: "gsisId"` (the slot), which is translated before the call.
 *  - `nflIdentityDrafts` is `identityDrafts` (181-241). MLB's draft carries
 *    the person's key in `mlbamId`; a football row carries it in `sourceId`
 *    (`{ slot, value }`) with `syncSource: "nflverse"` instead
 *    (`isStorableSuggestion`: exactly one key). The MLB call is given a
 *    placeholder `mlbamId` per person (it only copies that onto the draft and
 *    decides nothing with it), which traces each draft back to its person and
 *    is then dropped.
 *
 * Pure and env-free.
 */
import type { PlayerSourceSlot, SyncSource } from "../sourceSlots";
import {
  identityDrafts,
  planPlayerLinks,
  type HolderBirthDateDraft,
  type IdentityDraft,
  type IdentityFacts,
  type IncomingPerson,
  type LinkPlan,
  type RosterLinkResult,
} from "../mlbSync/identity";
import { NFLVERSE_SOURCE } from "./people";

export type {
  HolderBirthDateDraft,
  IdentityDraft,
  IdentityFacts,
  LinkPlan,
  RosterLinkResult,
} from "../mlbSync/identity";

/** The slot a roster person's own id lives in: `matchedBy` on a loader row found by it. */
export const NFL_ROSTER_SLOT = "gsisId" satisfies PlayerSourceSlot;

/**
 * `planPlayerLinks` over the football loader's preview rows. A row the loader
 * found by the gsis slot is "already linked by id", as an MLB row found by
 * `mlbamId` is; every other `matchedBy` passes through untouched.
 */
export function planNflPlayerLinks(
  results: ReadonlyArray<RosterLinkResult>,
  nightShared: ReadonlySet<string> = new Set(),
  standingShared: ReadonlySet<string> = new Set(),
): LinkPlan {
  const asMlb = results.map((r) =>
    r.matchedBy === NFL_ROSTER_SLOT ? { ...r, matchedBy: "mlbamId" } : r,
  );
  return planPlayerLinks(asMlb, nightShared, standingShared);
}

/** What a draft needs of the incoming person: `IncomingPerson` with the source key in place of `mlbamId`. */
export type NflIncomingPerson = Omit<IncomingPerson, "mlbamId"> & {
  sourceId: { slot: PlayerSourceSlot; value: string };
  /** D18: a coach's first and last played week in the season (coach questions only). */
  weeks?: { first: number; last: number };
};

/**
 * `identityDrafts` for another source's people: the same groups, reasons,
 * anchor and candidate cap, each draft stamped `syncSource` and keyed by
 * `sourceId`. `facts.holders` / `holdsOtherId` are read from the person's slot
 * (`playerSourceIds`) by the writer. `source` is `"nflverse"` unless a caller
 * says otherwise (NEO-772: the college night passes `"cfbd"`, so its drafts are
 * stamped at birth and never restamped). `weeks` is optional on a person: only
 * a draft whose person carries it shows weeks.
 */
export function nflIdentityDrafts(
  plan: LinkPlan,
  incomingByKey: ReadonlyMap<string, NflIncomingPerson>,
  season: number,
  facts: IdentityFacts = {},
  source: SyncSource = NFLVERSE_SOURCE,
): Array<IdentityDraft | HolderBirthDateDraft> {
  // Each person gets a placeholder `mlbamId` (its position, from 1) so a
  // draft can be traced back to its person; the mapping below drops it.
  const asMlb = new Map<string, IncomingPerson>();
  const byPlaceholder = new Map<number, NflIncomingPerson>();
  for (const [key, person] of incomingByKey) {
    const { sourceId: _sourceId, weeks: _weeks, ...rest } = person;
    const placeholder = byPlaceholder.size + 1;
    byPlaceholder.set(placeholder, person);
    asMlb.set(key, { ...rest, mlbamId: placeholder });
  }
  const out: Array<IdentityDraft | HolderBirthDateDraft> = [];
  for (const d of identityDrafts(plan, asMlb, season, facts)) {
    if (d.kind === "playerBirthDate") {
      out.push({ ...d, syncSource: source });
      continue;
    }
    const { mlbamId: placeholder, ...rest } = d;
    const person = placeholder === undefined ? undefined : byPlaceholder.get(placeholder);
    if (!person) continue;
    out.push({
      ...rest,
      syncSource: source,
      sourceId: person.sourceId,
      ...(person.weeks !== undefined ? { weeks: person.weeks } : {}),
    });
  }
  return out;
}
