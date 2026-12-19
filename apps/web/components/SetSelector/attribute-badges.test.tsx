/**
 * NEO-797 — `badgeWordDiff` reads an attributes change in the Set Builder
 * row's badge words, and hides what did not change. (`.test.tsx`: the
 * `components` project collects no `.test.ts`.)
 */
import { describe, expect, it } from "vitest";
import type { AttributeTagMap } from "../../convex/lib/attributeTags";
import { badgeWordDiff, rowBadges } from "./attribute-badges";

const labels = (r: { label: string }[]) => r.map((b) => b.label);

describe("badgeWordDiff", () => {
  it("reads unmatched-sl as 'BSC only' and unmatched-bsc as 'SL only'", () => {
    expect(labels(badgeWordDiff(["unmatched-sl"], [], undefined).removed)).toEqual(["BSC only"]);
    expect(labels(badgeWordDiff([], ["unmatched-bsc"], undefined).added)).toEqual(["SL only"]);
  });

  it("reads NUM as #'d", () => {
    expect(labels(badgeWordDiff([], ["NUM"], undefined).added)).toEqual(["#'d"]);
  });

  it("hides what did not change", () => {
    const d = badgeWordDiff(["RC", "unmatched-sl", "AU"], ["RC", "AU"], undefined);
    expect(labels(d.removed)).toEqual(["BSC only"]);
    expect(d.added).toEqual([]);
  });

  it("is empty both ways for a reorder", () => {
    expect(badgeWordDiff(["RC", "AU"], ["AU", "RC"], undefined)).toEqual({ removed: [], added: [] });
  });

  it("compares a tag by its chip, once", () => {
    const tags: AttributeTagMap = [{ token: "HC", meaning: { chip: "CO" } }];
    expect(badgeWordDiff(["HC"], ["CO"], tags)).toEqual({ removed: [], added: [] });
    expect(labels(badgeWordDiff(["HC"], ["RC"], tags).removed)).toEqual(["CO"]);
  });

  it("reads a tag with a name and no chip as 'TOKEN · Name'", () => {
    const tags: AttributeTagMap = [{ token: "BKS", meaning: { name: "Black Star" } }];
    expect(labels(badgeWordDiff([], ["BKS"], tags).added)).toEqual(["BKS · Black Star"]);
    expect(labels(rowBadges(["BKS"], tags))).toEqual(["BKS · Black Star"]);
  });
});

describe("rowBadges — chips (NEO-915)", () => {
  const tags: AttributeTagMap = [
    { token: "HC", meaning: { chip: "HC", name: "Head Coach" } },
    { token: "LL", meaning: { chip: "LL", name: "League Leaders" } },
    { token: "1ST", meaning: { chip: "1st", name: "First Card" } },
    { token: "COACH", meaning: { chip: "ll", name: "Leader" } },
    { token: "NOCHIP", meaning: { name: "Just a name" } },
    { token: "GONE", meaning: {} },
    { token: "ROO", meaning: { chip: "RC" } },
  ];

  it("prints the chip text, with the tag's name on hover", () => {
    const [ll, first] = rowBadges(["LL", "1ST"], tags);
    expect(ll).toMatchObject({ key: "LL", label: "LL", title: "League Leaders", spoken: " (League Leaders)" });
    expect(first).toMatchObject({ key: "1ST", label: "1st", title: "First Card" });
  });

  it("is the same badge words a card carrying only the thirteen had before", () => {
    const starting = ["TC", "CL", "LL", "AS", "HL", "RB", "PS", "AW", "CO", "DP", "IR", "PB", "1ST"];
    const map: AttributeTagMap = starting.map((token) => ({
      token,
      meaning: { chip: token === "1ST" ? "1st" : token, name: "x" },
    }));
    expect(labels(rowBadges(starting, map))).toEqual([
      "TC", "CL", "LL", "AS", "HL", "RB", "PS", "AW", "CO", "DP", "IR", "PB", "1st",
    ]);
    expect(rowBadges(starting, map).every((b) => b.cls.includes("bg-chip"))).toBe(true);
  });

  it("shows two tags that share one chip once, with both names on hover", () => {
    const badges = rowBadges(["LL", "COACH"], tags);
    expect(badges).toHaveLength(1);
    expect(badges[0]).toMatchObject({
      label: "LL",
      title: "League Leaders, Leader",
      spoken: " (League Leaders, Leader)",
    });
  });

  it("leaves a name-only tag, a left-out tag and an unknown tag as they were", () => {
    const [named, gone, unknown] = rowBadges(["NOCHIP", "GONE", "WHO"], tags);
    expect(named).toMatchObject({ label: "NOCHIP · Just a name", title: "Just a name" });
    expect(gone.cls).toContain("line-through");
    expect(gone.spoken).toBe(" (dropped from listings)");
    expect(unknown).toMatchObject({ label: "WHO", title: "No name yet. Name it in Tidy Up." });
  });

  it("a chip whose tags have no name adds nothing for a screen reader", () => {
    const [bare] = rowBadges(["ABC"], [{ token: "ABC", meaning: { chip: "ABC" } }]);
    expect(bare).toMatchObject({ label: "ABC", title: undefined, spoken: "" });
  });

  it("a tag with the chip RC is the RC badge", () => {
    expect(labels(rowBadges(["ROO", "RC"], tags))).toEqual(["RC"]);
  });

  it("reads a card's chips as plain badges while the list loads", () => {
    expect(rowBadges(["LL"], undefined)).toEqual([
      expect.objectContaining({ key: "LL", label: "LL", title: undefined }),
    ]);
  });
});
