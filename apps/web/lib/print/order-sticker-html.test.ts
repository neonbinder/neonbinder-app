import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BinderFinderPattern } from "@/components/modules/QrCode/finder-patterns";
import { QrCodeSvg, qrCenterBox } from "@/components/modules/QrCode/qr-code-svg";
import { STICKER_1X1 } from "@/lib/shipping/label-formats";
import { buildDocument, printHtmlDocument } from "./print-html";
import {
  buildOrderSticker,
  buildOrderStickers,
  CAPTION_CODE_IN,
  flattenLogo,
  flattenPixels,
  printOrderSticker,
  printOrderStickers,
  stickerCaptionFontPt,
  stickerCaptionLine,
  stickerLogoSrc,
} from "./order-sticker-html";

/**
 * NEO-810 — the order QR sticker: a 1 inch square thermal page, drawn the way
 * /print/qr draws the sale QR, with the shop's logo (else the Mark) in the
 * middle, and an optional line of text (marketplace and order number) under it.
 */

vi.mock("./print-html", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./print-html")>()),
  printHtmlDocument: vi.fn(async () => {}),
}));

const URL_ = "https://neonbinder.io/track/AbCdEfGhIjKlMnOpQrStUv";
const LOGO = "https://storage.example/shop.png";
const PNG = "data:image/png;base64,iVBORw0KGgo=";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the sticker's page", () => {
  it("is a 1in square with no margin, handed to the printer as it is (square is never turned)", async () => {
    const doc = await buildOrderSticker({ url: URL_ });
    expect(doc.page).toEqual({ widthIn: 1, heightIn: 1 });
    expect(STICKER_1X1).toMatchObject({ widthIn: 1, heightIn: 1, paddingIn: 0.05 });
    const html = buildDocument(doc);
    expect(html).toMatch(/@page\s*\{\s*size: 1in 1in;\s*margin: 0;/);
    expect(html).not.toContain("nb-print-turned");
    expect(html).toMatch(/html, body \{ width: 1in; height: 1in; overflow: hidden; \}/);
  });

  it("pads the code 0.05in off every edge", async () => {
    const { css } = await buildOrderSticker({ url: URL_ });
    expect(css).toContain("padding: 0.05in;");
    expect(css).toContain("width: 0.9in;");
    expect(css).toContain("height: 0.9in;");
  });

  it("carries no text at all when it has no caption", async () => {
    for (const caption of [undefined, { platform: "eBay", orderNo: "" }, { platform: "eBay", orderNo: "   " }]) {
      const { bodyHtml, css } = await buildOrderSticker({ url: URL_, logoUrl: LOGO, caption });
      expect(bodyHtml.replace(/<[^>]*>/g, "").trim()).toBe("");
      expect(bodyHtml).not.toContain("<text");
      expect(bodyHtml).not.toContain("nb-sticker-caption");
      expect(css).not.toContain("nb-sticker-caption");
    }
  });

  it("with no caption the code is full size, exactly as before the caption existed", async () => {
    const plain = await buildOrderSticker({ url: URL_ });
    const blank = await buildOrderSticker({ url: URL_, caption: { platform: "eBay", orderNo: "  " } });
    expect(blank).toEqual(plain);
    expect(plain.css).toMatch(/\.nb-sticker-code \{[^}]*width: 0\.9in;[^}]*height: 0\.9in;/);
    expect(plain.css).not.toContain("flex");
    expect(plain.bodyHtml).toMatch(/^<div class="nb-sticker"><div class="nb-sticker-code"><svg/);
  });
});

