/**
 * NEO-370 — the order poll: what sold on a listing platform comes back to NB.
 * BuySportsCards, eBay and MySlabs.
 *
 * Every 15 minutes (`crons.ts`) `pollAll` lists the owners with a BSC
 * listing state that is not dormant (`marketplaceListingStates` on
 * `by_platform_dormant_polled`, never-polled first) and schedules
 * `pollOwner` for each LISTING owner (`listingOutbox.pollsSales`, the same
 * rule as pushing: Revision 5, a saved sign-in is listing and selling). A row
 * held off by the E2E test marker is skipped (the tick stamps it
 * `lastPolledAt` so it moves to the back of the read, never holding a slot).
 * Nothing is read or written while NB has paused the platform. Until it
 * records itself done, each tick also starts the one-time pass that sets up
 * sign-ins saved before Revision 5 (`listingSync.setUpSavedSignInsPage`). The credential
 * gate: an owner with no saved BSC credentials is not polled (their state
 * goes dormant), and one whose session needs a fresh sign-in is polled at
 * most hourly (`reauthPollAt`), so a dead session is not logged into every
 * tick. One owner's poll:
 *
 *   1. reads order history newest first, every status, until it reaches the
 *      stored cursor (`orderCursorAt`, the newest order date seen; a new
 *      state row's cursor starts at its creation, less a grace for BSC's
 *      zone-less dates, so the seller's history from before NB is not
 *      imported);
 *   2. fetches the detail of each new order, of each stored order whose
 *      status moved, and of stored orders not yet final that the history
 *      pages did not reach;
 *   3. projects each to `marketplaceSales` (no buyer data, ever) and applies
 *      each sold line EXACTLY ONCE: the SKU names the NB card and box; the
 *      card's own `platformData.bsc.ref` must be the line's BSC card id (the
 *      exactly-one guard); the owner's raw copies of that card in a LISTED
 *      box (or in the box the SKU names: a listing pushed before that box
 *      was set to in-person) in the NB conditions that fold into the sold
 *      BSC condition are lowered oldest first (the SKU's box wins a tie)
 *      through the app's own write path
 *      (`applyCopyChanges`), so counts, smart-binder fits and the listing
 *      outbox all follow. Lowering and flipping `applied` share a mutation.
 *      A sold copy's photos are KEPT (Jason, 2026-11-01), unlike a manual
 *      delete: a sale that removes a line leaves its `collectionCopyPhotos`
 *      rows (and R2 objects) behind, pointing at a copy that is gone. Every
 *      reader goes through a live copy but the Pick List, which reads them by
 *      the sold copy's id; the per-user test
 *      reset and the global drain clear them by owner / by table. NEO-973: a
 *      boxed copy of the card left with no photo gets a second row on the same
 *      files (`copyPhotos.passPhotosOn`). A cleanup
 *      (or a use for them on the sold record, NEO-371) is expected later.
 *
 * eBay (NEO-415) polls the same way per owner with its own read
 * (`pollEbaySteps`: orders modified since the cursor) and its own guard
 * (`applyEbayLine`: NB's link row for the SKU must hold the sold eBay item
 * id). Its stored status is one of eBay's own words
 * (`lib/ebayListing.ebayOrderStatus`). NEO-520: every readable eBay line is
 * stored, NB's or not, with eBay's line title as its label
 * (`projectEbayOrderForRecord`); a line with no NB SKU is refused as
 * "unmatched" and lowers nothing, so the seller pulls it by hand from the Pick
 * List. An order with no NB line is stored only when it was placed on or after
 * the state row's floor (`ebayOrdersFloor`: Jason's 11/11 date for a row made
 * before NEO-520 shipped, the row's own creation for any later one; fixed for
 * the row's life): the seller's eBay history from before is not imported.
 * Each platform's order read has a version (`ORDER_READ_VERSION`); a state
 * row last read under an older one reads from its floor until a read
 * completes or the catch-up runs out, so the eBay orders NEO-415 skipped are
 * read again. New rows are stamped with the current version at insert.
 *
 * MySlabs (NEO-749) sells one slab at a time: a sale is a slab, its order id and
 * order number the slab id, its status one of three NB words
 * (`lib/myslabsSales`). The webhook (`myslabsWebhook.ts`) is only a hint that
 * schedules a re-read of the slab; this poll is the backstop (`pollMyslabsSteps`:
 * the sold list newest payment first to the cursor, then a few stored pending
 * sales). Both run `recordMyslabsSlab` then `applyMyslabsLine`. A sale awaiting
 * payment is stored and lowers nothing (its link goes `pending`, which the drain
 * leaves alone); a paid slab lowers the ONE copy it stood for exactly once (the
 * SKU names the card, the link row's slab id is the guard), the link goes `sold`
 * with the old slab id remembered, and the card is queued so the next drain posts
 * a new slab when copies remain. A non-payment lowers nothing and puts the link
 * back to `live`. No buyer or payment field is ever read. A throttled owner
 * (`throttledUntil`) is not polled until MySlabs' own time.
 *
 * After each owner's poll `finishPoll` kicks the owner's listing drain when
 * changes are queued: that is the cron's half of the drain triggers.
 *
 * A cancelled order lowers nothing; a cancel that lands after a line was
 * applied is left for the operator (the line stays `applied` on a CANCELLED
 * order; NB never restores on its own). A status NB does not know is stored
 * and not applied.
 *
 * The cursor moves only when a poll read everything back to it and every
 * order it fetched was stored, so a failed poll is simply redone.
 *
 * NEO-1118 — an eBay order notice can ask for one seller's poll to run now
 * (`requestEbayNudge` → `runEbayNudge`): the same poll under the same lease,
 * with `holdCursor`, so it moves neither the cursor nor the read version and
 * the cron still reads the same window again.
 */
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { listingPlatformValidator, saleItemListedValidator, saleShipmentValidator } from "./schema";
import { slotIds } from "./platformSlots";
import { newScanPageToken } from "./shipmentTracking";
import type { SaleShipment } from "./lib/saleShipments";
import {
  applyCopyChanges,
  changeOf,
  counted,
  MAX_LINES_PER_CARD,
  pocketEmptied,
  type CountChange,
} from "./collection";
import {
  enqueueListingCards,
  kickListingDrain,
  LISTING_CREDENTIAL_SITE,
  LISTING_PLATFORMS,
  listingCredentialOf,
  listsOnMarketplaces,
  platformReachable,
  pollsSales,
} from "./listingOutbox";
import {
  ebayStatusDisposition,
  isFinalEbayStatus,
  LISTED_TITLE_MAX,
  nbConditionsOfBucket,
  ordersModifiedSinceFilter,
  ebaySkuCondition,
  ebayCopySkuOf,
  EBAY_SHARED_SKU_PREFIX,
  parseEbaySku,
  projectEbayOrder,
  type EbayProjectedOrder,
} from "./lib/ebayListing";
import { getOrdersPage, getShippingFulfillments, openEbaySellerSession, EBAY_ORDERS_PAGE } from "./adapters/ebaySeller";
import {
  getSlab,
  listMySlabsPage,
  openMyslabsSellerSession,
  type MyslabsSlab,
} from "./adapters/myslabsSeller";
import {
  isFinalMyslabsStatus,
  myslabsGradedSaleCondition,
  myslabsSaleConditionOf,
  myslabsSlabState,
  myslabsSoldDateMs,
  myslabsStatusDisposition,
  MYSLABS_SALE_STATUS,
  parseMyslabsSku,
} from "./lib/myslabsSales";
import { MYSLABS_PAGE_COUNT, myslabsGradeNumber, myslabsSkuOwnerPart, nbConditionsOfMyslabsCode } from "./lib/myslabsListing";
import { recordUnreadableOrderDate } from "./observability";
import { isPlatformPaused } from "./marketplacePause";
import { savedSignInsPassDone } from "./listingSync";
import { isBscRawCondition, nbConditionsFor, type BscEra } from "./lib/bscConditions";
import { eraOfVariant } from "./lib/eraOfVariant";
import {
  BSC_LISTED_BOUNDS,
  bscListedText,
  bscOrderDisposition,
  chooseCopiesToLower,
  type SaleDecrement,
  type BscOrder,
} from "./lib/bscOrders";
import { parseListingSku } from "./lib/listingSku";
import { copyPhotoObjectKey } from "./copyPhotos";
import { chooseUnownedSaleCopies, isDistinctCopy } from "./lib/distinctCopies";
import { compareCopiesOldestFirst } from "./lib/listingCopyOrder";
import { chooseInPersonCopies, IN_PERSON_SALE_STATUS, inPersonDisposition } from "./lib/inPersonSales";
import { resolveSticker, stickerByToken } from "./lib/saleStickerResolve";
import { MAX_FROM_PER_SALE, MAX_PICK_FROM, orderShipped, pullOpenOf, saleItemKey } from "./lib/pickLines";
import { isTestSaleOrderId } from "./lib/testSeedMarks";
import { MAX_SHIP_GROUP, shipGroupKeyOf } from "./lib/saleGroups";
import {
  BSC_ORDER_PAGE_SIZE,
  closeBscSellerSession,
  openBscSellerSession,
  readBscOrder,
  readBscOrderHistory,
  type BscSellerFailure,
} from "./adapters/bscSeller";

/** Owners one cron tick schedules (never-polled and oldest-polled first). */
export const MAX_OWNERS_PER_TICK = 500;
/** Spacing between the scheduled per-owner polls, so a tick is not one burst. */
export const POLL_STAGGER_MS = 2000;
/**
 * The window a tick's polls are spread over: under the 15-minute interval,
 * so one tick's last poll starts before the next tick's first. The stagger
 * shrinks to fit it (`pollStaggerMs`).
 */
export const POLL_SPREAD_MS = 14 * 60 * 1000;
/** While an owner's credentials need a fresh sign-in, their poll runs at most this often. */
export const REAUTH_POLL_INTERVAL_MS = 60 * 60 * 1000;
/** History pages one poll reads before giving up on reaching the cursor. */
export const MAX_HISTORY_PAGES = 10;
/** Stored, not-final orders one poll re-reads when the history did not reach them. */
export const MAX_OPEN_ORDER_REFRESH = 20;
/** Stored orders the "which are still open" read looks at. */
const OPEN_ORDER_SCAN = 200;
/** Order lines one apply mutation handles. */
export const SALE_ITEMS_PER_APPLY = 25;
/** An order with more lines than this is refused and reported (array cap headroom). */
export const MAX_SALE_ITEMS = 2000;
/**
 * BSC order dates carry no zone and are read as UTC (`parseBscDate`). If BSC
 * writes them in US local time, a date reads up to 8 hours early, so a new
 * state row's first cursor starts this much before its creation: an order
 * placed just after NB started listing is never skipped. Anything older that
 * this lets in has no NB SKU and is stored as unmatched, never applied.
 */
export const INITIAL_CURSOR_GRACE_MS = 12 * 60 * 60 * 1000;

/**
 * NEO-520 — 2026-11-11 00:00 US Central (06:00 UTC), the day NB began storing
 * eBay orders that hold no NB line (Jason chose the date). The floor of every
 * eBay state row made before `EBAY_FLOOR_LEGACY_CUTOFF_MS` (`ebayOrdersFloor`).
 * A time only, never a test of what the order holds.
 */
export const EBAY_OTHER_ORDERS_FLOOR_MS = Date.parse("2026-11-11T06:00:00Z");

/**
 * NEO-520 — 2026-11-13 00:00 US Central (06:00 UTC). Rows that existed before
 * NEO-520 shipped take Jason's 11/11 date (`EBAY_OTHER_ORDERS_FLOOR_MS`);
 * later rows never read before their own connection.
 */
export const EBAY_FLOOR_LEGACY_CUTOFF_MS = Date.parse("2026-11-13T06:00:00Z");

/**
 * NEO-520 — the floor for eBay orders with no NB line: such an order is
 * stored only when placed on or after it, and the catch-up
 * (`ORDER_READ_VERSION`) reads from it. A row created before
 * `EBAY_FLOOR_LEGACY_CUTOFF_MS` gets `EBAY_OTHER_ORDERS_FLOOR_MS`; any later
 * row gets its own `_creationTime`.
 *
 * The floor must be STABLE for the row's life: once a foreign-only order is
 * stored, a later status change on it is read again only if it still projects
 * (`projectEbayOrderForRecord`), so a floor that moved past it would leave the
 * stored order stale for good. `_creationTime` never moves. `listingStartedAt`
 * is NOT used: it is cleared when listing stops or goes dormant
 * (`listingDrain`, `listingOutbox`, `listingSync.holdTestListingOff`) and
 * re-stamped to "now" on every restart (`listingSync.setUpListing`).
 */
export function ebayOrdersFloor(stateCreationTime: number): number {
  return stateCreationTime < EBAY_FLOOR_LEGACY_CUTOFF_MS ? EBAY_OTHER_ORDERS_FLOOR_MS : stateCreationTime;
}

/**
 * NEO-520 — the version of each platform's order read. A state row whose
 * `orderReadVersion` (absent = 1) is below its platform's reads from the
 * earlier of its cursor and its floor (`pollInput`, flagged `rewound`) until
 * `finishPoll` stamps the version: on a complete read (alongside the cursor),
 * or when the catch-up runs out of pages (cursor left where it was). Rows are
 * stamped with the current version at insert (`listingSync`), so only rows
 * that predate a bump catch up. Only a platform with a floor (eBay) is
 * rewound; bumping BSC needs a floor first. Version 2 of eBay's read stores
 * every line, not only NB's. Version 3 of eBay's read stores `refundedCents`,
 * the partly-refunded-and-shipped status word and `shipGroupKey` (NEO-903), so
 * a stored row catches up. A re-read is safe: `recordOrderCore` upserts by
 * order and line key and never resets `applied`, `from` or `pulledAt`.
 */
export const ORDER_READ_VERSION: Readonly<Record<Platform, number>> = { bsc: 1, ebay: 3, myslabs: 1 };

/** NEO-903 — most eBay orders read as one (`lib/saleGroups`); re-exported where the plan names it. */
export { MAX_SHIP_GROUP };

/** The platforms the poll reads: the listing platforms (never in person). */
type Platform = typeof listingPlatformValidator.type;
/** NEO-831: where a stored sale happened: a listing platform, or in person. */
type SalePlatform = Doc<"marketplaceSales">["platform"];
type SaleItem = Doc<"marketplaceSales">["items"][number];

