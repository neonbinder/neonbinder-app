// NEO-810 (R1): the Pick List prints every order's QR sticker at once. Two orders sit on
// the list (the seller sold two things on eBay); "Print QR stickers" in the list's toolbar,
// beside "Print list", makes one in-envelope sticker per order and hands the printer ONE
// document: two 1in x 1in pages, each captioned with its own order ("eBay #<order>"), each
// code decoding to that order's own /track/ link (the two links differ). Pressing it again
// prints the same two links on a fresh page: an order's token is made once and never changes, so a sticker
// already in an envelope keeps working. The button is quiet like "Print list", named for
// what it does, and the toolbar passes axe in both themes.
//
// Orders come from `/testing/seed-pick-order?platform=ebay` (support/pick-list.ts,
// `seedEbayOrder`): recorded and applied as the order poll does, no marketplace called, no box
// or card touched (a line with no title goes under "Can't find it"). The hop refuses an account
// that lists anywhere, which the suite's accounts never do.
//
// The print is captured, never opened (support/print-capture.ts `stubPrintDialog`); the printed
// document is read by support/order-stickers.ts: its markup for the captions, a PDF of it in
// print media for the pages the printer would feed, each page decoded by jsQR for its link, and
// each page's code box read as whole 203 dpi printer dots split evenly into its level-Q modules.
//
// R7/R7a: writes ONLY the signed-in user's own rows: two `marketplaceSales` orders
// (`<token>p` and `<token>q`, one untitled line each), their QR tokens (made on the first press,
// kept on the sale), both shipped by the end. The `finally` ships whatever is still open on a
// second page so the failing page stays as the screenshot saw it (the bootstrap's per-user
// reset clears the rest).
//
// Minted names are single tokens from `env.ATTEMPT_TOKEN`.
import type { Page } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { escapeRe } from "../../support/cards";
import { capturePrint, stubPrintDialog } from "../../support/print-capture";
import { PICK_LIST_PATH, pickList, seedEbayOrder, shipEbayOrder } from "../../support/pick-list";
import {
  decodeStickerPages,
  expectStickerPagesOnWholeDots,
  pageCaption,
  printedSheetSizes,
  stickerPages,
  stickersDocument,
} from "../../support/order-stickers";

