import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import qrcode from "qrcode-generator";
import { describe, expect, it } from "vitest";
import { pickZone, priceZoneModules, RS_BLOCK_ROWS, structure, zoneLoad } from "./qr-price-zone";

/**
 * NEO-831 — the clear square a price sticker's centre may take, sized from the
 * code's own RS blocks (ported from the test sheet's build.mjs).
 */

/** `qrcode-generator`'s own RS table, read from its source as build.mjs does (the module does not export it). */
function libraryTable(): number[][] {
  const src = readFileSync(fileURLToPath(new URL("../../node_modules/qrcode-generator/dist/qrcode.mjs", import.meta.url)), "utf8");
  const start = src.indexOf("const RS_BLOCK_TABLE = [") + "const RS_BLOCK_TABLE = [".length;
  return new Function("return [" + src.slice(start, src.indexOf("];", start)) + "]")();
}

describe("the RS block table", () => {
  const table = libraryTable();
  const IDX = { Q: 2, H: 3 } as const;

  it.each(["Q", "H"] as const)("matches qrcode-generator's own table for versions 1-10 at level %s", (ec) => {
    expect(RS_BLOCK_ROWS[ec]).toHaveLength(10);
    for (let version = 1; version <= 10; version++) {
      expect(RS_BLOCK_ROWS[ec][version - 1]).toEqual(table[(version - 1) * 4 + IDX[ec]]);
    }
  });

  it("places every data and correction codeword of each version (the structure's own check)", () => {
    for (const ec of ["Q", "H"] as const) {
      for (let version = 1; version <= 10; version++) expect(() => structure(version, ec)).not.toThrow();
    }
  });
});

describe("the clear square", () => {
  // The sizes the printed test sheet's report.json recorded.
  it.each([
    [4, "Q", 7],
    [5, "Q", 9],
    [6, "Q", 11],
    [5, "H", 9],
    [6, "H", 13],
    [8, "H", 13],
  ] as const)("v%i-%s clears %i modules a side", (version, ec, modules) => {
    expect(pickZone(version, ec)).toBe(modules);
  });

  it("is odd, at least 3, and within half of every block's correction capacity", () => {
    for (const ec of ["Q", "H"] as const) {
      for (let version = 1; version <= 10; version++) {
        const m = pickZone(version, ec);
        expect(m % 2).toBe(1);
        expect(m).toBeGreaterThanOrEqual(3);
        if (m > 3) expect(zoneLoad(structure(version, ec), m).worst).toBeLessThanOrEqual(0.5);
      }
    }
  });

  it("is read from the link's real version at the level asked", () => {
    const url = "https://neonbinder.io/u/cards/sale?sku=AbCdEfGhIjKl";
    for (const ec of ["Q", "H"] as const) {
      const qr = qrcode(0, ec);
      qr.addData(url);
      qr.make();
      const count = qr.getModuleCount();
      const zone = priceZoneModules(url, ec);
      expect(zone).toMatchObject({ count, version: (count - 17) / 4, zoneModules: pickZone((count - 17) / 4, ec) });
      expect(zone.centerImageSize).toBeCloseTo((zone.zoneModules - 1 + 0.02) / count, 12);
    }
  });

  it("refuses a link past the table (version 11 and up) rather than guess", () => {
    expect(() => priceZoneModules(`https://neonbinder.io/${"a".repeat(220)}`, "Q")).toThrow(/version/);
  });
});
