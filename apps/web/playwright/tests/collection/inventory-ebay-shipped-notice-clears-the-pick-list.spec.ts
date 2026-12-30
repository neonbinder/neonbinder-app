// R1 (NEO-1124): an eBay order the seller marks shipped leaves the Pick List they
// have open, by itself, because eBay sent NeonBinder a shipped notice. The seller
// presses nothing and the open tab is never reloaded; an order still to ship stays.
//
// What proves it (R2):
// - Shipping it on eBay changes nothing in NeonBinder: after it, and before the notice,
//   a second tab that loads the Pick List afresh still lists the order's line.
// - The notice's 200 proves nothing (NeonBinder also answers 200 to a notice it drops):
//   the line leaving the open tab is the proof.
// - Another eBay order, not shipped, keeps its line, so an emptied or broken list
//   can't pass.
// - After the order ships this spec never runs the sales poll (`ebayFake.pollNow`)
//   until its tidy-up, and must not: the poll would clear the line with the notice
//   broken. The one other way off the list is the 15-minute sales cron.
//
// Fixtures: as `collection/inventory-ebay-order-notice-brings-the-sale-in`, every box
// on the worker goes in-person BEFORE eBay connects, then the worker's main fake eBay
// seller is connected with listing on (a seller who doesn't list is never checked).
// The seed hop connects with the shipping permission, as Connect does.
//
// Writes: the boxes left in-person (the listing specs' rule) and two orders NeonBinder
// never listed (eBay's titles only: no NB card, no box moves), ids and tracking numbers
// minted from `env.ATTEMPT_TOKEN`. The `finally` ships what is still open, so neither
// sits on this worker's Pick List for a later spec, and disconnects eBay (R7).
//
// No axe call: `collection/inventory-ebay-unmatched-sale` owns the Pick List with
// orders NeonBinder did not list (GUIDE, the owner rule).
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import { putOtherBoxesInPerson } from "../../support/collection";
import { EBAY_TEST_MODE_LINE, removeEbayConnection, saveEbayConnection } from "../../support/credentials";
import { NOTICE_TO_SALE_MS } from "../../support/ebayFake";
import { PICK_LIST_PATH, pickList, pulledToggle } from "../../support/pick-list";

const BOXES = "/inventory?tab=boxes";
/** No box is kept listed: every box on the worker goes in-person. */
const NO_BOX = "";

test(
  "Pick List: an eBay order marked shipped leaves the open list by itself when eBay's notice arrives, and one still to ship stays",
  { tag: ["@collection"] },
  async ({ page, signIn, env, ebayFake }) => {
    const order = (kind: "gone" | "stay") => ({
      orderId: `${kind}${env.ATTEMPT_TOKEN}`.toLowerCase(),
      title: `2024 Topps Chrome ${kind === "gone" ? "Shipped" : "Unshipped"} Test Card ${env.ATTEMPT_TOKEN}`,
      // Its own number: eBay orders sharing one ship as one parcel (NEO-903).
      trackingNumber: `NT${kind}${env.ATTEMPT_TOKEN}`.toUpperCase(),
    });
    const shipped = order("gone");
    const toShip = order("stay");
    const ship = ({ orderId, trackingNumber }: typeof shipped) => ebayFake.fulfilOrder({ orderId, trackingNumber, carrierCode: "USPS" });

    await signIn(BOXES);
    await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
    await putOtherBoxesInPerson(page, NO_BOX);

    let connected = false;
    /** The orders on the fake seller not shipped yet. */
    const open = new Set<typeof shipped>();
    try {
      connected = true; // before the hop: it may connect and still fail on the way back
      await saveEbayConnection(page, { listing: true, gate: LAUNCH_GATE });
      await expect(page.getByText(/^Rockin' on eBay as /)).toBeVisible();
      await expect(page.getByText(EBAY_TEST_MODE_LINE, { exact: true })).toBeVisible();

      // --- Two paid orders to pack, both on the Pick List ------------------------------
      for (const o of [shipped, toShip]) {
        open.add(o);
        await ebayFake.addOrder({ orderId: o.orderId, lines: [{ title: o.title, quantity: 1 }] });
      }
      await ebayFake.pollNow();
      await page.goto(PICK_LIST_PATH);
      const list = pickList(page);
      await expect(list.heading).toBeVisible({ timeout: LAUNCH_GATE });
      const shippedLine = pulledToggle(list.table, shipped.title);
      const toShipLine = pulledToggle(list.table, toShip.title);
      await expect(shippedLine).toBeVisible();
      await expect(toShipLine).toBeVisible();

      // --- The seller marks one shipped on eBay: NeonBinder has not heard of it ----------
      await ship(shipped);
      open.delete(shipped);
      const fresh = await page.context().newPage();
      try {
        await fresh.goto(PICK_LIST_PATH);
        const freshList = pickList(fresh);
        await expect(freshList.heading).toBeVisible({ timeout: LAUNCH_GATE });
        await expect(pulledToggle(freshList.table, shipped.title)).toBeVisible();
      } finally {
        await fresh.close();
      }
      await expect(shippedLine).toBeVisible();

      // --- eBay sends its shipped notice; the line leaves the open list ------------------
      await ebayFake.sendOrderNotice(shipped.orderId, { topic: "ITEM_MARKED_SHIPPED" });
      await expect(shippedLine).toHaveCount(0, { timeout: NOTICE_TO_SALE_MS });
      await expect(toShipLine).toBeVisible();
    } finally {
      if (connected) {
        // On a second page, so the failing page stays as the screenshot saw it.
        const clean = await page.context().newPage();
        try {
          for (const o of open) await ship(o);
          await ebayFake.pollNow();
        } catch (e: unknown) {
          test.info().annotations.push({ type: "cleanup", description: `an order may be left to ship: ${String(e)}` });
        } finally {
          try {
            await removeEbayConnection(clean, { gate: LAUNCH_GATE });
          } finally {
            await clean.close();
          }
        }
      }
    }
  },
);
