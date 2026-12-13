import { describe, expect, it } from "vitest";
import { FULL, MIN_DIVIDER_EDGE, MIN_EDGE, PAD, TILE, fits, fullWidth, planRow, sectionOf, stackLayout, type TileKind } from "./boxStack";

/**
 * NEO-805 — the stacking maths. (A `.test.tsx` on purpose: `.test.ts` is only
 * collected under convex/ and lib/.)
 */

const cards = (n: number): TileKind[] => Array.from({ length: n }, () => "card");
const parse = (s: string): TileKind[] => [...s].map((c) => (c === "d" ? "divider" : "card"));

describe("whether a row fits", () => {
  it("is today's row: tiles, the gaps between them and the list's padding", () => {
    expect(fullWidth(1)).toBe(TILE + PAD);
    expect(fullWidth(10)).toBe(10 * 72 + 9 * 6 + 20);
    expect(fullWidth(0)).toBe(0);
  });

  it("fits at exactly its width, and not one pixel under", () => {
    expect(fits(10, 794)).toBe(true);
    expect(fits(10, 795)).toBe(true);
    expect(fits(10, 793)).toBe(false);
  });

  it("an empty row fits, and an unmeasured width (0) fits anything", () => {
    expect(fits(0, 50)).toBe(true);
    expect(fits(500, 0)).toBe(true);
  });
});

describe("the overlap", () => {
  it("fills the width: each card behind a card advances the step", () => {
    // 92 for the first card whole, then nine cards sharing what is left.
    expect(stackLayout(cards(10), 600)).toEqual({ step: 56, edge: null });
  });

  it("never advances more than a whole tile and its gap", () => {
    expect(stackLayout(cards(10), 793)).toEqual({ step: 77, edge: null });
    expect(stackLayout(cards(10), 794)).toEqual({ step: FULL, edge: null });
    expect(stackLayout(cards(10), 5000)).toEqual({ step: FULL, edge: null });
  });

  it("goes down to a 3px edge and no further while the cards still fit", () => {
    expect(stackLayout(cards(10), PAD + TILE + 9 * MIN_EDGE)).toEqual({ step: MIN_EDGE, edge: null });
    // One pixel narrower and the step would be 2: no dividers to shrink, so it holds at the floor.
    expect(stackLayout(cards(10), PAD + TILE + 9 * MIN_EDGE - 1)).toEqual({ step: MIN_EDGE, edge: null });
  });

  it("advances a whole tile at a divider and at the row's end, overlapping only a card behind a card", () => {
    // d c c c c c d c c c c c d c c c c c: 17 advances after the first tile; 12 are card behind card.
    const kinds = parse("dcccccdcccccdccccc");
    expect(kinds).toHaveLength(18);
    // 92 + five whole advances (390) = 482 fixed; 12 overlapped.
    expect(stackLayout(kinds, 600)).toEqual({ step: Math.floor((600 - 482) / 12), edge: null });
    // A lone card between dividers never overlaps: nine tiles that fit stand as they are, and one pixel short goes edge-on.
    expect(stackLayout(parse("dcdcdcdcd"), fullWidth(9))).toEqual({ step: FULL, edge: null });
    expect(stackLayout(parse("dcdcdcdcd"), fullWidth(9) - 1).edge).not.toBeNull();
  });
});