test(
  "Pick List: Print QR stickers prints one 1in sticker per order in one document, each captioned and linked to its own order",
  { tag: ["@collection"] },
  async ({ page, browser, signIn, env }) => {
    const first = `${env.ATTEMPT_TOKEN}p`;
    const second = `${env.ATTEMPT_TOKEN}q`;
    const origin = new URL(env.APP_URL).origin;
    const { region, heading } = pickList(page);
    const printList = region.getByRole("button", { name: "Print list", exact: true });
    const printStickers = region.getByRole("button", { name: "Print QR stickers", exact: true });
    /** Orders seeded and not yet shipped, for the finally block. */
    const open = new Set<string>();

    /** Press the button and read what reached the printer: captions, pages, links. */
    const printRun = async () => {
      const printed = await capturePrint(page, () => printStickers.click());
      expect(printed.inFrame).toBe(true);
      await expect(region.getByRole("alert")).toHaveCount(0);
      // One @page for the one document: 1in square, no margin.
      expect(printed.pageRules).toHaveLength(1);
      expect(printed.pageRules[0]).toMatch(/size: 1in 1in/);
      expect(printed.pageRules[0]).toMatch(/margin: 0(px)?;/);
      const html = await stickersDocument(page);
      const pages = stickerPages(html);
      const captions = pages.map(pageCaption);
      // The only text in the document is the captions, nothing else.
      expect(printed.text).toBe(captions.join(""));
      const sheets = await printedSheetSizes(browser, html);
      const links = await decodeStickerPages(browser, origin, html);
      // Each page's code lands on the 203 dpi head's dot grid, at level Q for its own link.
      expectStickerPagesOnWholeDots(html, links);
      return { pages, captions, sheets, links };
    };

    try {
      await signIn("/inventory?tab=boxes");
      await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible({ timeout: LAUNCH_GATE });
      await stubPrintDialog(page);
      await seedEbayOrder(page, { orderNo: first, lines: [{ quantity: 1 }] });
      open.add(first);
      // The hop is a full page load that records the order and then forwards: wait for the list before the next hop.
      await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });
      await seedEbayOrder(page, { orderNo: second, lines: [{ quantity: 1 }] });
      open.add(second);
      await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });

      // --- The button: quiet, beside "Print list", named for what it does ------------------
      await expect(printList).toBeVisible();
      await expect(printStickers).toBeVisible();
      await expect(printStickers).toHaveText("Print QR stickers");
      await expect(printStickers).toBeEnabled();
      await expectAccessible(page, { within: region, label: "Pick List with Print QR stickers" });
      const url = page.url();

      // --- One document, two 1in pages, each its own order --------------------------------
      const run = await printRun();
      expect(run.pages, "one sticker per order on the list").toHaveLength(2);
      expect(run.captions[0]).toMatch(new RegExp(`^eBay #${escapeRe(first)}$`));
      expect(run.captions[1]).toMatch(new RegExp(`^eBay #${escapeRe(second)}$`));
      expect(run.sheets, "the printer is fed two pages, no blank third").toHaveLength(2);
      for (const sheet of run.sheets) {
        expect(sheet.widthPt).toBeCloseTo(72, 0);
        expect(sheet.heightPt).toBeCloseTo(72, 0);
      }
      const [linkA, linkB] = run.links;
      expect(linkA, "the first page's code decodes").not.toBeNull();
      expect(linkB, "the second page's code decodes").not.toBeNull();
      expect(linkA).toMatch(new RegExp(`^${escapeRe(origin)}/track/[A-Za-z0-9_-]{22}$`));
      expect(linkB).toMatch(new RegExp(`^${escapeRe(origin)}/track/[A-Za-z0-9_-]{22}$`));
      expect(linkA, "each order has its own link").not.toBe(linkB);
      // Printing changes no URL. The stubbed dialog never closes (no `afterprint`), so the button stays
      // busy, focusable and named for what it is doing, as it would behind a real open print dialog.
      expect(page.url()).toBe(url);
      const busy = region.getByRole("button", { name: "Preparing stickers…", exact: true });
      await expect(busy).toBeVisible();
      await expect(busy).toHaveAttribute("aria-busy", "true");
      // Disabled to a second press (aria-disabled) but never dropped from the keyboard.
      await expect(busy).toHaveAttribute("aria-disabled", "true");
      await busy.focus();
      await expect(busy).toBeFocused();

      // --- Again, on a fresh page: the same links (an order's token is made once and kept) -----
      await page.reload();
      await expect(printStickers).toBeVisible({ timeout: LAUNCH_GATE });
      const again = await printRun();
      expect(again.links).toEqual(run.links);
      expect(again.captions).toEqual(run.captions);
    } finally {
      if (open.size > 0) await shipLeftovers(page, open);
    }

    // --- Shipped orders leave the list, and with them their stickers -----------------------
    await shipEbayOrder(page, first);
    await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });
    await shipEbayOrder(page, second);
    open.clear();
    await expect(heading).toBeVisible({ timeout: LAUNCH_GATE });
    await expect(printStickers).toBeHidden();
    await expect(printList).toBeHidden();
  },
);

/** Ships every order still open on a second page; a failure to ship is noted, never thrown over the body's own. */
async function shipLeftovers(page: Page, open: ReadonlySet<string>): Promise<void> {
  const clean = await page.context().newPage();
  const leftovers: unknown[] = [];
  for (const orderNo of open) {
    try {
      await shipEbayOrder(clean, orderNo);
      await expect(pickList(clean).heading).toBeVisible({ timeout: LAUNCH_GATE });
    } catch (error) {
      leftovers.push(error);
    }
  }
  await clean.close();
  for (const error of leftovers) {
    test.info().annotations.push({ type: "cleanup", description: `an order was left open: ${String(error)}` });
  }
}
