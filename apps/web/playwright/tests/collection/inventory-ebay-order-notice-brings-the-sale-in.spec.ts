// R1 (NEO-1118): a seller connected to eBay with listing on sees a new eBay sale
// on the Sales tab because eBay sent NeonBinder an order notice. The seller
// presses nothing and the open tab is never reloaded.
//
// What proves it (R2):
// - `ebayFake.sendOrderNotice` has the fake eBay sign its notice for the order and
//   posts it to this deployment's own webhook. Its 200 proves nothing (NeonBinder
//   also answers 200 to a notice it drops): the sale itself is the proof.
// - Before the notice the order is on eBay and NOT on the loaded Sales tab.
// - This spec never runs the sales poll itself (`ebayFake.pollNow`), and must
//   not: the poll would bring the sale in with the notice broken. The one other way
//   in is the 15-minute sales cron, firing between the order and the assert.
//
// Fixtures: as `labels/order-track-ebay`, every box on the worker goes in-person
// first, BEFORE eBay connects (nothing of an earlier spec's stock is listed, and no eBay
// sync starts, which would put the notice's check off by 30 s), then the worker's main
// fake eBay seller is connected with listing on. Listing must be ON: a seller connected
// without it is never checked for a notice, and the webhook still answers 200.
//
// Writes: the boxes left in-person (the listing specs' rule) and one order NeonBinder
// never listed (eBay's title only: no NB card, no box moves), its id minted from
// `env.ATTEMPT_TOKEN`. The order is FULFILLED from the start, so it is a sale that
// never sits on the Pick List; a polled sale has no delete (ebayFake.ts). The
// `finally` disconnects eBay through the product (R7).
//
// No axe call: `collection/inventory-ebay-unmatched-sale` owns the Sales tab with an
// eBay order NeonBinder did not list, the state this ends on (GUIDE, the owner rule).
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { putOtherBoxesInPerson } from "../../support/collection";
import { EBAY_TEST_MODE_LINE, removeEbayConnection, saveEbayConnection } from "../../support/credentials";

const SALES = "/inventory?tab=sales";
const BOXES = "/inventory?tab=boxes";
/** No box is kept listed: every box on the worker goes in-person. */
const NO_BOX = "";
/**
 * From the webhook's answer to the sale on screen: NeonBinder's own fixed waits
 * (convex/listingSales.ts) plus the standard 7 s for the check and the screen.
 *   - 5 s, always: a burst of notices shares one check (`EBAY_NUDGE_DELAY_MS`).
 *     The usual run is this plus the check (0.8 s, own deployment, 2026-12-29).
 *   - 30 s more, once: a check that finds a poll or an eBay sync running tries
 *     again 30 s later (`EBAY_NUDGE_RETRY_MS`), and one seller's checks are at
 *     least 30 s apart (`EBAY_NUDGE_SPACING_MS`), so a retry of this test soon
 *     after its first try waits out the rest of that gap.
 * Void if any of those change. The setup starts no eBay sync of its own: with every
 * box in-person, connecting finds nothing to list.
 */
const NOTICE_TO_SALE_MS = 5_000 + 30_000 + 7_000;

test(
  "Sales: an eBay order notice brings the new sale onto the open Sales tab by itself",
  { tag: ["@collection"] },
  async ({ page, signIn, env, ebayFake }) => {
    const orderId = `note${env.ATTEMPT_TOKEN}`.toLowerCase();
    const title = `2024 Topps Chrome Notice Test Card ${env.ATTEMPT_TOKEN}`;

    await signIn(BOXES);
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await putOtherBoxesInPerson(page, NO_BOX);

    let connected = false;
    try {
      connected = true; // before the hop: it may connect and still fail on the way back
      await saveEbayConnection(page, { listing: true, gate: LAUNCH_GATE });
      await expect(page.getByText(/^Rockin' on eBay as /)).toBeVisible();
      await expect(page.getByText(EBAY_TEST_MODE_LINE, { exact: true })).toBeVisible();

      // --- A buyer orders on eBay: NeonBinder has not heard of it --------------------
      await ebayFake.addOrder({ orderId, fulfillmentStatus: "FULFILLED", lines: [{ title, quantity: 1 }] });
      await page.goto(SALES);
      await expect(page.getByRole("heading", { level: 2, name: "What sold", exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      // The heading shows before the sales have loaded, when nothing would be listed anyway.
      const orders = page.getByRole("list", { name: "Orders, newest first", exact: true });
      await expect(orders.or(page.getByText(/^No sales yet\./))).toBeVisible();
      const order = page.getByRole("article", { name: `eBay order ${orderId}`, exact: true });
      await expect(order).toHaveCount(0);

      // --- eBay sends its notice; the sale comes in on the open tab --------------------
      await ebayFake.sendOrderNotice(orderId);
      await expect(order).toBeVisible({ timeout: NOTICE_TO_SALE_MS });
      const line = order.getByRole("listitem").filter({ hasText: title });
      await expect(line).toHaveCount(1);
      await expect(line).toContainText(`1× ${title}`);
    } finally {
      if (connected) await removeEbayConnection(page, { gate: LAUNCH_GATE });
    }
  },
);
