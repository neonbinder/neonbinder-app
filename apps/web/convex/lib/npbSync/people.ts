/**
 * NEO-827 — the people rules for a roster person NB already holds by
 * `npbPlayerId`, pure: the birth date to fill or question and the name to
 * question. Nobody is created here. Production's `planBirthDate` and
 * `planName` (`lib/mlbSync/people.ts`) run unchanged; this file only stamps
 * the drafts `syncSource: "npb"` (as `lib/footballSync/people.ts` does for
 * nflverse).
 */
import { planBirthDate, planName, type LivePlayer, type PersonPlan } from "../mlbSync/people";
import { NPB_SOURCE } from "./identity";

export type { LivePlayer, PersonPlan };

export function planNpbPerson(
  live: LivePlayer,
  row: { name: string; birthDate?: string },
  season: number,
): PersonPlan {
  const birth = planBirthDate(live, row.birthDate, season);
  const name = planName(live, row.name, season);
  return {
    birth:
      birth.kind === "suggest"
        ? { kind: "suggest", draft: { ...birth.draft, syncSource: NPB_SOURCE } }
        : birth,
    name: name ? { ...name, syncSource: NPB_SOURCE } : null,
  };
}
