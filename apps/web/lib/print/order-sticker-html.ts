/**
 * NEO-810 — the order QR sticker, as a printable page.
 *
 * A 1×1 inch thermal sticker that goes inside the envelope. The code is drawn
 * exactly as the sale QR on `/print/qr` is (`QrCodeSvg`: star dots at 0.85, the
 * binder finder pattern, margin 2, error correction H, the centre zone left at
 * its default 0.3 of the side), with one change: the dollar amount in the
 * middle is replaced by the shop's logo, or the NeonBinder Mark when the shop
 * has none.
 *
 * ## One line of text under the code (the caption)
 * So a buyer knows what they are holding when they scan it, the sticker can
 * carry one line naming the marketplace and its order number (`eBay #12-34567`).
 * The code shrinks to `CAPTION_CODE_IN` square and sits centred, and the
 * caption takes the strip under it: plain black bold sans text on white (no
 * opacity, filter or image, so it stays 1-bit like the rest). The font is sized
 * from the caption's length (`stickerCaptionFontPt`, 5-8pt) to stay on one
 * line. If `<Marketplace> #<number>` is too wide even at 5pt the marketplace is
 * dropped and `#<number>` stands alone (`stickerCaptionLine`); only if that is
 * still too wide does it wrap to a second line (never clipped), and the strip
 * is tall enough for two. No caption prints the code full size.
 * The order number comes from a marketplace, so it is escaped as text.
 *
 * ## Many stickers, one print (the Pick List's "Print QR stickers")
 * `buildOrderStickers` lays a run of stickers out as one document, one 1in page
 * each (`break-after: page` on every sticker but the last, so no blank page
 * follows). Each page is the single sticker's markup with its own caption fitted
 * to its own order (type size and wrapping inline on the page); the shop's logo
 * is flattened once (`printOrderStickers`) and the same image sits on every page.
 *
 * ## Nothing in the centre relies on transparency, a CSS filter or dithering
 * A thermal driver is 1-bit and rasterises what Chrome hands it. A transparent
 * image, or any element under a CSS `filter` or opacity, comes out as a solid
 * black box on paper while the print preview composites it correctly (Jason's
 * first real print). Light line-art on a black background does the same even
 * when opaque. So the centre is only ever opaque, and already 1-bit:
 * - **The Mark** (no shop logo, or one that can't be used) is drawn as vector
 *   paths inside the QR's own SVG, black on an explicit white square, the way
 *   `/print/qr` draws its dollar amount as SVG text. No `<img>`.
 * - **A shop logo** is flattened before printing (`flattenLogo`): drawn on a
 *   white canvas at about twice the printed dot size, taken to greyscale,
 *   INVERTED when it is mostly dark (so it prints dark on white), thresholded
 *   to pure black and white (Otsu) and exported as an opaque PNG data URL.
 *   That is the one `<img>` on the page (`printHtmlDocument` waits only for
 *   `document.images`, so an SVG `<image>` could print blank), on a white box,
 *   drawn `image-rendering: pixelated` so it is never resampled.
 *
 * ## Why the fallback is the black Mark
 * The neon logo art dithers to mush on 1-bit; the Mark is one colour. For the
 * same reason the finder pattern's two neon fills print black, as `/print/qr`
 * already does for its own prints.
 *
 * ## The logo's address is untrusted
 * It is a seller-set profile photo, so it is held to `https:` or an inline
 * PNG/JPEG/WebP/GIF, and escaped. Anything else (a `data:image/svg+xml`
 * document runs script) prints the Mark instead. A logo whose host does not
 * allow canvas reads (no CORS) cannot be flattened and prints the Mark.
 */

import { createElement } from "react";
import { BinderFinderPattern } from "@/components/modules/QrCode/finder-patterns";
import { QrCodeSvg, qrCenterBox } from "@/components/modules/QrCode/qr-code-svg";
import { STICKER_1X1 } from "@/lib/shipping/label-formats";
import { printHtmlDocument, type PrintHtmlDocumentOptions } from "./print-html";

/**
 * The frame of NeonBinder's black Mark (`public/logo-mark.svg`), drawn in the
 * QR's own SVG when the shop has no usable logo. The paths are strokes only.
 */
export const STICKER_MARK_VIEWBOX = { x: 58, y: 50, width: 236, height: 260 };

/** The sale QR's own dot settings, copied from `app/print/qr/page.tsx`. */
const DOT_SCALE = 0.85;
const SVG_SIZE = 800;

const INLINE_IMAGE_RE = /^data:image\/(png|jpeg|webp|gif)[;,]/i;

