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
 *   - BSC       no per-card record exists: the card's BSC link, the copies
 *               BSC would push (the drain's own fold: non-graded, with a
 *               condition, in LISTED boxes, `listingOutbox.listsOnMarketplaces`),
 *               the variant's year (the era), its set's BSC sync record and the
 *               card's `listingOutbox` row, and the owner's BSC state row
 *               (`listingOutbox.pushesCounts`: not syncing reads `off`).
 *
 * NEO-979 — `titleFacts` is the panel's other read: what a copy's own listing
 * title is composed from (two documents). `sharedTitleCopy` names the copy the
 * last sync held for its title (the card and one sync record).
 */
import { v } from "convex/values";
import { query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { requireSignedIn } from "./auth";
import {
  carriesPlatformRef,
  listingStateOf,
  listsOnMarketplaces,
  pushesCounts,
  type ListingPlatform,
} from "./listingOutbox";
import { DUPLICATE_SHEET_ROW_DETAIL, PHOTO_REFRESH_GAVE_UP_DETAIL } from "./listingDrain";
import { bscConditionFor, type BscEra } from "./lib/bscConditions";
import { eraOfVariant } from "./listingSales";
import { hasListingCondition } from "./lib/listingReadiness";
import { bscListedOn, ebayListedOn, myslabsListedOn } from "../lib/collection/listed-on";
import { stackedCopiesOf } from "../lib/collection/sync-report";

/** One eBay link per condition bucket, and one per distinct copy (NEO-979). */
const EBAY_LINKS_PER_CARD = 100;
/** One MySlabs link per raw condition (five), per graded copy and per distinct copy (NEO-979). */
const MYSLABS_LINKS_PER_CARD = 100;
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

/**
 * The BSC raw conditions the drain would push for this card: the distinct
 * `bscConditionFor` of every copy `foldBscTargets` keeps (a copy in a LISTED
 * box, quantity a whole number of at least 1, not graded, with a condition).
 * Graded and condition-less copies are never pushed, so they do not count.
 * Empty when the variant's year gives no era (the drain lists nothing then).
 */
async function pushableBscConditions(
  ctx: QueryCtx,
  ownerId: string,
  cardId: Id<"cardChecklist">,
  variantId: Id<"selectorOptions">,
): Promise<Set<string>> {
  const lines = await ctx.db
    .query("collectionCopies")
    .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
    .take(COPY_LINES_READ);
  const lists = new Map<string, boolean>();
  const nbConditions = new Set<NonNullable<(typeof lines)[number]["condition"]>>();
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) continue;
    let homeLists = lists.get(line.homeId);
    if (homeLists === undefined) {
      const home = await ctx.db.get(line.homeId);
      homeLists = home !== null && home.ownerId === ownerId && listsOnMarketplaces(home);
      lists.set(line.homeId, homeLists);
    }
    if (!homeLists) continue;
    if (line.grading !== undefined) continue;
    if (line.condition === undefined || !hasListingCondition(line.condition)) continue;
    nbConditions.add(line.condition);
  }
  if (nbConditions.size === 0) return new Set();

  const era = await eraOfVariant(ctx, variantId, new Map());
  if (era === null) return new Set();
  return new Set([...nbConditions].map((c) => bscConditionFor(c, era as BscEra) as string));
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

    // BSC: nothing else is read for an owner whose BSC sign-in is not syncing (the
    // drain's own gate, `pushesCounts`: one state row per account, not per box), or
    // a card with no BSC link or nothing BSC would push.
    let bsc: "listed" | "queued" | "off" = "off";
    const bscState = await listingStateOf(ctx, ownerId, "bsc");
    const bscSyncing = bscState !== null && pushesCounts(bscState);
    const card = bscSyncing ? await ctx.db.get(args.cardId) : null;
    if (card && carriesPlatformRef(card, "bsc")) {
      const pushable = await pushableBscConditions(ctx, ownerId, args.cardId, card.selectorOptionId);
      if (pushable.size > 0) {
        const record = await ctx.db
          .query("marketplaceListingSyncs")
          .withIndex("by_owner_variant_platform", (q) =>
            q.eq("ownerId", ownerId).eq("variantId", card.selectorOptionId).eq("platform", "bsc"),
          )
          .unique();
        bsc = bscListedOn({
          cardId: args.cardId,
          bscRef: card.platformData?.bsc?.ref,
          hasBscLink: true,
          syncing: bscSyncing,
          pushableConditions: pushable.size,
          outboxPending: await outboxPending(ctx, ownerId, "bsc", args.cardId),
          sync: record
            ? {
                lastSuccessAt: record.lastSuccessAt,
                status: record.status,
                problems: record.problems.map((p) => ({
                  ...(p.cardId !== undefined ? { cardId: p.cardId } : {}),
                  ...(p.platformCardId !== undefined ? { platformCardId: p.platformCardId } : {}),
                  reason: p.reason,
                  photoRefreshGaveUp: p.reason === "rejected" && p.detail === PHOTO_REFRESH_GAVE_UP_DETAIL,
                  duplicateSheetRow: p.reason === "rejected" && p.detail === DUPLICATE_SHEET_ROW_DETAIL,
                })),
                problemsTotal: record.problemsTotal,
              }
            : null,
        });
      }
    }

    return { bsc, ebay, myslabs };
  },
});

/**
 * NEO-979 — the card's stored listing title, print run and sport, for the
 * panel's "Title add-on" (`lib/collection/title-add-on`): the same three values
 * the eBay drain composes a copy's title from (`listingDrainEbay.ebayCardFacts`).
 * NB catalog data only; `null` when the card is gone.
 */
export const titleFacts = query({
  args: { cardId: v.id("cardChecklist") },
  returns: v.union(
    v.null(),
    v.object({
      listingTitle: v.string(),
      printRun: v.optional(v.number()),
      sport: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    await requireSignedIn(ctx);
    const card = await ctx.db.get(args.cardId);
    if (!card) return null;
    const sport = (await ctx.db.get(card.sportId))?.value;
    return {
      listingTitle: card.listingTitle,
      ...(typeof card.printRun === "number" ? { printRun: card.printRun } : {}),
      ...(sport ? { sport } : {}),
    };
  },
});

/**
 * NEO-979 — the copy the last sync held as `sharedTitle` on this card, so the
 * panel opens that copy's form. From the caller's own sync record; null when
 * it names none.
 */
export const sharedTitleCopy = query({
  args: { cardId: v.id("cardChecklist"), platform: v.union(v.literal("ebay"), v.literal("myslabs")) },
  returns: v.union(v.id("collectionCopies"), v.null()),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const card = await ctx.db.get(args.cardId);
    if (!card) return null;
    const record = await ctx.db
      .query("marketplaceListingSyncs")
      .withIndex("by_owner_variant_platform", (q) =>
        q.eq("ownerId", ownerId).eq("variantId", card.selectorOptionId).eq("platform", args.platform),
      )
      .unique();
    // A stacked pair (its `detail`) needs splitting, not words: not the copy to open.
    const held = record?.problems.find(
      (p) =>
        p.reason === "sharedTitle" && p.cardId === args.cardId && p.copyId !== undefined && !stackedCopiesOf(p.detail),
    );
    return held?.copyId ?? null;
  },
});
