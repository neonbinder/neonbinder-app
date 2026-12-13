import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BinderFinderPattern } from "@/components/modules/QrCode/finder-patterns";
import { QrCodeSvg, qrCenterBox } from "@/components/modules/QrCode/qr-code-svg";
import { STICKER_1X1 } from "@/lib/shipping/label-formats";
import { buildDocument, printHtmlDocument } from "./print-html";
import {
  STICKER_MARK_SRC,
  buildOrderSticker,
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
    const { bodyHtml } = await buildOrderSticker({ url: URL_ });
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

  it("draws nothing in the cleared centre: no dot, no image, no text", async () => {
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

  it("takes the colour out of the logo and lifts its contrast, since thermal is 1-bit", async () => {
    const { css } = await buildOrderSticker({ url: URL_ });
    expect(css).toMatch(/\.nb-sticker-logo \{[^}]*filter: grayscale\(1\) contrast\(1\.4\);/);
  });
});

describe("the centre", () => {
  const centreImg = (body: string) => /<img class="nb-sticker-logo" src="([^"]*)"/.exec(body)?.[1];

  it("lays the shop's logo as an HTML <img> over the cleared zone", async () => {
    const { bodyHtml } = await buildOrderSticker({ url: URL_, logoUrl: LOGO });
    expect(centreImg(bodyHtml)).toBe(LOGO);
    const { start, size } = qrCenterBox({ data: URL_ });
    const pct = (n: number) => `${(n * 100).toFixed(3)}%`;
    expect(bodyHtml).toContain(`left:${pct(start)};top:${pct(start)};width:${pct(size)};height:${pct(size)}`);
    // The zone sits in the middle of the code and is a 0.3 share of the data area.
    expect(start * 2 + size).toBeCloseTo(1, 5);
    expect(size).toBeGreaterThan(0.2);
    expect(size).toBeLessThan(0.3);
    expect(bodyHtml).toContain('alt=""');
  });

  it("accepts an inline PNG, JPEG, WebP or GIF", () => {
    for (const type of ["png", "jpeg", "webp", "gif"]) {
      expect(stickerLogoSrc(`data:image/${type};base64,AAAA`)).toBe(`data:image/${type};base64,AAAA`);
    }
  });

  it("prints the NeonBinder Mark when the shop has no logo", async () => {
    const { bodyHtml } = await buildOrderSticker({ url: URL_ });
    expect(centreImg(bodyHtml)).toBe("/logo-mark.svg");
    expect(STICKER_MARK_SRC).toBe("/logo-mark.svg");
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
    expect(stickerLogoSrc(bad)).toBe("/logo-mark.svg");
    const { bodyHtml } = await buildOrderSticker({ url: URL_, logoUrl: bad });
    expect(centreImg(bodyHtml)).toBe("/logo-mark.svg");
    if (bad) expect(bodyHtml).not.toContain(bad);
  });

  it("escapes the address, so a quote cannot close the attribute", async () => {
    const { bodyHtml } = await buildOrderSticker({ url: URL_, logoUrl: 'https://x.example/a.png?q="><img src=x onerror=alert(1)>' });
    const src = centreImg(bodyHtml) ?? "";
    expect(src).not.toMatch(/[<>"]/);
    expect(bodyHtml).not.toContain("<img src=x");
    expect(bodyHtml.match(/<img /g)).toHaveLength(1);
  });

  it("falls back to the Mark if the logo fails to load in the print frame", async () => {
    const { bodyHtml } = await buildOrderSticker({ url: URL_, logoUrl: LOGO });
    expect(bodyHtml).toContain("onerror=\"this.onerror=null;this.src=&#39;/logo-mark.svg&#39;\"");
  });
});

describe("printing it", () => {
  /** An image that loads or fails on demand. */
  function stubImage(outcome: "load" | "error" | "hang") {
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_: string) {
        if (outcome === "load") queueMicrotask(() => this.onload?.());
        if (outcome === "error") queueMicrotask(() => this.onerror?.());
      }
    }
    vi.stubGlobal("Image", FakeImage);
    vi.stubGlobal("window", { setTimeout, clearTimeout });
  }

  const printed = () => vi.mocked(printHtmlDocument).mock.calls[0][0];

  it("hands the sticker to printHtmlDocument with the shop's logo when it loads", async () => {
    stubImage("load");
    await printOrderSticker({ url: URL_, logoUrl: LOGO });
    expect(printHtmlDocument).toHaveBeenCalledTimes(1);
    expect(printed().page).toEqual({ widthIn: 1, heightIn: 1 });
    expect(printed().bodyHtml).toContain(`src="${LOGO}"`);
  });

  it("prints the Mark when the logo address fails to load", async () => {
    stubImage("error");
    await printOrderSticker({ url: URL_, logoUrl: LOGO });
    expect(printed().bodyHtml).toContain('src="/logo-mark.svg"');
    expect(printed().bodyHtml).not.toContain(LOGO);
  });

  it("does not probe an inline image or the Mark", async () => {
    stubImage("error");
    await printOrderSticker({ url: URL_, logoUrl: PNG });
    expect(printed().bodyHtml).toContain(`src="${PNG}"`);
  });

  it("prints the Mark for a shop with no logo", async () => {
    stubImage("error");
    await printOrderSticker({ url: URL_ });
    expect(printed().bodyHtml).toContain('src="/logo-mark.svg"');
  });
});
