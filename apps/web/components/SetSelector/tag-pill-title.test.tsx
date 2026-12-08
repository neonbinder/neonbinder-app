/**
 * NEO-743 — what a card tag's pill says about itself, and the chip picker's list.
 */
import { describe, expect, it } from "vitest";
import type { AttributeTagMap } from "../../convex/lib/attributeTags";
import { chipTargetProblem } from "../../convex/lib/attributeTags";
import { MAPPABLE_CHIP_TOKENS } from "../../convex/lib/cardAttributes";
import { TAG_CHIP_CHOICES, chipChoiceLabel } from "./tag-chip-choices";
import {
  TAG_PILL_DROPPED_TITLE,
  TAG_PILL_NO_NAME_TITLE,
  TAG_PILL_UNKNOWN_TITLE,
  readOnlyTagClass,
  readOnlyTagSrSuffix,
  readOnlyTagText,
  readOnlyTagTitle,
} from "./tag-pill-title";

const map: AttributeTagMap = [
  { token: "BKS", meaning: { kind: "named", name: "Black Star" } },
  { token: "SIGNED", meaning: { kind: "dropped" } },
  { token: "HC", meaning: { kind: "chip", chip: "CO" } },
];

describe("readOnlyTagTitle", () => {
  it("is the name, 'Dropped from listings', or the chip it matches", () => {
    expect(readOnlyTagTitle(map, "BKS")).toBe("Black Star");
    expect(readOnlyTagTitle(map, "SIGNED")).toBe(TAG_PILL_DROPPED_TITLE);
    expect(readOnlyTagTitle(map, "HC")).toBe("Matches chip: Coach (CO)");
  });

  it("asks for a name when a read vocabulary has no row for the tag", () => {
    expect(readOnlyTagTitle(map, "ZZ")).toBe("No name yet. Name it in Tidy Up.");
    expect(readOnlyTagTitle([], "ZZ")).toBe(TAG_PILL_NO_NAME_TITLE);
  });

  it("keeps the old words for a code chip and while the vocabulary is unread", () => {
    expect(readOnlyTagTitle(map, "FY")).toBe(TAG_PILL_UNKNOWN_TITLE);
    expect(readOnlyTagTitle(undefined, "ZZ")).toBe(TAG_PILL_UNKNOWN_TITLE);
  });
});

describe("the pill's text, look and spoken suffix", () => {
  it("reads 'HC · Head Coach' when named, the token otherwise", () => {
    const named: AttributeTagMap = [{ token: "HC", meaning: { kind: "named", name: "Head Coach" } }];
    expect(readOnlyTagText(named, "HC")).toBe("HC · Head Coach");
    expect(readOnlyTagText(named, "ZZ")).toBe("ZZ");
    expect(readOnlyTagText(undefined, "HC")).toBe("HC");
  });

  it("wraps a long token inside its box rather than widening the drawer", () => {
    for (const token of ["BKS", "SIGNED", "ZZ"]) {
      expect(readOnlyTagClass(map, token)).toContain("wrap-anywhere");
      expect(readOnlyTagClass(map, token)).toContain("max-w-full");
    }
  });

  it("is dashed and struck only when dropped, and never orange", () => {
    expect(readOnlyTagClass(map, "SIGNED")).toContain("border-dashed");
    expect(readOnlyTagClass(map, "SIGNED")).toContain("line-through");
    for (const token of ["BKS", "ZZ"]) {
      expect(readOnlyTagClass(map, token)).not.toContain("line-through");
      expect(readOnlyTagClass(map, token)).not.toContain("orange");
    }
  });

  it("speaks only the dropped state, since a name is in the pill's own text", () => {
    expect(readOnlyTagSrSuffix(map, "SIGNED")).toBe(" (dropped from listings)");
    expect(readOnlyTagSrSuffix(map, "BKS")).toBe("");
    expect(readOnlyTagSrSuffix(map, "ZZ")).toBe("");
  });
});

describe("the chip picker's list", () => {
  it("is the server's allow-list, nothing it would refuse", () => {
    expect([...TAG_CHIP_CHOICES]).toEqual(MAPPABLE_CHIP_TOKENS.filter((c) => chipTargetProblem(c) === null));
    expect(TAG_CHIP_CHOICES).toContain("CO");
    expect(TAG_CHIP_CHOICES).not.toContain("AU");
  });

  it("names a chip by its long form and its printed text", () => {
    expect(chipChoiceLabel("CO")).toBe("Coach (CO)");
    expect(chipChoiceLabel("1ST")).toBe("First Card (1st)");
    expect(chipChoiceLabel("RC")).toBe("Rookie Card (RC)");
  });
});
