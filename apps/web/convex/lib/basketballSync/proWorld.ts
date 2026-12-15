/**
 * NEO-834 — the team test on an ESPN-basketball-person-to-NB-player link by
 * name: NEO-701's rule with "MLB world" read as "pro basketball world".
 *
 * Port of `lib/footballSync/nflWorld.ts`:
 *  - `isBasketballWorldTeam` ports `isNflWorldTeam`: a team in the synced
 *    sport whose league level is major. Pro basketball has no minor-league or
 *    parent-club leg to port.
 *  - `basketballStintsFitCareer` ports `nflStintsFitCareer`, keyed on the
 *    team's ESPN team id in the league's slot instead of an nflverse code.
 *    The ids are league-scoped, so the caller names the slot: an NBA person
 *    is judged on `espnNbaTeamId`, a WNBA person on `espnWnbaTeamId`.
 *
 * Years are never read, and a team outside the world neither blocks nor
 * confirms (NEO-701).
 *
 * Pure and env-free.
 */
import type { StintTeamFacts } from "../mlbSync/adoptTeams";

export { pickByTeams } from "../mlbSync/adoptTeams";

/** What the rule needs of a stint's team, read once by the caller. */
export type BasketballStintTeamFacts = {
  /** The team is in the sport being synced. */
  inSport: boolean;
  /** The team's league level, when it has a league that has one. */
  leagueLevel?: StintTeamFacts["leagueLevel"];
  /** The team's ESPN NBA team id, when linked (`teams.externalIds.espnNbaTeamId`). */
  espnNbaTeamId?: string;
  /** The team's ESPN WNBA team id, when linked (`teams.externalIds.espnWnbaTeamId`). */
  espnWnbaTeamId?: string;
};

/** Which league's team id a fit test reads. */
export type BasketballTeamSlot = "espnNbaTeamId" | "espnWnbaTeamId";

/** Pro basketball world: a team in the synced sport whose league level is major. A team that no longer exists (`null`) is not in it. */
export function isBasketballWorldTeam(t: BasketballStintTeamFacts | null): boolean {
  if (!t) return false;
  if (!t.inSport) return false;
  return t.leagueLevel === "major";
}

/**
 * True when every world stint matches the person: the team's ESPN id in
 * `slot` is one of the ids ESPN lists for him in that league. A stint outside
 * the world, and a team row that no longer exists (`null`), are ignored. A
 * world team with no id in that slot (never linked, or linked only in the
 * other league) cannot match, so it fails. No stints passes.
 */
export function basketballStintsFitCareer(
  teams: ReadonlyArray<BasketballStintTeamFacts | null>,
  career: ReadonlySet<string>,
  slot: BasketballTeamSlot,
): boolean {
  for (const t of teams) {
    if (t === null || !isBasketballWorldTeam(t)) continue;
    const id = t[slot];
    if (id === undefined || !career.has(id)) return false;
  }
  return true;
}
