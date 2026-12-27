import type {
  ListingPlatform,
  ListingProblemReason,
  Sale,
  SaleItem,
  SalePlatform,
  SellerAccountStall,
  StuckListing,
  SyncProblem,
  SyncStep,
  SyncStepStatus,
} from "../../data/types";
import {
  BSC_NAME,
  EBAY_NAME,
  EBAY_NO_SHIPPING_SERVICE_REFUSAL,
  EBAY_NO_SHIPPING_SERVICE_REFUSAL_READ_ONLY,
  MYSLABS_NAME,
  PLATFORM_NAME,
} from "@/lib/marketplace/listing-copy";
import { SPLIT_STACKED_LINE, stackedCopiesOf } from "@/lib/collection/sync-report";

/**
 * NEO-831 — where a stored sale happened, as a venue name: a listing platform's
 * own name, or "In person" (a buyer at the seller's table).
 */
export const SALE_VENUE_NAME: Record<SalePlatform, string> = { ...PLATFORM_NAME, inPerson: "In person" };

/**
 * NEO-831 — how an in-person buyer said they paid, as the seller reads it.
 * The first four are the names the buyer's sale page shows on its payment
 * links; cash is the "Paid cash" button.
 */
export const IN_PERSON_METHOD_NAME: Record<NonNullable<Sale["inPerson"]>["method"], string> = {
  paypal_ff: "PayPal (F&F)",
  paypal_gs: "PayPal (G&S)",
  venmo: "Venmo",
  cashapp: "Cash App",
  cash: "Paid cash",
};

/**
 * NEO-831 — the method pill of a WAITING in-person sale: the buyer's word, not a
 * fact ("Buyer says Venmo"). Once the seller confirms, the pill is the plain
 * `IN_PERSON_METHOD_NAME`.
 */
export const IN_PERSON_CLAIMED_METHOD_NAME: Record<NonNullable<Sale["inPerson"]>["method"], string> = {
  paypal_ff: "Buyer says PayPal (F&F)",
  paypal_gs: "Buyer says PayPal (G&S)",
  venmo: "Buyer says Venmo",
  cashapp: "Buyer says Cash App",
  cash: "Buyer says cash",
};

/** NEO-831 — a waiting in-person sale's row line: how many of its copies are already sold elsewhere. */
export function inPersonGoneLine(gone: number, copies: number): string {
  return `${gone} of ${copies} already sold`;
}

/** NEO-831 — the same, in the Confirm dialog's description. */
export function inPersonGoneSentence(gone: number, copies: number): string {
  return `${gone} of ${copies} cards in this order are already sold.`;
}

/**
 * NEO-500 — the Sales tab's one-order link (`?tab=sales&sorder=<sale id>`):
 * the tab brings that order into view and marks it. Not `sale`, which the
 * page retired (it redirects to the Inventory list).
 */
export const SALE_PARAM = "sorder";

export {
  BSC_NAME,
  CONSENT_LINE,
  CREDENTIALS_PATH,
  EBAY_NAME,
  EBAY_PATH,
  EBAY_SETUP_LINE,
  PAUSED_LINE,
  PLATFORM_NAME,
  PLATFORM_PROFILE_PATH,
  REAUTH_LINE,
  SELLER_CONFLICT_LINE,
  pausedLine,
  reauthLine,
  sellerConflictLine,
} from "@/lib/marketplace/listing-copy";

/**
 * NEO-370 — the words the Sync button, the Sync status tab and the Sales tab
 * say. One place, so a reason reads the same everywhere and a new one is a
 * type error here. NB voice: short, plain, a little rad; never an internal
 * word ("outbox", "lease", "drain", "SKU"). The ones the Profile says too
 * live in `lib/marketplace/listing-copy`. NEO-415: every sentence that names
 * a marketplace takes the platform it is about (BuySportsCards or eBay).
 */

/** BSC's seller orders page. BSC has no link to one order: the number is what to search. */
export const BSC_ORDERS_URL = "https://www.buysportscards.com/sellers/orders";

/** BSC has no per-order link, so every BSC order links to its order-detail page; the note on the Sales tab says to search the order number there. */
export const BSC_ORDER_DETAIL_URL = "https://www.buysportscards.com/sellers/orders/order-detail";

/** eBay's Seller Hub orders list, real and sandbox. */
export const EBAY_ORDERS_URL = "https://www.ebay.com/sh/ord";
export const EBAY_SANDBOX_ORDERS_URL = "https://www.sandbox.ebay.com/sh/ord";

/** MySlabs' site: where "Open MySlabs orders" goes (MySlabs has no seller orders page NB knows of). */
export const MYSLABS_ORDERS_URL = "https://myslabs.com";

/** One slab on MySlabs, by the slab's own id (a MySlabs sale's number). */
export function myslabsSlabUrl(slabId: string): string {
  return `https://myslabs.com/slab/view/${encodeURIComponent(slabId)}/`;
}

