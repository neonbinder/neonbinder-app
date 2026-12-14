// R1 (NEO-810): a seller presses "Print QR sticker" on a Sales order and gets a
// 1×1 inch sticker whose QR code opens that order's own tracking page; a
// signed-out buyer who scans it sees "Your cards from <store>", the order (its
// number, "Shipped", the tracking number with a copy button and a UPS link), the
// order's cards, and, because the order is on an NB label, that label's status
// and rail ahead of the order card, and its USPS scans.
//
// Fixtures (GUIDE "Seeding a fixture that no UI can create"):
// - `sites=label-scans` files "Scan Fixture Buyer" on this worker's main account:
//   a label with four USPS scans ending "Delivery, OLYMPIA, WA"
//   (out_for_delivery), and names the public profile "Dugout Card Shop" with NO
//   photo, so the sticker's centre is NeonBinder's Mark, drawn in the code's SVG.
//   (The brief named `label-packing`; that label has no scans, so "Every scan"
//   could never show. labels/buyer-scan-page reads this label too, read-only.)
// - `/testing/seed-pick-order?packing=1&tracking=<number>` (seedMyTestPackingOrder)
//   writes one SHIPPED BuySportsCards order minted from `env.ATTEMPT_TOKEN`, Base
//   #2 Colt Keith x2 of the reference seed's 2024 Topps Chrome (read-only,
//   SET-REGISTRY.md), with one shipment: a UPS-shaped number and no carrier, so
//   the page's carrier is NB's guess from the number. The seed mints the
//   order's track token; Print QR sticker reads it back.
// The order goes on the label through Label History's "Edit orders" (the UI).
//
// The sticker is proved where the printer takes it (support/print-capture.ts):
// a 1in × 1in page with no text. Its document, the print iframe the user never
// sees, is read as markup (`frame.content()`, no locator) for the centre image's
// address, and re-rendered as printed (print media, 8x pixels) in a page of its
// own so jsQR decodes the code: the decoded URL is the only way the test learns
// the buyer's link, so a sticker that encodes the wrong thing fails here.
//
// Writes: the sale and its link to the label. The `finally` deletes the sale,
// pass or fail (`removeSeededOrders`), which takes the link with it (R7).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { stubPrintDialog } from "../../support/print-capture";
import { removeSeededOrders } from "../../support/pick-list";
import { watchStaleChunks } from "../../support/stale-chunks";
import { buyerContext as openBuyerContext, printOrderSticker } from "./order-sticker";

const RECIPIENT = "Scan Fixture Buyer";
const LABEL_HISTORY = "/print/labels";
const SALES = "/inventory?tab=sales";
/** A UPS number's shape ("1Z" + 16): NB guesses UPS from it (lib/shipping/carrier-links.ts). */
const TRACKING = "1Z999AA10123456784";
const STORE_NAME = "Dugout Card Shop";
/** The "what USPS scans mean" note, shown beside a letter on its way. */
const HEADS_UP = /^Heads up: USPS scans letters in their sorting machines/;
/** "Label bought Dec 4, 2026": the envelope's line, only when the order is on a label. */
const LABEL_BOUGHT = /^Label bought [A-Z][a-z]{2} \d{1,2}, \d{4}$/;
const RAIL_STOPS = ["Label bought", "Postmarked", "Moving through USPS", "Out for delivery"] as const;

