/**
 * NEO-415 — the eBay half of the per-owner listing drainer.
 *
 * eBay is a CARD-level platform: NB makes one listing per (owner, card,
 * condition bucket) on the collector's own eBay account, keyed by NB's SKU
 * (`NB2-<cardId>-<bucket>`, `lib/ebayListing`). NB is the only truth: the
 * quantity is NB's count of the card in LISTED boxes, the price NB's floor,
 * the text NB's stored title and description, the aspects NB's own facts.
 * Nothing eBay says decides NB behaviour; what NB keeps of eBay is linkage
 * (`marketplaceListingLinks`: offer and listing ids, and what NB last sent).
 *
 * The drain shares NEO-370's machinery (`listingDrain`): the owner lease
 * (`claimDrain`, which for eBay also refuses until the collector's eBay
 * settings are complete, `setupIncomplete`), the per-variant walk of the
 * outbox (`nextOutboxVariant`, `outboxSnapshot`, `claimVariant`,
 * `finishVariant`, seq-guarded clears), the variant's copies
 * (`variantCopiesPage`) and the sync record's counts and problems. Per
 * variant it:
 *
 *   1. folds the owner's copies into targets (`foldEbayTargets`: listed
 *      boxes only, raw only, grouped by card and bucket) and holds back
 *      graded, no-condition, no-price, no-photo and missing-aspect cards;
 *   2. reads NB's link rows for the cards in play (every card of the variant
 *      on a full read: first run or a Sync press; else the queued cards and
 *      the targets), and decides per listing what changed;
 *   3. uploads photos (Media API) for listings whose picture changed
 *      (never on eBay's sandbox, which has no picture upload:
 *      `ebayHasPictureUpload`; there items carry NB's fixed sandbox test
 *      picture, `EBAY_SANDBOX_TEST_PICTURE_URL`, as eBay refuses an item
 *      with none: 25717),
 *      replaces inventory items whose content changed, creates offers for new
 *      listings (adopting an offer eBay already holds for the SKU), replaces
 *      offers whose policies changed, updates price and quantity on live
 *      ones, publishes new and returning listings, and withdraws a live
 *      listing whose count went to 0 (its link goes `ended`; the offer is
 *      kept so the listing is published again when stock returns). A publish
 *      eBay answers 5xx holds only its card, and an existing offer that fails
 *      with 25001 is made again first (NEO-1177, step 6);
 *   4. writes the link rows as each step lands and the variant's summary.
 *
 * NEO-415: the steps it takes (photos, items, offers, publish, withdraw;
 * only those this run needs) are ticked off on the sync record one write
 * each (`listingDrain.ProgressLedger`), and a step eBay stops is said in NB
 * words for that step (`EBAY_STEP_SAYS`); eBay's status and error ids stay
 * in the structured log lines.
 *
 * Only what changed is sent (eBay limits revisions per listing per day). A
 * live listing whose card NB can no longer list at all (no price, no copy
 * with a photo) is withdrawn like a count at zero, and lists again once that
 * is fixed (NEO-973). Every other hold (a photo file NB cannot send, an
 * aspect, the title, the league) leaves a live listing as it is: a hold is
 * "NB can't say", never "zero". Errors are per variant, a dead session or a
 * pause stops the whole drain.
 */
import type { FunctionReturnType } from "convex/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { ebayConditionCodeValidator } from "./schema";
import { copyPhotoObjectKey, copyPhotoTokenOf, MAX_COPY_PHOTO_BYTES } from "./copyPhotos";
import { commonPriceCentsOf } from "./listingGate";
import { parallelsNameThemselvesApplies, titleChainFacts } from "./listingShortName";
import { teamFullName } from "../lib/teams/team-name";
import { isStandingRefusal, refusedStatusOf } from "./lib/listingStuck";
import type { StuckSet } from "./stuckListings";
import { dropStillUpProblems } from "./lib/syncProblemDrop";
import {
  DRAIN_BUDGET_MS,
  EBAY_SETUP_INCOMPLETE_ERROR,
  MAX_STORED_PROBLEMS,
  ProgressLedger,
  defaultFetchPhoto,
  distinctCards,
  newToken,
  settleRows,
  type CopyOut,
  type DrainCtx,
  type DrainOptions,
  type DrainReport,
  type FinishOutcome,
  type StoredProblem,
} from "./listingDrain";
import {
  EBAY_BULK_LIMIT,
  EBAY_DEFAULT_CARD_WEIGHT_OZ,
  EBAY_CARD_CATEGORY_ID,
  EBAY_CARD_CONDITION_DESCRIPTOR,
  EBAY_DESCRIPTOR_VALUE,
  EBAY_LOCALE,
  EBAY_MARKETPLACE_ID,
  EBAY_UNGRADED_CONDITION,
  buildEbayAspects,
  centsToEbayValue,
  contentFingerprint,
  ebayListingText,
  ebayPackageFor,
  foldEbayTargets,
  fulfillmentSlotFor,
  missingRequiredAspects,
  readCategoryAspects,
  type EbayAspectFacts,
  type EbayConditionCode,
  type EbayHold,
  type EbayPackage,
  type EbayTarget,
  assignEbaySkus,
  buildEbaySku,
  ebayCopySkuOf,
  ebayBucketOf,
  EBAY_TITLE_MAX,
} from "./lib/ebayListing";
import { copyListingTitles } from "./lib/copyListingTitle";
import { isDistinctCopy } from "./lib/distinctCopies";
import { hasListingCondition } from "./lib/listingReadiness";
import { listsOnMarketplaces } from "./listingOutbox";
import {
  bulkCreateOffers,
  bulkCreateOrReplaceInventoryItems,
  bulkUpdatePriceQuantity,
  deleteOffer,
  ebayRefusalLine,
  getCardCategoryAspects,
  getOfferBySku,
  isSkuListingDown,
  openEbaySellerSession,
  publishOffer,
  sayEbayFailure,
  updateOffer,
  uploadImage,
  withdrawOffer,
  type EbayErrorDetail,
  type EbayFailure,
  type EbayOfferSeen,
  type EbayResult,
  type EbaySellerSession,
} from "./adapters/ebaySeller";
import { storedProblems } from "../lib/collection/sync-report";
import { autographTypeMissing } from "./lib/autographRule";
import { EBAY_SANDBOX_TEST_PICTURE_URL, ebayHasPictureUpload } from "./lib/ebayEnv";
import { cardTraits } from "./lib/cardAttributes";
import { parseCardThickness } from "./features/deriveCardFeatures";
import { refusalDetail } from "./lib/refusalDetail";
import { EBAY_NO_SHIPPING_SERVICE_REFUSAL } from "../lib/marketplace/listing-copy";
import { tagMapForTokens } from "./lib/attributeTags";
import { ebayCardLeague, newEbayLeagueCache } from "./lib/ebayLeagueCheck";
import { attributeTagEntriesValidator } from "./lib/attributeTagValidators";
import { newAttributeTagReadCache, tagMapForAttributes } from "./lib/attributeTagStore";

// ── Limits ─────────────────────────────────────────────────────────────────

/** Photo uploads one variant makes per run; the rest wait for the next run. */
export const MAX_EBAY_UPLOADS_PER_VARIANT = 40;
/** Cards one facts / links / photos read covers. */
const READ_CHUNK = 100;
/** Link rows one card may have: a shared listing per bucket, and NEO-979's one per distinct copy. */
const EBAY_LINKS_PER_CARD = 500;
/** Cards one links read covers: every card full is 8,000 rows, under the 8,192 a query may return. */
const LINK_CARD_CHUNK = 16;
const MAX_DETAIL = 160;
/** eBay's "an offer already exists for this SKU" (Sell Inventory error 25002). */
const OFFER_EXISTS_ERROR_IDS = new Set([25002]);
/** eBay's refusal of an update to a draft offer it will not take (Sell Inventory error 25604): the offer is deleted and made again. */
const DRAFT_OFFER_STUCK_ERROR_IDS = new Set([25604]);
/** eBay's "A system error has occurred" (Sell Inventory error 25001): on a publish, the offer may need making again (NEO-1177). */
const PUBLISH_SYSTEM_ERROR_ID = 25001;
/**
 * NEO-1177: with no publish landed, this many answered 5xx (their retry
 * included) is eBay down, not one card, and the run stops.
 */
export const EBAY_PUBLISH_OUTAGE_FAILURES = 3;
/** NEO-1177: offers one variant run tries to make again after a publish system error; the rest wait for the next run. */
export const MAX_EBAY_PUBLISH_RECREATES_PER_VARIANT = 10;
/** A picture is re-uploaded when an unused one expires within this long. */
const IMAGE_FRESH_MS = 24 * 60 * 60 * 1000;
/**
 * Offer publishes in flight at once. One publish call per offer, side by
 * side, so the Go live step takes about as long as the slowest one, not the
 * ~9 s eBay's bulk publish took for two offers.
 */
export const EBAY_PUBLISH_CONCURRENCY = 10;

/**
 * Runs `work` over `items` with at most `limit` in flight, in order of
 * start. Once `halted()` says so, no further item starts; those in flight
 * finish.
 */
export async function inPool<T>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<void>,
  halted: () => boolean = () => false,
): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length && !halted()) {
      const item = items[next];
      next += 1;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, worker));
}

type Platform = "ebay";

// ── Reads ──────────────────────────────────────────────────────────────────

const settingsOutValidator = v.object({
  fulfillmentPolicyUnder20Id: v.string(),
  fulfillmentPolicy20PlusId: v.string(),
  paymentPolicyId: v.string(),
  returnPolicyId: v.string(),
  merchantLocationKey: v.string(),
  bestOffer: v.boolean(),
  /** The letter package's weight for cards under $20 (`ebaySellerSettings.cardWeightOz`, absent = 1). */
  cardWeightOz: v.number(),
});
type EbaySettingsOut = typeof settingsOutValidator.type;

/**
 * What one variant's eBay push reads from NB besides copies: its set (the
 * copy index's key), the owner's common price, the owner's eBay settings
 * (complete, or null) and the eBay user id NB binds the seller account by.
 */
