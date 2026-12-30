/**
 * NEO-370 / NEO-844 — the add gate: a card going into a box carries what the
 * box needs, or it does not go in.
 *
 * **A price, for every box (NEO-844).** Jason: "a user should not be able to
 * put a card in a box without a price, that could mean a blank price on the
 * card because then it would fall through to the common price. In fact we
 * should probably just make the rule that if you are adding cards to a set
 * you must have decided on the common price." So any write that puts a
 * catalog card into a box needs the owner's common price for that card's
 * exact variant (`variantCommonPrices`), whether the box is listed on
 * marketplaces or not, whether the owner syncs or not, raw or graded. A price
 * of the copy's own does NOT stand in. Zero is a price. The refusal is
 * `COMMON_PRICE_NEEDED`.
 *
 * **One door takes the card's own price instead (NEO-975).** Jason: "on the Add
 * Cards screen right now we always require a min price set for the set. however
 * that should be optional IF the user fills in the price on a specific card."
 * A save from a photo intake run (`intakeRuns.saveIntakeMatch`, `ownPriceStands`
 * in `RequireOptions`) goes in when the copy carries a price of its own (the
 * card's, or the Default Price for Run), with no common price for its checklist. It
 * writes no common price. With neither price it is refused, and that refusal
 * also names the checklist (`variantId`). Starting a run needs no common price
 * at all. Every other door below is unchanged.
 *
 * Not held: a binder (Main included), a copy of the owner's own private card
 * (it has no variant), lowering, removing, editing a copy without raising its
 * quantity or removing its own price, moving out of a box, and a move from one
 * box to another (already in inventory; see below).
 *
 * **A condition, only when the card would list (NEO-370, unchanged).** Jason,
 * 2026-11-01: a saved marketplace sign-in lists the collector's cards, and a
 * raw copy with no condition never lists (the drain holds it back as
 * `noCondition`). The condition rule applies when BOTH hold:
 *   - the owner syncs: a `marketplaceListingStates` row that pushes counts on
 *     a platform NB has not paused (`listingOutbox.listsAnywhereNow`);
 *   - the copies are headed to a LISTED box (`listsOnMarketplaces`: a box
 *     whose "Listed on marketplaces" is not off). An in-person box never lists.
 * and the copy is raw: a graded copy (a slab) lists another way and is never
 * held for a condition. A refusal for the condition alone keeps its own code,
 * `LISTING_NEEDS_DETAILS`.
 *
 * The rule lives here, once (`ListingGate.require`); the screens only mirror
 * it (`forHome`, through `lib/listingReadiness.ts`). It guards the ADD doors,
 * the writes that put cards into a box, and one edit that would leave a boxed
 * card with no price at all:
 *   - every add into a home (`collection.addOne`: Have, a range, a line
 *     item, an intake save);
 *   - a line put back (`collection.restoreCopy`, the undo of a removal; by
 *     main's rule only, see Undo below);
 *   - an edit that RAISES the quantity of a copy in a box
 *     (`collection.updateCopy`; the price only, its condition is the line's
 *     own and was never held there);
 *   - an edit that REMOVES the own price of a copy in a box (NEO-975,
 *     `collection.updateCopy`; the price only): a card boxed on its own price
 *     would be left with none. Jason, asked whether NB should stop that while
 *     the set has no common price: "yes". Changing the price is free, and so
 *     is editing a line that never had one;
 *   - a move into a box from a binder (`collection.moveCopyCore`, so
 *     `moveCopy`, Sell included). Sell can name the moving cards' own price
 *     (`minPriceCents`, NEO-479), but that price no longer stands in for the
 *     common price;
 *   - a move from one box to another keeps the NEO-370 rule exactly (a move
 *     between listed boxes is not held; out of an in-person box into a listed
 *     one needs the copy's own price or the common price, and a condition);
 *   - a quick count that raises a box's number
 *     (`collectionInventory.setBoxQuantity`), and an undo/redo of one that
 *     restores or raises a line (`undoBoxQuantity`; its inverse comes from
 *     the client, so it is checked, not trusted; main's rule only);
 *   - starting a photo intake run into a box (`intakeRuns.createIntakeRun`,
 *     which first refuses any run with no set: NEO-452; the condition only,
 *     NEO-975), and every save from a run (`intakeRuns.saveIntakeMatch`,
 *     through `addOne`, where the copy's own price stands in).
 * Lowering, removing and moving out are never held.
 *
 * An Undo (`restoreCopy`, `undoBoxQuantity`, and `updateCopy` / `moveCopy`
 * sent with `undo`, which only the client's undo closures set) skips the
 * common-price requirement: cards boxed before the rule may have none, and a
 * removed copy must come back. Origin/main's rule stands for it (`undo` in
 * `RequireOptions`): a syncing owner into a listed box still needs a price.
 *
 * The collector's own `collectionRequests.fileAs` IS held: filing a private
 * card as a catalog card re-points its copies, and any line in a box would
 * become a boxed catalog copy, so a box line needs the common price for the
 * target's variant first (price only; a binder line is never held).
 *
 * Not held on purpose, because the crew or the catalog moves the cards, not
 * the collector, and a missing price of theirs must not block the crew:
 * `collectionRequests.approveCard` and `approveSet` (they move a collector's
 * private copies onto the card the crew picked), and the Set Builder's card
 * moves (`setShapeMove.moveCards`, which re-points copies when a card changes
 * rows). Both leave the line where it was; the drain's `noPrice` hold below is
 * the backstop. Also not held: deleting or emptying a container (`collectionContainers`
 * rehomes its lines into Unsorted or Main: an owner's housekeeping, never a new
 * card), and the system paths that only lower or return cards a sale took.
 *
 * It is not the only line. State that changes AFTER cards are in can still
 * leave a copy with no price or condition: a box emptied into Unsorted, a
 * box's "Listed on marketplaces" turned back on (`setContainerListed` off →
 * on), a copy's own price cleared by a move between boxes (`moveCopy` with
 * `minPriceCents: null`) or an Undo. Those are not refused here; the drain's
 * `noPrice` / `noCondition` hold (`lib/bscSheetPlan.ts`) is the backstop: such
 * a copy is held back from the marketplace and shown on Sync status, never
 * listed without a price.
 *
 * A common price is no longer one of them (NEO-844): the owner's own clear of
 * it (`commonPrices.set` with null, and so the undo of a first price) is
 * refused, `COMMON_PRICE_IN_USE`, while any of their boxes holds a copy of
 * that exact variant, whether or not the copy has a price of its own (the rule
 * is per checklist, binder copies do not count). Changing it is never refused.
 * The only deletes left are system ones, never the owner's: the set builder
 * reset (`selectorOptions.resetVariantCommonPricesBatch`, armed, every
 * account) and the test-only per-account reset
 * (`testing.resetMyTestStateRows`). Neither is gated, and the variant-type
 * subtree wipe leaves a price row where it is.
 * A common price the owner never set stays the add gate's to refuse above.
 *
 * Kept free of any import from `collection.ts` (which imports this), so
 * there is no module cycle.
 */
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { query } from "./_generated/server";
import { requireSignedIn } from "./auth";
import { listsAnywhereNow, listsOnMarketplaces } from "./listingOutbox";
import { listingReadiness, type ListingReadiness } from "./lib/listingReadiness";

