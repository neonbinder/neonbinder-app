/**
 * NEO-681 — a team name a card still waits on, settled once a team answers to it.
 *
 * A card keeps the team names it printed but could not link in `pendingTeamNames`
 * (the card is the only record, NEO-656). The names are linked when the cards
 * are saved; a team added afterwards, or an alias taught to one ("Remember it as
 * a name for this team"), reaches only the cards saved after it. Every card
 * already waiting stayed pink ("team name not yet linked") with the team now
 * sitting in the table.
 *
 * `settleTeamNames` reads one leaf's waiting cards and gives each name the
 * answer the card save gives it: `resolveCardTeamName`, the one place a team name
 * printed on a card becomes a team id (the name and alias legs, the set year,
 * the card's players), and links only where the commit prelude and the review
 * gate link silently (`via === "year"` or the year agrees). Several teams the
 * year and players cannot separate, or none, stay waiting for the operator.
 *
 * A player name a card waits on is settled the same way, by the card's own team
 * (Jason: "If the card has a team and there is one and only one match to a
 * player we should consider it a perfect match"): two or more players answer to
 * the name and exactly one has a stint on the card's linked team in the set's
 * year (`tidyPickSource.resolveName`, the leg the walk's open and a pick share).
 * That is the ONLY player link the settle makes; a lone alias match is NEO-680's
 * and links when the walk opens the card, with its note. Like production's
 * build-time rule 4, it links silently.
 *
 * Nothing is stored: no answer, no flag. The write is the one "Apply to all"
 * makes (`applyNameToCardsImpl`: the planner and writer of the open card, with
 * its compare-and-set), so a card answered since the scan is left alone, and
 * running it twice writes nothing the second time.
 */