export const ebayVariantInput = internalQuery({
  args: { ownerId: v.string(), variantId: v.id("selectorOptions") },
  returns: v.union(
    v.object({ kind: v.literal("gone") }),
    v.object({
      kind: v.literal("ok"),
      setId: v.union(v.id("selectorOptions"), v.null()),
      commonPriceCents: v.union(v.number(), v.null()),
      settings: v.union(settingsOutValidator, v.null()),
      ebayUserId: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    const leaf = await ctx.db.get(args.variantId);
    if (!leaf) return { kind: "gone" as const };
    let setId: Id<"selectorOptions"> | null = null;
    let cursor: Doc<"selectorOptions"> | null = leaf;
    for (let depth = 0; cursor && depth < 16; depth += 1) {
      if (cursor.level === "setName") {
        setId = cursor._id;
        break;
      }
      cursor = cursor.parentId ? await ctx.db.get(cursor.parentId) : null;
    }
    const commonPriceCents = await commonPriceCentsOf(ctx, args.ownerId, args.variantId);
    const row = await ctx.db
      .query("ebaySellerSettings")
      .withIndex("by_owner", (q) => q.eq("ownerId", args.ownerId))
      .unique();
    const settings: EbaySettingsOut | null =
      row &&
      row.fulfillmentPolicyUnder20Id &&
      row.fulfillmentPolicy20PlusId &&
      row.paymentPolicyId &&
      row.returnPolicyId &&
      row.merchantLocationKey &&
      row.location
        ? {
            fulfillmentPolicyUnder20Id: row.fulfillmentPolicyUnder20Id,
            fulfillmentPolicy20PlusId: row.fulfillmentPolicy20PlusId,
            paymentPolicyId: row.paymentPolicyId,
            returnPolicyId: row.returnPolicyId,
            merchantLocationKey: row.merchantLocationKey,
            bestOffer: row.bestOffer !== false,
            cardWeightOz: row.cardWeightOz ?? EBAY_DEFAULT_CARD_WEIGHT_OZ,
          }
        : null;
    const profile = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", args.ownerId))
      .unique();
    return {
      kind: "ok" as const,
      setId,
      commonPriceCents,
      settings,
      ebayUserId: profile?.marketplaceAccountIds?.ebayUserId ?? null,
    };
  },
});

/** Every card id of a variant (ids only), paged. */
export const ebayVariantCardIdsPage = internalQuery({
  args: { variantId: v.id("selectorOptions"), cursor: v.union(v.string(), v.null()) },
  returns: v.object({ cardIds: v.array(v.id("cardChecklist")), cursor: v.string(), isDone: v.boolean() }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", args.variantId))
      .paginate({ numItems: 500, cursor: args.cursor });
    return { cardIds: page.page.map((c) => c._id), cursor: page.continueCursor, isDone: page.isDone };
  },
});

const linkOutValidator = v.object({
  linkId: v.id("marketplaceListingLinks"),
  cardId: v.id("cardChecklist"),
  conditionCode: ebayConditionCodeValidator,
  sku: v.string(),
  offerId: v.union(v.string(), v.null()),
  listingId: v.union(v.string(), v.null()),
  status: v.union(v.literal("draft"), v.literal("live"), v.literal("ended")),
  copyId: v.union(v.id("collectionCopies"), v.null()),
  photoCopyId: v.union(v.id("collectionCopies"), v.null()),
  pushed: v.union(
    v.object({
      quantity: v.number(),
      priceCents: v.number(),
      fulfillmentPolicyId: v.string(),
      paymentPolicyId: v.string(),
      returnPolicyId: v.string(),
      bestOffer: v.boolean(),
      contentHash: v.string(),
    }),
    v.null(),
  ),
  images: v.array(v.object({ url: v.string(), photoToken: v.string(), expiresAt: v.optional(v.number()) })),
  /** NEO-982: flagged as stuck (`stuckListings`). */
  stuck: v.boolean(),
});
type LinkOut = typeof linkOutValidator.type;

function linkOutOf(row: Doc<"marketplaceListingLinks">): LinkOut {
  return {
    linkId: row._id,
    cardId: row.cardId,
    conditionCode: row.conditionCode,
    sku: row.sku,
    offerId: row.offerId ?? null,
    listingId: row.listingId ?? null,
    status: row.status,
    copyId: row.copyId ?? null,
    photoCopyId: row.photoCopyId ?? null,
    pushed: row.pushed ?? null,
    images: row.images ?? [],
    stuck: row.stuck !== undefined,
  };
}

/** The owner's eBay link rows for some cards (every bucket). */
export const ebayLinksForCards = internalQuery({
  args: { ownerId: v.string(), cardIds: v.array(v.id("cardChecklist")) },
  returns: v.array(linkOutValidator),
  handler: async (ctx, args) => {
    const out: LinkOut[] = [];
    for (const cardId of args.cardIds.slice(0, LINK_CARD_CHUNK)) {
      const rows = await ctx.db
        .query("marketplaceListingLinks")
        .withIndex("by_owner_platform_card_condition", (q) =>
          q.eq("ownerId", args.ownerId).eq("platform", "ebay").eq("cardId", cardId),
        )
        .take(EBAY_LINKS_PER_CARD);
      for (const row of rows) out.push(linkOutOf(row));
    }
    return out;
  },
});

/**
 * NEO-979 — the owner's eBay link rows by SKU. A distinct copy's SKU names the
 * copy, not the card, so after Change version its row still says the old card.
 */
export const ebayLinksForSkus = internalQuery({
  args: { ownerId: v.string(), skus: v.array(v.string()) },
  returns: v.array(linkOutValidator),
  handler: async (ctx, args) => {
    const out: LinkOut[] = [];
    for (const sku of args.skus.slice(0, READ_CHUNK)) {
      const row = await ctx.db
        .query("marketplaceListingLinks")
        .withIndex("by_owner_platform_sku", (q) => q.eq("ownerId", args.ownerId).eq("platform", "ebay").eq("sku", sku))
        .first();
      if (row) out.push(linkOutOf(row));
    }
    return out;
  },
});

const movedListingValidator = v.object({
  sku: v.string(),
  cardId: v.id("cardChecklist"),
  copyId: v.id("collectionCopies"),
  conditionCode: ebayConditionCodeValidator,
});

/**
 * NEO-979 — files a copy's listing under the card its copy is on now (Change
 * version), so that card's runs read it. It writes `cardId` and nothing else.
 */
export const refileEbayLinks = internalMutation({
  args: {
    ownerId: v.string(),
    moves: v.array(v.object({ linkId: v.id("marketplaceListingLinks"), cardId: v.id("cardChecklist") })),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const move of args.moves.slice(0, 200)) {
      const row = await ctx.db.get(move.linkId);
      if (row && row.ownerId === args.ownerId && row.cardId !== move.cardId) {
        await ctx.db.patch(row._id, { cardId: move.cardId });
      }
    }
    return null;
  },
});

async function refileEbayMoves(
  ctx: DrainCtx,
  ownerId: string,
  moves: Array<{ linkId: Id<"marketplaceListingLinks">; cardId: Id<"cardChecklist"> }>,
): Promise<void> {
  for (let i = 0; i < moves.length; i += 200) {
    await ctx.runMutation(internal.listingDrainEbay.refileEbayLinks, { ownerId, moves: moves.slice(i, i + 200) });
  }
}

/**
 * NEO-979 — which of these copy listings (their SKUs) now belong to their copy
 * on another card (Change version): the old card's run must not withdraw them.
 * Only a copy that still lists by itself under that very SKU; the new card's
 * run revises the listing.
 */
export const ebayCopyListingsToKeep = internalQuery({
  args: { ownerId: v.string(), listings: v.array(movedListingValidator) },
  returns: v.array(v.object({ sku: v.string(), cardId: v.id("cardChecklist") })),
  handler: async (ctx, args) => {
    const keep: Array<{ sku: string; cardId: Id<"cardChecklist"> }> = [];
    for (const listing of args.listings.slice(0, READ_CHUNK)) {
      const copy = await ctx.db.get(listing.copyId);
      if (!copy || copy.ownerId !== args.ownerId || copy.quantity < 1 || copy.grading !== undefined) continue;
      if (copy.condition === undefined || !hasListingCondition(copy.condition) || ebayBucketOf(copy.condition) !== listing.conditionCode) continue;
      const cardId = ctx.db.normalizeId("cardChecklist", copy.cardId);
      if (cardId === null || cardId === listing.cardId) continue;
      const home = await ctx.db.get(copy.homeId);
      if (!home || home.ownerId !== args.ownerId || !listsOnMarketplaces(home)) continue;
      const card = await ctx.db.get(cardId);
      if (!card || !isDistinctCopy({ graded: false, serialNumber: copy.serialNumber, printRun: card.printRun })) continue;
      keep.push({ sku: listing.sku, cardId });
    }
    return keep;
  },
});

/**
 * The live listings a run may withdraw: without those that followed their copy
 * to another card. Those are filed under that card here, or a copy that leaves
 * before the new card's run would keep its listing up.
 */
async function withoutMovedCopyListings(ctx: DrainCtx, ownerId: string, live: LinkOut[]): Promise<LinkOut[]> {
  const asked = live.flatMap((l) =>
    l.copyId !== null && l.sku === ebayCopySkuOf(l.copyId, l.conditionCode)
      ? [{ sku: l.sku, cardId: l.cardId, copyId: l.copyId, conditionCode: l.conditionCode }]
      : [],
  );
  const keep = new Map<string, Id<"cardChecklist">>();
  for (let i = 0; i < asked.length; i += READ_CHUNK) {
    const listings = asked.slice(i, i + READ_CHUNK);
    for (const kept of await ctx.runQuery(internal.listingDrainEbay.ebayCopyListingsToKeep, { ownerId, listings })) {
      keep.set(kept.sku, kept.cardId);
    }
  }
  await refileEbayMoves(
    ctx,
    ownerId,
    live.flatMap((l) => {
      const cardId = keep.get(l.sku);
      return cardId === undefined ? [] : [{ linkId: l.linkId, cardId }];
    }),
  );
  return live.filter((l) => !keep.has(l.sku));
}

const cardFactsValidator = v.object({
  cardId: v.id("cardChecklist"),
  listingTitle: v.string(),
  listingDescription: v.optional(v.string()),
  facts: v.object({
    sport: v.optional(v.string()),
    playerNames: v.array(v.string()),
    teamNames: v.array(v.string()),
    season: v.optional(v.string()),
    manufacturer: v.optional(v.string()),
    manufacturerBrandUnknown: v.optional(v.boolean()),
    setName: v.optional(v.string()),
    insertName: v.optional(v.string()),
    league: v.optional(v.string()),
    cardNumber: v.string(),
    parallelName: v.optional(v.string()),
    attributes: v.optional(v.array(v.string())),
    // NEO-743: the card-tag vocabulary's word on this card's chips (its chips and names, a tag with neither left out).
    attributeTags: v.optional(attributeTagEntriesValidator),
    autographed: v.optional(v.string()),
    // NEO-773: the card's own `features.cardThickness` (whole points, as stored).
    cardThickness: v.optional(v.string()),
    cardVariation: v.optional(v.string()),
    variationOfCardId: v.optional(v.string()),
    cardError: v.optional(v.string()),
    printRun: v.optional(v.number()),
    // NEO-714: a known print run that is not serial numbered.
    unnumberedPrintRun: v.optional(v.number()),
  }),
  /** NEO-569: no league on the card while its sport has some (`ebayLeagueMissing`): the drain holds it `noLeague`. */
  noLeague: v.optional(v.literal(true)),
  /** NEO-978: AU with no known type (`autographTypeMissing`): the drain holds it `noAutographType`. */
  noAutographType: v.optional(v.literal(true)),
});
type CardFacts = typeof cardFactsValidator.type;

/**
 * NB's facts for some cards: the stored listing title and description, and
 * the aspect facts (the card's own features, players and teams, and its
 * chain's set, brand and insert, read the way the title generator reads
 * them: `listingShortName.titleChainFacts`). All NB data.
 *
 * NEO-569: the card's own league (`cardChecklist.leagueId`, abbreviation
 * else name) and whether it is missing one its sport could give it. A sport
 * "has leagues" when one `leagues` row names it (one indexed read per sport).
 */
export const ebayCardFacts = internalQuery({
  args: { cardIds: v.array(v.id("cardChecklist")) },
  returns: v.array(cardFactsValidator),
  handler: async (ctx, args) => {
    const chains = new Map<string, { setName?: string; manufacturer?: Doc<"selectorOptions">; insertName?: string; parallelLeaf?: string }>();
    const chainOf = async (leafId: Id<"selectorOptions">) => {
      const known = chains.get(leafId);
      if (known) return known;
      const rows: Array<Doc<"selectorOptions">> = [];
      let cursor: Doc<"selectorOptions"> | null = await ctx.db.get(leafId);
      for (let depth = 0; cursor && depth < 16; depth += 1) {
        rows.push(cursor);
        cursor = cursor.parentId ? await ctx.db.get(cursor.parentId) : null;
      }
      const facts = titleChainFacts(rows);
      const setNameRow = rows.find((r) => r.level === "setName");
      const manufacturer = rows.find((r) => r.level === "manufacturer");
      const out = {
        ...(setNameRow ? { setName: setNameRow.value } : {}),
        ...(manufacturer ? { manufacturer } : {}),
        // NEO-619 — a parallel whose insert has "Parallels name themselves" on
        // names itself in the title, so the Insert Set aspect is left off too
        // (the same question `titleChainFacts` asks; `insertNameValue` itself
        // is unchanged for its other readers).
        ...(facts.insertIsRole && facts.insertNameValue && !parallelsNameThemselvesApplies(rows)
          ? { insertName: facts.insertNameValue }
          : {}),
        ...(facts.parallelLeafValue ? { parallelLeaf: facts.parallelLeafValue } : {}),
      };
      chains.set(leafId, out);
      return out;
    };
    const tagCache = newAttributeTagReadCache();
    const sports = new Map<string, Doc<"selectorOptions"> | null>();
    const leagueCache = newEbayLeagueCache();
    const out: CardFacts[] = [];
    for (const cardId of args.cardIds.slice(0, READ_CHUNK)) {
      const card = await ctx.db.get(cardId);
      if (!card) continue;
      const chain = await chainOf(card.selectorOptionId);
      if (!sports.has(card.sportId)) sports.set(card.sportId, await ctx.db.get(card.sportId));
      const playerNames: string[] = [];
      for (const id of (card.playerIds ?? []).slice(0, 10)) {
        const player = await ctx.db.get(id);
        if (player) playerNames.push(player.name);
      }
      const teamNames: string[] = [];
      for (const id of (card.teamOnCardIds ?? []).slice(0, 10)) {
        const team = await ctx.db.get(id);
        if (team) teamNames.push(teamFullName(team));
      }
      const { league, noLeague } = await ebayCardLeague(ctx, card, sports.get(card.sportId), leagueCache);
      // NEO-743 — the card-tag vocabulary for a card with a chip the code does
      // not name: read once per call, through its one reader.
      const cardTags = tagMapForTokens(
        await tagMapForAttributes(ctx, card.attributes, tagCache),
        cardTraits({ attributes: card.attributes }).other,
      );
      const features = card.features ?? {};
      const parallel = features.parallelName?.trim() ? features.parallelName : chain.parallelLeaf;
      const sport = sports.get(card.sportId)?.value;
      out.push({
        cardId,
        listingTitle: card.listingTitle,
        ...(card.listingDescription !== undefined ? { listingDescription: card.listingDescription } : {}),
        facts: {
          ...(sport ? { sport } : {}),
          playerNames,
          teamNames,
          ...(features.season ? { season: features.season } : {}),
          ...(features.manufacturer ? { manufacturer: features.manufacturer } : chain.manufacturer ? { manufacturer: chain.manufacturer.value } : {}),
          ...(chain.manufacturer?.metadata?.isBrandUnknown === true ? { manufacturerBrandUnknown: true } : {}),
          ...(chain.setName ? { setName: chain.setName } : {}),
          ...(chain.insertName ? { insertName: chain.insertName } : {}),
          ...(league !== undefined ? { league } : {}),
          cardNumber: card.cardNumber,
          ...(parallel ? { parallelName: parallel } : {}),
          ...(card.attributes?.length ? { attributes: card.attributes } : {}),
          ...(cardTags.length > 0 ? { attributeTags: cardTags } : {}),
          ...(features.autographed ? { autographed: features.autographed } : {}),
          ...(features.cardThickness ? { cardThickness: features.cardThickness } : {}),
          ...(card.cardVariation ? { cardVariation: card.cardVariation } : {}),
          ...(card.variationOfCardId ? { variationOfCardId: card.variationOfCardId } : {}),
          ...(card.cardError ? { cardError: card.cardError } : {}),
          ...(typeof card.printRun === "number" ? { printRun: card.printRun } : {}),
          ...(typeof card.unnumberedPrintRun === "number"
            ? { unnumberedPrintRun: card.unnumberedPrintRun }
            : {}),
        },
        ...(noLeague ? { noLeague: true as const } : {}),
        ...(autographTypeMissing(card) ? { noAutographType: true as const } : {}),
      });
    }
    return out;
  },
});

/** The live front and back photos of some copies (object keys; no cap beyond the chunk). */
export const ebayCopyPhotos = internalQuery({
  args: { ownerId: v.string(), copyIds: v.array(v.id("collectionCopies")) },
  returns: v.array(
    v.object({
      copyId: v.id("collectionCopies"),
      side: v.union(v.literal("front"), v.literal("back")),
      key: v.string(),
      contentType: v.union(v.literal("image/jpeg"), v.literal("image/webp")),
      imageBytes: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    const out = [];
    for (const copyId of args.copyIds.slice(0, READ_CHUNK)) {
      const photos = await ctx.db
        .query("collectionCopyPhotos")
        .withIndex("by_copy_and_status", (q) => q.eq("copyId", copyId).eq("status", "live"))
        .take(2);
      for (const photo of photos) {
        if (photo.ownerId !== args.ownerId) continue;
        out.push({
          copyId,
          side: photo.side,
          key: copyPhotoObjectKey(photo.token, "image", photo.contentType),
          contentType: photo.contentType,
          imageBytes: photo.imageBytes,
        });
      }
    }
    return out;
  },
});

/**
 * NEO-982 — after a copy write, takes the "too many" flag (`stuck` kind
 * `over`) off each of these cards' listings that now offers no more than NB
 * has to sell there, so the warning goes without a Sync (scheduled by
 * `listingOutbox.scheduleOverRecheck`). The count is the drain's: its copies
 * read, its fold, its SKU hand-out, and only a listing NB can list
 * (`ebayCanList`), as its own clearing does. No such count, no clearing. An
 * `up` flag is never touched, nor anything on eBay's side: the card is already
 * queued, so the next Sync sends the count.
 */
export const recheckOverListings = internalMutation({
  args: { ownerId: v.string(), cardIds: v.array(v.id("cardChecklist")) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const { ownerId } = args;
    for (const cardId of args.cardIds) {
      const rows = await ctx.db
        .query("marketplaceListingLinks")
        .withIndex("by_owner_platform_card_condition", (q) =>
          q.eq("ownerId", ownerId).eq("platform", "ebay").eq("cardId", cardId),
        )
        .take(EBAY_LINKS_PER_CARD);
      const over = rows.filter((r) => r.status === "live" && r.stuck?.kind === "over");
      if (over.length === 0) continue;
      // A card that's gone reads as `up` (`stuckListings`): NB holds none of it.
      const card = await ctx.db.get(cardId);
      if (!card) continue;
      const variantId = card.selectorOptionId;
      const input: FunctionReturnType<typeof internal.listingDrainEbay.ebayVariantInput> = await ctx.runQuery(
        internal.listingDrainEbay.ebayVariantInput,
        { ownerId, variantId },
      );
      if (input.kind === "gone") continue;
      const now: FunctionReturnType<typeof internal.listingDrain.withdrawalRecheckInput> = await ctx.runQuery(
        internal.listingDrain.withdrawalRecheckInput,
        { ownerId, setId: input.setId, variantId, cardIds: [cardId] },
      );
      const { targets } = foldEbayTargets({ copies: now.copies, commonPriceCents: now.commonPriceCents });
      const { photosByCopy, readPhotos } = ebayPhotoReader(ctx, ownerId);
      const links = new Map(rows.map((r): [string, LinkOut] => [r.sku, linkOutOf(r)]));
      await handOutEbaySkus(ctx, { ownerId, targets, copies: now.copies, links, photosByCopy, readPhotos });
      const counts = new Map(targets.filter(ebayCanList).map((t) => [t.sku, t.quantity]));
      // An unflagged live listing offering more than its own count may still be offering the
      // copy that made a flagged one's count up (its condition changed, or its serial number
      // was cleared), so the warning stays until that one is sent. What a live listing with no
      // `pushed` offers is unknown: it keeps the warning too.
      const stillOffered = rows.some(
        (r) =>
          r.status === "live" &&
          r.stuck === undefined &&
          (r.pushed === undefined || r.pushed.quantity > (counts.get(r.sku) ?? 0)),
      );
      if (stillOffered) continue;
      const cleared = over.filter((row) => {
        const count = counts.get(row.sku);
        return count !== undefined && row.pushed !== undefined && row.pushed.quantity <= count;
      });
      if (cleared.length === 0) continue;
      for (const row of cleared) await ctx.db.patch(row._id, { stuck: undefined });
      // The set's stored "wouldn't lower it" line goes with the card's last stuck eBay listing.
      const stillStuck = rows.some((r) => r.status === "live" && r.stuck !== undefined && !cleared.includes(r));
      if (!stillStuck) await dropStillUpProblems(ctx, ownerId, card, "ebay", Date.now());
    }
    return null;
  },
});

/**
 * NEO-979 — whose photo each of these tokens is, for a link last pushed before
 * it recorded that (`photoCopyId`). Any status: a replaced or detached row
 * still says which copy it was. A token with no row left says nothing.
 */
export const ebayPhotoOwners = internalQuery({
  args: { ownerId: v.string(), tokens: v.array(v.string()) },
  returns: v.array(v.object({ token: v.string(), copyId: v.id("collectionCopies") })),
  handler: async (ctx, args) => {
    const out: Array<{ token: string; copyId: Id<"collectionCopies"> }> = [];
    for (const token of args.tokens.slice(0, READ_CHUNK)) {
      const photo = await ctx.db
        .query("collectionCopyPhotos")
        .withIndex("by_token", (q) => q.eq("token", token))
        .first();
      if (photo && photo.ownerId === args.ownerId) out.push({ token, copyId: photo.copyId });
    }
    return out;
  },
});

// ── Writes ─────────────────────────────────────────────────────────────────

const linkWriteValidator = v.object({
  cardId: v.id("cardChecklist"),
  conditionCode: ebayConditionCodeValidator,
  sku: v.string(),
  /** NEO-979: the distinct copy the listing is for; set once, never cleared. */
  copyId: v.optional(v.id("collectionCopies")),
  /** NEO-979: the copy whose photos were sent. */
  photoCopyId: v.optional(v.id("collectionCopies")),
  /** null clears the stored offer id (a draft offer eBay no longer holds). */
  offerId: v.optional(v.union(v.string(), v.null())),
  listingId: v.optional(v.string()),
  /** The listing id a republish just replaced; kept in `previousListingIds` so a late sale on it still routes. */
  retiredListingId: v.optional(v.string()),
  status: v.union(v.literal("draft"), v.literal("live"), v.literal("ended")),
  /** null clears what was pushed (a withdrawn listing keeps it: pass it again). */
  pushed: v.optional(
    v.object({
      quantity: v.number(),
      priceCents: v.number(),
      fulfillmentPolicyId: v.string(),
      paymentPolicyId: v.string(),
      returnPolicyId: v.string(),
      bestOffer: v.boolean(),
      contentHash: v.string(),
    }),
  ),
  images: v.optional(v.array(v.object({ url: v.string(), photoToken: v.string(), expiresAt: v.optional(v.number()) }))),
});
type LinkWrite = typeof linkWriteValidator.type;

/** Earlier listing ids one link remembers (`marketplaceListingLinks.previousListingIds`). */
const MAX_PREVIOUS_LISTING_IDS = 5;

/**
 * Upserts link rows (one per owner, eBay and SKU). Only the run
 * holding the owner's drain lease writes; a run that lost it writes nothing.
 * A field absent on a write keeps the stored value.
 */
export const recordEbayLinks = internalMutation({
  args: { ownerId: v.string(), leaseToken: v.string(), links: v.array(linkWriteValidator) },
  returns: v.object({ written: v.number() }),
  handler: async (ctx, args) => {
    const state = await ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", args.ownerId).eq("platform", "ebay"))
      .unique();
    // A listing NB made on eBay must stay linked even if the run lost its
    // lease mid-step (product invariant 5): the ids are recorded regardless,
    // only a row the run does not own is never created from nothing.
    const leaseHeld = state?.drainLeaseToken === args.leaseToken;
    const now = Date.now();
    let written = 0;
    for (const link of args.links.slice(0, 200)) {
      const existing = await ctx.db
        .query("marketplaceListingLinks")
        .withIndex("by_owner_platform_sku", (q) =>
          q.eq("ownerId", args.ownerId).eq("platform", "ebay").eq("sku", link.sku),
        )
        .unique();
      const previous = existing?.previousListingIds ?? [];
      const retired =
        link.retiredListingId !== undefined &&
        link.retiredListingId !== (link.listingId ?? existing?.listingId) &&
        !previous.includes(link.retiredListingId)
          ? { previousListingIds: [link.retiredListingId, ...previous].slice(0, MAX_PREVIOUS_LISTING_IDS) }
          : {};
      const fields = {
        sku: link.sku,
        status: link.status,
        // A copy's listing follows the copy to another card (Change version keeps its id).
        cardId: link.cardId,
        conditionCode: link.conditionCode,
        ...(link.copyId !== undefined ? { copyId: link.copyId } : {}),
        ...retired,
        ...(link.photoCopyId !== undefined ? { photoCopyId: link.photoCopyId } : {}),
        ...(link.listingId !== undefined ? { listingId: link.listingId } : {}),
        ...(link.pushed !== undefined ? { pushed: link.pushed } : {}),
        ...(link.images !== undefined ? { images: link.images } : {}),
        lastPushedAt: now,
        lastUpdated: now,
      };
      if (existing) {
        // NEO-982: a push or a take-down that landed ends the "stuck" mark.
        const landed = link.status === "ended" || link.pushed !== undefined;
        await ctx.db.patch(existing._id, {
          ...fields,
          ...(link.offerId === undefined ? {} : { offerId: link.offerId ?? undefined }),
          ...(landed ? { stuck: undefined } : {}),
        });
      } else if (leaseHeld || (link.offerId !== undefined && link.offerId !== null)) {
        await ctx.db.insert("marketplaceListingLinks", {
          ownerId: args.ownerId,
          platform: "ebay",
          ...(link.offerId ? { offerId: link.offerId } : {}),
          ...fields,
        });
      } else {
        continue;
      }
      written += 1;
    }
    return { written };
  },
});

/**
 * NEO-1177 — takes a link's offer id off, or puts it back, and touches nothing
 * else: no listing ids, no status. Only the run holding the drain, and only
 * where the stored offer id is still the expected one (null: none). A live
 * link's offer id is never taken off. Returns whether it wrote.
 */
export const setEbayLinkOffer = internalMutation({
  args: {
    ownerId: v.string(),
    leaseToken: v.string(),
    sku: v.string(),
    expected: v.union(v.string(), v.null()),
    offerId: v.union(v.string(), v.null()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const state = await ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", args.ownerId).eq("platform", "ebay"))
      .unique();
    if (state?.drainLeaseToken !== args.leaseToken) return false;
    const row = await ctx.db
      .query("marketplaceListingLinks")
      .withIndex("by_owner_platform_sku", (q) => q.eq("ownerId", args.ownerId).eq("platform", "ebay").eq("sku", args.sku))
      .unique();
    if (!row || (row.offerId ?? null) !== args.expected) return false;
    if (args.offerId === null && row.status === "live") return false;
    await ctx.db.patch(row._id, { offerId: args.offerId ?? undefined, lastUpdated: Date.now() });
    return true;
  },
});

/**
 * NEO-979 — says which copy each listing is for, once. It writes `copyId` and
 * nothing else: the run's read of status and times may be behind.
 */
export const claimEbayLinkCopies = internalMutation({
  args: {
    ownerId: v.string(),
    claims: v.array(v.object({ linkId: v.id("marketplaceListingLinks"), copyId: v.id("collectionCopies") })),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const claim of args.claims.slice(0, 200)) {
      const row = await ctx.db.get(claim.linkId);
      if (row && row.ownerId === args.ownerId && row.copyId === undefined) {
        await ctx.db.patch(row._id, { copyId: claim.copyId });
      }
    }
    return null;
  },
});

// ── The drain ──────────────────────────────────────────────────────────────

type VariantResult =
  | { kind: "ok" }
  | { kind: "error" }
  | { kind: "skipped" }
  | { kind: "stop"; failure: EbayFailure }
  | { kind: "off" }
  | { kind: "sellerConflict" };

/** What one run learns once and reuses across variants. */
interface RunState {
  session: EbaySellerSession | null;
  sessionFailure: EbayFailure | null;
  aspects: { required: string[]; maxLengths: Map<string, number> } | null;
  aspectsFailure: EbayFailure | null;
  boundAccount: string | null;
}

const STOPPING: ReadonlySet<EbayFailure["kind"]> = new Set(["signed_out", "paused", "no_token", "notConfigured"]);

/** The eBay steps a variant run takes, in order (`marketplaceListingSyncs.progress`). */
type EbayStep = "photos" | "items" | "offers" | "publish" | "withdraw";

/**
 * NEO-415 — what the Sync status tab says when eBay stops a whole step:
 * which step, and what the seller can do. `refused` is eBay saying no (a
 * 4xx); `busy` is eBay busy, slow, unreachable or unreadable. eBay's status,
 * operation and error ids stay in the structured log lines, never here.
 */
export const EBAY_STEP_SAYS: Record<EbayStep | "aspects", { refused: string; busy: string }> = {
  aspects: {
    refused: "eBay wouldn't say what a sports card listing needs, so nothing in this set went up. Press Sync to try again in a bit.",
    busy: "eBay's not answering about what a card listing needs right now. This set goes up on the next sync, or press Sync.",
  },
  photos: {
    refused: "eBay turned down this set's card photos, so nothing new went up. Check the photos on these cards, then press Sync.",
    busy: "eBay's photo upload isn't answering right now. These cards go up on the next sync, or press Sync.",
  },
  items: {
    refused: "eBay turned down the card details for this set, so nothing new went up. Press Sync to try again; if it keeps happening, let us know.",
    busy: "eBay wasn't taking card details just now. This set goes up on the next sync, or press Sync.",
  },
  offers: {
    refused: "eBay turned down this set's prices and policies. Check your shipping, payment and returns picks in Profile → Credentials → eBay, then press Sync.",
    busy: "eBay wasn't taking prices just now. This set catches up on the next sync, or press Sync.",
  },
  // Said when a publish stops the run. A 5xx on a card or two does not: those
  // cards are held by themselves (`EBAY_PUBLISH_SYSTEM_ERROR`, NEO-1177).
  publish: {
    refused: "eBay wouldn't put this set's listings live.",
    busy: "eBay wasn't putting listings live just now. They go up on the next sync, or press Sync.",
  },
  withdraw: {
    refused: "eBay wouldn't take down the listings that sold out here. Press Sync to try again, or end them in eBay's Seller Hub.",
    busy: "eBay wasn't taking listings down just now. NeonBinder tries again on the next sync, or press Sync.",
  },
};

/**
 * One card eBay turned down, by step (shown after "eBay turned this one
 * down."). The fallback: shown only when eBay's own refusal carried no
 * readable text (NEO-762). eBay's error ids never reach the card.
 */
export const EBAY_CARD_REJECTED: Record<EbayStep, string> = {
  photos: "Its photos didn't go through. Check them on the card, then press Sync.",
  items: "Its card details (title, photos or facts) didn't pass. Check the card, then press Sync.",
  offers: "Its price or your eBay shipping, payment and returns picks didn't pass. Check them in Profile → Credentials → eBay, then press Sync.",
  publish: "It didn't go live.",
  withdraw: "eBay didn't take NeonBinder's zero for this listing.",
};

/**
 * NEO-1177 — one card whose publish eBay answered with a server error (5xx),
 * retry included (shown after "eBay turned this one down."). It holds that
 * card alone, and the card's queued row stays for the next run.
 */
export const EBAY_PUBLISH_SYSTEM_ERROR =
  "eBay had a system error putting it live. It's not your card. NeonBinder tries again on the next sync.";

/**
 * The refusals eBay has actually been seen to return, by step then error id,
 * with NB's own sentence for each (NEO-762). Jason, 2026-12-09: a refusal gets
 * NB's wording only if a marketplace actually returned it; every other refusal
 * shows eBay's own sanitised line (`ebayRefusalLine`), else the step sentence
 * above. Keyed on eBay's numeric error id, never on its text.
 *
 * 25007 on publish: the sandbox's `publish #refused` answer was a 400 with
 * errorId 25007 (a fulfillment policy with no shipping service;
 * `services/fake-bsc/CONTRACT.md`, eBay publish refusals).
 */
export const EBAY_OBSERVED_REFUSALS: Partial<Record<EbayStep, Readonly<Record<number, string>>>> = {
  publish: {
    25007: EBAY_NO_SHIPPING_SERVICE_REFUSAL,
  },
};

/** A step's failure in NB words: the adapter's own sentences for a session or pause; the step's for the rest. */
export function sayEbayStepFailure(step: EbayStep | "aspects", failure: EbayFailure): string {
  const says = EBAY_STEP_SAYS[step];
  if (failure.kind === "timeout" || failure.kind === "network") return says.busy;
  return sayEbayFailure(failure, says.refused, says.busy);
}

/**
 * A picture upload eBay refused for that card's file: a 400 (the Media API's
 * own refusals, too large, too many pixels or an unsupported format, are
 * 400s). Every other failure is about eBay or the account, not the picture.
 */
export function photoRefused(failure: EbayFailure): boolean {
  return failure.kind === "http" && failure.httpStatus === 400;
}

function rejectedDetail(
  step: EbayStep,
  errorIds: readonly number[],
  errors: readonly EbayErrorDetail[] = [],
  /** The offer's fulfillment policy, when the step was its publish (a 25007 names that policy). */
  fulfillmentPolicyId?: string,
): string {
  // eBay's numeric ids and, from a bulk entry, its redacted text and
  // parameters (`ebayErrorDetailsOf`) go to the log. A single call's text is
  // already on its own `ebay_seller_error` line. The sync record gets, in
  // order: NB's sentence for a refusal eBay has been seen to return
  // (`EBAY_OBSERVED_REFUSALS`, by error id), else eBay's own sanitised line
  // (`ebayRefusalLine`), else the step sentence (NEO-762).
  console.log(
    JSON.stringify({
      msg: "ebay_listing_rejected",
      platform: "ebay",
      operation: step,
      errorIds: errorIds.slice(0, 5),
      ...(errors.length > 0 ? { errors: errors.slice(0, 5) } : {}),
      ...(fulfillmentPolicyId ? { fulfillmentPolicyId: fulfillmentPolicyId.slice(0, 64) } : {}),
    }),
  );
  const observed = EBAY_OBSERVED_REFUSALS[step];
  const known = observed ? errorIds.find((id) => observed[id] !== undefined) : undefined;
  if (observed && known !== undefined) return observed[known].slice(0, MAX_DETAIL);
  return refusalDetail(ebayRefusalLine(errors), MAX_DETAIL) ?? EBAY_CARD_REJECTED[step].slice(0, MAX_DETAIL);
}

const SELLER_CONFLICT_ERROR =
  "This eBay seller account already lists from another NeonBinder account, so NeonBinder stopped listing from this one.";
const STOPPED_ERROR = "Listing on eBay stopped part-way through (eBay was disconnected).";

/**
 * The eBay drain (`listingDrain.drainOwnerImpl` dispatches here). Same
 * shape as the BSC one: claim the owner, walk variants until the budget runs
 * out, release (rescheduling when work remains).
 */
export async function drainEbayOwnerImpl(
  ctx: DrainCtx,
  args: { ownerId: string; platform: Doc<"listingOutbox">["platform"]; fullVariantIds?: Array<Id<"selectorOptions">>; kickToken?: string },
  opts: DrainOptions = {},
): Promise<DrainReport> {
  const platform: Platform = "ebay";
  const now = opts.now ?? Date.now;
  const budgetMs = opts.budgetMs ?? DRAIN_BUDGET_MS;
  const startedAt = now();
  const leaseToken = newToken();
  const report: DrainReport = { claimed: false, variants: [], stoppedFor: "done" };

  const claim = await ctx.runMutation(internal.listingDrain.claimDrain, {
    ownerId: args.ownerId,
    platform,
    leaseToken,
    ...(args.fullVariantIds ? { fullVariantIds: args.fullVariantIds } : {}),
    ...(args.kickToken !== undefined ? { kickToken: args.kickToken } : {}),
  });
  if (!claim.claimed) {
    report.stoppedFor =
      claim.reason === "noCredentials"
        ? "noCredentials"
        : claim.reason === "needsReauth"
          ? "needsReauth"
          : claim.reason === "setupIncomplete"
            ? "setupIncomplete"
            : "notClaimed";
    return report;
  }
  report.claimed = true;

  const run: RunState = { session: null, sessionFailure: null, aspects: null, aspectsFailure: null, boundAccount: null };
  let next: "continue" | "done" | "stop" = "done";
  const fullQueue = [...new Set(args.fullVariantIds ?? [])];
  try {
    const done = new Set<string>();
    let afterVariantId: Id<"selectorOptions"> | undefined;
    for (;;) {
      if (now() - startedAt >= budgetMs) {
        report.stoppedFor = "budget";
        next = "continue";
        break;
      }
      let variantId: Id<"selectorOptions"> | null;
      let full = false;
      if (fullQueue.length > 0) {
        variantId = fullQueue.shift() ?? null;
        full = true;
      } else {
        variantId = await ctx.runQuery(internal.listingDrain.nextOutboxVariant, {
          ownerId: args.ownerId,
          platform,
          ...(afterVariantId ? { afterVariantId } : {}),
        });
        if (variantId === null) break;
        afterVariantId = variantId;
        if (done.has(variantId)) continue;
      }
      if (variantId === null) continue;
      done.add(variantId);
      const result = await syncEbayVariant(ctx, { ownerId: args.ownerId, variantId, full, leaseToken }, run, opts);
      report.variants.push({ variantId, result: result.kind === "stop" ? "stop" : result.kind });
      if (result.kind === "sellerConflict") {
        report.stoppedFor = "sellerConflict";
        next = "stop";
        fullQueue.length = 0;
        break;
      }
      if (result.kind === "off") {
        report.stoppedFor = "listingOff";
        fullQueue.length = 0;
        break;
      }
      if (result.kind === "stop") {
        report.stoppedFor =
          result.failure.kind === "paused"
            ? "paused"
            : result.failure.kind === "no_token"
              ? "noToken"
              : result.failure.kind === "notConfigured"
                ? "notConfigured"
                : "signedOut";
        next = "stop";
        if (full) fullQueue.unshift(variantId);
        break;
      }
    }
  } finally {
    await ctx.runMutation(internal.listingDrain.releaseDrain, {
      ownerId: args.ownerId,
      platform,
      leaseToken,
      next,
      ...(fullQueue.length > 0 ? { leftoverFullVariantIds: fullQueue } : {}),
    });
  }
  console.log(
    JSON.stringify({
      msg: "listing_drain",
      platform,
      operation: "drainOwner",
      variants: report.variants.length,
      stoppedFor: report.stoppedFor,
      durationMs: now() - startedAt,
    }),
  );
  return report;
}

/** One planned listing write. */
interface Plan {
  target: EbayTarget;
  link: LinkOut | null;
  facts: CardFacts;
  aspects: Record<string, string[]>;
  text: { title: string; description: string };
  fulfillmentPolicyId: string;
  photos: Array<{ side: "front" | "back"; key: string; contentType: "image/jpeg" | "image/webp"; imageBytes: number }>;
  /** Pictures in listing order, once uploaded (or reused). */
  imageUrls: string[];
  /** The pictures as uploaded (or reused), front first; null until step 1 ran. */
  images: Array<{ url: string; photoToken: string; expiresAt?: number }> | null;
  /** The package the item is sent with (`ebayPackageFor`: price slot and card weight), as fingerprinted. */
  package: EbayPackage;
  contentHash: string;
  /** What the step list must do. */
  needsItem: boolean;
  needsOffer: "create" | "replace" | null;
  needsPublish: boolean;
  needsPriceQty: boolean;
  offerId: string | null;
  listingId: string | null;
  /** The listing id a publish in this run replaced (a republish), for `previousListingIds`. */
  retiredListingId: string | null;
  /** The stuck offer was deleted and made again, or that was tried, this run (at most once). */
  recreated: boolean;
  /** The offer was first made by this run: a publish error never deletes it (NEO-1177). */
  createdOffer: boolean;
  failed: boolean;
}

/** NEO-982: eBay's own sanitised line for a flagged listing; nothing when it gave none (never NB's sentence). */
function stuckReasonOf(errors: readonly EbayErrorDetail[] | undefined): { reason?: string } {
  const reason = refusalDetail(ebayRefusalLine(errors), MAX_DETAIL);
  return reason === null ? {} : { reason };
}

/** NEO-982: writes and takes off `stuck`, 100 links a call. */
export async function recordStuck(ctx: DrainCtx, ownerId: string, set: StuckSet[], clear: string[] = []): Promise<void> {
  for (let i = 0; i < Math.max(set.length, clear.length); i += 100) {
    await ctx.runMutation(internal.stuckListings.record, {
      ownerId,
      platform: "ebay",
      set: set.slice(i, i + 100),
      clear: clear.slice(i, i + 100),
    });
  }
}

/**
 * NEO-982: a standing refusal of a take-down is read back before the listing is
 * called still up. eBay's contract lists 400 as well as 404 for `withdrawOffer`,
 * so a listing eBay already ended (the last copy sold) can come back as a
 * refusal. Only a read that shows it down counts (`isSkuListingDown`); the error
 * id decides nothing, and a read that fails leaves the refusal standing. `stop`:
 * that failure also ends the run (signed out, paused), as it would anywhere.
 */
async function downDespiteRefusal(
  ctx: DrainCtx,
  session: EbaySellerSession,
  sku: string,
  failure: EbayFailure,
): Promise<{ down: boolean; stop: EbayFailure | null }> {
  if (!isStandingRefusal(refusedStatusOf(failure))) return { down: false, stop: null };
  const read = await isSkuListingDown(ctx, session, sku);
  if (read.ok) return { down: read.value, stop: null };
  return { down: false, stop: STOPPING.has(read.failure.kind) ? read.failure : null };
}

/**
 * Withdraws the owner's live eBay listings for some cards (a gone variant's
 * queued cards) and records each one ended. Best effort per listing; a 404,
 * or a refusal the read shows was needless (`downDespiteRefusal`), is already
 * down. `failedCards` are cards whose listing eBay would not end.
 */
async function withdrawLiveForCards(
  ctx: DrainCtx,
  run: RunState,
  args: { ownerId: string; leaseToken: string },
  cardIds: ReadonlyArray<Id<"cardChecklist">>,
): Promise<{ kind: "done" | "off"; failedCards: string[] } | { kind: "stop"; failure: EbayFailure; failedCards: string[] }> {
  const found: LinkOut[] = [];
  for (let i = 0; i < cardIds.length; i += LINK_CARD_CHUNK) {
    const page = await ctx.runQuery(internal.listingDrainEbay.ebayLinksForCards, {
      ownerId: args.ownerId,
      cardIds: cardIds.slice(i, i + LINK_CARD_CHUNK),
    });
    for (const link of page) if (link.status === "live" && link.offerId) found.push(link);
  }
  const live = await withoutMovedCopyListings(ctx, args.ownerId, found);
  if (live.length === 0) return { kind: "done", failedCards: [] };
  if (!run.session && !run.sessionFailure) {
    const opened = await openEbaySellerSession(ctx, args.ownerId);
    if (opened.ok) run.session = opened.value;
    else run.sessionFailure = opened.failure;
  }
  const failedCards = new Set<string>();
  if (!run.session) {
    for (const link of live) failedCards.add(link.cardId);
    return { kind: "stop", failure: run.sessionFailure as EbayFailure, failedCards: [...failedCards] };
  }
  const writes: LinkWrite[] = [];
  const stuck: StuckSet[] = [];
  const flush = async () => {
    await recordStuck(ctx, args.ownerId, stuck.splice(0));
    for (let i = 0; i < writes.length; i += 100) {
      await ctx.runMutation(internal.listingDrainEbay.recordEbayLinks, {
        ownerId: args.ownerId,
        leaseToken: args.leaseToken,
        links: writes.slice(i, i + 100),
      });
    }
    writes.length = 0;
  };
  /** Ends the run: what is recorded so far is written, and every card still live has failed. */
  const stopAt = async (failure: EbayFailure) => {
    await flush();
    for (const l of live) if (l.status === "live") failedCards.add(l.cardId);
    return { kind: "stop" as const, failure, failedCards: [...failedCards] };
  };
  for (const link of live) {
    const held = await ctx.runQuery(internal.listingDrain.drainHeld, {
      ownerId: args.ownerId,
      platform: "ebay",
      leaseToken: args.leaseToken,
    });
    if (!held) {
      await flush();
      return { kind: "off", failedCards: [...failedCards] };
    }
    const r = await withdrawOffer(ctx, run.session, link.offerId as string);
    if (!r.ok && STOPPING.has(r.failure.kind)) return await stopAt(r.failure);
    if (!r.ok && r.failure.httpStatus !== 404) {
      const back = await downDespiteRefusal(ctx, run.session, link.sku, r.failure);
      if (!back.down) {
        failedCards.add(link.cardId);
        if (isStandingRefusal(refusedStatusOf(r.failure))) {
          stuck.push({ linkId: link.linkId, kind: "up", ...stuckReasonOf(r.failure.errors) });
        }
        if (back.stop) return await stopAt(back.stop);
        continue;
      }
    }
    link.status = "ended";
    writes.push({
      cardId: link.cardId,
      conditionCode: link.conditionCode,
      sku: link.sku,
      status: "ended",
      ...(link.pushed ? { pushed: { ...link.pushed, quantity: 0 } } : {}),
    });
  }
  await flush();
  return { kind: "done", failedCards: [...failedCards] };
}

type EbayPhotosByCopy = Map<string, Plan["photos"]>;

/** The live photos of some copies, each copy read once. */
function ebayPhotoReader(
  ctx: Pick<DrainCtx, "runQuery">,
  ownerId: string,
): { photosByCopy: EbayPhotosByCopy; readPhotos: (copyIds: ReadonlyArray<Id<"collectionCopies">>) => Promise<void> } {
  const photosByCopy: EbayPhotosByCopy = new Map();
  const readPhotos = async (copyIds: ReadonlyArray<Id<"collectionCopies">>): Promise<void> => {
    const wanted = [...new Set(copyIds)].filter((id) => !photosByCopy.has(id));
    for (const id of wanted) photosByCopy.set(id, []);
    for (let i = 0; i < wanted.length; i += READ_CHUNK) {
      const page = await ctx.runQuery(internal.listingDrainEbay.ebayCopyPhotos, { ownerId, copyIds: wanted.slice(i, i + READ_CHUNK) });
      for (const p of page) {
        photosByCopy.get(p.copyId)?.push({ side: p.side, key: p.key, contentType: p.contentType, imageBytes: p.imageBytes });
      }
    }
  };
  return { photosByCopy, readPhotos };
}

/**
 * NEO-979 — keys each fold target with the SKU the drain sends it under: a
 * listing that stood for the card now belongs to one distinct copy
 * (`assignEbaySkus`). Changes `sku` on the targets, and adds to `links` a
 * distinct copy's own listing still filed under the card it left. The drain and
 * the NEO-982 recheck (`recheckOverListings`) both go through here, so a
 * listing's count is the same to each.
 */
async function handOutEbaySkus(
  ctx: Pick<DrainCtx, "runQuery">,
  args: {
    ownerId: string;
    targets: EbayTarget[];
    copies: CopyOut[];
    links: Map<string, LinkOut>;
    photosByCopy: EbayPhotosByCopy;
    readPhotos: (copyIds: ReadonlyArray<Id<"collectionCopies">>) => Promise<void>;
  },
): Promise<void> {
  const { ownerId, targets, copies, links, photosByCopy, readPhotos } = args;
  // A copy that changed version has a listing still filed under its old card.
  const elsewhere = targets.flatMap((t) => (t.copy && !links.has(t.sku) ? [t.sku] : []));
  for (let i = 0; i < elsewhere.length; i += READ_CHUNK) {
    const page = await ctx.runQuery(internal.listingDrainEbay.ebayLinksForSkus, { ownerId, skus: elsewhere.slice(i, i + READ_CHUNK) });
    for (const link of page) links.set(link.sku, link);
  }
  const unclaimed = targets.filter((t) => {
    const link = t.copy ? links.get(buildEbaySku(t.cardId, t.conditionCode)) : undefined;
    return link !== undefined && link.copyId === null && link.status !== "ended";
  });
  await readPhotos(unclaimed.flatMap((t) => (t.photoCopyId ? [t.photoCopyId] : [])));
  // A link that did not record whose photos it carries: the stored pictures' rows say.
  // Once per listing: several distinct copies can stand behind one.
  const unclaimedLinks = new Set(unclaimed.map((t) => links.get(buildEbaySku(t.cardId, t.conditionCode)) as LinkOut));
  const unnamed = [...unclaimedLinks].flatMap((link) => {
    if (link.photoCopyId !== null || link.pushed?.quantity !== 1) return [];
    return link.images.flatMap((image) => {
      const token = copyPhotoTokenOf(image.photoToken);
      return token === null ? [] : [{ link, token }];
    });
  });
  for (let i = 0; i < unnamed.length; i += READ_CHUNK) {
    const chunk = unnamed.slice(i, i + READ_CHUNK);
    const owners = await ctx.runQuery(internal.listingDrainEbay.ebayPhotoOwners, { ownerId, tokens: chunk.map((u) => u.token) });
    const ownerOf = new Map(owners.map((o) => [o.token, o.copyId]));
    for (const { link, token } of chunk) link.photoCopyId ??= ownerOf.get(token) ?? null;
  }
  assignEbaySkus({
    targets,
    linkOf: (sku) => links.get(sku) ?? null,
    photoKeysOf: (copyId) => (photosByCopy.get(copyId) ?? []).map((p) => p.key),
    copies,
  });
}

/** NEO-973: whether NB can list the target at all: it has a price and a copy with a photo. */
function ebayCanList(t: EbayTarget): boolean {
  return t.priceCents !== null && t.photoCopyId !== null;
}

async function syncEbayVariant(
  ctx: DrainCtx,
  args: { ownerId: string; variantId: Id<"selectorOptions">; full: boolean; leaseToken: string },
  run: RunState,
  opts: DrainOptions,
): Promise<VariantResult> {
  const platform: Platform = "ebay";
  const { ownerId, variantId, leaseToken } = args;
  const snapshot = await ctx.runQuery(internal.listingDrain.outboxSnapshot, { ownerId, platform, variantId });
  const rows = settleRows(snapshot, variantId);
  const claim = await ctx.runMutation(internal.listingDrain.claimVariant, { ownerId, platform, variantId, leaseToken });
  if (!claim.claimed && claim.reason === "listingOff") return { kind: "off" };
  if (!claim.claimed) {
    await ctx.runMutation(internal.listingDrain.finishVariant, {
      ownerId,
      platform,
      variantId,
      leaseToken,
      outcome: { kind: "error", error: "busy" },
      clear: rows.gone,
      repoint: rows.repoint,
    });
    return { kind: "skipped" };
  }
  // Cards whose queued rows must survive this run (a photo upload deferred).
  const keepQueued = new Set<string>();
  const mineCards = new Map(snapshot.map((r) => [r.rowId as string, r.cardId as string]));
  // NEO-415: the run's steps, ticked off on the sync record as they land.
  const ledger = new ProgressLedger(ctx, { ownerId, platform, variantId, leaseToken }, opts.now);
  // The compare comes first, so the tab has a step to show through the session
  // and aspects reads, and a run with nothing to send still ends on it.
  ledger.plan([{ key: "check", kind: "check" }]);
  await ledger.start("check");
  const finish = async (outcome: FinishOutcome, clearMine: boolean): Promise<void> => {
    const kept = (r: { rowId: string }) => !keepQueued.has(mineCards.get(r.rowId) ?? "");
    const mine = clearMine ? rows.mine.filter(kept) : [];
    await ctx.runMutation(internal.listingDrain.finishVariant, {
      ownerId,
      platform,
      variantId,
      leaseToken,
      outcome,
      clear: [...mine, ...rows.gone.filter(kept)],
      repoint: rows.repoint,
      progress: ledger.steps(),
    });
  };

  const input = await ctx.runQuery(internal.listingDrainEbay.ebayVariantInput, { ownerId, variantId });
  if (input.kind === "gone") {
    // Nothing can be listed under a gone variant, but a live listing NB made
    // for one of its queued cards still comes down.
    const goneCards = [...new Set(snapshot.map((r) => r.cardId))];
    const left = await withdrawLiveForCards(ctx, run, { ownerId, leaseToken }, goneCards);
    if (left.kind === "off") {
      await finish({ kind: "error", error: STOPPED_ERROR }, false);
      return { kind: "off" };
    }
    for (const cardId of left.failedCards) keepQueued.add(cardId);
    await finish({ kind: "error", error: "This variant is gone from NeonBinder." }, true);
    return left.kind === "stop" ? { kind: "stop", failure: left.failure } : { kind: "error" };
  }
  if (input.settings === null) {
    // claimDrain checked; settings cleared under the run. Leave the queue.
    await finish({ kind: "error", error: EBAY_SETUP_INCOMPLETE_ERROR }, false);
    return { kind: "error" };
  }
  const settings = input.settings;

  // NB's side: the owner's copies of the variant.
  const copies: CopyOut[] = [];
  if (input.setId !== null) {
    for (let cursor: string | null = null; ; ) {
      const page: { copies: CopyOut[]; cursor: string; isDone: boolean } = await ctx.runQuery(
        internal.listingDrain.variantCopiesPage,
        { ownerId, setId: input.setId, variantId, cursor },
      );
      copies.push(...page.copies);
      if (page.isDone) break;
      cursor = page.cursor;
    }
  }
  const fold = foldEbayTargets({ copies, commonPriceCents: input.commonPriceCents });

  // Which cards are in play: the targets, the queued cards, and on a full
  // read (first run, a Sync press, an explicit full) every card of the variant.
  const fullRead = args.full || claim.lastSuccessAt === null || claim.fullReadRequested;
  const inPlay = new Set<string>(fold.targets.map((t) => t.cardId as string));
  for (const r of snapshot) if (r.currentVariantId === variantId) inPlay.add(r.cardId);
  // A card gone from the catalog with a queued row: its live listing (if
  // any) is not a target, so it is withdrawn below like any count at zero.
  const goneCardIds = new Set<string>(snapshot.filter((r) => r.currentVariantId === null).map((r) => r.cardId as string));
  for (const id of goneCardIds) inPlay.add(id);
  for (const h of fold.holds) inPlay.add(h.cardId);
  if (fullRead) {
    for (let cursor: string | null = null; ; ) {
      const page: { cardIds: Array<Id<"cardChecklist">>; cursor: string; isDone: boolean } = await ctx.runQuery(
        internal.listingDrainEbay.ebayVariantCardIdsPage,
        { variantId, cursor },
      );
      for (const id of page.cardIds) inPlay.add(id);
      if (page.isDone) break;
      cursor = page.cursor;
    }
  }
  const cardIds = [...inPlay] as Array<Id<"cardChecklist">>;
  const links = new Map<string, LinkOut>();
  for (let i = 0; i < cardIds.length; i += LINK_CARD_CHUNK) {
    const page = await ctx.runQuery(internal.listingDrainEbay.ebayLinksForCards, {
      ownerId,
      cardIds: cardIds.slice(i, i + LINK_CARD_CHUNK),
    });
    for (const link of page) links.set(link.sku, link);
  }
  const { photosByCopy, readPhotos } = ebayPhotoReader(ctx, ownerId);
  await handOutEbaySkus(ctx, { ownerId, targets: fold.targets, copies, links, photosByCopy, readPhotos });
  // Recorded before anything is sent, so a sale on it takes that copy whatever happens next.
  const claims = fold.targets.flatMap((t) => {
    const link = links.get(t.sku);
    return t.copy && link && link.copyId === null ? [{ linkId: link.linkId, copyId: t.copy.copyId }] : [];
  });
  for (let i = 0; i < claims.length; i += 200) {
    await ctx.runMutation(internal.listingDrainEbay.claimEbayLinkCopies, { ownerId, claims: claims.slice(i, i + 200) });
  }
  // A listing still filed under the card its copy left moves now too: this run may hold or
  // be refused the revision, and it must be found from here all the same.
  await refileEbayMoves(
    ctx,
    ownerId,
    fold.targets.flatMap((t) => {
      const link = t.copy ? links.get(t.sku) : undefined;
      return link && link.cardId !== t.cardId ? [{ linkId: link.linkId, cardId: t.cardId }] : [];
    }),
  );

  const problems: StoredProblem[] = [];
  const addHold = (h: EbayHold) => {
    problems.push({
      cardId: h.cardId,
      reason: h.reason,
      ...(h.detail ? { detail: h.detail.slice(0, MAX_DETAIL) } : {}),
      ...(h.copyId ? { copyId: h.copyId } : {}),
    });
  };
  for (const h of fold.holds) addHold(h);

  // Targets eBay can take, after the price and photo holds.
  const priced: EbayTarget[] = [];
  for (const t of fold.targets) {
    if (ebayCanList(t)) priced.push(t);
    else {
      addHold({
        cardId: t.cardId,
        reason: t.priceCents === null ? "noPrice" : "noPhoto",
        conditionCode: t.conditionCode,
        // NEO-973: a distinct copy's hold names it, so the panel opens that copy.
        copyId: t.copy?.copyId,
      });
    }
  }
  // NEO-973: a live listing with no target left, or whose target NB can no
  // longer list (no price, no copy with a photo), is withdrawn. A later hold
  // (the photo itself unreadable, an aspect, the title, the league) keeps it.
  // Targets carry the SKUs handed out above (NEO-979). A listing that followed
  // its copy to another card is asked about only when this run has no target
  // for it: one with a target is here, and comes down if it cannot list.
  const targetOf = new Map(fold.targets.map((t) => [t.sku, t]));
  const listableSkus = new Set(priced.map((t) => t.sku));
  const unlisted = [...links.values()].filter((l) => l.status === "live" && !listableSkus.has(l.sku) && l.offerId);
  const gone = await withoutMovedCopyListings(
    ctx,
    ownerId,
    unlisted.filter((l) => !targetOf.has(l.sku)),
  );
  const goneSkus = new Set(gone.map((l) => l.sku));
  const toWithdraw = unlisted.filter((l) => targetOf.has(l.sku) || goneSkus.has(l.sku));
  const withdrawing = new Set(toWithdraw.map((l) => l.sku));
  // Live listings offering more than NB now holds, on a card with a copy that
  // lists by itself: their quantity comes down whatever else holds them back,
  // or that copy would be up twice. A card of ordinary copies only is left to
  // the revision, as ever. One being withdrawn is not also reduced.
  const splitCards = new Set(fold.targets.flatMap((t) => (t.copy ? [t.cardId] : [])));
  const overstocked = fold.targets.filter((t) => {
    if (!splitCards.has(t.cardId) || withdrawing.has(t.sku)) return false;
    const link = links.get(t.sku);
    return link?.status === "live" && link.offerId !== null && link.pushed !== null && link.pushed.quantity > t.quantity;
  });

  // NEO-982: NB wants the listing again and it offers no more than NB holds: not stuck any more.
  await recordStuck(
    ctx,
    ownerId,
    [],
    priced.flatMap((t) => {
      const link = links.get(t.sku);
      return link?.status === "live" && link.stuck && (link.pushed?.quantity ?? 0) <= t.quantity ? [link.linkId] : [];
    }),
  );

  if (priced.length === 0 && toWithdraw.length === 0 && overstocked.length === 0) {
    const listed = [...links.values()].filter((l) => l.status === "live").length;
    await finish(
      {
        kind: "ok",
        counts: { listed, pushed: 0, zeroed: 0, skipped: distinctCards(problems) },
        problems: storedProblems(problems, MAX_STORED_PROBLEMS),
        problemsTotal: problems.length,
        conditionsPushed: [],
      },
      true,
    );
    return { kind: "ok" };
  }

  // eBay's side from here on: a session, the seller binding, the aspects.
  if (!run.session && !run.sessionFailure) {
    const opened = await openEbaySellerSession(ctx, ownerId);
    if (opened.ok) run.session = opened.value;
    else run.sessionFailure = opened.failure;
  }
  /** The step a failure is said against (none: the adapter's own sentence, e.g. a dead session). */
  let failingStep: EbayStep | "aspects" | null = null;
  const fail = async (failure: EbayFailure): Promise<VariantResult> => {
    await finish(
      {
        kind: "error",
        error: failingStep === null ? failure.message : sayEbayStepFailure(failingStep, failure),
        problems: storedProblems(problems, MAX_STORED_PROBLEMS),
        problemsTotal: problems.length,
      },
      false,
    );
    return STOPPING.has(failure.kind) ? { kind: "stop", failure } : { kind: "error" };
  };
  if (!run.session) return await fail(run.sessionFailure as EbayFailure);
  const session = run.session;

  if (input.ebayUserId === null) {
    return await fail({ kind: "bad_response", message: "NeonBinder doesn't know which eBay account this is. Connect eBay again in Profile → Credentials → eBay." });
  }
  if (run.boundAccount !== input.ebayUserId) {
    const binding = await ctx.runMutation(internal.listingDrain.bindSellerAccount, {
      ownerId,
      platform,
      leaseToken,
      accountId: input.ebayUserId,
    });
    if (binding === "off") {
      await finish({ kind: "error", error: STOPPED_ERROR }, false);
      return { kind: "off" };
    }
    if (binding === "conflict") {
      await finish({ kind: "error", error: SELLER_CONFLICT_ERROR, problems: storedProblems(problems, MAX_STORED_PROBLEMS), problemsTotal: problems.length }, false);
      return { kind: "sellerConflict" };
    }
    run.boundAccount = input.ebayUserId;
  }

  if (!run.aspects && !run.aspectsFailure && priced.length > 0) {
    const read = await getCardCategoryAspects(ctx, session);
    if (read.ok) run.aspects = readCategoryAspects(read.value);
    else run.aspectsFailure = read.failure;
  }
  if (priced.length > 0 && !run.aspects) {
    failingStep = "aspects";
    return await fail(run.aspectsFailure as EbayFailure);
  }
  const aspectRules = run.aspects ?? { required: [], maxLengths: new Map<string, number>() };

  // NB facts and photos for the priced targets.
  const facts = new Map<string, CardFacts>();
  const pricedCards = [...new Set(priced.map((t) => t.cardId))];
  for (let i = 0; i < pricedCards.length; i += READ_CHUNK) {
    const page = await ctx.runQuery(internal.listingDrainEbay.ebayCardFacts, { cardIds: pricedCards.slice(i, i + READ_CHUNK) });
    for (const f of page) facts.set(f.cardId, f);
  }
  await readPhotos(priced.map((t) => t.photoCopyId as Id<"collectionCopies">));

  // NEO-979: each distinct copy's own title, no two the same. A live listing
  // that is held back this run is still up under its title; one coming down
  // (NEO-973) frees it.
  const isLive = (t: EbayTarget) => links.get(t.sku)?.status === "live" && !withdrawing.has(t.sku);
  const { titles, shared: sharedTitle } = copyListingTitles({
    targets: fold.targets.filter((t) => isLive(t) || priced.includes(t)),
    scope: fold.targets,
    isLive,
    cardOf: (cardId) => facts.get(cardId),
    max: EBAY_TITLE_MAX,
  });

  /**
   * What a plan has to send: for a listing already on eBay only what changed
   * (sets its steps; false when that is nothing), else item, offer and publish.
   */
  const sendOnlyChanged = (plan: Plan): boolean => {
    const { link, target: t } = plan;
    // Not live (new, draft, or ended and stock is back): item, offer and publish.
    if (link?.status !== "live" || link.offerId === null || link.listingId === null) return true;
    const pushed = link.pushed;
    const policiesSame =
      pushed !== null &&
      pushed.fulfillmentPolicyId === plan.fulfillmentPolicyId &&
      pushed.paymentPolicyId === settings.paymentPolicyId &&
      pushed.returnPolicyId === settings.returnPolicyId &&
      pushed.bestOffer === settings.bestOffer;
    const contentSame = pushed !== null && pushed.contentHash === plan.contentHash;
    const qtyChanged = pushed === null || pushed.quantity !== t.quantity;
    const priceChanged = pushed === null || pushed.priceCents !== t.priceCents;
    // Nothing changed. A listing that followed its copy to this card is written once more.
    if (policiesSame && contentSame && !qtyChanged && !priceChanged && link.cardId === t.cardId) return false;
    // Already on eBay: send only what changed.
    plan.needsPublish = false;
    if (contentSame && policiesSame) {
      // Price and/or quantity only: the cheap update.
      plan.needsItem = false;
      plan.needsOffer = null;
      plan.needsPriceQty = true;
    } else {
      // The item carries content and quantity; the offer policies, price and quantity.
      plan.needsItem = !contentSame || qtyChanged;
      plan.needsOffer = !policiesSame || priceChanged || qtyChanged ? "replace" : null;
      plan.needsPriceQty = false;
    }
    return true;
  };

  // Plan each listing.
  const plans: Plan[] = [];
  for (const t of priced) {
    if (sharedTitle.has(t.sku)) {
      addHold({ cardId: t.cardId, reason: "sharedTitle", conditionCode: t.conditionCode, copyId: t.copy?.copyId });
      continue;
    }
    const f = facts.get(t.cardId);
    if (!f) continue; // the card left the catalog under the run
    if (f.noAutographType) {
      // NEO-978: signed, and nobody has said on card or sticker. NB never
      // guesses; a live listing stays as it is until an admin answers.
      addHold({ cardId: t.cardId, reason: "noAutographType", conditionCode: t.conditionCode });
      continue;
    }
    const photos = (photosByCopy.get(t.photoCopyId as Id<"collectionCopies">) ?? [])
      .filter((p) => p.imageBytes <= MAX_COPY_PHOTO_BYTES)
      .sort((a, b) => (a.side === b.side ? 0 : a.side === "front" ? -1 : 1));
    if (photos.length === 0) {
      addHold({ cardId: t.cardId, reason: "noPhoto", conditionCode: t.conditionCode, copyId: t.copy?.copyId });
      continue;
    }
    if (f.noLeague && links.get(t.sku)?.status !== "live") {
      // NEO-569: NB never guesses a card's league, so a listing that is not
      // up yet waits for one (an admin sets it; the collector reports it).
      // A LIVE listing is not held: holding would freeze its price and
      // quantity on eBay (an oversell). Its aspects are built without League,
      // exactly as they were pushed before NEO-569, so the content hash is
      // unchanged and only price/quantity changes go out; League is added,
      // with one item re-send, once the card has a league.
      addHold({ cardId: t.cardId, reason: "noLeague", conditionCode: t.conditionCode });
      continue;
    }
    const aspects = buildEbayAspects(f.facts as EbayAspectFacts, aspectRules.maxLengths);
    const missing = missingRequiredAspects(aspects, aspectRules.required);
    if (missing.length > 0) {
      addHold({
        cardId: t.cardId,
        reason: "missingAspect",
        conditionCode: t.conditionCode,
        // The web reads the detail as the aspect name(s): "eBay wants this card's <detail>".
        detail: missing.slice(0, 3).join(", "),
      });
      continue;
    }
    const said = ebayListingText(t.copy ? { ...f, listingTitle: titles.get(t.sku) ?? f.listingTitle } : f);
    if (!said.ok) {
      // NEO-535: never cut a title to fit (a cut would chop the print run).
      // The card is held back as NB's own hold, `titleTooLong`, never as an
      // eBay refusal; the web says why. It keeps any live listing as it is
      // (NB can still list the target: it has a price and a photo).
      console.log(
        JSON.stringify({
          msg: "ebay_title_over_limit",
          platform: "ebay",
          operation: "plan",
          cardId: t.cardId,
          titleLength: said.titleLength,
        }),
      );
      addHold({ cardId: t.cardId, reason: "titleTooLong", conditionCode: t.conditionCode });
      continue;
    }
    const text = said.text;
    const priceCents = t.priceCents as number;
    const slot = fulfillmentSlotFor(priceCents);
    const fulfillmentPolicyId = slot === "twentyPlus" ? settings.fulfillmentPolicy20PlusId : settings.fulfillmentPolicyUnder20Id;
    // The package follows the price slot and, under $20, the collector's
    // card weight; it is in the fingerprint, so a price crossing $20 or a
    // changed card weight re-sends the item even when nothing else changed.
    // NEO-773: a card thicker than 20pt weighs at least 3 oz under $20.
    const pkg = ebayPackageFor(priceCents, settings.cardWeightOz, parseCardThickness(f.facts.cardThickness));
    const contentHash = contentFingerprint({
      text,
      aspects,
      condition: EBAY_DESCRIPTOR_VALUE[t.conditionCode],
      photos: photos.map((p) => p.key),
      package: pkg,
    });
    const link = links.get(t.sku) ?? null;
    const plan: Plan = {
      target: t,
      link,
      facts: f,
      aspects,
      text,
      fulfillmentPolicyId,
      photos,
      imageUrls: [],
      images: null,
      package: pkg,
      contentHash,
      needsItem: true,
      needsOffer: link?.offerId ? "replace" : "create",
      needsPublish: true,
      needsPriceQty: false,
      offerId: link?.offerId ?? null,
      listingId: link?.listingId ?? null,
      retiredListingId: null,
      recreated: false,
      createdOffer: false,
      failed: false,
    };
    if (sendOnlyChanged(plan)) plans.push(plan);
  }

  const drainHeld = async (): Promise<boolean> =>
    await ctx.runQuery(internal.listingDrain.drainHeld, { ownerId, platform, leaseToken });
  const linkWrites: LinkWrite[] = [];
  /** NEO-982: flags to write before the next link writes (a write that lands takes one off again). */
  let stuckSets: StuckSet[] = [];
  /** NEO-982: the refusal lines marked `stillUp`, by SKU, so a reduction that lands unmarks them. */
  const stillUpProblems = new Map<string, StoredProblem[]>();
  /** A refusal that left a live listing offering more than NB holds: flags it and marks its line. */
  const flagOver = (
    problem: StoredProblem,
    link: LinkOut,
    quantity: number,
    errors: readonly EbayErrorDetail[] | undefined,
  ): void => {
    problem.stillUp = true;
    stuckSets.push({ linkId: link.linkId, kind: "over", quantity, ...stuckReasonOf(errors) });
    stillUpProblems.set(link.sku, [...(stillUpProblems.get(link.sku) ?? []), problem]);
  };
  /** Whether a link is a live listing offering more than the count NB is sending. */
  const offersMore = (link: LinkOut | null, quantity: number): link is LinkOut =>
    link?.status === "live" && link.pushed !== null && link.pushed.quantity > quantity;
  /**
   * NEO-982: a whole bulk call refused leaves every listing NB was lowering with
   * it offering too many. eBay's error is the call's: with more than one listing
   * in it, it may be about another one, so no reason is kept.
   */
  const flagRefusedCall = (r: EbayResult<unknown>, sent: ReadonlyArray<{ link: LinkOut | null; quantity: number }>): void => {
    if (r.ok || !isStandingRefusal(refusedStatusOf(r.failure))) return;
    const why = sent.length === 1 ? stuckReasonOf(r.failure.errors) : {};
    for (const { link, quantity } of sent) {
      if (offersMore(link, quantity)) {
        stuckSets.push({ linkId: link.linkId, kind: "over", quantity, ...why });
      }
    }
  };
  const flushLinks = async () => {
    await recordStuck(ctx, ownerId, stuckSets.splice(0));
    for (let i = 0; i < linkWrites.length; i += 100) {
      await ctx.runMutation(internal.listingDrainEbay.recordEbayLinks, {
        ownerId,
        leaseToken,
        links: linkWrites.slice(i, i + 100),
      });
    }
    linkWrites.length = 0;
  };
  const reject = (
    plan: Plan,
    step: EbayStep,
    errorIds: readonly number[],
    errors?: readonly EbayErrorDetail[],
    /** NEO-982: eBay's status for this refusal, where the listing may be a live one being lowered. */
    refusedStatus?: number,
  ) => {
    plan.failed = true;
    const policyId = step === "publish" ? plan.fulfillmentPolicyId : undefined;
    const problem: StoredProblem = {
      cardId: plan.target.cardId,
      reason: "rejected",
      detail: rejectedDetail(step, errorIds, errors, policyId),
    };
    problems.push(problem);
    const { link, target } = plan;
    if (offersMore(link, target.quantity) && isStandingRefusal(refusedStatus)) flagOver(problem, link, target.quantity, errors);
  };
  const stopOn = async (r: EbayResult<unknown>): Promise<VariantResult | null> => {
    if (r.ok) return null;
    await flushLinks();
    return await fail(r.failure);
  };

  /**
   * NEO-973: whether NB can list this listing after all: its card read again, its
   * SKUs handed out as the next run would (the same links, with the copies
   * claimed above). A photo or price added since the plan leaves it up.
   */
  const listableAgain = async (link: LinkOut, cardId: Id<"cardChecklist">): Promise<boolean> => {
    const now = await ctx.runQuery(internal.listingDrain.withdrawalRecheckInput, {
      ownerId,
      setId: input.setId,
      variantId,
      cardIds: [cardId],
    });
    const again = foldEbayTargets({ copies: now.copies, commonPriceCents: now.commonPriceCents });
    await readPhotos(again.targets.flatMap((t) => (t.copy && t.photoCopyId ? [t.photoCopyId] : [])));
    const claimed = new Map(claims.map((c) => [c.linkId, c.copyId]));
    assignEbaySkus({
      targets: again.targets,
      linkOf: (sku) => {
        const found = links.get(sku);
        return found ? { ...found, copyId: found.copyId ?? claimed.get(found.linkId) ?? null } : null;
      },
      photoKeysOf: (copyId) => (photosByCopy.get(copyId) ?? []).map((p) => p.key),
      copies: now.copies,
    });
    return again.targets.some((t) => t.sku === link.sku && ebayCanList(t));
  };

  let zeroed = 0;
  const withdrawn = new Set<string>();
  /**
   * Withdraws one listing. `end` stops the run; `stillUp`: eBay left it up, or
   * NB found it can list it after all. A listing with no target (a count at 0)
   * is withdrawn at once; one the plan had a target for is read again first.
   */
  const withdraw = async (link: LinkOut): Promise<{ end: VariantResult } | { stillUp: boolean }> => {
    if (!(await drainHeld())) {
      await finish({ kind: "error", error: STOPPED_ERROR }, false);
      return { end: { kind: "off" } };
    }
    const target = targetOf.get(link.sku);
    if (target && (await listableAgain(link, target.cardId))) return { stillUp: true };
    const r = await withdrawOffer(ctx, session, link.offerId as string);
    if (!r.ok && STOPPING.has(r.failure.kind)) return { end: (await stopOn(r)) as VariantResult };
    // 404: eBay no longer has the offer live (ended or sold out elsewhere). It
    // can say the same as a refusal, so a refusal is read back first.
    if (!r.ok && r.failure.httpStatus !== 404) {
      const back = await downDespiteRefusal(ctx, session, link.sku, r.failure);
      if (!back.down) {
        const problem: StoredProblem = {
          cardId: link.cardId,
          reason: "rejected",
          detail: rejectedDetail("withdraw", r.failure.errorIds ?? [], r.failure.errors),
        };
        problems.push(problem);
        if (isStandingRefusal(refusedStatusOf(r.failure))) {
          problem.stillUp = true;
          await recordStuck(ctx, ownerId, [{ linkId: link.linkId, kind: "up", ...stuckReasonOf(r.failure.errors) }]);
        }
        // A gone card has no other way back to this listing: keep its row queued.
        if (goneCardIds.has(link.cardId)) keepQueued.add(link.cardId);
        // The read back can find the run signed out: flagged as above, then the run stops.
        if (back.stop) return { end: (await stopOn({ ok: false, failure: back.stop })) as VariantResult };
        return { stillUp: true };
      }
    }
    zeroed += 1;
    withdrawn.add(link.sku);
    linkWrites.push({
      cardId: link.cardId,
      conditionCode: link.conditionCode,
      sku: link.sku,
      status: "ended",
      ...(link.pushed ? { pushed: { ...link.pushed, quantity: 0 } } : {}),
    });
    return { stillUp: false };
  };
  // NEO-979: a card listing no copy owns, due to come down where a copy now
  // lists by itself, comes down before anything is published: the two must never
  // be up together. So does a listing offering more than NB holds when what it
  // offers can go up elsewhere (NEO-973): a claimed one whose copy eBay can
  // still list, or whose pictures are a listing copy's (an Undo gives the line a
  // new id), and, on a card with a copy that lists by itself, an unclaimed one
  // or one offering more than one. Any other comes down last, so a refusal
  // holds back nothing it doesn't offer.
  const distinctBuckets = new Set(fold.targets.flatMap((t) => (t.copy ? [`${t.cardId}|${t.conditionCode}`] : [])));
  // What each copy folds into on its own: none when eBay cannot list it.
  const aloneOf = new Map<string, EbayTarget>(
    copies.flatMap((c) =>
      foldEbayTargets({ copies: [c], commonPriceCents: input.commonPriceCents }).targets.map(
        (t): [string, EbayTarget] => [c.copyId, t],
      ),
    ),
  );
  const sentKeys = new Set(
    priced.flatMap((t) => (photosByCopy.get(t.photoCopyId as Id<"collectionCopies">) ?? []).map((p) => p.key)),
  );
  const withdrawFirst = toWithdraw.filter((l) => {
    if (l.copyId === null && distinctBuckets.has(`${l.cardId}|${l.conditionCode}`)) return true;
    const offered = l.pushed?.quantity ?? 0;
    if (offered <= (targetOf.get(l.sku)?.quantity ?? 0)) return false;
    if (l.copyId !== null && (aloneOf.has(l.copyId) || l.images.some((i) => sentKeys.has(i.photoToken)))) {
      return true;
    }
    return splitCards.has(l.cardId) && (l.copyId === null || offered > 1);
  });
  const withdrawLast = toWithdraw.filter((l) => !withdrawFirst.includes(l));

  /**
   * NEO-973: whether a plan may offer what a stuck listing still does: its
   * copy's own listing, the shared one that copy folds into now, or one
   * showing its pictures (an Undo gives the line a new id).
   */
  const offersSameCopy = (link: LinkOut, plan: Plan): boolean => {
    const alone = link.copyId === null ? undefined : aloneOf.get(link.copyId);
    const { copy, cardId, conditionCode } = plan.target;
    if (copy !== undefined && copy.copyId === link.copyId) return true;
    if (copy === undefined && alone !== undefined && alone.copy === undefined) {
      if (alone.cardId === cardId && alone.conditionCode === conditionCode) return true;
    }
    return plan.photos.some((p) => link.images.some((i) => i.photoToken === p.key));
  };
  /** Plans that may offer a copy a stuck listing still does: they wait. */
  const waiting = new Set<Plan>();
  /** The cards of those listings: read again next run, or the copy would be published unseen. */
  const stuckCards = new Set<Id<"cardChecklist">>();
  /** Cards still offering more than NB holds: their new copy listings wait. */
  const stillOver = new Set<string>();
  /** Takes one of the listings that must come down first; one left up holds back what may offer its copy. */
  const takeDownFirst = async (link: LinkOut): Promise<{ end: VariantResult } | { stillUp: boolean }> => {
    failingStep = "withdraw";
    const r = await withdraw(link);
    if ("end" in r) return r;
    // Left up, refused or listable after all. A listing of no one copy, or
    // offering several, holds the card's new listings. Any also holds what may
    // offer its copy, on whatever card that is now (NEO-973).
    if (r.stillUp) {
      keepQueued.add(link.cardId);
      if (link.copyId === null || (link.pushed?.quantity ?? 0) > 1) stillOver.add(link.cardId);
      const held = plans.filter((p) => p.needsPublish && !p.failed && offersSameCopy(link, p));
      for (const plan of held) waiting.add(plan);
      if (held.length > 0) stuckCards.add(link.cardId);
    }
    // Recorded at once: the steps after this one can end the run.
    await flushLinks();
    return r;
  };

  // NEO-982: a live listing about to go up in quantity may take in a copy that
  // is still up by itself. That listing comes down before anything is sent.
  const raising = plans.filter(
    (p) => !p.needsPublish && p.link !== null && p.link.pushed !== null && p.target.quantity > p.link.pushed.quantity,
  );
  const takenEarly = new Set(withdrawFirst.filter((l) => raising.some((p) => offersSameCopy(l, p))));
  /** How many of a raising plan's copies eBay still offers elsewhere. */
  const offeredElsewhere = new Map<Plan, number>();
  for (const link of takenEarly) {
    const r = await takeDownFirst(link);
    if ("end" in r) return r.end;
    if (!r.stillUp) continue;
    // Its card is read again too, as for a held publish: without it the next run would raise in full.
    stuckCards.add(link.cardId);
    for (const plan of raising.filter((p) => offersSameCopy(link, p))) {
      offeredElsewhere.set(plan, (offeredElsewhere.get(plan) ?? 0) + (link.pushed?.quantity ?? 0));
    }
  }
  // Still up: the raise leaves those copies out, and waits for the next run.
  for (const [plan, offered] of offeredElsewhere) {
    const was = plan.link?.pushed?.quantity ?? 0;
    plan.target = { ...plan.target, quantity: Math.max(was, plan.target.quantity - offered) };
    keepQueued.add(plan.target.cardId);
    stuckCards.add(plan.target.cardId);
    if (!sendOnlyChanged(plan)) plans.splice(plans.indexOf(plan), 1);
  }

  // 1. Pictures (only for listings whose item content is being sent). A
  //    picture NB already uploaded for the same photo is reused while the
  //    listing is live (eBay keeps a listing's pictures) or the upload has
  //    not expired; otherwise it is uploaded again.
  const fetchPhoto = opts.fetchPhoto ?? defaultFetchPhoto;
  let uploads = 0;
  const reusable = (image: { photoToken: string; expiresAt?: number }, key: string, live: boolean): boolean =>
    image.photoToken === key &&
    (live || image.expiresAt === undefined || image.expiresAt > Date.now() + IMAGE_FRESH_MS);

  // The listings whose pictures this run hands to eBay: every listing whose
  // item is being sent, except on eBay's sandbox, which has no picture
  // upload (`ebayHasPictureUpload`). There nothing is uploaded or stored
  // (`images` stays null) and every item sent carries NB's fixed sandbox
  // test picture instead, because the sandbox refuses an item with no
  // picture (25717). NB's no-photo hold is unchanged, and the content
  // fingerprint reads the copy's photo keys, never these URLs.
  const uploadsPictures = ebayHasPictureUpload(session.config);
  const uploadPlans = uploadsPictures ? plans.filter((p) => p.needsItem) : [];
  if (!uploadsPictures) {
    for (const p of plans) if (p.needsItem) p.imageUrls = [EBAY_SANDBOX_TEST_PICTURE_URL];
  }

  // NEO-415: the plan, the steps this run will take after the compare, in
  // order. A step the run turns out not to need (every card before it fell
  // out) is dropped.
  const needsUpload = uploadPlans.some((p) =>
    p.photos.some((photo) => !(p.link?.images ?? []).some((image) => reusable(image, photo.key, p.link?.status === "live"))),
  );
  ledger.add(
    (
      [
        ["photos", needsUpload],
        ["items", plans.some((p) => p.needsItem)],
        ["offers", plans.some((p) => p.needsOffer !== null || p.needsPriceQty) || withdrawFirst.length > 0],
        ["publish", plans.some((p) => p.needsPublish)],
        ["withdraw", withdrawLast.length > 0],
      ] as Array<[EbayStep, boolean]>
    )
      .filter(([, wanted]) => wanted)
      .map(([kind]) => ({ key: kind, kind })),
  );
  // No write here: the first step's start writes the whole plan.
  /** Starts a step (one write) and names it for a failure; not needed now: dropped. */
  const step = async (kind: EbayStep, needed: boolean): Promise<void> => {
    if (!needed) {
      ledger.drop(kind);
      return;
    }
    failingStep = kind;
    await ledger.start(kind);
  };

  await step("photos", needsUpload);
  // An upload eBay answers with a 400 is that card's picture refused
  // (`photoRefused`): the card says so and is not retried until something
  // about it changes. Any other upload failure (eBay busy: a 5xx such as
  // its 190000, a 429, slow, unreachable or unreadable; or a 403) stops the
  // uploads for this run: every card still needing one stays queued, the
  // photos step ends failed and the variant ends saying so in NB words, so
  // the next run (the sales poll's kick or a Sync press) tries again.
  let photosStopped: EbayFailure | null = null;
  for (const plan of uploadPlans) {
    const live = plan.link?.status === "live";
    const stored = plan.link?.images ?? [];
    const images: Array<{ url: string; photoToken: string; expiresAt?: number }> = [];
    let complete = true;
    let refused: EbayFailure | null = null;
    for (const photo of plan.photos) {
      const known = stored.find((image) => reusable(image, photo.key, live));
      if (known) {
        images.push(known);
        continue;
      }
      if (uploads >= MAX_EBAY_UPLOADS_PER_VARIANT || photosStopped !== null) {
        complete = false;
        break;
      }
      let bytes: ArrayBuffer | null = null;
      try {
        bytes = await fetchPhoto(photo.key, MAX_COPY_PHOTO_BYTES);
      } catch {
        bytes = null;
      }
      if (!bytes) {
        complete = false;
        break;
      }
      uploads += 1;
      const up = await uploadImage(ctx, session, {
        bytes,
        contentType: photo.contentType,
        fileName: `${photo.side}.${photo.contentType === "image/webp" ? "webp" : "jpg"}`,
      });
      if (!up.ok) {
        if (STOPPING.has(up.failure.kind)) return (await stopOn(up)) as VariantResult;
        if (photoRefused(up.failure)) refused = up.failure;
        else photosStopped = up.failure;
        complete = false;
        break;
      }
      images.push({
        url: up.value.url,
        photoToken: photo.key,
        ...(up.value.expiresAt !== null ? { expiresAt: up.value.expiresAt } : {}),
      });
    }
    if (refused !== null) {
      // eBay said no to this card's picture: the card shows eBay's reason, else NB's sentence.
      reject(plan, "photos", refused.errorIds ?? [], refused.errors, refusedStatusOf(refused));
      continue;
    }
    if (!complete) {
      // Some picture could not be sent this run: the card stays queued for the next.
      plan.failed = true;
      keepQueued.add(plan.target.cardId);
      continue;
    }
    plan.images = images;
    plan.imageUrls = images.map((image) => image.url);
  }
  // The photos step failed when eBay's upload stopped; the run goes on for
  // the cards whose pictures are in hand, and ends naming the photos step.
  if (photosStopped !== null) ledger.fail("photos");

  // 2. Inventory items.
  const itemPlans = plans.filter((p) => p.needsItem && !p.failed);
  await step("items", itemPlans.length > 0);
  for (let i = 0; i < itemPlans.length; i += EBAY_BULK_LIMIT) {
    if (!(await drainHeld())) {
      await flushLinks();
      await finish({ kind: "error", error: STOPPED_ERROR }, false);
      return { kind: "off" };
    }
    const chunk = itemPlans.slice(i, i + EBAY_BULK_LIMIT);
    const r = await bulkCreateOrReplaceInventoryItems(ctx, session, chunk.map(inventoryItemBody));
    flagRefusedCall(r, chunk.map((p) => ({ link: p.link, quantity: p.target.quantity })));
    const stop = await stopOn(r);
    if (stop) return stop;
    if (!r.ok) continue;
    const bySku = new Map(r.value.map((e) => [e.sku, e]));
    for (const plan of chunk) {
      const e = bySku.get(plan.target.sku);
      if (!e || e.statusCode < 200 || e.statusCode >= 300) reject(plan, "items", e?.errorIds ?? [], e?.errors, e?.statusCode);
    }
  }

  // 3. Offers: create new ones (adopting one eBay already holds for the SKU).
  const offerBody = (plan: Plan, withKeys: boolean): Record<string, unknown> => ({
    ...(withKeys ? { sku: plan.target.sku, marketplaceId: EBAY_MARKETPLACE_ID, format: "FIXED_PRICE" } : {}),
    availableQuantity: plan.target.quantity,
    categoryId: EBAY_CARD_CATEGORY_ID,
    listingDescription: plan.text.description,
    listingDuration: "GTC",
    listingPolicies: {
      fulfillmentPolicyId: plan.fulfillmentPolicyId,
      paymentPolicyId: settings.paymentPolicyId,
      returnPolicyId: settings.returnPolicyId,
      bestOfferTerms: { bestOfferEnabled: settings.bestOffer },
    },
    pricingSummary: { price: { value: centsToEbayValue(plan.target.priceCents as number), currency: "USD" } },
    merchantLocationKey: settings.merchantLocationKey,
  });
  const creates = plans.filter((p) => p.needsOffer === "create" && !p.failed);
  await step(
    "offers",
    plans.some((p) => !p.failed && ((p.needsOffer !== null && (p.needsOffer === "create" || p.offerId)) || (p.needsPriceQty && p.offerId))) ||
      overstocked.some((t) => !plans.some((p) => p.target === t)) ||
      withdrawFirst.length > 0,
  );
  for (let i = 0; i < creates.length; i += EBAY_BULK_LIMIT) {
    const chunk = creates.slice(i, i + EBAY_BULK_LIMIT);
    const r = await bulkCreateOffers(ctx, session, chunk.map((p) => offerBody(p, true)));
    const stop = await stopOn(r);
    if (stop) return stop;
    if (!r.ok) continue;
    const bySku = new Map(r.value.map((e) => [e.sku, e]));
    for (const plan of chunk) {
      const e = bySku.get(plan.target.sku);
      if (e && e.statusCode >= 200 && e.statusCode < 300 && e.offerId) {
        plan.offerId = e.offerId;
        plan.createdOffer = true;
      } else if (e && e.errorIds.some((id) => OFFER_EXISTS_ERROR_IDS.has(id))) {
        // An offer for this SKU already exists (a run that died before it
        // could record one): adopt it and bring it to NB's values.
        const found = await getOfferBySku(ctx, session, plan.target.sku);
        const s2 = await stopOn(found);
        if (s2) return s2;
        if (found.ok && found.value) {
          plan.offerId = found.value.offerId;
          // An unpublished offer names no listing: the one the link holds stays.
          // A different one replaces it, and the link remembers the old (NEO-1177).
          const stored = plan.listingId;
          plan.listingId = found.value.listingId ?? stored;
          if (stored !== null && plan.listingId !== stored) plan.retiredListingId = stored;
          plan.needsOffer = "replace";
          // A listing that is over is published again, never taken as live.
          if (found.value.published && found.value.listingId && !found.value.ended) plan.needsPublish = false;
        } else {
          reject(plan, "offers", e.errorIds, e.errors);
        }
      } else {
        reject(plan, "offers", e?.errorIds ?? [], e?.errors);
      }
      if (plan.offerId && !plan.failed) {
        linkWrites.push({
          cardId: plan.target.cardId,
          conditionCode: plan.target.conditionCode,
          sku: plan.target.sku,
          ...(plan.target.copy ? { copyId: plan.target.copy.copyId } : {}),
          offerId: plan.offerId,
          ...(plan.listingId ? { listingId: plan.listingId } : {}),
          ...(plan.retiredListingId ? { retiredListingId: plan.retiredListingId } : {}),
          status: plan.listingId && !plan.needsPublish ? "live" : "draft",
          ...picturesOf(plan),
        });
      }
    }
    await flushLinks();
  }

  const isServerError = (f: EbayFailure): boolean => f.kind === "http" && (f.httpStatus ?? 0) >= 500;
  /**
   * Deletes a listing's offer and makes a fresh one with NB's current values,
   * recording each as it lands. The caller has checked eBay and the lease.
   * The link drops the offer id BEFORE the delete, so a run lost at any point
   * leaves a link with no offer: the next one makes it, or adopts the SKU's.
   * It gets the id back only when eBay clearly did not delete. `gone`: eBay
   * holds no offer, so nothing is deleted. `not_cleared`: the link was not this
   * run's to change, and nothing was sent. `failure` null: eBay answered the
   * create, and refused the offer.
   */
  const remakeOffer = async (
    plan: Plan,
    status: "draft" | "ended",
    gone = false,
  ): Promise<
    | { outcome: "created" }
    | { outcome: "not_cleared" }
    | { outcome: "delete_failed"; failure: EbayFailure }
    | { outcome: "create_failed"; failure: EbayFailure | null; errorIds: number[]; errors?: EbayErrorDetail[] }
  > => {
    const offerId = plan.offerId as string;
    const setOffer = async (expected: string | null, next: string | null): Promise<boolean> =>
      await ctx.runMutation(internal.listingDrainEbay.setEbayLinkOffer, {
        ownerId,
        leaseToken,
        sku: plan.target.sku,
        expected,
        offerId: next,
      });
    await flushLinks();
    if (!(await setOffer(offerId, null))) return { outcome: "not_cleared" };
    const deleted = gone ? null : await deleteOffer(ctx, session, offerId);
    if (deleted && !deleted.ok) {
      // A timeout, the network, an unreadable answer or a 5xx may have deleted it.
      const { kind } = deleted.failure;
      if (kind !== "timeout" && kind !== "network" && kind !== "bad_response" && !isServerError(deleted.failure)) {
        await setOffer(null, offerId);
      }
      return { outcome: "delete_failed", failure: deleted.failure };
    }
    plan.offerId = null;
    const created = await bulkCreateOffers(ctx, session, [offerBody(plan, true)]);
    if (!created.ok) {
      return { outcome: "create_failed", failure: created.failure, errorIds: created.failure.errorIds ?? [] };
    }
    const entry = created.value.find((e) => e.sku === plan.target.sku);
    if (!entry || entry.statusCode < 200 || entry.statusCode >= 300 || !entry.offerId) {
      return { outcome: "create_failed", failure: null, errorIds: entry?.errorIds ?? [], errors: entry?.errors };
    }
    plan.offerId = entry.offerId;
    plan.needsOffer = null;
    linkWrites.push({
      cardId: plan.target.cardId,
      conditionCode: plan.target.conditionCode,
      sku: plan.target.sku,
      ...(plan.target.copy ? { copyId: plan.target.copy.copyId } : {}),
      offerId: plan.offerId,
      status,
      ...picturesOf(plan),
    });
    await flushLinks();
    return { outcome: "created" };
  };

  // 4. Offers: replace the ones whose policies (or, for a returning or
  //    adopted listing, anything) changed. One call each.
  for (const plan of plans.filter((p) => p.needsOffer === "replace" && !p.failed && p.offerId)) {
    if (!(await drainHeld())) {
      await flushLinks();
      await finish({ kind: "error", error: STOPPED_ERROR }, false);
      return { kind: "off" };
    }
    const r = await updateOffer(ctx, session, plan.offerId as string, offerBody(plan, false));
    if (!r.ok && STOPPING.has(r.failure.kind)) return (await stopOn(r)) as VariantResult;
    if (r.ok) continue;
    const stuckDraft =
      !plan.recreated &&
      plan.listingId === null &&
      (plan.link === null || plan.link.status === "draft") &&
      (r.failure.errorIds ?? []).some((id) => DRAFT_OFFER_STUCK_ERROR_IDS.has(id));
    if (!stuckDraft) {
      reject(plan, "offers", r.failure.errorIds ?? [], r.failure.errors, refusedStatusOf(r.failure));
      continue;
    }

    // eBay will not take an update to this never-published offer (25604):
    // delete it, make a fresh one with the current values and let the
    // publish step take it live. Once per card per run (NEO-801).
    plan.recreated = true;
    const logRecreate = (outcome: string, errorIds: readonly number[]) =>
      console.log(
        JSON.stringify({ msg: "ebay_offer_recreated", platform: "ebay", outcome, errorIds: errorIds.slice(0, 5) }),
      );
    // Delete only an offer eBay itself positively reports as UNPUBLISHED with no
    // listing: read it right before the delete. Anything else (published, a
    // listing id, another or no offer, a read that failed) keeps the original
    // refusal and deletes nothing.
    const current = await getOfferBySku(ctx, session, plan.target.sku);
    if (!current.ok && STOPPING.has(current.failure.kind)) return (await stopOn(current)) as VariantResult;
    if (
      !current.ok ||
      !current.value ||
      current.value.offerId !== plan.offerId ||
      current.value.unpublished !== true ||
      current.value.listingId !== null
    ) {
      logRecreate("not_unpublished", r.failure.errorIds ?? []);
      reject(plan, "offers", r.failure.errorIds ?? [], r.failure.errors);
      continue;
    }
    // The run's lease can be lost during the read: stop before deleting.
    if (!(await drainHeld())) {
      await flushLinks();
      await finish({ kind: "error", error: STOPPED_ERROR }, false);
      return { kind: "off" };
    }
    const remade = await remakeOffer(plan, "draft");
    if (remade.outcome === "not_cleared") {
      logRecreate("not_cleared", r.failure.errorIds ?? []);
      reject(plan, "offers", r.failure.errorIds ?? [], r.failure.errors);
      keepQueued.add(plan.target.cardId);
    } else if (remade.outcome === "delete_failed") {
      logRecreate("delete_failed", remade.failure.errorIds ?? []);
      if (STOPPING.has(remade.failure.kind)) return (await stopOn({ ok: false, failure: remade.failure })) as VariantResult;
      reject(plan, "offers", remade.failure.errorIds ?? [], remade.failure.errors);
    } else if (remade.outcome === "create_failed") {
      logRecreate("create_failed", remade.errorIds);
      if (remade.failure) return (await stopOn({ ok: false, failure: remade.failure })) as VariantResult;
      reject(plan, "offers", remade.errorIds, remade.errors);
    } else {
      logRecreate("recreated", r.failure.errorIds ?? []);
    }
  }

  // 5. Price and quantity on live listings that changed only those (the
  //    offers step: an update of the offer and its item's quantity).
  const priceQty = plans.filter((p) => p.needsPriceQty && !p.failed && p.offerId);
  for (let i = 0; i < priceQty.length; i += EBAY_BULK_LIMIT) {
    const chunk = priceQty.slice(i, i + EBAY_BULK_LIMIT);
    const r = await bulkUpdatePriceQuantity(
      ctx,
      session,
      chunk.map((p) => ({
        sku: p.target.sku,
        offerId: p.offerId as string,
        quantity: p.target.quantity,
        price: { value: centsToEbayValue(p.target.priceCents as number), currency: "USD" as const },
      })),
    );
    flagRefusedCall(r, chunk.map((p) => ({ link: p.link, quantity: p.target.quantity })));
    const stop = await stopOn(r);
    if (stop) return stop;
    if (!r.ok) continue;
    for (const plan of chunk) {
      const e = r.value.find((x) => x.offerId === plan.offerId || x.sku === plan.target.sku);
      if (!e || e.statusCode < 200 || e.statusCode >= 300) reject(plan, "offers", e?.errorIds ?? [], e?.errors, e?.statusCode);
    }
  }

  // A live listing that was held back, or whose revision did not go through,
  // still comes down to the count NB holds, at the price it already has.
  const reductions = overstocked.filter((t) => !plans.some((p) => p.target === t && !p.failed && p.offerId));
  let reduced = 0;
  for (let i = 0; i < reductions.length; i += EBAY_BULK_LIMIT) {
    if (!(await drainHeld())) {
      await flushLinks();
      await finish({ kind: "error", error: STOPPED_ERROR }, false);
      return { kind: "off" };
    }
    failingStep = "offers";
    const chunk = reductions.slice(i, i + EBAY_BULK_LIMIT).map((t) => {
      const link = links.get(t.sku) as LinkOut;
      return { t, link, pushed: link.pushed as NonNullable<LinkOut["pushed"]> };
    });
    const r = await bulkUpdatePriceQuantity(
      ctx,
      session,
      chunk.map(({ t, link, pushed }) => ({
        sku: t.sku,
        offerId: link.offerId as string,
        quantity: t.quantity,
        price: { value: centsToEbayValue(pushed.priceCents), currency: "USD" as const },
      })),
    );
    flagRefusedCall(r, chunk.map(({ t, link }) => ({ link, quantity: t.quantity })));
    const stop = await stopOn(r);
    if (stop) return stop;
    if (!r.ok) continue;
    for (const { t, link, pushed } of chunk) {
      const e = r.value.find((x) => x.offerId === link.offerId || x.sku === t.sku);
      if (!e || e.statusCode < 200 || e.statusCode >= 300) {
        stillOver.add(t.cardId);
        const problem: StoredProblem = {
          cardId: t.cardId,
          reason: "rejected",
          detail: rejectedDetail("offers", e?.errorIds ?? [], e?.errors),
        };
        problems.push(problem);
        if (isStandingRefusal(e?.statusCode)) flagOver(problem, link, t.quantity, e?.errors);
        continue;
      }
      reduced += 1;
      // It came down after all: any mark a refused revision made this run goes.
      stuckSets = stuckSets.filter((s) => s.linkId !== link.linkId);
      for (const problem of stillUpProblems.get(t.sku) ?? []) delete problem.stillUp;
      linkWrites.push({
        cardId: t.cardId,
        conditionCode: t.conditionCode,
        sku: t.sku,
        status: "live",
        pushed: { ...pushed, quantity: t.quantity },
      });
    }
    await flushLinks();
  }
  for (const link of withdrawFirst) {
    if (takenEarly.has(link)) continue;
    const r = await takeDownFirst(link);
    if ("end" in r) return r.end;
  }
  // NEO-979: `keepQueued` holds only a row that is there. A card waiting with none
  // (a Sync press) is queued, so the next run publishes it.
  const queuedCards = new Set(mineCards.values());
  const unqueued = new Set<Id<"cardChecklist">>([...stuckCards].filter((id) => !queuedCards.has(id)));
  for (const plan of plans) {
    if (plan.needsPublish && !plan.failed && (stillOver.has(plan.target.cardId) || waiting.has(plan))) {
      plan.failed = true;
      keepQueued.add(plan.target.cardId);
      if (!queuedCards.has(plan.target.cardId)) unqueued.add(plan.target.cardId);
    }
  }
  const toQueue = [...unqueued];
  for (let i = 0; i < toQueue.length; i += READ_CHUNK) {
    await ctx.runMutation(internal.listingOutbox.queueOwnerCards, {
      ownerId,
      cardIds: toQueue.slice(i, i + READ_CHUNK),
      platforms: [platform],
    });
  }

  /** A listing's link as this run leaves it: live with its listing id, or a draft. */
  const landedLink = (plan: Plan): LinkWrite => ({
    cardId: plan.target.cardId,
    conditionCode: plan.target.conditionCode,
    sku: plan.target.sku,
    ...(plan.target.copy ? { copyId: plan.target.copy.copyId } : {}),
    offerId: plan.offerId as string,
    ...(plan.listingId ? { listingId: plan.listingId } : {}),
    ...(plan.retiredListingId ? { retiredListingId: plan.retiredListingId } : {}),
    status: plan.listingId !== null ? "live" : "draft",
    ...picturesOf(plan),
    pushed: {
      quantity: plan.target.quantity,
      priceCents: plan.target.priceCents as number,
      fulfillmentPolicyId: plan.fulfillmentPolicyId,
      paymentPolicyId: settings.paymentPolicyId,
      returnPolicyId: settings.returnPolicyId,
      bestOffer: settings.bestOffer,
      contentHash: plan.contentHash,
    },
  });

  // 6. Publish new and returning listings: one publish per offer, at most
  //    EBAY_PUBLISH_CONCURRENCY at once. eBay refusing an offer rejects that
  //    card; eBay busy (5xx, 429) is retried once inside `publishOffer`, and
  //    that publish counts as in flight until its retry is back. A publish
  //    still answered 5xx holds only its card (NEO-1177): the rest go on, the
  //    card is named and its queued row stays for the next run. Any other
  //    failure (429, a timeout, the network, signed out, an answer NB can't
  //    read), or `EBAY_PUBLISH_OUTAGE_FAILURES` 5xx with nothing landed,
  //    starts no further publish and stops the run once the ones in flight are
  //    back. A stop names only the cards eBay answered 5xx, never one for the
  //    failure that stopped it. Every publish that landed before a
  //    stop is recorded first (its listing id, and the one a republish
  //    replaced): a live listing NB does not know about is a lost link.
  //
  //    An offer eBay held before this run whose publish answers 500 with 25001
  //    (seen on a listing that ended by selling out) is deleted, made again and
  //    published once, after the concurrent publishes, one card at a time, and
  //    only when eBay positively shows nothing up for the SKU and names that
  //    offer (or holds none at all: then there is nothing to delete). A run
  //    that has lost the drain publishes nothing more.
  const publishes = plans.filter((p) => p.needsPublish && !p.failed && p.offerId);
  await step("publish", publishes.length > 0);
  if (publishes.length > 0 && !(await drainHeld())) {
    await flushLinks();
    await finish({ kind: "error", error: STOPPED_ERROR }, false);
    return { kind: "off" };
  }
  const publishedNow: Plan[] = [];
  const publishHalt: { failure: EbayFailure | null } = { failure: null };
  /** Publishes eBay answered 5xx, retry included, and NB has not got live since. */
  const serverFailed = new Map<Plan, EbayFailure>();
  const unsent = new Set(publishes);
  const ebayDown = (): boolean => publishedNow.length === 0 && serverFailed.size >= EBAY_PUBLISH_OUTAGE_FAILURES;
  const landed = (plan: Plan, listingId: string): void => {
    // A republish gets a new listing id; a late sale may still name the old one.
    if (plan.listingId !== null && plan.listingId !== listingId) plan.retiredListingId = plan.listingId;
    plan.listingId = listingId;
    publishedNow.push(plan);
  };
  let recorded = 0;
  const recordPublished = async (): Promise<void> => {
    for (const plan of publishedNow.slice(recorded)) linkWrites.push(landedLink(plan));
    recorded = publishedNow.length;
    await flushLinks();
  };
  /** Held cards with no queued row (a Sync press): queued, so the next run tries them. */
  const heldUnqueued = new Set<Id<"cardChecklist">>();
  const holdQueued = (plan: Plan): void => {
    keepQueued.add(plan.target.cardId);
    if (!queuedCards.has(plan.target.cardId)) heldUnqueued.add(plan.target.cardId);
  };

  /** Every publish eBay answered 5xx, and NB did not get live, names its card. */
  const nameServerFailed = (): void => {
    for (const plan of serverFailed.keys()) {
      plan.failed = true;
      problems.push({ cardId: plan.target.cardId, reason: "rejected", detail: EBAY_PUBLISH_SYSTEM_ERROR });
    }
  };

  /** The run lost the drain part-way through publishing: its 5xx cards are named, nothing more is sent. */
  const stoppedPublishing = async (): Promise<VariantResult> => {
    nameServerFailed();
    await flushLinks();
    await finish(
      {
        kind: "error",
        error: STOPPED_ERROR,
        problems: storedProblems(problems, MAX_STORED_PROBLEMS),
        problemsTotal: problems.length,
      },
      false,
    );
    return { kind: "off" };
  };

  // NEO-1177: the recovery's own counts: listings tried, and tries eBay failed.
  let recoveryTries = 0;
  let recoveriesFailed = 0;
  /**
   * Makes a listing's offer again after its publish system error, once a run.
   * Whatever fails, the card is held; a failure that would stop a publish run
   * sets `publishHalt`. `end`: the run is over.
   */
  const recoverPublish = async (plan: Plan): Promise<{ end: VariantResult } | null> => {
    plan.recreated = true;
    recoveryTries += 1;
    let offers: EbayOfferSeen[] = [];
    let offerIds: string[] = [];
    const log = (outcome: string, errorIds: readonly number[] = []) =>
      console.log(
        JSON.stringify({
          msg: "ebay_offer_recreated",
          platform: "ebay",
          outcome,
          cause: PUBLISH_SYSTEM_ERROR_ID,
          offers,
          errorIds: errorIds.slice(0, 5),
        }),
      );
    const failed = (outcome: string, failure: EbayFailure | null, errorIds = failure?.errorIds ?? []) => {
      recoveriesFailed += 1;
      log(outcome, errorIds);
      if (failure && (failure.kind !== "http" || failure.httpStatus === 429)) publishHalt.failure ??= failure;
    };
    // Delete only when eBay positively shows nothing up for the SKU.
    const down = await isSkuListingDown(ctx, session, plan.target.sku, (seen, ids) => {
      offers = seen;
      offerIds = ids;
    });
    if (!down.ok) {
      failed("read_failed", down.failure);
      return null;
    }
    if (!down.value) {
      log("listing_up");
      return null;
    }
    // No offer at all: one is made and nothing deleted. Otherwise the read
    // must name the offer NB means to delete.
    const gone = offers.length === 0;
    if (!gone && !offerIds.includes(plan.offerId as string)) {
      log("offer_mismatch");
      return null;
    }
    // The run's lease can be lost during the read: stop before deleting.
    if (!(await drainHeld())) return { end: await stoppedPublishing() };
    const status = plan.link === null || plan.link.status === "draft" ? "draft" : "ended";
    const remade = await remakeOffer(plan, status, gone);
    if (remade.outcome === "not_cleared") {
      log("not_cleared");
      return null;
    }
    if (remade.outcome === "delete_failed") {
      failed("delete_failed", remade.failure);
      return null;
    }
    if (remade.outcome === "create_failed") {
      failed("create_failed", remade.failure, remade.errorIds);
      return null;
    }
    // The new offer id is recorded; a run that lost the drain publishes nothing.
    if (!(await drainHeld())) return { end: await stoppedPublishing() };
    const r = await publishOffer(ctx, session, plan.offerId as string, opts.pause);
    if (!r.ok) {
      if (isServerError(r.failure)) serverFailed.set(plan, r.failure);
      failed("publish_failed", r.failure);
      if (!isServerError(r.failure)) publishHalt.failure ??= r.failure;
      return null;
    }
    const e = r.value;
    if (e.statusCode >= 200 && e.statusCode < 300 && e.listingId) {
      serverFailed.delete(plan);
      landed(plan, e.listingId);
      await recordPublished();
      log("recreated");
    } else {
      // eBay refused the fresh offer: the card says why, and stays queued.
      serverFailed.delete(plan);
      reject(plan, "publish", e.errorIds, e.errors);
      holdQueued(plan);
      log("publish_failed", e.errorIds);
    }
    return null;
  };

  for (let round = 0; ; round += 1) {
    if (round > 0 && !(await drainHeld())) return await stoppedPublishing();
    await inPool(
      [...unsent],
      EBAY_PUBLISH_CONCURRENCY,
      async (plan) => {
        unsent.delete(plan);
        const r = await publishOffer(ctx, session, plan.offerId as string, opts.pause);
        if (!r.ok) {
          if (isServerError(r.failure)) serverFailed.set(plan, r.failure);
          else publishHalt.failure ??= r.failure;
          return;
        }
        const e = r.value;
        if (e.statusCode >= 200 && e.statusCode < 300 && e.listingId) landed(plan, e.listingId);
        else reject(plan, "publish", e.errorIds, e.errors);
      },
      () => publishHalt.failure !== null || ebayDown(),
    );
    if (serverFailed.size > 0 || publishHalt.failure) await recordPublished();
    // Recovery comes before the outage call, so several sold-out listings
    // relisted at once are made again, not read as eBay down.
    for (const [plan, failure] of [...serverFailed]) {
      if (publishHalt.failure || recoveryTries >= MAX_EBAY_PUBLISH_RECREATES_PER_VARIANT) break;
      if (publishedNow.length === 0 && recoveriesFailed >= EBAY_PUBLISH_OUTAGE_FAILURES) break;
      if (plan.recreated || plan.createdOffer || !(failure.errorIds ?? []).includes(PUBLISH_SYSTEM_ERROR_ID)) continue;
      const over = await recoverPublish(plan);
      if (over) return over.end;
    }
    if (ebayDown()) publishHalt.failure ??= [...serverFailed.values()][0];
    if (publishHalt.failure || unsent.size === 0) break;
  }

  nameServerFailed();
  if (publishHalt.failure) {
    const stop = await stopOn({ ok: false, failure: publishHalt.failure });
    if (stop) return stop;
  }
  for (const plan of serverFailed.keys()) holdQueued(plan);
  const held = [...heldUnqueued];
  for (let i = 0; i < held.length; i += READ_CHUNK) {
    await ctx.runMutation(internal.listingOutbox.queueOwnerCards, {
      ownerId,
      cardIds: held.slice(i, i + READ_CHUNK),
      platforms: [platform],
    });
  }

  // Record every listing that landed.
  let pushedCount = reduced;
  for (const plan of plans) {
    if (plan.failed || !plan.offerId) continue;
    // Every plan still standing either was live or was published just now.
    pushedCount += 1;
    linkWrites.push(landedLink(plan));
  }
  // A listing that failed after its offer existed keeps its link, unchanged.
  await flushLinks();

  // 7. Withdraw live listings whose count went to 0, or whose card NB can no
  //    longer list (NEO-973).
  await step("withdraw", withdrawLast.length > 0);
  for (const link of withdrawLast) {
    const r = await withdraw(link);
    if ("end" in r) return r.end;
  }
  await flushLinks();

  // Listed now: the live listings read at the start, plus those published
  // this run, less those withdrawn.
  const liveNow = new Set([...links.values()].filter((l) => l.status === "live").map((l) => l.sku));
  for (const plan of plans) if (!plan.failed && plan.listingId !== null) liveNow.add(plan.target.sku);
  for (const sku of withdrawn) liveNow.delete(sku);
  const listedNow = liveNow.size;
  const conditionsPushed = [
    ...new Set(plans.filter((p) => !p.failed && p.listingId !== null).map((p) => p.target.conditionCode as EbayConditionCode)),
  ];
  if (photosStopped !== null) {
    // eBay's photo upload stopped part-way: what landed is recorded and its
    // rows clear; the cards still waiting on a picture keep theirs. The steps
    // after the photos finished, so they end done; only photos reads failed.
    ledger.endWorking();
    await finish(
      {
        kind: "error",
        error: sayEbayStepFailure("photos", photosStopped),
        problems: storedProblems(problems, MAX_STORED_PROBLEMS),
        problemsTotal: problems.length,
        conditionsPushed,
      },
      true,
    );
    return { kind: "error" };
  }
  await finish(
    {
      kind: "ok",
      counts: { listed: listedNow, pushed: pushedCount + zeroed, zeroed, skipped: distinctCards(problems) },
      problems: storedProblems(problems, MAX_STORED_PROBLEMS),
      problemsTotal: problems.length,
      conditionsPushed,
    },
    true,
  );
  return { kind: "ok" };
}

/** What a link records of the pictures a plan sent (or left as they were). */
function picturesOf(plan: Plan): Pick<LinkWrite, "images" | "photoCopyId"> {
  return {
    ...(plan.images ? { images: plan.images } : {}),
    ...(plan.target.photoCopyId ? { photoCopyId: plan.target.photoCopyId } : {}),
  };
}

/** The inventory item NB sends for one listing (Sell Inventory InventoryItem). */
function inventoryItemBody(plan: Plan): Record<string, unknown> {
  return {
    sku: plan.target.sku,
    locale: EBAY_LOCALE,
    condition: EBAY_UNGRADED_CONDITION,
    conditionDescriptors: [
      { name: EBAY_CARD_CONDITION_DESCRIPTOR, values: [EBAY_DESCRIPTOR_VALUE[plan.target.conditionCode]] },
    ],
    availability: { shipToLocationAvailability: { quantity: plan.target.quantity } },
    packageWeightAndSize: plan.package,
    product: {
      title: plan.text.title,
      description: plan.text.description,
      aspects: plan.aspects,
      imageUrls: plan.imageUrls,
    },
  };
}
