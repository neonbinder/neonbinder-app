/**
 * NEO-681 — the NB team names a card carries (its own linked `teamOnCardIds`
 * rows), as `playersOnCardTeamInYear` reads them: "on the card's team that
 * year". A card with none, or a team row that is gone, contributes nothing.
 *
 * One place, so the walk's highlight (`tidyNames.lookupContext`) and the
 * post-build auto link (`tidyPickSource.resolveName`) read the same names.
 */

import type { QueryCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { teamFullName } from "../../lib/teams/team-name";

export async function cardTeamNamesOf(
  ctx: Pick<QueryCtx, "db">,
  card: Pick<Doc<"cardChecklist">, "teamOnCardIds">,
): Promise<string[]> {
  const names: string[] = [];
  for (const teamId of card.teamOnCardIds ?? []) {
    const team = await ctx.db.get(teamId);
    if (team) names.push(teamFullName(team));
  }
  return names;
}
