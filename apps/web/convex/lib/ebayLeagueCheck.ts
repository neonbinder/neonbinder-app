/**
 * NEO-569 — the card's own league as eBay says it, and whether it is missing
 * one its sport could give it (`ebayLeagueMissing`). Read by the drain's card
 * facts (`listingDrainEbay.ebayCardFacts`) and by the take-down check
 * (`listingTakeDown`, NEO-973). A sport "has leagues" when one `leagues` row
 * names it (one indexed read per sport).
 */
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { ebayLeagueMissing, ebayLeagueValue } from "./ebayListing";
import { isTeamlessSport } from "./teamlessSport";

export function newEbayLeagueCache() {
  return { sportHasLeagues: new Map<string, boolean>(), leagues: new Map<string, string | undefined>() };
}

export async function ebayCardLeague(
  ctx: Pick<QueryCtx, "db">,
  card: Pick<Doc<"cardChecklist">, "leagueId" | "sportId">,
  sport: Doc<"selectorOptions"> | null | undefined,
  cache: ReturnType<typeof newEbayLeagueCache>,
): Promise<{ league: string | undefined; noLeague: boolean }> {
  let league: string | undefined;
  if (card.leagueId !== undefined) {
    if (!cache.leagues.has(card.leagueId)) {
      cache.leagues.set(card.leagueId, ebayLeagueValue(await ctx.db.get(card.leagueId)));
    }
    league = cache.leagues.get(card.leagueId);
  }
  let noLeague = false;
  if (league === undefined) {
    if (!cache.sportHasLeagues.has(card.sportId)) {
      const first = await ctx.db
        .query("leagues")
        .withIndex("by_sport_id", (q) => q.eq("sportId", card.sportId))
        .first();
      cache.sportHasLeagues.set(card.sportId, first !== null);
    }
    noLeague = ebayLeagueMissing({
      league,
      sportHasLeagues: cache.sportHasLeagues.get(card.sportId) === true,
      sportIsTeamless: isTeamlessSport(sport),
    });
  }
  return { league, noLeague };
}
