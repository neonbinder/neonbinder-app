/**
 * NEO-555: how a spec sets up the worker's stand-in eBay seller, hands it an
 * order, runs its sales poll, or makes eBay refuse. Every test deployment's eBay
 * is the fake (services/fake-bsc, CONTRACT.md "Fake eBay"), one seller per test
 * user (and a second, `alt`, for "Agree as another eBay account"), so nothing a
 * spec does here reaches a real marketplace or another shard. This is the one
 * place that asks.
 *
 *   test("...", { tag: ["@profile"] }, async ({ page, signIn, ebayFake }) => {
 *     await signIn("/profile/ebay");
 *     await ebayFake.holdShippingPolicy(EBAY_POLICY.free);
 *     await ebayFake.setFaults([ebayFault.error(EBAY_PATH.publish, 400, [25007], { times: 1 })]);
 *   });
 *
 * HOW. A spec cannot call a Convex action, so the helpers open the signed-in
 * worker's second page on `/testing/ebay-fake?...` (the NEO-555 hop, which calls
 * `api.testing.setMyEbaySeller` / `addMyEbayOrder` / `pollMySalesNow` /
 * `sendMyEbayOrderNotice` / `putMyEbayOnOldConsent` as that worker), read its status line and close it. The
 * spec's own page is never moved. Faults go through the BuySportsCards hop, because the fake keeps ONE
 * rule list per worker for both sites (./bscFake.ts header): `setFaults` here
 * replaces the eBay rules and keeps any BuySportsCards ones.
 *
 * TEARDOWN. The fault rules go with the `bscFake` fixture's teardown (it owns
 * the list). Seller state does NOT: the fake keeps a seller's shipping policies,
 * opt-in, payment and returns policies, location, listings and orders in memory
 * for the namespace until the scripted reset (a pass's seed) or a fake restart.
 * So a seller a spec sets up is the one the next spec on the worker finds:
 *   - `holdShippingPolicy` treats "already holds that name" as done (the fake
 *     answers a held name with 409), so the specs that need policies on the
 *     main seller converge on the same fixed set (`EBAY_POLICY`), whichever
 *     runs first;
 *   - a spec that needs a seller with NOTHING (the no-shipping-policy state)
 *     uses the `alt` seller, which no other spec sets up, and is fresh-only.
 *
 * ORDERS stay on the fake seller too (no per-order delete). An order a spec
 * injects names cards that spec listed, so it must be their sole writer.
 *
 * Contract helpers only: nothing here asserts product behaviour.
 */
