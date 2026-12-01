/**
 * NEO-678 — which rows of a team's coach roster are its managers, pure.
 *
 * MLB lists every staff member of a season on the coach roster, each with a
 * job code. A manager is `MNGR`; an interim manager (a mid-season replacement,
 * 2025: the Rockies' and Nationals' second men) is a separate code, `NTRM`, and
 * gets a manager stint the same as a manager (Jason, 2026-12-01). Every other
 * code is a coach and is skipped, `ASSM` (Associate Manager, a coach title)
 * included.
 */
import type { MlbCoachEntry } from "./apiTypes";

/** The one place the manager job codes live. */
export const MANAGER_JOB_CODES: readonly string[] = ["MNGR", "NTRM"];

/**
 * The managers on one team's coach roster for one season: rows whose job code is
 * in `MANAGER_JOB_CODES`, one per person id (a row can repeat for one person),
 * in roster order, the first row of a person kept.
 */
export function pickManagers(coaches: ReadonlyArray<MlbCoachEntry>): MlbCoachEntry[] {
  const seen = new Set<number>();
  const managers: MlbCoachEntry[] = [];
  for (const coach of coaches) {
    if (!MANAGER_JOB_CODES.includes(coach.jobId) || seen.has(coach.personId)) continue;
    seen.add(coach.personId);
    managers.push(coach);
  }
  return managers;
}
