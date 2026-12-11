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

  it("compares a chip alias by its chip, once", () => {
    const tags: AttributeTagMap = [{ token: "HC", meaning: { kind: "chip", chip: "CO" } }];
    expect(badgeWordDiff(["HC"], ["CO"], tags)).toEqual({ removed: [], added: [] });
    expect(labels(badgeWordDiff(["HC"], ["RC"], tags).removed)).toEqual(["CO"]);
  });

  it("reads a named tag as 'TOKEN · Name'", () => {
    const tags: AttributeTagMap = [{ token: "BKS", meaning: { kind: "named", name: "Black Star" } }];
    expect(labels(badgeWordDiff([], ["BKS"], tags).added)).toEqual(["BKS · Black Star"]);
    expect(labels(rowBadges(["BKS"], tags))).toEqual(["BKS · Black Star"]);
  });
});