/** Escapes for an attribute value and for text content alike. */
function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The shop's logo when it is a secure link or an inline raster image; `undefined` (print the Mark) otherwise. */
export function stickerLogoSrc(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  if (INLINE_IMAGE_RE.test(raw)) return raw;
  try {
    if (new URL(raw).protocol === "https:") return raw;
  } catch {
    // Not a link at all.
  }
  return undefined;
}

/** The Mark as SVG content, fitted and centred in the square the QR clears, black on an explicit white square. */
function MarkCenter({ x, y, size }: { x: number; y: number; size: number }) {
  const v = STICKER_MARK_VIEWBOX;
  const scale = size / Math.max(v.width, v.height);
  const tx = x + (size - v.width * scale) / 2 - v.x * scale;
  const ty = y + (size - v.height * scale) / 2 - v.y * scale;
  return createElement(
    "g",
    { className: "nb-sticker-mark" },
    createElement("rect", { x, y, width: size, height: size, fill: "#FFFFFF" }),
    createElement(
      "g",
      {
        transform: `translate(${tx} ${ty}) scale(${scale})`,
        fill: "none",
        stroke: "#000000",
        strokeWidth: 15,
        strokeLinecap: "round",
        strokeLinejoin: "round",
      },
      createElement("rect", { x: 88, y: 64, width: 186, height: 232, rx: 18 }),
      createElement("path", { d: "M130 64V296" }),
      createElement("rect", { x: 72, y: 103, width: 44, height: 17, rx: 8.5 }),
      createElement("rect", { x: 72, y: 167, width: 44, height: 17, rx: 8.5 }),
      createElement("rect", { x: 72, y: 230, width: 44, height: 17, rx: 8.5 }),
      createElement("path", { d: "M262 165H245a10 10 0 0 0 0 20H262" }),
    ),
  );
}

const CONTENT_IN = STICKER_1X1.widthIn - STICKER_1X1.paddingIn * 2;

/** The code's side with a caption under it: the content box less the caption strip (two lines of the smallest type, and a hair of air). */
export const CAPTION_CODE_IN = 0.74;
const CAPTION_STRIP_IN = CONTENT_IN - CAPTION_CODE_IN;
/** The caption's type range in points, and the width it may fill. */
const CAPTION_MIN_PT = 5;
const CAPTION_MAX_PT = 8;
const CONTENT_PT = CONTENT_IN * 72;

