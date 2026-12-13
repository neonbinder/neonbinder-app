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
//   photo, so the sticker's centre is NeonBinder's Mark (`/logo-mark.svg`).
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
import type { Browser, Page } from "@playwright/test";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { escapeRe } from "../../support/cards";
import { capturePrint, stubPrintDialog } from "../../support/print-capture";
import { removeSeededOrders } from "../../support/pick-list";

const RECIPIENT = "Scan Fixture Buyer";
const LABEL_HISTORY = "/print/labels";
const SALES = "/inventory?tab=sales";
/** A UPS number's shape ("1Z" + 16): NB guesses UPS from it (lib/shipping/carrier-links.ts). */
const TRACKING = "1Z999AA10123456784";
const STORE_NAME = "Dugout Card Shop";
/** The print document's title (lib/print/order-sticker-html.ts). */
const STICKER_TITLE = "Order QR sticker";
/** The "what USPS scans mean" note, shown beside a letter on its way. */
const HEADS_UP = /^Heads up: USPS scans letters in their sorting machines/;
/** "Label bought Dec 4, 2026": the envelope's line, only when the order is on a label. */
const LABEL_BOUGHT = /^Label bought [A-Z][a-z]{2} \d{1,2}, \d{4}$/;
const RAIL_STOPS = ["Label bought", "Postmarked", "Moving through USPS", "Out for delivery"] as const;

/**
 * The sticker's print document, by its title, among the page's frames. The print
 * iframe stays until `afterprint`, which the stubbed dialog never fires (it is
 * removed 120 s later), so it is still there when the capture returns.
 */
async function stickerDocument(page: Page): Promise<string> {
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    if ((await frame.title()) === STICKER_TITLE) return frame.content();
  }
  throw new Error(`No print document titled "${STICKER_TITLE}" among the page's frames`);
}

/**
 * A phone camera sees the 1in sticker at a few pixels per module, so the star
 * dots (each smaller than its module) blur into solid modules. jsQR reads the
 * full-size render as scattered sparkles and finds no code; the same image
 * area-averaged down to `size` px square, and optionally cut to black and
 * white at `cut`, reads as a plain grid. Returns RGBA for jsQR.
 */
function shrink(png: PNG, size: number, cut?: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size * 4);
  const step = png.width / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const x0 = x * step;
      const y0 = y * step;
      let sum = 0;
      let area = 0;
      for (let py = Math.floor(y0); py < Math.ceil(y0 + step); py++) {
        const wy = Math.min(y0 + step, py + 1) - Math.max(y0, py);
        for (let px = Math.floor(x0); px < Math.ceil(x0 + step); px++) {
          const wx = Math.min(x0 + step, px + 1) - Math.max(x0, px);
          sum += png.data[(py * png.width + px) * 4] * wx * wy; // the print is black on white: red is enough
          area += wx * wy;
        }
      }
      const grey = sum / area;
      const value = cut === undefined ? grey : grey < cut ? 0 : 255;
      const o = (y * size + x) * 4;
      out[o] = out[o + 1] = out[o + 2] = value;
      out[o + 3] = 255;
    }
  }
  return out;
}

/**
 * Render the print document as the printer would (print media, the 1in page at
 * 96 px/in, 8 device pixels per CSS pixel: 768 px) in a page of its own, and
 * decode its QR code the way a scanner does, over a range of sizes and cuts
 * (110 .. 210 px, as grey and cut at 230/240/248), first read wins. Measured on
 * 16 random tokens before this spec landed: every one read at 3 or more of
 * these 44 tries, none at the full-size render. `<base>` lets the centre's
 * `/logo-mark.svg` load from the app. A code that encodes anything else
 * decodes to that, never to the order's link, so trying sizes cannot make a
 * wrong sticker pass.
 */
async function decodeSticker(browser: Browser, origin: string, html: string): Promise<string | null> {
  // `isMobile: false` on both projects: the phone project's defaults reach this context too, and a mobile
  // viewport lays a page with no viewport meta out at 980 px, shrinking the 1in sticker to a corner.
  const context = await browser.newContext({ viewport: { width: 96, height: 96 }, deviceScaleFactor: 8, isMobile: false, hasTouch: false });
  try {
    const sheet = await context.newPage();
    await sheet.emulateMedia({ media: "print" });
    await sheet.setContent(html.replace(/<head>/i, `<head><base href="${origin}/">`));
    const png = PNG.sync.read(await sheet.screenshot());
    for (let size = 110; size <= 210; size += 10) {
      for (const cut of [undefined, 230, 240, 248]) {
        const code = jsQR(shrink(png, size, cut), size, size, { inversionAttempts: "dontInvert" });
        if (code) return code.data;
      }
    }
    return null;
  } finally {
    await context.close();
  }
}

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
      const printQr = order.getByRole("button", { name: `Print QR sticker for BuySportsCards order ${orderNo}`, exact: true });
      await expect(printQr).toHaveText("Print QR sticker");
      const salesUrl = page.url();

      const printed = await capturePrint(page, () => printQr.click());
      // The print document was printed, never the app page; nothing failed; no navigation.
      expect(printed.inFrame).toBe(true);
      await expect(order.getByRole("alert")).toHaveCount(0);
      expect(page.url()).toBe(salesUrl);
      // One 1in × 1in page with no margin, filled by the sticker, and no text on it.
      expect(printed.pageRules).toHaveLength(1);
      expect(printed.pageRules[0]).toMatch(/size: 1in 1in/);
      expect(printed.pageRules[0]).toMatch(/margin: 0(px)?;/);
      expect(printed.paper).not.toBeNull();
      expect(printed.paper!.x).toBeCloseTo(0, 1);
      expect(printed.paper!.y).toBeCloseTo(0, 1);
      expect(printed.paper!.width).toBeCloseTo(96, 1);
      expect(printed.paper!.height).toBeCloseTo(96, 1);
      expect(printed.text).toBe("");

      // The centre: the Mark, since this shop has no logo. Then the code itself.
      const sticker = await stickerDocument(page);
      const centre = [...sticker.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
      expect(centre).toHaveLength(1);
      expect(centre[0]).toMatch(/\bsrc="\/logo-mark\.svg"/);
      expect(sticker).toMatch(/<svg\b/i);
      const encoded = await decodeSticker(browser, origin, sticker);
      expect(encoded, "the printed sticker's QR code decodes").not.toBeNull();
      expect(encoded).toMatch(new RegExp(`^${escapeRe(origin)}/track/[A-Za-z0-9_-]{22}$`));

      // --- A buyer scans it: signed out, same device as this project ------------
      const { viewport, userAgent, deviceScaleFactor, hasTouch } = test.info().project.use;
      const buyerContext = await browser.newContext({ baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });
      try {
        const buyer = await buyerContext.newPage();
        await buyer.goto(encoded!);
        // An order's link is read after the envelope is open: the heading is about what came from the shop.
        await expect(buyer.getByRole("heading", { level: 1, name: `Your cards from ${STORE_NAME}`, exact: true })).toBeVisible({
          timeout: LAUNCH_GATE,
        });
        await expect(buyer).toHaveURL(encoded!); // no redirect: the link is the page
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
