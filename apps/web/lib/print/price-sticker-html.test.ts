import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import jsQR from "jsqr";
import qrcode from "qrcode-generator";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BinderFinderPattern } from "@/components/modules/QrCode/finder-patterns";
import { QrCodeSvg, qrModuleCount } from "@/components/modules/QrCode/qr-code-svg";
import { PRICE_STICKER_EC } from "@/lib/sale/sticker-link";
import { buildDocument, printHtmlDocument } from "./print-html";
import { embeddedQrFontCss } from "@/app/print/qr/embedded-font";
import { PRINTER_DPI } from "./order-sticker-html";
import { buildPriceStickers, printPriceStickers } from "./price-sticker-html";
import { priceZoneModules } from "./qr-price-zone";

/**
 * NEO-831 — the price sticker: the order sticker's 1in page with the card's
 * whole-dollar price in the middle of the code, in the dollar-value QR's font.
 */

vi.mock("./print-html", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./print-html")>()),
  printHtmlDocument: vi.fn(async () => {}),
}));
vi.mock("@/app/print/qr/embedded-font", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/print/qr/embedded-font")>()),
  embeddedQrFontCss: vi.fn(async () => "@font-face { font-family: 'Lexend'; src: url(data:font/woff2;base64,AAAA); }"),
}));

afterEach(() => vi.clearAllMocks());

const URLS = [
  "https://neonbinder.io/u/cards/sale?sku=AbCdEfGhIjKl",
  "https://neonbinder.io/u/slabsandwax1/sale?sku=Zy_x-wVu9876",
  "https://neonbinder.io/u/midwestcardcollector/sale?sku=Zy_x-wVu9876",
];
const PRICES = [3, 25, 125, 1250];

const MARGIN = 2;
const pathCount = (svg: string) => (svg.match(/<path/g) ?? []).length;
const svgOf = (bodyHtml: string) => /<svg[\s\S]*?<\/svg>/.exec(bodyHtml)?.[0] ?? "";
const inchesOf = (declarations: string, name: string) => Number(new RegExp(`(?:^|[;\\s"])${name}:\\s*(-?[\\d.]+)in`).exec(declarations)?.[1]);

/** The plain code (no centre), for counting what the centre cleared. */
function plainSvg(url: string): string {
  return renderToStaticMarkup(
    createElement(QrCodeSvg, {
      data: url,
      size: 800,
      dotShape: "star",
      dotScale: 0.85,
      finderPattern: BinderFinderPattern,
      errorCorrectionLevel: PRICE_STICKER_EC,
    }),
  );
}

/** jsQR on the code's matrix drawn at 6px a module, the zone cleared as the sticker clears it. */
function decodes(url: string, zoneModules: number): boolean {
  const qr = qrcode(0, PRICE_STICKER_EC);
  qr.addData(url);
  qr.make();
  const count = qr.getModuleCount();
  const scale = 6;
  const side = (count + MARGIN * 2) * scale;
  const px = new Uint8ClampedArray(side * side * 4).fill(255);
  const lo = (count - zoneModules) / 2;
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      const inZone = zoneModules > 0 && r >= lo && r < lo + zoneModules && c >= lo && c < lo + zoneModules;
      if (!qr.isDark(r, c) || inZone) continue;
      for (let y = 0; y < scale; y++) {
        for (let x = 0; x < scale; x++) {
          const i = (((r + MARGIN) * scale + y) * side + (c + MARGIN) * scale + x) * 4;
          px[i] = px[i + 1] = px[i + 2] = 0;
        }
      }
    }
  }
  return jsQR(px, side, side)?.data === url;
}

/** Dark data modules inside the zone: the dots the centre must clear (the finder zones hold none for these sizes). */
function darkInZone(url: string, zoneModules: number): number {
  const qr = qrcode(0, PRICE_STICKER_EC);
  qr.addData(url);
  qr.make();
  const count = qr.getModuleCount();
  const lo = (count - zoneModules) / 2;
  let n = 0;
  for (let r = lo; r < lo + zoneModules; r++) for (let c = lo; c < lo + zoneModules; c++) if (qr.isDark(r, c)) n++;
  return n;
}

