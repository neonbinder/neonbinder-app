/**
 * NEO-771 (S4) — the team test on an nflverse-person-to-NB-player link by name
 * (D5): NEO-701's rule with "MLB world" read as "NFL world".
 *
 * Port of `lib/mlbSync/adoptTeams.ts`:
 *  - `isNflWorldTeam` ports `isMlbWorldTeam` (35-45). D5 defines NFL world as
 *    "NB teams in the NFL or AFL/AAFC leagues, level major": a team in the
 *    synced sport whose league level is major. Football has no minor leagues
 *    or parent clubs, so MLB's `minor` / `hasParentClub` legs have no
 *    football counterpart and are not ported.
 *  - `nflStintsFitCareer` ports `stintsFitCareer` (47-62), keyed on the
 *    team's `nflverseTeam` code instead of its MLB club id.
 *  - `pickByTeams` (64-71) is generic and re-exported, not copied.
 *
 * Years are never read, and a team outside the NFL world neither blocks nor
 * confirms (NEO-701).
 *
 * Pure and env-free.
 */
import type { StintTeamFacts } from "../mlbSync/adoptTeams";

export { pickByTeams } from "../mlbSync/adoptTeams";

/** What the rule needs of a stint's team, read once by the caller. */
export type NflStintTeamFacts = {
  /** The team is in the sport being synced. */
  inSport: boolean;
  /** The team's league level, when it has a league that has one. */
  leagueLevel?: StintTeamFacts["leagueLevel"];
  /** The team's nflverse code, when linked (`teams.externalIds.nflverseTeam`). */
  nflverseTeam?: string;
};

/** NFL world: a team in the synced sport whose league level is major. A team that no longer exists (`null`) is not in it. */
export function isNflWorldTeam(t: NflStintTeamFacts | null): boolean {
  if (!t) return false;
  if (!t.inSport) return false;
  return t.leagueLevel === "major";
}

/**
 * True when every NFL-world stint matches the person: the team's nflverse
 * code is one of the codes nflverse lists for him. A stint outside the NFL
 * world, and a team row that no longer exists (`null`), are ignored. An
 * NFL-world team with no code (never linked) cannot match, so it fails. No
 * stints passes.
 */
export function nflStintsFitCareer(
  teams: ReadonlyArray<NflStintTeamFacts | null>,
  career: ReadonlySet<string>,
): boolean {
  for (const t of teams) {
    if (t === null || !isNflWorldTeam(t)) continue;
    if (t.nflverseTeam === undefined || !career.has(t.nflverseTeam)) return false;
  }
  return true;
}
