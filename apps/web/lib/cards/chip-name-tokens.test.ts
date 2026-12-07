import { describe, expect, test } from "vitest";
import { CARD_TYPE_CHIP_TOKENS } from "../../convex/lib/cardAttributes";
import { CHIP_ORDER, takeTrailingChipTokens } from "./chip-name-tokens";

describe("CHIP_ORDER (NEO-743)", () => {
  test("is the server's card-type chip catalogue, in the same order", () => {
    expect([...CHIP_ORDER]).toEqual([...CARD_TYPE_CHIP_TOKENS]);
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
