/**
 * NEO-810 — the order QR sticker, as a printable page.
 *
 * A 1×1 inch thermal sticker that goes inside the envelope. The code is drawn
 * exactly as the sale QR on `/print/qr` is (`QrCodeSvg`: star dots at 0.85, the
 * binder finder pattern, margin 2, error correction H, the centre zone left at
 * its default 0.3 of the side), with one change: the dollar amount in the
 * middle is replaced by the shop's logo, or the NeonBinder Mark when the shop
 * has none. No text: at 1 inch there is no room for any.
 *
 * ## Why the logo is an HTML `<img>` and not part of the SVG
 * `printHtmlDocument` waits only for `document.images`, so an SVG `<image>`
 * can print blank. `QrCodeSvg` clears and pads the centre (`clearCenter`) and
 * draws nothing there; the `<img>` is laid over that zone.
 *
 * ## Why the fallback is the black Mark
 * A thermal printer is 1-bit. The neon logo art dithers to mush; the Mark
 * (`/logo-mark.svg`) is one colour. For the same reason the finder pattern's
 * two neon fills print black, as `/print/qr` already does for its own prints.
 *
 * ## The logo's address is untrusted
 * It is a seller-set profile photo reaching a same-origin print iframe, so it
 * is held to `https:` or an inline PNG/JPEG/WebP/GIF, and escaped. Anything else
 * (a `data:image/svg+xml` document runs script) prints the Mark instead.
 */

import { createElement } from "react";
import { BinderFinderPattern } from "@/components/modules/QrCode/finder-patterns";
import { QrCodeSvg, qrCenterBox } from "@/components/modules/QrCode/qr-code-svg";
import { STICKER_1X1 } from "@/lib/shipping/label-formats";
import { printHtmlDocument, type PrintHtmlDocumentOptions } from "./print-html";

/** NeonBinder's black Mark: what the centre shows when the shop has no usable logo. */
export const STICKER_MARK_SRC = "/logo-mark.svg";

/** The sale QR's own dot settings, copied from `app/print/qr/page.tsx`. */
const DOT_SCALE = 0.85;
const SVG_SIZE = 800;

const INLINE_IMAGE_RE = /^data:image\/(png|jpeg|webp|gif)[;,]/i;

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The centre's `src`: the shop's logo when it is a secure link or an inline raster image, else the Mark. */
export function stickerLogoSrc(raw: string | undefined): string {
  if (!raw) return STICKER_MARK_SRC;
  if (INLINE_IMAGE_RE.test(raw)) return raw;
  try {
    if (new URL(raw).protocol === "https:") return raw;
  } catch {
    // Not a link at all.
  }
  return STICKER_MARK_SRC;
}

const STICKER_CSS = `
      html, body { width: ${STICKER_1X1.widthIn}in; height: ${STICKER_1X1.heightIn}in; overflow: hidden; }
      .nb-sticker {
        box-sizing: border-box;
        width: ${STICKER_1X1.widthIn}in;
        height: ${STICKER_1X1.heightIn}in;
        padding: ${STICKER_1X1.paddingIn}in;
        background: #fff;
      }
      .nb-sticker-code {
        position: relative;
        width: ${STICKER_1X1.widthIn - STICKER_1X1.paddingIn * 2}in;
        height: ${STICKER_1X1.heightIn - STICKER_1X1.paddingIn * 2}in;
      }
      .nb-sticker-code svg { display: block; width: 100%; height: 100%; }
      /* Thermal is 1-bit: the binder finder pattern's two neon fills print black, as on /print/qr. */
      .nb-sticker-code svg rect[fill="#00D558"], .nb-sticker-code svg rect[fill="#00C2FF"] { fill: #000000 !important; }
      /* Thermal is 1-bit: take the colour out and push the contrast so a logo dithers to clean black and white. */
      .nb-sticker-logo { position: absolute; display: block; object-fit: contain; filter: grayscale(1) contrast(1.4); }`;

export interface OrderStickerOptions {
  /** The link the code carries: `scanPageUrl(origin, token)`. */
  url: string;
  /** The shop's logo, as `orderSticker.forSale` returned it. Absent or unusable prints the Mark. */
  logoUrl?: string;
}

/** The sticker as a print document. Async only to keep the React server renderer out of the page's first load. */
export async function buildOrderSticker(options: OrderStickerOptions): Promise<PrintHtmlDocumentOptions> {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const svg = renderToStaticMarkup(
    createElement(QrCodeSvg, {
      data: options.url,
      size: SVG_SIZE,
      dotShape: "star",
      dotScale: DOT_SCALE,
      finderPattern: BinderFinderPattern,
      clearCenter: true,
    }),
  );
  const { start, size } = qrCenterBox({ data: options.url });
  const pct = (n: number) => `${(n * 100).toFixed(3)}%`;
  const src = stickerLogoSrc(options.logoUrl);
  // A logo that fails to load becomes the Mark; the Mark itself is local.
  const onError = `this.onerror=null;this.src='${STICKER_MARK_SRC}'`;
  const img =
    `<img class="nb-sticker-logo" src="${escapeAttr(src)}" alt="" onerror="${escapeAttr(onError)}" ` +
    `style="left:${pct(start)};top:${pct(start)};width:${pct(size)};height:${pct(size)}">`;
  return {
    title: "Order QR sticker",
    bodyHtml: `<div class="nb-sticker"><div class="nb-sticker-code">${svg}${img}</div></div>`,
    css: STICKER_CSS,
    page: { widthIn: STICKER_1X1.widthIn, heightIn: STICKER_1X1.heightIn },
  };
}

/** Whether a logo address loads; a slow one counts as loading (the print waits for it, bounded). */
function logoLoads(src: string, waitMs = 4000): Promise<boolean> {
  if (src === STICKER_MARK_SRC || INLINE_IMAGE_RE.test(src)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const probe = new Image();
    const timer = window.setTimeout(() => resolve(true), waitMs);
    probe.onload = () => {
      window.clearTimeout(timer);
      resolve(true);
    };
    probe.onerror = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    probe.src = src;
  });
}

/** Build the sticker and open the print dialog for it. A logo that won't load prints the Mark. */
export async function printOrderSticker(options: OrderStickerOptions): Promise<void> {
  const wanted = stickerLogoSrc(options.logoUrl);
  const logoUrl = (await logoLoads(wanted)) ? options.logoUrl : undefined;
  await printHtmlDocument(await buildOrderSticker({ url: options.url, logoUrl }));
}
