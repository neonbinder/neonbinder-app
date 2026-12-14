/**
 * NEO-810 — the order sticker's QR code read as a grid of thermal printer dots,
 * from the print document's markup (a printed page has no accessibility tree:
 * its markup is what reaches the printer).
 *
 * The 1in sticker prints on a 203 dpi thermal head, one 1-bit dot each. A code
 * whose module is not a whole number of dots is resampled by the driver, so its
 * modules come out uneven and a phone misreads it (Jason's first real print). So
 * the code's box (`div.nb-sticker-code`, absolutely positioned, its width and
 * height in inches) must be a whole number of dots on each side, those dots must
 * split evenly into the SVG's modules (quiet zone included, as the SVG draws
 * it), and a module must be at least 4 dots to scan off real paper.
 *
 * `stickerCodeGrid` only parses (no page, no locator); `expectCodeOnWholeDots`
 * asserts on it, for the one-sticker print (tests/labels/order-sticker.ts
 * `printOrderSticker`) and, page by page, for a run (support/order-stickers.ts
 * `expectStickerPagesOnWholeDots`).
 */
import { expect } from "@playwright/test";
import qrcode from "qrcode-generator";

/** The thermal head's resolution, dots to the inch: a property of the printer, not of the app. */
export const PRINTER_DPI = 203;

/**
 * How close to a whole number of dots a side may read and still be whole. The
 * box is written to 5 decimals of an inch, so a side that IS whole reads within
 * half that last digit: 203 x 0.000005 = 0.001015 dots. A side sized in inches
 * (or at another dpi) is off by hundredths of a dot or more.
 */
export const WHOLE_DOT_TOLERANCE = PRINTER_DPI * 0.000005;

/** The quiet zone the sticker's code is drawn with, in modules a side (qr-code-svg.tsx `margin`). */
export const STICKER_QUIET_ZONE = 2;

/** One printed code: its box in inches and printer dots, and its SVG grid in modules. */
export interface StickerCodeGrid {
  widthIn: number;
  heightIn: number;
  /** The box's sides in printer dots, unrounded. */
  widthDots: number;
  heightDots: number;
  /** The SVG's viewBox side, in SVG units. */
  viewBoxSide: number;
  /** One module's side in SVG units: the top-left finder body is 7 modules square. */
  cell: number;
  /** The quiet zone the SVG draws, in modules (the top-left finder's left edge over one module), unrounded. */
  marginModules: number;
  /** Modules across the whole SVG, quiet zone included (`viewBoxSide / cell`), unrounded. */
  modules: number;
}

/** A length in inches from one declaration (`width:0.65025in`) of a declaration block or `style` attribute. */
function inchesOf(declarations: string, property: "width" | "height"): number {
  const m = new RegExp(`(?:^|[;{\\s])${property}\\s*:\\s*([\\d.]+)in\\b`).exec(declarations);
  if (!m) throw new Error(`The code box declares no ${property} in inches: ${declarations.trim()}`);
  return Number(m[1]);
}

/** An attribute's number off one tag (the leading space keeps `width` from matching `stroke-width`). */
function numberAttr(tag: string, name: string): number | null {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? Number(m[1]) : null;
}

/**
 * Read one printed code: `codeBox` is the code box's declarations (the
 * one-sticker document's `.nb-sticker-code { ... }` rule, or a run page's
 * `style` attribute on `div.nb-sticker-code`); `codeMarkup` is markup holding the
 * code's `<svg>` (its first `<svg>` is the code).
 *
 * The module size comes from what the SVG draws: the binder finder's body is a
 * square `#00D558` rect 7 modules a side (the rings beside it are not square),
 * the top-left one sits `margin` modules in, and the viewBox's side over one
 * module is the module count, quiet zone included.
 */
