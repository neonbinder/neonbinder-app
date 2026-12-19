/**
 * NEO-772 (C3) — what a team's classification and NB link decide, pure (D8
 * step 4 and its team rule; P5).
 *
 *  - FBS and FCS (Jason: every roster player since 2004, FBS and FCS): a
 *    person nobody holds is created. Coaches follow the same scope (D19).
 *  - Any other classification (`ii`, `ii/iii`, `iii`): creates no one, but
 *    still adds a stint to a player NB already holds, when NB links the team.
 *  - A team with no NB link: an FBS or FCS school waits (P5: it is listed as
 *    waiting, with no `teamName` question, because a question must target an
 *    NB team and there is none); a school of another classification is only
 *    counted.
 *
 * Pure and env-free.
 */
import type { CfbdClassification } from "./types";

/** The classifications whose people NB creates (D8 step 4). Exact words, as the API writes them. */
export const CREATING_CLASSIFICATIONS: ReadonlyArray<string> = ["fbs", "fcs"];

/** True when a person nobody holds is created for this classification (FBS or FCS). */
export function createsPeople(classification: CfbdClassification | undefined): boolean {
  return classification !== undefined && CREATING_CLASSIFICATIONS.includes(classification);
}

/**
 * What the pass does with a team's rows:
 *  - `full`: linked, FBS or FCS (adopt, extend, create);
 *  - `extendOnly`: linked, another classification (adopt or extend a player NB
 *    already holds; never create);
 *  - `waiting`: unlinked FBS or FCS (rows wait; reported as waiting);
 *  - `skipped`: unlinked, another classification (counted only).
 */
export type CollegeTeamRoute = "full" | "extendOnly" | "waiting" | "skipped";

export function routeCollegeTeam(
  classification: CfbdClassification | undefined,
  linked: boolean,
): CollegeTeamRoute {
  return routeTeam(createsPeople(classification), linked);
}

/** The same rule for a caller that already knows whether the team creates people (NEO-835). */
export function routeTeam(creates: boolean, linked: boolean): CollegeTeamRoute {
  if (linked) return creates ? "full" : "extendOnly";
  return creates ? "waiting" : "skipped";
}
