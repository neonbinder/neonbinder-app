import { describe, expect, test } from "vitest";
import { PACKING_ORDER_MAX, normalisePackingOrder } from "./scan-page-link";

describe("normalisePackingOrder", () => {
  test("trims the order number and drops one leading #", () => {
    expect(normalisePackingOrder("  1234 ")).toBe("1234");
    expect(normalisePackingOrder("#1234")).toBe("1234");
    expect(normalisePackingOrder(" # 1234 ")).toBe("1234");
    expect(normalisePackingOrder("##1234")).toBe("#1234");
  });

  test("keeps the case and inner characters it was given", () => {
    expect(normalisePackingOrder("Bsc-9Z/12")).toBe("Bsc-9Z/12");
  });

  test("refuses nothing left, and anything past 64 characters", () => {
    expect(normalisePackingOrder("")).toBeNull();
    expect(normalisePackingOrder("   ")).toBeNull();
    expect(normalisePackingOrder("#")).toBeNull();
    expect(normalisePackingOrder("a".repeat(PACKING_ORDER_MAX))).toBe("a".repeat(PACKING_ORDER_MAX));
    expect(normalisePackingOrder("a".repeat(PACKING_ORDER_MAX + 1))).toBeNull();
  });
});
