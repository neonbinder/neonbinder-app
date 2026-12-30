/**
 * NEO-956 - the soccer half of the same-player rule, for a roster person NB
 * holds nobody for by his ESPN id and finds by name (or alias) alone.
 *
 * Both passes: the operator is asked who the person is when ONLY the name
 * matches and the clubs differ. A birth date equal to the row's, or (when NB
 * holds only a year) an equal birth year, is more than the name. The clubs
 * differ when the player found has a playing stint at a club and none at the
 * row's own club (any NB era row of that ESPN team id). A national team is not
 * a club: a stint on a team whose league's level is "international" never makes
 * the clubs differ.
 *
 * Here a man is linked when the clubs do not differ: a man with no playing
 * stint at a club has none to differ. This rule does not speak for the loader's
 * own team test (`bulkLoad.ts` `soccerStintsFitCareer`): a stint at another
 * club of a `major` league is still a question there, also when the birth date
 * agrees.
 *
 * The women's pass asks in one case more, because a man with no soccer id is
 * not set aside for a women's row (`candidateDrop` reads ids only): a woman is
 * linked only when she already PLAYED at a women's club or at this one.
 *
 * A women's club is a team whose ESPN soccer id a women's league lists. The
 * gender is never read off a name or ESPN's `gender` field.
 */
import type { Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { datableBirthYear } from "../../mlbSyncWrites";
import type { RosterSource } from "../sourceRosterWrites";

/** What the rule needs of a team. */
type TeamFacts = { club: string | undefined; national: boolean };

export function soccerNameMatchMayLink(
  /** The NB team the roster row is read on. */
  teamId: Id<"teams">,
  /** The women's pass only: the ESPN team ids of the women's leagues' clubs. Absent: the men's pass. */
  womensClubs?: ReadonlySet<string>,
): NonNullable<RosterSource["nameMatchMayLink"]> {
  // Read once a team, shared by every row of the call.
  const teams = new Map<Id<"teams">, TeamFacts>();
  const factsOf = async (ctx: MutationCtx, id: Id<"teams">): Promise<TeamFacts> => {
    let facts = teams.get(id);
    if (facts === undefined) {
      const team = await ctx.db.get(id);
      const league = team?.leagueId ? await ctx.db.get(team.leagueId) : null;
      facts = { club: team?.externalIds?.espnSoccerTeamId, national: league?.level === "international" };
      teams.set(id, facts);
    }
    return facts;
  };
  return async (ctx, _sportId, row, playerId) => {
    const player = await ctx.db.get(playerId);
    if (!player) return false;
    const rowClub = (await factsOf(ctx, teamId)).club;
    let atRowClub = false;
    let atAClub = false;
    let atWomensClub = false;
    for (const stint of player.teamYears ?? []) {
      // Playing stints only: managing a side says nothing about where he played.
      if (stint.role !== undefined) continue;
      const { club, national } = await factsOf(ctx, stint.teamId);
      if (stint.teamId === teamId || (rowClub !== undefined && club === rowClub)) {
        // At the row's club he may be linked, whatever his other stints are.
        atRowClub = true;
        break;
      }
      if (!national) atAClub = true;
      if (club !== undefined && womensClubs?.has(club)) atWomensClub = true;
    }
    // The same birth test as `lib/basketballSync/proCollegeMatch.ts`: the year
    // stands for the date only when NB holds no date.
    const sameBirth =
      (player.birthDate !== undefined && player.birthDate === row.birthDate) ||
      (player.birthDate === undefined &&
        player.birthYear !== undefined &&
        player.birthYear === datableBirthYear(row.birthDate));
    if (atAClub && !atRowClub && !sameBirth) return false;
    return womensClubs === undefined || atRowClub || atWomensClub;
  };
}
