// R1 (NEO-903): eBay orders the seller shipped together (one tracking number on
// both) are one parcel in NeonBinder: they leave Out the Door, Sales shows one
// entry naming both orders (newest first) with each order's lines under its own
// number and status, one total after eBay's refund and one QR sticker, and the
// sticker's tracking page shows the buyer every card of both orders.
//
// Before the label the two orders are two orders everywhere, as on main (Jason's
// Q1: combine only once eBay shows the same tracking number on both).
//
// Fixtures:
// - `sites=label-logo` (GUIDE "Seeding a fixture that no UI can create") names
//   the worker's public profile "Dugout Card Shop" (the buyer page's heading).
// - NB reads a seller's orders only while it lists there (`pollsSales`, NEO-370
//   Rev 5), and the suite's accounts are not connected to eBay. So, as
//   order-track-ebay.spec.ts does, every box on the worker goes in-person first
//   (`putOtherBoxesInPerson`), then the worker's main fake eBay seller is
//   connected with listing on (`saveEbayConnection`, NEO-555).
// - Two orders a buyer places on that fake seller (`ebayFake.addOrder`), ids
//   minted from `env.ATTEMPT_TOKEN`, lines NB never listed (eBay's titles only:
//   no NB card, no box moves): the older one line, the newer two, placed in that
//   order on the fake's clock. Their dates are the fake's own: NB stores an order
//   holding no NB line only when it was placed after the seller connected
//   (`ebayOrdersFloor`, NEO-520), so a backdated order would never be read. The
//   sales poll reads them in (`ebayFake.pollNow`).
// - The seller ships both on eBay under ONE tracking number minted per attempt
//   (`ebayFake.fulfilOrder`, NEO-810), then eBay shows the newer one partly
//   refunded (98c, the combined-shipping refund of Jason's real parcel: the fake
//   re-posts the order PARTIALLY_REFUNDED with the refund listed, keeping its
//   shipment, NEO-903 PR 1); the next poll reads it all back.
//
// Writes: the boxes left in-person (the listing specs' rule), the fake orders and
// NB's copies of them (polled sales; neither has a delete, ebayFake.ts "ORDERS").
// The orders name no NB card and end FULFILLED, so they never sit on the Pick
// List after the spec; the `finally` ships whichever the body did not reach,
// then disconnects eBay through the product, as the eBay listing specs end (R7).
// The tracking number is the attempt's own, so no other order (another attempt,
// order-track-ebay.spec.ts) shares it and joins this parcel.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { stubPrintDialog } from "../../support/print-capture";
import { putOtherBoxesInPerson } from "../../support/collection";
import { removeEbayConnection, saveEbayConnection } from "../../support/credentials";
import { expectDashboardLoaded } from "../../support/dashboard";
import { escapeRe } from "../../support/cards";
import { ebayOrder, pickList, PICK_LIST_PATH, seen } from "../../support/pick-list";
import type { EbayOrderLine } from "../../support/ebayFake";
import { buyerContext, printOrderSticker } from "./order-sticker";

const BOXES = "/inventory?tab=boxes";
/** No box is kept listed: every box on the worker goes in-person. */
const NO_BOX = "";
const STORE_NAME = "Dugout Card Shop";

/** The older order: one line, $3.00. */
const OLDER_LINES = [{ title: "Combined Parcel Test Card One", quantity: 1, priceCents: 300, listingId: "903000000001" }] satisfies EbayOrderLine[];
/**
 * The newer order: two lines, $1.50 + $2.25 = $3.75. Each names its eBay item, as a
 * real order's line always does: the re-post below must carry the same items, or the
 * fake would give them new ids and NB would read two more lines (ebayFake.ts).
 */
const NEWER_LINES = [
  { title: "Combined Parcel Test Card Two", quantity: 1, priceCents: 150, listingId: "903000000002" },
  { title: "Combined Parcel Test Card Three", quantity: 1, priceCents: 225, listingId: "903000000003" },
] satisfies EbayOrderLine[];
/** eBay's refund on the newer order (the plan's Q4: Jason refunded 98 cents). */
const REFUND_CENTS = 98;
/**
 * The parcel's total: both orders' totals less eBay's refund (the plan's Q4:
 * eBay does not lower an order's total for a refund), $3.00 + $3.75 - $0.98.
 * Three lines NB has no card for, so "items".
 */