/**
 * One eBay order in Seller Hub. UNVERIFIED (NEO-415 plan): the path is what
 * Seller Hub's own order rows link to today, not a documented API; if eBay
 * moves it, the order number on the card is still there to search.
 */
export function ebayOrderUrl(orderNo: string, sandbox = false): string {
  const host = sandbox ? "https://www.sandbox.ebay.com" : "https://www.ebay.com";
  return `${host}/sh/ord/details?orderid=${encodeURIComponent(orderNo)}`;
}

/** Each platform's seller orders list. */
export function ordersUrl(platform: ListingPlatform, sandbox = false): string {
  switch (platform) {
    case "bsc":
      return BSC_ORDERS_URL;
    case "ebay":
      return sandbox ? EBAY_SANDBOX_ORDERS_URL : EBAY_ORDERS_URL;
    case "myslabs":
      return MYSLABS_ORDERS_URL;
  }
}

/** Where a platform's connection and settings live, said as the path a collector clicks: "Profile → Credentials → eBay". */
export function credentialsWords(platform: ListingPlatform): string {
  return `Profile → Credentials → ${PLATFORM_NAME[platform]}`;
}

/**
 * How a too-long title is said (NEO-535): NB's own limit for the listing,
 * never pinned on the marketplace. eBay's cap is 80 and MySlabs' 150; no
 * other platform's sentence names a number.
 */
function titleCapWords(platform: ListingPlatform): string {
  switch (platform) {
    case "bsc":
      return "too long to list";
    case "ebay":
      return "over the 80-character limit for listings";
    case "myslabs":
      return "over the 150-character limit for listings";
  }
}

/** NEO-749 — the price ceiling's sentence. NEO-809: no platform names a cap now; only an old record shows it. */
function priceTooHighWords(name: string): string {
  return `Priced over the most ${name} takes.`;
}

/** Why a card didn't list on a platform, in a collector's words. */
export function problemCopy(platform: ListingPlatform): Record<ListingProblemReason, string> {
  const name = PLATFORM_NAME[platform];
  return {
    noLink: `${name} has no match for this card yet, so there's nowhere to list it.`,
    sharedLink: `Its ${name} link points at another card too. We won't guess which one is yours.`,
    numberMismatch: `${name} numbers this card differently. We held it back so the wrong card can't list.`,
    noPrice: "No price yet. Set a common price above, or a minimum price on the card.",
    priceTooHigh: priceTooHighWords(name),
    noCondition: "A copy has no condition. Pick one on the card.",
    graded: "Graded cards don't list here yet. Raw copies only for now.",
    notOnSheet: `${name} doesn't show this card for this set, so it can't list there.`,
    rejected: `${name} turned this one down.`,
    missingAspect: `${name} wants a card detail we don't have yet, so it's held back.`,
    // NEO-569: only the crew sets a card's league; the collector reports it.
    // Said where the Report action is: the dashboard's Sync status. On the
    // dashboard itself `problemSentence(..., "dashboard")` says it shorter.
    noLeague: `${name} listings need a league, and this card doesn't have one yet. Report it from Sync status on your dashboard and our crew sets it.`,
    noPhoto: `${name} listings need a photo. Add one to a copy of this card and it goes up.`,
    setupIncomplete: `Finish your ${name} setup in ${credentialsWords(platform)} and this one goes up.`,
    // NEO-535: NB's own hold, never said as the platform turning it down. Only
    // the crew can shorten a title (NEO-536 makes it reportable), so it says
    // whose fix it is, like the other crew reasons, and never sends the
    // collector to a set builder they can't open.
    titleTooLong: `Its title is ${titleCapWords(platform)}, and we won't chop it. Once we shorten it on our end, it goes up on the next sync.`,
    // NEO-978: NB's own hold on a signed card with no type; the crew's fix, like the title.
    noAutographType: "We don't know yet if this is an on-card auto or a sticker auto, so it's held back. Once we set it on our end, it goes up on the next sync.",
    // NEO-979: NB's own hold on a copy that would list under another copy's title.
    sharedTitle: "Another copy of this card already lists under this title. Add a few words to this copy and it goes up.",
    // NEO-749: NB's own hold on a graded copy whose grading company the platform doesn't take.
    graderNotTaken: `${name} doesn't take this grading company, so this graded copy is held back.`,
    // NEO-774: NB's own hold when a MySlabs create went unanswered; the fix is the collector's, on the card's panel.
    mayBeListed: `We may have already listed this card on ${name}, but never heard back. Check your ${name} listings before you list it again.`,
  };
}

/** The BSC sentences (NEO-370's set), kept by name for the screens and tests that say BSC's. */
export const PROBLEM_COPY: Record<ListingProblemReason, string> = problemCopy("bsc");

/**
 * The admin's read-only Sync status says the reasons that address the
 * collector ("yours", "Set a common price above") as plain description: the
 * admin is not that collector and has nothing above to press.
 */
