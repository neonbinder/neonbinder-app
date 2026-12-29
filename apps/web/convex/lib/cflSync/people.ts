/**
 * NEO-1033 - the people rules for a roster person NB already holds by
 * `cflPlayerId`, pure: the birth date to fill or question and the name to
 * question. Nobody is created here. It calls `planBasketballPerson`
 * (production's `planBirthDate` and `planName`), which stamps the drafts with
 * the source it is given, as the NHL night does.
 *
 * Pure and env-free.
 */
import { planBasketballPerson } from "../basketballSync/people";
import type { LivePlayer, PersonPlan } from "../footballSync/people";

export type { LivePlayer, PersonPlan };

export const planCflPerson: (
  live: LivePlayer,
  row: { fullName: string; birthDate?: string },
  season: number,
) => PersonPlan = planBasketballPerson("cfl");
