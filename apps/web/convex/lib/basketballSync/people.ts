/**
 * NEO-834 (A4) - basketball people rules, pure (football D6 over a league's
 * file): for a roster person NB already holds by his league's athlete id, the
 * birth date to fill or question and the name to question. Nobody is created
 * here. Calls football's `planNflPerson` (production's `planBirthDate` and
 * `planName`) and re-stamps its drafts with the league's own source, so the
 * review panel and the upsert key tell a hoopR row from a wehoop one.
 *
 * Pure and env-free.
 */
import type { SyncSource } from "../sourceSlots";
import { planNflPerson, type LivePlayer, type PersonPlan } from "../footballSync/people";

export function planBasketballPerson(
  syncSource: SyncSource,
): (live: LivePlayer, row: { fullName: string; birthDate?: string }, season: number) => PersonPlan {
  return (live, row, season) => {
    const plan = planNflPerson(live, row, season);
    return {
      birth: plan.birth.kind === "suggest" ? { kind: "suggest", draft: { ...plan.birth.draft, syncSource } } : plan.birth,
      name: plan.name ? { ...plan.name, syncSource } : null,
    };
  };
}