import { ConvexError, v } from "convex/values";
import { action, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { findSportForSelectorOption } from "./cardChecklist";
import { findSetYearForSelectorOption } from "./lib/selectorAncestry";
import { setLeagueLoader } from "./lib/selectorLeagues";
import { resolveCardTeamName } from "./lib/teamRow";
import { linkWaitingPlayerNames } from "./tidyPickSource";
import { newNameWriteCache } from "./tidyCardWrites";
import {
  APPLY_TO_ALL_PAGE_SIZE,
  APPLY_TO_ALL_SCAN_BYTES,
  APPLY_TO_ALL_SCAN_PAGE,
  SETTLE_LINK_WRITE_READS,
  SETTLE_PAGE_READ_BUDGET,
  applyNameToCardsImpl,
} from "./tidyNames";
import { createCardYearTeamCache } from "./players";
import { normalizeEntityName } from "../lib/entities/normalize-name";

/** Most scan pages one call reads (a leaf is a few hundred to a few thousand cards). */
export const SETTLE_MAX_SCAN_PAGES = 100;

/**
 * One byte-bounded page of a leaf's cards: the ids of those holding a pending
 * team name, or a pending player name beside a linked team (NEO-681).
 */
export const pagePendingTeamCards = internalQuery({
  args: {
    leafId: v.id("selectorOptions"),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.object({
    cardIds: v.array(v.id("cardChecklist")),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option_and_sort", (q) => q.eq("selectorOptionId", args.leafId))
      .paginate({
        numItems: APPLY_TO_ALL_SCAN_PAGE,
        cursor: args.cursor,
        maximumBytesRead: APPLY_TO_ALL_SCAN_BYTES,
      });
    return {
      cardIds: page.page
        .filter(
          (c) =>
            (c.pendingTeamNames?.length ?? 0) > 0 ||
            ((c.pendingPlayerNames?.length ?? 0) > 0 && (c.teamOnCardIds?.length ?? 0) > 0),
        )
        .map((c) => c._id),
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/**
 * One page of writes: each waiting team name of each card linked when a team
 * answers to it, then each waiting player name linked when the card's own team
 * settles it (NEO-681).
 */
export const settleTeamNamesPage = internalMutation({
  args: {
    leafId: v.id("selectorOptions"),
    cardIds: v.array(v.id("cardChecklist")),
    userId: v.string(),
  },
  // `unvisited` is present only when the read budget ended the page early: the
  // cards, in order, the action hands to its next page.
  returns: v.object({ linked: v.number(), unvisited: v.optional(v.array(v.id("cardChecklist"))) }),
  handler: async (ctx, args) => {
    const sportId = await findSportForSelectorOption(ctx, args.leafId);
    if (!sportId) return { linked: 0 };
    const setYear = await findSetYearForSelectorOption(ctx, args.leafId);
    let linked = 0;
    const cache = newNameWriteCache(ctx);
    // Names that reached fewer than two rows resolve the same for every card (the
    // card's players only choose between two or more), so a name that gave
    // nothing is not asked again for the next card of the page.
    const answersNothing = new Set<string>();
    // The player leg's memos, one set per page: the team documents the card-year
    // rule reads, the player names that reached fewer than two rows (with
    // `onlyCardTeam` they can never link, so no later card asks again), and the
    // page's read meter (the player leg's own reads plus the team reads).
    const teamCache = createCardYearTeamCache();
    const fewerThanTwo = new Set<string>();
    // NEO-873: `deferred` is set by `linkWaitingPlayerNames` when a name's
    // card-team read did not fit in what the page's `teamCache` has left.
    const meter: { reads: number; deferred?: boolean } = { reads: 0 };
    // NEO-991 — the set's leagues, for a name several teams answer to.
    const setLeagueIds = setLeagueLoader(ctx, args.leafId);
    for (const [at, cardId] of args.cardIds.entries()) {
      // End the page, never the answer: a card that is reached is settled in
      // full. The first card always runs, so every page makes progress.
      if (at > 0 && meter.reads + teamCache.reads >= SETTLE_PAGE_READ_BUDGET) {
        return { linked, unvisited: args.cardIds.slice(at) };
      }
      meter.reads += 2; // the card, and the card as the team loop leaves it
      const card = await ctx.db.get(cardId);
      if (!card) continue;
      for (const name of card.pendingTeamNames ?? []) {
        const key = normalizeEntityName(name);
        if (!key || answersNothing.has(key)) continue;
        const resolution = await resolveCardTeamName(ctx, sportId, name, setYear, {
          cardPlayerIds: [card.playerIds ?? []],
          setLeagueIds,
        });
        // The commit prelude's and the review gate's own condition for a silent link.
        if (!resolution.teamId || !(resolution.via === "year" || resolution.agreesWithYear)) {
          if (resolution.candidates.length < 2) answersNothing.add(key);
          continue;
        }
        const out = await applyNameToCardsImpl(ctx, {
          cardIds: [cardId],
          kind: "team",
          key,
          answer: { kind: "linkTeam", teamId: resolution.teamId },
          userId: args.userId,
        });
        linked += out.linked;
        meter.reads += SETTLE_LINK_WRITE_READS * out.linked;
      }
      // The card as the team loop left it: a card answered since the scan has nothing waiting.
      const fresh = await ctx.db.get(cardId);
      if (!fresh || (fresh.pendingPlayerNames?.length ?? 0) === 0 || (fresh.teamOnCardIds?.length ?? 0) === 0) {
        continue;
      }
      // NEO-873: per card, so an earlier card's deferral cannot end the page
      // after a card whose names all fit.
      meter.deferred = false;
      const byTeam = await linkWaitingPlayerNames(ctx, fresh, {
        userId: args.userId,
        cache,
        skip: new Set(),
        onlyCardTeam: true,
        setYear: setYear ?? null,
        teamCache,
        fewerThanTwo,
        meter,
      });
      linked += byTeam.length;
      meter.reads += SETTLE_LINK_WRITE_READS * byTeam.length;
      // NEO-873: a name on this card could not be read whole in what is left of
      // the page's team reads, so it was left waiting, unanswered. End the page
      // and hand this card (what it did link is written; only its waiting names
      // are asked again) to the next one, where it starts fresh. Never for the
      // first card: it starts on a fresh cache, so a deferral there would only
      // come back round, and its waiting name is asked again on the walk's open.
      if (meter.deferred && at > 0) {
        return { linked, unvisited: args.cardIds.slice(at) };
      }
    }
    return { linked };
  },
});

/**
 * Link the team names waiting on one leaf's cards to the teams that answer to
 * them now. Admin only. Returns how many names were linked.
 */
export const settleTeamNames = action({
  args: { leafId: v.id("selectorOptions") },
  returns: v.object({ linked: v.number() }),
  handler: async (ctx, args): Promise<{ linked: number }> => {
    const userId = await requireAdmin(ctx);
    return await settleTeamNamesImpl(ctx, userId, args);
  },
});

/**
 * NEO-906: `settleTeamNames`' body after the auth check, so the server's open pass
 * (`tidyOpenPass.runLeafAs`) settles a leaf for a given user.
 */
export async function settleTeamNamesImpl(
  ctx: ActionCtx,
  userId: string,
  args: { leafId: Id<"selectorOptions"> },
): Promise<{ linked: number }> {
  const waiting: Array<Id<"cardChecklist">> = [];
  let cursor: string | null = null;
  for (let pageNo = 0; ; pageNo++) {
    if (pageNo >= SETTLE_MAX_SCAN_PAGES) {
      throw new ConvexError("That checklist is too long to settle at once.");
    }
    const page: { cardIds: Array<Id<"cardChecklist">>; isDone: boolean; continueCursor: string } =
      await ctx.runQuery(internal.tidySettleTeamNames.pagePendingTeamCards, {
        leafId: args.leafId,
        cursor,
      });
    waiting.push(...page.cardIds);
    if (page.isDone) break;
    cursor = page.continueCursor;
  }
  let linked = 0;
  // A page that spent its read budget hands back the cards it did not reach;
  // they go first on the next page, which starts from a fresh cache. A page
  // always settles its first card, so `queue` shrinks every turn.
  let queue = waiting;
  while (queue.length > 0) {
    const batch = queue.slice(0, APPLY_TO_ALL_PAGE_SIZE);
    const out: { linked: number; unvisited?: Array<Id<"cardChecklist">> } = await ctx.runMutation(
      internal.tidySettleTeamNames.settleTeamNamesPage,
      { leafId: args.leafId, cardIds: batch, userId },
    );
    linked += out.linked;
    queue = [...(out.unvisited ?? []), ...queue.slice(batch.length)];
  }
  return { linked };
}