/** Statuses after which BSC will not change the order again. */
const FINAL_STATUSES = new Set(["SHIPPED", "PARTIALLY_REFUNDED_SHIPPED", "CANCELLED"]);

export function isFinalOrderStatus(status: string, platform: SalePlatform = "bsc"): boolean {
  switch (platform) {
    case "bsc":
      return FINAL_STATUSES.has(status);
    case "ebay":
      return isFinalEbayStatus(status);
    case "myslabs":
      return isFinalMyslabsStatus(status);
    case "inPerson":
      // A confirmed sale is the last word: nothing changes it after.
      return status === IN_PERSON_SALE_STATUS.paid;
  }
}

/** Whether a stored order lowers NB's copies, read in the platform's own status words. */
export function saleDisposition(platform: SalePlatform, status: string): "sale" | "cancelled" | "unknown" {
  switch (platform) {
    case "bsc":
      return bscOrderDisposition(status);
    case "ebay":
      return ebayStatusDisposition(status);
    case "myslabs":
      return myslabsStatusDisposition(status);
    case "inPerson":
      return inPersonDisposition(status);
  }
}

/**
 * NEO-464 — the order still has to go out: it sold (`saleDisposition`) and
 * it has not shipped (`pickLines.orderShipped`: the platform's own status
 * word, except MySlabs, which reports none, where every line pulled on the
 * Pick List is shipped, NEO-749); a cancelled order, or one whose status NB does not know (eBay's PENDING
 * payment, a new BSC word), is not one to ship. eBay's stored word prefers
 * a partial refund over its fulfillment state (`ebayOrderStatus`), so a
 * partly refunded eBay order reads as still to ship until fulfilled.
 */
export function awaitingShipment(
  platform: SalePlatform,
  status: string,
  items: ReadonlyArray<Pick<SaleItem, "pulledAt">>,
): boolean {
  return saleDisposition(platform, status) === "sale" && !orderShipped(platform, status, items);
}

// ── The cron fan-out ───────────────────────────────────────────────────────

/** The spacing between one tick's `count` polls: 2s, less when they would not fit the window. */
export function pollStaggerMs(count: number): number {
  if (count <= 1) return POLL_STAGGER_MS;
  return Math.min(POLL_STAGGER_MS, Math.floor(POLL_SPREAD_MS / count));
}

type PollGate = "poll" | "noCredentials" | "reauthWait" | "throttled";

/** Whether an owner's poll may run now (see the module comment). */
function pollGate(
  credential: { hasCredentials: boolean; needsReauth: boolean },
  state: Pick<Doc<"marketplaceListingStates">, "reauthPollAt" | "throttledUntil">,
  now: number,
): PollGate {
  if (!credential.hasCredentials) return "noCredentials";
  // NEO-749: MySlabs named a wait (429): nothing is asked of it until then.
  if (state.throttledUntil !== undefined && state.throttledUntil > now) return "throttled";
  if (credential.needsReauth && state.reauthPollAt !== undefined && now - state.reauthPollAt < REAUTH_POLL_INTERVAL_MS) {
    return "reauthWait";
  }
  return "poll";
}

/**
 * The 15-minute tick: one scheduled `pollOwner` per listing, non-dormant
 * owner with a BSC listing state, through the credential gate, and (until
 * it is done, never on a testing deployment) one pass over saved sign-ins
 * not yet set up (`listingSync.setUpSavedSignInsPage`).
 * While NB has paused BSC it does nothing at all. A row not listing (the E2E
 * test marker) is skipped and stamped `lastPolledAt`, so it moves to the
 * back of the read. An owner with no saved credentials goes dormant (and
 * leaves the index the tick reads); one waiting out the hourly re-sign-in
 * limit is skipped but still stamped `lastPolledAt`, so they move to the back
 * of the queue rather than hold a slot every tick.
 */
export const pollAll = internalMutation({
  args: {},
  returns: v.object({ scheduled: v.number(), skipped: v.number() }),
  handler: async (ctx) => {
    // The one-time pass over sign-ins saved before Revision 5 (BSC sign-ins
    // only: eBay never had a saved sign-in before it): only while it has not
    // recorded itself done, never on a testing deployment, never while BSC
    // is paused.
    if (
      !isPlatformPaused(LISTING_CREDENTIAL_SITE.bsc) &&
      !process.env.TESTING_RESET_SECRET &&
      !(await savedSignInsPassDone(ctx))
    ) {
      await ctx.scheduler.runAfter(0, internal.listingSync.setUpSavedSignInsPage, { cursor: null });
    }
    const now = Date.now();
    // NEO-415: every listing platform NB can reach now (not paused; eBay
    // also wired on this deployment), each read on its own.
    const states: Array<Doc<"marketplaceListingStates">> = [];
    for (const platform of LISTING_PLATFORMS) {
      if (!platformReachable(platform)) continue;
      states.push(
        ...(await ctx.db
          .query("marketplaceListingStates")
          .withIndex("by_platform_dormant_polled", (q) => q.eq("platform", platform).eq("dormant", undefined))
          .take(MAX_OWNERS_PER_TICK)),
      );
    }
    const due: Array<Doc<"marketplaceListingStates">> = [];
    let skipped = 0;
    for (const state of states) {
      if (!pollsSales(state)) {
        await ctx.db.patch(state._id, { lastPolledAt: now, lastUpdated: now });
        skipped += 1;
        continue;
      }
      const credential = await listingCredentialOf(ctx, state.ownerId, state.platform);
      const gate = pollGate(credential, state, now);
      if (gate === "noCredentials") {
        await ctx.db.patch(state._id, { dormant: "noCredentials", lastUpdated: now });
        skipped += 1;
      } else if (gate === "reauthWait" || gate === "throttled") {
        await ctx.db.patch(state._id, { lastPolledAt: now, lastUpdated: now });
        skipped += 1;
      } else {
        if (credential.needsReauth) await ctx.db.patch(state._id, { reauthPollAt: now, lastUpdated: now });
        due.push(state);
      }
    }
    const stagger = pollStaggerMs(due.length);
    for (let i = 0; i < due.length; i += 1) {
      await ctx.scheduler.runAfter(i * stagger, internal.listingSales.pollOwner, {
        ownerId: due[i].ownerId,
        platform: due[i].platform,
      });
    }
    return { scheduled: due.length, skipped };
  },
});

// ── What the poll reads of NB ──────────────────────────────────────────────

const pollInputValidator = v.union(
  v.null(),
  v.object({
    cursorAt: v.number(),
    stored: v.array(
      v.object({
        orderId: v.string(),
        status: v.string(),
        orderDate: v.number(),
        /** NEO-810 — the stored order holds at least one shipment. */
        hasShipments: v.boolean(),
        /** NEO-810 — when the stored order was last written (MySlabs re-reads the stalest first). */
        lastUpdated: v.number(),
      }),
    ),
    /**
     * NEO-520 — eBay: the date an order with no NB line must be placed on or
     * after to be stored (`ebayOrdersFloor`). Null for BSC, which has no floor.
     */
    otherOrdersFrom: v.union(v.number(), v.null()),
    /**
     * NEO-520 — the platform's `ORDER_READ_VERSION`: `finishPoll` stamps it on
     * a complete read, or on a catch-up that ran out of pages.
     */
    readVersion: v.number(),
    /**
     * NEO-520 — true when this read is the catch-up: the row's
     * `orderReadVersion` is behind, so `cursorAt` is the earlier of the stored
     * cursor and the floor. Such a read is best-effort (`pollEbaySteps`).
     */
    rewound: v.boolean(),
  }),
);

/** The platform's order floor (`ebayOrdersFloor`; MySlabs: the row's own creation), or null for a platform with none (BSC). */
function orderFloorOf(platform: Platform, stateCreationTime: number): number | null {
  switch (platform) {
    case "bsc":
      return null;
    case "ebay":
      return ebayOrdersFloor(stateCreationTime);
    case "myslabs":
      // NEO-749: like a post-NEO-520 eBay row, a sold slab NB did not list is
      // stored only when completed on or after the row's own creation.
      return stateCreationTime;
  }
}

export const pollInput = internalQuery({
  args: { ownerId: v.string(), platform: listingPlatformValidator },
  returns: pollInputValidator,
  handler: async (ctx, args) => {
    const state = await ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", args.ownerId).eq("platform", args.platform))
      .unique();
    // The gate again, at the moment the poll starts (credentials may have
    // been cleared, or the row put to sleep, since the tick).
    if (!state || !pollsSales(state)) return null;
    // NEO-749: MySlabs asked NB to wait (429); the poll refuses until then.
    if (state.throttledUntil !== undefined && state.throttledUntil > Date.now()) return null;
    const credential = await listingCredentialOf(ctx, args.ownerId, args.platform);
    if (!credential.hasCredentials) return null;
    const recent = await ctx.db
      .query("marketplaceSales")
      .withIndex("by_owner_date", (q) => q.eq("ownerId", args.ownerId))
      .order("desc")
      .take(OPEN_ORDER_SCAN);
    const readVersion = ORDER_READ_VERSION[args.platform];
    const otherOrdersFrom = orderFloorOf(args.platform, state._creationTime);
    const storedCursor = state.orderCursorAt ?? state._creationTime - INITIAL_CURSOR_GRACE_MS;
    // NEO-520 — the catch-up: a row last read under an older version reads
    // from the earlier of its cursor and its floor until the version is
    // stamped. Only a platform with a floor is rewound.
    const rewound = (state.orderReadVersion ?? 1) < readVersion && otherOrdersFrom !== null;
    const cursorAt = rewound ? Math.min(storedCursor, otherOrdersFrom) : storedCursor;
    return {
      cursorAt,
      otherOrdersFrom,
      readVersion,
      rewound,
      // A test seed's order (`testing.seedMyTestPickOrder`, the NEO-464
      // dashboard seeds) is never the platform's: re-reading it by id would
      // only fail.
      stored: recent
        .filter((s) => s.platform === args.platform && !isTestSaleOrderId(s.orderId))
        .map((s) => ({
          orderId: s.orderId,
          status: s.status,
          orderDate: s.orderDate,
          hasShipments: (s.shipments?.length ?? 0) > 0,
          lastUpdated: s.lastUpdated,
        })),
    };
  },
});

// ── Storing an order ───────────────────────────────────────────────────────

/**
 * NEO-509 — a line's description as the poll projects it: the stored shape
 * (`saleItemListedValidator`) less NB's `sportId`, plus the platform's own
 * sport id (`platformSportId`, BSC's item-level `sportId`, e.g. "football").
 * `recordOrderCore` turns that id into NB's `sportId` and never stores it.
 */
export const projectedListedValidator = saleItemListedValidator.omit("sportId").extend({
  platformSportId: v.optional(v.string()),
});

const orderValidator = v.object({
  orderId: v.string(),
  orderNo: v.string(),
  orderDate: v.number(),
  status: v.string(),
  totals: v.object({
    subtotalCents: v.optional(v.number()),
    shippingCents: v.optional(v.number()),
    feesCents: v.optional(v.number()),
    netCents: v.optional(v.number()),
    totalCents: v.optional(v.number()),
    /** NEO-903 — eBay's done refunds on the order, when above zero. */
    refundedCents: v.optional(v.number()),
  }),
  items: v.array(
    v.object({
      platformCardId: v.string(),
      condition: v.string(),
      quantity: v.number(),
      priceCents: v.number(),
      sellerSku: v.optional(v.string()),
      /** A graded line is never NB's (NB lists raw only). */
      graded: v.boolean(),
      /** NEO-509 — the card as the platform described it (`projectedListedValidator`). */
      listed: v.optional(projectedListedValidator),
    }),
  ),
  /**
   * NEO-810 — the shipments the marketplace reported, already bounded at the
   * sync boundary (number shape checked, carrier only when named, at most 5).
   * Absent = this read carried none, so the stored ones are kept; present
   * replaces them (`marketplaceSales.shipments`).
   */
  shipments: v.optional(v.array(saleShipmentValidator)),
});
export type ProjectedOrder = typeof orderValidator.type;
type ProjectedListed = typeof projectedListedValidator.type;

/**
 * BSC's order → what NB keeps. Drops every buyer and seller field (only ids,
 * date, status, money and per-line card id / condition / quantity / price /
 * SKU / description survive), turning dollars into cents. `fallbackDate` is
 * the history page's date for an order whose detail carries none.
 */
export function projectBscOrder(order: BscOrder, fallbackDate: number | null): ProjectedOrder {
  const t = order.totals;
  const totals: ProjectedOrder["totals"] = {};
  if (t.subtotalCents !== null) totals.subtotalCents = t.subtotalCents;
  if (t.shippingCents !== null) totals.shippingCents = t.shippingCents;
  if (t.sellerFeeCents !== null) totals.feesCents = t.sellerFeeCents;
  if (t.sellerNetCents !== null) totals.netCents = t.sellerNetCents;
  if (t.totalCents !== null) totals.totalCents = t.totalCents;
  return {
    orderId: order.orderId,
    orderNo: order.orderNo ?? order.orderId,
    orderDate: order.orderDateMs ?? fallbackDate ?? Date.now(),
    status: order.status,
    totals,
    items: order.items.map((item) => ({
      platformCardId: item.bscCardId,
      condition: item.condition,
      quantity: item.quantity,
      priceCents: item.priceCents ?? 0,
      ...(item.sellerSku !== null ? { sellerSku: item.sellerSku } : {}),
      graded: item.productType !== null && item.productType !== "raw",
      ...(item.listed !== null ? { listed: item.listed } : {}),
    })),
    ...(order.shipments !== undefined ? { shipments: order.shipments } : {}),
  };
}

/**
 * Sales on `platform` are polled for the owner while their state row lists
 * (`pollsSales`: a saved sign-in, not dormant, no test marker). A row that stops (the
 * sign-in cleared, a seller conflict) makes a poll already under way stand
 * down at its next write: no sale stored, no copy lowered.
 */
async function pollingOn(ctx: QueryCtx, ownerId: string, platform: Platform): Promise<boolean> {
  const state = await ctx.db
    .query("marketplaceListingStates")
    .withIndex("by_owner_platform", (q) => q.eq("ownerId", ownerId).eq("platform", platform))
    .unique();
  return state !== null && pollsSales(state);
}

const itemKey = saleItemKey;

// ── NEO-509: the card a line describes ─────────────────────────────────────