export function stickerCodeGrid(codeBox: string, codeMarkup: string): StickerCodeGrid {
  const widthIn = inchesOf(codeBox, "width");
  const heightIn = inchesOf(codeBox, "height");
  const svg = /<svg\b[^>]*>[\s\S]*?<\/svg>/i.exec(codeMarkup)?.[0];
  if (!svg) throw new Error("No <svg> in the code's markup");
  const viewBox = /\sviewBox="([^"]*)"/.exec(svg)?.[1]?.trim().split(/[\s,]+/).map(Number);
  if (!viewBox || viewBox.length !== 4) throw new Error("The code's <svg> has no viewBox");
  const [, , vbWidth, vbHeight] = viewBox;
  if (vbWidth !== vbHeight) throw new Error(`The code's viewBox is not square: ${vbWidth} x ${vbHeight}`);
  const bodies = [...svg.matchAll(/<rect\b[^>]*>/gi)]
    .map((m) => m[0])
    .filter((tag) => /\sfill="#00D558"/i.test(tag))
    .map((tag) => ({ x: numberAttr(tag, "x"), y: numberAttr(tag, "y"), w: numberAttr(tag, "width"), h: numberAttr(tag, "height") }))
    .filter((r): r is { x: number; y: number; w: number; h: number } => r.x !== null && r.y !== null && r.w !== null && r.w === r.h);
  if (bodies.length === 0) throw new Error("No finder body (a square #00D558 rect) in the code's <svg>");
  const topLeft = bodies.reduce((a, b) => (b.x + b.y < a.x + a.y ? b : a));
  const cell = topLeft.w / 7;
  return {
    widthIn,
    heightIn,
    widthDots: widthIn * PRINTER_DPI,
    heightDots: heightIn * PRINTER_DPI,
    viewBoxSide: vbWidth,
    cell,
    marginModules: topLeft.x / cell,
    modules: vbWidth / cell,
  };
}

/**
 * Modules across a code for `data` at error correction `level`, with the
 * sticker's quiet zone, from the same `qrcode-generator` the app draws with
 * (type 0: the smallest version that holds the data).
 */
export function qrModulesAt(data: string, level: "L" | "M" | "Q" | "H"): number {
  const qr = qrcode(0, level);
  qr.addData(data);
  qr.make();
  return qr.getModuleCount() + STICKER_QUIET_ZONE * 2;
}

/**
 * The printed code lands on the printer's dot grid and is drawn at level Q:
 *  - its box is square and a whole number of 203 dpi dots a side (within
 *    `WHOLE_DOT_TOLERANCE`, the box being written to 5 decimals of an inch);
 *  - the SVG draws a whole number of modules with a 2-module quiet zone, and the
 *    dots split evenly into them, so every module is the same whole number of dots;
 *  - a module is at least 4 dots (a smaller one does not scan off real paper);
 *  - the module count is the one `link` makes at error correction Q (the sale
 *    QR's H makes a bigger code with smaller modules: 45 to Q's 41 for today's
 *    links), so a sticker drawn at another level fails here.
 * `link` is what the code decoded to. Returns the grid for the caller's messages.
 */
export function expectCodeOnWholeDots(codeBox: string, codeMarkup: string, link: string, label = "the sticker"): StickerCodeGrid {
  const grid = stickerCodeGrid(codeBox, codeMarkup);
  const { widthDots, heightDots, modules, marginModules } = grid;
  expect(grid.widthIn, `${label}'s code box is square`).toBe(grid.heightIn);
  expect(Math.abs(widthDots - Math.round(widthDots)), `${label}'s code is a whole number of printer dots wide (${widthDots})`).toBeLessThanOrEqual(WHOLE_DOT_TOLERANCE);
  expect(Math.abs(heightDots - Math.round(heightDots)), `${label}'s code is a whole number of printer dots high (${heightDots})`).toBeLessThanOrEqual(WHOLE_DOT_TOLERANCE);
  expect(Math.abs(modules - Math.round(modules)), `${label}'s SVG is a whole number of modules (${modules})`).toBeLessThan(1e-6);
  expect(Math.abs(marginModules - STICKER_QUIET_ZONE), `${label}'s SVG draws a ${STICKER_QUIET_ZONE}-module quiet zone (${marginModules})`).toBeLessThan(1e-6);
  const dots = Math.round(widthDots);
  const count = Math.round(modules);
  expect(dots % count, `${label}'s ${dots} dots split evenly into its ${count} modules`).toBe(0);
  expect(dots / count, `${label}'s module is at least 4 printer dots`).toBeGreaterThanOrEqual(4);
  expect(count, `${label}'s code is drawn at error correction Q for its link`).toBe(qrModulesAt(link, "Q"));
  return grid;
}
