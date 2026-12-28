/**
 * NEO-793 — where one card is listed, as the Inventory panel's chips read it.
 *
 * Every site has exactly three states (Jason, 2026-12-11: "Lets add a blue
 * queued styling, however held by NB is exactly what I want to show as grey to
 * indicate to the user that for some reason that card is not or cannot be
 * listed on a platform."):
 *
 *   listed  green  the card is on the site now
 *   queued  blue   NB will send it on the next sync
 *   off     grey   not listed: never listed, held by NB, ended, or unconfirmed
 *
 * Pure: `convex/cardListedOn.ts` reads the rows and hands the facts in. No
 * marketplace id, SKU or listing id goes in or comes out.
 *
 * The one rule every site shares: a pending `listingOutbox` row means queued,
 * unless the card is already live there (a live eBay or MySlabs listing with a
 * pending row is an edit to a listing that is up, so it stays listed) or NB has
 * no copy left to list there (NEO-982: the row then only takes something down,
 * and the card reads off). Only a
 * `live` link counts as listed: an eBay `draft` is what is left after eBay
 * refused the publish, and a MySlabs `pending` is also set for a sold slab.
 * BSC has no per-card record of its own: its listed state is derived, and a
 * pending row on it means queued (see `bscListedOn`).
 */

export type ListedOn = "listed" | "queued" | "off";

export interface ListedOnAll {
  bsc: ListedOn;
  ebay: ListedOn;
  myslabs: ListedOn;
}

/** eBay link statuses (`marketplaceListingLinks.status`). */
export type EbayLinkStatus = "draft" | "live" | "ended";

/** MySlabs link statuses (`myslabsListingLinks.status`). */
export type MyslabsLinkStatus = "posting" | "live" | "pending" | "ended" | "sold";

/**
 * eBay: a `live` link is listed; else a pending outbox row with a copy to list
 * is queued; else off. `copyToList` (NEO-982): the card has a copy eBay's fold
 * makes a listing of (`cardListedOn`), priced and photographed or not.
 * A `draft` link alone is off: the drain clears the outbox row and stores a
 * `rejected` problem when eBay refuses the publish, which leaves the draft
 * behind, so a draft is queued only through its pending row.
 */
export function ebayListedOn(input: {
  linkStatuses: readonly EbayLinkStatus[];
  outboxPending: boolean;
  copyToList: boolean;
}): ListedOn {
  if (input.linkStatuses.includes("live")) return "listed";
  return input.outboxPending && input.copyToList ? "queued" : "off";
}

/**
 * MySlabs: only a `live` slab is listed (`pending` is also set for a sold
 * slab, so it does not count). Else a pending outbox row with a copy to list
 * (`copyToList`, as eBay's) is queued. Else off: that covers `pending`,
 * `ended`, `sold`, and a `posting` link with no slab (the
 * lost-create hold, `mayBeListed`: the drain does not post it again).
 */
export function myslabsListedOn(input: {
  linkStatuses: readonly MyslabsLinkStatus[];
  outboxPending: boolean;
  copyToList: boolean;
}): ListedOn {
  if (input.linkStatuses.includes("live")) return "listed";
  return input.outboxPending && input.copyToList ? "queued" : "off";
}

/**
 * A stored problem as the rule reads it (`marketplaceListingSyncs.problems`).
 * Stored problems never name a condition, so the rule counts them.
 */
export interface BscStoredProblem {
  cardId?: string;
  /** The BSC slot ref the problem is about (server-side only; compared, never returned). */
  platformCardId?: string;
  /** `listingProblemReasonValidator`. */
  reason: string;
  /** A `rejected` problem the photo refresh left when it gave up (the stock stayed listed). */
  photoRefreshGaveUp?: boolean;
  /** A `rejected` problem the drain stored for a `duplicate_sheet_row` (BSC shows the card twice in one condition). */
  duplicateSheetRow?: boolean;
}

/** The slice of the set's BSC sync record (`marketplaceListingSyncs`) the rule reads. */
export interface BscSyncFacts {
  lastSuccessAt: number | undefined;
  /**
   * The record's `status`: `error` is what `finishVariant` writes when the
   * latest run ended in a failure; a clean finish writes `idle` and a claimed
   * run `running`.
   */
  status: "idle" | "running" | "error";
  /** The record's stored problems. */
  problems: ReadonlyArray<BscStoredProblem>;
  /** The true count; the stored list is capped. */
  problemsTotal: number | undefined;
}

