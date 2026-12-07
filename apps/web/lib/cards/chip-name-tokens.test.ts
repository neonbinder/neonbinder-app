import { describe, expect, test } from "vitest";
import { chipClaimsOf, dropChipTokens, takeChipTokens } from "./chip-name-tokens";

describe("takeChipTokens (NEO-743)", () => {
  test.each([
    ["Steve Bartkowski LL", "Steve Bartkowski", ["LL"]],
    ["Checklist 1-132 CL", "Checklist 1-132", ["CL"]],
    ["Dan Marino, LL", "Dan Marino", ["LL"]],
    ["Smith AS TC", "Smith", ["TC", "AS"]],
    ["Smith ASR", "Smith", ["AS"]],
  ])("%s -> %s", (raw, name, chips) => {
    expect(takeChipTokens(raw)).toEqual({ name, chips });
  });

  test("a name that merely holds the letters, or is not in capitals, is untouched", () => {
    for (const raw of ["Alassan Ouattara", "Costa Rica", "Smith Cl", "as Roma", "PPR-LL"]) {
      expect(takeChipTokens(raw)).toEqual({ name: raw, chips: [] });
    }
  });

  test("a name that is only a chip comes out empty with its claim", () => {
    expect(takeChipTokens("LL")).toEqual({ name: "", chips: ["LL"] });
  });

  test("1st and FBC are not taken here, so they are not claimed from a name", () => {
    expect(takeChipTokens("Smith 1st")).toEqual({ name: "Smith 1st", chips: [] });
    expect(takeChipTokens("Smith FBC")).toEqual({ name: "Smith FBC", chips: [] });
  });

  test("the strip is the checklist parser's: same text, same name", () => {
    expect(takeChipTokens("Steve Bartkowski LL").name).toBe(dropChipTokens("Steve Bartkowski LL"));
    expect(chipClaimsOf("Steve Bartkowski LL")).toEqual(["LL"]);
  });
});
