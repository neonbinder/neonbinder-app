/**
 * NEO-772 (C3) — college player identity, pure (D8): which incoming CFBD
 * people the night may link to an existing NB player, and which go to an
 * operator as a `playerIdentity` question.
 *
 * The steps, in order (D8): (1) the `cfbdAthleteId` slot; (2) the id bridge
 * (CFBD's athlete id is ESPN's, so it may equal an NB player's
 * `espnAthleteId`), which adopts only when the names agree; (3) name or alias
 * with the NEO-701 fit in the college world, which lives in the loader
 * (`bulkLoad.ts` `collegeStintsFitCareer`; the row asks for it with
 * `sourceTeamIds` and `candidateDrop: "cfbd"`, see `collegeLoaderRow`); (4) no
 * candidate: create, FBS and FCS only (`classification.ts`).
 *
 * This file holds the two pure halves around the loader:
 *  - `planCollegePlayerLinks` is `planNflPlayerLinks`
 *    (`lib/footballSync/identity.ts` 45-53) over the football loader's preview
 *    rows: a row the loader found by the `cfbdAthleteId` slot is "already
 *    linked by id", and a `held` row with exactly one candidate becomes an
 *    adopt (CFBD has no birth year, so a lone fitting candidate is `held`
 *    with birthYearCheck "incoming-undated"; the NFL does the same with a
 *    missing birth date). Several candidates stay ambiguous: a question.
 *  - `collegeIdentityDrafts` is `nflIdentityDrafts` (identity.ts 71-103), its
 *    drafts stamped `syncSource: "cfbd"` instead of "nflverse".
 *  - `decideCollegeBridge` is step 2, the port of the bridge in
 *    `footballSyncWrites.applyRoster` (346-376): one NB holder of the id in
 *    `espnAthleteId`, adopted when `namesAgree` and he is in football, else a
 *    `playerIdentity` question (the F5 shape: holder outside football is
 *    `holderOutsideSport`, keyed by the id he holds; a name that disagrees is
 *    `nameTie`).
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import { normalizePlayerName } from "../../players";
import type { PlayerSourceSlot, SyncSource } from "../sourceSlots";
import { planPlayerLinks } from "../mlbSync/identity";
import {
  nflIdentityDrafts,
  type HolderBirthDateDraft,
  type IdentityDraft,
  type IdentityFacts,
  type LinkPlan,
  type NflIncomingPerson,
  type RosterLinkResult,
} from "../footballSync/identity";

export type { HolderBirthDateDraft, IdentityDraft, IdentityFacts, LinkPlan, RosterLinkResult };

export const CFBD_SOURCE: SyncSource = "cfbd";

/** The slot a college roster person's own id lives in: `matchedBy` on a loader row found by it. */
export const COLLEGE_ROSTER_SLOT = "cfbdAthleteId" satisfies PlayerSourceSlot;

/**
 * `planPlayerLinks` over the college loader's preview rows, as
 * `planNflPlayerLinks` runs it: a row the loader found by the `cfbdAthleteId`
 * slot is translated to the "already linked by id" marker `planPlayerLinks`
 * reads (`matchedBy === "mlbamId"`, mlbSync/identity.ts 79); every other
 * `matchedBy` passes through untouched.
 */
export function planCollegePlayerLinks(
  results: ReadonlyArray<RosterLinkResult>,
  nightShared: ReadonlySet<string> = new Set(),
  standingShared: ReadonlySet<string> = new Set(),
): LinkPlan {
  const asMlb = results.map((r) =>
    r.matchedBy === COLLEGE_ROSTER_SLOT ? { ...r, matchedBy: "mlbamId" } : r,
  );
  return planPlayerLinks(asMlb, nightShared, standingShared);
}

/** What a draft needs of an incoming college person: `sourceId` is `{ slot: "cfbdAthleteId", value: cfbdId }`. */
export type CollegeIncomingPerson = Omit<NflIncomingPerson, "weeks">;

/** `nflIdentityDrafts`, each draft stamped `syncSource: "cfbd"`. */
export function collegeIdentityDrafts(
  plan: LinkPlan,
  incomingByKey: ReadonlyMap<string, CollegeIncomingPerson>,
  season: number,
  facts: IdentityFacts = {},
): Array<IdentityDraft | HolderBirthDateDraft> {
  return nflIdentityDrafts(plan, incomingByKey, season, facts).map((d) => ({
    ...d,
    syncSource: CFBD_SOURCE,
  }));
}

/**
 * Normalised-name agreement, as `suggestionStillHolds`' `nameDiffers` reads it:
 * the name or an alias. Port of `footballSyncWrites.namesAgree` (122-137).
 */
export function namesAgree(
  incoming: string,
  player: { nameNormalized: string; aliases?: ReadonlyArray<string> },
): boolean {
  let key: string;
  try {
    key = normalizePlayerName(incoming);
  } catch {
    return false;
  }
  if (key === player.nameNormalized) return true;
  return (player.aliases ?? []).some((a) => {
    try {
      return normalizePlayerName(a) === key;
    } catch {
      return false;
    }
  });
}

/** An NB player holding `espnAthleteId` = the CFBD id, as the bridge reads him. */
export type CollegeBridgeHolder = {
  id: Id<"players">;
  nameNormalized: string;
  aliases?: ReadonlyArray<string>;
  /** The writer's `!playerBelongsToSport(ctx, holder, sportId)`: never decided from a text. */
  outsideFootball: boolean;
};

export type CollegeBridgeDecision =
  | { kind: "none" }
  | { kind: "adopt"; playerId: Id<"players"> }
  | { kind: "ask"; draft: IdentityDraft };

/**
 * D8 step 2. The caller runs it only for a person no `cfbdAthleteId` slot
 * holds (`footballSyncWrites` 351: `holderIds.length === 0`) and passes every
 * NB player holding the id in `espnAthleteId` (two is as many as the rule
 * reads). Exactly one holder is the bridge; no holder, or two, is `none` (the
 * NFL pass treats a doubly-held id the same way, and raises its own question).
 */
export function decideCollegeBridge(args: {
  row: { cfbdId: string; name: string };
  holders: ReadonlyArray<CollegeBridgeHolder>;
  season: number;
  teamId: Id<"teams">;
}): CollegeBridgeDecision {
  const { row, holders, season, teamId } = args;
  if (holders.length !== 1) return { kind: "none" };
  const other = holders[0];
  if (!other.outsideFootball && namesAgree(row.name, other)) {
    return { kind: "adopt", playerId: other.id };
  }
  return {
    kind: "ask",
    draft: {
      kind: "playerIdentity",
      targetId: other.id,
      season,
      syncSource: CFBD_SOURCE,
      reason: other.outsideFootball ? "holderOutsideSport" : "nameTie",
      sourceId: other.outsideFootball
        ? { slot: "espnAthleteId", value: row.cfbdId }
        : { slot: COLLEGE_ROSTER_SLOT, value: row.cfbdId },
      mlbName: row.name,
      otherPlayerIds: [],
      rosterTeamId: teamId,
    },
  };
}
