/**
 * NEO-907 (H2) - which NB team row an NHL team id means in a season, pure (D8).
 *
 * An NHL team id is not unique on NB's side: one id spans a club's era rows, so
 * ids 24 (Mighty Ducks / Ducks) and 16 (Black Hawks / Blackhawks) each sit on
 * two rows, and the season picks the row. This is football's `detectNflTeam`
 * (production's era pick, `pickTeamForYear` without `allowPastEra`) over the
 * NHL id, called, not copied:
 *  - exactly one row's era covers the season: that row;
 *  - no row holds the id: `unknown`;
 *  - several rows hold it and the season does not pick one, or none covers it:
 *    `ambiguous`.
 * The last two WAIT: nothing is written for the id that night and it is listed
 * for the operator. No team is created.
 *
 * The season is a stint year, a season's START year (`season.ts`).
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import {
  detectNflTeam,
  type NflTeamDetection,
  type NflTeamEra,
} from "../footballSync/teams";

/** An NB team row holding an NHL team id (one per era). */
export type NhlTeamEra = NflTeamEra;
export type NhlTeamDetection = NflTeamDetection;

/** What the night does with one NHL team id in `season`, given the NB rows holding it. */
export function detectNhlTeam(
  nhlTeamId: string,
  season: number,
  eras: ReadonlyArray<NhlTeamEra>,
): NhlTeamDetection {
  return detectNflTeam(nhlTeamId, season, eras);
}

/** The one NB row an id means, or `null` when it waits. */
export function nhlTeamRowOf(detection: NhlTeamDetection): Id<"teams"> | null {
  return detection.state === "present" ? detection.eraId : null;
}

/**
 * Every id detected once, plus the ids that wait (unknown or ambiguous), sorted,
 * for the run's list. `erasById` is what the writer read from the team slot's
 * index; an id missing from it reads as held by nobody.
 */
export function detectNhlTeams(
  nhlTeamIds: Iterable<string>,
  season: number,
  erasById: ReadonlyMap<string, ReadonlyArray<NhlTeamEra>>,
): { byId: Map<string, NhlTeamDetection>; waiting: string[] } {
  const byId = new Map<string, NhlTeamDetection>();
  for (const id of nhlTeamIds) {
    if (byId.has(id)) continue;
    byId.set(id, detectNhlTeam(id, season, erasById.get(id) ?? []));
  }
  const waiting = [...byId.entries()]
    .filter(([, d]) => d.state !== "present")
    .map(([id]) => id)
    .sort();
  return { byId, waiting };
}
