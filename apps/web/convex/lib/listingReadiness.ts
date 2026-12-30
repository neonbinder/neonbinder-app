/**
 * NEO-370 — whether a for-sale copy carries what a marketplace listing needs:
 * a price and a condition. Pure and env-free, so the listing drain, the copy
 * writers that refuse an unready add (`convex/listingGate.ts`) and the
 * screens that hold the add back (the inventory checklist, photo intake) all
 * read the same rule.
 *
 *   - **Price, adding to a box (NEO-844).** Jason: "a user should not be able
 *     to put a card in a box without a price, that could mean a blank price
 *     on the card because then it would fall through to the common price."
 *     So a catalog card going into ANY box needs the owner's common price for
 *     its exact variant (`variantCommonPrices`), whether or not the owner
 *     syncs or the box lists, and graded or raw. A price of the copy's own
 *     does NOT stand in (`commonPriceRequired`). Zero is a price.
 *   - **Photo intake (NEO-975).** Jason: "that should be optional IF the user
 *     fills in the price on a specific card." A save from an Add Cards run
 *     says `ownPriceStands`, and then the copy's own price (the tile's, else
 *     the Default Price for Run) is enough on its own; with neither, the common
 *     price is still needed. Every other door leaves it off.
 *   - **Price, the drain's floor.** The copy's own floor (`minPriceCents`),
 *     else the owner's common price (`listingFloorCents`). The drain reads it
 *     and so does the one door that keeps the older rule, a move between boxes
 *     (a card already in inventory).
 *   - **Condition.** A raw copy needs one when the owner syncs and the box
 *     lists (`applies`). A graded copy (a slab) lists another way (NEO-373)
 *     and needs none here: the drain holds it back as `graded`, never as
 *     `noPrice` or `noCondition`.
 *
 * `intakeRunReadiness` adds what only photo intake asks for: a set. A missing
 * common price holds no run back there (NEO-975): each card can carry its own.
 *
 * NB data only: nothing here reads a marketplace value.
 */

/** A copy's selling floor in cents: its own, else the common price; null when neither is set. */
export function listingFloorCents(
  ownPriceCents: number | null | undefined,
  commonPriceCents: number | null | undefined,
): number | null {
  return ownPriceCents ?? commonPriceCents ?? null;
}

/** A raw copy's condition is one the listing can use: any NB condition at all. */
export function hasListingCondition(condition: string | null | undefined): boolean {
  return typeof condition === "string" && condition.length > 0;
}

export interface ListingReadinessInput {
  /** The listing rule applies: the owner syncs AND the copy's home lists on marketplaces. It asks for a condition. */
  applies: boolean;
  /**
   * NEO-844: the copy is a catalog card going into a box, so the owner's common
   * price for its variant is required, whatever `applies` says, graded or not,
   * and the copy's own price is not a substitute. Left off, the older rule
   * stands (own price, else common, only when `applies`).
   */
  commonPriceRequired?: boolean;
  /**
   * NEO-975: photo intake's save only. The copy's own price meets
   * `commonPriceRequired`, so no common price is needed for it. Zero is a price.
   */
  ownPriceStands?: boolean;
  /** A graded copy: never held to a condition here, nor to a price unless `commonPriceRequired`. */
  graded?: boolean;
  /** The condition the copy will carry (its own, else the owner's default). */
  condition: string | null | undefined;
  /** The copy's own floor, cents. Counts when `commonPriceRequired` is off, or `ownPriceStands` is on. */
  ownPriceCents?: number | null;
  /** The owner's common price for the copy's variant, cents. */
  commonPriceCents: number | null | undefined;
}

export interface ListingReadiness {
  /** Nothing is missing (or the gate does not apply). */
  ready: boolean;
  needsPrice: boolean;
  needsCondition: boolean;
}

/** What a copy still needs before it may land in a listed home. */
export function listingReadiness(input: ListingReadinessInput): ListingReadiness {
  const listed = input.applies && input.graded !== true;
  const ownStands = input.ownPriceStands === true && input.ownPriceCents != null;
  const needsPrice = input.commonPriceRequired
    ? !ownStands && input.commonPriceCents == null
    : listed && listingFloorCents(input.ownPriceCents, input.commonPriceCents) === null;
  const needsCondition = listed && !hasListingCondition(input.condition);
  return { ready: !needsPrice && !needsCondition, needsPrice, needsCondition };
}

export interface IntakeRunReadinessInput extends ListingReadinessInput {
  /** The run has a set to match its cards in: the collector's pick, or the open run's variant. */
  hasVariant: boolean;
}

export interface IntakeRunReadiness extends ListingReadiness {
  /** No set yet. Every new run needs one, listed or not (`intakeRuns.createIntakeRun`). */
  needsSet: boolean;
}

/**
 * NEO-452 — what an Add cards run still needs before its photos may go up: a
 * set, which every new run needs wherever it files, and the listing rule's
 * condition. NEO-975: a missing common price holds nothing. `needsPrice` still
 * says it is missing, so the screen can offer it. With no set there is no
 * common price to look up yet, so it never says one is missing: the set comes
 * first, and the price question follows the pick.
 */
export function intakeRunReadiness(input: IntakeRunReadinessInput): IntakeRunReadiness {
  const { needsPrice, needsCondition } = listingReadiness(input);
  const needsSet = !input.hasVariant;
  return {
    ready: !needsSet && !needsCondition,
    needsSet,
    needsPrice: needsPrice && input.hasVariant,
    needsCondition,
  };
}
