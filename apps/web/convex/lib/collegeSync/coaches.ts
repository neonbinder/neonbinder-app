/**
 * NEO-772 (C3) — college head coaches, pure (D17, D19; P8).
 *
 * `/coaches?year=S` rows reach here as `CollegeCoachEntry` (`rows.ts`:
 * `games > 0` only, one per coach and team). Identity is production's
 * `decideCoachIdentity` (`lib/footballSync/coaches.ts` 124-168), called, not
 * copied:
 *  1. the `cfbdCoachId` slot holds the coach's id text: that one NB person; a
 *     second holder of one value is a `playerIdentity` question
 *     (`idHeldTwice`);
 *  2. otherwise NB football people whose name or alias equals his name: ANY
 *     candidate is a `playerIdentity` question listing them (plus "a new
 *     person"), never an automatic link (`/coaches` has no birth date);
 *  3. no candidate: create (the caller creates only on an FBS or FCS team,
 *     `classification.ts`).
 * That function is NFL-shaped: its entry keys on the coach's name and carries
 * first/last played weeks, which a CFBD season row does not have, so the call
 * below hands it the name as the key and a placeholder week pair, and the
 * question it builds is then restamped: the `cfbdCoachId` key, `syncSource:
 * "cfbd"`, and no weeks (a CFBD coach question shows team and season only,
 * P13).
 *
 * The stint is production's `classifyStint` with the manager role
 * (`planCoachStint`, coaches.ts 170-176): a manager stint extends only from a
 * manager stint, and nothing closes a coach stint.
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import {
  decideCoachIdentity,
  planCoachStint,
  type CoachIdentityFacts,
} from "../footballSync/coaches";
import type { IdentityDraft } from "../footballSync/identity";
import { CFBD_SOURCE } from "./identity";
import type { CollegeCoachEntry } from "./rows";

export { planCoachStint as planCollegeCoachStint };
export type { CoachIdentityFacts as CollegeCoachIdentityFacts };

/** The slot a coach's id lives in. */
export const COLLEGE_COACH_SLOT = "cfbdCoachId" as const;

export type CollegeCoachIdentity =
  | { kind: "linked"; playerId: Id<"players"> }
  | { kind: "ask"; draft: IdentityDraft }
  | { kind: "create" };

/**
 * Who a college coach is. `facts.slotHolders` are the live players holding
 * `cfbdCoachId` = `entry.coachKey` (two is enough for a verdict);
 * `nameCandidates` are NB football people whose name or alias equals
 * `entry.name`; `holdsOtherCoachKey` are those already holding a different
 * `cfbdCoachId`. `rosterTeamId` is the NB team the row resolved to.
 */
export function decideCollegeCoachIdentity(
  entry: CollegeCoachEntry,
  facts: CoachIdentityFacts,
  season: number,
  rosterTeamId?: Id<"teams">,
): CollegeCoachIdentity {
  const decided = decideCoachIdentity(
    {
      coach: entry.name,
      team: String(entry.cfbdTeamId),
      season,
      firstWeek: 1,
      lastWeek: 1,
      games: entry.games,
    },
    facts,
    rosterTeamId,
  );
  if (decided.kind !== "ask") return decided;
  const { weeks: _weeks, sourceId: _sourceId, ...rest } = decided.draft;
  return {
    kind: "ask",
    draft: {
      ...rest,
      syncSource: CFBD_SOURCE,
      sourceId: { slot: COLLEGE_COACH_SLOT, value: entry.coachKey },
    },
  };
}
