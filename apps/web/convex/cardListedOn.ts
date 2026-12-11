/**
 * NEO-793 — which sites one card is listed on, for the Inventory screen's card
 * panel. One small read, subscribed by the panel: at most about 60 documents.
 *
 * Returns three states per site (`lib/collection/listed-on.ts` holds the
 * rules): `listed`, `queued` (NB sends it on the next sync) or `off` (not
 * listed: never listed, held, ended, or not confirmable). Nothing about a
 * listing leaves the server: no marketplace id, SKU, listing id or slab id.
 *
 * Reads only the caller's own rows, by owner-prefixed indexes:
 *   - eBay      `marketplaceListingLinks` (a card has at most one link per
 *               condition bucket) and the card's `listingOutbox` row;
 *   - MySlabs   `myslabsListingLinks` (the same read `releaseMyslabsPosting`
 *               makes) and the card's `listingOutbox` row;
 *   - BSC       no per-card record exists: the card's BSC link, its copies in
 *               LISTED boxes (`listingOutbox.listsOnMarketplaces`), its set's
 *               BSC sync record and the card's `listingOutbox` row.
 */
import { v } from "convex/values";
import { query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { requireSignedIn } from "./auth";
import { carriesPlatformRef, listsOnMarketplaces, type ListingPlatform } from "./listingOutbox";
import { bscListedOn, ebayListedOn, myslabsListedOn } from "../lib/collection/listed-on";

/** A card has at most one eBay link per condition bucket (four today). */
const EBAY_LINKS_PER_CARD = 8;
/** One MySlabs link per raw condition (five) and per graded copy. */
const MYSLABS_LINKS_PER_CARD = 30;
/** A card's lines in the collector's boxes and binders; the hard cap is 200, the panel reads the first few. */
const COPY_LINES_READ = 40;

const listedOnValidator = v.union(v.literal("listed"), v.literal("queued"), v.literal("off"));

async function outboxPending(
  ctx: QueryCtx,
  ownerId: string,
  platform: ListingPlatform,
  cardId: Id<"cardChecklist">,
): Promise<boolean> {
  const row = await ctx.db
    .query("listingOutbox")
    .withIndex("by_owner_platform_card", (q) => q.eq("ownerId", ownerId).eq("platform", platform).eq("cardId", cardId))
    .first();
  return row !== null;
}

/** The for-sale count the BSC drain folds in: copies sitting in LISTED boxes (`foldBscTargets`). */
async function forSaleCountInListedBoxes(
  ctx: QueryCtx,
  ownerId: string,
  cardId: Id<"cardChecklist">,
): Promise<number> {
  const lines = await ctx.db
    .query("collectionCopies")
    .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
    .take(COPY_LINES_READ);
  const lists = new Map<string, boolean>();
  let count = 0;
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) continue;
    let homeLists = lists.get(line.homeId);
    if (homeLists === undefined) {
      const home = await ctx.db.get(line.homeId);
      homeLists = home !== null && home.ownerId === ownerId && listsOnMarketplaces(home);
      lists.set(line.homeId, homeLists);
    }
    if (homeLists) count += line.quantity;
  }
  return count;
}

export const forCard = query({
  args: { cardId: v.id("cardChecklist") },
  returns: v.object({
    bsc: listedOnValidator,
    ebay: listedOnValidator,
    myslabs: listedOnValidator,
  }),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);

    const ebayLinks = await ctx.db
      .query("marketplaceListingLinks")
      .withIndex("by_owner_platform_card_condition", (q) =>
        q.eq("ownerId", ownerId).eq("platform", "ebay").eq("cardId", args.cardId),
      )
      .take(EBAY_LINKS_PER_CARD);
    const ebay = ebayListedOn({
      linkStatuses: ebayLinks.map((l) => l.status),
      outboxPending: await outboxPending(ctx, ownerId, "ebay", args.cardId),
    });

    const myslabsLinks = await ctx.db
      .query("myslabsListingLinks")
      .withIndex("by_owner_card_key", (q) => q.eq("ownerId", ownerId).eq("cardId", args.cardId))
      .take(MYSLABS_LINKS_PER_CARD);
    const myslabs = myslabsListedOn({
      linkStatuses: myslabsLinks.map((l) => l.status),
      outboxPending: await outboxPending(ctx, ownerId, "myslabs", args.cardId),
    });

    // BSC: nothing else is read for a card with no BSC link or none for sale.
    let bsc: "listed" | "queued" | "off" = "off";
    const card = await ctx.db.get(args.cardId);
    if (card && carriesPlatformRef(card, "bsc")) {
      const forSaleCount = await forSaleCountInListedBoxes(ctx, ownerId, args.cardId);
      if (forSaleCount > 0) {
        const record = await ctx.db
          .query("marketplaceListingSyncs")
          .withIndex("by_owner_variant_platform", (q) =>
            q.eq("ownerId", ownerId).eq("variantId", card.selectorOptionId).eq("platform", "bsc"),
          )
          .unique();
        bsc = bscListedOn({
          cardId: args.cardId,
          hasBscLink: true,
          forSaleCount,
          outboxPending: await outboxPending(ctx, ownerId, "bsc", args.cardId),
          sync: record
            ? {
                lastSuccessAt: record.lastSuccessAt,
                status: record.status,
                problems: record.problems,
                problemsTotal: record.problemsTotal,
              }
            : null,
        });
      }
    }

    return { bsc, ebay, myslabs };
  },
});
