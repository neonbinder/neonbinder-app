import { describe, expect, it } from "vitest";
import { variantWords } from "./variant-words";

describe("variantWords", () => {
  it("reads a Base type as base with no name", () => {
    expect(variantWords({ level: "variantType", kind: "base", name: "Base", insertName: null })).toEqual({
      kind: "base",
      name: null,
      insertName: null,
    });
  });

  it("keeps a variant type of no kind as 'other', with its own name", () => {
    expect(variantWords({ level: "variantType", kind: null, name: "Promo", insertName: null })).toEqual({
      kind: "other",
      name: "Promo",
      insertName: null,
    });
  });

  it("reads an insert-level row by its type's kind", () => {
    expect(variantWords({ level: "insert", kind: "insert", name: "Future Stars", insertName: null }).kind).toBe("insert");
    expect(variantWords({ level: "insert", kind: "parallel", name: "Gold", insertName: null }).kind).toBe("parallel");
    expect(variantWords({ level: "insert", kind: null, name: "Odd", insertName: null }).kind).toBe("other");
  });

  it("reads a parallel-level row as a parallel of its insert", () => {
    expect(variantWords({ level: "parallel", kind: "insert", name: "Gold", insertName: "Pennant Flyers" })).toEqual({
      kind: "parallel",
      name: "Gold",
      insertName: "Pennant Flyers",
    });
  });
});
