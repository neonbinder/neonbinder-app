/**
 * NEO-907 (H2) - hockey roster and coach identity, pure.
 *
 *  - `planHockeyPlayerLinks` is basketball's translation of the loader's
 *    "found by his own id" row, over the NHL player slot: it calls football's
 *    `planNflPlayerLinks` (itself production's `planPlayerLinks`), so the link
 *    rule stays MLB's exactly.
 *  - `decideNhlCoachBridge` is D4. An NHL coach record carries his NHL PLAYER
 *    id when he also played. When NB holds that id and the names agree, the
 *    coach is that player. A name that disagrees, or two holders of the id, is
 *    an operator question, never a pick. It is the port of the college night's
 *    `decideCollegeBridge` (the id bridge of `applyRosterRows`) over a coach:
 *    the question is raised on the id he holds and keyed by the coach's own id.
 *    A holder outside hockey is asked about whatever his name says
 *    (`holderOutsideSport`, keyed by the player id he holds), exactly as the
 *    college bridge and `applyRosterRows`' bridge ask about theirs.
 *
 * The question's slot and source come in as the caller's `CoachIdentitySource`
 * (`NHL_COACH_SLOT` and the `nhl` sync source).
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import { isBirthDate } from "../birthDate";
import { capIdentityCandidates } from "../mlbSyncSuggestion";
import { namesAgree } from "../sourceRosterWrites";
import {
  NFL_ROSTER_SLOT,
  planNflPlayerLinks,
  type IdentityDraft,
  type LinkPlan,
  type RosterLinkResult,
} from "../footballSync/identity";
import type { CoachIdentitySource } from "../footballSync/coaches";
import type { PlayerSourceSlot } from "../sourceSlots";

export type { IdentityDraft, LinkPlan, RosterLinkResult };

/** The slot an NHL player's own id lives in (`playerSourceIds`). */
export const NHL_PLAYER_SLOT = "nhlPlayerId" satisfies PlayerSourceSlot;
/** The slot an NHL head coach's own id lives in (`playerSourceIds`). */
export const NHL_COACH_SLOT = "nhlCoachId" satisfies PlayerSourceSlot;

/**
 * `planNflPlayerLinks` over the hockey loader's preview: a row the loader found
 * by `slot` is "already linked by id"; every other `matchedBy` passes through.
 */
export function planHockeyPlayerLinks(
  slot: string,
  results: ReadonlyArray<RosterLinkResult>,
  nightShared: ReadonlySet<string> = new Set(),
): LinkPlan {
  const asFootball = results.map((r) => (r.matchedBy === slot ? { ...r, matchedBy: NFL_ROSTER_SLOT } : r));
  return planNflPlayerLinks(asFootball, nightShared);
}

/** An NB player holding the coach's NHL player id, as the bridge reads him. */
export type CoachBridgeHolder = {
  id: Id<"players">;
  nameNormalized: string;
  aliases?: ReadonlyArray<string>;
  /**
   * The writer's `!playerBelongsToSport(ctx, holder, sportId)`, never decided
   * from a text (the college bridge's `outsideFootball`). Absent: in the sport.
   */
  outsideSport?: boolean;
};

export type CoachBridgeDecision =
  | { kind: "none" }
  | { kind: "adopt"; playerId: Id<"players"> }
  | { kind: "ask"; draft: IdentityDraft };

/**
 * D4. `holders` is every NB player holding the coach's `nhlPlayerId` in the
 * NHL player slot (two is as many as the rule reads). The caller runs it for a
 * coach no NB player holds by `nhlCoachId`.
 *  - no player id on the record, or nobody holds it: `none` (the ordinary coach
 *    identity rules, by his coach id and then by name, run as for any coach);
 *  - one holder in the sport whose name or alias agrees (`namesAgree`, the
 *    shared matcher): `adopt` him;
 *  - one holder outside the sport, whatever his name: a `holderOutsideSport`
 *    question on him, keyed by the player id he holds (never adopted: the
 *    loader would refuse a player outside its sport);
 *  - one holder whose name disagrees: a `nameTie` question on him;
 *  - two or more holders: a `nameTie` question on the lowest id, the rest listed
 *    (capped), never the first.
 * The question is a manager question (`source: "manager"`), keyed by the coach's
 * own id in `source.slot` so approving it links that id, except the outside-sport
 * one, which is keyed by the player id he holds.
 */
export function decideNhlCoachBridge(args: {
  coach: { nhlCoachId: string; nhlPlayerId: string | null; fullName: string; birthDate?: string | null };
  holders: ReadonlyArray<CoachBridgeHolder>;
  season: number;
  teamId: Id<"teams">;
  source: CoachIdentitySource;
}): CoachBridgeDecision {
  const { coach, holders, season, teamId, source } = args;
  if (coach.nhlPlayerId === null || holders.length === 0) return { kind: "none" };
  if (holders.length === 1 && holders[0].outsideSport !== true && namesAgree(coach.fullName, holders[0])) {
    return { kind: "adopt", playerId: holders[0].id };
  }
  const birth =
    coach.birthDate != null && isBirthDate(coach.birthDate) ? { mlbBirthDate: coach.birthDate } : {};
  if (holders.length === 1 && holders[0].outsideSport === true) {
    return {
      kind: "ask",
      draft: {
        kind: "playerIdentity",
        targetId: holders[0].id,
        season,
        syncSource: source.syncSource,
        reason: "holderOutsideSport",
        sourceId: { slot: NHL_PLAYER_SLOT, value: coach.nhlPlayerId },
        mlbName: coach.fullName,
        ...birth,
        otherPlayerIds: [],
        rosterTeamId: teamId,
        source: "manager",
      },
    };
  }
  const sorted = holders.map((h) => h.id).sort((a, b) => String(a).localeCompare(String(b)));
  return {
    kind: "ask",
    draft: {
      kind: "playerIdentity",
      targetId: sorted[0],
      season,
      syncSource: source.syncSource,
      reason: "nameTie",
      sourceId: { slot: source.slot, value: coach.nhlCoachId },
      mlbName: coach.fullName,
      ...birth,
      otherPlayerIds: capIdentityCandidates(sorted.slice(1)),
      rosterTeamId: teamId,
      source: "manager",
    },
  };
}
