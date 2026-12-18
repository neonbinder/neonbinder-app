// R1 (NEO-810): an eBay order's private tracking page, opened from its printed
// QR sticker, shows the carrier eBay names (FedEx here, for a number whose shape
// names no carrier, so NB could not guess it), the shipped date and the tracking number once
// NeonBinder reads eBay's shipping fulfilment back.
//
// Fixtures:
// - `sites=label-logo` (GUIDE "Seeding a fixture that no UI can create") names
//   the worker's public profile "Dugout Card Shop" (the buyer page's heading).
// - NB reads a seller's orders only while it lists there (`pollsSales`, NEO-370
//   Rev 5), and the suite's accounts are not connected to eBay. So, as the eBay
//   listing specs do, every box on the worker goes in-person first
//   (`putOtherBoxesInPerson`: nothing of an earlier spec's stock is listed), then
//   the worker's main fake eBay seller is connected with listing on
//   (`saveEbayConnection`, NEO-555).
// - One order a buyer places on that fake seller (`ebayFake.addOrder`), its id
//   minted from `env.ATTEMPT_TOKEN`, one line NB never listed (eBay's title only:
//   no NB card, no box moves), read in by the sales poll (`ebayFake.pollNow`).
//   Then the seller ships it on eBay (`ebayFake.fulfilOrder`, NEO-810): a
//   number of no carrier's shape (NB's guess names nothing for it), minted per
//   attempt (NEO-903: orders sharing a number ship as one parcel), eBay's carrier code
//   FEDEX and a shipped date; the next poll reads that back.
//
// Writes: the boxes left in-person (the listing specs' rule), the fake order and
// NB's copy of it (a polled sale; neither has a delete, ebayFake.ts "ORDERS").
// The order names no NB card and ends FULFILLED, so it never sits on the Pick
// List; the `finally` fulfils it if the body stopped before it did, then
// disconnects eBay through the product, as the eBay listing specs end (R7).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { stubPrintDialog } from "../../support/print-capture";
import { putOtherBoxesInPerson } from "../../support/collection";
import { removeEbayConnection, saveEbayConnection } from "../../support/credentials";
import { buyerContext, printOrderSticker } from "./order-sticker";

const SALES = "/inventory?tab=sales";
const BOXES = "/inventory?tab=boxes";
/** No box is kept listed: every box on the worker goes in-person. */
const NO_BOX = "";
const STORE_NAME = "Dugout Card Shop";
/** Midday UTC, so the date reads the same in every US time zone. */
const SHIPPED_AT = Date.UTC(2026, 11, 10, 18);
const SHIPPED_ON = "Dec 10, 2026";
const LINE_TITLE = "2024 Topps Chrome Sticker Test Card";