/** Rough advance of a bold Arial/Helvetica glyph in em, for fitting the line to the width. */
function glyphEm(ch: string): number {
  if (/[0-9#]/.test(ch)) return 0.56;
  if (ch === "-") return 0.33;
  if (ch === " ") return 0.28;
  if (/[A-Z]/.test(ch)) return 0.7;
  return 0.55;
}

/** What the caption names: the marketplace and the order's number on it. */
export interface StickerCaption {
  /** The marketplace's display name, as the Sales row shows it (`eBay`). */
  platform: string;
  /** The marketplace's order number, untrusted. */
  orderNo: string;
}

const squash = (raw: string | undefined) => (raw ?? "").replace(/\s+/g, " ").trim();

/**
 * The type size for one line of text in points: as large as keeps it on one
 * line, between 5 and 8pt. `wraps` when even 5pt is too wide.
 */
export function stickerCaptionFontPt(text: string): { pt: number; wraps: boolean } {
  let em = 0;
  for (const ch of text) em += glyphEm(ch);
  em *= 1.04; // headroom: a different bold sans on another machine runs a little wider
  const fit = Math.floor((CONTENT_PT / em) * 4) / 4;
  if (fit < CAPTION_MIN_PT) return { pt: CAPTION_MIN_PT, wraps: true };
  return { pt: Math.min(CAPTION_MAX_PT, fit), wraps: false };
}

/**
 * The line that prints, and its type. `<Platform> #<order no>` on one line if
 * it fits at 5pt or more; if not, the platform is dropped and `#<order no>`
 * stands alone, fitted the same way; only if that still does not fit does it
 * wrap (the number alone, on two lines). `undefined` when there is no number.
 */
export function stickerCaptionLine(
  caption: StickerCaption | undefined,
): { text: string; pt: number; wraps: boolean } | undefined {
  const orderNo = squash(caption?.orderNo);
  if (!caption || !orderNo) return undefined;
  const platform = squash(caption.platform);
  if (platform) {
    const full = `${platform} #${orderNo}`;
    const font = stickerCaptionFontPt(full);
    if (!font.wraps) return { text: full, ...font };
  }
  const bare = `#${orderNo}`;
  return { text: bare, ...stickerCaptionFontPt(bare) };
}

function stickerCss(caption: { pt: number; wraps: boolean } | undefined): string {
  const side = caption ? CAPTION_CODE_IN : CONTENT_IN;
  return `
      html, body { width: ${STICKER_1X1.widthIn}in; height: ${STICKER_1X1.heightIn}in; overflow: hidden; }
      .nb-sticker {
        box-sizing: border-box;
        width: ${STICKER_1X1.widthIn}in;
        height: ${STICKER_1X1.heightIn}in;
        padding: ${STICKER_1X1.paddingIn}in;
        background: #fff;${caption ? "\n        display: flex;\n        flex-direction: column;\n        align-items: center;" : ""}
      }
      .nb-sticker-code {
        position: relative;
        width: ${side}in;
        height: ${side}in;${caption ? "\n        flex: none;" : ""}
      }
      .nb-sticker-code svg { display: block; width: 100%; height: 100%; }
      /* Thermal is 1-bit: the binder finder pattern's two neon fills print black, as on /print/qr. */
      .nb-sticker-code svg rect[fill="#00D558"], .nb-sticker-code svg rect[fill="#00C2FF"] { fill: #000000 !important; }
      /* The logo is flattened to opaque 1-bit black and white in JS (flattenLogo): no filter, no opacity, no transparency, and never resampled. */
      .nb-sticker-logo { position: absolute; display: block; object-fit: contain; background: #fff; image-rendering: pixelated; }${
        caption
          ? `
      /* The line under the code: plain black bold text on white. It wraps to a second line rather than clip; the strip holds two. */
      .nb-sticker-caption {
        box-sizing: border-box;
        width: ${CONTENT_IN}in;
        height: ${CAPTION_STRIP_IN.toFixed(2)}in;
        padding-top: 0.015in;
        overflow: hidden;
        text-align: center;
        color: #000;
        background: #fff;
        font-family: Arial, Helvetica, system-ui, sans-serif;
        font-weight: 700;
        font-size: ${caption.pt}pt;
        line-height: 1;
        white-space: ${caption.wraps ? "normal" : "nowrap"};
        overflow-wrap: anywhere;
      }`
          : ""
      }`;
}

export interface OrderStickerOptions {
  /** The link the code carries: `scanPageUrl(origin, token)`. */
  url: string;
  /** The shop's logo, as `orderSticker.forSale` returned it. Absent or unusable prints the Mark. */
  logoUrl?: string;
  /**
   * The marketplace and order number printed under the code. Absent, or with no
   * order number, prints the code full size and no text.
   */
  caption?: StickerCaption;
}

type RenderToStaticMarkup = (element: ReturnType<typeof createElement>) => string;

/** One sticker's code (the SVG) and, with a logo, the `<img>` laid over its centre. Shared by the one-sticker and many-sticker pages. */
function stickerCode(url: string, src: string | undefined, renderToStaticMarkup: RenderToStaticMarkup): { svg: string; img: string } {
  const svg = renderToStaticMarkup(
    createElement(QrCodeSvg, {
      data: url,
      size: SVG_SIZE,
      dotShape: "star",
      dotScale: DOT_SCALE,
      finderPattern: BinderFinderPattern,
      // A logo: clear the centre and lay the <img> over it. None: the Mark is drawn in the SVG.
      ...(src
        ? { clearCenter: true }
        : { renderCenter: (box: { x: number; y: number; size: number }) => createElement(MarkCenter, box) }),
    }),
  );
  const { start, size } = qrCenterBox({ data: url });
  const pct = (n: number) => `${(n * 100).toFixed(3)}%`;
  const img = src
    ? `<img class="nb-sticker-logo" src="${escapeAttr(src)}" alt="" ` +
      `style="left:${pct(start)};top:${pct(start)};width:${pct(size)};height:${pct(size)}">`
    : "";
  return { svg, img };
}

/**
 * The sticker as a print document. Async only to keep the React server renderer out of the page's first load.
 * `logoUrl` is printed as it is, so a caller that wants the flattened print passes `flattenLogo`'s result.
 */
export async function buildOrderSticker(options: OrderStickerOptions): Promise<PrintHtmlDocumentOptions> {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { svg, img } = stickerCode(options.url, stickerLogoSrc(options.logoUrl), renderToStaticMarkup);
  const caption = stickerCaptionLine(options.caption);
  return {
    title: "Order QR sticker",
    bodyHtml:
      `<div class="nb-sticker"><div class="nb-sticker-code">${svg}${img}</div>` +
      (caption ? `<div class="nb-sticker-caption">${escapeAttr(caption.text)}</div>` : "") +
      `</div>`,
    css: stickerCss(caption),
    page: { widthIn: STICKER_1X1.widthIn, heightIn: STICKER_1X1.heightIn },
  };
}

/** One sticker of a run: its link and, optionally, its caption. */
export interface OrderStickerPage {
  url: string;
  caption?: StickerCaption;
}

/**
 * The CSS for a run of stickers in one document: the one-sticker rules, with the
 * caption's layout on a modifier class (a page with no caption keeps its code full
 * size) and its type size and wrapping inline on each page, since every caption
 * fits on its own. Each sticker is its own page: `break-after: page` on all but the
 * last, so the roll never feeds a blank sticker at the end. `html, body` carry no
 * fixed height here, or only the first page would show.
 */
function stickersCss(): string {
  return `
      html, body { width: ${STICKER_1X1.widthIn}in; }
      .nb-sticker {
        box-sizing: border-box;
        width: ${STICKER_1X1.widthIn}in;
        height: ${STICKER_1X1.heightIn}in;
        padding: ${STICKER_1X1.paddingIn}in;
        overflow: hidden;
        background: #fff;
        break-after: page;
        page-break-after: always;
        break-inside: avoid;
      }
      .nb-sticker:last-child { break-after: auto; page-break-after: auto; }
      .nb-sticker-captioned { display: flex; flex-direction: column; align-items: center; }
      .nb-sticker-code {
        position: relative;
        width: ${CONTENT_IN}in;
        height: ${CONTENT_IN}in;
      }
      .nb-sticker-captioned .nb-sticker-code { width: ${CAPTION_CODE_IN}in; height: ${CAPTION_CODE_IN}in; flex: none; }
      .nb-sticker-code svg { display: block; width: 100%; height: 100%; }
      /* Thermal is 1-bit: the binder finder pattern's two neon fills print black, as on /print/qr. */
      .nb-sticker-code svg rect[fill="#00D558"], .nb-sticker-code svg rect[fill="#00C2FF"] { fill: #000000 !important; }
      /* The logo is flattened to opaque 1-bit black and white in JS (flattenLogo): no filter, no opacity, no transparency, and never resampled. */
      .nb-sticker-logo { position: absolute; display: block; object-fit: contain; background: #fff; image-rendering: pixelated; }
      /* The line under the code: plain black bold text on white; its size and wrapping are set on each page. */
      .nb-sticker-caption {
        box-sizing: border-box;
        width: ${CONTENT_IN}in;
        height: ${CAPTION_STRIP_IN.toFixed(2)}in;
        padding-top: 0.015in;
        overflow: hidden;
        text-align: center;
        color: #000;
        background: #fff;
        font-family: Arial, Helvetica, system-ui, sans-serif;
        font-weight: 700;
        line-height: 1;
        overflow-wrap: anywhere;
      }`;
}

/**
 * Many stickers as one print document, one 1in page each, in the order given.
 * Each page is the single sticker's markup, with its own caption fitted to its
 * own order. `logoUrl` is shared by every page and printed as it is (pass
 * `flattenLogo`'s result, flattened once).
 */
export async function buildOrderStickers(
  stickers: readonly OrderStickerPage[],
  logoUrl?: string,
): Promise<PrintHtmlDocumentOptions> {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const src = stickerLogoSrc(logoUrl);
  const pages = stickers.map(({ url, caption: asked }) => {
    const { svg, img } = stickerCode(url, src, renderToStaticMarkup);
    const caption = stickerCaptionLine(asked);
    const style = caption ? ` style="font-size:${caption.pt}pt;white-space:${caption.wraps ? "normal" : "nowrap"}"` : "";
    return (
      `<div class="${caption ? "nb-sticker nb-sticker-captioned" : "nb-sticker"}"><div class="nb-sticker-code">${svg}${img}</div>` +
      (caption ? `<div class="nb-sticker-caption"${style}>${escapeAttr(caption.text)}</div>` : "") +
      `</div>`
    );
  });
  return {
    title: "Order QR stickers",
    bodyHtml: pages.join(""),
    css: stickersCss(),
    page: { widthIn: STICKER_1X1.widthIn, heightIn: STICKER_1X1.heightIn },
  };
}

/**
 * The flattened logo's side in pixels. The centre prints about 0.27in wide, so
 * 55-60 dots on a 203 dpi head; draw at twice that, smoothed, then threshold.
 */
const FLAT_SIDE = 120;
const LOGO_LOAD_MS = 4000;

/**
 * Take RGBA pixels (inside `region`, the rest left alone) to pure black and
 * white, in place. Greyscale by luma; when the region is mostly dark (mean luma
 * under mid-grey) invert it, so light line-art on a dark ground prints dark on
 * white; then threshold at Otsu's level. Every pixel ends 0 or 255 and opaque.
 * Returns whether it inverted.
 */
export function flattenPixels(
  data: Uint8ClampedArray,
  width: number,
  region: { x: number; y: number; w: number; h: number },
): { inverted: boolean } {
  const x0 = Math.max(0, Math.floor(region.x));
  const y0 = Math.max(0, Math.floor(region.y));
  const x1 = Math.min(width, Math.ceil(region.x + region.w));
  const y1 = Math.min(Math.floor(data.length / 4 / width), Math.ceil(region.y + region.h));
  const luma = (i: number) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      sum += luma((y * width + x) * 4);
      count++;
    }
  }
  const inverted = count > 0 && sum / count < 128;
  const level = (i: number) => {
    const l = Math.round(luma(i));
    return inverted ? 255 - l : l;
  };
  const histogram = new Array<number>(256).fill(0);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) histogram[level((y * width + x) * 4)]++;
  // Otsu: the level that best separates the two humps of the histogram.
  let weighted = 0;
  for (let t = 0; t < 256; t++) weighted += t * histogram[t];
  let below = 0;
  let belowSum = 0;
  let best = -1;
  let threshold = 127;
  for (let t = 0; t < 256; t++) {
    below += histogram[t];
    if (below === 0) continue;
    const above = count - below;
    if (above === 0) break;
    belowSum += t * histogram[t];
    const between = below * above * (belowSum / below - (weighted - belowSum) / above) ** 2;
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  for (let y = 0; y < data.length / 4 / width; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const inside = x >= x0 && x < x1 && y >= y0 && y < y1;
      const v = inside && level(i) <= threshold ? 0 : 255;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  return { inverted };
}

/**
 * The shop's logo as an opaque, 1-bit PNG data URL: white fill first, the image
 * drawn contained on it, then `flattenPixels`. `undefined` (print the Mark) for
 * an address that isn't allowed, that fails or stalls loading, or whose host
 * taints the canvas.
 */
export async function flattenLogo(raw: string | undefined): Promise<string | undefined> {
  const src = stickerLogoSrc(raw);
  if (!src) return undefined;
  try {
    const img = await loadImage(src);
    const canvas = document.createElement("canvas");
    canvas.width = FLAT_SIDE;
    canvas.height = FLAT_SIDE;
    const ctx = canvas.getContext("2d");
    if (!ctx || !img.naturalWidth || !img.naturalHeight) return undefined;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, FLAT_SIDE, FLAT_SIDE);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    const fit = Math.min(FLAT_SIDE / img.naturalWidth, FLAT_SIDE / img.naturalHeight);
    const w = img.naturalWidth * fit;
    const h = img.naturalHeight * fit;
    const x = (FLAT_SIDE - w) / 2;
    const y = (FLAT_SIDE - h) / 2;
    ctx.drawImage(img, x, y, w, h);
    const pixels = ctx.getImageData(0, 0, FLAT_SIDE, FLAT_SIDE); // throws on a tainted canvas
    flattenPixels(pixels.data, FLAT_SIDE, { x, y, w, h });
    ctx.putImageData(pixels, 0, 0);
    return canvas.toDataURL("image/png");
  } catch {
    return undefined;
  }
}

