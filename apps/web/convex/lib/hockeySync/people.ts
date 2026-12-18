/**
 * NEO-907 (H2) - hockey people rules, pure: what the nightly does with a person
 * and with a draftee.
 *
 *  - `planHockeyPerson` is basketball's (football D6 over a source's file): for
 *    a person NB already holds by his NHL player id, the birth date to fill or
 *    question and the name to question. Nobody is created here. It calls
 *    `planBasketballPerson` (production's `planBirthDate` and `planName`),
 *    which stamps the drafts with the source it is given.
 *  - `planDraftees` is D6, the port of MLB's `draftStep` (`mlbSync.ts`): this
 *    calendar year's draft only; each pick becomes an NB player on draft day
 *    with NO stint (his first stint comes from a roster). A pick with no NHL
 *    id yet is skipped (the NHL has none on draft day for some picks, and the
 *    next night reads the list again). Duplicate ids read once; a name the
 *    loader would refuse to bound is held. `careerTeamIds` is an EMPTY list, not
 *    an absent one: it turns the NEO-701 career gate on, so a same-name veteran
 *    with major-league stints goes to the operator instead of being adopted.
 *    Only ids no NB player holds go on (the writer reads that), so a night after
 *    draft day costs the fetch and the id lookups.
 *
 * Pure and env-free.
 */
import type { SyncSource } from "../sourceSlots";
import { planBasketballPerson } from "../basketballSync/people";
import { rosterNameIsUsable } from "../../mlbSyncWrites";
import type { LivePlayer, PersonPlan } from "../footballSync/people";
import type { NhlDraftPick } from "./types";

export type { LivePlayer, PersonPlan };

/** The person rules with the drafts stamped `syncSource` (the NHL's, once the schema holds it). */
export function planHockeyPerson(
  syncSource: SyncSource,
): (live: LivePlayer, row: { fullName: string; birthDate?: string }, season: number) => PersonPlan {
  return planBasketballPerson(syncSource);
}

/** The draft year to read: the current calendar year (UTC). */
export function draftYearToRead(now: Date): number {
  return now.getUTCFullYear();
}

/** One draftee as the loader takes him: no stint, an empty career. */
export type HockeyDraftRow = {
  nhlPlayerId: string;
  fullName: string;
  birthDate?: string;
  /** Always empty: a pick has no NHL career yet (the NEO-701 gate). */
  careerTeamIds: string[];
};

export type DraftPlan = {
  rows: HockeyDraftRow[];
  /** Picks not of `year`. */
  otherYear: number;
  /** Picks of `year` with no NHL id yet. */
  noId: number;
  /** Picks whose name the loader would refuse to bound. */
  held: number;
};

/** The draftees of `year` the night may create, in pick order, and what it left out. */
export function planDraftees(picks: ReadonlyArray<NhlDraftPick>, year: number): DraftPlan {
  let otherYear = 0;
  let noId = 0;
  let held = 0;
  const seen = new Set<string>();
  const rows: HockeyDraftRow[] = [];
  for (const p of picks) {
    if (p.draftYear !== year) {
      otherYear += 1;
      continue;
    }
    if (p.nhlPlayerId === null || p.nhlPlayerId === "") {
      noId += 1;
      continue;
    }
    if (seen.has(p.nhlPlayerId)) continue;
    seen.add(p.nhlPlayerId);
    if (!rosterNameIsUsable(p.fullName)) {
      held += 1;
      continue;
    }
    rows.push({
      nhlPlayerId: p.nhlPlayerId,
      fullName: p.fullName,
      ...(p.birthDate ? { birthDate: p.birthDate } : {}),
      careerTeamIds: [],
    });
  }
  return { rows, otherYear, noId, held };
}