describe("the caption", () => {
  const CAPTION = { platform: "eBay", orderNo: "12-34567-89012" };
  const text = (body: string) => /<div class="nb-sticker-caption">([\s\S]*?)<\/div>/.exec(body)?.[1];
  const ruleOf = (css: string) => /\.nb-sticker-caption \{([^}]*)\}/.exec(css)?.[1] ?? "";

  it("prints the line under the code, centred, inside the sticker", async () => {
    const { bodyHtml, css } = await buildOrderSticker({ url: URL_, caption: CAPTION });
    expect(text(bodyHtml)).toBe("eBay #12-34567-89012");
    // After the code's box, so the logo overlay's % box stays the code's own.
    const code = bodyHtml.indexOf('class="nb-sticker-code"');
    const caption = bodyHtml.indexOf('<div class="nb-sticker-caption"');
    expect(code).toBeLessThan(caption);
    expect(bodyHtml.indexOf("</svg>")).toBeLessThan(caption);
    expect(bodyHtml.slice(code, caption)).toMatch(/<\/div>$/);
    expect(css).toMatch(/\.nb-sticker \{[^}]*display: flex;[^}]*align-items: center;/);
    expect(ruleOf(css)).toMatch(/text-align: center;/);
  });

  it("shrinks the code to a centred square of at least 0.74in, still square so the logo overlay stays aligned", async () => {
    expect(CAPTION_CODE_IN).toBeGreaterThanOrEqual(0.74);
    const { css, bodyHtml } = await buildOrderSticker({ url: URL_, logoUrl: PNG, caption: CAPTION });
    expect(css).toMatch(new RegExp(`\\.nb-sticker-code \\{[^}]*width: ${CAPTION_CODE_IN}in;[^}]*height: ${CAPTION_CODE_IN}in;`));
    expect(css).toMatch(/\.nb-sticker-code \{[^}]*flex: none;/);
    const { start, size } = qrCenterBox({ data: URL_ });
    const pct = (n: number) => `${(n * 100).toFixed(3)}%`;
    expect(bodyHtml).toContain(`left:${pct(start)};top:${pct(start)};width:${pct(size)};height:${pct(size)}`);
  });

  it("is plain black bold text on white: no opacity, filter, image or transparency", async () => {
    const { css, bodyHtml } = await buildOrderSticker({ url: URL_, caption: CAPTION });
    const rule = ruleOf(css);
    expect(rule).toMatch(/color: #000;/);
    expect(rule).toMatch(/background: #fff;/);
    expect(rule).toMatch(/font-weight: 700;/);
    expect(rule).toMatch(/font-family: Arial, Helvetica, system-ui, sans-serif;/);
    expect(css).not.toMatch(/filter\s*:/);
    expect(css).not.toMatch(/opacity\s*:/);
    expect(css).not.toMatch(/rgba|transparent/);
    expect(bodyHtml).not.toMatch(/filter|opacity/);
    expect(bodyHtml).not.toContain("<img");
  });

  it("escapes the platform and the order number, which a marketplace sent", async () => {
    const short = await buildOrderSticker({ url: URL_, caption: { platform: "A&B", orderNo: `<i>&"'` } });
    expect(text(short.bodyHtml)).toBe("A&amp;B #&lt;i&gt;&amp;&quot;&#39;");
    // Long enough to drop the platform: the number alone is escaped just the same.
    const { bodyHtml } = await buildOrderSticker({ url: URL_, caption: { platform: "A&B", orderNo: `<script>alert(1)</script>"'x` } });
    expect(text(bodyHtml)).toBe("#&lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39;x");
    for (const html of [short.bodyHtml, bodyHtml]) {
      expect(html).not.toContain("<script");
      expect(html).not.toContain("<i>");
      expect(html.match(/<div /g)).toHaveLength(3);
    }
  });

  it("collapses whitespace and line breaks to a single line", async () => {
    const { bodyHtml } = await buildOrderSticker({ url: URL_, caption: { platform: " eBay ", orderNo: " 12 \n 34 " } });
    expect(text(bodyHtml)).toBe("eBay #12 34");
  });

  it("prints no caption without an order number", async () => {
    for (const orderNo of ["", "  "]) {
      const doc = await buildOrderSticker({ url: URL_, caption: { platform: "eBay", orderNo } });
      expect(doc).toEqual(await buildOrderSticker({ url: URL_ }));
    }
  });

  it("sizes the type from the length: 8pt at most, 5pt at least", () => {
    expect(stickerCaptionFontPt("BSC #1")).toEqual({ pt: 8, wraps: false });
    const mid = stickerCaptionFontPt("eBay #12-34567-89012");
    expect(mid.wraps).toBe(false);
    expect(mid.pt).toBeGreaterThanOrEqual(5);
    expect(mid.pt).toBeLessThan(8);
    let last = 8;
    for (let n = 1; n <= 40; n++) {
      const { pt, wraps } = stickerCaptionFontPt(`eBay #${"8".repeat(n)}`);
      expect(pt).toBeLessThanOrEqual(last);
      expect(pt).toBeGreaterThanOrEqual(5);
      if (wraps) expect(pt).toBe(5);
      last = pt;
    }
  });

  describe("fits the width in three steps", () => {
    it("1: a short order number keeps the platform, on one line, nowrap, fitted", async () => {
      const line = stickerCaptionLine(CAPTION)!;
      expect(line).toMatchObject({ text: "eBay #12-34567-89012", wraps: false });
      const { css, bodyHtml } = await buildOrderSticker({ url: URL_, caption: CAPTION });
      expect(text(bodyHtml)).toBe("eBay #12-34567-89012");
      expect(ruleOf(css)).toMatch(new RegExp(`font-size: ${line.pt}pt;`));
      expect(ruleOf(css)).toMatch(/white-space: nowrap;/);
    });

    it("2: one too long for the platform drops it and prints #<number> alone on one line, fitted the same way", async () => {
      const caption = { platform: "BuySportsCards", orderNo: "1234567890123" };
      expect(stickerCaptionFontPt("BuySportsCards #1234567890123").wraps).toBe(true);
      expect(stickerCaptionFontPt("#1234567890123").wraps).toBe(false);
      const line = stickerCaptionLine(caption)!;
      expect(line).toMatchObject({ text: "#1234567890123", wraps: false });
      expect(line.pt).toBe(stickerCaptionFontPt("#1234567890123").pt);
      const { css, bodyHtml } = await buildOrderSticker({ url: URL_, caption });
      expect(text(bodyHtml)).toBe("#1234567890123");
      expect(bodyHtml).not.toContain("BuySportsCards");
      expect(ruleOf(css)).toMatch(/white-space: nowrap;/);
    });

    it("3: only a number too long even alone wraps to a second line, at 5pt, and two lines fit inside the page", async () => {
      const caption = { platform: "BuySportsCards", orderNo: "1234567890123456789012345" };
      expect(stickerCaptionFontPt("#1234567890123456789012345").wraps).toBe(true);
      const { css, page, bodyHtml } = await buildOrderSticker({ url: URL_, caption });
      expect(text(bodyHtml)).toBe("#1234567890123456789012345");
      const rule = ruleOf(css);
      expect(rule).toMatch(/font-size: 5pt;/);
      expect(rule).toMatch(/white-space: normal;/);
      expect(rule).toMatch(/overflow-wrap: anywhere;/);
      // Padding + code + strip = the page; two 5pt lines (line-height 1) fit the strip.
      const stripIn = Number(/height: ([\d.]+)in;/.exec(rule)?.[1]);
      const padTopIn = Number(/padding-top: ([\d.]+)in;/.exec(rule)?.[1]);
      expect(0.05 * 2 + CAPTION_CODE_IN + stripIn).toBeCloseTo(page.heightIn, 5);
      expect(padTopIn + (2 * 5) / 72).toBeLessThanOrEqual(stripIn);
      expect(padTopIn + 8 / 72).toBeLessThanOrEqual(stripIn);
    });

    it("a blank platform prints #<number> alone", () => {
      expect(stickerCaptionLine({ platform: " ", orderNo: "77" })).toMatchObject({ text: "#77" });
    });
  });

  it("is handed on by printOrderSticker", async () => {
    await printOrderSticker({ url: URL_, caption: CAPTION });
    expect(vi.mocked(printHtmlDocument).mock.calls[0][0].bodyHtml).toContain(">eBay #12-34567-89012</div>");
  });
});