test(
  "Order QR sticker: Print QR sticker on a Sales order prints a 1in code that opens the order's tracking page, label scans included",
  { tag: ["@labels"] },
  async ({ page, browser, baseURL, signIn, env, isMobile }) => {
    const orderNo = `qr${env.ATTEMPT_TOKEN}`.toLowerCase();
    const origin = new URL(env.APP_URL).origin;

    await stubPrintDialog(page);

    // --- The seller: the label, and the order on it ------------------------------
    const historyIntro = page.getByText(/newest first\. Reprint one without paying for it twice/);
    await signIn(`/testing/seed-credentials?sites=label-scans%26redirect=${LABEL_HISTORY}`);
    await expect(historyIntro).toBeVisible({ timeout: LAUNCH_GATE });

    let finished = false;
    try {
      // The packing-order hop with a shipment (support/pick-list.ts `seedPackingOrder` has no tracking option).
      const seed = new URLSearchParams({ packing: "1", order: orderNo, card: "2:2", tracking: TRACKING, redirect: LABEL_HISTORY });
      await page.goto(`/testing/seed-pick-order?${seed.toString()}`);
      await expect(historyIntro).toBeVisible({ timeout: LAUNCH_GATE });

      const row = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: RECIPIENT, exact: true }) });
      const dialog = page.getByRole("dialog", { name: `Orders for ${RECIPIENT}`, exact: true });
      const box = dialog
        .getByRole("group", { name: "Orders to put on this label", exact: true })
        .getByRole("checkbox", { name: new RegExp(`^Order ${orderNo}\\b`) });
      await row.getByRole("button", { name: new RegExp(`^Edit orders for ${RECIPIENT}, bought `) }).click();
      await expect(box).not.toBeChecked();
      await box.check();
      await expect(box).toBeChecked();
      await dialog.getByRole("button", { name: "Save orders", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      // The label's "Orders" line lists every order on it, comma-separated, then its "Edit orders" button;
      // another order may share this label.
      await expect(row.getByRole("definition").filter({ hasText: new RegExp(`(^|, )${orderNo} \\(BSC\\)(,|\\s*Edit orders$)`) })).toBeVisible();

      // --- Sales: the order's own Print QR sticker --------------------------------------
      await page.goto(SALES);
      await expect(page.getByRole("heading", { level: 2, name: "What sold", exact: true })).toBeVisible({ timeout: LAUNCH_GATE });
      const order = page.getByRole("article", { name: `BuySportsCards order ${orderNo}`, exact: true });
      // The sticker (./order-sticker.ts): a 1in page with the order's number under a code that decodes to the order's link.
      // This shop has no logo, so the centre is the Mark drawn in the SVG (black strokes on white), with no image.
      const sticker = await printOrderSticker(page, browser, origin, order, { platform: "BuySportsCards", orderNo });
      expect(sticker.centreSrc).toBeNull();
      expect(sticker.markDrawn).toBe(true);
      // The caption names BuySportsCards "BSC" to conserve space (the row and button keep the full name): one line.
      expect(sticker.caption).toBe(`BSC #${orderNo}`);
      expect(sticker.captionWraps).toBe(false);
      const encoded = sticker.link;

      // --- A buyer scans it: signed out, same device as this project ------------
      const buyerContext = await openBuyerContext(browser, baseURL, isMobile);
      try {
        const buyer = await buyerContext.newPage();
        await buyer.goto(encoded);
        // An order's link is read after the envelope is open: the heading is about what came from the shop.
        await expect(buyer.getByRole("heading", { level: 1, name: `Your cards from ${STORE_NAME}`, exact: true })).toBeVisible({
          timeout: LAUNCH_GATE,
        });
        await expect(buyer).toHaveURL(encoded); // no redirect: the link is the page
        await expect(buyer).toHaveTitle("Your order · NeonBinder");

        // The envelope: the shop, and the day the label was bought (the order is on a label).
        await expect(buyer.getByText(STORE_NAME, { exact: true })).toBeVisible();
        await expect(buyer.getByText(LABEL_BOUGHT)).toBeVisible();

        // The order card.
        const orderCard = buyer.getByRole("region", { name: `Order ${orderNo}`, exact: true });
        await expect(orderCard.getByRole("heading", { level: 2, name: `Order ${orderNo}`, exact: true })).toBeVisible();
        await expect(orderCard.getByText(/^Ordered [A-Z][a-z]{2} \d{1,2}, \d{4}$/)).toBeVisible();
        await expect(orderCard.getByRole("paragraph").filter({ hasText: /^Shipping: Shipped$/ })).toBeVisible();
        await expect(orderCard.getByRole("term").filter({ hasText: /^Tracking number$/ })).toBeVisible();
        const trackingNumber = orderCard.getByRole("definition").filter({ hasText: new RegExp(`^${TRACKING}`) });
        await expect(trackingNumber.getByText(TRACKING, { exact: true })).toBeVisible();
        // The number has its own copy button beside it (CopyButton; its result status is not asserted here).
        await expect(trackingNumber.getByRole("button", { name: "Copy tracking number", exact: true })).toBeVisible();
        const ups = orderCard.getByRole("link", { name: "Track with UPS (opens in a new tab)", exact: true });
        await expect(ups).toHaveAttribute("href", new RegExp(`^https://www\\.ups\\.com/track\\?tracknum=${TRACKING}$`));
        await expect(ups).toHaveAttribute("target", "_blank");
        await expect(ups).toHaveAttribute("rel", "noopener noreferrer");

        // The cards: the order's own line, no order-number box to fill in on an order's link.
        await expect(buyer.getByRole("heading", { level: 2, name: "What's in your envelope", exact: true })).toBeVisible();
        const lines = buyer.getByRole("list").filter({ hasText: "Quantity: 2" }).getByRole("listitem");
        await expect(lines).toHaveCount(1);
        await expect(lines.first()).toContainText("Colt Keith");
        await expect(lines.first()).toContainText("#2");
        await expect(buyer.getByRole("textbox", { name: "Order number" })).toHaveCount(0);
        await expect(buyer.getByRole("button", { name: "Show my cards" })).toHaveCount(0);
        await expect(buyer.getByRole("link", { name: "Start your own binder", exact: true })).toBeVisible();
        await expect(buyer.getByText(/\$/)).toHaveCount(0); // no price anywhere

        // The label: its status, the rail, every scan, and the USPS note.
        await expect(buyer.getByRole("paragraph").filter({ hasText: /^Status: Out for delivery — last USPS scan$/ })).toBeVisible();
        const stops = buyer.getByRole("list", { name: "Delivery progress", exact: true }).getByRole("listitem");
        await expect(stops).toHaveText([...RAIL_STOPS.slice(0, 3).map((s) => `${s}, done`), "Out for delivery, current"]);
        // On a label, the label's status and rail come before the order card. `.or()` is DOM-ordered, so nth is reading order.
        const railThenOrder = buyer.getByRole("list", { name: "Delivery progress", exact: true }).or(orderCard);
        await expect(railThenOrder).toHaveCount(2);
        await expect(railThenOrder.nth(0)).toHaveAccessibleName("Delivery progress");
        await expect(railThenOrder.nth(1)).toHaveAccessibleName(`Order ${orderNo}`);
        await expect(buyer.getByRole("heading", { level: 2, name: "Every scan", exact: true })).toBeVisible();
        await expect(buyer.getByRole("list", { name: /^USPS scans, / }).getByRole("listitem").first()).toContainText(
          "OLYMPIA, WA",
        );
        await expect(buyer.getByText(HEADS_UP)).toBeVisible();

        await expectAccessible(buyer, { label: "Order tracking page, shipped order on a scanned label" });
      } finally {
        await buyerContext.close();
      }
      finished = true;
    } finally {
      await removeSeededOrders(page, [orderNo], { passed: finished });
    }
  },
);

