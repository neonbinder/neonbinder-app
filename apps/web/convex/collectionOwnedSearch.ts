/**
 * NEO-794 — a card search finds every card you hold that matches, wherever it
 * ranks in the catalog.
 *
 * `collectionCatalog.search` reads a capped, relevance-ranked page of the whole
 * catalog, so a card the caller owns can fall off it ("chrome" is on thousands
 * of cards). This walks the caller's OWN copies instead and keeps the ones the
 * catalog search would accept, so the owned matches never depend on that cap.
 *
 * Matching is the catalog's, not a second rule: `clampSearchQuery` →
 * `parseTitleQuery`, the same `MIN_QUERY_CHARS` and empty exits, then a card
 * matches when `titleMatches` accepts its listing description AND the search
 * index would have recalled it (`indexWouldRecall`: some query word is a whole
 * word of the description, or the last query word is a prefix of one). A card
 * with no description, and a private card, is not found, as in the catalog.
 *
 * Pages walk LINE ITEMS (`by_owner_and_lastUpdated`, newest first); a card is
 * listed at its newest line on the asked side, once per page. A card with
 * lines on two pages can appear on both: the caller de-duplicates by id.
 */

import { v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { query } from "./_generated/server";
import { requireSignedIn } from "./auth";
import { HomeSides } from "./collection";
import { MIN_QUERY_CHARS } from "./collectionCatalog";
import { clampSearchQuery } from "./lib/searchQueryClamp";
import {
  indexWouldRecall,
  isEmptyTitleQuery,
  parseTitleQuery,
  titleMatches,
} from "./lib/titleQuery";

/** Line items one page reads, whatever it is asked. */
export const MAX_OWNED_SEARCH_PAGE_LINES = 200;

const ownedMatchValidator = v.object({
  cardId: v.id("cardChecklist"),
  /** When the line the card was listed at was last touched. */
  lastUpdated: v.number(),
});

export const ownedMatches = query({
  args: {
    q: v.string(),
    /** "collection" = binders, "inventory" = boxes, "any" = both. */
    side: v.union(v.literal("collection"), v.literal("inventory"), v.literal("any")),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(ownedMatchValidator),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const raw = clampSearchQuery(args.q);
    const parsed = parseTitleQuery(raw);
    if (isEmptyTitleQuery(parsed) || raw.trim().length < MIN_QUERY_CHARS) {
      return { page: [], isDone: true, continueCursor: "" };
    }
    const asked = Math.floor(args.paginationOpts.numItems);
    const numItems = Math.max(
      1,
      Math.min(Number.isFinite(asked) ? asked : 1, MAX_OWNED_SEARCH_PAGE_LINES),
    );
    const result = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_lastUpdated", (q) => q.eq("ownerId", ownerId))
      .order("desc")
      // A client's `endCursor` can widen a page past `numItems`; the rows-read cap cannot be widened.
      .paginate({ ...args.paginationOpts, numItems, maximumRowsRead: MAX_OWNED_SEARCH_PAGE_LINES });
    const sides = new HomeSides(ctx, ownerId);
    const seen = new Set<string>();
    const page: Array<typeof ownedMatchValidator.type> = [];
    for (const line of result.page) {
      if (seen.has(line.cardId)) continue;
      const side = await sides.of(line.homeId);
      if (side === null || (args.side !== "any" && side !== args.side)) continue;
      // A private card's id is not a catalog id: not found, as in the catalog.
      const cardId = ctx.db.normalizeId("cardChecklist", line.cardId);
      if (!cardId) continue;
      seen.add(line.cardId);
      const card = await ctx.db.get(cardId);
      const description = card?.listingDescription;
      if (!description) continue;
      if (!titleMatches(description, parsed) || !indexWouldRecall(description, parsed)) continue;
      page.push({ cardId, lastUpdated: line.lastUpdated });
    }
    return { ...result, page };
  },
});
