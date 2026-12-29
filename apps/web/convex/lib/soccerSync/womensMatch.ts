/**
 * NEO-956 - the women's half of the same-player rule. A man with no soccer id
 * is not set aside for a women's row (`candidateDrop` reads ids only), so a
 * match by name alone links only when the player found already PLAYED at a
 * women's club, or at the row's own club. Otherwise the operator is asked who
 * she is.
 *
 * A women's club is a team whose ESPN soccer id a women's league lists. The
 * gender is never read off a name or ESPN's `gender` field.
 */
import type { Id } from "../../_generated/dataModel";
import type { RosterSource } from "../sourceRosterWrites";

export function womensNameMatchMayLink(
  /** The NB team the roster row is read on. */
  teamId: Id<"teams">,
  /** The ESPN team ids of the women's leagues' clubs. */
  womensClubs: ReadonlySet<string>,
): NonNullable<RosterSource["nameMatchMayLink"]> {
  return async (ctx, _sportId, _row, playerId) => {
    const player = await ctx.db.get(playerId);
    for (const stint of player?.teamYears ?? []) {
      // A playing stint only: managing a women's side says nothing about him.
      if (stint.role !== undefined) continue;
      if (stint.teamId === teamId) return true;
      const espnId = (await ctx.db.get(stint.teamId))?.externalIds?.espnSoccerTeamId;
      if (espnId !== undefined && womensClubs.has(espnId)) return true;
    }
    return false;
  };
}
