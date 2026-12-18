// NEO-810: the order QR sticker, read the way a printer and a phone camera would,
// shared by the labels/order-track-*.spec.ts specs (R3: one implementation).
//
// Sales -> "Print QR sticker for <Platform> order <no>" prints a 1in x 1in page
// through a hidden print iframe the user never sees (support/print-capture.ts
// captures it). `printOrderSticker` proves the page is that sticker, reads its
// document as markup (`frame.content()`, no locator: a printed page has no
// accessibility tree, so its markup is what reaches the printer) for the centre,
// and re-renders it as printed in a page of its own so jsQR decodes the code: the
// decoded URL is the only way a spec learns the buyer's link, so a sticker that
// encodes the wrong thing fails there.
//
// The centre is one of two things, each 1-bit and opaque because a thermal head
// prints anything transparent or filtered as a black box (Jason's first real
// print): no shop logo, NeonBinder's Mark drawn as vector paths inside the code's
// own SVG (black strokes on a white square, no `<img>`); a shop logo, one opaque
// PNG `<img>` flattened to black and white in a canvas, under no CSS `filter`.
//
// `openAsBuyer` opens that link signed out, on the same device as the project.
import type { Browser, BrowserContext, Locator, Page } from "@playwright/test";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { test, expect } from "../../support/fixtures";
import { escapeRe } from "../../support/cards";
import { capturePrint } from "../../support/print-capture";
import { expectCodeOnWholeDots } from "../../support/sticker-grid";

/** The print document's title (lib/print/order-sticker-html.ts). */
export const STICKER_TITLE = "Order QR sticker";

/**
 * The sticker's print document, by its title, among the page's frames. The print
 * iframe stays until `afterprint`, which the stubbed dialog never fires (it is
 * removed 120 s later), so it is still there when the capture returns.
 */
