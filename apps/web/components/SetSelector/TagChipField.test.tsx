/**
 * NEO-915 — `chipSuggestions`, what the Chip field's type-ahead offers: the
 * chips already on the list that start with the typed text, each with the tags
 * that use it. Free text decides the chip; this only informs.
 */
import { describe, expect, it } from "vitest";
import { chipSuggestions } from "./TagChipField";

const tags = [
  { token: "HC", meaning: { chip: "CO" } },
  { token: "PC", meaning: { chip: "co" } },
  { token: "LL", meaning: { chip: "LL" } },
  { token: "ZZ", meaning: {} },
  { token: "ZED", meaning: { chip: "CORE" } },
];

describe("chipSuggestions", () => {
  it("groups one chip across tags, ignoring case, in list order", () => {
    expect(chipSuggestions(tags, "c", "NEW")).toEqual([
      { chip: "CO", tokens: ["HC", "PC"] },
      { chip: "CORE", tokens: ["ZED"] },
    ]);
  });

  it("matches from the start of the chip, not inside it", () => {
    expect(chipSuggestions(tags, "L", "NEW")).toEqual([{ chip: "LL", tokens: ["LL"] }]);
    expect(chipSuggestions(tags, "O", "NEW")).toEqual([]);
  });

  it("leaves the edited tag out, so a chip nobody else uses suggests nothing", () => {
    expect(chipSuggestions(tags, "ll", "LL")).toEqual([]);
    expect(chipSuggestions(tags, "co", "HC")).toEqual([
      { chip: "co", tokens: ["PC"] },
      { chip: "CORE", tokens: ["ZED"] },
    ]);
  });

  it("suggests nothing for blank text or an unread list", () => {
    expect(chipSuggestions(tags, "  ", "NEW")).toEqual([]);
    expect(chipSuggestions(undefined, "c", "NEW")).toEqual([]);
  });
});