type ContainerRow = Doc<"collectionContainers">;

/** The `ConvexError` code an add refused for a missing condition (or, between boxes, a missing price) carries. */
export const LISTING_GATE_ERROR = "LISTING_NEEDS_DETAILS";

/** NEO-844: the `ConvexError` code an add into a box refused for want of the owner's common price carries. */
export const COMMON_PRICE_ERROR = "COMMON_PRICE_NEEDED";

/** The owner's common price for one variant, cents; null when they set none. The drain reads this too. */
export async function commonPriceCentsOf(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
  variantId: Id<"selectorOptions">,
): Promise<number | null> {
  const row = await ctx.db
    .query("variantCommonPrices")
    .withIndex("by_owner_and_variant", (q) => q.eq("ownerId", ownerId).eq("variantId", variantId))
    .unique();
  return row?.priceCents ?? null;
}

/** What one add would put in the home, as the gate reads it. */
export interface GatedCopy {
  /** A copy of the collector's own private card: it never lists, so it is never held. */
  privateCard?: boolean;
  /** The card's variant, for its common price; absent only on a private card, which the gate skips. */
  variantId?: Id<"selectorOptions">;
  graded: boolean;
  /** The condition the copy will carry (its own, else the owner's default). */
  condition: string | undefined;
  /** The copy's own floor, cents. */
  ownPriceCents?: number;
}

