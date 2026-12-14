import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QrCodeSvg, qrCenterBox, qrModuleCount } from "./qr-code-svg";

/**
 * NEO-810 — the error correction level is a prop. It stays "H" unless a caller
 * asks, so /print/qr and every other QR is byte-identical; the order sticker asks
 * for "Q" to get a smaller code (version 5, not 6) with bigger modules.
 */
const DATA = "https://neonbinder.io/track/AbCdEfGhIjKlMnOpQrStUv";

describe("QrCodeSvg error correction level", () => {
  const draw = (errorCorrectionLevel?: "L" | "M" | "Q" | "H") =>
    renderToStaticMarkup(createElement(QrCodeSvg, { data: DATA, dotShape: "star", dotScale: 0.85, errorCorrectionLevel }));

  it("defaults to H, byte for byte", () => {
    expect(draw()).toBe(draw("H"));
    expect(draw("Q")).not.toBe(draw("H"));
  });

  it("an override changes the code drawn", () => {
    expect(new Set(["L", "M", "Q", "H"].map((l) => draw(l as "L"))).size).toBe(4);
  });
});

describe("qrModuleCount and qrCenterBox", () => {
  it("count the modules at the level asked, margin included; H unless told", () => {
    expect(qrModuleCount({ data: DATA })).toBe(45);
    expect(qrModuleCount({ data: DATA, errorCorrectionLevel: "H" })).toBe(45);
    expect(qrModuleCount({ data: DATA, errorCorrectionLevel: "Q" })).toBe(41);
    expect(qrModuleCount({ data: DATA, errorCorrectionLevel: "Q", margin: 0 })).toBe(37);
  });

  it("the centre box follows the level, so an overlay stays aligned", () => {
    expect(qrCenterBox({ data: DATA })).toEqual(qrCenterBox({ data: DATA, errorCorrectionLevel: "H" }));
    expect(qrCenterBox({ data: DATA, errorCorrectionLevel: "Q" })).not.toEqual(qrCenterBox({ data: DATA }));
    // Centred in either case.
    for (const level of ["H", "Q"] as const) {
      const { start, size } = qrCenterBox({ data: DATA, errorCorrectionLevel: level });
      expect(start * 2 + size).toBeCloseTo(1, 9);
    }
  });
});
