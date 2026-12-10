/**
 * NEO-771 (S4) — the football people rules, pure (D6): for a roster person NB
 * already holds by gsis id, the birth date to fill or question and the name
 * to question. Nobody is created here.
 *
 * Production's `planBirthDate` and `planName` (`lib/mlbSync/people.ts` 54-85)
 * run unchanged over the roster row's `birth_date` and `full_name`; this file
 * only stamps the drafts with their source (`syncSource: "nflverse"`), so the
 * review panel and the upsert key tell them from an MLB row.
 *
 * Pure and env-free.
 */
import type { SyncSource } from "../sourceSlots";
import {
  planBirthDate,
  planName,
  type BirthPlan,
  type LivePlayer,
  type PersonPlan,
} from "../mlbSync/people";
import type { NflverseRosterRow } from "./apiTypes";

export type { BirthPlan, LivePlayer, PersonPlan } from "../mlbSync/people";

export const NFLVERSE_SOURCE: SyncSource = "nflverse";

/** Both halves (birth date, name) for one roster row against the NB player holding its gsis id. */
export function planNflPerson(
  live: LivePlayer,
  row: Pick<NflverseRosterRow, "fullName" | "birthDate">,
  season: number,
): PersonPlan {
  const birth: BirthPlan = planBirthDate(live, row.birthDate, season);
  const name = planName(live, row.fullName, season);
  return {
    birth:
      birth.kind === "suggest"
        ? { kind: "suggest", draft: { ...birth.draft, syncSource: NFLVERSE_SOURCE } }
        : birth,
    name: name ? { ...name, syncSource: NFLVERSE_SOURCE } : null,
  };
}