/** The refusal's words: what is missing, and where to set it. */
export function listingGateMessage(homeName: string, missing: Pick<ListingReadiness, "needsPrice" | "needsCondition">): string {
  const what =
    missing.needsPrice && missing.needsCondition ? "a price and a condition" : missing.needsPrice ? "a price" : "a condition";
  const fix = missing.needsPrice
    ? "Set a common price for the checklist, or give the card a price of its own."
    : "Give the card a condition.";
  return `${homeName} sells on your marketplaces, so cards going in need ${what} first. ${fix}`;
}

/**
 * NEO-844: the refusal's words when the common price is missing (and the
 * condition, when it is too). NEO-975: where the card's own price would do
 * (`ownPriceStands`, a photo intake save), the words say both ways out.
 */
export function commonPriceMessage(missing: Pick<ListingReadiness, "needsCondition">, ownPriceStands = false): string {
  if (ownPriceStands) {
    return missing.needsCondition
      ? "Set a common price for this checklist or price this card, and give the card a condition first."
      : "Set a common price for this checklist, or price this card, first.";
  }
  return missing.needsCondition
    ? "Set a common price for this checklist and give the card a condition first."
    : "Set a common price for this checklist first.";
}

/** How an add reaches the gate beyond the plain one. */
export interface RequireOptions {
  /**
   * The box the cards leave, for a move. A move from one box to another keeps
   * the NEO-370 rule exactly (no common price needed): nothing is held between
   * listed boxes, and out of an in-person box into a listed one needs the
   * copy's own price or the common price, and a condition.
   */
  from?: Pick<ContainerRow, "kind" | "listedOnMarketplaces"> | null;
  /** Hold only the common price, never the condition: an edit raising a copy's quantity or removing its own price (NEO-975). Its condition was never held there. */
  priceOnly?: boolean;
  /**
   * An undo (NEO-844): cards boxed before the common-price rule may have no
   * common price, so putting them back must not need one. The origin/main
   * rule stands exactly: the syncing, listed-box check with the copy's own
   * price as a floor, `LISTING_NEEDS_DETAILS`. Only the new requirement is
   * skipped.
   */
  undo?: boolean;
  /**
   * NEO-975: photo intake's save, and nothing else. The copy's own price
   * (`GatedCopy.ownPriceCents`) meets the common-price requirement, and a
   * refusal for want of both says so and names the checklist.
   */
  ownPriceStands?: boolean;
}

/**
 * The gate for one transaction's adds, memoised: whether the owner syncs is
 * read once, and each variant's common price once, however many cards one
 * write adds (`addHaves` takes up to 200).
 */
export class ListingGate {
  private syncing: Promise<boolean> | undefined;
  private readonly prices = new Map<string, Promise<number | null>>();

  constructor(
    private readonly ctx: Pick<QueryCtx, "db">,
    private readonly ownerId: string,
  ) {}

  /** The owner is set up for syncing (`listsAnywhereNow`), read once. */
  async syncs(): Promise<boolean> {
    this.syncing ??= listsAnywhereNow(this.ctx, this.ownerId);
    return await this.syncing;
  }

  /** The gate applies to adds into `home`: it lists, and the owner syncs. */
  async applies(home: Pick<ContainerRow, "kind" | "listedOnMarketplaces">): Promise<boolean> {
    if (!listsOnMarketplaces(home)) return false;
    return await this.syncs();
  }

  /** The owner's common price for `variantId`, cents (`commonPriceCentsOf`), read once. */
  async commonPrice(variantId: Id<"selectorOptions">): Promise<number | null> {
    let price = this.prices.get(variantId);
    if (!price) {
      price = commonPriceCentsOf(this.ctx, this.ownerId, variantId);
      this.prices.set(variantId, price);
    }
    return await price;
  }

