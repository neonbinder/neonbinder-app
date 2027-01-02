/**
 * NEO-711 — a team's Location / Name split as a listing title reads it.
 *
 * `teamSplitOf` (lib/teams/team-name.ts) is the row's own split, pure and
 * shared with the client. A title also needs to know whether the team is a
 * college side: a college team keeps its school (the Location) and gives up
 * its mascot at the team-part step, where every other team gives up its
 * location. "College" is NB's own data, read off the team's league row:
 * `teams.leagueId` → `leagues.level === "college"`. The deprecated free-text
 * `teams.league` and the card's own `leagueId` are never read.
 *
 * NEO-1099 (NEO-1039) — a high school side (`leagues.level === "highSchool"`)
 * shortens the same way. It is marked `highSchool`, apart from `college`, so a
 * title built before that level existed can still be rebuilt without it
 * (`preNeo1099Inputs`).
 *
 * A team with no split has nothing to cut at the team-part step, so its
 * league is not read at all. Every other team costs one `db.get` per DISTINCT
 * league per cache: a page of cards from one college conference reads that
 * league once.
 *
 * NEO-852 — a team row's `titleShortNames` rides on its split. A team with a
 * list but no Location still gets a split, in the blank-location form
 * (`location: ""`, never absent: an older client bundle calls
 * `split.location.trim()`), and its league is not read either. A team with no
 * list is exactly what it was.
 */

import { v } from "convex/values";
import type { QueryCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import type { ListingTeamSplit } from "../features/generateListing";
import { teamSplitOf } from "../../lib/teams/team-name";

/**
 * The wire shape of one `ListingTeamSplit` (`teamSplits` on the title
 * context, on the stored-card inputs and on a parallel copy's inputs). One
 * validator for all three, so a field added to the split cannot be missing
 * from one of them.
 */
export const listingTeamSplitValidator = v.object({
  location: v.string(),
  name: v.string(),
  college: v.optional(v.boolean()),
  // NEO-1099 — a high school side: keeps its school, as a college does.
  highSchool: v.optional(v.boolean()),
  // NEO-852 — the team row's short names for listing titles, in order.
  titleShortNames: v.optional(v.array(v.string())),
});

/**
 * A league's level by league id (`null`: the id no longer resolves). Shared
 * across one call's reads.
 */
export type LeagueCollegeCache = Map<string, Doc<"leagues">["level"] | null>;

export function newLeagueCollegeCache(): LeagueCollegeCache {
  return new Map();
}

type ReadCtx = { db: Pick<QueryCtx["db"], "get"> };

/**
 * `teamSplitOf(team)`, plus `college: true` when the team's league is a
 * college league, or `highSchool: true` when it is a high school league.
 * `undefined` when the team has no location to give up. A league id that no
 * longer resolves reads as neither.
 */
export async function titleSplitOfTeam(
  ctx: ReadCtx,
  team: Pick<Doc<"teams">, "location" | "name" | "leagueId" | "titleShortNames">,
  cache?: LeagueCollegeCache,
): Promise<ListingTeamSplit | undefined> {
  const titleShortNames =
    team.titleShortNames && team.titleShortNames.length > 0
      ? [...team.titleShortNames]
      : undefined;
  const base = teamSplitOf(team);
  if (!base) {
    const name = team.name.trim();
    if (!titleShortNames || !name) return undefined;
    return { location: "", name, titleShortNames };
  }
  const split: ListingTeamSplit = titleShortNames ? { ...base, titleShortNames } : base;
  const leagueId = team.leagueId;
  if (!leagueId) return split;
  const key = leagueId as string;
  let level = cache?.get(key);
  if (level === undefined) {
    level = (await ctx.db.get(leagueId))?.level ?? null;
    cache?.set(key, level);
  }
  if (level === "college") return { ...split, college: true };
  if (level === "highSchool") return { ...split, highSchool: true };
  return split;
}