export async function stickerDocument(page: Page): Promise<string> {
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
 * 16 random tokens before this helper landed: every one read at 3 or more of
 * these 44 tries, none at the full-size render. `<base>` resolves any relative
 * address the document holds against the app. A code that encodes anything else
 * decodes to that, never to the order's link, so trying sizes cannot make a
 * wrong sticker pass.
 */
export async function decodeSticker(browser: Browser, origin: string, html: string): Promise<string | null> {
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

/** What `printOrderSticker` read off the printed sticker. */
export interface PrintedSticker {
  /** The `src` of the sticker's one centre image (a shop logo), as printed; `null` when the sticker has no image. */
  centreSrc: string | null;
  /**
   * Whether the code's SVG draws NeonBinder's Mark in its centre: the
   * `nb-sticker-mark` group with its white square (`fill="#FFFFFF"`) and black
   * strokes (`stroke="#000000"`).
   */
  markDrawn: boolean;
  /**
   * The line printed under the code, as printed (`eBay #12-34567`; the platform is
   * dropped when it won't fit, `#12-34567`); `null` when there is none.
   */
  caption: string | null;
  /** The caption's type size in points, and whether it was allowed a second line; `null`s with no caption. */
  captionPt: number | null;
  captionWraps: boolean | null;
  /** The buyer's link the QR code decodes to: `<origin>/track/<22-char token>`. */
  link: string;
}

/**
 * Press the order's "Print QR sticker" and prove what reached the printer: the
 * print document (never the app page), one 1in x 1in page with no margin and no
 * text but the caption under the code, nothing failed, no navigation, an SVG code that decodes to
 * `<origin>/track/<token>`, and a print-safe centre: no image at all and no
 * `/logo-mark.svg` (the Mark is in the SVG), or exactly one `nb-sticker-logo`
 * image that is an inline PNG under no CSS `filter`; and a code whose box is a whole
 * number of 203 dpi printer dots, split evenly into its modules at 4 or more each,
 * at error correction Q for the link (support/sticker-grid.ts). Returns the centre image's
 * `src` (or `null`), whether the Mark is drawn, the caption and the link; the spec
 * says which centre its shop should get and what the caption reads.
 *
 * `button` names the print button when it is not the one order's (NEO-903: an entry of eBay orders shipped
 * together prints from "Print QR sticker for eBay orders A and B"; `orderNo` is then the head order's, the
 * newest, whose number the caption carries).
 *
 * Contract: ENTRY the page is on Sales showing `order` (the order's article), with
 * `stubPrintDialog(page)` installed before the app loaded. EXIT the page is unmoved.
 */
export async function printOrderSticker(
  page: Page,
  browser: Browser,
  origin: string,
  order: Locator,
  { platform, orderNo, button }: { platform: string; orderNo: string; button?: string },
): Promise<PrintedSticker> {
  const printQr = order.getByRole("button", { name: button ?? `Print QR sticker for ${platform} order ${orderNo}`, exact: true });
  await expect(printQr).toHaveText("Print QR sticker");
  const salesUrl = page.url();

  const printed = await capturePrint(page, () => printQr.click());
  expect(printed.inFrame).toBe(true);
  await expect(order.getByRole("alert")).toHaveCount(0);
  expect(page.url()).toBe(salesUrl);
  expect(printed.pageRules).toHaveLength(1);
  expect(printed.pageRules[0]).toMatch(/size: 1in 1in/);
  expect(printed.pageRules[0]).toMatch(/margin: 0(px)?;/);
  expect(printed.paper).not.toBeNull();
  expect(printed.paper!.x).toBeCloseTo(0, 1);
  expect(printed.paper!.y).toBeCloseTo(0, 1);
  expect(printed.paper!.width).toBeCloseTo(96, 1);
  expect(printed.paper!.height).toBeCloseTo(96, 1);

  const sticker = await stickerDocument(page);
  // The only text on the page is the caption under the code, in its own box, naming the order.
  const caption = /<div class="nb-sticker-caption">([^<]*)<\/div>/.exec(sticker)?.[1]?.replace(/&amp;/g, "&") ?? null;
  expect(printed.text).toBe(caption ?? "");
  const captionCss = /\.nb-sticker-caption \{([^}]*)\}/.exec(sticker)?.[1];
  const captionPt = captionCss ? Number(/font-size: ([\d.]+)pt;/.exec(captionCss)?.[1]) : null;
  const captionWraps = captionCss ? /white-space: normal;/.test(captionCss) : null;
  if (caption !== null) {
    expect(caption, "the caption ends with the order's number").toMatch(new RegExp(`#${escapeRe(orderNo)}$`));
    expect(captionPt, "the caption is 4 to 8pt").toBeGreaterThanOrEqual(4);
    expect(captionPt).toBeLessThanOrEqual(8);
  }

  expect(sticker).toMatch(/<svg\b/i);
  const images = [...sticker.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  expect(images.length, "the sticker has at most one centre image").toBeLessThanOrEqual(1);
  let src: string | null = null;
  if (images.length === 1) {
    // A shop logo: flattened to an opaque PNG in a canvas, and nothing in the CSS re-filters it.
    expect(images[0]).toMatch(/\bclass="nb-sticker-logo"/);
    src = /\bsrc="([^"]*)"/.exec(images[0])?.[1]?.replace(/&amp;/g, "&") ?? null;
    expect(src, "the sticker's logo is an inline PNG").toMatch(/^data:image\/png;base64,/);
    const css = [...sticker.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join("\n");
    expect(css, "no CSS filter reaches the printed logo").not.toMatch(/\bfilter\s*:/i);
  } else {
    expect(sticker, "the Mark is drawn in the code, never loaded as a file").not.toContain("/logo-mark.svg");
  }
  const mark = /<g class="nb-sticker-mark">([\s\S]*?)<\/g><\/g>/.exec(sticker)?.[1];
  const markDrawn = mark !== undefined && mark.includes('fill="#FFFFFF"') && mark.includes('stroke="#000000"');
  const encoded = await decodeSticker(browser, origin, sticker);
  expect(encoded, "the printed sticker's QR code decodes").not.toBeNull();
  expect(encoded).toMatch(new RegExp(`^${escapeRe(origin)}/track/[A-Za-z0-9_-]{22}$`));
  // The code sits on the 203 dpi head's dot grid at level Q (support/sticker-grid.ts): its box (the
  // `.nb-sticker-code` rule) a whole number of dots, split evenly into the SVG's modules, 4 or more each.
  const codeBox = /\.nb-sticker-code \{([^}]*)\}/.exec(sticker)?.[1];
  expect(codeBox, "the sticker's stylesheet places the code's box").toBeDefined();
  expectCodeOnWholeDots(codeBox!, sticker, encoded!);
  return { centreSrc: src, markDrawn, caption, captionPt, captionWraps, link: encoded! };
}

/**
 * A signed-out browser on the same device as this project (viewport, user agent,
 * touch), for the buyer who scans the sticker. The caller closes it.
 */
export async function buyerContext(browser: Browser, baseURL: string | undefined, isMobile: boolean): Promise<BrowserContext> {
  const { viewport, userAgent, deviceScaleFactor, hasTouch } = test.info().project.use;
  return browser.newContext({ baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });
}
