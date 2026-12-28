/**
 * NEO-793 — which sites one card is listed on, for the Inventory screen's card
 * panel. One small read, subscribed by the panel: a handful of documents for
 * most cards, at most about 300 (100 links per site, 40 copy lines and their
 * boxes).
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
 *               NEO-982: for eBay and MySlabs with a row pending and nothing
 *               live, also the card's copies in LISTED boxes: queued only when
 *               the drain's own fold (`foldEbayTargets`,
 *               `foldMyslabsTargets`) makes a listing of one, else off;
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
import type { Doc, Id } from "./_generated/dataModel";
import { requireSignedIn } from "./auth";
import {
  carriesPlatformRef,
  listingStateOf,
  listsOnMarketplaces,
  pushesCounts,
  type ListingPlatform,
} from "./listingOutbox";
import { bscSyncFactsOf } from "./lib/bscSyncFacts";
import { bscConditionFor, type BscEra } from "./lib/bscConditions";
import { foldEbayTargets } from "./lib/ebayListing";
import { listingCopyOf } from "./lib/listingCopyRow";
import { foldMyslabsTargets, myslabsSkuOwnerPart } from "./lib/myslabsListing";
import { eraOfVariant } from "./lib/eraOfVariant";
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

/** The card's copies in LISTED boxes, as far as `COPY_LINES_READ` reaches. */
interface BoxedLines {
  lines: Array<Doc<"collectionCopies">>;
  /** The card may have more lines than were read. */
  cut: boolean;
}

/** Those copies, read once however many sites ask, and only when one does. */
function boxedLinesReader(ctx: QueryCtx, ownerId: string, cardId: Id<"cardChecklist">): () => Promise<BoxedLines> {
  let read: Promise<BoxedLines> | undefined;
  const load = async (): Promise<BoxedLines> => {
    const rows = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
      .take(COPY_LINES_READ);
    const lists = new Map<string, boolean>();
    const lines: Array<Doc<"collectionCopies">> = [];
    for (const line of rows) {
      if (!Number.isInteger(line.quantity) || line.quantity < 1) continue;
      let homeLists = lists.get(line.homeId);
      if (homeLists === undefined) {
        const home = await ctx.db.get(line.homeId);
        homeLists = home !== null && home.ownerId === ownerId && listsOnMarketplaces(home);
        lists.set(line.homeId, homeLists);
      }
      if (homeLists) lines.push(line);
    }
    return { lines, cut: rows.length === COPY_LINES_READ };
  };
  return () => (read ??= load());
}

/**
 * NEO-982 — whether the card has a copy the site's drain makes a listing of:
 * its own fold over the boxed copies, so a graded copy counts on MySlabs and
 * not on eBay, and a raw copy with no condition on neither. A listing held for
 * a price or a photo still counts: the copy is waiting. Neither changes whether
 * there is one, so no price, minimum or print run is read. With more copies
 * than were read, NB cannot say there is none.
 */
async function hasCopyToList(
  ownerId: string,
  platform: "ebay" | "myslabs",
  cardId: Id<"cardChecklist">,
  boxed: BoxedLines,
): Promise<boolean> {
  const copies = boxed.lines.map((line) => listingCopyOf(line, cardId, true, undefined));
  const { targets } =
    platform === "ebay"
      ? foldEbayTargets({ copies, commonPriceCents: null })
      : foldMyslabsTargets({ skuOwnerPart: await myslabsSkuOwnerPart(ownerId), copies, minimumCents: 0 });
  return targets.length > 0 || boxed.cut;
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
  lines: ReadonlyArray<Doc<"collectionCopies">>,
  variantId: Id<"selectorOptions">,
): Promise<Set<string>> {
  const nbConditions = new Set<NonNullable<Doc<"collectionCopies">["condition"]>>();
  for (const line of lines) {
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
    const boxedLines = boxedLinesReader(ctx, ownerId, args.cardId);
    // A pending row with nothing live: queued only if there is a copy to list there.
    const waiting = async (platform: "ebay" | "myslabs", statuses: ReadonlyArray<string>) => {
      const pending = await outboxPending(ctx, ownerId, platform, args.cardId);
      const asks = pending && !statuses.includes("live");
      return {
        outboxPending: pending,
        copyToList: asks && (await hasCopyToList(ownerId, platform, args.cardId, await boxedLines())),
      };
    };

    const ebayLinks = await ctx.db
      .query("marketplaceListingLinks")
      .withIndex("by_owner_platform_card_condition", (q) =>
        q.eq("ownerId", ownerId).eq("platform", "ebay").eq("cardId", args.cardId),
      )
      .take(EBAY_LINKS_PER_CARD);
    const ebayStatuses = ebayLinks.map((l) => l.status);
    const ebay = ebayListedOn({ linkStatuses: ebayStatuses, ...(await waiting("ebay", ebayStatuses)) });

    const myslabsLinks = await ctx.db
      .query("myslabsListingLinks")
      .withIndex("by_owner_card_key", (q) => q.eq("ownerId", ownerId).eq("cardId", args.cardId))
      .take(MYSLABS_LINKS_PER_CARD);
    const myslabsStatuses = myslabsLinks.map((l) => l.status);
    const myslabs = myslabsListedOn({ linkStatuses: myslabsStatuses, ...(await waiting("myslabs", myslabsStatuses)) });

    // BSC: nothing else is read for an owner whose BSC sign-in is not syncing (the
    // drain's own gate, `pushesCounts`: one state row per account, not per box), or
    // a card with no BSC link or nothing BSC would push.
    let bsc: "listed" | "queued" | "off" = "off";
    const bscState = await listingStateOf(ctx, ownerId, "bsc");
    const bscSyncing = bscState !== null && pushesCounts(bscState);
    const card = bscSyncing ? await ctx.db.get(args.cardId) : null;
    if (card && carriesPlatformRef(card, "bsc")) {
      const pushable = await pushableBscConditions(ctx, (await boxedLines()).lines, card.selectorOptionId);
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
          sync: record ? bscSyncFactsOf(record) : null,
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
 * NEO-979 — the copy the last sync held on this card for `reason`, so the panel
 * opens that copy's form: a shared title (the default), or (NEO-973) a missing
 * photo or price. From the caller's own sync record; null when it names none,
 * as for a listing that stands for several copies.
 */
export const sharedTitleCopy = query({
  args: {
    cardId: v.id("cardChecklist"),
    platform: v.union(v.literal("ebay"), v.literal("myslabs")),
    reason: v.optional(v.union(v.literal("sharedTitle"), v.literal("noPhoto"), v.literal("noPrice"))),
  },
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
    const reason = args.reason ?? "sharedTitle";
    // A stacked pair (its `detail`) needs splitting, not words: not the copy to open.
    const held = record?.problems.find(
      (p) => p.reason === reason && p.cardId === args.cardId && p.copyId !== undefined && !stackedCopiesOf(p.detail),
    );
    return held?.copyId ?? null;
  },
});
