/** NEO-749 — the MySlabs sale words, the slab's state read from its own fields, and NB's SKU read back by shape. */
import { describe, expect, test } from "vitest";
import {
  isFinalMyslabsStatus,
  isMyslabsWebhookEvent,
  myslabsGradedSaleCondition,
  myslabsSaleConditionOf,
  myslabsSlabState,
  myslabsSoldDateMs,
  myslabsStatusDisposition,
  MYSLABS_SALE_STATUS,
  parseMyslabsSku,
} from "./myslabsSales";
import { buildMyslabsSku, myslabsListingKey } from "./myslabsListing";
import { orderOnPickList, pullOpenOf } from "./pickLines";

describe("sale words", () => {
  test("only a paid sale lowers copies; a payment pending or an unknown word lowers nothing; a non-payment is cancelled", () => {
    expect(myslabsStatusDisposition(MYSLABS_SALE_STATUS.paid)).toBe("sale");
    expect(myslabsStatusDisposition(MYSLABS_SALE_STATUS.pending)).toBe("unknown");
    expect(myslabsStatusDisposition(MYSLABS_SALE_STATUS.nonPayment)).toBe("cancelled");
    expect(myslabsStatusDisposition("Sold BIN")).toBe("unknown");
    expect(myslabsStatusDisposition("")).toBe("unknown");
  });

  test("a pending sale is not final (the poll re-reads it); a paid one and a non-payment are", () => {
    expect(isFinalMyslabsStatus(MYSLABS_SALE_STATUS.pending)).toBe(false);
    expect(isFinalMyslabsStatus(MYSLABS_SALE_STATUS.paid)).toBe(true);
    expect(isFinalMyslabsStatus(MYSLABS_SALE_STATUS.nonPayment)).toBe(true);
  });

  test("the Pick List shows a paid slab's line only: not a pending, not a non-payment", () => {
    const item = { platformCardId: "1", condition: "Near Mint", quantity: 1, priceCents: 1, applied: true };
    const sale = (status: string) => ({ platform: "myslabs" as const, status, items: [item] });
    expect(orderOnPickList(sale("PAID"))).toBe(true);
    expect(pullOpenOf(sale("PAID"))).toBe(true);
    expect(orderOnPickList(sale("PAYMENT_PENDING"))).toBe(false);
    expect(orderOnPickList(sale("NON_PAYMENT"))).toBe(false);
  });
});

describe("a slab's state, from its fields and never its label", () => {
  test("sold_date set is paid; sold without it is pending; for sale is for sale; anything else is no sale", () => {
    expect(myslabsSlabState({ sold: true, forSale: false, soldDate: "2026-12-07T10:00:00Z" })).toBe("paid");
    expect(myslabsSlabState({ sold: true, forSale: false, soldDate: null })).toBe("pending");
    expect(myslabsSlabState({ sold: false, forSale: true, soldDate: null })).toBe("forSale");
    expect(myslabsSlabState({ sold: false, forSale: false, soldDate: null })).toBe("other");
  });

  test("a sold date reads to ms, or null when unreadable", () => {
    expect(myslabsSoldDateMs("2026-12-07T10:00:00.000Z")).toBe(Date.parse("2026-12-07T10:00:00.000Z"));
    expect(myslabsSoldDateMs("later")).toBeNull();
    expect(myslabsSoldDateMs(null)).toBeNull();
  });

  test("the webhook's three events, nothing else", () => {
    for (const e of ["SOLD_PAYMENT_PENDING", "PAYMENT_COMPLETE", "NON_PAYMENT"]) expect(isMyslabsWebhookEvent(e)).toBe(true);
    for (const e of ["SLAB_SOLD", "", null, 5, undefined]) expect(isMyslabsWebhookEvent(e)).toBe(false);
  });
});

describe("NB's SKU read back by shape", () => {
  test("round-trips what the listing builds, raw and graded (with a dotted grade and a cert holding dashes)", () => {
    const raw = buildMyslabsSku("k17abc", "R-C") as string;
    expect(parseMyslabsSku(raw)).toEqual({ cardId: "k17abc", listingKey: "R-C" });
    const key = myslabsListingKey({ kind: "graded", grader: "BGS", grade: "9.50", cert: "C-12.3" }) as string;
    expect(key).toBe("G-BGS-9.5-C-12.3");
    expect(parseMyslabsSku(buildMyslabsSku("k17abc", key))).toEqual({ cardId: "k17abc", listingKey: key });
  });

  test("anything not NB's shape is not a SKU: another prefix, a bad code, no key, a non-string", () => {
    for (const bad of ["NB2-k17abc-NM", "NB3-k17abc-R-F", "NB3-k17abc", "NB3--R-A", "my-own-sku", "NB3-k17abc-R-A-extra", "", null, undefined]) {
      expect(parseMyslabsSku(bad as string | null | undefined)).toBeNull();
    }
  });

  test("the stored sale words: raw = a copy condition, graded = grader and grade, a slab that is not NB's = empty", () => {
    expect(myslabsSaleConditionOf(parseMyslabsSku("NB3-k1-R-B"))).toBe("Excellent");
    expect(myslabsSaleConditionOf(parseMyslabsSku("NB3-k1-R-E"))).toBe("Poor");
    expect(myslabsSaleConditionOf(parseMyslabsSku("NB3-k1-G-PSA-10-C9"))).toBe("PSA 10");
    expect(myslabsSaleConditionOf(parseMyslabsSku("NB3-k1-G-BGS-9.5"))).toBe("BGS 9.5");
    expect(myslabsSaleConditionOf(null)).toBe("");
    expect(myslabsGradedSaleCondition({ grader: "SGC", grade: "8" })).toBe("SGC 8");
  });
});