export function problemCopyReadOnly(platform: ListingPlatform): Record<ListingProblemReason, string> {
  const name = PLATFORM_NAME[platform];
  return {
    ...problemCopy(platform),
    sharedLink: `Its ${name} link points at another card too, so it's held back rather than guessed.`,
    noPrice: "No price yet: no common price on the set and no minimum price on the card.",
    noCondition: "A copy has no condition.",
    noPhoto: `No photo on a copy of this card yet, and ${name} listings need one.`,
    // The admin is the one who can fix it: say where.
    noLeague: `No league on this card yet, and ${name} listings need one. Pick it in the card's panel.`,
    setupIncomplete: `The collector's ${name} setup isn't finished.`,
    titleTooLong: `Its title is ${titleCapWords(platform)}, so it's held back until it's shortened in the set builder.`,
    noAutographType: "No autograph type on this card yet, so it's held back. Pick on card or sticker in the card's panel.",
    mayBeListed: `We may have already listed this card on ${name}, but never heard back, so it's held back.`,
    sharedTitle: "Another copy of this card already lists under this title, so this one is held back.",
  };
}
export const PROBLEM_COPY_READ_ONLY: Record<ListingProblemReason, string> = problemCopyReadOnly("bsc");

/**
 * The full sentence for one problem: for `rejected`, the server's `detail`
 * after "Reason:" (one join for Sync status, the dashboard, the admin's view
 * and a request's thread; the admin's read-only view says eBay's 25007
 * sentence about the collector): NB's own sentence for a refusal NB has seen the platform return (eBay 25007
 * on publish), else the platform's own sanitised one-line reason (MySlabs and
 * eBay, NEO-762), else NB's step sentence (`EBAY_CARD_REJECTED`,
 * `MYSLABS_CARD_REJECTED`; BSC's `rejectedPushDetail` gives no reason); for `missingAspect` the detail it wants, when the server names
 * it ("Team").
 *
 * `surface` is where the sentence shows. Only the dashboard's Sync status
 * offers "Report to our crew" (NEO-536), so a reason only the crew fixes
 * (NEO-569 `noLeague`) says "Report it" there and, everywhere else (the
 * Inventory Sync status tab, the default), where to go to report it.
 */
export function problemSentence(
  problem: Pick<SyncProblem, "reason" | "detail">,
  readOnly = false,
  platform: ListingPlatform = "bsc",
  surface: "inventory" | "dashboard" = "inventory",
): string {
  const detail = problem.detail?.trim();
  // NEO-979: two copies of a 1/1 (or numbered card) on one line. The admin has no line to split.
  const stacked = problem.reason === "sharedTitle" ? stackedCopiesOf(detail) : undefined;
  if (stacked) {
    return readOnly
      ? `This line holds more than one copy of ${stacked}, so the extra copies are held back.`
      : `This line holds more than one copy of ${stacked}. ${SPLIT_STACKED_LINE}`;
  }
  if (problem.reason === "noLeague" && !readOnly && surface === "dashboard") {
    return `${PLATFORM_NAME[platform]} listings need a league, and this card doesn't have one yet. Report it and our crew sets it.`;
  }
  if (problem.reason === "missingAspect" && detail) {
    return `${PLATFORM_NAME[platform]} wants this card's ${detail}, and we don't have it yet, so it's held back.`;
  }
  const base = (readOnly ? problemCopyReadOnly(platform) : problemCopy(platform))[problem.reason];
  if (problem.reason === "rejected" && detail) {
    // NEO-762: the admin's read-only view says NB's 25007 sentence about the collector, not to them.
    const said = readOnly && detail === EBAY_NO_SHIPPING_SERVICE_REFUSAL ? EBAY_NO_SHIPPING_SERVICE_REFUSAL_READ_ONLY : detail;
    return `${base} Reason: ${/[.!?]$/.test(said) ? said : `${said}.`}`;
  }
  return base;
}

/** Why a card was held back, as the dashboard says it (the Sync status tab's words, minus its "above"). */
export function heldBackReason(
  problem: Pick<SyncProblem, "reason" | "detail">,
  platform: ListingPlatform,
): string {
  if (problem.reason === "noPrice") return "No price yet. Set one on the card, or a common price for the set.";
  return problemSentence(problem, false, platform, "dashboard");
}

/**
 * NEO-762 — the words on the link to Profile → Credentials → eBay, drawn once
 * per set whose held-back cards need it (`fixIsInEbaySettings`). The set it is
 * for follows, unseen, so a page with several of them names each one.
 */
export const EBAY_SETTINGS_LINK = "Open eBay settings";

/**
 * NEO-762 — a held-back card whose fix is in the collector's eBay setup, not on
 * the card: eBay's 25007 refusal (the detail is NB's own sentence for it, the
 * same equality `problemSentence` uses for the read-only swap) or an eBay setup
 * that is not finished (`setupIncomplete`).
 */
