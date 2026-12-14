/**
 * NEO-831 — the card-show price sticker, as a printable run of 1 inch pages.
 *
 * A 1×1 inch sticker on the order sticker's thermal stock, one per card. It is
 * the order sticker's own page (`order-sticker-html.ts`: the 1in page, star dots
 * at 0.85, the binder finder pattern printed black, the code sized in whole
 * printer dots, one caption line fitted by `stickerCaptionFontPt`, wrapping
 * rather than clipping), through the same `buildDocument` the order sticker
 * prints with. What differs:
 * - The centre is the card's whole-dollar price, drawn by `QrCodeSvg`'s
 *   `centerText` exactly as the dollar-value code on `/print/qr` draws its
 *   amount, in that code's real font (Lexend, embedded as `/print/qr` does,
 *   `embeddedQrFontCss`; never a fallback sans). No logo and no Mark.
 * - With no price (`dollars` absent, the price-free print) nothing is cleared
 *   and the code is whole.
 * - The cleared square is sized from the code's own RS blocks
 *   (`priceZoneModules`), not left at the default 0.3, so a price scans from a
 *   short link and a long one alike.
 * - The error correction is `PRICE_STICKER_EC` (`lib/sale/sticker-link.ts`),
 *   where the print test's answer lives; the order sticker stays at Q.
 */

import { embeddedQrFontCss } from "@/app/print/qr/embedded-font";
import { PRICE_STICKER_EC, priceCenterText } from "@/lib/sale/sticker-link";
import { STICKER_1X1 } from "@/lib/shipping/label-formats";
import {
  stickerCaptionFontPt,
  stickerCode,
  stickerLayoutForLine,
  stickerPageHtml,
  stickersCss,
} from "./order-sticker-html";
import { printHtmlDocument, type PrintHtmlDocumentOptions } from "./print-html";
import { priceZoneModules } from "./qr-price-zone";

/** One sticker of a run. */
export interface PriceStickerPage {
  /** The link the code carries: `stickerUrl(username, token)`. */
  url: string;
  /** The price in whole dollars, drawn in the middle. Absent prints the code whole, with no price. */
  dollars?: number;
  /** The one line under the code (`#38 Griffey`); it is a card's text, so it is escaped. */
  caption: string;
}

const squash = (raw: string) => raw.replace(/\s+/g, " ").trim();

/**
 * The run as one print document, one 1in page each, in the order given.
 * `fontCss` is `embeddedQrFontCss()`'s answer, laid in the document so the
 * price prints in Lexend; it is an argument so the builder itself fetches nothing.
 */
export async function buildPriceStickers(
  pages: readonly PriceStickerPage[],
  fontCss: string = "",
): Promise<PrintHtmlDocumentOptions> {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const html = pages.map(({ url, dollars, caption }) => {
    const center =
      dollars === undefined
        ? undefined
        : { text: priceCenterText(dollars), imageSize: priceZoneModules(url, PRICE_STICKER_EC).centerImageSize };
    const { svg } = stickerCode(url, undefined, renderToStaticMarkup, { ec: PRICE_STICKER_EC, center });
    const text = squash(caption);
    const line = text ? { text, ...stickerCaptionFontPt(text) } : undefined;
    return stickerPageHtml(svg, "", stickerLayoutForLine(url, line, PRICE_STICKER_EC));
  });
  return {
    title: "Price QR stickers",
    bodyHtml: html.join(""),
    css: `${fontCss}\n${stickersCss()}`,
    page: { widthIn: STICKER_1X1.widthIn, heightIn: STICKER_1X1.heightIn },
  };
}

/** Build the run and open one print dialog for it. Nothing to print opens no dialog. */
export async function printPriceStickers(pages: readonly PriceStickerPage[]): Promise<void> {
  if (pages.length === 0) return;
  const fontCss = pages.some((p) => p.dollars !== undefined) ? await embeddedQrFontCss() : "";
  await printHtmlDocument(await buildPriceStickers(pages, fontCss));
}
