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
 * pending row is an edit to a listing that is up, so it stays listed). BSC has
 * no per-card record of its own: its listed state is derived, and a pending row
 * on it means queued (see `bscListedOn`).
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
 * eBay: any `live` link is listed; else a `draft` (made, not yet published) or
 * a pending outbox row is queued; else off.
 */
export function ebayListedOn(input: {
  linkStatuses: readonly EbayLinkStatus[];
  outboxPending: boolean;
}): ListedOn {
  if (input.linkStatuses.includes("live")) return "listed";
  if (input.linkStatuses.includes("draft")) return "queued";
  return input.outboxPending ? "queued" : "off";
}

/**
 * MySlabs: a `live` slab, or a `pending` one (a sale awaiting payment; the slab
 * is still up), is listed. Else a pending outbox row is queued. Else off: that
 * covers `ended`, `sold`, and a `posting` link with no slab (the lost-create
 * hold, `mayBeListed`: the drain does not post it again).
 */
export function myslabsListedOn(input: {
  linkStatuses: readonly MyslabsLinkStatus[];
  outboxPending: boolean;
}): ListedOn {
  if (input.linkStatuses.some((s) => s === "live" || s === "pending")) return "listed";
  return input.outboxPending ? "queued" : "off";
}

/** The slice of the set's BSC sync record (`marketplaceListingSyncs`) the rule reads. */
export interface BscSyncFacts {
  lastSuccessAt: number | undefined;
  /** The record's stored problems, each naming at most a card. */
  problems: ReadonlyArray<{ cardId?: string }>;
  /** The true count; the stored list is capped. */
  problemsTotal: number | undefined;
}

/**
 * BSC keeps no per-card record, so the state is derived. Every one of these
 * must hold for the card to be anything but off:
 *   - the card carries a BSC link,
 *   - NB holds a for-sale count above 0 in LISTED boxes,
 *   - the card's set has a BSC sync record with a `lastSuccessAt`,
 *   - the card is not named in that record's `problems`; and when the stored
 *     list is shorter than `problemsTotal` the card could be among the ones
 *     cut off, so it cannot be confirmed.
 * Then a pending outbox row means queued (the last push has not been confirmed
 * for this change), and no row means listed.
 */
export function bscListedOn(input: {
  cardId: string;
  hasBscLink: boolean;
  forSaleCount: number;
  outboxPending: boolean;
  sync: BscSyncFacts | null;
}): ListedOn {
  if (!input.hasBscLink) return "off";
  if (!(input.forSaleCount > 0)) return "off";
  const sync = input.sync;
  if (sync === null || sync.lastSuccessAt === undefined) return "off";
  if (sync.problems.some((p) => p.cardId === input.cardId)) return "off";
  if (sync.problemsTotal !== undefined && sync.problemsTotal > sync.problems.length) return "off";
  return input.outboxPending ? "queued" : "listed";
}
