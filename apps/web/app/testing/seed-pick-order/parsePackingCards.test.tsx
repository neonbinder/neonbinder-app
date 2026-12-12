import { describe, expect, it } from "vitest";
import { parsePackingCards } from "./parsePackingCards";

describe("parsePackingCards", () => {
  it("reads a Base card as a number and a quantity", () => {
    expect(parsePackingCards(["2:3"])).toEqual([{ cardNumber: "2", quantity: 3 }]);
  });

  it("reads an insert card's row name after the second colon", () => {
    expect(parsePackingCards(["FS-1:1:Future Stars"])).toEqual([
      { cardNumber: "FS-1", quantity: 1, insert: "Future Stars" },
    ]);
  });

  it("keeps several cards in order", () => {
    expect(parsePackingCards(["2:3", "FS-1:1:Future Stars"])).toEqual([
      { cardNumber: "2", quantity: 3 },
      { cardNumber: "FS-1", quantity: 1, insert: "Future Stars" },
    ]);
  });

  it("is an empty list when no card is given (a packing order may be described lines only)", () => {
    expect(parsePackingCards([])).toEqual([]);
  });

  it("is null for a missing number, a non-whole quantity or an empty insert name", () => {
    expect(parsePackingCards([":3"])).toBeNull();
    expect(parsePackingCards(["2"])).toBeNull();
    expect(parsePackingCards(["2:x"])).toBeNull();
    expect(parsePackingCards(["2:1.5"])).toBeNull();
    expect(parsePackingCards(["2:1:"])).toBeNull();
    expect(parsePackingCards(["2:1:  "])).toBeNull();
  });
});
