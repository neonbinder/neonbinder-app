/** NEO-810 — the shared bounds for the shipments a marketplace reports. */
import { describe, expect, test } from "vitest";
import { SALE_SHIPMENTS_MAX, boundShipments, carrierFromCode, readTrackingNumber } from "./saleShipments";

describe("readTrackingNumber", () => {
  test("accepts 8 to 40 letters and digits, and nothing else", () => {
    for (const ok of ["ABCDEFGH", "abcdefgh1", "1Z999AA10123456784", "9400111899223197428490", "x".repeat(40), "REDACTED"]) {
      expect(readTrackingNumber(ok)).toBe(ok);
    }
    for (const bad of ["", "1234567", "x".repeat(41), "AB CD EFGH", "AB-CD-EFGH", " 12345678", "12345678\n", "12345678 ", "1234567é", 12345678, null, undefined, {}]) {
      expect(readTrackingNumber(bad)).toBeNull();
    }
  });
});

describe("carrierFromCode", () => {
  test("case-folds the four named carriers; any other code is other; absent is null", () => {
    expect(carrierFromCode("USPS")).toBe("usps");
    expect(carrierFromCode("Ups")).toBe("ups");
    expect(carrierFromCode("fedex")).toBe("fedex");
    expect(carrierFromCode("DHL")).toBe("dhl");
    expect(carrierFromCode("FEDEX_GROUND")).toBe("other");
    expect(carrierFromCode("ONTRAC")).toBe("other");
    for (const none of [undefined, null, "", "   ", 7, {}]) expect(carrierFromCode(none)).toBeNull();
  });
});

describe("boundShipments", () => {
  test("an empty list is absent, so a read that found none never wipes stored numbers", () => {
    expect(boundShipments([])).toBeUndefined();
  });
  test(`caps at ${SALE_SHIPMENTS_MAX}, keeping the first ones`, () => {
    const list = Array.from({ length: 7 }, (_, i) => ({ trackingNumber: `TRACK0000${i}` }));
    expect(SALE_SHIPMENTS_MAX).toBe(5);
    expect(boundShipments(list)).toEqual(list.slice(0, 5));
  });
});
