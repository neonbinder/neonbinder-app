/**
 * NEO-956 - the soccer half of the same-player rule, for a roster person NB
 * holds nobody for by his ESPN id and finds by name (or alias) alone.
 *
 * Both passes: the operator is asked who the person is when ONLY the name
 * matches and the clubs differ. A birth date equal to the row's, or (when NB
 * holds only a year) an equal birth year, is more than the name. The clubs
 * differ when the player found has playing stints and none is at the row's own
 * club (any NB era row of that ESPN team id). National-team stints are not told
 * apart from club stints.
 *
 * With that, a man is linked. A man with no playing stint at all has no club to
 * differ.
 *
 * The women's pass asks in one case more, because a man with no soccer id is
 * not set aside for a women's row (`candidateDrop` reads ids only): a woman is
 * linked only when she already PLAYED at a women's club or at this one.
 *
 * A women's club is a team whose ESPN soccer id a women's league lists. The
 * gender is never read off a name or ESPN's `gender` field.
 */
import type { Id } from "../../_generated/dataModel";
import { datableBirthYear } from "../../mlbSyncWrites";
import type { RosterSource } from "../sourceRosterWrites";

export function soccerNameMatchMayLink(
  /** The NB team the roster row is read on. */
  teamId: Id<"teams">,
  /** The women's pass only: the ESPN team ids of the women's leagues' clubs. Absent: the men's pass. */
  womensClubs?: ReadonlySet<string>,
): NonNullable<RosterSource["nameMatchMayLink"]> {
  return async (ctx, _sportId, row, playerId) => {
    const player = await ctx.db.get(playerId);
    const rowClub = (await ctx.db.get(teamId))?.externalIds?.espnSoccerTeamId;
    // Playing stints only: managing a side says nothing about where he played.
    const played = (player?.teamYears ?? []).filter((stint) => stint.role === undefined);
    let atRowClub = false;
    let atWomensClub = false;
    for (const stint of played) {
      const club = (await ctx.db.get(stint.teamId))?.externalIds?.espnSoccerTeamId;
      if (stint.teamId === teamId || (rowClub !== undefined && club === rowClub)) atRowClub = true;
      if (club !== undefined && womensClubs?.has(club)) atWomensClub = true;
    }
    // The same birth test as `lib/basketballSync/proCollegeMatch.ts`: the year
    // stands for the date only when NB holds no date.
    const sameBirth =
      (player?.birthDate !== undefined && player.birthDate === row.birthDate) ||
      (player?.birthDate === undefined &&
        player?.birthYear !== undefined &&
        player.birthYear === datableBirthYear(row.birthDate));
    if (played.length > 0 && !atRowClub && !sameBirth) return false;
    return womensClubs === undefined || atRowClub || atWomensClub;
  };
}