test(
  "Order QR sticker: an eBay order's tracking page shows eBay's carrier, the shipped date and the number once NB reads the fulfilment back",
  { tag: ["@labels"] },
  async ({ page, browser, baseURL, signIn, env, ebayFake, isMobile }) => {
    const orderId = `qreb${env.ATTEMPT_TOKEN}`.toLowerCase();
    // Letters and digits in no carrier's shape (lib/shipping/carrier-links.ts guesses nothing for it; 12
    // digits would guess FedEx), so the FedEx link can only come from the carrier eBay names. The attempt's
    // own (NEO-903): eBay orders sharing a tracking number ship as one parcel, so a fixed number would join
    // this order to an earlier attempt's.
    const TRACKING = `FX810${env.ATTEMPT_TOKEN}`.toUpperCase();
    const origin = new URL(env.APP_URL).origin;
    const whatSold = page.getByRole("heading", { level: 2, name: "What sold", exact: true });

    await stubPrintDialog(page);
    await signIn(`/testing/seed-credentials?sites=label-logo%26redirect=${BOXES}`);
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });

    // --- NB reads eBay's orders: connected with listing on, nothing in a listed box
    await putOtherBoxesInPerson(page, NO_BOX);
    let connected = false;
    let fulfilled = false;
    try {
      connected = true; // before the hop: it may connect and still fail on the way back
      await saveEbayConnection(page, { listing: true, gate: LAUNCH_GATE });
      await expect(page.getByText(/^Rockin' on eBay as /)).toBeVisible();

      // --- A buyer orders on eBay; NB reads it in --------------------------------
      await ebayFake.addOrder({ orderId, lines: [{ title: LINE_TITLE, quantity: 1 }] });
      await ebayFake.pollNow();
      await page.goto(SALES);
      await expect(whatSold).toBeVisible({ timeout: LAUNCH_GATE });
      const order = page.getByRole("article", { name: `eBay order ${orderId}`, exact: true });
      await expect(order).toBeVisible();

      // --- The sticker's code is the buyer's link --------------------------------
      const sticker = await printOrderSticker(page, browser, origin, order, { platform: "eBay", orderNo: orderId });
      // The line under the code names the marketplace and the order, so a buyer knows what they hold:
      // this id (about 15 characters) is short enough to keep "eBay" on the one line.
      expect(sticker.caption).toBe(`eBay #${orderId}`);
      expect(sticker.captionWraps).toBe(false);

      const buyerSide = await buyerContext(browser, baseURL, isMobile);
      try {
        const buyer = await buyerSide.newPage();
        await buyer.goto(sticker.link);
        const heading = buyer.getByRole("heading", { level: 1, name: `Your cards from ${STORE_NAME}`, exact: true });
        await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });
        const orderCard = buyer.getByRole("region", { name: `Order ${orderId}`, exact: true });
        // NEO-903: an order that ships alone is named alone, never "Orders ...".
        await expect(orderCard.getByRole("heading", { level: 2, name: `Order ${orderId}`, exact: true })).toBeVisible();
        await expect(buyer.getByRole("heading", { name: /^Orders / })).toHaveCount(0);
        await expect(orderCard.getByRole("paragraph").filter({ hasText: /^Shipping: Not marked shipped yet$/ })).toBeVisible();
        await expect(orderCard.getByRole("term")).toHaveCount(0);
        await expect(orderCard.getByRole("link", { name: /^Track with / })).toHaveCount(0);
        // eBay's own title for the line NB never listed.
        await expect(buyer.getByRole("heading", { level: 2, name: "What's in your envelope", exact: true })).toBeVisible();
        await expect(buyer.getByText("1 item", { exact: true })).toBeVisible();
        const lines = buyer.getByRole("list").filter({ hasText: LINE_TITLE }).getByRole("listitem");
        await expect(lines).toHaveCount(1);
        await expect(lines.first().getByText(LINE_TITLE, { exact: true })).toBeVisible();
        await expectAccessible(buyer, { label: "Order tracking page, eBay order not marked shipped" });

        // --- The seller ships it on eBay, naming FedEx; NB reads it back -----------
        await ebayFake.fulfilOrder({ orderId, trackingNumber: TRACKING, carrierCode: "FEDEX", shippedDateMs: SHIPPED_AT });
        fulfilled = true;
        await ebayFake.pollNow();
        await buyer.reload();
        await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });

        await expect(orderCard.getByRole("paragraph").filter({ hasText: /^Shipping: Shipped$/ })).toBeVisible();
        // Still the one order once shipped: its tracking number is the attempt's own.
        await expect(orderCard.getByRole("heading", { level: 2, name: `Order ${orderId}`, exact: true })).toBeVisible();
        await expect(buyer.getByRole("heading", { name: /^Orders / })).toHaveCount(0);
        await expect(orderCard.getByRole("term").filter({ hasText: /^Shipped on$/ })).toBeVisible();
        await expect(orderCard.getByRole("definition").filter({ hasText: new RegExp(`^${SHIPPED_ON}$`) })).toBeVisible();
        await expect(orderCard.getByRole("term").filter({ hasText: /^Tracking number$/ })).toBeVisible();
        const trackingNumber = orderCard.getByRole("definition").filter({ hasText: new RegExp(`^${TRACKING}`) });
        await expect(trackingNumber.getByText(TRACKING, { exact: true })).toBeVisible();
        const fedex = orderCard.getByRole("link", { name: "Track with FedEx (opens in a new tab)", exact: true });
        await expect(fedex).toHaveAttribute("href", new RegExp(`^https://www\\.fedex\\.com/.*${TRACKING}`));
        await expect(fedex).toHaveAttribute("target", "_blank");
        await expect(fedex).toHaveAttribute("rel", "noopener noreferrer");
        await expectAccessible(buyer, { label: "Order tracking page, eBay order shipped with FedEx tracking" });
      } finally {
        await buyerSide.close();
      }
    } finally {
      // An order left to ship would sit on this worker's Pick List for later specs.
      if (connected && !fulfilled) {
        await ebayFake
          .fulfilOrder({ orderId, trackingNumber: TRACKING, carrierCode: "FEDEX" })
          .then(() => ebayFake.pollNow())
          .catch((e: unknown) => test.info().annotations.push({ type: "cleanup", description: `order ${orderId} may be left to ship: ${String(e)}` }));
      }
      if (connected) await removeEbayConnection(page, { gate: LAUNCH_GATE });
    }
  },
);