/**
 * Bytes one sale may spend on its lines' `listed` (key names and values in
 * UTF-8, plus Convex's framing: `listedBytes`): descriptions the sale already
 * stores first, then new ones in item order; from the first new line that
 * would pass the budget, no new line stores a `listed` (such a line shows in
 * "Can't find it" by its line number, as before NEO-509). See `capListed`.
 * With `MAX_SALE_ITEMS` worst-case lines the sale stays under 1,000,000 bytes
 * (`listingSales.pickList.test.ts`).
 */
export const MAX_LISTED_BYTES_PER_SALE = 100_000;
/**
 * Sport rows the resolver reads (NB has a handful; the bound only stops a
 * runaway read). A scan that comes back full resolves nothing: a second row
 * holding the same id could sit past the bound, so the exactly-one guard
 * cannot be trusted (`sportResolver`).
 */
export const SPORT_ROW_SCAN = 200;

type StoredListed = NonNullable<SaleItem["listed"]>;

/** UTF-8 length of `text` (a lone surrogate counts as the 3-byte replacement character). */
export function utf8Bytes(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i += 1;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

/**
 * Convex's per-field framing beside the key and value bytes, and the
 * `listed` key plus its object frame, as `getDocumentSize` measures them
 * (rounded up). Counted so a sale of many one-letter descriptions cannot
 * spend past the budget on framing the bytes alone would not show.
 */
const LISTED_FIELD_OVERHEAD = 3;
const LISTED_OBJECT_OVERHEAD = 10;

/**
 * What one line's `listed` costs against `MAX_LISTED_BYTES_PER_SALE`: every
 * key name and value in UTF-8, plus the framing Convex stores around them.
 */
export function listedBytes(listed: StoredListed): number {
  let n = LISTED_OBJECT_OVERHEAD;
  for (const [key, value] of Object.entries(listed)) {
    if (typeof value === "string") n += utf8Bytes(key) + utf8Bytes(value) + LISTED_FIELD_OVERHEAD;
  }
  return n;
}

/**
 * The sale's lines with `listed` capped to `MAX_LISTED_BYTES_PER_SALE`. Each
 * line's `listed` is the description it would carry; `storedOf` gives the one
 * the stored sale already holds for that line (none on a fresh sale). The one
 * rule for the poll's merge (`recordOrderCore`) and the backfill
 * (`saleListedBackfill.fillListed`), so "a re-poll keeps an existing
 * description" holds whatever order BSC sends the lines in:
 *
 *   1. Stored descriptions are budgeted first, in item order. They were
 *      stored under this budget, so all fit; should one not (a legacy row),
 *      it and every stored one after it are dropped, so the sale can never
 *      pass the budget.
 *   2. A line whose description changed: the new one wins when it fits in
 *      what the stored ones leave (its own old cost given back); otherwise
 *      the line keeps its stored description. A changed description never
 *      pushes another stored one out, and never leaves its own line bare.
 *   3. Lines with no stored description fill what is left in item order;
 *      from the first that would pass the budget, no new line gets one.
 */
export function capListed<T extends { listed?: StoredListed }>(
  items: readonly T[],
  storedOf: (item: T, index: number) => StoredListed | undefined = () => undefined,
): T[] {
  let spent = 0;
  const kept: (StoredListed | undefined)[] = items.map(() => undefined);
  const hadStored: boolean[] = items.map(() => false);

  // 1. Stored descriptions, in item order.
  let storedOver = false;
  items.forEach((item, i) => {
    const stored = storedOf(item, i);
    if (stored === undefined) return;
    hadStored[i] = true;
    if (storedOver) return;
    const cost = listedBytes(stored);
    if (spent + cost <= MAX_LISTED_BYTES_PER_SALE) {
      spent += cost;
      kept[i] = stored;
    } else storedOver = true;
  });

  // 2. Changed descriptions on those lines, when the swap fits.
  items.forEach((item, i) => {
    const stored = kept[i];
    if (stored === undefined || item.listed === undefined || item.listed === stored) return;
    const delta = listedBytes(item.listed) - listedBytes(stored);
    if (spent + delta <= MAX_LISTED_BYTES_PER_SALE) {
      spent += delta;
      kept[i] = item.listed;
    }
  });

  // 3. New descriptions, in item order, until the first that would pass.
  let over = false;
  items.forEach((item, i) => {
    if (hadStored[i] || item.listed === undefined || over) return;
    const cost = listedBytes(item.listed);
    if (spent + cost <= MAX_LISTED_BYTES_PER_SALE) {
      spent += cost;
      kept[i] = item.listed;
    } else over = true;
  });

  return items.map((item, i) => {
    const listed = kept[i];
    if (listed === item.listed) return item;
    const out = { ...item };
    if (listed === undefined) delete out.listed;
    else out.listed = listed;
    return out;
  });
}

/**
 * NB's sport row for a platform's sport id, by id and never by name: the ONE
 * sport row whose `platformData.<platform>` slots hold it (`slotIds`). The
 * sport rows are read once per resolver (`by_level` "sport", bounded) and only
 * when a line carries an id. No row, or two rows holding the same id: null,
 * and the line keeps only the platform's sport word as a label. A full scan
 * (`SPORT_ROW_SCAN` rows) fails closed: every id resolves to null, since a
 * duplicate past the bound would be invisible. BSC only; another platform's
 * lines resolve nothing.
 */
export function sportResolver(
  ctx: Pick<QueryCtx, "db">,
  platform: Platform,
): (platformSportId: string) => Promise<Id<"selectorOptions"> | null> {
  let byId: Map<string, Set<Id<"selectorOptions">>> | null = null;
  return async (platformSportId) => {
    if (platform !== "bsc") return null;
    if (byId === null) {
      const index = new Map<string, Set<Id<"selectorOptions">>>();
      const rows = await ctx.db
        .query("selectorOptions")
        .withIndex("by_level", (q) => q.eq("level", "sport"))
        .take(SPORT_ROW_SCAN);
      if (rows.length >= SPORT_ROW_SCAN) {
        // Fail closed: the index stays empty, so every id resolves to null.
        console.warn(
          `[listingSales] sport resolve skipped: platform=bsc op=sportResolver sportRows>=${SPORT_ROW_SCAN}, scan full`,
        );
      } else {
        for (const row of rows) {
          for (const id of slotIds(row, "bsc")) {
            const set = index.get(id) ?? new Set<Id<"selectorOptions">>();
            set.add(row._id);
            index.set(id, set);
          }
        }
      }
      byId = index;
    }
    const hits = byId.get(platformSportId);
    return hits !== undefined && hits.size === 1 ? [...hits][0] : null;
  };
}

/** The description's text fields, re-checked one by one before storing. */
const LISTED_TEXT_KEYS = ["sport", "year", "setName", "players", "cardNo", "variant", "variantName", "title"] as const;

/** Each text field's bound: BSC's, plus (NEO-520) eBay's line title. */
const LISTED_TEXT_BOUNDS: Record<(typeof LISTED_TEXT_KEYS)[number], number> = {
  ...BSC_LISTED_BOUNDS,
  title: LISTED_TITLE_MAX,
};

/**
 * A projected description → what the sale stores: every field re-checked
 * against `LISTED_TEXT_BOUNDS` (a caller other than the parser gets the same
 * rule), the platform's sport id swapped for NB's `sportId` when exactly one
 * sport row holds it. Undefined when nothing readable is left.
 */
export async function storedListed(
  projected: ProjectedListed,
  resolveSport: (platformSportId: string) => Promise<Id<"selectorOptions"> | null>,
): Promise<StoredListed | undefined> {
  const out: StoredListed = {};
  for (const key of LISTED_TEXT_KEYS) {
    const s = bscListedText(projected[key], LISTED_TEXT_BOUNDS[key]);
    if (s !== null) out[key] = s;
  }
  const platformSportId = bscListedText(projected.platformSportId, BSC_LISTED_BOUNDS.platformSportId);
  const sportId = platformSportId !== null ? await resolveSport(platformSportId) : null;
  if (sportId !== null) out.sportId = sportId;
  return Object.keys(out).length > 0 ? out : undefined;
}


/**
 * NEO-500 — the one gate the test seed (`testing.seedMyTestPickOrder`) skips:
 * whether the owner's listing state polls sales. Every other check (owner,
 * sale status, each line's `applied`) holds for every caller.
 */
export interface SaleCoreOptions {
  skipPollGate?: boolean;
}

/**
 * Upserts one order. A re-read updates status, totals and lines and NEVER
 * resets a line's `applied` (lines are matched on card id, condition and SKU;
 * a stored line the new read lacks is kept), nor what the apply and the Pick
 * List wrote on it (`from`, `lastOnes`, `pulledAt`). NEO-509: each line's
 * description (`listed`) is stored with NB's sport resolved by id
 * (`sportResolver`); a re-read that carries one replaces it when the budget
 * allows (else the line keeps its stored one), one that does not keeps it; the
 * sale spends at most `MAX_LISTED_BYTES_PER_SALE` on them, stored descriptions
 * first (`capListed`).
 * Recomputes `pullOpen` (written as an explicit `undefined` when nothing is
 * open: a patch merges), so a SHIPPED or CANCELLED re-read takes the order
 * off the Pick List.
 * Returns the lines still to apply: only on a "sale" status, only lines not
 * applied and not already refused. `saleId` null: the poll gate refused.
 */
export async function recordOrderCore(
  ctx: MutationCtx,
  args: { ownerId: string; platform: Platform; order: ProjectedOrder },
  opts: SaleCoreOptions = {},
): Promise<{ saleId: Id<"marketplaceSales"> | null; toApply: number[] }> {
  if (!opts.skipPollGate && !(await pollingOn(ctx, args.ownerId, args.platform))) return { saleId: null, toApply: [] };
  const now = Date.now();
  const { order } = args;
  const existing = await ctx.db
    .query("marketplaceSales")
    .withIndex("by_owner_platform_order", (q) =>
      q.eq("ownerId", args.ownerId).eq("platform", args.platform).eq("orderId", order.orderId),
    )
    .unique();

  const resolveSport = sportResolver(ctx, args.platform);
  const fresh: SaleItem[] = [];
  for (const item of order.items) {
    const listed = item.listed !== undefined ? await storedListed(item.listed, resolveSport) : undefined;
    fresh.push({
      platformCardId: item.platformCardId,
      condition: item.condition,
      quantity: item.quantity,
      priceCents: item.priceCents,
      ...(item.sellerSku !== undefined ? { sellerSku: item.sellerSku } : {}),
      applied: false,
      // A graded line was never NB's listing: refused at once, never applied.
      ...(item.graded ? { problem: "unmatched" as const } : {}),
      ...(listed !== undefined ? { listed } : {}),
    });
  }

  let items: SaleItem[];
  // NEO-509 — the description each merged line already held on the stored
  // sale, beside it by index: `capListed` budgets those first, so a re-poll
  // keeps them whatever BSC's item order puts in front of them.
  const storedListedAt: (StoredListed | undefined)[] = [];
  if (!existing) {
    items = fresh;
  } else {
    // Match each fresh line to a stored one by key (in order, for repeats).
    const pool = new Map<string, SaleItem[]>();
    for (const old of existing.items) {
      const list = pool.get(itemKey(old));
      if (list) list.push(old);
      else pool.set(itemKey(old), [old]);
    }
    items = fresh.map((line) => {
      const old = pool.get(itemKey(line))?.shift();
      storedListedAt.push(old?.listed);
      if (!old) return line;
      return {
        ...old,
        quantity: old.applied ? old.quantity : line.quantity,
        priceCents: line.priceCents,
        // NEO-509 — a fresh description wins when it fits (`capListed` step 2);
        // a read without one keeps the old.
        ...(line.listed !== undefined ? { listed: line.listed } : {}),
      };
    });
    for (const leftover of pool.values()) {
      for (const old of leftover) {
        items.push(old);
        storedListedAt.push(old.listed);
      }
    }
  }
  items = capListed(items, (_item, i) => storedListedAt[i]);

  const doc = {
    ownerId: args.ownerId,
    platform: args.platform,
    orderId: order.orderId,
    orderNo: order.orderNo,
    orderDate: order.orderDate,
    status: order.status,
    totals: order.totals,
    items,
    lastUpdated: now,
    // NEO-810 — shipments only when this read carried some: a read without
    // them keeps the stored ones (never `shipments: undefined` in a patch,
    // which would wipe them).
    ...(order.shipments !== undefined && order.shipments.length > 0 ? { shipments: order.shipments } : {}),
  };
  const pullOpen = pullOpenOf({ platform: args.platform, status: order.status, items });
  // NEO-903 — eBay only: the group key from the merged shipments (the fresh
  // read's when it has any, else the stored ones), on every write, so a read
  // that carries none still keys a row whose stored shipments exist.
  const groupKey =
    args.platform === "ebay"
      ? shipGroupKeyOf(order.shipments !== undefined && order.shipments.length > 0 ? order.shipments : existing?.shipments)
      : undefined;
  const keyed = args.platform === "ebay" ? { shipGroupKey: groupKey } : {};
  let saleId: Id<"marketplaceSales">;
  if (existing) {
    // `pullOpen` always in the patch, `undefined` included, to clear a stale `true`.
    await ctx.db.patch(existing._id, { ...doc, ...keyed, pullOpen });
    saleId = existing._id;
  } else {
    saleId = await ctx.db.insert("marketplaceSales", {
      ...doc,
      ...(groupKey !== undefined ? { shipGroupKey: groupKey } : {}),
      ...(pullOpen ? { pullOpen } : {}),
      firstSeenAt: now,
      // NEO-810 — the order's own buyer-page token, minted once, here only.
      trackPageToken: newScanPageToken(),
    });
  }
  const toApply =
    saleDisposition(args.platform, order.status) === "sale"
      ? items.flatMap((item, i) => (!item.applied && item.problem === undefined ? [i] : []))
      : [];
  return { saleId, toApply };
}

/**
 * NEO-810 — how many shipments the stored order holds (0 when it is not
 * stored): the eBay poll compares it with the order's `fulfillmentHrefs`.
 */
export const storedShipmentCount = internalQuery({
  args: { ownerId: v.string(), platform: listingPlatformValidator, orderId: v.string() },
  returns: v.number(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("marketplaceSales")
      .withIndex("by_owner_platform_order", (q) =>
        q.eq("ownerId", args.ownerId).eq("platform", args.platform).eq("orderId", args.orderId),
      )
      .unique();
    return row?.shipments?.length ?? 0;
  },
});

/** The poll's upsert of one order (`recordOrderCore` behind the poll gate). */
export const recordOrder = internalMutation({
  args: { ownerId: v.string(), platform: listingPlatformValidator, order: orderValidator },
  returns: v.object({ saleId: v.union(v.id("marketplaceSales"), v.null()), toApply: v.array(v.number()) }),
  handler: async (ctx, args) => await recordOrderCore(ctx, args),
});

type SaleItemFrom = NonNullable<SaleItem["from"]>[number];

/** Links of one card read to find which copies have a listing of their own. */
const CARD_LINKS_READ = 500;

/**
 * What one apply mutation shares across its lines: the home reads (one per
 * home) and how many `from` entries the sale may still take
 * (`MAX_FROM_PER_SALE`, counted from what the sale already holds).
 */
interface ApplyScope {
  ctx: MutationCtx;
  ownerId: string;
  changes: CountChange[];
  now: number;
  /** Whether a home is one of the owner's boxes (any box, listed or in-person). */
  isOwnBox: (homeId: Id<"collectionContainers">) => Promise<boolean>;
  fromLeft: { n: number };
}

/**
 * Lowers the chosen copies through the app's write path and reports, for the
 * Pick List (NEO-500): where they came from (`from`, at most `MAX_PICK_FROM`,
 * none when the sale's budget would be passed) and whether no box copy of the
 * card is left (`lastOnes`; only when this line took a copy, and unset when
 * `lines`, the card's copies read before lowering, was truncated, so it never
 * claims what it did not see).
 */
async function lowerCopies(
  scope: ApplyScope,
  lines: ReadonlyArray<Doc<"collectionCopies">>,
  candidates: ReadonlyArray<Doc<"collectionCopies">>,
  decrements: ReadonlyArray<{ copyId: string; by: number }>,
): Promise<{ lowered: number; from?: SaleItemFrom[]; lastOnes?: true }> {
  const { ctx, changes, now } = scope;
  const from: SaleItemFrom[] = [];
  const taken = new Map<string, number>();
  let lowered = 0;
  for (const d of decrements) {
    const row = candidates.find((c) => c._id === d.copyId);
    if (!row) continue;
    if (d.by >= row.quantity) {
      // The sold copy's photos are kept on purpose (no `dropPhotos`, unlike
      // a manual delete): see the module comment. A cleanup comes later.
      // NEO-973: `applyCopyChanges` also passes them on to a boxed copy left
      // with none.
      await ctx.db.delete(row._id);
      await pocketEmptied(ctx, row.homeId, row.slot);
      changes.push(changeOf(row, counted(row), null));
    } else {
      const quantity = row.quantity - d.by;
      await ctx.db.patch(row._id, { quantity, lastUpdated: now });
      changes.push(changeOf(row, counted(row), counted({ ...row, quantity })));
    }
    lowered += d.by;
    taken.set(row._id, (taken.get(row._id) ?? 0) + d.by);
    // A raw candidate carries a condition (the BSC and eBay applies skip one
    // without); NEO-749: a graded one (a MySlabs slab sale) carries its grading.
    if (row.condition !== undefined || row.grading !== undefined) {
      from.push({
        homeId: row.homeId,
        copyId: row._id,
        quantity: d.by,
        ...(row.slot !== undefined ? { slot: row.slot } : {}),
        ...(row.condition !== undefined ? { condition: row.condition } : {}),
        ...(row.grading !== undefined ? { grading: row.grading } : {}),
        ...(row.serialNumber !== undefined ? { serialNumber: row.serialNumber } : {}),
        ...(row.listingLabel !== undefined ? { listingLabel: row.listingLabel } : {}),
      });
    }
  }
  const recorded = from.slice(0, MAX_PICK_FROM);
  const keepFrom = recorded.length > 0 && recorded.length <= scope.fromLeft.n;
  if (keepFrom) scope.fromLeft.n -= recorded.length;

  // Only a line that took at least one copy can have taken the last ones: a
  // line NB held nothing for has nothing to pull ("Short N" alone).
  let lastOnes: true | undefined;
  if (lowered > 0 && lines.length <= MAX_LINES_PER_CARD) {
    let left = false;
    for (const row of lines) {
      if (row.quantity - (taken.get(row._id) ?? 0) <= 0) continue;
      if (await scope.isOwnBox(row.homeId)) {
        left = true;
        break;
      }
    }
    if (!left) lastOnes = true;
  }
  return {
    lowered,
    ...(keepFrom ? { from: recorded } : {}),
    ...(lastOnes ? { lastOnes } : {}),
  };
}

/** The listing a sale was on, as far as choosing its copies needs it. */
type SoldListing =
  | {
      platform: "ebay";
      link: Doc<"marketplaceListingLinks">;
      conditionCode: NonNullable<ReturnType<typeof ebaySkuCondition>>;
    }
  /** `currentSlab`: the sale is of the link's current slab, not one a relist replaced. */
  | { platform: "myslabs"; link: Doc<"myslabsListingLinks">; currentSlab: boolean };

/**
 * Which of `copyIds` have a listing of their own besides the one that sold:
 * another of the card's links names them, or (eBay) their own copy SKU has a
 * row, which after Change version is still filed under the old card.
 */
async function copiesListedElsewhere(
  scope: ApplyScope,
  cardId: Id<"cardChecklist">,
  listing: SoldListing,
  copyIds: ReadonlyArray<Id<"collectionCopies">>,
): Promise<Set<string>> {
  const { ctx, ownerId } = scope;
  const links =
    listing.platform === "ebay"
      ? await ctx.db
          .query("marketplaceListingLinks")
          .withIndex("by_owner_platform_card_condition", (q) =>
            q.eq("ownerId", ownerId).eq("platform", "ebay").eq("cardId", cardId),
          )
          .take(CARD_LINKS_READ)
      : await ctx.db
          .query("myslabsListingLinks")
          .withIndex("by_owner_card_key", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
          .take(CARD_LINKS_READ);
  const elsewhere = new Set<string>(
    links.flatMap((l) => (l._id !== listing.link._id && l.copyId !== undefined ? [l.copyId as string] : [])),
  );
  if (listing.platform !== "ebay") return elsewhere;
  for (const copyId of copyIds) {
    if (elsewhere.has(copyId)) continue;
    const own = await ctx.db
      .query("marketplaceListingLinks")
      .withIndex("by_owner_platform_sku", (q) =>
        q.eq("ownerId", ownerId).eq("platform", "ebay").eq("sku", ebayCopySkuOf(copyId, listing.conditionCode)),
      )
      .first();
    if (own && own._id !== listing.link._id) elsewhere.add(copyId);
  }
  return elsewhere;
}

/** Whether a listing was made for ordinary copies only (`NB4-`, MySlabs `R-x-S`). */
function isOrdinaryOnly(listing: SoldListing): boolean {
  return listing.platform === "ebay"
    ? listing.link.sku.startsWith(`${EBAY_SHARED_SKU_PREFIX}-`)
    : listing.link.target.kind === "raw" && listing.link.listingKey.endsWith("-S");
}

/**
 * The copies one eBay or MySlabs sale takes. Oldest first, except (NEO-979):
 *
 * - a listing that belongs to one distinct copy takes that copy, wherever it
 *   lives now and whatever has been edited on it, and never another one: when
 *   it is gone the line is oversold;
 * - a card's listing no copy owns yet, when some matching copies are distinct:
 *   `chooseUnownedSaleCopies`.
 */
async function chooseListingCopies(
  scope: ApplyScope,
  input: {
    card: Doc<"cardChecklist">;
    listing: SoldListing;
    candidates: Doc<"collectionCopies">[];
    sold: number;
  },
): Promise<{ candidates: Doc<"collectionCopies">[]; decrements: SaleDecrement[]; shortfall: number }> {
  const { ctx, ownerId } = scope;
  const { listing, candidates } = input;
  const ownerCopyId = listing.link.copyId;
  if (ownerCopyId !== undefined) {
    const copy = await ctx.db.get(ownerCopyId);
    if (copy === null || copy.ownerId !== ownerId) return { candidates: [], decrements: [], shortfall: input.sold };
    const by = Math.min(copy.quantity, input.sold);
    return { candidates: [copy], decrements: [{ copyId: copy._id, by }], shortfall: input.sold - by };
  }
  const aged = candidates.map((row) => ({
    copyId: row._id as string,
    homeId: row.homeId as string,
    ...(row.acquiredOn !== undefined ? { acquiredOn: row.acquiredOn } : {}),
    creationTime: row._creationTime,
    quantity: row.quantity,
    distinct: isDistinctCopy({
      graded: row.grading !== undefined,
      serialNumber: row.serialNumber,
      printRun: input.card.printRun,
    }),
  }));
  if (!aged.some((c) => c.distinct)) return { candidates, ...chooseCopiesToLower(aged, null, input.sold) };
  const listedElsewhere = await copiesListedElsewhere(
    scope,
    input.card._id,
    listing,
    aged.flatMap((c) => (c.distinct ? [c.copyId as Id<"collectionCopies">] : [])),
  );
  // The photo keys the listing carries, when NB kept them (eBay).
  const keys = new Set(listing.platform === "ebay" ? (listing.link.images ?? []).map((image) => image.photoToken) : []);
  const seen = [];
  for (const copy of aged) {
    const photos = await ctx.db
      .query("collectionCopyPhotos")
      .withIndex("by_copy_and_status", (q) =>
        q.eq("copyId", copy.copyId as Id<"collectionCopies">).eq("status", "live"),
      )
      .take(2);
    const pictured = photos.some((p) => keys.has(copyPhotoObjectKey(p.token, "image", p.contentType)));
    seen.push({ ...copy, hasPhotos: photos.length > 0, pictured, hasOwnListing: listedElsewhere.has(copy.copyId) });
  }
  // MySlabs keeps no photo keys: the link names the copy whose photos were sent. A slab
  // pushed before that was recorded showed the oldest photographed copy of the card.
  const ordinaryOnly = isOrdinaryOnly(listing);
  if (listing.platform === "myslabs") {
    // It speaks for the current slab only.
    const sent = listing.currentSlab ? listing.link.photoCopyId : undefined;
    let shown = seen.find((c) => c.copyId === sent);
    if (sent === undefined && !ordinaryOnly) shown = seen.filter((c) => c.hasPhotos).sort(compareCopiesOldestFirst)[0];
    if (shown) shown.pictured = true;
  }
  return { candidates, ...chooseUnownedSaleCopies(seen, input.sold, { ordinaryOnly }) };
}

/**
 * NEO-415 — one eBay sale line. The SKU names the NB card and condition
 * bucket; the exactly-one guard is NB's own link row for that SKU, whose
 * listing id must be the line's eBay item id (the listing NB made, not a
 * look-alike). The owner's raw copies of the card in a LISTED box, in the NB
 * conditions of that bucket, are lowered oldest first. Null when the line
 * was refused (`refuse` already wrote why).
 */
async function applyEbayLine(
  scope: ApplyScope,
  item: SaleItem,
  refuse: (problem: "unmatched" | "linkMismatch", cardId?: Id<"cardChecklist">) => void,
  listedHome: (homeId: Id<"collectionContainers">) => Promise<boolean>,
): Promise<{ item: SaleItem; lowered: number } | null> {
  const { ctx, ownerId, now } = scope;
  const conditionCode = ebaySkuCondition(item.sellerSku);
  if (conditionCode === null) {
    refuse("unmatched");
    return null;
  }
  // `take(2)`, not `unique()`: two link rows for one SKU must refuse the
  // line (exactly-one guard), never throw and wedge every later order.
  const matches = await ctx.db
    .query("marketplaceListingLinks")
    .withIndex("by_owner_platform_sku", (q) => q.eq("ownerId", ownerId).eq("platform", "ebay").eq("sku", item.sellerSku as string))
    .take(2);
  const link = matches.length === 1 ? matches[0] : null;
  // The card: the SKU's own. A distinct copy's SKU (NEO-979) names the copy, so
  // it is the card that copy is filed under now (Change version keeps its id),
  // else the link's.
  const cardSku = parseEbaySku(item.sellerSku);
  let cardId = cardSku ? ctx.db.normalizeId("cardChecklist", cardSku.cardId) : (link?.cardId ?? null);
  if (!cardSku && link?.copyId !== undefined) {
    const copy = await ctx.db.get(link.copyId);
    const now = copy && copy.ownerId === ownerId ? ctx.db.normalizeId("cardChecklist", copy.cardId) : null;
    cardId = now ?? cardId;
  }
  const card = cardId ? await ctx.db.get(cardId) : null;
  if (!cardId || !card) {
    refuse("unmatched");
    return null;
  }
  // The line's listing must be this link's: the current one, or one a
  // republish replaced (a late sale on the earlier listing).
  const ownListing =
    link !== null &&
    (link.listingId === item.platformCardId || (link.previousListingIds ?? []).includes(item.platformCardId));
  if (!link || (cardSku !== null && link.cardId !== cardId) || !ownListing) {
    refuse("linkMismatch", cardId);
    return null;
  }
  const nbConditions = nbConditionsOfBucket(conditionCode);
  const lines = await ctx.db
    .query("collectionCopies")
    .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
    .take(MAX_LINES_PER_CARD + 1);
  const candidates: Doc<"collectionCopies">[] = [];
  for (const row of lines) {
    if (row.grading !== undefined || row.condition === undefined) continue;
    if (!nbConditions.includes(row.condition)) continue;
    if (!(await listedHome(row.homeId))) continue;
    candidates.push(row);
  }
  const chosen = await chooseListingCopies(scope, {
    card,
    listing: { platform: "ebay", link, conditionCode },
    candidates,
    sold: item.quantity,
  });
  const { shortfall } = chosen;
  // Photos kept, as for BSC (see the module comment).
  const taken = await lowerCopies(scope, lines, chosen.candidates, chosen.decrements);
  const distinct = (row: Doc<"collectionCopies">) =>
    isDistinctCopy({ graded: row.grading !== undefined, serialNumber: row.serialNumber, printRun: card.printRun });
  // NEO-979: a listing no copy owns comes down here only when no ordinary copy
  // still stands behind it (else a run since the sale may have sent the old
  // count again, and the next one must see the difference), and only for a sale
  // on the current listing, not one a republish replaced.
  const unownedSoldOut =
    lines.some(distinct) &&
    link.listingId === item.platformCardId &&
    !candidates.some(
      (row) => !distinct(row) && row.quantity > (chosen.decrements.find((d) => d.copyId === row._id)?.by ?? 0),
    );
  if ((link.copyId !== undefined || unownedSoldOut) && (link.pushed !== undefined || link.cardId !== cardId)) {
    // What is left on eBay, so a line that still has a copy is offered again.
    // The row moves to the copy's card, so that card's next run reads it.
    const pushed = link.pushed;
    await ctx.db.patch(link._id, {
      cardId,
      ...(pushed ? { pushed: { ...pushed, quantity: Math.max(0, pushed.quantity - item.quantity) } } : {}),
      lastUpdated: now,
    });
  }
  return {
    item: {
      ...item,
      cardId,
      applied: true,
      appliedAt: now,
      ...(shortfall > 0 ? { problem: "oversold" as const, shortBy: shortfall } : {}),
      ...(taken.from ? { from: taken.from } : {}),
      ...(taken.lastOnes ? { lastOnes: taken.lastOnes } : {}),
    },
    lowered: taken.lowered,
  };
}

/**
 * NEO-831 — one in-person sale line. The line's `platformCardId` is the
 * sticker token, resolved live: the seller's boxes (listed or in person,
 * binders never), the sticker's own group (raw, or one slab by grader and
 * cert). Copies come off in-person boxes first, then oldest first
 * (`chooseInPersonCopies`), through the same `lowerCopies` the marketplace
 * applies use, so the card is queued for every listing platform afterwards.
 * Refused `unmatched` when the sticker row or the card is gone, or the sticker
 * is another seller's. A sticker whose copies are all gone is oversold, not
 * unmatched (the second of two buyers for the last copy, D6): the line is
 * applied with `problem: "oversold"` and takes nothing.
 */
async function applyInPersonLine(
  scope: ApplyScope,
  item: SaleItem,
  refuse: (problem: "unmatched" | "linkMismatch", cardId?: Id<"cardChecklist">) => void,
): Promise<{ item: SaleItem; lowered: number } | null> {
  const { ctx, ownerId, now } = scope;
  const sticker = await stickerByToken(ctx, item.platformCardId);
  const card = sticker !== null && sticker.ownerId === ownerId ? await ctx.db.get(sticker.cardId) : null;
  if (sticker === null || card === null) {
    refuse("unmatched");
    return null;
  }
  const resolved = await resolveSticker(ctx, sticker);
  const lines = await ctx.db
    .query("collectionCopies")
    .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", sticker.cardId))
    .take(MAX_LINES_PER_CARD + 1);
  const candidates = resolved?.kept ?? [];
  const inPersonBox = new Map<string, boolean>();
  for (const row of candidates) {
    if (inPersonBox.has(row.homeId)) continue;
    const home = await ctx.db.get(row.homeId);
    inPersonBox.set(row.homeId, home !== null && home.listedOnMarketplaces === false);
  }
  const { decrements, shortfall } = chooseInPersonCopies(
    candidates.map((row) => ({
      copyId: row._id,
      homeId: row.homeId,
      ...(row.acquiredOn !== undefined ? { acquiredOn: row.acquiredOn } : {}),
      creationTime: row._creationTime,
      quantity: row.quantity,
      inPersonBox: inPersonBox.get(row.homeId) === true,
    })),
    item.quantity,
  );
  const taken = await lowerCopies(scope, lines, candidates, decrements);
  // A raw line is stored with no condition; the lowered copy's own replaces it. A slab's "PSA 10" is already on the line.
  const condition = sticker.grader === undefined ? (taken.from?.[0]?.condition ?? item.condition) : item.condition;
  return {
    item: {
      ...item,
      condition,
      cardId: sticker.cardId,
      applied: true,
      appliedAt: now,
      ...(shortfall > 0 ? { problem: "oversold" as const, shortBy: shortfall } : {}),
      ...(taken.from ? { from: taken.from } : {}),
      ...(taken.lastOnes ? { lastOnes: taken.lastOnes } : {}),
    },
    lowered: taken.lowered,
  };
}

/** Slab ids one MySlabs link remembers (`myslabsListingLinks.previousSlabIds`), newest first. */
const MYSLABS_PREVIOUS_SLAB_IDS = 5;

/**
 * NEO-749 — one paid MySlabs slab. The SKU names the NB card and listing key;
 * the exactly-one guard is NB's own link row for the SKU (`take(2)`), whose
 * slab id must be this line's slab (the current one, or one a relist replaced:
 * a late sale on the earlier slab). The sale lowers the ONE copy the slab
 * stood for, oldest first, in a LISTED box:
 *
 * - raw: a raw copy of the card in the NB conditions that fold into the SKU's
 *   MySlabs code;
 * - graded: a copy of the card with the SKU's grader, grade and cert (the link
 *   row's own target, never MySlabs' text).
 *
 * The link then goes `sold` (only when this slab is its current one) with the
 * slab id moved to `previousSlabIds`, so the next drain posts a new slab if
 * copies remain. A raw line's stored condition becomes the lowered copy's own
 * (a code holds Mint and Near Mint). Null when the line was refused.
 */
async function applyMyslabsLine(
  scope: ApplyScope,
  item: SaleItem,
  refuse: (problem: "unmatched" | "linkMismatch", cardId?: Id<"cardChecklist">) => void,
  listedHome: (homeId: Id<"collectionContainers">) => Promise<boolean>,
): Promise<{ item: SaleItem; lowered: number; cardId: Id<"cardChecklist"> } | null> {
  const { ctx, ownerId, now } = scope;
  const sku = parseMyslabsSku(item.sellerSku, await myslabsSkuOwnerPart(ownerId));
  const cardId = sku ? ctx.db.normalizeId("cardChecklist", sku.cardId) : null;
  const card = cardId ? await ctx.db.get(cardId) : null;
  if (!sku || !cardId || !card) {
    refuse("unmatched");
    return null;
  }
  const matches = await ctx.db
    .query("myslabsListingLinks")
    .withIndex("by_owner_sku", (q) => q.eq("ownerId", ownerId).eq("sku", item.sellerSku as string))
    .take(2);
  const link = matches.length === 1 ? matches[0] : null;
  const current = link !== null && link.slabId === item.platformCardId;
  const ownSlab = link !== null && (current || (link.previousSlabIds ?? []).includes(item.platformCardId));
  if (!link || link.cardId !== cardId || !ownSlab) {
    refuse("linkMismatch", cardId);
    return null;
  }
  const target = link.target;
  const lines = await ctx.db
    .query("collectionCopies")
    .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
    .take(MAX_LINES_PER_CARD + 1);
  const rawConditions = target.kind === "raw" ? nbConditionsOfMyslabsCode(target.condition) : [];
  const targetGrade = target.kind === "graded" ? myslabsGradeNumber(target.grade) : null;
  const candidates: Doc<"collectionCopies">[] = [];
  for (const row of lines) {
    if (target.kind === "raw") {
      if (row.grading !== undefined || row.condition === undefined) continue;
      if (!rawConditions.includes(row.condition)) continue;
    } else {
      const g = row.grading;
      if (g === undefined || g.grader !== target.grader) continue;
      if (targetGrade === null || myslabsGradeNumber(g.grade) !== targetGrade) continue;
      if ((g.cert ?? undefined) !== (target.cert ?? undefined)) continue;
    }
    if (!(await listedHome(row.homeId))) continue;
    candidates.push(row);
  }
  const chosen = await chooseListingCopies(scope, {
    card,
    listing: { platform: "myslabs", link, currentSlab: current },
    candidates,
    sold: item.quantity,
  });
  const { shortfall } = chosen;
  // Photos kept, as for BSC (see the module comment).
  const taken = await lowerCopies(scope, lines, chosen.candidates, chosen.decrements);
  if (current) {
    const previous = [link.slabId as string, ...(link.previousSlabIds ?? []).filter((id) => id !== link.slabId)];
    await ctx.db.patch(link._id, {
      status: "sold",
      // NEO-982: the sale path owns the slab now, so it is not stuck.
      stuck: undefined,
      slabId: undefined,
      previousSlabIds: previous.slice(0, MYSLABS_PREVIOUS_SLAB_IDS),
      lastUpdated: now,
    });
  }
  const first = taken.from?.[0];
  const condition =
    target.kind === "graded"
      ? myslabsGradedSaleCondition({ grader: target.grader, grade: target.grade })
      : (first?.condition ?? item.condition);
  return {
    cardId,
    item: {
      ...item,
      condition,
      cardId,
      applied: true,
      appliedAt: now,
      ...(shortfall > 0 ? { problem: "oversold" as const, shortBy: shortfall } : {}),
      ...(taken.from ? { from: taken.from } : {}),
      ...(taken.lastOnes ? { lastOnes: taken.lastOnes } : {}),
    },
    lowered: taken.lowered,
  };
}

/**
 * Applies some of an order's lines (at most `SALE_ITEMS_PER_APPLY`), each
 * exactly once: the copies are lowered and the line flips `applied` in this
 * one transaction. Re-checks the stored status and each line's `applied`, so
 * a racing poll or a re-run is a no-op. Writes each applied line's `from` and
 * `lastOnes` and the sale's `pullOpen` (NEO-500) in the same patch.
 */
export async function applySaleLinesCore(
  ctx: MutationCtx,
  args: { ownerId: string; saleId: Id<"marketplaceSales">; indexes: ReadonlyArray<number> },
  opts: SaleCoreOptions = {},
): Promise<{ applied: number; lowered: number }> {
  const sale = await ctx.db.get(args.saleId);
  if (!sale || sale.ownerId !== args.ownerId) return { applied: 0, lowered: 0 };
  if (saleDisposition(sale.platform, sale.status) !== "sale") return { applied: 0, lowered: 0 };
  // NEO-831: an in-person sale has no listing state to poll, so there is no gate to pass.
  if (sale.platform !== "inPerson" && !opts.skipPollGate && !(await pollingOn(ctx, args.ownerId, sale.platform))) {
    return { applied: 0, lowered: 0 };
  }
  const now = Date.now();
  const items = [...sale.items];
  // Which homes a sold copy may come from: a LISTED box (or the SKU's own
  // box, checked per line below). One read per home.
  const homes = new Map<string, boolean>();
  const listedHome = async (homeId: Id<"collectionContainers">): Promise<boolean> => {
    const known = homes.get(homeId);
    if (known !== undefined) return known;
    const home = await ctx.db.get(homeId);
    const lists = home !== null && home.ownerId === args.ownerId && listsOnMarketplaces(home);
    homes.set(homeId, lists);
    return lists;
  };
  const kinds = new Map<string, boolean>();
  const isOwnBox = async (homeId: Id<"collectionContainers">): Promise<boolean> => {
    const known = kinds.get(homeId);
    if (known !== undefined) return known;
    const home = await ctx.db.get(homeId);
    const box = home !== null && home.ownerId === args.ownerId && home.kind === "box";
    kinds.set(homeId, box);
    return box;
  };
  const eras = new Map<string, BscEra | null>();
  const changes: CountChange[] = [];
  const scope: ApplyScope = {
    ctx,
    ownerId: args.ownerId,
    changes,
    now,
    isOwnBox,
    fromLeft: { n: MAX_FROM_PER_SALE - items.reduce((n, item) => n + (item.from?.length ?? 0), 0) },
  };
  let applied = 0;
  let lowered = 0;
  // NEO-749: a sold slab's card is queued again, so the next drain posts a new slab if copies remain.
  const requeue = new Set<Id<"cardChecklist">>();

  for (const index of args.indexes.slice(0, SALE_ITEMS_PER_APPLY)) {
    const item = items[index];
    if (!item || item.applied || item.problem !== undefined) continue;
    const refuse = (problem: "unmatched" | "linkMismatch", cardId?: Id<"cardChecklist">) => {
      items[index] = { ...item, ...(cardId ? { cardId } : {}), problem };
    };

    if (sale.platform === "myslabs") {
      const slab = await applyMyslabsLine(scope, item, refuse, listedHome);
      if (slab === null) continue;
      items[index] = slab.item;
      lowered += slab.lowered;
      applied += 1;
      requeue.add(slab.cardId);
      continue;
    }

    if (sale.platform === "inPerson") {
      const inPerson = await applyInPersonLine(scope, item, refuse);
      if (inPerson === null) continue;
      items[index] = inPerson.item;
      lowered += inPerson.lowered;
      applied += 1;
      continue;
    }

    if (sale.platform === "ebay") {
      const ebay = await applyEbayLine(scope, item, refuse, listedHome);
      if (ebay === null) continue;
      items[index] = ebay.item;
      lowered += ebay.lowered;
      applied += 1;
      continue;
    }

    // The SKU names the NB card and box; anything else is not NB's line.
    const sku = parseListingSku(item.sellerSku);
    const cardId = sku ? ctx.db.normalizeId("cardChecklist", sku.cardId) : null;
    const card = cardId ? await ctx.db.get(cardId) : null;
    if (!sku || !cardId || !card) {
      refuse("unmatched");
      continue;
    }
    // The exactly-one guard: the card must carry this very BSC card id.
    if ((card.platformData?.bsc?.ref ?? null) !== item.platformCardId) {
      refuse("linkMismatch", cardId);
      continue;
    }
    const era = await eraOfVariant(ctx, card.selectorOptionId, eras);
    const nbConditions =
      era !== null && isBscRawCondition(item.condition) ? nbConditionsFor(item.condition, era) : [];
    if (nbConditions.length === 0) {
      refuse("unmatched", cardId);
      continue;
    }

    const lines = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", args.ownerId).eq("cardId", cardId))
      .take(MAX_LINES_PER_CARD + 1);
    const skuBoxId = ctx.db.normalizeId("collectionContainers", sku.boxId);
    const candidates: Doc<"collectionCopies">[] = [];
    for (const row of lines) {
      if (row.grading !== undefined || row.condition === undefined) continue;
      if (!nbConditions.includes(row.condition)) continue;
      if (!(await listedHome(row.homeId))) {
        // The SKU's own box still counts while it is a box of the owner's:
        // it was listed when this listing was pushed.
        if (row.homeId !== skuBoxId) continue;
        const home = await ctx.db.get(row.homeId);
        if (!home || home.ownerId !== args.ownerId || home.kind !== "box") continue;
      }
      candidates.push(row);
    }
    const { decrements, shortfall } = chooseCopiesToLower(
      candidates.map((row) => ({
        copyId: row._id,
        homeId: row.homeId,
        ...(row.acquiredOn !== undefined ? { acquiredOn: row.acquiredOn } : {}),
        creationTime: row._creationTime,
        quantity: row.quantity,
      })),
      skuBoxId,
      item.quantity,
    );
    const taken = await lowerCopies(scope, lines, candidates, decrements);
    lowered += taken.lowered;
    items[index] = {
      ...item,
      cardId,
      applied: true,
      appliedAt: now,
      ...(shortfall > 0 ? { problem: "oversold" as const, shortBy: shortfall } : {}),
      ...(taken.from ? { from: taken.from } : {}),
      ...(taken.lastOnes ? { lastOnes: taken.lastOnes } : {}),
    };
    applied += 1;
  }

  // `pullOpen` always in the patch, `undefined` included (a patch merges).
  const pullOpen = pullOpenOf({ platform: sale.platform, status: sale.status, items });
  await ctx.db.patch(sale._id, { items, pullOpen, lastUpdated: now });
  if (changes.length > 0) await applyCopyChanges(ctx, args.ownerId, changes);
  if (requeue.size > 0) {
    await enqueueListingCards(ctx, { ownerId: args.ownerId, cardIds: [...requeue], platforms: ["myslabs"] });
    await kickListingDrain(ctx, args.ownerId, "myslabs");
  }
  return { applied, lowered };
}

/** The poll's apply of some of an order's lines (`applySaleLinesCore` behind the poll gate). */
export const applySaleItems = internalMutation({
  args: { ownerId: v.string(), saleId: v.id("marketplaceSales"), indexes: v.array(v.number()) },
  returns: v.object({ applied: v.number(), lowered: v.number() }),
  handler: async (ctx, args) => await applySaleLinesCore(ctx, args),
});

/**
 * Ends one owner's poll: stamps `lastPolledAt` (always, so the cron's order
 * moves on), the error or its absence, and the cursor (only forward, and
 * only when `cursorAt` is given). NEO-520: `readVersion`, whenever the caller
 * passes it, is stamped as the row's `orderReadVersion` (never lowered),
 * with or without a `cursorAt`. The poll passes it only on a complete read
 * or on a catch-up that ran out of pages (cursor left where it was, so the
 * stored cursor never moves back); never on a transport or HTTP failure,
 * which keeps the row behind so the next poll rewinds again. Then the
 * cron's half of the drain triggers: when the owner pushes counts and has
 * changes queued, the drain runs now (`kickListingDrain`: a drain already
 * scheduled or running is not doubled, and one that died holding a lease is
 * replaced once it runs out).
 */
export const finishPoll = internalMutation({
  args: {
    ownerId: v.string(),
    platform: listingPlatformValidator,
    cursorAt: v.optional(v.number()),
    error: v.optional(v.string()),
    readVersion: v.optional(v.number()),
  },
  returns: v.object({ drainKicked: v.boolean() }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const state = await ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", args.ownerId).eq("platform", args.platform))
      .unique();
    if (!state) return { drainKicked: false };
    const patch: Partial<Doc<"marketplaceListingStates">> = {
      lastPolledAt: now,
      lastPollError: args.error?.slice(0, 300),
      lastUpdated: now,
    };
    if (args.cursorAt !== undefined && args.cursorAt > (state.orderCursorAt ?? -Infinity)) {
      patch.orderCursorAt = args.cursorAt;
    }
    if (args.readVersion !== undefined && args.readVersion > (state.orderReadVersion ?? 1)) {
      patch.orderReadVersion = args.readVersion;
    }
    await ctx.db.patch(state._id, patch);
    const kick = await kickListingDrain(ctx, args.ownerId, args.platform);
    return { drainKicked: kick === "scheduled" };
  },
});

// ── One owner's poll ───────────────────────────────────────────────────────

export type PollCtx = Pick<ActionCtx, "runQuery" | "runMutation" | "runAction">;

export interface PollReport {
  ordersRead: number;
  ordersStored: number;
  linesApplied: number;
  cursorAt: number | null;
  error: string | null;
}

/**
 * The poll itself, as a plain function so a test can drive it with a stub ctx.
 * `holdCursor` (NEO-1118, the nudged poll): the poll reads, stores and applies
 * as always, but `finishPoll` gets neither a cursor nor a read version. A poll
 * run seconds after a sale could otherwise move the cursor past a slightly
 * older order eBay has not listed yet; the cron reads that window again.
 */
export async function pollOwnerImpl(
  ctx: PollCtx,
  args: { ownerId: string; platform: Platform },
  opts: { holdCursor?: boolean } = {},
): Promise<PollReport> {
  const startedAt = Date.now();
  const report: PollReport = { ordersRead: 0, ordersStored: 0, linesApplied: 0, cursorAt: null, error: null };
  const input = await ctx.runQuery(internal.listingSales.pollInput, args);
  if (!input) return report;

  // `finishPoll` runs exactly once, whatever happens below: `finish` on a
  // normal end, the `finally` when a step threw, so a throw never leaves the
  // owner unstamped (first in line every tick) or their drain unkicked.
  let finished = false;
  let standDown = false;
  const finish: PollFinish = async (readTo, failure, finishOpts) => {
    const error = failure === null ? undefined : typeof failure === "string" ? failure : failure.message;
    // NEO-1118: a held cursor is not moved, however far the read got.
    const cursorAt = opts.holdCursor ? undefined : readTo;
    report.error = error ?? null;
    report.cursorAt = cursorAt ?? null;
    finished = true;
    // NEO-520: the read version is stamped on a complete read (a cursor) or
    // when the caller says the catch-up ran out; never on a failure (or, for
    // NEO-1118, with the cursor held).
    const stamp = !opts.holdCursor && (cursorAt !== undefined || finishOpts?.catchUpExhausted === true);
    await ctx.runMutation(internal.listingSales.finishPoll, {
      ...args,
      ...(cursorAt !== undefined ? { cursorAt } : {}),
      ...(stamp ? { readVersion: input.readVersion } : {}),
      ...(error !== undefined ? { error } : {}),
    });
    console.log(
      JSON.stringify({
        msg: "listing_sales_poll",
        platform: args.platform,
        operation: "pollOwner",
        ordersRead: report.ordersRead,
        ordersStored: report.ordersStored,
        linesApplied: report.linesApplied,
        ok: error === undefined,
        durationMs: Date.now() - startedAt,
      }),
    );
    return report;
  };

  try {
    return await pollOwnerSteps(ctx, args, input, report, finish, () => {
      standDown = true;
    });
  } finally {
    if (!finished && !standDown) {
      finished = true;
      report.error = "The sales check stopped part-way through; it runs again next time.";
      await ctx.runMutation(internal.listingSales.finishPoll, { ...args, error: report.error });
    }
  }
}

type PollInput = NonNullable<typeof pollInputValidator.type>;

/**
 * Ends the poll (`pollOwnerImpl`): `cursorAt` only past a complete read.
 * `catchUpExhausted` (NEO-520): a rewound read ran out of pages with no
 * failure, so the read version is stamped while the cursor stays put.
 */
type PollFinish = (
  cursorAt: number | undefined,
  failure: { message: string } | string | null,
  opts?: { catchUpExhausted?: boolean },
) => Promise<PollReport>;

/** The body of one owner's poll (`pollOwnerImpl` wraps it so it always finishes). */
async function pollOwnerSteps(
  ctx: PollCtx,
  args: { ownerId: string; platform: Platform },
  input: PollInput,
  report: PollReport,
  finish: PollFinish,
  standDown: () => void,
): Promise<PollReport> {
  switch (args.platform) {
    case "ebay":
      return await pollEbaySteps(ctx, args, input, report, finish, standDown);
    case "myslabs":
      return await pollMyslabsSteps(ctx, args, input, report, finish, standDown);
    case "bsc":
      break;
  }
  const opened = await openBscSellerSession(ctx, args.ownerId, { op: "pollOwner" });
  if (!opened.ok) return await finish(undefined, opened.failure);
  const session = opened.value;
  try {
    const storedStatus = new Map(input.stored.map((s) => [s.orderId, s.status]));
    const toFetch = new Map<string, number | null>(); // orderId → history date
    let newest = input.cursorAt;
    let reachedCursor = false;
    // NEO-786: rows whose date can't be read are skipped (as before) but reported.
    let unreadableDates = 0;
    const unreadableSamples = new Set<string>();

    for (let page = 0; page < MAX_HISTORY_PAGES; page += 1) {
      const history = await readBscOrderHistory(ctx, session, page);
      if (!history.ok) return await finish(undefined, history.failure);
      for (const summary of history.value.orders) {
        if (summary.orderDateMs === null) {
          unreadableDates += 1;
          if (unreadableSamples.size < 3) unreadableSamples.add(summary.orderDateText ?? "(missing)");
          continue;
        }
        if (summary.orderDateMs < input.cursorAt) {
          reachedCursor = true;
          // An older stored order whose status moved still gets re-read.
          const was = storedStatus.get(summary.orderId);
          if (was !== undefined && summary.status !== null && summary.status !== was) {
            toFetch.set(summary.orderId, summary.orderDateMs);
          }
          continue;
        }
        newest = Math.max(newest, summary.orderDateMs);
        const was = storedStatus.get(summary.orderId);
        if (was === undefined || summary.status === null || summary.status !== was) {
          toFetch.set(summary.orderId, summary.orderDateMs);
        }
      }
      if (reachedCursor || history.value.orders.length + history.value.unreadable < BSC_ORDER_PAGE_SIZE) {
        reachedCursor = true;
        break;
      }
    }

    if (unreadableDates > 0) {
      await recordUnreadableOrderDate(ctx, {
        platform: "bsc",
        operation: "pollOwner",
        count: unreadableDates,
        samples: [...unreadableSamples],
      });
    }

    // Stored orders not final yet that the pages did not show: re-read a few.
    let refreshed = 0;
    for (const s of input.stored) {
      if (refreshed >= MAX_OPEN_ORDER_REFRESH) break;
      if (isFinalOrderStatus(s.status) || toFetch.has(s.orderId)) continue;
      toFetch.set(s.orderId, s.orderDate);
      refreshed += 1;
    }

    // `failed` holds the cursor back (the poll is redone); `note` is reported
    // and does not (a retry would see the same thing).
    let failed: BscSellerFailure | null = null;
    let note: string | null =
      unreadableDates > 0
        ? `${unreadableDates} BuySportsCards order(s) had a date NeonBinder can't read, so they were skipped.`
        : null;
    for (const [orderId, historyDate] of toFetch) {
      const detail = await readBscOrder(ctx, session, orderId);
      report.ordersRead += 1;
      if (!detail.ok) {
        const f = detail.failure;
        const permanent =
          (f.kind === "http" && f.httpStatus !== undefined && f.httpStatus >= 400 && f.httpStatus < 500 && f.httpStatus !== 429) ||
          f.kind === "bad_response";
        if (permanent) note = `One BuySportsCards order couldn't be read (${f.message})`;
        else failed = f;
        if (f.kind === "signed_out") break;
        continue;
      }
      const order = projectBscOrder(detail.value, historyDate);
      if (order.items.length > MAX_SALE_ITEMS) {
        note = `Order ${order.orderNo} has more lines than NeonBinder takes in one order, so none of it was applied.`;
        continue;
      }
      if (detail.value.unreadableItems > 0) {
        note = `Order ${order.orderNo} has ${detail.value.unreadableItems} line(s) NeonBinder can't read; the rest were applied.`;
      }
      const recorded = await ctx.runMutation(internal.listingSales.recordOrder, { ...args, order });
      // The row was put to sleep under the poll: stand down, write nothing more.
      if (recorded.saleId === null) {
        standDown();
        return report;
      }
      report.ordersStored += 1;
      for (let i = 0; i < recorded.toApply.length; i += SALE_ITEMS_PER_APPLY) {
        const r = await ctx.runMutation(internal.listingSales.applySaleItems, {
          ownerId: args.ownerId,
          saleId: recorded.saleId,
          indexes: recorded.toApply.slice(i, i + SALE_ITEMS_PER_APPLY),
        });
        report.linesApplied += r.applied;
      }
    }

    // The cursor moves only past a complete read: history back to the cursor,
    // every order stored.
    const complete = reachedCursor && failed === null;
    return await finish(complete ? newest : undefined, failed ?? note);
  } finally {
    // NEO-475: the session's BSC call summary, once per poll. Never throws.
    await closeBscSellerSession(ctx, session);
  }
}

/**
 * NEO-520 — an eBay order projected for `recordOrder`: EVERY readable line
 * (Jason: show every eBay line; NB never decides whether an item is a card).
 *
 * - A line with NB's SKU (`parseEbaySku`) is stored as before NEO-520: its
 *   condition is the SKU's bucket, and the apply lowers NB's copies once.
 * - Any other line is the seller's own eBay sale: stored with the eBay item id
 *   as `platformCardId`, an empty condition, the SKU as sent (if any) and not
 *   graded. The apply refuses it as "unmatched" and lowers nothing.
 * - Every line carries eBay's title (`listed.title`) when it was readable: a
 *   label, parsed for Pick List order only (NEO-590), never matched to a card.
 *
 * Null when the order has no readable line, or when it holds no NB line and
 * was placed before `opts.otherOrdersFrom` (the floor: `ebayOrdersFloor`;
 * null means no floor). An order with an NB line is stored whatever its date.
 */
export function projectEbayOrderForRecord(
  order: EbayProjectedOrder,
  opts: { otherOrdersFrom: number | null },
): ProjectedOrder | null {
  const items: ProjectedOrder["items"] = [];
  let hasNbLine = false;
  for (const line of order.lines) {
    const conditionCode = ebaySkuCondition(line.sku);
    const listed = line.title !== null ? { listed: { title: line.title } } : {};
    if (conditionCode !== null && line.sku !== null) {
      hasNbLine = true;
      items.push({
        platformCardId: line.legacyItemId,
        condition: conditionCode,
        quantity: line.quantity,
        priceCents: line.unitPriceCents,
        sellerSku: line.sku,
        graded: false,
        ...listed,
      });
      continue;
    }
    items.push({
      platformCardId: line.legacyItemId,
      condition: "",
      quantity: line.quantity,
      priceCents: line.unitPriceCents,
      ...(line.sku !== null ? { sellerSku: line.sku } : {}),
      graded: false,
      ...listed,
    });
  }
  if (items.length === 0) return null;
  if (!hasNbLine && opts.otherOrdersFrom !== null && order.orderDate < opts.otherOrdersFrom) return null;
  return {
    orderId: order.orderId,
    orderNo: order.orderNo,
    orderDate: order.orderDate,
    status: order.status,
    totals: order.totals,
    items,
  };
}

/**
 * NEO-415 — the eBay half of one owner's poll: Fulfillment `getOrders`
 * filtered to orders MODIFIED since the cursor (so a status change on an
 * old order is seen with no history walk), paged. Each order is projected by
 * `projectEbayOrderForRecord` (NEO-520: every readable line; an order with no
 * NB line only from the floor on), stored, and its NB lines applied exactly
 * once. Lines eBay sent that NB cannot read are noted, never stored. The
 * cursor moves (to the newest modification seen) only past a complete read.
 *
 * NEO-520 — the catch-up (`input.rewound`) is best-effort: when a rewound
 * read runs out of pages with eBay still saying `more` and nothing failed,
 * the read version is stamped WITHOUT moving the cursor (the next poll starts
 * at the stored cursor, as before the catch-up) and the seller is told the
 * older orders were too many to read back. A failed page stamps nothing, so
 * the next poll rewinds again.
 */
async function pollEbaySteps(
  ctx: PollCtx,
  args: { ownerId: string; platform: Platform },
  input: PollInput,
  report: PollReport,
  finish: PollFinish,
  standDown: () => void,
): Promise<PollReport> {
  const opened = await openEbaySellerSession(ctx, args.ownerId);
  if (!opened.ok) return await finish(undefined, opened.failure);
  const session = opened.value;
  const filter = ordersModifiedSinceFilter(input.cursorAt);
  let newest = input.cursorAt;
  let complete = false;
  let note: string | null = null;
  // NEO-810 — a shipping_fulfillment read that failed on a 429, 5xx or transport
  // error: the order is stored without shipments, the rest of the page is still
  // read, and the cursor stays put so the next poll reads that order again.
  let shipmentReadFailed: { message: string } | null = null;
  for (let page = 0; page < MAX_HISTORY_PAGES; page += 1) {
    const read = await getOrdersPage(ctx, session, { filter, offset: page * EBAY_ORDERS_PAGE });
    if (!read.ok) return await finish(undefined, read.failure);
    for (const raw of read.value.orders) {
      report.ordersRead += 1;
      const projected = projectEbayOrder(raw);
      if (!projected) {
        note = "One eBay order couldn't be read, so it was skipped.";
        continue;
      }
      newest = Math.max(newest, projected.lastModified);
      const order = projectEbayOrderForRecord(projected, { otherOrdersFrom: input.otherOrdersFrom });
      if (!order) {
        // Every line unreadable on an order NB would otherwise keep: say so.
        const inFloor = input.otherOrdersFrom === null || projected.orderDate >= input.otherOrdersFrom;
        if (projected.lines.length === 0 && projected.unreadableLines > 0 && inFloor) {
          note = `Order ${projected.orderNo} has ${projected.unreadableLines} line(s) NeonBinder can't read, so it was skipped.`;
        }
        continue;
      }
      if (order.items.length > MAX_SALE_ITEMS) {
        note = `Order ${order.orderNo} has more lines than NeonBinder takes in one order, so none of it was applied.`;
        continue;
      }
      if (projected.unreadableLines > 0) {
        note = `Order ${order.orderNo} has ${projected.unreadableLines} line(s) NeonBinder can't read; the rest were applied.`;
      }
      // NEO-810 — eBay lists one `fulfillmentHrefs` entry per shipping
      // fulfilment. The tracking is read only for an order that lists more
      // than NB holds; none listed, or all held, is no call at all.
      let shipments: SaleShipment[] | undefined;
      if (projected.fulfillmentHrefCount > 0) {
        const held = await ctx.runQuery(internal.listingSales.storedShipmentCount, { ...args, orderId: order.orderId });
        if (shipmentReadFailed === null && projected.fulfillmentHrefCount > held) {
          const fulfilled = await getShippingFulfillments(ctx, session, order.orderId);
          if (fulfilled.ok) shipments = fulfilled.value;
          else {
            const f = fulfilled.failure;
            // As BSC's detail loop: a definite 4xx other than 429, or an unreadable /
            // over-size body, is final for this order (stored without shipments,
            // noted); only 429, 5xx and transport failures hold the cursor.
            const permanent =
              (f.kind === "http" && f.httpStatus !== undefined && f.httpStatus >= 400 && f.httpStatus < 500 && f.httpStatus !== 429) ||
              f.kind === "bad_response";
            if (permanent) note = `Order ${order.orderNo}'s tracking couldn't be read (${f.message})`;
            else shipmentReadFailed = f;
          }
        }
      }
      const recorded = await ctx.runMutation(internal.listingSales.recordOrder, {
        ...args,
        order: shipments !== undefined ? { ...order, shipments } : order,
      });
      if (recorded.saleId === null) {
        standDown();
        return report;
      }
      report.ordersStored += 1;
      for (let i = 0; i < recorded.toApply.length; i += SALE_ITEMS_PER_APPLY) {
        const r = await ctx.runMutation(internal.listingSales.applySaleItems, {
          ownerId: args.ownerId,
          saleId: recorded.saleId,
          indexes: recorded.toApply.slice(i, i + SALE_ITEMS_PER_APPLY),
        });
        report.linesApplied += r.applied;
      }
    }
    if (!read.value.more) {
      complete = true;
      break;
    }
  }
  // NEO-810 — a failed tracking read holds the cursor (and never stamps the
  // catch-up): the poll is redone and reads that order's tracking again.
  if (shipmentReadFailed !== null) return await finish(undefined, shipmentReadFailed);
  if (!complete && input.rewound) {
    // NEO-520: the catch-up ran out of pages with no failure. Give it up:
    // stamp the version, leave the cursor where it was stored.
    const caughtUp = "Older eBay orders were too many to read back; NeonBinder shows them from now on.";
    return await finish(undefined, note === null ? caughtUp : `${note} ${caughtUp}`, { catchUpExhausted: true });
  }
  return await finish(complete ? newest : undefined, note);
}

// ── NEO-749: MySlabs sales ─────────────────────────────────────────────────

/**
 * What the poll and the webhook check hand the record: a slab narrowed to the
 * fields a sale needs. No buyer, no payment, no address: they are never read
 * (`adapters/myslabsSeller.readMyslabsSlab`), so none can reach a row.
 */
const myslabsSlabInputValidator = v.object({
  id: v.string(),
  externalId: v.union(v.string(), v.null()),
  title: v.union(v.string(), v.null()),
  state: v.union(v.literal("paid"), v.literal("pending"), v.literal("forSale")),
  priceCents: v.union(v.number(), v.null()),
  shippingCents: v.union(v.number(), v.null()),
  soldAtMs: v.union(v.number(), v.null()),
  /** NEO-810 — `payment.tracking_number`, already held to the stored shape (no carrier, no date). */
  trackingNumber: v.optional(v.string()),
});

/** How a read slab was taken: not stored, the owner stopped listing under it, or stored with these lines to apply. */
const myslabsRecordedValidator = v.object({
  kind: v.union(v.literal("standDown"), v.literal("ignored"), v.literal("stored")),
  saleId: v.union(v.id("marketplaceSales"), v.null()),
  toApply: v.array(v.number()),
});

/**
 * NEO-749 — one MySlabs slab read (from the sold list, a stored pending
 * re-check, or the webhook check) becomes a sale, and the NB link for its SKU
 * follows it. ALL of the routing is NB's own: the SKU (`external_id`) names
 * NB's link row, and the slab id must be that link's (exactly-one guards in
 * `applyMyslabsLine`); a slab with no NB SKU is never matched by name.
 *
 * - paid (`sold_date` set): stored `PAID`, its line to apply; a slab NB did
 *   not list is stored only when completed on or after the row's creation
 *   (`ebayOrdersFloor`'s port: the seller's older MySlabs history is not
 *   imported). The link goes `sold` when the line is applied, not here.
 * - pending (sold, no payment): stored `PAYMENT_PENDING` for NB's own slab,
 *   NOT applied (it lowers nothing); the link goes `pending` so the drain
 *   leaves the slab alone.
 * - for sale again after a pending sale (non-payment): the stored sale becomes
 *   `NON_PAYMENT` (lowers nothing), the link returns to `live` and its card is
 *   queued so the drain brings the slab to NB's values.
 *
 * Idempotent: a repeat read changes nothing (an applied line is never applied
 * again, `recordOrderCore`). A line's stored condition is kept across reads
 * (it is part of the line's key; the apply replaces the provisional one).
 */
export const recordMyslabsSlab = internalMutation({
  args: { ownerId: v.string(), slab: myslabsSlabInputValidator },
  returns: myslabsRecordedValidator,
  handler: async (ctx, args) => {
    const { ownerId, slab } = args;
    const none = (kind: "standDown" | "ignored") => ({ kind, saleId: null, toApply: [] as number[] });
    const state = await ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", ownerId).eq("platform", "myslabs"))
      .unique();
    if (!state || !pollsSales(state)) return none("standDown");
    const floor = state._creationTime;
    const sku = parseMyslabsSku(slab.externalId, await myslabsSkuOwnerPart(ownerId));
    const matches =
      sku !== null && slab.externalId !== null
        ? await ctx.db
            .query("myslabsListingLinks")
            .withIndex("by_owner_sku", (q) => q.eq("ownerId", ownerId).eq("sku", slab.externalId as string))
            .take(2)
        : [];
    const link = matches.length === 1 ? matches[0] : null;
    const now = Date.now();

    // The link follows the slab it holds (never another slab of the same SKU).
    if (link !== null && link.slabId === slab.id) {
      if (slab.state === "pending" && link.status === "live") {
        // NEO-982: a buyer has it, so a refused take-down is no longer stuck.
        await ctx.db.patch(link._id, { status: "pending", stuck: undefined, lastUpdated: now });
      } else if (slab.state === "forSale" && link.status === "pending") {
        await ctx.db.patch(link._id, { status: "live", stuck: undefined, lastUpdated: now });
        await enqueueListingCards(ctx, { ownerId, cardIds: [link.cardId], platforms: ["myslabs"] });
        await kickListingDrain(ctx, ownerId, "myslabs");
      }
    }

    const existing = await ctx.db
      .query("marketplaceSales")
      .withIndex("by_owner_platform_order", (q) => q.eq("ownerId", ownerId).eq("platform", "myslabs").eq("orderId", slab.id))
      .unique();
    let status: string | null = null;
    if (slab.state === "paid") status = MYSLABS_SALE_STATUS.paid;
    else if (slab.state === "pending") status = MYSLABS_SALE_STATUS.pending;
    else if (existing?.status === MYSLABS_SALE_STATUS.pending) status = MYSLABS_SALE_STATUS.nonPayment;
    if (status === null) return none("ignored");
    // A slab NB did not list: stored only once paid, and only from the row's own creation on.
    if (sku === null && existing === null) {
      if (slab.state !== "paid" || slab.soldAtMs === null || slab.soldAtMs < floor) return none("ignored");
    }

    const stored = existing?.items.find((i) => i.platformCardId === slab.id);
    const priceCents = slab.priceCents ?? stored?.priceCents ?? 0;
    const order: ProjectedOrder = {
      orderId: slab.id,
      orderNo: slab.id,
      orderDate: slab.state === "paid" ? (slab.soldAtMs ?? existing?.orderDate ?? now) : (existing?.orderDate ?? now),
      status,
      totals: {
        subtotalCents: priceCents,
        ...(slab.shippingCents !== null ? { shippingCents: slab.shippingCents } : {}),
      },
      items: [
        {
          platformCardId: slab.id,
          condition: stored?.condition ?? myslabsSaleConditionOf(sku),
          quantity: 1,
          priceCents,
          ...(sku !== null && slab.externalId !== null ? { sellerSku: slab.externalId } : {}),
          // NB's own slab is NB's line (the BSC "graded line is never NB's" refusal is BSC's).
          graded: false,
          ...(slab.title !== null ? { listed: { title: slab.title } } : {}),
        },
      ],
      ...(slab.trackingNumber !== undefined ? { shipments: [{ trackingNumber: slab.trackingNumber }] } : {}),
    };
    const recorded = await recordOrderCore(ctx, { ownerId, platform: "myslabs", order });
    if (recorded.saleId === null) return none("standDown");
    return { kind: "stored" as const, saleId: recorded.saleId, toApply: recorded.toApply };
  },
});

/** A read slab → the record's input; null for a slab in no sale state (a draft, not for sale). */
function myslabsSlabInput(slab: MyslabsSlab): typeof myslabsSlabInputValidator.type | null {
  const state = myslabsSlabState(slab);
  if (state === "other") return null;
  return {
    id: slab.id,
    externalId: slab.externalId,
    title: slab.title,
    state,
    priceCents: slab.priceCents,
    shippingCents: slab.shippingCents,
    soldAtMs: myslabsSoldDateMs(slab.soldDate),
    ...(slab.trackingNumber !== undefined ? { trackingNumber: slab.trackingNumber } : {}),
  };
}

/**
 * Stores one read slab and applies its line(s) exactly once (the poll's and
 * the webhook check's one path). `standDown`: the owner stopped listing under
 * the read, write nothing more.
 */
export async function recordAndApplyMyslabsSlab(
  ctx: PollCtx,
  ownerId: string,
  slab: MyslabsSlab,
): Promise<{ kind: "standDown" | "ignored" | "stored"; applied: number }> {
  const input = myslabsSlabInput(slab);
  if (input === null) return { kind: "ignored", applied: 0 };
  const recorded = await ctx.runMutation(internal.listingSales.recordMyslabsSlab, { ownerId, slab: input });
  if (recorded.kind !== "stored" || recorded.saleId === null) return { kind: recorded.kind, applied: 0 };
  let applied = 0;
  for (let i = 0; i < recorded.toApply.length; i += SALE_ITEMS_PER_APPLY) {
    const r = await ctx.runMutation(internal.listingSales.applySaleItems, {
      ownerId,
      saleId: recorded.saleId,
      indexes: recorded.toApply.slice(i, i + SALE_ITEMS_PER_APPLY),
    });
    applied += r.applied;
  }
  return { kind: "stored", applied };
}

/**
 * NEO-810 — MySlabs adds a slab's tracking number later and says nothing when
 * it does, so the poll looks again for a paid sale with no shipment: only
 * within this window of the sale, and for at most this many sales per poll
 * (the stalest first), so a seller's old sales cost no calls.
 */
export const MYSLABS_TRACKING_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
export const MYSLABS_TRACKING_READS_PER_POLL = 5;

/** A failure that ends the whole poll: every later call would fail the same way. */
const MYSLABS_POLL_STOPPING: ReadonlySet<string> = new Set(["signed_out", "paused", "no_token", "notConfigured", "notSeller", "throttled"]);

/**
 * NEO-749 — the MySlabs half of one owner's poll (the BACKSTOP: the webhook is
 * only a hint and is never retried by MySlabs). Reads the sold list newest
 * payment first (`completion_date_desc`) until it reaches a payment older than
 * the cursor, records each slab and applies its line once, then re-reads a
 * few STORED orders still awaiting payment (`MAX_OPEN_ORDER_REFRESH`: a
 * pending sale the list did not show, or a non-payment). The cursor (the
 * newest `sold_date` seen) moves only past a complete read with no failure.
 * A throttled owner is refused before this runs (`pollGate`, `pollInput`).
 */
async function pollMyslabsSteps(
  ctx: PollCtx,
  args: { ownerId: string; platform: Platform },
  input: PollInput,
  report: PollReport,
  finish: PollFinish,
  standDown: () => void,
): Promise<PollReport> {
  const opened = await openMyslabsSellerSession(ctx, args.ownerId);
  if (!opened.ok) return await finish(undefined, opened.failure);
  const session = opened.value;
  const seen = new Set<string>();
  // NEO-810 — slabs the sold list already carried a tracking number for.
  const seenWithTracking = new Set<string>();
  let newest = input.cursorAt;
  let reachedCursor = false;
  let failed: { message: string } | null = null;
  const take = async (slab: MyslabsSlab): Promise<"standDown" | "ok"> => {
    const r = await recordAndApplyMyslabsSlab(ctx, args.ownerId, slab);
    if (r.kind === "standDown") return "standDown";
    if (r.kind === "stored") report.ordersStored += 1;
    report.linesApplied += r.applied;
    return "ok";
  };

  for (let page = 1; page <= MAX_HISTORY_PAGES && !reachedCursor; page += 1) {
    const read = await listMySlabsPage(ctx, session, { status: "sold", page, sort: "completion_date_desc" });
    if (!read.ok) return await finish(undefined, read.failure);
    for (const slab of read.value) {
      report.ordersRead += 1;
      const paidAt = myslabsSoldDateMs(slab.soldDate);
      // Newest first: a payment older than the cursor ends the read. A sale
      // still awaiting payment carries no date and never ends it.
      if (paidAt !== null && paidAt < input.cursorAt) {
        reachedCursor = true;
        break;
      }
      if (paidAt !== null) newest = Math.max(newest, paidAt);
      seen.add(slab.id);
      if (slab.trackingNumber !== undefined) seenWithTracking.add(slab.id);
      if ((await take(slab)) === "standDown") {
        standDown();
        return report;
      }
    }
    if (read.value.length < MYSLABS_PAGE_COUNT) reachedCursor = true;
  }

  // The stored orders to re-read through `getSlab`: a few still awaiting
  // payment (`MAX_OPEN_ORDER_REFRESH`), then (NEO-810) a few paid ones with no
  // shipment yet, so the tracking number MySlabs adds later is picked up.
  const reread: string[] = [];
  for (const s of input.stored) {
    if (reread.length >= MAX_OPEN_ORDER_REFRESH) break;
    if (isFinalOrderStatus(s.status, "myslabs") || seen.has(s.orderId)) continue;
    reread.push(s.orderId);
  }
  const now = Date.now();
  const awaitingTracking = input.stored
    .filter(
      (s) =>
        s.status === MYSLABS_SALE_STATUS.paid &&
        !s.hasShipments &&
        now - s.orderDate < MYSLABS_TRACKING_WINDOW_MS &&
        !seenWithTracking.has(s.orderId),
    )
    .sort((a, b) => a.lastUpdated - b.lastUpdated)
    .slice(0, MYSLABS_TRACKING_READS_PER_POLL);
  const paidReread = new Set<string>();
  for (const s of awaitingTracking) {
    reread.push(s.orderId);
    paidReread.add(s.orderId);
  }
  for (const orderId of reread) {
    const read = await getSlab(ctx, session, orderId);
    report.ordersRead += 1;
    if (!read.ok) {
      failed = read.failure;
      if (MYSLABS_POLL_STOPPING.has(read.failure.kind)) break;
      continue;
    }
    // MySlabs has no such slab any more: nothing to read, and nothing NB changes by itself.
    if (read.value === null) continue;
    // A paid sale is re-read for its tracking number: only a slab still reading
    // paid is taken, so a read reporting anything else never moves the stored sale.
    if (paidReread.has(orderId) && myslabsSlabState(read.value) !== "paid") continue;
    if ((await take(read.value)) === "standDown") {
      standDown();
      return report;
    }
  }

  return await finish(reachedCursor && failed === null ? newest : undefined, failed);
}

/** How long a poll may hold its owner's lease before another may replace it (a poll that died). */
export const POLL_LEASE_MS = 10 * 60 * 1000;

/**
 * NEO-555 — takes the owner's poll lease: true when this caller may poll (no
 * lease held, or the held one ran out), false when another poll is running.
 * An owner with no listing-state row has nothing to poll, so the claim is
 * true and the poll itself finds nothing. The cron and the testing "poll
 * now" both go through it (`pollOwnerGuarded`), so the cursor and
 * `finishPoll` writes of two polls never interleave.
 */
export const claimPoll = internalMutation({
  args: { ownerId: v.string(), platform: listingPlatformValidator, token: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const state = await ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", args.ownerId).eq("platform", args.platform))
      .unique();
    if (!state) return true;
    const now = Date.now();
    if (state.pollLeaseToken !== undefined && (state.pollLeaseExpiresAt ?? 0) > now) return false;
    await ctx.db.patch(state._id, { pollLeaseToken: args.token, pollLeaseExpiresAt: now + POLL_LEASE_MS });
    return true;
  },
});

/** Gives the lease back; a no-op unless this token still holds it. */
export const releasePoll = internalMutation({
  args: { ownerId: v.string(), platform: listingPlatformValidator, token: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", args.ownerId).eq("platform", args.platform))
      .unique();
    if (state && state.pollLeaseToken === args.token) {
      await ctx.db.patch(state._id, { pollLeaseToken: undefined, pollLeaseExpiresAt: undefined });
    }
    return null;
  },
});

/**
 * One owner's poll under the owner's poll lease. Returns the report, or null
 * when another poll still holds the lease after `waitMs` (default: no wait).
 * The lease is released whatever the poll does. `holdCursor` is passed on to
 * `pollOwnerImpl`.
 */
export async function pollOwnerGuarded(
  ctx: PollCtx,
  args: { ownerId: string; platform: Platform },
  opts: { waitMs?: number; stepMs?: number; pause?: (ms: number) => Promise<void>; holdCursor?: boolean } = {},
): Promise<PollReport | null> {
  const token = crypto.randomUUID();
  const pause = opts.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const stepMs = opts.stepMs ?? 500;
  let waited = 0;
  while (!(await ctx.runMutation(internal.listingSales.claimPoll, { ...args, token }))) {
    if (waited >= (opts.waitMs ?? 0)) return null;
    await pause(stepMs);
    waited += stepMs;
  }
  try {
    return await pollOwnerImpl(ctx, args, { holdCursor: opts.holdCursor });
  } finally {
    await ctx.runMutation(internal.listingSales.releasePoll, { ...args, token });
  }
}

/** One owner's poll (scheduled by `pollAll`). A poll already running for the owner is not doubled: this tick skips it. */
export const pollOwner = internalAction({
  args: { ownerId: v.string(), platform: listingPlatformValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    const report = await pollOwnerGuarded(ctx, args);
    if (report === null) {
      console.log(
        JSON.stringify({ msg: "listing_sales_poll", platform: args.platform, operation: "pollOwner", outcome: "already_running" }),
      );
    }
    return null;
  },
});

// ── NEO-1118: an eBay order notice asks for the poll now ───────────────────

/** A notice waits this long for its poll, so a burst of notices shares one. */
export const EBAY_NUDGE_DELAY_MS = 5_000;
/** How long a nudge that found another poll running waits before it tries again. */
export const EBAY_NUDGE_RETRY_MS = 30_000;
/** How long a nudge keeps trying for the lease: as long as a lease can be held. */
export const EBAY_NUDGE_GIVE_UP_MS = POLL_LEASE_MS;
/** After a nudged poll, one more look this long later, for an order eBay lists late. */
export const EBAY_NUDGE_SECOND_LOOK_MS = 60_000;
/** The least time between one owner's nudges. */
export const EBAY_NUDGE_SPACING_MS = 30_000;

function ebayStateOf(ctx: Pick<QueryCtx, "db">, ownerId: string) {
  return ctx.db
    .query("marketplaceListingStates")
    .withIndex("by_owner_platform", (q) => q.eq("ownerId", ownerId).eq("platform", "ebay"))
    .unique();
}

/**
 * Whether a nudge is still to run for this owner at `now` (the caller's clock:
 * a query's result is cached, so it does not read one of its own).
 */
export const ebayNudgePending = internalQuery({
  args: { ownerId: v.string(), now: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const state = await ebayStateOf(ctx, args.ownerId);
    return state?.pollNudgeAt !== undefined && args.now < state.pollNudgeAt;
  },
});

/**
 * The owner's eBay listing state when a nudged poll may run at `now`, else
 * null: the cron's own rules, and a saved sign-in that does not need renewing
 * (the cron's hourly try covers that).
 */
async function ebayNudgeableState(ctx: Pick<QueryCtx, "db">, ownerId: string, now: number) {
  if (!platformReachable("ebay")) return null;
  const state = await ebayStateOf(ctx, ownerId);
  if (!state || !pollsSales(state)) return null;
  const credential = await listingCredentialOf(ctx, ownerId, "ebay");
  if (credential.needsReauth || pollGate(credential, state, now) !== "poll") return null;
  return state;
}

/** `ebayNudgeableState` for `runEbayNudge`, which asks again when it runs. */
export const ebayNudgeAllowed = internalQuery({
  args: { ownerId: v.string(), now: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => (await ebayNudgeableState(ctx, args.ownerId, args.now)) !== null,
});

/**
 * Asks for this owner's eBay poll to run shortly, and at least
 * `EBAY_NUDGE_SPACING_MS` after the last one. The caller has verified the
 * notice; nothing from it reaches here. "skipped": no poll is allowed now
 * (`ebayNudgeableState`). "pending": a nudge not yet run already covers it.
 */
export const requestEbayNudge = internalMutation({
  args: { ownerId: v.string() },
  returns: v.union(v.literal("scheduled"), v.literal("pending"), v.literal("skipped")),
  handler: async (ctx, args) => {
    const now = Date.now();
    const state = await ebayNudgeableState(ctx, args.ownerId, now);
    if (state === null) return "skipped" as const;
    if (state.pollNudgeAt !== undefined && now < state.pollNudgeAt) return "pending" as const;
    const dueAt = Math.max(now + EBAY_NUDGE_DELAY_MS, (state.pollNudgeAt ?? 0) + EBAY_NUDGE_SPACING_MS);
    await ctx.db.patch(state._id, { pollNudgeAt: dueAt });
    await ctx.scheduler.runAt(dueAt, internal.listingSales.runEbayNudge, {
      ownerId: args.ownerId,
      dueAt,
      firstDueAt: dueAt,
      secondLook: false,
    });
    return "scheduled" as const;
  },
});

/** Puts off a nudge that found another poll or a sync running, and marks it pending until then. */
export const deferEbayNudge = internalMutation({
  args: { ownerId: v.string(), firstDueAt: v.number(), secondLook: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await ebayStateOf(ctx, args.ownerId);
    if (!state) return null;
    const dueAt = Date.now() + EBAY_NUDGE_RETRY_MS;
    await ctx.db.patch(state._id, { pollNudgeAt: dueAt });
    await ctx.scheduler.runAt(dueAt, internal.listingSales.runEbayNudge, { ...args, dueAt });
    return null;
  },
});

/**
 * One nudged poll: the owner's ordinary eBay poll under the poll lease, with
 * the cursor held. A lease held by another poll, which may have read eBay
 * before the notice, or by a running eBay sync puts the nudge off rather than
 * dropping it, for up to `EBAY_NUDGE_GIVE_UP_MS` from `firstDueAt` (the cron
 * covers the rest). After the first look one more is scheduled; it is skipped
 * if a newer nudge is pending by then. Whether the owner may still be polled
 * is asked again here (`ebayNudgeableState`); if not, nothing is read and no
 * second look is scheduled.
 */
export const runEbayNudge = internalAction({
  args: {
    ownerId: v.string(),
    /** When this run was due. */
    dueAt: v.number(),
    /** When this look was first due, before any wait for the lease. */
    firstDueAt: v.number(),
    secondLook: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const startedAt = Date.now();
    const done = (outcome: "polled" | "covered" | "skipped" | "deferred" | "gave_up") => {
      console.log(
        JSON.stringify({
          msg: "listing_sales_nudge",
          platform: "ebay",
          operation: "runEbayNudge",
          outcome,
          durationMs: Date.now() - startedAt,
        }),
      );
      return null;
    };
    if (args.secondLook) {
      // Never earlier than this run's own due time, so a put-off second look
      // does not take its own mark for another nudge.
      const covered = await ctx.runQuery(internal.listingSales.ebayNudgePending, {
        ownerId: args.ownerId,
        now: Math.max(startedAt, args.dueAt),
      });
      if (covered) return done("covered");
    }
    const putOff = async () => {
      if (startedAt - args.firstDueAt >= EBAY_NUDGE_GIVE_UP_MS) return done("gave_up");
      await ctx.runMutation(internal.listingSales.deferEbayNudge, {
        ownerId: args.ownerId,
        firstDueAt: args.firstDueAt,
        secondLook: args.secondLook,
      });
      return done("deferred");
    };
    const allowed = await ctx.runQuery(internal.listingSales.ebayNudgeAllowed, {
      ownerId: args.ownerId,
      now: startedAt,
    });
    if (!allowed) return done("skipped");
    // A sync stores a set's new listing ids only after its publish step: a sale
    // read before then is refused as `linkMismatch` for good.
    if (await ctx.runQuery(internal.ebayConnect.ebayDrainRunning, { ownerId: args.ownerId })) return await putOff();
    const report = await pollOwnerGuarded(ctx, { ownerId: args.ownerId, platform: "ebay" }, { holdCursor: true });
    if (report === null) return await putOff();
    if (!args.secondLook) {
      const dueAt = Date.now() + EBAY_NUDGE_SECOND_LOOK_MS;
      await ctx.scheduler.runAt(dueAt, internal.listingSales.runEbayNudge, {
        ownerId: args.ownerId,
        dueAt,
        firstDueAt: dueAt,
        secondLook: true,
      });
    }
    return done("polled");
  },
});