describe("the code", () => {
  it("is the sale QR's own: star dots at 0.85, the binder finders, margin 2, level H, centre cleared and padded", async () => {
    const { bodyHtml } = await buildOrderSticker({ url: URL_, logoUrl: PNG });
    const reference = renderToStaticMarkup(
      createElement(QrCodeSvg, {
        data: URL_,
        size: 800,
        dotShape: "star",
        dotScale: 0.85,
        finderPattern: BinderFinderPattern,
        clearCenter: true,
      }),
    );
    expect(bodyHtml).toContain(reference);
    // With no logo it is the same code, with the Mark's group added inside the cleared centre.
    const noLogo = (await buildOrderSticker({ url: URL_ })).bodyHtml;
    expect(noLogo.replace(/<g class="nb-sticker-mark">.*?<\/g><\/g>/, "")).toBe(bodyHtml.replace(/<img[^>]*>/, ""));
    // Star dots, not circles; the binder finder's neon fills are there to be printed black.
    expect(bodyHtml).toContain("<path");
    expect(bodyHtml).not.toContain("<circle");
    expect(bodyHtml).toContain('fill="#00D558"');
    // The reference is only the pattern if the defaults are: margin 2, level H.
    const level = (l: "L" | "M" | "Q" | "H") =>
      renderToStaticMarkup(createElement(QrCodeSvg, { data: URL_, dotShape: "star", dotScale: 0.85, clearCenter: true, errorCorrectionLevel: l }));
    const defaults = renderToStaticMarkup(createElement(QrCodeSvg, { data: URL_, dotShape: "star", dotScale: 0.85, clearCenter: true }));
    expect(defaults).toBe(level("H"));
    expect(defaults).not.toBe(level("Q"));
  });

  it("draws nothing in the cleared centre by itself: no dot, no image, no text", async () => {
    const cleared = renderToStaticMarkup(createElement(QrCodeSvg, { data: URL_, dotShape: "star", dotScale: 0.85, clearCenter: true }));
    const plain = renderToStaticMarkup(createElement(QrCodeSvg, { data: URL_, dotShape: "star", dotScale: 0.85 }));
    expect(cleared).not.toContain("<image");
    expect(cleared).not.toContain("<text");
    // Dots under the centre are gone, and the pad is drawn.
    expect(cleared.split("<path").length).toBeLessThan(plain.split("<path").length);
    expect(cleared).toContain("<rect");
  });

  it("prints the finder pattern's neon fills black, as /print/qr does", async () => {
    const { css } = await buildOrderSticker({ url: URL_ });
    expect(css).toContain('rect[fill="#00D558"]');
    expect(css).toContain('rect[fill="#00C2FF"]');
    expect(css).toMatch(/fill: #000000 !important/);
  });

  it("uses no CSS filter or opacity anywhere: a thermal driver rasterises those as a black box", async () => {
    const { css, bodyHtml } = await buildOrderSticker({ url: URL_, logoUrl: PNG });
    expect(css).not.toMatch(/filter\s*:/);
    expect(css).not.toMatch(/opacity\s*:/);
    expect(bodyHtml).not.toMatch(/filter|opacity/);
    // The logo's box is opaque white and is never resampled.
    expect(css).toMatch(/\.nb-sticker-logo \{[^}]*background: #fff;/);
    expect(css).toMatch(/\.nb-sticker-logo \{[^}]*image-rendering: pixelated;/);
  });
});

describe("the centre", () => {
  const centreImg = (body: string) => /<img class="nb-sticker-logo" src="([^"]*)"/.exec(body)?.[1];

  it("lays a logo as an HTML <img> over the cleared zone", async () => {
    const { bodyHtml } = await buildOrderSticker({ url: URL_, logoUrl: PNG });
    expect(centreImg(bodyHtml)).toBe(PNG);
    const { start, size } = qrCenterBox({ data: URL_ });
    const pct = (n: number) => `${(n * 100).toFixed(3)}%`;
    expect(bodyHtml).toContain(`left:${pct(start)};top:${pct(start)};width:${pct(size)};height:${pct(size)}`);
    // The zone sits in the middle of the code and is a 0.3 share of the data area.
    expect(start * 2 + size).toBeCloseTo(1, 5);
    expect(size).toBeGreaterThan(0.2);
    expect(size).toBeLessThan(0.3);
    expect(bodyHtml).toContain('alt=""');
    expect(bodyHtml).not.toContain("nb-sticker-mark");
  });

  it("accepts an inline PNG, JPEG, WebP or GIF, and a secure link", () => {
    for (const type of ["png", "jpeg", "webp", "gif"]) {
      expect(stickerLogoSrc(`data:image/${type};base64,AAAA`)).toBe(`data:image/${type};base64,AAAA`);
    }
    expect(stickerLogoSrc(LOGO)).toBe(LOGO);
  });

  it("draws the NeonBinder Mark as vector paths inside the code's SVG, and no <img>, when the shop has no logo", async () => {
    const { bodyHtml } = await buildOrderSticker({ url: URL_ });
    expect(bodyHtml).not.toContain("<img");
    expect(bodyHtml).not.toContain("logo-mark.svg");
    expect(bodyHtml).not.toContain("<image");
    const mark = /<g class="nb-sticker-mark">(.*?)<\/g><\/g>/.exec(bodyHtml)?.[1] ?? "";
    // An explicit white square, then the binder's strokes in plain black.
    expect(mark).toMatch(/^<rect [^>]*fill="#FFFFFF"/);
    expect(mark).toContain('stroke="#000000"');
    expect(mark).toContain('d="M130 64V296"');
    expect(mark).toContain('d="M262 165H245a10 10 0 0 0 0 20H262"');
    expect(mark.match(/<rect /g)).toHaveLength(5);
    expect(mark).not.toMatch(/currentColor|opacity|filter/);
    // It sits in the cleared centre, inside the code's own svg.
    const svgEnd = bodyHtml.indexOf("</svg>");
    expect(bodyHtml.indexOf("nb-sticker-mark")).toBeLessThan(svgEnd);
  });

  it.each([
    ["http link", "http://storage.example/shop.png"],
    ["javascript link", "javascript:alert(1)"],
    ["svg document", "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="],
    ["html document", "data:text/html,<script>1</script>"],
    ["relative path", "/somewhere.png"],
    ["not a link", "not a link"],
    ["empty", ""],
  ])("refuses %s and prints the Mark", async (_name, bad) => {
    expect(stickerLogoSrc(bad)).toBeUndefined();
    const { bodyHtml } = await buildOrderSticker({ url: URL_, logoUrl: bad });
    expect(bodyHtml).toContain("nb-sticker-mark");
    expect(bodyHtml).not.toContain("<img");
    if (bad) expect(bodyHtml).not.toContain(bad);
  });

  it("escapes the address, so a quote cannot close the attribute", async () => {
    const { bodyHtml } = await buildOrderSticker({ url: URL_, logoUrl: 'https://x.example/a.png?q="><img src=x onerror=alert(1)>' });
    const src = centreImg(bodyHtml) ?? "";
    expect(src).not.toMatch(/[<>"]/);
    expect(bodyHtml).not.toContain("<img src=x");
    expect(bodyHtml.match(/<img /g)).toHaveLength(1);
  });
});

/** RGBA pixels of one solid colour, `n` of them. */
function solid(n: number, [r, g, b, a]: [number, number, number, number]): number[] {
  return Array.from({ length: n }).flatMap(() => [r, g, b, a]);
}

describe("flattenPixels: 1-bit, dark on white", () => {
  const whole = (n: number) => ({ x: 0, y: 0, w: n, h: 1 });
  const onlyBlackOrWhite = (d: Uint8ClampedArray) => {
    for (let i = 0; i < d.length; i += 4) {
      expect([0, 255]).toContain(d[i]);
      expect(d[i + 1]).toBe(d[i]);
      expect(d[i + 2]).toBe(d[i]);
      expect(d[i + 3]).toBe(255);
    }
  };

  it("inverts a mostly dark logo (white line-art on black) so the lines print dark on white", () => {
    // 8 black pixels and 2 white "lines".
    const d = new Uint8ClampedArray([...solid(8, [5, 5, 5, 255]), ...solid(2, [240, 240, 240, 255])]);
    expect(flattenPixels(d, 10, whole(10)).inverted).toBe(true);
    onlyBlackOrWhite(d);
    expect([...d.slice(0, 4)]).toEqual([255, 255, 255, 255]); // the black ground is now white
    expect([...d.slice(32, 36)]).toEqual([0, 0, 0, 255]); // the line is now black
  });

  it("leaves a light logo (dark line-art on white) as it is", () => {
    const d = new Uint8ClampedArray([...solid(8, [250, 250, 250, 255]), ...solid(2, [20, 20, 20, 255])]);
    expect(flattenPixels(d, 10, whole(10)).inverted).toBe(false);
    onlyBlackOrWhite(d);
    expect([...d.slice(0, 4)]).toEqual([255, 255, 255, 255]);
    expect([...d.slice(32, 36)]).toEqual([0, 0, 0, 255]);
  });

  it("turns greys and colour into only 0 and 255, with an opaque alpha", () => {
    const d = new Uint8ClampedArray([
      ...solid(1, [200, 30, 30, 255]),
      ...solid(1, [90, 90, 90, 255]),
      ...solid(1, [130, 130, 130, 255]),
      ...solid(1, [250, 250, 200, 255]),
      ...solid(1, [255, 255, 255, 255]),
      ...solid(1, [20, 120, 240, 255]),
    ]);
    flattenPixels(d, 6, whole(6));
    onlyBlackOrWhite(d);
  });

  it("decides on the drawn logo only: a dark logo letterboxed in white is still inverted, and the bars stay white", () => {
    // 4x1 canvas: white bar, two black logo pixels (one has a light line), white bar.
    const d = new Uint8ClampedArray([
      ...solid(1, [255, 255, 255, 255]),
      ...solid(1, [0, 0, 0, 255]),
      ...solid(1, [230, 230, 230, 255]),
      ...solid(1, [255, 255, 255, 255]),
    ]);
    expect(flattenPixels(d, 4, { x: 1, y: 0, w: 2, h: 1 }).inverted).toBe(true);
    onlyBlackOrWhite(d);
    expect([...d.slice(0, 4)]).toEqual([255, 255, 255, 255]);
    expect([...d.slice(4, 8)]).toEqual([255, 255, 255, 255]);
    expect([...d.slice(8, 12)]).toEqual([0, 0, 0, 255]);
    expect([...d.slice(12, 16)]).toEqual([255, 255, 255, 255]);
  });

  it("copes with a single flat colour", () => {
    const d = new Uint8ClampedArray(solid(4, [0, 0, 0, 255]));
    flattenPixels(d, 4, whole(4));
    onlyBlackOrWhite(d);
  });
});

describe("flattenLogo and printing it", () => {
  /** An image that loads (with a size) or fails on demand. */
  function stubImage(outcome: "load" | "error" | "hang") {
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = 200;
      naturalHeight = 100;
      crossOrigin: string | null = null;
      set src(_: string) {
        if (outcome === "load") queueMicrotask(() => this.onload?.());
        if (outcome === "error") queueMicrotask(() => this.onerror?.());
      }
    }
    vi.stubGlobal("Image", FakeImage);
  }

  /** A canvas whose drawing is white-filled then a dark logo; tainted ones throw on read-back. */
  function stubCanvas({ tainted = false, dark = true } = {}) {
    const log: string[] = [];
    const side = 120;
    const pixels = new Uint8ClampedArray(
      dark ? solid(side * side, [0, 0, 0, 0]) : solid(side * side, [255, 255, 255, 255]),
    );
    const ctx = {
      fillStyle: "",
      imageSmoothingEnabled: false,
      imageSmoothingQuality: "low",
      fillRect: vi.fn(() => log.push(`fill ${ctx.fillStyle}`)),
      drawImage: vi.fn(() => log.push("draw")),
      getImageData: vi.fn(() => {
        if (tainted) throw new DOMException("tainted", "SecurityError");
        return { data: pixels };
      }),
      putImageData: vi.fn(() => log.push("put")),
    };
    const canvas = { width: 0, height: 0, getContext: vi.fn(() => ctx), toDataURL: vi.fn(() => "data:image/png;base64,FLAT") };
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    vi.stubGlobal("document", { createElement: vi.fn(() => canvas) });
    return { ctx, canvas, log, pixels };
  }

  const printed = () => vi.mocked(printHtmlDocument).mock.calls[0][0];

  it("fills white first, draws the logo, flattens to 1-bit and exports an opaque PNG", async () => {
    stubImage("load");
    const { ctx, canvas, log, pixels } = stubCanvas();
    expect(await flattenLogo(LOGO)).toBe("data:image/png;base64,FLAT");
    expect(canvas.width).toBe(120);
    expect(canvas.height).toBe(120);
    expect(log).toEqual(["fill #ffffff", "draw", "put"]);
    expect(ctx.imageSmoothingEnabled).toBe(true);
    expect(canvas.toDataURL).toHaveBeenCalledWith("image/png");
    for (let i = 0; i < pixels.length; i += 4) {
      expect([0, 255]).toContain(pixels[i]);
      expect(pixels[i + 3]).toBe(255);
    }
  });

  it("prints a tainted-canvas logo as the Mark", async () => {
    stubImage("load");
    stubCanvas({ tainted: true });
    expect(await flattenLogo(LOGO)).toBeUndefined();
    await printOrderSticker({ url: URL_, logoUrl: LOGO });
    expect(printed().bodyHtml).toContain("nb-sticker-mark");
    expect(printed().bodyHtml).not.toContain("<img");
    expect(printed().bodyHtml).not.toContain(LOGO);
  });

  it("prints a logo that fails to load as the Mark", async () => {
    stubImage("error");
    stubCanvas();
    await printOrderSticker({ url: URL_, logoUrl: LOGO });
    expect(printed().bodyHtml).toContain("nb-sticker-mark");
    expect(printed().bodyHtml).not.toContain("<img");
  });

  it("hands the flattened opaque PNG, never the shop's own address, to printHtmlDocument", async () => {
    stubImage("load");
    stubCanvas();
    await printOrderSticker({ url: URL_, logoUrl: LOGO });
    expect(printHtmlDocument).toHaveBeenCalledTimes(1);
    expect(printed().page).toEqual({ widthIn: 1, heightIn: 1 });
    expect(printed().bodyHtml).toContain('<img class="nb-sticker-logo" src="data:image/png;base64,FLAT"');
    expect(printed().bodyHtml).not.toContain(LOGO);
    expect(printed().bodyHtml).not.toContain("nb-sticker-mark");
  });

  it("flattens an inline logo too, and asks a linked one for a CORS read", async () => {
    stubImage("load");
    stubCanvas();
    expect(await flattenLogo(PNG)).toBe("data:image/png;base64,FLAT");
  });

  it("prints the Mark, without touching a canvas, for a shop with no logo or a refused address", async () => {
    stubImage("load");
    const { canvas } = stubCanvas();
    await printOrderSticker({ url: URL_ });
    expect(printed().bodyHtml).toContain("nb-sticker-mark");
    expect(printed().bodyHtml).not.toContain("<img");
    expect(await flattenLogo("javascript:alert(1)")).toBeUndefined();
    expect(canvas.getContext).not.toHaveBeenCalled();
  });
});

describe("many stickers in one document (the Pick List's Print QR stickers)", () => {
  const URL_B = "https://neonbinder.io/track/ZyXwVuTsRqPoNmLkJiHgFe";
  const pagesOf = (html: string) => html.match(/<div class="nb-sticker( nb-sticker-captioned)?">/g) ?? [];
  const captions = (html: string) => [...html.matchAll(/<div class="nb-sticker-caption"[^>]*>([\s\S]*?)<\/div>/g)].map((m) => m[1]);

  it("is one 1in page per sticker, in the order given, each with its own code", async () => {
    const doc = await buildOrderStickers([
      { url: URL_, caption: { platform: "eBay", orderNo: "12-34567" } },
      { url: URL_B, caption: { platform: "BSC", orderNo: "100245" } },
    ]);
    expect(doc.title).toBe("Order QR stickers");
    expect(doc.page).toEqual({ widthIn: 1, heightIn: 1 });
    expect(pagesOf(doc.bodyHtml)).toHaveLength(2);
    expect(doc.bodyHtml.match(/<svg\b/g)).toHaveLength(2);
    expect(captions(doc.bodyHtml)).toEqual(["eBay #12-34567", "BSC #100245"]);
    // Different links draw different codes.
    const [a, b] = doc.bodyHtml.split(/(?=<div class="nb-sticker)/);
    expect(a).not.toBe(b);
    const html = buildDocument(doc);
    expect(html).toMatch(/@page\s*\{\s*size: 1in 1in;\s*margin: 0;/);
  });

  it("breaks the page after every sticker but the last, and fixes no height on the body", async () => {
    const { css } = await buildOrderStickers([{ url: URL_ }, { url: URL_B }]);
    expect(css).toMatch(/\.nb-sticker \{[^}]*break-after: page;[^}]*page-break-after: always;/);
    expect(css).toMatch(/\.nb-sticker:last-child \{ break-after: auto; page-break-after: auto; \}/);
    expect(css).toMatch(/html, body \{ width: 1in; \}/);
    expect(css).not.toMatch(/overflow: hidden; \}\s*\.nb-sticker \{/);
    expect(css).not.toMatch(/html, body \{[^}]*height/);
  });

  it("fits each page's caption on its own", async () => {
    const { bodyHtml } = await buildOrderStickers([
      { url: URL_, caption: { platform: "eBay", orderNo: "1" } },
      { url: URL_B, caption: { platform: "MySlabs", orderNo: "12-34567-89012" } },
    ]);
    const sizes = [...bodyHtml.matchAll(/class="nb-sticker-caption" style="font-size:([\d.]+)pt;white-space:(\w+)"/g)].map((m) => [Number(m[1]), m[2]]);
    expect(sizes).toHaveLength(2);
    expect(sizes[0][0]).toBe(stickerCaptionFontPt("eBay #1").pt);
    expect(sizes[1][0]).toBe(stickerCaptionFontPt("MySlabs #12-34567-89012").pt);
    expect(sizes[0][0]).toBeGreaterThan(sizes[1][0] as number);
  });

  it("drops the platform or wraps on a long number, per page", async () => {
    const long = "9".repeat(40);
    const { bodyHtml } = await buildOrderStickers([
      { url: URL_, caption: { platform: "eBay", orderNo: long } },
      { url: URL_B, caption: { platform: "eBay", orderNo: "5" } },
    ]);
    expect(captions(bodyHtml)).toEqual([`#${long}`, "eBay #5"]);
    expect(bodyHtml).toContain("white-space:normal");
    expect(bodyHtml).toContain("white-space:nowrap");
  });

  it("keeps a page with no caption full size beside a captioned one", async () => {
    const { bodyHtml } = await buildOrderStickers([
      { url: URL_, caption: { platform: "eBay", orderNo: "7" } },
      { url: URL_B, caption: { platform: "eBay", orderNo: "  " } },
      { url: URL_ },
    ]);
    expect(pagesOf(bodyHtml)).toEqual([
      '<div class="nb-sticker nb-sticker-captioned">',
      '<div class="nb-sticker">',
      '<div class="nb-sticker">',
    ]);
    expect(captions(bodyHtml)).toEqual(["eBay #7"]);
  });

  it("escapes every page's caption, which a marketplace sent", async () => {
    const { bodyHtml } = await buildOrderStickers([
      { url: URL_, caption: { platform: "A&B", orderNo: `<i>"x` } },
      { url: URL_B, caption: { platform: "eBay", orderNo: `<script>alert(1)</script>` } },
    ]);
    expect(bodyHtml).not.toContain("<script");
    expect(bodyHtml).not.toContain("<i>");
    expect(captions(bodyHtml)).toEqual(["A&amp;B #&lt;i&gt;&quot;x", "#&lt;script&gt;alert(1)&lt;/script&gt;"]);
  });

  it("shares one logo: the same print-safe image on every page, the Mark on none", async () => {
    const { bodyHtml } = await buildOrderStickers([{ url: URL_ }, { url: URL_B }, { url: URL_ }], PNG);
    expect(bodyHtml.match(/<img class="nb-sticker-logo" src="data:image\/png;base64,iVBORw0KGgo="/g)).toHaveLength(3);
    expect(bodyHtml).not.toContain("nb-sticker-mark");
    const plain = await buildOrderStickers([{ url: URL_ }, { url: URL_B }]);
    expect(plain.bodyHtml.match(/class="nb-sticker-mark"/g)).toHaveLength(2);
    expect(plain.bodyHtml).not.toContain("<img");
    // An address that isn't allowed prints the Mark everywhere.
    const refused = await buildOrderStickers([{ url: URL_ }], "javascript:alert(1)");
    expect(refused.bodyHtml).toContain("nb-sticker-mark");
  });

  it("leaves the one-sticker page exactly as it was", async () => {
    const one = await buildOrderSticker({ url: URL_, caption: { platform: "eBay", orderNo: "7" } });
    expect(one.title).toBe("Order QR sticker");
    expect(one.bodyHtml).toMatch(/^<div class="nb-sticker"><div class="nb-sticker-code"><svg/);
    expect(one.bodyHtml).toContain('<div class="nb-sticker-caption">eBay #7</div>');
    expect(one.css).toContain("html, body { width: 1in; height: 1in; overflow: hidden; }");
    expect(one.css).not.toContain("break-after");
  });

  describe("printOrderStickers", () => {
    it("opens one dialog for the whole run", async () => {
      await printOrderStickers([{ url: URL_ }, { url: URL_B }]);
      expect(printHtmlDocument).toHaveBeenCalledTimes(1);
      const doc = vi.mocked(printHtmlDocument).mock.calls[0][0];
      expect(pagesOf(doc.bodyHtml)).toHaveLength(2);
    });

    it("flattens the logo once and shares it", async () => {
      class FakeImage {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        naturalWidth = 200;
        naturalHeight = 100;
        crossOrigin: string | null = null;
        set src(_: string) {
          queueMicrotask(() => this.onload?.());
        }
      }
      vi.stubGlobal("Image", FakeImage);
      const side = 120;
      const ctx = {
        fillStyle: "",
        fillRect: vi.fn(),
        drawImage: vi.fn(),
        getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(side * side * 4) })),
        putImageData: vi.fn(),
      };
      const canvas = { width: 0, height: 0, getContext: vi.fn(() => ctx), toDataURL: vi.fn(() => "data:image/png;base64,FLAT") };
      vi.stubGlobal("window", { setTimeout, clearTimeout });
      vi.stubGlobal("document", { createElement: vi.fn(() => canvas) });
      await printOrderStickers([{ url: URL_ }, { url: URL_B }, { url: URL_ }], LOGO);
      expect(canvas.toDataURL).toHaveBeenCalledTimes(1);
      const { bodyHtml } = vi.mocked(printHtmlDocument).mock.calls[0][0];
      expect(bodyHtml.match(/src="data:image\/png;base64,FLAT"/g)).toHaveLength(3);
      expect(bodyHtml).not.toContain(LOGO);
    });

    it("opens no dialog when there is nothing to print", async () => {
      await printOrderStickers([]);
      expect(printHtmlDocument).not.toHaveBeenCalled();
    });
  });
});