describe("one price sticker", () => {
  it.each(URLS.flatMap((url) => PRICES.map((p) => [url, p] as const)))("%s at $%i decodes with its centre cleared and draws the price", async (url, dollars) => {
    const doc = await buildPriceStickers([{ url, dollars, caption: "#38 Griffey" }]);
    const svg = svgOf(doc.bodyHtml);
    const { zoneModules } = priceZoneModules(url, PRICE_STICKER_EC);
    expect(decodes(url, zoneModules)).toBe(true);
    // The centre clears exactly the sized square, and the text is the price as QrCodeSvg draws it.
    expect(pathCount(plainSvg(url)) - pathCount(svg)).toBe(darkInZone(url, zoneModules));
    expect(svg).toContain(`>${dollars}</tspan>`);
    expect(svg).toContain('font-family="Lexend, sans-serif"');
  });

  it("draws the dollar sign for up to three digits and not for four, as the dollar-value code does", async () => {
    const three = svgOf((await buildPriceStickers([{ url: URLS[0], dollars: 125, caption: "x" }])).bodyHtml);
    const four = svgOf((await buildPriceStickers([{ url: URLS[0], dollars: 1250, caption: "x" }])).bodyHtml);
    expect(three).toContain(">$</tspan>");
    expect(four).not.toContain(">$</tspan>");
  });

  it("prints the code whole, with nothing cleared and no text, when it has no price", async () => {
    for (const url of URLS) {
      const doc = await buildPriceStickers([{ url, caption: "#38 Griffey" }]);
      const svg = svgOf(doc.bodyHtml);
      expect(svg).toBe(plainSvg(url));
      expect(svg).not.toContain("<text");
      expect(decodes(url, 0)).toBe(true);
    }
  });

  it("sizes the code in whole printer dots, at least 4 a module, for every link", async () => {
    for (const url of URLS) {
      for (const dollars of [undefined, 25]) {
        const doc = await buildPriceStickers([{ url, dollars, caption: "#38 Griffey" }]);
        const side = inchesOf(doc.bodyHtml, "width") * PRINTER_DPI;
        const modules = qrModuleCount({ data: url, errorCorrectionLevel: PRICE_STICKER_EC });
        expect(Math.abs(side - Math.round(side))).toBeLessThan(0.01);
        expect(Math.round(side) % modules).toBe(0);
        expect(Math.round(side) / modules).toBeGreaterThanOrEqual(4);
      }
    }
  });

  it("prints the caption as the line under the code, escaped", async () => {
    const doc = await buildPriceStickers([{ url: URLS[0], dollars: 5, caption: "  #38   <b>Griffey</b> " }]);
    expect(doc.bodyHtml).toContain('class="nb-sticker-caption"');
    expect(doc.bodyHtml).toContain("#38 &lt;b&gt;Griffey&lt;/b&gt;");
    expect(doc.bodyHtml).not.toContain("<b>");
  });

  it("wraps a caption too long for one line at 4pt rather than clipping it", async () => {
    const doc = await buildPriceStickers([{ url: URLS[0], dollars: 5, caption: "#RC-1234 Wolfeschlegelsteinhausenbergerdorff" }]);
    expect(doc.bodyHtml).toContain("white-space:normal");
    expect(doc.bodyHtml).toContain("font-size:4pt");
  });

  it("carries no logo and no Mark, and no <img>", async () => {
    const doc = await buildPriceStickers([{ url: URLS[0], dollars: 5, caption: "x" }]);
    expect(doc.bodyHtml).not.toContain("<img");
    expect(doc.bodyHtml).not.toContain("nb-sticker-mark");
  });
});

describe("a run", () => {
  it("is one 1in page per sticker, in order, through the order sticker's own css and buildDocument", async () => {
    const doc = await buildPriceStickers(
      URLS.map((url, i) => ({ url, dollars: i === 1 ? undefined : 10 + i, caption: `#${i + 1} Name` })),
      "@font-face { font-family: 'Lexend'; }",
    );
    expect(doc.page).toEqual({ widthIn: 1, heightIn: 1 });
    expect(doc.bodyHtml.match(/class="nb-sticker"/g)).toHaveLength(3);
    expect(doc.bodyHtml.indexOf("#1 Name")).toBeLessThan(doc.bodyHtml.indexOf("#2 Name"));
    expect(doc.css).toContain("@font-face { font-family: 'Lexend'; }");
    expect(doc.css).toContain(".nb-sticker:last-child { break-after: auto; page-break-after: auto; }");
    const html = buildDocument(doc);
    expect(html).toMatch(/@page\s*\{\s*size: 1in 1in;\s*margin: 0;/);
  });

  it("opens one print dialog with the dollar-value QR's font embedded when a price is drawn", async () => {
    await printPriceStickers([{ url: URLS[0], dollars: 5, caption: "x" }]);
    expect(embeddedQrFontCss).toHaveBeenCalledTimes(1);
    expect(printHtmlDocument).toHaveBeenCalledTimes(1);
    const doc = vi.mocked(printHtmlDocument).mock.calls[0][0];
    expect(doc.css).toContain("font-family: 'Lexend'");
  });

  it("fetches no font for a run with no price, and opens no dialog for no stickers", async () => {
    await printPriceStickers([{ url: URLS[0], caption: "x" }]);
    expect(embeddedQrFontCss).not.toHaveBeenCalled();
    expect(printHtmlDocument).toHaveBeenCalledTimes(1);
    vi.clearAllMocks();
    await printPriceStickers([]);
    expect(printHtmlDocument).not.toHaveBeenCalled();
  });
});
