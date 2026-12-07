import { describe, expect, test } from "vitest";
import { CARD_TYPE_CHIP_TOKENS } from "../../convex/lib/cardAttributes";
import { CHIP_ORDER, chipClaimsOf, dropChipTokens, takeTrailingChipTokens } from "./chip-name-tokens";

describe("CHIP_ORDER (NEO-743)", () => {
  test("is the server's card-type chip catalogue, in the same order", () => {
    expect([...CHIP_ORDER]).toEqual([...CARD_TYPE_CHIP_TOKENS]);
  });
});

describe("chipClaimsOf and dropChipTokens read IR and PB (NEO-743)", () => {
  test("claims them as whole capitals tokens, in catalogue order", () => {
    expect(chipClaimsOf("Joe Montana IR")).toEqual(["IR"]);
    expect(chipClaimsOf("Smith (PB), IR")).toEqual(["IR", "PB"]);
    expect(chipClaimsOf("PPR-IR")).toEqual([]);
    expect(chipClaimsOf("Irving Fryar")).toEqual([]);
  });

  test("drops them from a name", () => {
    expect(dropChipTokens("Joe Montana IR")).toBe("Joe Montana");
    expect(dropChipTokens("Dan Marino PB")).toBe("Dan Marino");
  });
});

describe("takeTrailingChipTokens (NEO-743)", () => {
  test.each([
    ["Steve Bartkowski LL", "Steve Bartkowski", ["LL"]],
    ["Checklist 1-132 CL", "Checklist 1-132", ["CL"]],
    ["National League Leaders RBI LL", "National League Leaders RBI", ["LL"]],
    ["Dan Marino, LL", "Dan Marino", ["LL"]],
    ["Dan Marino LL, ", "Dan Marino", ["LL"]],
    ["Smith AS TC", "Smith", ["TC", "AS"]],
    ["Smith ASR", "Smith", ["AS"]],
    ["Joe Montana IR", "Joe Montana", ["IR"]],
    ["Dan Marino PB", "Dan Marino", ["PB"]],
    ["Smith PB IR", "Smith", ["IR", "PB"]],
    ["AS Roma LL", "AS Roma", ["LL"]],
    ["LL", "", ["LL"]],
  ])("%s -> %s", (raw, name, chips) => {
    expect(takeTrailingChipTokens(raw)).toEqual({ name, chips });
  });

  test("a leading or middle token stays and claims nothing", () => {
    for (const raw of [
      "AS Roma",
      "AS Monaco",
      "CO Smith",
      "Pat CO Smith",
      "Alassan Ouattara",
      "Smith Cl",
      "PPR-LL",
      "Smith 1st",
      "Smith FBC",
      "IR Smith",
      "Pat PB Smith",
      "Smith Ir",
      "Smith pb",
    ]) {
      expect(takeTrailingChipTokens(raw)).toEqual({ name: raw, chips: [] });
    }
  });

  test("a long run of tokens is read in linear time", () => {
    const start = Date.now();
    const out = takeTrailingChipTokens(`Smith${" LL".repeat(200_000)}`);
    expect(out).toEqual({ name: "Smith", chips: ["LL"] });
    expect(Date.now() - start).toBeLessThan(2000);
  });
});
