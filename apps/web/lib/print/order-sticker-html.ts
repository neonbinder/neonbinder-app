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
      /* The logo is flattened to opaque 1-bit black and white in JS (flattenLogo): no filter, no opacity, no transparency, and never resampled. */
      .nb-sticker-logo { position: absolute; display: block; object-fit: contain; background: #fff; image-rendering: pixelated; }`;

export interface OrderStickerOptions {
  /** The link the code carries: `scanPageUrl(origin, token)`. */
  url: string;
  /** The shop's logo, as `orderSticker.forSale` returned it. Absent or unusable prints the Mark. */
  logoUrl?: string;
}

/**
 * The sticker as a print document. Async only to keep the React server renderer out of the page's first load.
 * `logoUrl` is printed as it is, so a caller that wants the flattened print passes `flattenLogo`'s result.
 */
export async function buildOrderSticker(options: OrderStickerOptions): Promise<PrintHtmlDocumentOptions> {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const src = stickerLogoSrc(options.logoUrl);
  const svg = renderToStaticMarkup(
    createElement(QrCodeSvg, {
      data: options.url,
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
  const { start, size } = qrCenterBox({ data: options.url });
  const pct = (n: number) => `${(n * 100).toFixed(3)}%`;
  const img = src
    ? `<img class="nb-sticker-logo" src="${escapeAttr(src)}" alt="" ` +
      `style="left:${pct(start)};top:${pct(start)};width:${pct(size)};height:${pct(size)}">`
    : "";
  return {
    title: "Order QR sticker",
    bodyHtml: `<div class="nb-sticker"><div class="nb-sticker-code">${svg}${img}</div></div>`,
    css: STICKER_CSS,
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
  await printHtmlDocument(await buildOrderSticker({ url: options.url, logoUrl }));
}
