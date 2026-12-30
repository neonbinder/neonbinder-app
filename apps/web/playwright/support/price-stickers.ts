/**
 * NEO-831 — a run of card-show price stickers, read the way a thermal printer
 * and a buyer's phone camera would, and the buyer's side of a scan.
 *
 * A seller's "Print price sticker(s)" (card panel box line, inventory checklist,
 * Add Cards box run) hands ONE print document to the printer, titled "Price QR
 * stickers" (lib/print/price-sticker-html.ts), one 1in page per sticker: the
 * code, and the card's caption under it. A printed page has no accessibility
 * tree, so, like support/order-stickers.ts (whose page splitter, caption reader
 * and jsQR decoder this reuses, R3), the document is read as markup and each
 * page re-rendered and decoded as a scanner would.
 *
 * The decoded text goes through the app's own `parseScannedLink`
 * (lib/sale/sticker-link.ts), so a spec never hard-codes the link's form or
 * host: it gets the token, and opens the short `/s/<token>` path on the app's
 * own origin (a phone scanning the sticker lands on the same route).
 *
 * The print is captured with support/print-capture.ts (`stubPrintDialog` before
 * the page loads). The stubbed dialog never fires `afterprint`, so the print
 * dialog stays on "Printing…" after the capture; a spec that prints again
 * reloads first, or stubs with `stubClosablePrintDialog` and closes it.
 */
import type { Browser, BrowserContext, Locator, Page, TestInfo } from "@playwright/test";
import { expect } from "@playwright/test";
import { parseScannedLink } from "../../lib/sale/sticker-link";
import { capturePrint, type PrintReport } from "./print-capture";
import { decodeStickerPages, pageCaption, stickerPages } from "./order-stickers";

/** The run's print document title (lib/print/price-sticker-html.ts). */
export const PRICE_STICKERS_TITLE = "Price QR stickers";

/** The run's print document, by its title, among the page's frames (the print iframe outlives the stubbed dialog). */
export async function priceStickersDocument(page: Page): Promise<string> {
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    if ((await frame.title()) === PRICE_STICKERS_TITLE) return frame.content();
  }
  throw new Error(`No print document titled "${PRICE_STICKERS_TITLE}" among the page's frames`);
}

/** What one print of price stickers handed to the printer, page by page, in print order. */
export interface PrintedPriceStickers {
  report: PrintReport;
  html: string;
  /** Each page's markup. */
  pages: string[];
  /** The line under each page's code, as printed; `null` for a page with none. */
  captions: Array<string | null>;
  /** What each page's code decodes to. Every page must decode (asserted). */
  links: string[];
  /** Each page's sticker token, read by the app's own `parseScannedLink`. */
  tokens: string[];
}

/**
 * Press `print` (the dialog's "Print") and read the run: every page decodes,
 * and every page's link is a sticker link (never an `amt` one).
 */
export async function printPriceStickers(
  page: Page,
  browser: Browser,
  origin: string,
  print: () => Promise<void>,
): Promise<PrintedPriceStickers> {
  const report = await capturePrint(page, print);
  expect(report.inFrame, "the print document was printed, never the app page").toBe(true);
  expect(report.pageRules).toHaveLength(1);
  expect(report.pageRules[0]).toMatch(/size: 1in 1in/);
  const html = await priceStickersDocument(page);
  const pages = stickerPages(html);
  const captions = pages.map(pageCaption);
  const decoded = await decodeStickerPages(browser, origin, html);
  const links: string[] = [];
  const tokens: string[] = [];
  decoded.forEach((link, i) => {
    expect(link, `page ${i + 1}'s code decodes`).not.toBeNull();
    const scanned = parseScannedLink(link!);
    expect(scanned, `page ${i + 1}'s code is a sticker link (read: ${link})`).toMatchObject({ kind: "sticker" });
    links.push(link!);
    tokens.push((scanned as { token: string }).token);
  });
  return { report, html, pages, captions, links, tokens };
}

/**
 * The buyer: signed out, a fresh context on the same device as this project (a
 * phone project's buyer is on a phone), as tests/sale/running-total.spec.ts.
 */
export async function buyerContext(browser: Browser, baseURL: string | undefined, info: TestInfo): Promise<BrowserContext> {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = info.project.use;
  return browser.newContext({ baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });
}

/** A scan of a sticker: the phone opens its link, the short `/s/<token>` path on the app's own origin. */
export async function scanSticker(buyer: Page, token: string): Promise<void> {
  await buyer.goto(`/s/${token}`);
}

/** The buyer's stack page: its heading, its list rows, and the dock ("Your total"). */
export function buyerStack(buyer: Page) {
  const dock = buyer.getByRole("region", { name: "Your total" });
  return {
    heading: buyer.getByRole("heading", { level: 1, name: "Your stack", exact: true }),
    /** A row by the text it leads with: "<players> #<n>", "Extra $5", "No longer for sale". */
    row: (text: string) => buyer.getByRole("listitem").filter({ hasText: text }),
    dock,
    /** The dock's total line (a status: "Total$5", changed "Total$3List total $5"). */
    total: dock.getByRole("status"),
    pay: (dollars: string) => dock.getByRole("button", { name: `Pay ${dollars}`, exact: true }),
    changeTotal: dock.getByRole("button", { name: "Change total", exact: true }),
  };
}

/**
 * The receipt's order code ("Order code" over the code), read off the screen: the six
 * characters the server mints (no 0/O, 1/I/L) and the seller's Sales list names the
 * order by. It shows once the seller has the sale, so this waits for it.
 */
export async function receiptOrderCode(buyer: Page): Promise<string> {
  const line = buyer.getByText(/^Order code/);
  await expect(line).toHaveText(ORDER_CODE_LINE);
  const code = ORDER_CODE_LINE.exec((await line.textContent()) ?? "")?.[1];
  expect(code, "the receipt shows the order code").toBeTruthy();
  await expect(buyer.getByText(code!, { exact: true })).toBeVisible();
  return code!;
}
const ORDER_CODE_LINE = /^Order code\s*([A-HJKMNP-Z2-9]{6})$/;

/** A row's price, as shown at its right ("$5"). */
export function rowPrice(row: Locator, dollars: string): Locator {
  return row.getByText(dollars, { exact: true });
}