describe("the edge-on floor", () => {
  const kinds = parse("dcccccdcccccdccccc");

  it("shrinks the dividers to share what the cards' edges leave, so the row fits on one line", () => {
    // 20 padding and fifteen 3px cards = 65; three dividers share the rest.
    expect(stackLayout(kinds, 150)).toEqual({ step: MIN_EDGE, edge: 28 });
    expect(stackLayout(kinds, 200)).toEqual({ step: MIN_EDGE, edge: 45 });
  });

  it("never makes a divider wider than a card", () => {
    expect(stackLayout(kinds, 400)).toEqual({ step: MIN_EDGE, edge: TILE });
  });

  it("keeps a divider readable at the very floor", () => {
    expect(stackLayout(kinds, 90)).toEqual({ step: MIN_EDGE, edge: MIN_DIVIDER_EDGE });
    expect(stackLayout(kinds, 10)).toEqual({ step: MIN_EDGE, edge: MIN_DIVIDER_EDGE });
  });

  it("switches over as soon as the overlap would need a step under 3", () => {
    expect(stackLayout(kinds, 482 + 12 * MIN_EDGE).edge).toBeNull();
    expect(stackLayout(kinds, 482 + 12 * MIN_EDGE - 1).edge).not.toBeNull();
  });

  it("a row of nothing but dividers and single cards goes edge-on when it does not fit", () => {
    expect(stackLayout(parse("dcdcdcdcd"), 300).edge).not.toBeNull();
  });
});

describe("a spread-out section", () => {
  const kinds = parse("dcccccdcccccdccccc");

  it("keeps its tiles whole, so the pile around it overlaps more", () => {
    // Tiles 6..11 stand whole: fixed grows to 794, with 8 overlapped.
    const section = sectionOf(kinds, 6);
    expect(section).toEqual({ start: 6, end: 12 });
    expect(stackLayout(kinds, 900, section)).toEqual({ step: Math.floor((900 - 794) / 8), edge: null });
  });

  it("counts its tiles whole when the rest goes edge-on", () => {
    // Padding 20, the six tiles of the section at 78 each (468), ten cards at 3px (30) and the 6px gap
    // before the divider that follows the section: 524. The two dividers still in the pile share the rest.
    expect(stackLayout(kinds, 600, sectionOf(kinds, 6))).toEqual({ step: MIN_EDGE, edge: 38 });
  });
});

describe("the section a divider opens", () => {
  it("is the divider and the cards after it, up to the next divider", () => {
    expect(sectionOf(parse("dccdcc"), 0)).toEqual({ start: 0, end: 3 });
    expect(sectionOf(parse("dccdcc"), 3)).toEqual({ start: 3, end: 6 });
  });

  it("takes a run of dividers with it: pressing the first spreads the cards after the run", () => {
    expect(sectionOf(parse("ddcccd"), 0)).toEqual({ start: 0, end: 5 });
    // Pressing the second leaves the first in the pile.
    expect(sectionOf(parse("ddcccd"), 1)).toEqual({ start: 1, end: 5 });
  });

  it("stops at the row's end", () => {
    expect(sectionOf(parse("ccdcc"), 2)).toEqual({ start: 2, end: 5 });
    expect(sectionOf(parse("cd"), 1)).toEqual({ start: 1, end: 2 });
    expect(sectionOf(parse("dd"), 0)).toEqual({ start: 0, end: 2 });
  });

  it("in a row that starts mid-section, leaves the cards before the first divider out", () => {
    expect(sectionOf(parse("ccdccd"), 2)).toEqual({ start: 2, end: 5 });
  });
});

describe("how a row is drawn", () => {
  const kinds = parse("dcccccdccccc");

  it("as it always was when it fits, whatever was asked", () => {
    expect(planRow(kinds, 0, false, null)).toEqual({ mode: "fit" });
    expect(planRow(kinds, 5000, true, 6)).toEqual({ mode: "fit" });
  });

  it("spread out whole when it does not fit and is asked", () => {
    expect(planRow(kinds, 300, true, null)).toEqual({ mode: "open" });
  });

  it("stacked otherwise, with the open section if there is one", () => {
    expect(planRow(kinds, 300, false, null)).toMatchObject({ mode: "stacked", spread: null });
    expect(planRow(kinds, 300, false, 6)).toMatchObject({ mode: "stacked", spread: { start: 6, end: 12 } });
  });

  it("ignores a section that is not at a divider", () => {
    expect(planRow(kinds, 300, false, 2)).toMatchObject({ mode: "stacked", spread: null });
    expect(planRow(cards(12), 300, false, 3)).toMatchObject({ mode: "stacked", spread: null });
  });
});