export function fixIsInEbaySettings(problem: Pick<SyncProblem, "reason" | "detail">): boolean {
  if (problem.reason === "setupIncomplete") return true;
  return problem.reason === "rejected" && problem.detail?.trim() === EBAY_NO_SHIPPING_SERVICE_REFUSAL;
}

/**
 * NEO-464 — the card panel's one line for a card a sync held back, when the
 * dashboard's Sync status opened it: why, and that the fix is right here. A
 * price, a photo or a title add-on (NEO-979) is fixed on the copy below (the panel opens its Edit form
 * there); a missing league (NEO-569) is the crew's to set, so the line says
 * to report it: "Report it" when the panel offers the dashboard's Report
 * under it (`canReport`, a crew to report to), else where Report is. Every
 * other reason says what it says on Sync status.
 */
export function heldBackNotice(
  reason: ListingProblemReason,
  platform: ListingPlatform,
  canReport = true,
  detail?: string,
): string {
  const name = PLATFORM_NAME[platform];
  const stacked = reason === "sharedTitle" ? stackedCopiesOf(detail) : undefined;
  if (stacked) return `Held back from ${name}: this line holds more than one copy of ${stacked}. ${SPLIT_STACKED_LINE}`;
  if (reason === "noPrice") return `Held back from ${name}: no price yet. Set one on your copy below and it goes up next sync.`;
  if (reason === "noPhoto") {
    return `Held back from ${name}: listings there need a photo. Add one to your copy below and it goes up next sync.`;
  }
  if (reason === "sharedTitle") {
    return `Held back from ${name}: another copy of this card already lists under this title. Add a few words to your copy below and it goes up next sync.`;
  }
  if (reason === "noLeague") {
    const report = canReport ? "Report it" : "Report it from Sync status on your dashboard";
    return `Held back from ${name}: listings there need a league, and this card doesn't have one yet. ${report} and our crew sets it.`;
  }
  // NEO-774: said on the card's panel, where "Not on MySlabs? List it" sits right under it.
  if (reason === "mayBeListed") {
    return `Held back from ${name}: we may have already listed this card there, but never heard back. Check your ${name} listings first.`;
  }
  return problemSentence({ reason }, false, platform);
}

/**
 * NEO-774 (Jason, 2026-12-09) — the button on a card MySlabs may already have
 * (`mayBeListed`): the collector checked MySlabs, the card isn't there, so NB
 * may list it. And what the card's panel says once that was pressed: the card
 * is queued, and the listing goes up on the collector's next Sync.
 */
export const RELEASE_MYSLABS_HOLD = `Not on ${MYSLABS_NAME}? List it`;
export const RELEASING_MYSLABS_HOLD = "Queuing it…";
export const RELEASED_MYSLABS_HOLD = `Queued for ${MYSLABS_NAME}. It goes up on your next sync.`;
/** The release didn't reach NB (the server's own refusals say their reason). */
export const RELEASE_MYSLABS_FAILED = "That didn't go through. Give it another shot.";

// NEO-982 — a marketplace refused a take-down (or, on eBay, a lower quantity),
// so a card can still sell there. Said on the dashboard and on the card's panel.

type StuckFacts = Pick<StuckListing, "platform" | "kind" | "cardId" | "wanted">;

/**
 * How many a listing offering too many should be at; null when the listing is
 * one that should be down. NB holds none of a card that's gone, so that one is
 * always to be taken down. eBay's own count is never said: NB only knows what it
 * last sent, which a sale since has changed.
 */
function overCount(item: Pick<StuckFacts, "kind" | "cardId" | "wanted">): { wanted: number } | null {
  return item.kind === "over" && item.cardId !== null && item.wanted !== undefined ? { wanted: item.wanted } : null;
}

/**
 * The sentence about a stuck listing, split around the card's title so the
 * dashboard can make the title a link. A card that's gone from NB has no
 * title to name: the whole sentence is `before`, and `title` is null.
 */
export function stuckSentence(
  item: StuckFacts & Pick<StuckListing, "title">,
): { before: string; title: string | null; after: string } {
  const name = PLATFORM_NAME[item.platform];
  if (item.cardId === null) {
    return { before: `Still up on ${name}: a card that's no longer in NeonBinder.`, title: null, after: "" };
  }
  const title = stuckTitle(item);
  const over = overCount(item);
  if (over) {
    return {
      before: `Too many on ${name}: `,
      title,
      after: `. NeonBinder has ${over.wanted} to sell there, and we couldn't lower the listing, so it could oversell.`,
    };
  }
  return { before: `Still up on ${name}: `, title, after: ". We couldn't take it down, so it can still sell there." };
}

/** What a stuck listing's card is called when it has no title of its own. */
export function stuckTitle(item: Pick<StuckListing, "title">): string {
  return item.title ?? "one of your cards";
}