  /**
   * Refuses (a `ConvexError` the screens show) an add into `home` that lacks
   * what it needs: the owner's common price for a catalog card going into a
   * box (or, with `ownPriceStands`, the copy's own price), and a condition when
   * the card would list (see the header).
   */
  async require(
    home: Pick<ContainerRow, "name" | "kind" | "listedOnMarketplaces">,
    copy: GatedCopy,
    options: RequireOptions = {},
  ): Promise<void> {
    if (copy.privateCard === true || home.kind !== "box") return;
    const from = options.from ?? null;
    const betweenBoxes = from?.kind === "box";
    if (from && betweenBoxes && listsOnMarketplaces(from)) return;
    const applies = !options.priceOnly && (await this.applies(home));
    const commonPriceRequired = !options.undo && !betweenBoxes && copy.variantId !== undefined;
    if (!applies && !commonPriceRequired) return;
    const ownPriceStands = options.ownPriceStands === true;
    const readiness = listingReadiness({
      applies,
      commonPriceRequired,
      ownPriceStands,
      graded: copy.graded,
      condition: copy.condition,
      ownPriceCents: copy.ownPriceCents,
      commonPriceCents: copy.variantId !== undefined ? await this.commonPrice(copy.variantId) : null,
    });
    if (readiness.ready) return;
    if (commonPriceRequired && readiness.needsPrice) {
      throw new ConvexError({
        code: COMMON_PRICE_ERROR,
        message: commonPriceMessage(readiness, ownPriceStands),
        // NEO-975: an intake screen already offers its run's own common price; this
        // says whether the refused card is on that checklist.
        ...(ownPriceStands && copy.variantId !== undefined ? { variantId: copy.variantId } : {}),
      });
    }
    throw new ConvexError({ code: LISTING_GATE_ERROR, message: listingGateMessage(home.name, readiness) });
  }
}

/**
 * For the inventory checklist and photo intake: whether the caller syncs at
 * all (the "See what's syncing" link after Sync and Done adding photos),
 * whether the listing rule applies to adds into `homeId` (it lists, and they
 * sync: `applies`, a condition is asked for), whether adds into it need a
 * common price (`commonPriceRequired`: the home is one of the caller's boxes,
 * syncing or not, NEO-844), and the caller's common price for `variantId`
 * (cents) when it is. The screen combines it with what the copy will carry
 * through `lib/listingReadiness.ts`, the rule the writers above enforce. Photo
 * intake reads that through `intakeRunReadiness`: with no variant yet it asks
 * for the set first, so a null price here isn't a missing price until a set is
 * picked.
 *
 * NEO-452: `variantHasCards` says whether the picked set holds a card, for every
 * caller and every home, so the screen can stop at an empty set before spending
 * a job start (the hourly budget is shared by every intake door) on a run
 * `createIntakeRun` would refuse. True with no variant: there is nothing to
 * refuse yet. False for a string that is not a variant's id.
 *
 * Small and subscribable (CLAUDE.md, "A subscribed query stays small"): the
 * home, the caller's listing state rows (a handful), one common-price row and
 * one card. The caller's own rows only, bar that one catalog card; an id that is
 * not theirs, not an id, or absent reads as "does not apply" and "not required".
 * Never a marketplace value.
 */
export const forHome = query({
  args: { homeId: v.optional(v.string()), variantId: v.optional(v.string()) },
  returns: v.object({
    /** The caller is set up for syncing (`listsAnywhereNow`), whatever the home. */
    syncing: v.boolean(),
    /** The listing rule applies to adds into the home: it lists, and the caller syncs. A condition is asked for. */
    applies: v.boolean(),
    /** NEO-844: adds into the home need the caller's common price for the card's variant: it is one of their boxes. */
    commonPriceRequired: v.boolean(),
    /** The caller's common price for the variant, cents; null when none, or when no box and variant were passed. */
    commonPriceCents: v.union(v.number(), v.null()),
    /** The variant holds at least one card; true when no variant is passed. Answered for every caller and home. */
    variantHasCards: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const gate = new ListingGate(ctx, ownerId);
    const variantId = args.variantId === undefined ? null : ctx.db.normalizeId("selectorOptions", args.variantId);
    const variantHasCards =
      args.variantId === undefined ||
      (variantId !== null &&
        (await ctx.db
          .query("cardChecklist")
          .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantId))
          .first()) !== null);
    const syncing = await gate.syncs();
    const none = { syncing, applies: false, commonPriceRequired: false, commonPriceCents: null, variantHasCards };
    const homeId = args.homeId === undefined ? null : ctx.db.normalizeId("collectionContainers", args.homeId);
    if (!homeId) return none;
    const home = await ctx.db.get(homeId);
    if (!home || home.ownerId !== ownerId || home.kind !== "box") return none;
    return {
      syncing,
      applies: syncing && listsOnMarketplaces(home),
      commonPriceRequired: true,
      commonPriceCents: variantId ? await gate.commonPrice(variantId) : null,
      variantHasCards,
    };
  },
});
