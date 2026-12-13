import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BinderFinderPattern } from "@/components/modules/QrCode/finder-patterns";
import { QrCodeSvg, qrCenterBox } from "@/components/modules/QrCode/qr-code-svg";
import { STICKER_1X1 } from "@/lib/shipping/label-formats";
import { buildDocument, printHtmlDocument } from "./print-html";
import {
  buildOrderSticker,
  flattenLogo,
  flattenPixels,
  printOrderSticker,
  stickerLogoSrc,
} from "./order-sticker-html";

/**
 * NEO-810 — the order QR sticker: a 1 inch square thermal page, drawn the way
 * /print/qr draws the sale QR, with the shop's logo (else the Mark) in the
 * middle and no text.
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

  it("carries no text at all", async () => {
    const { bodyHtml } = await buildOrderSticker({ url: URL_, logoUrl: LOGO });
    expect(bodyHtml.replace(/<[^>]*>/g, "").trim()).toBe("");
    expect(bodyHtml).not.toContain("<text");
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
