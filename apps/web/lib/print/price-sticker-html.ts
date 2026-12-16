/**
 * NEO-831 — the card-show price sticker, as a printable run of 1 inch pages.
 *
 * A 1×1 inch sticker on the order sticker's thermal stock, one per card, laid
 * out the way Jason approved on paper (the print test of 2026-12-14): the code
 * is `/print/qr`'s own (`QrCodeSvg` with the props `app/print/qr/page.tsx`
 * draws its dollar-value code with: star dots at 0.85, the binder finder
 * pattern, the default centre size, centre text the bare digits), 0.84in square
 * at the top of the page and running to its edges, with the caption under it.
 * - The centre is the card's whole-dollar price, drawn by `QrCodeSvg`'s
 *   `centerText` (it draws the "$"), set in the caption's own bold Arial. No
 *   logo and no Mark.
 * - With no price (`dollars` absent, the price-free print) nothing is cleared
 *   and the code is whole.
 * - The caption is the order sticker's (`order-sticker-html.ts`): bold Arial,
 *   one line fitted by `stickerCaptionFontPt`, never set smaller than a
 *   20-character caption needs (`CAPTION_FLOOR_PT`; Jason: "I wouldn't want to
 *   shrink smaller than that"). It never wraps: a caption is at most 20
 *   characters (NEO-831), so one line always holds it at the floor.
 * - The code's link and error correction level come from
 *   `lib/sale/sticker-link.ts`, where the print test's answer lives.
 */

import { createElement } from "react";
import { BinderFinderPattern } from "@/components/modules/QrCode/finder-patterns";
import { QrCodeSvg } from "@/components/modules/QrCode/qr-code-svg";
import { PRICE_STICKER_EC, priceCenterText } from "@/lib/sale/sticker-link";
import { STICKER_1X1 } from "@/lib/shipping/label-formats";
import { escapeAttr, stickerCaptionFontPt } from "./order-sticker-html";
import { printHtmlDocument, type PrintHtmlDocumentOptions } from "./print-html";

/** One sticker of a run. */
export interface PriceStickerPage {
  /** The link the code carries: `stickerUrl(username, token)`. */
  url: string;
  /** The price in whole dollars, drawn in the middle. Absent prints the code whole, with no price. */
  dollars?: number;
  /** The one line under the code (`#38 Griffey`); it is a card's text, so it is escaped. */
  caption: string;
}

/** The code's side on the page, in inches; the quiet zone is inside it. */
const CODE_IN = 0.84;
/** Air between the code and its caption. */
const CAPTION_GAP_IN = 0.02;
/** The caption's width: the page less the sticker's padding, as the order sticker's caption. */
const CAPTION_WIDTH_IN = STICKER_1X1.widthIn - STICKER_1X1.paddingIn * 2;
/** The caption's face, which the price is set in too. */
const FONT_FAMILY = "Arial, Helvetica, system-ui, sans-serif";

/**
 * The smallest a caption is ever set (Jason, 2026-12-14: "at 15 its blue and at
 * 20 its pink. I wouldn't want to shrink smaller than that"): the size the
 * widest 20-character caption fits one line at. A shorter caption is fitted by
 * `stickerCaptionFontPt`, never below this.
 */
export const CAPTION_FLOOR_PT = stickerCaptionFontPt("W".repeat(20)).pt;

const squash = (raw: string) => raw.replace(/\s+/g, " ").trim();

/** The run's stylesheet: one 1in page each, the code at the top and the caption under it. */
function priceStickersCss(): string {
  return `
      html, body { width: ${STICKER_1X1.widthIn}in; }
      .nb-sticker {
        box-sizing: border-box;
        width: ${STICKER_1X1.widthIn}in;
        height: ${STICKER_1X1.heightIn}in;
        display: flex;
        flex-direction: column;
        align-items: center;
        overflow: hidden;
        background: #fff;
        break-after: page;
        page-break-after: always;
        break-inside: avoid;
      }
      .nb-sticker:last-child { break-after: auto; page-break-after: auto; }
      .nb-sticker-code { width: ${CODE_IN}in; height: ${CODE_IN}in; }
      .nb-sticker-code svg { display: block; width: 100%; height: 100%; }
      /* The price is set in the caption's face. */
      .nb-sticker-code svg text { font-family: ${FONT_FAMILY} !important; }
      /* Thermal is 1-bit: the binder finder pattern's two neon fills print black, as on /print/qr. */
      .nb-sticker-code svg rect[fill="#00D558"], .nb-sticker-code svg rect[fill="#00C2FF"] { fill: #000000 !important; }
      /* The line under the code: plain black bold text on white; its size is set on each page. It stays on one line. */
      .nb-sticker-caption {
        box-sizing: border-box;
        width: ${CAPTION_WIDTH_IN}in;
        margin-top: ${CAPTION_GAP_IN}in;
        text-align: center;
        color: #000;
        font-family: ${FONT_FAMILY};
        font-weight: 700;
        line-height: 1;
        white-space: nowrap;
      }`;
}

/**
 * The run as one print document, one 1in page each, in the order given.
 * Async only to keep the React server renderer out of the page's first load.
 */
export async function buildPriceStickers(pages: readonly PriceStickerPage[]): Promise<PrintHtmlDocumentOptions> {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const html = pages.map(({ url, dollars, caption }) => {
    const svg = renderToStaticMarkup(
      createElement(QrCodeSvg, {
        data: url,
        size: 800,
        dotShape: "star",
        dotScale: 0.85,
        finderPattern: BinderFinderPattern,
        errorCorrectionLevel: PRICE_STICKER_EC,
        ...(dollars === undefined ? {} : { centerText: priceCenterText(dollars) }),
      }),
    );
    const text = squash(caption);
    return (
      `<div class="nb-sticker"><div class="nb-sticker-code">${svg}</div>` +
      (text ? `<div class="nb-sticker-caption" style="font-size:${Math.max(stickerCaptionFontPt(text).pt, CAPTION_FLOOR_PT)}pt">${escapeAttr(text)}</div>` : "") +
      `</div>`
    );
  });
  return {
    title: "Price QR stickers",
    bodyHtml: html.join(""),
    css: priceStickersCss(),
    page: { widthIn: STICKER_1X1.widthIn, heightIn: STICKER_1X1.heightIn },
  };
}

/** Build the run and open one print dialog for it. Nothing to print opens no dialog. */
export async function printPriceStickers(pages: readonly PriceStickerPage[]): Promise<void> {
  if (pages.length === 0) return;
  await printHtmlDocument(await buildPriceStickers(pages));
}
