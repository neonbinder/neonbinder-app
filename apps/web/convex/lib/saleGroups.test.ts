/** NEO-903 — the pure rules of an eBay ship group (`lib/saleGroups`). */
import { describe, expect, test } from "vitest";
import { combinedAmount, newestFirst, shipGroupKeyOf, singleAmount } from "./saleGroups";

describe("shipGroupKeyOf", () => {
  test("the first shipment's number, upper-cased", () => {
    expect(shipGroupKeyOf([{ trackingNumber: "abc12345xy" }, { trackingNumber: "ZZZZZZZZ" }])).toBe("ABC12345XY");
  });
  test("no shipments, or an empty number, is no key", () => {
    expect(shipGroupKeyOf(undefined)).toBeUndefined();
    expect(shipGroupKeyOf([])).toBeUndefined();
    expect(shipGroupKeyOf([{ trackingNumber: "" }])).toBeUndefined();
  });
});

describe("newestFirst", () => {
  test("newest order date first; the highest id breaks a tie; the input is not mutated", () => {
    const rows = [
      { _id: "a", orderDate: 1 },
      { _id: "b", orderDate: 3 },
      { _id: "c", orderDate: 3 },
      { _id: "d", orderDate: 2 },
    ];
    expect(newestFirst(rows).map((r) => r._id)).toEqual(["c", "b", "d", "a"]);
    expect(rows[0]._id).toBe("a");
  });
});

describe("combinedAmount", () => {
  test("sum of totals less sum of refunds (Jason's 253 + 424 - 98 = 579)", () => {
    expect(combinedAmount([{ totals: { totalCents: 253 } }, { totals: { totalCents: 424, refundedCents: 98 } }])).toEqual({
      totalCents: 579,
      refundedCents: 98,
    });
  });
  test("no refunds: no refundedCents key", () => {
    expect(combinedAmount([{ totals: { totalCents: 100 } }, { totals: { totalCents: 50 } }])).toEqual({ totalCents: 150 });
  });
  test("a member with no total leaves the total out, keeps the refunds", () => {
    expect(combinedAmount([{ totals: {} }, { totals: { totalCents: 424, refundedCents: 98 } }])).toEqual({ refundedCents: 98 });
  });
});

describe("singleAmount", () => {
  test("its total less its refunds (net), each key only when there", () => {
    expect(singleAmount({ totals: { totalCents: 424, refundedCents: 98 } })).toEqual({ totalCents: 326, refundedCents: 98 });
    expect(singleAmount({ totals: { totalCents: 424, refundedCents: 0 } })).toEqual({ totalCents: 424 });
    expect(singleAmount({ totals: { refundedCents: 98 } })).toEqual({ refundedCents: 98 });
    expect(singleAmount({ totals: {} })).toEqual({});
  });
});
