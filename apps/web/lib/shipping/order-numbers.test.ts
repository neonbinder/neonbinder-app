import { describe, expect, it } from "vitest";
import { orderNumbersPhrase } from "./order-numbers";

describe("orderNumbersPhrase", () => {
  it("names one, two and three or more orders", () => {
    expect(orderNumbersPhrase(["11-1"])).toBe("11-1");
    expect(orderNumbersPhrase(["11-1", "27-2"])).toBe("11-1 and 27-2");
    expect(orderNumbersPhrase(["a", "b", "c"])).toBe("a, b and c");
  });
  it("is empty for none", () => {
    expect(orderNumbersPhrase([])).toBe("");
  });
});