// R1 (NEO-810), the refusal: a press that fails prints nothing and says so beside
// the button, as the button's description. The failure is a real one: the tab
// was left open across a deploy, so the code that draws the sticker (loaded on
// the first press) is gone (support/stale-chunks.ts, NEO-434; no file named).
// `orderSticker.forSale`'s own "Order not found" cannot be reached from the
// page: an order deleted while Sales is open leaves the list at once (Convex
// subscription; measured, the order's article was gone within the 7 s budget
// of a second tab deleting it), so there is nothing left to press.
//
// Writes: one seeded sale, and the token its press mints; the `finally` deletes
// the sale, pass or fail (`removeSeededOrders`, R7).
test(
  "Order QR sticker: when the sticker can't be drawn, Print QR sticker says it couldn't print, and prints nothing",
  { tag: ["@labels"] },
  async ({ page, signIn, env }) => {
    const orderNo = `qrfail${env.ATTEMPT_TOKEN}`.toLowerCase();
    const whatSold = page.getByRole("heading", { level: 2, name: "What sold", exact: true });

    // Every print reaches the stubbed dialog as one console line (support/print-capture.ts PRINT_REPORT).
    let prints = 0;
    page.on("console", (message) => {
      if (message.text().startsWith("[e2e-print] ")) prints += 1;
    });
    await stubPrintDialog(page);
    const stale = watchStaleChunks(page); // listeners before the first load
    await signIn(SALES);
    await expect(whatSold).toBeVisible({ timeout: LAUNCH_GATE });

    let finished = false;
    try {
      const seed = new URLSearchParams({ packing: "1", order: orderNo, card: "2:2", redirect: SALES });
      await page.goto(`/testing/seed-pick-order?${seed.toString()}`);
      await expect(whatSold).toBeVisible({ timeout: LAUNCH_GATE });
      const order = page.getByRole("article", { name: `BuySportsCards order ${orderNo}`, exact: true });
      const printQr = order.getByRole("button", { name: `Print QR sticker for BuySportsCards order ${orderNo}`, exact: true });
      await expect(printQr).toBeVisible();
      await expect(order.getByRole("alert")).toHaveCount(0);
      await expect(printQr).toHaveAccessibleDescription("");

      // The press: the code it needs answers 404 (a deploy since the tab opened).
      const blocked = stale.firstBlocked();
      await stale.injectDuring("fail-always", () => printQr.click());
      await blocked;
      expect(stale.blockedUrls().length, "the press asked for code the tab had not loaded").toBeGreaterThan(0);

      const refusal = order.getByRole("alert");
      await expect(refusal).toHaveText("Couldn't print that QR. Try again.");
      await expect(printQr).toHaveAccessibleDescription("Couldn't print that QR. Try again.");
      await expect(printQr).toBeEnabled(); // the press is over: "Try again" is a press away
      expect(prints, "nothing reached the printer").toBe(0);
      expect(stale.navigations(), "the page did not reload").toBe(0);

      stale.disarm();
      await expectAccessible(page, { label: "Sales, an order's QR sticker that couldn't print" });
      finished = true;
    } finally {
      stale.disarm();
      await removeSeededOrders(page, [orderNo], { passed: finished });
    }
  },
);