import type { BrowserContext, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import type { BscFake, FakeFaultRule } from "./bscFake";

/** The eBay path templates the fake's rules match on (services/fake-bsc/src/ebay/paths.ts). */
export const EBAY_PATH = {
  /** The listing write of the cards' details (titles, photos, facts): POST, bulk. */
  bulkItems: "ebay/api/sell/inventory/v1/bulk_create_or_replace_inventory_item",
  /** Going live, one offer at a time: POST. */
  publish: "ebay/api/sell/inventory/v1/offer/:offerId/publish",
  /** Taking a listing down, one offer at a time: POST (NEO-982). */
  withdraw: "ebay/api/sell/inventory/v1/offer/:offerId/withdraw",
  /** A live listing's price and quantity, and nothing else: POST, bulk (NEO-982). */
  priceQuantity: "ebay/api/sell/inventory/v1/bulk_update_price_quantity",
  /** One offer, by its id: PUT updates it (the drain's offer replace). DELETE is the same template; name it in `method`. */
  offer: "ebay/api/sell/inventory/v1/offer/:offerId",
  /** Every seller call under the Sell APIs (a prefix rule). */
  sell: "ebay/api/sell/*",
} as const;

type Method = FakeFaultRule["match"]["method"];

/** The method eBay uses on each fixed template; a rule on a prefix must name its own (the fake has no "any"). */
const METHOD_OF: Readonly<Record<string, Method>> = {
  [EBAY_PATH.bulkItems]: "POST",
  [EBAY_PATH.publish]: "POST",
  [EBAY_PATH.withdraw]: "POST",
  [EBAY_PATH.priceQuantity]: "POST",
  [EBAY_PATH.offer]: "PUT",
};

interface RuleOptions {
  method?: Method;
  times?: number;
  ttlS?: number;
}

function ruleOf(kind: "ebayError" | "unauthorized", pathTemplate: string, o: RuleOptions, extra: Pick<FakeFaultRule, "status" | "errorIds"> = {}): FakeFaultRule {
  const method = o.method ?? METHOD_OF[pathTemplate];
  if (method === undefined) throw new Error(`Name the HTTP method for a fault on ${pathTemplate}: it is not one of EBAY_PATH's fixed templates.`);
  return {
    match: { method, pathTemplate },
    kind,
    ...extra,
    ...(o.times !== undefined ? { times: o.times } : {}),
    ...(o.ttlS !== undefined ? { ttlS: o.ttlS } : {}),
  };
}

/** Builders for the eBay rules specs ask for; each reads as the behaviour it makes. No eBay rule touches the BSC call gate. */
export const ebayFault = {
  /** Answer `status` with eBay's error body carrying `errorIds` (on a bulk path, one refused entry per request entry). */
  error: (pathTemplate: string, status: number, errorIds: readonly number[], o: RuleOptions = {}): FakeFaultRule =>
    ruleOf("ebayError", pathTemplate, o, { status, errorIds: [...errorIds] }),
  /** Answer 401 with eBay's OAuth body, so NB refreshes its token and tries once more. Use `times`. */
  unauthorized: (pathTemplate: string, o: RuleOptions = {}): FakeFaultRule => ruleOf("unauthorized", pathTemplate, o),
};

/** One shipping service of a seeded fulfillment policy (eBay's own codes). */
export interface EbayShippingService {
  code: string;
  carrier?: string;
  costCents?: number;
  freeShipping?: boolean;
}

/** A shipping (fulfillment) policy a real seller would already hold; NB never makes one (NEO-423). */
export interface EbayShippingPolicy {
  name: string;
  costType?: "FLAT_RATE" | "CALCULATED";
  services: EbayShippingService[];
}

/**
 * The fixed shipping policies the specs seed on the main seller (the names the
 * eBay sandbox seller held before NEO-555). Fixed, not minted: the fake keeps
 * them for the namespace, and a held name is the same policy for every spec.
 *   - free: flat, free Standard Envelope (offered for cards under $20 only:
 *     Standard Envelope covers nothing at $20 and up) plus free Ground Advantage,
 *     so it is offered in both slots;
 *   - tracked: calculated USPS Ground Advantage, offered in both slots.
 */
export const EBAY_POLICY = {
  free: {
    name: "NB Free Shipping",
    costType: "FLAT_RATE",
    services: [
      { code: "US_eBayStandardEnvelope", freeShipping: true, costCents: 0 },
      { code: "USPSGroundAdvantage", carrier: "USPS", freeShipping: true, costCents: 0 },
    ],
  },
  tracked: {
    name: "NB Tracked (USPS Ground Advantage)",
    costType: "CALCULATED",
    services: [{ code: "USPSGroundAdvantage", carrier: "USPS" }],
  },
} as const satisfies Record<string, EbayShippingPolicy>;

/** Which of the worker's two fake eBay sellers: the one Connect's "Agree" makes, or "Agree as another eBay account"'s. */
export type EbaySeller = "main" | "alt";

/**
 * One line of an eBay order. Either a sale NB did not list (`title`, no SKU:
 * NB shows it under eBay's title and touches no box), or (NEO-555)
 * `listedCardNumber`, a card THIS
 * worker listed on eBay named by its printed number as the checklist shows it
 * ("FS-1"). An NB SKU embeds NB's own card id, which no screen shows, so a spec
 * cannot name a sold listing any other way. The control is to resolve the
 * number against the caller's own eBay links, exactly one (card numbers are not
 * unique, CLAUDE.md invariant 7), fill the line's SKU and listing id, and
 * refuse otherwise.
 */
export type EbayOrderLine =
  /**
   * `listingId` (digits): the eBay item the line sold, synthesised when absent. A
   * re-posted order (`addOrder` with the same `orderId`) keeps each line's item id by
   * line index, as eBay does (NB keys an order's lines by that id). Until that fake
   * change is deployed, a spec that re-posts title lines passes fixed ids here.
   */
  | { title: string; quantity: number; priceCents?: number; listingId?: string }
  | { listedCardNumber: string; quantity: number; priceCents?: number }
  /**
   * NEO-979: one listing named by its own SKU, for a card with two live listings (two copies of a 1/1, each its
   * own), which `listedCardNumber` refuses. Only a card's own listing can be named so, `NB2-<card id>-<EX...>`:
   * the card id is `detail=` in the address bar while its panel is open; a copy's id is on no screen. The fake
   * fills the live listing's item id and, with no `priceCents`, its asking price.
   */
  | { sku: string; quantity: number; priceCents?: number };

/** What `EbayFake.item` reads back of one listed card's eBay item (NEO-773). */
export interface EbayItemRead {
  /** eBay's package type ("LETTER", "PACKAGE_THICK_ENVELOPE"...). */
  packageType: string | null;
  /** The package weight in ounces. */
  weightOz: number | null;
  /** The first value of the item's "Card Thickness" aspect ("35pt"). */
  cardThickness: string | null;
}

/**
 * NEO-903: one refund on an order (0-10 per order). The fake lists it under the
 * order's `paymentSummary.refunds` (and on the line too when `lineIndex` is
 * set). It never moves the order's total or payment status: inject
 * `paymentStatus: "PARTIALLY_REFUNDED"` yourself for that.
 */
export interface EbayOrderRefund {
  /** Whole cents, 1 to 10,000,000. */
  amountCents: number;
  /** "REFUNDED" when absent. */
  status?: "REFUNDED" | "PENDING" | "FAILED";
  /** 0-based position in the order's `lines`; absent is an order-level refund. */
  lineIndex?: number;
}

/** An order a buyer places on eBay (`api.testing.addMyEbayOrder`). Paid and not yet shipped by default. */
export interface EbayOrder {
  orderId?: string;
  /**
   * NEO-903: eBay's `orderPaymentStatus`. "PAID" when absent. A combined-shipping
   * refund shows as "PARTIALLY_REFUNDED" (with `refunds` naming the amount).
   */
  paymentStatus?: "PAID" | "PARTIALLY_REFUNDED" | "FULLY_REFUNDED" | "PENDING" | "FAILED";
  /** NEO-903: 0-10 refunds on the order. None when absent. */
  refunds?: EbayOrderRefund[];
  /**
   * `FULFILLED`: already shipped, so it is a sale (the box goes down) that
   * never sits on the Pick List. Specs on the worker's main account use it: an
   * order left to ship stays on that account's Pick List for every later spec.
   */
  fulfillmentStatus?: "NOT_STARTED" | "IN_PROGRESS" | "FULFILLED";
  lines: EbayOrderLine[];
}

/** Which notice eBay sends (`ebayFake.sendOrderNotice`): an order came in, or an order was marked shipped (NEO-1124). */
export type EbayNoticeTopic = "ORDER_CONFIRMATION" | "ITEM_MARKED_SHIPPED";

/**
 * From the webhook's answer to a notice (`ebayFake.sendOrderNotice`, either topic) to
 * its effect on screen: NeonBinder's own fixed waits (convex/listingSales.ts) plus the
 * standard 7 s for the check and the screen.
 *   - 5 s, always: a burst of notices shares one check (`EBAY_NUDGE_DELAY_MS`).
 *     The usual run is this plus the check (0.8 s, own deployment, 2026-12-29).
 *   - 30 s more, once: a check that finds a poll or an eBay sync running tries
 *     again 30 s later (`EBAY_NUDGE_RETRY_MS`), and one seller's checks are at
 *     least 30 s apart (`EBAY_NUDGE_SPACING_MS`), so a retry of a test soon
 *     after its first try waits out the rest of that gap.
 * NeonBinder looks once more 60 s after the first check (`EBAY_NUDGE_SECOND_LOOK_MS`),
 * for an order eBay lists late. The fake never does, so that look is not waited for: a
 * line only the second look would catch is a red.
 * Void if any of those change. The spec must start no eBay sync of its own: put every
 * box in-person before connecting.
 */
export const NOTICE_TO_SALE_MS = 5_000 + 30_000 + 7_000;

const STATUS = /^\[testing-ebay-fake\] /;
const DONE = /^\[testing-ebay-fake\] (Seller set|Order added|Order fulfilled|Polled|Item read|Notice sent|Old consent set)/;
const FAILED = /^\[testing-ebay-fake\] (Error:|Give exactly|\?(seller|order|poll|item|fulfil|notice|oldConsent)=|Testing mode)/;
/**
 * NEO-773: the hop's line for `?item=`, "none" where eBay's item has nothing
 * ("Item read: package LETTER, weight 3 oz, card thickness 35pt.").
 */
const ITEM_READ = /^\[testing-ebay-fake\] Item read: package (\S+), weight (none|\d+(?:\.\d+)? oz), card thickness (.+)\.$/;
/**
 * The fake's answer to a shipping policy name the seller already holds, and
 * nothing else: `requireFakeEbayDone` names the fake's own reason, so any
 * other 409 (too many policies, a refused list) is still a refusal. Ends at
 * whitespace or the end, not `$`: the Convex client appends the server's stack
 * ("at requireFakeEbayDone ... Called by client") to the message the hop shows.
 * No unit lane covers playwright/support, so the near misses are not pinned:
 * "(4090)" and "(409): other" fail the `\(409\)(\s|$)` tail by construction.
 */
const ALREADY_HELD = /Fake eBay did not set the seller up: a fulfillment policy with that name already exists \(409\)(\s|$)/;

/**
 * The control a spec drives through the `ebayFake` fixture. One per test, bound
 * to the signed-in worker's browser context.
 */
export class EbayFake {
  constructor(
    private readonly context: BrowserContext,
    /** The worker's fault list, which this shares with BuySportsCards (the `bscFake` fixture). */
    private readonly faults: BscFake,
    /** The first arrival on a new page pays the app's cold load and Clerk handshake (the suite's LAUNCH_GATE). */
    private readonly arrivalMs: number,
  ) {}

  /**
   * The seller holds `policy` (a shipping policy with that name), seeded now or
   * already there from an earlier spec on the worker. Seeding opts the seller
   * into business policies, as a seller who has made one is.
   *
   * Contract: ENTRY the worker is signed in. EXIT the fake seller holds a policy named `policy.name`.
   */
  async holdShippingPolicy(policy: EbayShippingPolicy, seller: EbaySeller = "main"): Promise<void> {
    const body = { ...(seller === "alt" ? { seller } : {}), fulfillmentPolicies: [policy] };
    await this.hop(`seller=${encodeURIComponent(JSON.stringify(body))}`, "Seller set", ALREADY_HELD);
  }

  /** Add one order to the seller's history. Not undone at teardown (see the header). */
  async addOrder(order: EbayOrder, seller: EbaySeller = "main"): Promise<void> {
    const body = { ...order, ...(seller === "alt" ? { seller } : {}) };
    await this.hop(`order=${encodeURIComponent(JSON.stringify(body))}`, "Order added");
  }

  /**
   * NEO-810: ship one of the seller's fake orders (`api.testing.fulfilMyEbayOrder`):
   * a shipping fulfilment with `trackingNumber` and eBay's own `carrierCode`
   * ("USPS", "UPS", "FEDEX"...), so the order reads FULFILLED and NB's next
   * sales poll (`pollNow`) finds it changed.
   *
   * Contract: ENTRY the order (`orderId`, as given to `addOrder`) is on the seller. EXIT it is FULFILLED there.
   */
  async fulfilOrder(
    fulfil: { orderId: string; trackingNumber: string; carrierCode: string; shippedDateMs?: number },
    seller: EbaySeller = "main",
  ): Promise<void> {
    const body = { ...fulfil, ...(seller === "alt" ? { seller } : {}) };
    await this.hop(`fulfil=${encodeURIComponent(JSON.stringify(body))}`, "Order fulfilled");
  }

  /**
   * Run the worker's eBay sales poll now and wait for it (`api.testing.pollMySalesNow`).
   * Passes whether it or the cron's poll stores the order: assert the screen after it, never the count.
   */
  async pollNow(): Promise<void> {
    await this.hop("poll=1", "Polled");
  }

  /**
   * NEO-1118: eBay's notice for one of the seller's fake orders, delivered to
   * this deployment's own webhook (`api.testing.sendMyEbayOrderNotice`). It runs no
   * sales poll itself: NB does, about 5 s after a notice it accepts (`NOTICE_TO_SALE_MS`).
   * `topic` (NEO-1124) picks the notice: a new order when absent, or
   * `ITEM_MARKED_SHIPPED`, which eBay sends only for an order it holds as shipped
   * (`fulfilOrder` first) and only to a seller who said yes to the shipping permission
   * (every connection but `oldConsent`'s).
   *
   * Contract: ENTRY eBay is connected with listing ON and `orderId` (as given to
   * `addOrder`) is on the main seller. EXIT the webhook answered 200, which proves
   * nothing on its own (NB answers 200 to a notice it drops): assert the screen.
   */
  async sendOrderNotice(orderId: string, opts: { topic?: EbayNoticeTopic } = {}): Promise<void> {
    const topic = opts.topic === undefined ? "" : `&topic=${opts.topic}`;
    await this.hop(`notice=${encodeURIComponent(orderId)}${topic}`, "Notice sent: the webhook answered 200");
  }

  /**
   * NEO-1124: the worker's eBay connection as one made before shipped notices: connected
   * and working, without the shipping permission, so the eBay panel offers "Reconnect
   * eBay" (`api.testing.putMyEbayOnOldConsent`, the ordinary code exchange). It connects
   * an account that was not connected, with listing on, as Connect does.
   *
   * Contract: ENTRY the worker is signed in, every box in-person, and no eBay account
   * but `seller` connected. EXIT connected, a setup already done kept; the caller
   * disconnects (`removeEbayConnection`).
   */
  async oldConsent(seller: EbaySeller = "main"): Promise<void> {
    await this.hop(`oldConsent=1${seller === "alt" ? "&seller=alt" : ""}`, "Old consent set: eBay is connected without shipping");
  }

  /**
   * NEO-773: what NeonBinder sent eBay for the worker's ONE live listing of the
   * card printed `cardNumber` (`api.testing.readMyEbayItem`, read back from the
   * fake through the same eBay client NB lists with): the item's package type,
   * its weight in ounces and its "Card Thickness" aspect, null where eBay's item
   * has none. The hop refuses a number that names no live listing, or more than
   * one (card numbers are not unique, CLAUDE.md invariant 7).
   *
   * Contract: ENTRY the card is listed and live on the worker's main fake seller.
   * EXIT nothing changed; the read is returned for the spec to assert.
   */
  async item(cardNumber: string): Promise<EbayItemRead> {
    const said = await this.hop(`item=${encodeURIComponent(cardNumber)}`, "Item read");
    const m = ITEM_READ.exec(said);
    if (!m) throw new Error(`The fake eBay control's item line did not read as expected: ${said}`);
    const none = (v: string) => (v === "none" ? null : v);
    return {
      packageType: none(m[1]),
      weightOz: m[2] === "none" ? null : Number(m[2].replace(/ oz$/, "")),
      cardThickness: none(m[3]),
    };
  }

  /** Replace the worker's eBay fault rules (any BuySportsCards rules stay); `[]` drops them. */
  async setFaults(rules: readonly FakeFaultRule[]): Promise<void> {
    await this.faults.setSiteFaults("ebay", rules);
  }

  /**
   * Visits the hop and returns its status line once it reads `expected` (the whole
   * line, "[testing-ebay-fake] " included), or the refusal `alsoDone` accepts (prefix stripped).
   */
  private async hop(query: string, expected: string, alsoDone?: RegExp): Promise<string> {
    const control: Page = await this.context.newPage();
    try {
      await control.goto(`/testing/ebay-fake?${query}`, { waitUntil: "domcontentloaded" });
      // The hop's one status line (role=status, inside <main>).
      const line = control.getByRole("status");
      const done = line.filter({ hasText: DONE });
      const failed = line.filter({ hasText: FAILED });
      await expect(done.or(failed).first()).toBeVisible({ timeout: this.arrivalMs });
      if (await failed.isVisible()) {
        const said = (await failed.innerText()).replace(STATUS, "");
        if (alsoDone?.test(said)) return said;
        throw new Error(`The fake eBay control refused (${expected}): ${said}`);
      }
      const answered = line.filter({ hasText: new RegExp(`^\\[testing-ebay-fake\\] ${expected}`) });
      await expect(answered).toBeVisible();
      return (await answered.innerText()).trim();
    } finally {
      await control.close();
    }
  }
}