/** What to do about it. A card that's gone has no copies below to put right. */
export function stuckInstruction(item: StuckFacts): string {
  const name = PLATFORM_NAME[item.platform];
  const over = overCount(item);
  if (over) {
    return `Change the quantity to ${over.wanted} on ${name}, then tell us here. If ${name}'s count is right, fix your copies below and Sync.`;
  }
  switch (item.platform) {
    case "ebay":
      return `End the listing on ${name}, then tell us here.`;
    case "myslabs":
      return `Take it down on ${name}, then tell us here.`;
  }
}

/** The marketplace's own reason for refusing. */
export function stuckReasonLine(item: Pick<StuckListing, "platform" | "reason">): string | null {
  return item.reason ? `${PLATFORM_NAME[item.platform]} said: ${item.reason}` : null;
}

/** "Go to" when NB has no id for the listing, so the link is the site's front page. */
export function openStuckListing(item: Pick<StuckListing, "platform" | "urlIsListing">): string {
  return `${item.urlIsListing ? "Open on" : "Go to"} ${PLATFORM_NAME[item.platform]}`;
}

export function fixedStuckListing(item: StuckFacts): string {
  const name = PLATFORM_NAME[item.platform];
  const over = overCount(item);
  return over ? `It's at ${over.wanted} on ${name} now` : `I took it down on ${name}`;
}

/** The done line. A card that's gone has no copies for the next Sync to check. */
export function stuckFixedText(item: StuckFacts): string {
  const name = PLATFORM_NAME[item.platform];
  const over = overCount(item);
  if (over) return `Got it. NeonBinder has ${name} at ${over.wanted}.`;
  const down = `Got it. NeonBinder has it down on ${name}.`;
  return item.cardId === null ? down : `${down} The next Sync double-checks your copies.`;
}

/** Which of several stuck listings of one card on one marketplace this is. */
export function stuckPositionLabel({ n, of }: { n: number; of: number }): string {
  return `Listing ${n} of ${of}`;
}

/** A dashboard link to the card: its visible words, then which card. */
export const STUCK_OPEN_CARD = "Open the card to fix it";

/** A row whose press was refused and that has since left the server's list: nothing more to do. */
export const STUCK_SORTED = "This one's sorted.";

export const STUCK_FIXING = "Marking it fixed…";
/** The press didn't reach NB (the server's own refusals say their reason). */
export const STUCK_FIX_FAILED = "That didn't go through. Give it another shot.";
/** The server answers the oldest twenty; this says the rest are coming. */
export const STUCK_MORE = "There are more stuck listings. Fix these and the rest show up.";

/** The paused and expired lines for the admin's read-only view, about the collector rather than to them. */
export function pausedLineReadOnly(platform: ListingPlatform): string {
  return `${PLATFORM_NAME[platform]} is on a break. Changes wait here and go up when it's back.`;
}
export function reauthLineReadOnly(platform: ListingPlatform): string {
  switch (platform) {
    case "bsc":
      return `The ${BSC_NAME} sign-in ran out, so nothing goes up until the collector signs in again.`;
    case "ebay":
      return `The ${EBAY_NAME} connection ran out, so nothing goes up until the collector connects again.`;
    case "myslabs":
      return `The ${MYSLABS_NAME} key stopped working, so nothing goes up until the collector adds it again.`;
  }
}
export const PAUSED_LINE_READ_ONLY = pausedLineReadOnly("bsc");
export const REAUTH_LINE_READ_ONLY = reauthLineReadOnly("bsc");

/** A platform row NB cannot tie to one of its cards (a problem or a sold line). */
export function unmatchedCard(platform: ListingPlatform = "bsc"): string {
  const name = PLATFORM_NAME[platform];
  return `${/^[aeiou]/i.test(name) ? "An" : "A"} ${name} card we can't match`;
}
export const UNMATCHED_CARD = unmatchedCard("bsc");

/** NEO-520 — what both the Sales tab and the Pick List call an eBay line with no title and no card words. */
export const EBAY_UNTITLED_SALE = "A sale with no title";

/** NEO-590 — the same, for one line inside an opened order: a line is an item of the sale, not a sale. */
export const EBAY_UNTITLED_ITEM = "An item with no title";

/**
 * NEO-520 — a sold line with no NB card and no title to show. On eBay the
 * line may be anything the seller listed outside NeonBinder, so it is never
 * called a card; BuySportsCards lines are always cards and keep their words.
 */
export function unmatchedSale(platform: SalePlatform = "bsc"): string {
  switch (platform) {
    case "bsc":
      return unmatchedCard("bsc");
    case "ebay":
    case "myslabs":
    case "inPerson":
      // NEO-749: NB makes every MySlabs listing itself, like eBay's: a line it can't tie to a card isn't one of its own.
      return EBAY_UNTITLED_SALE;
  }
}

