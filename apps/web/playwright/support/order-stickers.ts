/**
 * NEO-810 — a run of order QR stickers, read the way a thermal printer and a
 * phone camera would, for the Pick List's "Print QR stickers".
 *
 * The run is ONE print document with one 1in page per order
 * (lib/print/order-sticker-html.ts `buildOrderStickers`). Like tests/labels/order-sticker.ts
 * (which reads a single sticker), it reads the document as markup — a printed page has
 * no accessibility tree — and re-renders it in a page of its own: here to count the
 * pages the printer would feed (a PDF in print media, `@page` honoured: one MediaBox per
 * page) and, page by page, to decode each code the way a scanner does. A page that
 * decodes to another order's link, or a run that prints one page, fails here.
 */
import type { Browser, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { decodeSticker } from "../tests/labels/order-sticker";
import { expectCodeOnWholeDots } from "./sticker-grid";

/** The run's print document title (lib/print/order-sticker-html.ts). */
export const STICKERS_TITLE = "Order QR stickers";

/** The run's print document, by its title, among the page's frames (the print iframe outlives the stubbed dialog). */
export async function stickersDocument(page: Page): Promise<string> {
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    if ((await frame.title()) === STICKERS_TITLE) return frame.content();
  }
  throw new Error(`No print document titled "${STICKERS_TITLE}" among the page's frames`);
}

/** Each sticker's own markup, in print order. */
export function stickerPages(html: string): string[] {
  const body = html.slice(html.indexOf("<body>") + "<body>".length, html.lastIndexOf("</body>"));
  return body.split(/(?=<div class="nb-sticker">)/).filter((p) => p.trim() !== "");
}

/** The line printed under one page's code, as printed; `null` when it has none. */
export function pageCaption(pageHtml: string): string | null {
  return /<div class="nb-sticker-caption"[^>]*>([^<]*)<\/div>/.exec(pageHtml)?.[1]?.replace(/&amp;/g, "&") ?? null;
}

/**
 * Every page's code sits on the 203 dpi head's dot grid at level Q
 * (support/sticker-grid.ts `expectCodeOnWholeDots`): its box (the `style` on the
 * page's `div.nb-sticker-code`) a whole number of dots, split evenly into the
 * SVG's modules, 4 or more each. `links` is what each page decoded to, in order.
 */
export function expectStickerPagesOnWholeDots(html: string, links: ReadonlyArray<string | null>): void {
  const pages = stickerPages(html);
  expect(links, "one decoded link per page").toHaveLength(pages.length);
  pages.forEach((pageHtml, i) => {
    const codeBox = /<div class="nb-sticker-code" style="([^"]*)">/.exec(pageHtml)?.[1];
    expect(codeBox, `page ${i + 1} places its code's box`).toBeDefined();
    expect(links[i], `page ${i + 1}'s code decodes`).not.toBeNull();
    expectCodeOnWholeDots(codeBox!, pageHtml, links[i]!, `page ${i + 1}`);
  });
}

/**
 * The pages a printer would be fed: the document laid out in print media with
 * its own `@page` and cut by its page breaks, one MediaBox (in points, 72 to
 * the inch) per page. Chromium's PDF writer; the page count is how many
 * stickers come off the roll, so a blank trailing page shows up here.
 */
export async function printedSheetSizes(browser: Browser, html: string): Promise<Array<{ widthPt: number; heightPt: number }>> {
  const context = await browser.newContext({ isMobile: false, hasTouch: false });
  try {
    const sheet = await context.newPage();
    await sheet.emulateMedia({ media: "print" });
    await sheet.setContent(html);
    const pdf = (await sheet.pdf({ preferCSSPageSize: true })).toString("latin1");
    return [...pdf.matchAll(/\/Type\s*\/Page(?![s\w])[\s\S]*?\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/g)].map((m) => ({
      widthPt: Number(m[3]) - Number(m[1]),
      heightPt: Number(m[4]) - Number(m[2]),
    }));
  } finally {
    await context.close();
  }
}

/** What each page's code decodes to, one entry per page, `null` for a page that does not decode. */
export async function decodeStickerPages(browser: Browser, origin: string, html: string): Promise<Array<string | null>> {
  const head = html.slice(0, html.indexOf("<body>") + "<body>".length);
  const out: Array<string | null> = [];
  for (const pageHtml of stickerPages(html)) out.push(await decodeSticker(browser, origin, `${head}${pageHtml}</body></html>`));
  return out;
}