/** Load an image for the canvas; rejects on an error or a stall. `crossOrigin` lets a CORS-enabled host be read back. */
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const probe = new Image();
    const timer = window.setTimeout(() => reject(new Error("logo load timed out")), LOGO_LOAD_MS);
    probe.onload = () => {
      window.clearTimeout(timer);
      resolve(probe);
    };
    probe.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error("logo failed to load"));
    };
    if (!INLINE_IMAGE_RE.test(src)) probe.crossOrigin = "anonymous";
    probe.src = src;
  });
}

/** Build the sticker and open the print dialog for it. A logo that can't be flattened prints the Mark. */
export async function printOrderSticker(options: OrderStickerOptions): Promise<void> {
  const logoUrl = await flattenLogo(options.logoUrl);
  await printHtmlDocument(await buildOrderSticker({ url: options.url, logoUrl, caption: options.caption }));
}

/**
 * Build every sticker as one document and open one print dialog for it. The
 * shop's logo is flattened once and shared; one that can't be flattened prints
 * the Mark. Nothing to print opens no dialog.
 */
export async function printOrderStickers(stickers: readonly OrderStickerPage[], logoUrl?: string): Promise<void> {
  if (stickers.length === 0) return;
  const flat = await flattenLogo(logoUrl);
  await printHtmlDocument(await buildOrderStickers(stickers, flat));
}