/** Which card a problem is about: "#12 Ken Griffey Jr.", else that NB has no card for it. */
export function problemCardName(
  problem: Pick<SyncProblem, "cardNo" | "cardLabel">,
  platform: ListingPlatform = "bsc",
): string {
  const name = problem.cardLabel?.trim();
  if (problem.cardNo) return name ? `#${problem.cardNo} ${name}` : `#${problem.cardNo}`;
  return name || unmatchedCard(platform);
}

/** "2:14 PM" today, "Oct 30, 2:14 PM" this year, "Oct 30, 2025" before. */
export function whenSynced(at: number, now: number = Date.now()): string {
  const d = new Date(at);
  const today = new Date(now);
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === today.toDateString()) return time;
  if (d.getFullYear() === today.getFullYear()) {
    return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
  }
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** "Nov 1, 2026". */
export function orderDay(at: number): string {
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** Integer cents as dollars: 125 → "$1.25". */
export function dollars(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

/** BSC's order status words. */
const BSC_STATUS: Record<string, string> = {
  SHIPPED: "Shipped",
  READY_TO_SHIP: "Ready to ship",
  CANCELLED: "Cancelled",
  PARTIALLY_REFUNDED_SHIPPED: "Partly refunded, shipped",
  PARTIALLY_REFUNDED_READY_TO_SHIP: "Partly refunded, ready to ship",
};

/**
 * eBay's order words (NEO-415): its fulfillment status (NOT_STARTED,
 * IN_PROGRESS, FULFILLED), its payment status, and a cancellation, whichever
 * the server stored. A word not here reads as itself, tidied.
 */
const EBAY_STATUS: Record<string, string> = {
  NOT_STARTED: "Ready to ship",
  IN_PROGRESS: "Partly shipped",
  FULFILLED: "Shipped",
  PAID: "Paid",
  PENDING: "Payment pending",
  FAILED: "Payment failed",
  FULLY_REFUNDED: "Refunded",
  PARTIALLY_REFUNDED: "Partly refunded",
  PARTIALLY_REFUNDED_FULFILLED: "Partly refunded, shipped",
  CANCELED: "Cancelled",
  CANCELLED: "Cancelled",
};

/** NEO-749: MySlabs' order words are not mapped yet; one reads as itself, tidied. */
const MYSLABS_STATUS: Record<string, string> = {};

const STATUS_WORDS: Record<SalePlatform, Record<string, string>> = {
  bsc: BSC_STATUS,
  ebay: EBAY_STATUS,
  myslabs: MYSLABS_STATUS,
  // NEO-831: a buyer's tap waits for the seller; the seller's confirm makes it paid.
  inPerson: { PENDING: "Waiting for you", PAID: "Paid" },
};

/**
 * The platform's order status word as a collector reads it ("READY_TO_SHIP"
 * → "Ready to ship"). Display only: nothing decides anything on it. A word
 * NB has not seen reads as itself, tidied.
 */
export function orderStatus(status: string, platform: SalePlatform = "bsc"): string {
  const known = STATUS_WORDS[platform];
  const key = status.trim().toUpperCase();
  if (known[key]) return known[key];
  const words = status.replace(/_/g, " ").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : "Unknown";
}

/** eBay sale lines carry NB's condition bucket; say it the way eBay's listing does. */
const EBAY_CONDITION: Record<string, string> = {
  NM: "Near Mint or better",
  EX: "Excellent",
  VG: "Very Good",
  PR: "Poor",
};

/** A sold line's condition, tidied for reading: "near_mint" → "Near mint", eBay's "NM" → "Near Mint or better". */
export function saleCondition(condition: string, platform: SalePlatform = "bsc"): string {
  if (platform === "ebay" && EBAY_CONDITION[condition.trim().toUpperCase()]) {
    return EBAY_CONDITION[condition.trim().toUpperCase()];
  }
  const words = condition.replace(/_/g, " ").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : "";
}

/** What went wrong with one sold line, or null when it came out of the boxes cleanly. */
export function saleItemProblem(
  item: Pick<SaleItem, "problem" | "quantity" | "shortBy">,
  platform: SalePlatform = "bsc",
): string | null {
  const name = SALE_VENUE_NAME[platform];
  switch (item.problem) {
    case undefined:
      return null;
    case "unmatched":
      // NEO-520: an eBay line NB can't tie to a card is one NB didn't list (it may not be a card at all).
      switch (platform) {
        case "bsc":
          return "We couldn't match this to a card in NeonBinder, so your boxes weren't touched. Pull it by hand.";
        case "ebay":
        case "myslabs":
        case "inPerson":
          return "NeonBinder didn't list this one. Boxes untouched. Pull it by hand.";
      }
    case "linkMismatch":
      return `This sale points at a card whose ${name} link doesn't line up. We left your boxes alone; give it a look.`;
    case "oversold": {
      const short = item.shortBy ?? 0;
      // NEO-831: the last copy went to someone else between the buyer's tap and the confirm.
      if (platform === "inPerson") return `${short} already gone when you confirmed.`;
      const had = Math.max(0, item.quantity - short);
      return `Sold ${item.quantity} on ${name} but only ${had} in your boxes. We took ${had === 1 ? "that one" : had === 0 ? "none" : `those ${had}`}; ${short} more ${short === 1 ? "needs" : "need"} a look.`;
    }
  }
}

/** NEO-831 — what the Sales line says after the seller confirms a waiting in-person sale. */
export function inPersonConfirmWords(
  orderNo: string,
  r: { result: "confirmed" | "already_paid" | "gone" | "changed"; lowered: number; shortBy: number; unmatched: number },
): string {
  switch (r.result) {
    case "changed":
      return `Order ${orderNo} changed. Check it again.`;
    case "gone":
      return `Order ${orderNo} isn't waiting any more. It may have lapsed.`;
    case "already_paid":
      return `Order ${orderNo} was already confirmed.`;
    case "confirmed": {
      const came = `${r.lowered} ${r.lowered === 1 ? "card" : "cards"} came off your boxes`;
      const gone = r.shortBy > 0 ? ` ${r.shortBy} already gone.` : "";
      return `Order ${orderNo} confirmed. ${came}.${gone}`;
    }
  }
}

/** NEO-831 — what the Sales line says after the seller drops a waiting in-person sale ("Not paid"). */
export function inPersonCancelWords(orderNo: string, r: { result: "cancelled" | "already_paid" | "gone" }): string {
  switch (r.result) {
    case "cancelled":
      return `Order ${orderNo} dropped. Nothing came off your boxes.`;
    case "already_paid":
      return `Order ${orderNo} was already confirmed, so it stays.`;
    case "gone":
      return `Order ${orderNo} isn't waiting any more. It may have lapsed.`;
  }
}

type StepWords = Pick<SyncStep, "kind" | "condition" | "conditions">;

/**
 * The NB conditions one step covers, said as a list: "Near Mint", "Mint and
 * Near Mint", "Mint, Near Mint and Excellent". None named: the step covers
 * the conditions NB lists nothing under.
 */
function conditionWords(step: StepWords): string {
  const named = step.conditions?.length ? step.conditions : step.condition ? [step.condition] : [];
  if (named.length === 0) return "the other conditions";
  if (named.length === 1) return named[0];
  return `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}`;
}

/**
 * NEO-415 — a sync step in the collector's words, from its kind and NB's own
 * condition names (never a marketplace value): "Compare with your boxes",
 * "Read Near Mint", "Send changes to BuySportsCards", "Double-check Near
 * Mint"; eBay's "Upload photos" through "Take down sold-out cards".
 */
function stepLabel(step: StepWords, platform: ListingPlatform): string {
  const condition = conditionWords(step);
  switch (step.kind) {
    case "check":
      return "Compare with your boxes";
    case "read":
      return `Read ${condition}`;
    case "send":
      return `Send changes to ${PLATFORM_NAME[platform]}`;
    case "confirm":
      return `Double-check ${condition}`;
    case "photos":
      return "Upload photos";
    case "items":
      return "List the cards";
    case "offers":
      return "Set prices";
    case "publish":
      return "Go live";
    case "withdraw":
      return "Take down sold-out cards";
  }
}

/**
 * Every step's label, in run order, each one unique within the run (a list
 * item's name must tell it apart from its neighbours): a repeat, which a
 * well-formed plan never has, gets its count, "Read Good (2)".
 */
export function stepLabels(steps: ReadonlyArray<StepWords>, platform: ListingPlatform): string[] {
  const seen = new Map<string, number>();
  return steps.map((step) => {
    const label = stepLabel(step, platform);
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    return n === 1 ? label : `${label} (${n})`;
  });
}

/**
 * NEO-483 — Running now, while no sync can start because BuySportsCards hasn't
 * named the collector's seller account yet (NB keeps asking in the
 * background, and the first sync starts when it answers). The live line under
 * it, "Waiting on BuySportsCards…", is `WaitingOnMarketplace`'s.
 */
export function awaitingSellerLine(platform: ListingPlatform, readOnly = false): string {
  const name = PLATFORM_NAME[platform];
  return readOnly
    ? `${name} hasn't said which seller account this collector lists from yet. Syncing starts on its own once it answers.`
    : `${name} is slow to confirm your seller account. Hang tight: nothing's lost, and your first sync kicks off on its own the moment it answers.`;
}

/**
 * NEO-483 — Running now, once NB has stopped asking BuySportsCards for the
 * seller account without getting one (`sellerAccountStalled`). Nothing asks
 * again until the collector's next Sync, which sits on each checklist's header
 * (Checklists tab; this screen never writes), so the collector lines say where
 * it is, and no live counter sits under them.
 */
export function sellerAccountStalledLine(
  platform: ListingPlatform,
  stall: SellerAccountStall,
  readOnly = false,
): string {
  const name = PLATFORM_NAME[platform];
  if (stall === "noSellerProfile") {
    return readOnly
      ? `${name} says this collector's account isn't set up to sell yet. It tries again on their next Sync.`
      : `${name} says this account isn't set up to sell yet. Finish seller setup on ${name}, then hit Sync on any checklist.`;
  }
  return readOnly
    ? `${name} never confirmed this collector's seller account. It tries again on their next Sync.`
    : `${name} still hasn't confirmed your seller account. Nothing's lost. Hit Sync on any checklist to give it another go.`;
}

/** A set row's last run folds its compare and every read into this one line (the run going now keeps each). */
export const GATHERING_DATA = "Gathering data";

/** The line after it when a clean run read everything and had nothing to send (a finished row only). */
export const NOTHING_NEW_TO_SEND = "Nothing new to send";

/** A step's state, as its list item says it. */
export const STEP_STATE_WORD: Record<SyncStepStatus, string> = {
  waiting: "waiting",
  working: "working",
  done: "done",
  failed: "failed",
};

/** A step's accessible name: "Read Near Mint, done". */
export function stepName(label: string, status: SyncStepStatus): string {
  return `${label}, ${STEP_STATE_WORD[status]}`;
}

/** The running ledger's list name: "Sync steps for 1989 Upper Deck Base on BuySportsCards". */
export function runStepsName(setLabel: string | undefined, platform: ListingPlatform): string {
  return `Sync steps for ${setLabel ?? "this set"} on ${PLATFORM_NAME[platform]}`;
}

/** A set row's ledger list name: "Last sync steps for 1990 Score Base on BuySportsCards". */
export function lastStepsName(setLabel: string, platform: ListingPlatform): string {
  return `Last sync steps for ${setLabel} on ${PLATFORM_NAME[platform]}`;
}

/**
 * NEO-759 — the unseen tail of Sync status's "Show all N errors" button: the
 * visible words lead the name (WCAG 2.5.3) and this says which list. Shut:
 * "Show all 3 errors" + " in 1993 Topps Finest Base on BuySportsCards". Open:
 * "Show fewer" + " errors in ...".
 */
export function showAllErrorsWhere(open: boolean, setLabel: string, platform: ListingPlatform): string {
  return `${open ? " errors" : ""} in ${setLabel} on ${PLATFORM_NAME[platform]}`;
}

/** NEO-759 — the name of one set-and-marketplace's list of errors. */
export function errorsListName(setLabel: string, platform: ListingPlatform): string {
  return `Errors in ${setLabel} on ${PLATFORM_NAME[platform]}`;
}

/** NEO-759 — the unseen tail of a card error's button, after the card's name: ", in 1993 Topps Finest Base on BuySportsCards". */
export function cardErrorWhere(setLabel: string, platform: ListingPlatform): string {
  return `, in ${setLabel} on ${PLATFORM_NAME[platform]}`;
}

/** What the polite line says while the whole list is read, once it lands, and when it can't be. */
export function errorsLoadingLine(setLabel: string, platform: ListingPlatform): string {
  return `Pulling every error in ${setLabel} on ${PLATFORM_NAME[platform]}…`;
}
export function errorsLoadedLine(shown: number, setLabel: string, platform: ListingPlatform): string {
  return `Showing all ${shown} errors in ${setLabel} on ${PLATFORM_NAME[platform]}.`;
}
export function errorsLoadFailedLine(setLabel: string, platform: ListingPlatform): string {
  return `Couldn't pull the full list for ${setLabel} on ${PLATFORM_NAME[platform]}.`;
}

/** "4 of 4 steps done.", or "1 of 1 step done." for a run with nothing to do. */
function stepTally(done: number, total: number): string {
  return `${done} of ${total} ${total === 1 ? "step" : "steps"} done.`;
}

/**
 * What the run's one polite line says when steps land: the newest one done
 * and the tally, or the step that hit a snag. Steps going from waiting to
 * working are not said (the spinner shows it; saying it doubles the chatter).
 */
/** The run's last word when it ends clean: "Synced 1989 Upper Deck Base with BuySportsCards. 4 of 4 steps done." */
export function runSyncedLine(setLabel: string, platform: ListingPlatform, done: number, total: number): string {
  return `Synced ${setLabel} with ${PLATFORM_NAME[platform]}. ${stepTally(done, total)}`;
}

/** The run's last word when it ended on a snag no step owns: "1991 Fleer Base hit a snag with BuySportsCards." */
export function runSnagLine(setLabel: string, platform: ListingPlatform): string {
  return `${setLabel} hit a snag with ${PLATFORM_NAME[platform]}.`;
}

export function stepLandedLine(label: string, status: "done" | "failed", done: number, total: number): string {
  return status === "failed" ? `${label} hit a snag.` : `${label}, done. ${stepTally(done, total)}`;
}
