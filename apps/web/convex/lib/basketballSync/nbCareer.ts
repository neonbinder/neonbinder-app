/**
 * NEO-835 (D6) - what NB's own rows say of a basketball player's PLAYING
 * career, in the shape the same-player rule reads (`ProCareer`): his college
 * stints, and the first year he played in each ESPN pro league. Managing or
 * coaching somewhere is not playing there.
 */
import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { isCollegeWorldTeam, readStintTeamFacts, type StintFactCaches } from "../../bulkLoad";
import { BASKETBALL_LEAGUES, LEAGUE_FACTS, type BasketballLeague } from "./leagues";
import type { ProCareer } from "./samePersonEvidence";

export type NbBasketballCareer = {
  /**
   * Every college playing stint. `school` is the school's ESPN college id, or a
   * key no source has when NB has not linked the school.
   */
  collegeStints: Array<ProCareer["collegeStints"][number]>;
  /** A league he has a playing stint in; `firstYear` is absent when no such stint is dated. */
  pro: Partial<Record<BasketballLeague, { firstYear?: number }>>;
};

export async function readBasketballCareer(
  ctx: QueryCtx | MutationCtx,
  player: Doc<"players">,
  sportId: Id<"selectorOptions">,
  caches: StintFactCaches = { teams: new Map(), leagueLevels: new Map() },
): Promise<NbBasketballCareer> {
  const career: NbBasketballCareer = { collegeStints: [], pro: {} };
  for (const stint of player.teamYears ?? []) {
    if (stint.role !== undefined) continue;
    const [team] = await readStintTeamFacts(ctx, { ...player, teamYears: [stint] }, sportId, caches, () => undefined);
    if (!team) continue;
    if (isCollegeWorldTeam(team)) {
      career.collegeStints.push({
        school: team.espnCollegeBasketballTeamId ?? `unlinked:${stint.teamId}`,
        ...(stint.fromYear !== undefined ? { fromYear: stint.fromYear } : {}),
        ...(stint.toYear !== undefined ? { toYear: stint.toYear } : {}),
      });
    }
    for (const league of BASKETBALL_LEAGUES) {
      if (team[LEAGUE_FACTS[league].teamSlot] === undefined) continue;
      const years = [career.pro[league]?.firstYear, stint.fromYear].filter((y) => y !== undefined);
      career.pro[league] = years.length > 0 ? { firstYear: Math.min(...years) } : {};
    }
  }
  return career;
}