const PARCEL_TOTAL = /^3 items, \$5\.77 \(after \$0\.98 refunded\)$/;

test(
  "eBay orders shipped together: once both carry one tracking number they leave Out the Door, Sales shows one entry with one total and one sticker, and its tracking page lists every card",
  { tag: ["@labels"] },
  async ({ page, browser, baseURL, signIn, env, ebayFake, isMobile }) => {
    const older = `cmbo${env.ATTEMPT_TOKEN}`.toLowerCase();
    const newer = `cmbn${env.ATTEMPT_TOKEN}`.toLowerCase();
    // Letters and digits in no carrier's shape (lib/shipping/carrier-links.ts guesses nothing for it); the
    // attempt's own, so nothing else on the worker ever ships on it.
    const tracking = `PARCEL${env.ATTEMPT_TOKEN}`.toUpperCase();
    const origin = new URL(env.APP_URL).origin;
    // Newest first, on Sales and on the buyer's page alike.
    const both = `${newer} and ${older}`;
    const whatSold = page.getByRole("heading", { level: 2, name: "What sold", exact: true });
    const saleOf = (orderNo: string) => page.getByRole("article", { name: `eBay order ${orderNo}`, exact: true });
    const parcel = page.getByRole("article", { name: `eBay orders ${both}`, exact: true });
    // Any entry naming either order as part of a parcel, in either order.
    const anyParcel = page.getByRole("article", { name: new RegExp(`^eBay orders .*\\b(${escapeRe(older)}|${escapeRe(newer)})\\b`) });
    const outTheDoor = page.getByRole("region", { name: "Out the Door" });
    const doorOrder = (orderNo: string) => outTheDoor.getByRole("article", { name: `eBay order #${orderNo}`, exact: true });

    await stubPrintDialog(page);
    await signIn(`/testing/seed-credentials?sites=label-logo%26redirect=${BOXES}`);
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });

    // --- NB reads eBay's orders: connected with listing on, nothing in a listed box
    await putOtherBoxesInPerson(page, NO_BOX);
    let connected = false;
    const shipped = new Set<string>();
    try {
      connected = true; // before the hop: it may connect and still fail on the way back
      await saveEbayConnection(page, { listing: true, gate: LAUNCH_GATE });
      await expect(page.getByText(/^Rockin' on eBay as /)).toBeVisible();

      // --- A buyer places two orders; NB reads them in -------------------------------
      await ebayFake.addOrder({ orderId: older, lines: OLDER_LINES });
      await ebayFake.addOrder({ orderId: newer, lines: NEWER_LINES });
      await ebayFake.pollNow();

      // --- Before a label: two orders to ship on Out the Door ---------------------------
      await page.goto("/dashboard");
      // A full page load: the launch gate. Loaded, not just greeted (NEO-845).
      await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
      await expect(doorOrder(older)).toBeVisible();
      await expect(doorOrder(newer)).toBeVisible();

      // --- ... two strays on the Pick List; the older one's link opens it on Sales -------
      await page.goto(PICK_LIST_PATH);
      const pick = pickList(page);
      await expect(pick.heading).toBeVisible({ timeout: LAUNCH_GATE });
      await seen(pick.table.getByRole("link", { name: `${ebayOrder(older)} on your Sales tab`, exact: true })).click();
      await expect(page).toHaveURL(/[?&]tab=sales(&|$)/);
      await expect(page).toHaveURL(/[?&]sorder=/);
      // The older order's own link: after the label it must find the parcel it joined.
      const olderLink = page.url();
      await expect(whatSold).toBeVisible();
      await expect(page.getByRole("heading", { level: 3, name: `eBay order ${older}`, exact: true })).toBeFocused();
      await expect(saleOf(older)).toHaveAttribute("aria-current", "true");

      // --- ... and two separate entries on Sales ----------------------------------------
      await expect(saleOf(newer)).toBeVisible();
      await expect(saleOf(older).getByRole("listitem")).toHaveCount(1);
      await expect(saleOf(newer).getByRole("listitem")).toHaveCount(2);
      await expect(saleOf(older).getByText("Ready to ship", { exact: true })).toBeVisible();
      await expect(saleOf(newer).getByText("Ready to ship", { exact: true })).toBeVisible();
      await expect(anyParcel).toHaveCount(0);
      // The older order's sticker, printed while it ships alone: its token must later open the whole parcel.
      const olderSticker = await printOrderSticker(page, browser, origin, saleOf(older), { platform: "eBay", orderNo: older });

      // --- The seller ships both in one envelope; eBay refunds the newer 98c; NB reads it back
      await ebayFake.fulfilOrder({ orderId: older, trackingNumber: tracking, carrierCode: "USPS" });
      shipped.add(older);
      await ebayFake.fulfilOrder({ orderId: newer, trackingNumber: tracking, carrierCode: "USPS" });
      shipped.add(newer);
      await ebayFake.addOrder({
        // The re-post keeps the order's date, lines and shipment (CONTRACT.md "Orders").
        orderId: newer,
        paymentStatus: "PARTIALLY_REFUNDED",
        fulfillmentStatus: "FULFILLED",
        refunds: [{ amountCents: REFUND_CENTS }],
        lines: NEWER_LINES,
      });
      await ebayFake.pollNow();

      // --- Out the Door lists neither (a partly refunded, shipped order is shipped) -----
      await page.goto("/dashboard");
      await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
      // R2: the section is there (it says "All shipped. Nice!" or lists other orders) ...
      await expect(outTheDoor).toBeVisible();
      // ... and neither order is in it.
      await expect(doorOrder(older)).toHaveCount(0);
      await expect(doorOrder(newer)).toHaveCount(0);

      // --- Sales: the older order's own link opens the one parcel entry, focused ---------
      await page.goto(olderLink);
      // A full page load: the launch gate.
      await expect(whatSold).toBeVisible({ timeout: LAUNCH_GATE });
      const parcelHeading = page.getByRole("heading", { level: 3, name: `eBay orders ${both}`, exact: true });
      await expect(parcelHeading).toBeVisible();
      await expect(parcelHeading).toBeFocused();
      await expect(parcel).toHaveAttribute("aria-current", "true");
      // One entry: neither order has its own any more, and no other parcel names either.
      await expect(saleOf(older)).toHaveCount(0);
      await expect(saleOf(newer)).toHaveCount(0);
      await expect(anyParcel).toHaveCount(1);

      // Each order under its own number and status, newest first, its lines below it.
      const orders = parcel.getByRole("group");
      await expect(orders).toHaveCount(2);
      await expect(orders.nth(0)).toHaveAccessibleName(`eBay order ${newer}`);
      await expect(orders.nth(1)).toHaveAccessibleName(`eBay order ${older}`);
      const newerOrder = parcel.getByRole("group", { name: `eBay order ${newer}`, exact: true });
      const olderOrder = parcel.getByRole("group", { name: `eBay order ${older}`, exact: true });
      await expect(newerOrder.getByRole("heading", { level: 4, name: `eBay order ${newer}`, exact: true })).toBeVisible();
      await expect(olderOrder.getByRole("heading", { level: 4, name: `eBay order ${older}`, exact: true })).toBeVisible();
      await expect(newerOrder.getByText("Partly refunded, shipped", { exact: true })).toBeVisible();
      await expect(olderOrder.getByText("Shipped", { exact: true })).toBeVisible();
      for (const [group, lines] of [
        [newerOrder, NEWER_LINES],
        [olderOrder, OLDER_LINES],
      ] as const) {
        await expect(group.getByRole("listitem")).toHaveCount(lines.length);
        for (const line of lines) {
          const item = group.getByRole("listitem").filter({ hasText: line.title });
          await expect(item).toContainText(`1× ${line.title}`);
          await expect(item.getByText(`$${(line.priceCents / 100).toFixed(2)} each`, { exact: true })).toBeVisible();
        }
      }
      // One total: both orders' totals less the refund, the refund beside it.
      await expect(parcel.getByText(PARCEL_TOTAL)).toBeVisible();
      // One sticker for the parcel.
      const printQr = `Print QR sticker for eBay orders ${both}`;
      await expect(parcel.getByRole("button", { name: printQr, exact: true })).toBeVisible();
      await expect(parcel.getByRole("button", { name: /^Print QR sticker/ })).toHaveCount(1);
      await expectAccessible(page, { within: parcel, label: "Sales, two eBay orders shipped together as one entry" });

      // --- The parcel's sticker: its code opens the whole parcel ---------------------------
      // The sticker is the head order's (the newest), so its caption names that order.
      const parcelSticker = await printOrderSticker(page, browser, origin, parcel, { platform: "eBay", orderNo: newer, button: printQr });
      expect(parcelSticker.caption).toBe(`eBay #${newer}`);
      // Two orders, two tokens: the second visit below really is the other order's page.
      expect(parcelSticker.link).not.toBe(olderSticker.link);

      const buyerSide = await buyerContext(browser, baseURL, isMobile);
      try {
        const buyer = await buyerSide.newPage();
        for (const [link, whose] of [
          [parcelSticker.link, "the parcel's sticker (the newer order)"],
          [olderSticker.link, "the older order's sticker"],
        ] as const) {
          await buyer.goto(link);
          // A full page load in a new context: the launch gate.
          await expect(buyer.getByRole("heading", { level: 1, name: `Your cards from ${STORE_NAME}`, exact: true })).toBeVisible({
            timeout: LAUNCH_GATE,
          });
          // Both orders, newest first, whichever order's code was scanned.
          const orderCard = buyer.getByRole("region", { name: `Orders ${both}`, exact: true });
          await expect(orderCard).toBeVisible();
          await expect(buyer.getByRole("region", { name: /^Order / })).toHaveCount(0);
          await expect(orderCard.getByRole("paragraph").filter({ hasText: /^Shipping: Shipped$/ })).toBeVisible();
          await expect(orderCard.getByRole("term").filter({ hasText: /^Tracking number$/ })).toBeVisible();
          const trackingNumber = orderCard.getByRole("definition").filter({ hasText: new RegExp(`^${tracking}`) });
          await expect(trackingNumber.getByText(tracking, { exact: true })).toBeVisible();
          // Every card of both orders.
          await expect(buyer.getByRole("heading", { level: 2, name: "What's in your envelope", exact: true })).toBeVisible();
          await expect(buyer.getByText("3 items", { exact: true })).toBeVisible();
          const lines = buyer.getByRole("list").filter({ hasText: OLDER_LINES[0].title }).getByRole("listitem");
          await expect(lines).toHaveCount(3);
          for (const line of [...NEWER_LINES, ...OLDER_LINES]) {
            await expect(lines.getByText(line.title, { exact: true })).toBeVisible();
          }
          // R2, after the positives above: no price, refund or total reaches the buyer.
          await expect(buyer.getByText(/\$\d/)).toHaveCount(0);
          await expect(buyer.getByText(/refund/i)).toHaveCount(0);
          if (whose === "the parcel's sticker (the newer order)") {
            await expectAccessible(buyer, { label: "Order tracking page, two eBay orders shipped together" });
          }
        }
      } finally {
        await buyerSide.close();
      }

      // --- Back steps to the dashboard the link was opened from ----------------------------
      await page.goBack();
      // Back is a full page load of the dashboard: the launch gate.
      await expectDashboardLoaded(page, { gate: LAUNCH_GATE });
      await expect(outTheDoor).toBeVisible();
      await expect(page).toHaveURL(/\/dashboard(\?|$)/);
    } finally {
      // An order left to ship would sit on this worker's Pick List for later specs.
      if (connected) {
        for (const orderId of [older, newer].filter((id) => !shipped.has(id))) {
          await ebayFake
            .fulfilOrder({ orderId, trackingNumber: tracking, carrierCode: "USPS" })
            .catch((e: unknown) => test.info().annotations.push({ type: "cleanup", description: `order ${orderId} may be left to ship: ${String(e)}` }));
        }
        if (shipped.size < 2) {
          await ebayFake
            .pollNow()
            .catch((e: unknown) => test.info().annotations.push({ type: "cleanup", description: `poll after shipping: ${String(e)}` }));
        }
        await removeEbayConnection(page, { gate: LAUNCH_GATE });
      }
    }
  },
);
