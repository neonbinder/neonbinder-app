/**
 * NEO-677 — the people pass's per-person rules, pure (D6, D7). The pass reads
 * `/people/changes`, never creates anyone, and for a person NB already holds by
 * MLB id decides two things:
 *
 *  - birth date: filled when NB has none and the years agree (or NB has no
 *    year, in which case the date brings the year); a disagreement is a
 *    `playerBirthDate` suggestion. A value already on the row is never replaced.
 *    The fill rule is bulkLoad.ts's (the NEO-676 link fields, "gap-fill only",
 *    ~3959-3985), whose body is inline in `loadRosterPlayers` and so is copied
 *    here. KEEP IN STEP with it. NEO-989: the draft is planned as ever, but
 *    `upsertSuggestion` raises none for a player whose birth date is settled
 *    (`lib/settledBirthDate.ts`).
 *  - name: MLB's `fullName` (the use-name) differing from the player's name key,
 *    and from every alias, is a `playerName` suggestion (D6). An alias that
 *    normalizes equal means the name is already known: no suggestion.
 *
 * "Differs" is `suggestionStillHolds`, the same predicate the nightly re-verify
 * sweep uses, so a raised row and its sweep cannot disagree. Names are keyed
 * with `normalizeEntityName`, which `players.normalizePlayerName` aliases
 * (importing that would load the server module `players.ts`).
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import { isBirthDate } from "../birthDate";
import {
  isStorableSuggestion,
  suggestionStillHolds,
  type LivePlayerForSuggestion,
  type MlbSyncSuggestion,
} from "../mlbSyncSuggestion";
import type { MlbPerson } from "./apiTypes";

type DraftOf<K extends MlbSyncSuggestion["kind"]> = Omit<
  Extract<MlbSyncSuggestion, { kind: K }>,
  "updatedAt"
>;
export type PlayerSuggestionDraft = DraftOf<"playerName"> | DraftOf<"playerBirthDate">;

/** What the plan reads of an NB player. */
export type LivePlayer = LivePlayerForSuggestion & { id: Id<"players"> };

export type BirthPlan =
  | { kind: "none" }
  | { kind: "fill"; birthDate: string; birthYear?: number }
  | { kind: "suggest"; draft: DraftOf<"playerBirthDate"> };

export type PersonPlan = {
  birth: BirthPlan;
  name: DraftOf<"playerName"> | null;
};

const yearOf = (isoDate: string): number => Number(isoDate.slice(0, 4));

/** The birth-date half of the people pass for one player. */
export function planBirthDate(live: LivePlayer, mlbBirthDate: string | undefined, season: number): BirthPlan {
  if (mlbBirthDate === undefined || !isBirthDate(mlbBirthDate)) return { kind: "none" };
  const dateYear = yearOf(mlbBirthDate);
  const suggest: BirthPlan = {
    kind: "suggest",
    draft: { kind: "playerBirthDate", targetId: live.id, season, mlbBirthDate },
  };
  if (live.birthDate !== undefined) {
    return live.birthDate === mlbBirthDate ? { kind: "none" } : suggest;
  }
  if (live.birthYear === undefined) {
    return { kind: "fill", birthDate: mlbBirthDate, birthYear: dateYear };
  }
  if (live.birthYear === dateYear) return { kind: "fill", birthDate: mlbBirthDate };
  return suggest;
}

/** The name half: a `playerName` draft when MLB's name is neither the player's name nor an alias. */
export function planName(live: LivePlayer, mlbFullName: string | undefined, season: number): DraftOf<"playerName"> | null {
  const mlbName = mlbFullName?.trim();
  if (!mlbName) return null;
  const draft: DraftOf<"playerName"> = {
    kind: "playerName",
    targetId: live.id,
    season,
    mlbName,
  };
  const row = { ...draft, updatedAt: 0 };
  if (!isStorableSuggestion(row)) return null;
  return suggestionStillHolds(row, live) ? draft : null;
}

/** Both halves for one person against the NB player that holds their MLB id. */
export function planPerson(live: LivePlayer, mlb: MlbPerson, season: number): PersonPlan {
  return {
    birth: planBirthDate(live, mlb.birthDate, season),
    name: planName(live, mlb.fullName, season),
  };
}
