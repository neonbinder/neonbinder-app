import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import jsQR from "jsqr";
import qrcode from "qrcode-generator";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BinderFinderPattern } from "@/components/modules/QrCode/finder-patterns";
import { QrCodeSvg, qrModuleCount } from "@/components/modules/QrCode/qr-code-svg";
import { PRICE_STICKER_EC, stickerUrl } from "@/lib/sale/sticker-link";
import { buildDocument, printHtmlDocument } from "./print-html";
import { stickerCaptionFontPt } from "./order-sticker-html";
import { buildPriceStickers, CAPTION_FLOOR_PT, printPriceStickers } from "./price-sticker-html";

/**
 * NEO-831 — the price sticker: `/print/qr`'s code, 0.84in at the top of a 1in
 * page, with the card's whole-dollar price in the middle in the caption's
 * Arial and the caption under it (the layout Jason approved on paper).
 */

vi.mock("./print-html", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./print-html")>()),
  printHtmlDocument: vi.fn(async () => {}),
}));

afterEach(() => vi.clearAllMocks());

const URLS = [
  stickerUrl("cards", "AbCdEfGhIjKl"),
  stickerUrl("slabsandwax1", "Zy_x-wVu9876"),
  stickerUrl("midwestcardcollector", "Ab3dE5gH7jK9"),
];
const PRICES = [3, 25, 125, 1250];

const MARGIN = 2;
const SIZE = 800;
const CENTER_SIZE = 0.3; // QrCodeSvg's default, the one /print/qr draws with
const pathCount = (svg: string) => (svg.match(/<path/g) ?? []).length;
const svgOf = (bodyHtml: string) => /<svg[\s\S]*?<\/svg>/.exec(bodyHtml)?.[0] ?? "";

/** The code as `/print/qr` draws it, with no centre. */
function plainSvg(url: string): string {
  return renderToStaticMarkup(
    createElement(QrCodeSvg, {
      data: url,
      size: SIZE,
      dotShape: "star",
      dotScale: 0.85,
      finderPattern: BinderFinderPattern,
      errorCorrectionLevel: PRICE_STICKER_EC,
    }),
  );
}

/** Whether module (row, col) is one `QrCodeSvg` clears for its centre: the rule it applies to each dot's centre. */
function inCentre(count: number): (row: number, col: number) => boolean {
  const cell = SIZE / (count + MARGIN * 2);
  const content = count * cell;
  const start = MARGIN * cell + (content - content * CENTER_SIZE) / 2;
  const end = start + content * CENTER_SIZE;
  return (row, col) => {
    const cx = (col + MARGIN + 0.5) * cell;
    const cy = (row + MARGIN + 0.5) * cell;
    return cx >= start && cx <= end && cy >= start && cy <= end;
  };
}

/** jsQR on the code's matrix drawn at 6px a module, the centre cleared as the sticker clears it (or not at all). */
function decodes(url: string, cleared: boolean): boolean {
  const qr = qrcode(0, PRICE_STICKER_EC);
  qr.addData(url);
  qr.make();
  const count = qr.getModuleCount();
  const clear = inCentre(count);
  const scale = 6;
  const side = (count + MARGIN * 2) * scale;
  const px = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (!qr.isDark(r, c) || (cleared && clear(r, c))) continue;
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

/** Dark data modules the centre clears (none sit in a finder zone at these sizes). */
function darkInCentre(url: string): number {
  const qr = qrcode(0, PRICE_STICKER_EC);
  qr.addData(url);
  qr.make();
  const count = qr.getModuleCount();
  const clear = inCentre(count);
  let n = 0;
  for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) if (qr.isDark(r, c) && clear(r, c)) n++;
  return n;
}

