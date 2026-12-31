import { describe, expect, it } from "vitest";
import type { SetRow } from "./set-up-facts";
import { baseIsMapped, setBuilderPath } from "./set-up-facts";
import { otherVariantTypesOf } from "@/convex/lib/setUpFacts";

function base(platformData?: Record<string, Record<string, string>>): SetRow {
  return { platformData } as unknown as SetRow;
}

const BSC = { bsc: { b1: "bsc-1" } };
const SL = { sportlots: { s1: "sl-1" } };

describe("baseIsMapped (Jason, 2026-11-26)", () => {
  it("needs a slot id on both marketplace sides when neither is paused", () => {
    expect(baseIsMapped(base({ ...BSC, ...SL }), [])).toBe(true);
    expect(baseIsMapped(base(BSC), [])).toBe(false);
    expect(baseIsMapped(base(SL), [])).toBe(false);
    expect(baseIsMapped(base(), [])).toBe(false);
  });

  it("ignores a paused side: SportLots paused, a BSC id alone is mapped", () => {
    expect(baseIsMapped(base(BSC), ["sportlots"])).toBe(true);
    expect(baseIsMapped(base(SL), ["sportlots"])).toBe(false);
    expect(baseIsMapped(base(), ["sportlots"])).toBe(false);
  });

  it("ignores a paused side: BuySportsCards paused, a SportLots id alone is mapped", () => {
    expect(baseIsMapped(base(SL), ["buysportscards"])).toBe(true);
    expect(baseIsMapped(base(BSC), ["buysportscards"])).toBe(false);
  });

  it("is not mapped when every marketplace side is paused", () => {
    expect(baseIsMapped(base({ ...BSC, ...SL }), ["buysportscards", "sportlots"])).toBe(false);
  });

  it("does not count a paused site with no checklist side (eBay)", () => {
    expect(baseIsMapped(base({ ...BSC, ...SL }), ["ebay"])).toBe(true);
    expect(baseIsMapped(base(BSC), ["ebay"])).toBe(false);
  });

  it("is not mapped without a Base, or while the paused list is loading", () => {
    expect(baseIsMapped(undefined, [])).toBe(false);
    expect(baseIsMapped(base({ ...BSC, ...SL }), undefined)).toBe(false);
  });
});

describe("otherVariantTypesOf (NEO-1104)", () => {
  const type = (_id: string, value: string) => ({ _id, value });
  const types = [type("m", "Mail-In"), type("b", "Base"), type("p", "Promo"), type("i", "Inserts"), type("l", "Parallels")];

  it("is every type but Base, Insert and Parallel, in set order", () => {
    expect(otherVariantTypesOf(types, ["b", "p", "i", "l", "m"]).map((t) => t.value)).toEqual(["Promo", "Mail-In"]);
  });

  it("is empty for a set without such types, and while the types load", () => {
    expect(otherVariantTypesOf(types.filter((t) => ["b", "i", "l"].includes(t._id)), ["b", "i", "l"])).toEqual([]);
    expect(otherVariantTypesOf(undefined, undefined)).toEqual([]);
  });
});

describe("setBuilderPath", () => {
  const chain = [
    { level: "sport", _id: "sp1" },
    { level: "year", _id: "yr1" },
    { level: "manufacturer", _id: "mf1" },
    { level: "setName", _id: "set1" },
  ];

  it("is the Set Builder's own drill path for the set: sport, year, brand, set", () => {
    expect(setBuilderPath(chain)).toBe("/catalog/set-builder?sport=sp1&year=yr1&brand=mf1&set=set1");
  });

  it("stops at the first level the chain lacks", () => {
    expect(setBuilderPath([chain[0], chain[1], chain[3]])).toBe("/catalog/set-builder?sport=sp1&year=yr1");
  });

  it("is the bare Set Builder until the chain answers", () => {
    expect(setBuilderPath(undefined)).toBe("/catalog/set-builder");
    expect(setBuilderPath([])).toBe("/catalog/set-builder");
  });
});