/**
 * What a stored BSC problem did to the card, from what the drain did with it
 * (`bscSheetPlan.ts`, `listingDrain.ts` `toStoredProblem`):
 *   card       nothing is pushed for the card at all:
 *                noLink      no BSC id (never pushed)
 *                sharedLink  the id is held by two cards, the whole ref is blocked
 *   condition  one condition (BSC row) is not pushed, the card's others are:
 *                notOnSheet  `not_on_bsc_sheet` / `condition_not_read`
 *                noPrice, priceTooHigh   the price guard on that row
 *                rejected    BSC's read-back disagreed with a push for this
 *                            card (it names the card id), or a
 *                            `duplicate_sheet_row` (stored with only the BSC
 *                            slot ref, no card id)
 *   none       the stock stayed listed, or the copy never counted:
 *                noCondition, graded   fold-level: that copy is dropped before
 *                            the plan, the card's other copies still push (the
 *                            query drops them from the pushable count itself)
 *                rejected with `photoRefreshGaveUp`   the photo refresh gave
 *                            up; the stock was already pushed
 *                rejected with no card id (and not a duplicate sheet row)   the
 *                            read-back of a ZERO put: it carries only the BSC
 *                            slot ref and is always for a condition NB does not
 *                            hold, so it never blocks a pushable one
 *                every other reason   BSC never writes it
 */
function bscProblemEffect(p: BscStoredProblem): "card" | "condition" | "none" {
  switch (p.reason) {
    case "noLink":
    case "sharedLink":
      return "card";
    case "notOnSheet":
    case "noPrice":
    case "priceTooHigh":
      return "condition";
    case "rejected":
      if (p.photoRefreshGaveUp === true) return "none";
      if (p.cardId === undefined && p.duplicateSheetRow !== true) return "none";
      return "condition";
    default:
      return "none";
  }
}

/**
 * BSC keeps no per-card record, so the state is derived. The card is off
 * unless the owner's BSC sign-in is syncing (`syncing`: the account's state row
 * passes `listingOutbox.pushesCounts`, the drain's own gate: a run earlier on
 * the account leaves a sync record behind, so a record alone proves nothing),
 * it carries a BSC link and NB holds at least one copy BSC would
 * actually push (`pushableConditions`: the distinct BSC conditions of its
 * non-graded, conditioned copies in LISTED boxes, the drain's own fold; a
 * graded or condition-less copy is never pushed). Past that:
 *   - a stored problem matches the card when it names its card id or its own
 *     BSC slot ref (`duplicate_sheet_row` is stored with the ref and no card
 *     id). A card-level problem, or per-condition problems that cover every
 *     pushable condition, make it off, pending row or not. A card is BSC-listed
 *     when ANY of its conditions was pushed, so a problem on one condition does
 *     not blank the others (see `bscProblemEffect`);
 *   - a stored list shorter than `problemsTotal` (the card could be among the
 *     ones cut off, so it cannot be confirmed) is off;
 *   - else a pending outbox row means queued ("waiting for the next sync"),
 *     whether or not the set has a sync record or a `lastSuccessAt` yet;
 *   - else, with no pending row, it is listed only when the set's record has a
 *     `lastSuccessAt` and its latest run did not end in an error (a run that
 *     errors before any push clears its rows, `finish(..., true)`: variant gone,
 *     no scope, no era), and off otherwise.
 */
export function bscListedOn(input: {
  cardId: string;
  /** The card's own BSC slot ref; undefined when it has none. */
  bscRef: string | undefined;
  hasBscLink: boolean;
  /** The owner's BSC state row passes `pushesCounts` (one setting per account, not per box). */
  syncing: boolean;
  pushableConditions: number;
  outboxPending: boolean;
  sync: BscSyncFacts | null;
}): ListedOn {
  if (!input.syncing) return "off";
  if (!input.hasBscLink) return "off";
  if (!(input.pushableConditions > 0)) return "off";
  const sync = input.sync;
  if (sync !== null) {
    let blockedConditions = 0;
    for (const p of sync.problems) {
      const mine =
        p.cardId === input.cardId || (input.bscRef !== undefined && p.platformCardId === input.bscRef);
      if (!mine) continue;
      const effect = bscProblemEffect(p);
      if (effect === "card") return "off";
      if (effect === "condition") blockedConditions += 1;
    }
    if (blockedConditions >= input.pushableConditions) return "off";
    if (sync.problemsTotal !== undefined && sync.problemsTotal > sync.problems.length) return "off";
  }
  if (input.outboxPending) return "queued";
  if (sync === null || sync.lastSuccessAt === undefined) return "off";
  if (sync.status === "error") return "off";
  return "listed";
}
