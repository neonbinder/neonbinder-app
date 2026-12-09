/**
 * NEO-771 (S4) — the football sync's team step, pure: which NB team row an
 * nflverse team code means in a season (D7). The code is read from the
 * `nflverseTeam` slot (`teams.externalIds.nflverseTeam`, D2), which is not
 * unique: one code spans a franchise's era rows, the same as `mlbamId` on
 * teams, so the season picks among them.
 *
 * Ported from `lib/mlbSync/teams.ts` `detectTeam` (lines 471-531):
 *  - no NB row holds the code -> `unknown`. MLB creates a team here (`new`);
 *    football does not: the coordinator's ruling (NEO-771 schema design,
 *    "Coordinator rulings" 1(b)) raises no question, the night lists the code
 *    in its run detail, and the code's roster and coaches WAIT until the
 *    operator links it with the link script (D7, BC3);
 *  - exactly one row's era covers the season -> `present`;
 *  - otherwise -> `ambiguous`: nothing written, the code's rows wait.
 * The era pick is production's stint-year rule, `pickTeamForYear` without
 * `allowPastEra` (`lib/teams/team-era.ts` 247-263, the same `eraCoversYear`
 * filter `detectTeam` applies at line 495). The roster and games files carry
 * no team name, so `detectTeam`'s name steps (a rename question, R1b's
 * re-opened era, R1a's league tie-break) have nothing to read and are not
 * ported.
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import { pickTeamForYear, type TeamEra } from "../../../lib/teams/team-era";

/** An NB team row holding an nflverse code (one per era), as detection reads it. */
export type NflTeamEra = { id: Id<"teams">; yearsActive?: TeamEra };

export type NflTeamDetection =
  | { state: "present"; code: string; eraId: Id<"teams">; rosterWaits: false }
  /** No NB row holds the code (a relocation, or never linked): listed in the run detail, rows wait. */
  | { state: "unknown"; code: string; rosterWaits: true }
  /** Several rows hold the code and the season does not pick one, or none covers it. */
  | { state: "ambiguous"; code: string; eraIds: Id<"teams">[]; rosterWaits: true };

/** What the night does with one nflverse team code in `season`, given the NB rows holding it. */
export function detectNflTeam(
  code: string,
  season: number,
  eras: ReadonlyArray<NflTeamEra>,
): NflTeamDetection {
  if (eras.length === 0) return { state: "unknown", code, rosterWaits: true };
  const pick = pickTeamForYear(eras, season);
  if (pick) return { state: "present", code, eraId: pick.row.id, rosterWaits: false };
  return { state: "ambiguous", code, eraIds: eras.map((e) => e.id), rosterWaits: true };
}

/**
 * Every code a file names, each detected once, plus the codes no NB row holds
 * (sorted, for the run detail). `erasByCode` is what the writer read from the
 * `nflverseTeam` index; a code missing from it reads as held by nobody.
 */
export function detectNflTeams(
  codes: Iterable<string>,
  season: number,
  erasByCode: ReadonlyMap<string, ReadonlyArray<NflTeamEra>>,
): { byCode: Map<string, NflTeamDetection>; unknown: string[] } {
  const byCode = new Map<string, NflTeamDetection>();
  for (const code of codes) {
    if (byCode.has(code)) continue;
    byCode.set(code, detectNflTeam(code, season, erasByCode.get(code) ?? []));
  }
  const unknown = [...byCode.values()]
    .filter((d) => d.state === "unknown")
    .map((d) => d.code)
    .sort();
  return { byCode, unknown };
}
