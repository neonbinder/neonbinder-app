import { describe, expect, it } from "vitest";
import { bscSourceIds } from "./bsc-source-ids";

describe("bscSourceIds (NEO-729)", () => {
  it("drops a variant-tagged id and keeps the sources, in slot order", () => {
    expect(
      bscSourceIds(
        {
          platformData: { bsc: { b2: "axis", b1: "name", b3: "set" } },
          platformFacets: { bsc: { b1: "variantName", b2: "variant", b3: "setName" } },
        },
        "insert",
      ),
    ).toEqual(["name", "set"]);
  });

  it("keeps an untagged id on a level whose rule makes it a source (an insert's variantName)", () => {
    expect(
      bscSourceIds({ platformData: { bsc: { b1: "legacy" } } }, "insert"),
    ).toEqual(["legacy"]);
  });

  it("drops an untagged id on a level that contributes no facet", () => {
    expect(
      bscSourceIds({ platformData: { bsc: { b1: "legacy" } } }, "parallel"),
    ).toEqual([]);
  });

  it("is empty for a row with no BSC side", () => {
    expect(bscSourceIds({ platformData: {} }, "insert")).toEqual([]);
  });
});