describe("one price sticker", () => {
  it.each(URLS.flatMap((url) => PRICES.map((p) => [url, p] as const)))("%s at $%i decodes with its centre cleared and draws the price", async (url, dollars) => {
    const doc = await buildPriceStickers([{ url, dollars, caption: "#38 Griffey" }]);
    const svg = svgOf(doc.bodyHtml);
    expect(decodes(url, true)).toBe(true);
    // The centre clears exactly what /print/qr's default centre clears, and the text is the price as QrCodeSvg draws it.
    expect(pathCount(plainSvg(url)) - pathCount(svg)).toBe(darkInCentre(url));
    expect(svg).toContain(`>${dollars}</tspan>`);
  });

  it("is the short link at level H, the code /print/qr draws", async () => {
    expect(PRICE_STICKER_EC).toBe("H");
    for (const url of URLS) {
      expect(url).toMatch(/^https:\/\/neonbinder\.io\/s\/[A-Za-z0-9_-]{12}$/);
      const svg = svgOf((await buildPriceStickers([{ url, dollars: 25, caption: "x" }])).bodyHtml);
      expect(svg.startsWith('<svg viewBox="0 0 800 800" width="800" height="800"')).toBe(true);
    }
  });

  it("sets the price in the caption's Arial, with no embedded font", async () => {
    const doc = await buildPriceStickers([{ url: URLS[0], dollars: 25, caption: "x" }]);
    expect(doc.css).toContain(".nb-sticker-code svg text { font-family: Arial, Helvetica, system-ui, sans-serif !important; }");
    expect(doc.css).toContain("font-family: Arial, Helvetica, system-ui, sans-serif;\n        font-weight: 700;");
    expect(doc.css).not.toContain("@font-face");
    expect(doc.css).not.toContain("Lexend");
  });

  it("prints the finder pattern's neon fills black", async () => {
    const doc = await buildPriceStickers([{ url: URLS[0], dollars: 25, caption: "x" }]);
    expect(doc.css).toContain('rect[fill="#00D558"], .nb-sticker-code svg rect[fill="#00C2FF"] { fill: #000000 !important; }');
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
      expect(decodes(url, false)).toBe(true);
    }
  });

  it("lays the code 0.84in square at the top of the 1in page, at least 4 printer dots a module", async () => {
    const doc = await buildPriceStickers([{ url: URLS[0], dollars: 25, caption: "#38 Griffey" }]);
    expect(doc.css).toMatch(/\.nb-sticker-code \{ width: 0\.84in; height: 0\.84in; \}/);
    expect(doc.css).toMatch(/\.nb-sticker \{[^}]*width: 1in;[^}]*height: 1in;[^}]*flex-direction: column;[^}]*align-items: center;/);
    for (const url of URLS) {
      const modules = qrModuleCount({ data: url, errorCorrectionLevel: PRICE_STICKER_EC });
      expect((0.84 * 203) / modules).toBeGreaterThanOrEqual(4);
    }
  });

  it("prints the caption as the line under the code, escaped, in the order sticker's face and fitted size", async () => {
    const doc = await buildPriceStickers([{ url: URLS[0], dollars: 5, caption: "  #38   <b>Griffey</b> " }]);
    const text = "#38 <b>Griffey</b>";
    expect(doc.bodyHtml).toContain(`<div class="nb-sticker-caption" style="font-size:${stickerCaptionFontPt(text).pt}pt">#38 &lt;b&gt;Griffey&lt;/b&gt;</div>`);
    expect(doc.bodyHtml).not.toContain("<b>");
    expect(doc.css).toMatch(/\.nb-sticker-caption \{[^}]*margin-top: 0\.02in;[^}]*font-weight: 700;[^}]*line-height: 1;/);
    // The caption comes after the code, in the same page.
    expect(doc.bodyHtml.indexOf("</svg>")).toBeLessThan(doc.bodyHtml.indexOf("nb-sticker-caption"));
  });

  it("sets the caption on one line that never wraps", async () => {
    const doc = await buildPriceStickers([{ url: URLS[0], dollars: 5, caption: "#38 Griffey" }]);
    expect(doc.css).toContain("white-space: nowrap;");
    expect(doc.css).not.toContain("white-space: normal");
    expect(doc.css).not.toContain("overflow-wrap");
  });

  it("never sets a caption smaller than a 20-character caption needs, 4.25pt", async () => {
    expect(CAPTION_FLOOR_PT).toBe(4.25);
    expect(stickerCaptionFontPt("W".repeat(20))).toEqual({ pt: 4.25, wraps: false });
    const captions = ["", "x", "#38 Griffey", "Gold /50", "WWWWWWWWWWWWWWWWWWWW", "iiiiiiiiiiiiiiiiiiii", "Dugout Collection 38", "#RC-1234 Wolfeschlegelsteinhausenbergerdorff"];
    for (const caption of captions.filter(Boolean)) {
      const doc = await buildPriceStickers([{ url: URLS[0], dollars: 5, caption }]);
      const pt = Number(/font-size:([\d.]+)pt/.exec(doc.bodyHtml)?.[1]);
      expect(pt).toBeGreaterThanOrEqual(CAPTION_FLOOR_PT);
      expect(pt).toBe(Math.max(stickerCaptionFontPt(caption).pt, CAPTION_FLOOR_PT));
    }
  });

  it("keeps a caption the fit would set larger than the floor at its fitted size", async () => {
    const doc = await buildPriceStickers([{ url: URLS[0], dollars: 5, caption: "Gold /50" }]);
    const fitted = stickerCaptionFontPt("Gold /50").pt;
    expect(fitted).toBeGreaterThan(CAPTION_FLOOR_PT);
    expect(doc.bodyHtml).toContain(`font-size:${fitted}pt`);
  });

  it("prints no caption line for an empty caption", async () => {
    const doc = await buildPriceStickers([{ url: URLS[0], dollars: 5, caption: "   " }]);
    expect(doc.bodyHtml).not.toContain("nb-sticker-caption");
  });

  it("carries no logo and no Mark, and no <img>", async () => {
    const doc = await buildPriceStickers([{ url: URLS[0], dollars: 5, caption: "x" }]);
    expect(doc.bodyHtml).not.toContain("<img");
    expect(doc.bodyHtml).not.toContain("nb-sticker-mark");
  });
});

describe("a run", () => {
  it("is one 1in page per sticker, in order, titled for the print frame", async () => {
    const doc = await buildPriceStickers(URLS.map((url, i) => ({ url, dollars: i === 1 ? undefined : 10 + i, caption: `#${i + 1} Name` })));
    expect(doc.title).toBe("Price QR stickers");
    expect(doc.page).toEqual({ widthIn: 1, heightIn: 1 });
    expect(doc.bodyHtml.match(/class="nb-sticker"/g)).toHaveLength(3);
    expect(doc.bodyHtml.indexOf("#1 Name")).toBeLessThan(doc.bodyHtml.indexOf("#2 Name"));
    expect(doc.bodyHtml.indexOf("#2 Name")).toBeLessThan(doc.bodyHtml.indexOf("#3 Name"));
    expect(doc.css).toContain(".nb-sticker:last-child { break-after: auto; page-break-after: auto; }");
    const html = buildDocument(doc);
    expect(html).toMatch(/@page\s*\{\s*size: 1in 1in;\s*margin: 0;/);
  });

  it("opens one print dialog and fetches no font", async () => {
    await printPriceStickers([{ url: URLS[0], dollars: 5, caption: "x" }]);
    expect(printHtmlDocument).toHaveBeenCalledTimes(1);
    const doc = vi.mocked(printHtmlDocument).mock.calls[0][0];
    expect(doc.css).not.toContain("@font-face");
  });

  it("opens no dialog for no stickers", async () => {
    await printPriceStickers([]);
    expect(printHtmlDocument).not.toHaveBeenCalled();
  });
});
