import { describe, expect, it } from "vitest";
import {
  FULL,
  GAP,
  MIN_DIVIDER_EDGE,
  MIN_EDGE,
  PAD,
  TILE,
  fits,
  fullWidth,
  planRow,
  sectionOf,
  stackLayout,
  type Section,
  type StackLayout,
  type TileKind,
} from "./boxStack";

/**
 * NEO-805 — the stacking maths. (A `.test.tsx` on purpose: `.test.ts` is only
 * collected under convex/ and lib/.)
 */

const cards = (n: number): TileKind[] => Array.from({ length: n }, () => "card");
const parse = (s: string): TileKind[] => [...s].map((c) => (c === "d" ? "divider" : "card"));

/**
 * The width a solved row takes as the stylesheet draws it: overlapped cards
 * (edge null) advance `step`, every other tile a whole tile and its gap; in
 * the strips (edge set) a section's front card is `head` wide, any other pile
 * card `step`, a divider `edge`, a divider and a front card with `gap` in
 * front of them (6 after an open section), and the open section's tiles stay
 * whole with a gap before each.
 */
function drawn(kinds: readonly TileKind[], layout: StackLayout, spread: Section | null = null): number {
  const inSpread = (i: number) => spread !== null && i >= spread.start && i < spread.end;
  let total = PAD;
  kinds.forEach((kind, i) => {
    const gap = i === 0 ? 0 : GAP;
    if (inSpread(i)) total += TILE + gap;
    else if (layout.edge === null) {
      const behindCard = i > 0 && kind === "card" && kinds[i - 1] === "card" && !inSpread(i - 1);
      total += i === 0 ? TILE : behindCard ? layout.step : FULL;
    } else {
      const front = i === 0 || kinds[i - 1] === "divider";
      const lead = i === 0 ? 0 : inSpread(i - 1) ? GAP : kind === "divider" || front ? layout.gap : 0;
      total += lead + (kind === "divider" ? layout.edge : front ? layout.head : layout.step);
    }
  });
  return total;
}

/** How far a layout has collapsed, as one tuple that can only fall as tiles are added: the dividers' edge null is a whole TILE. */
const collapse = (l: StackLayout) => [l.step, l.head, l.edge ?? TILE, l.gap] as const;
/** Which phase a layout is in, in the order a row passes through them. */
function phaseOf(l: StackLayout): 1 | 2 | 3 | 4 {
  if (l.edge === null) return 1;
  if (l.edge === TILE) return 2;
  return l.step < MIN_EDGE ? 4 : 3;
}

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

describe("odd widths", () => {
  it("a negative or NaN width is not a measure: the row fits", () => {
    expect(fits(50, -10)).toBe(true);
    expect(fits(50, -Infinity)).toBe(true);
    expect(planRow(cards(50), -10, false, null)).toEqual({ mode: "fit" });
  });

  it("a NaN width is not a measure either: the row fits", () => {
    expect(fits(50, Number.NaN)).toBe(true);
    expect(planRow(cards(50), Number.NaN, false, null)).toEqual({ mode: "fit" });
  });
});

describe("the overlap", () => {
  it("fills the width: each card behind a card advances the step", () => {
    // 92 for the first card whole, then nine cards sharing what is left.
    expect(stackLayout(cards(10), 600)).toEqual({ step: 56.44, head: TILE, edge: null, gap: GAP });
  });

  it("never advances more than a whole tile and its gap", () => {
    expect(stackLayout(cards(10), 793)).toEqual({ step: 77.88, head: TILE, edge: null, gap: GAP });
    expect(stackLayout(cards(10), 794)).toEqual({ step: FULL, head: TILE, edge: null, gap: GAP });
    expect(stackLayout(cards(10), 5000)).toEqual({ step: FULL, head: TILE, edge: null, gap: GAP });
  });

  it("goes down to a 3px edge, then on as a fraction of a pixel: no card is ever clipped", () => {
    expect(stackLayout(cards(10), PAD + TILE + 9 * MIN_EDGE)).toEqual({ step: MIN_EDGE, head: TILE, edge: null, gap: GAP });
    // One pixel narrower: 26px shared by nine cards, no floor.
    expect(stackLayout(cards(10), PAD + TILE + 9 * MIN_EDGE - 1)).toEqual({ step: 2.88, head: TILE, edge: null, gap: GAP });
    // Never zero, however little room there is.
    const crowded = stackLayout(cards(400), 40);
    expect(crowded.step).toBeGreaterThan(0);
    expect(crowded.edge).toBeNull();
  });

  it("advances a whole tile at a divider and at the row's end, overlapping only a card behind a card", () => {
    // d c c c c c d c c c c c d c c c c c: 17 advances after the first tile; 12 are card behind card.
    const kinds = parse("dcccccdcccccdccccc");
    expect(kinds).toHaveLength(18);
    // 92 + five whole advances (390) = 482 fixed; 12 overlapped.
    expect(stackLayout(kinds, 600)).toEqual({ step: 9.83, head: TILE, edge: null, gap: GAP });
    // A lone card between dividers never overlaps: nine tiles that fit stand as they are, and one pixel short goes edge-on.
    expect(stackLayout(parse("dcdcdcdcd"), fullWidth(9))).toEqual({ step: FULL, head: TILE, edge: null, gap: GAP });
    expect(stackLayout(parse("dcdcdcdcd"), fullWidth(9) - 1).edge).not.toBeNull();
  });
});

describe("the front cards narrow first, then the dividers go edge-on", () => {
  // Three sections of five cards: 3 dividers, 15 cards, 3 front cards.
  const kinds = parse("dcccccdcccccdccccc");

  it("hands what the dividers do not need to each section's front card", () => {
    // 20 padding and fifteen 3px cards = 65; at 400 the three dividers could each be 111.67 wide, 39.67 over a card.
    const l = stackLayout(kinds, 400);
    expect(l.edge).toBe(TILE);
    expect(l.step).toBe(MIN_EDGE);
    expect(l.head).toBeCloseTo(MIN_EDGE + 39.66, 2);
  });

  it("never makes a front card wider than a card", () => {
    // The overlap ends at 518; one pixel under it, the front cards still have more than a card to spare.
    expect(stackLayout(kinds, 517)).toEqual({ step: MIN_EDGE, head: TILE, edge: TILE, gap: 5.8 });
  });

  it("keeps the dividers whole until the front cards are down to the card step", () => {
    // 137 = padding, fifteen 3px cards and three 24px dividers: raw edge 24 → 72 at width 20 + 45 + 216 = 281.
    expect(stackLayout(kinds, 281)).toEqual({ step: MIN_EDGE, head: MIN_EDGE, edge: TILE, gap: 0 });
    expect(stackLayout(kinds, 280)).toEqual({ step: MIN_EDGE, head: MIN_EDGE, edge: 71.66, gap: 0 });
  });

  it("then shrinks the dividers to share what the cards' edges leave", () => {
    expect(stackLayout(kinds, 150)).toEqual({ step: MIN_EDGE, head: MIN_EDGE, edge: 28.33, gap: 0 });
    expect(stackLayout(kinds, 200)).toEqual({ step: MIN_EDGE, head: MIN_EDGE, edge: 45, gap: 0 });
  });

  it("holds the dividers at 24px, a target a finger or a pointer can hit", () => {
    expect(MIN_DIVIDER_EDGE).toBe(24);
    expect(stackLayout(kinds, 137)).toEqual({ step: MIN_EDGE, head: MIN_EDGE, edge: MIN_DIVIDER_EDGE, gap: 0 });
  });

  it("below that, the cards' edges give, as a fraction of a pixel, and the front cards with them", () => {
    // 136: padding 20, three 24px dividers 72, the 44px left shared by fifteen cards.
    expect(stackLayout(kinds, 136)).toEqual({ step: 2.93, head: 2.93, edge: MIN_DIVIDER_EDGE, gap: 0 });
    // Just before the cards hit their floor: still 24px dividers, the step a hundredth.
    expect(stackLayout(kinds, 92.2)).toEqual({ step: 0.01, head: 0.01, edge: MIN_DIVIDER_EDGE, gap: 0 });
  });

  it("only below that, with the cards at their floor, do the dividers give: the row stays on one line", () => {
    // Padding 20, fifteen strips at 0.01, the rest shared by the three dividers.
    const l = stackLayout(kinds, 90);
    expect(l).toEqual({ step: 0.01, head: 0.01, edge: 23.28, gap: 0 });
    expect(drawn(kinds, l)).toBeLessThanOrEqual(90);
    // Many dividers at a narrow width: the edge keeps falling and the row never overflows.
    const many = parse("dc".repeat(40));
    for (const width of [500, 300, 150, 60]) {
      const m = stackLayout(many, width);
      expect(m.step, `width=${width}`).toBe(0.01);
      expect(m.edge!, `width=${width}`).toBeLessThan(MIN_DIVIDER_EDGE);
      expect(m.edge!, `width=${width}`).toBeGreaterThan(0);
      expect(drawn(many, m), `width=${width}`).toBeLessThanOrEqual(width);
    }
  });

  it("the dividers never go under 24px while the cards can still give", () => {
    const many = parse("dcc".repeat(30));
    for (let width = 2000; width >= 20 + 30 * MIN_DIVIDER_EDGE + 60 * 0.01; width -= 7) {
      if (fits(many.length, width)) continue;
      const m = stackLayout(many, width);
      expect(m.edge === null || m.edge >= MIN_DIVIDER_EDGE, `width=${width}`).toBe(true);
      expect(drawn(many, m), `width=${width}`).toBeLessThanOrEqual(width + 1e-6);
    }
  });

  it("switches over as soon as the overlap would need a step under 3", () => {
    expect(stackLayout(kinds, 482 + 12 * MIN_EDGE).edge).toBeNull();
    expect(stackLayout(kinds, 482 + 12 * MIN_EDGE - 1).edge).toBe(TILE);
    // And picks up where the overlap left off: the front cards still a whole card.
    expect(stackLayout(kinds, 482 + 12 * MIN_EDGE - 1).head).toBe(TILE);
  });

  it("a row of nothing but dividers and single cards goes edge-on when it does not fit", () => {
    expect(stackLayout(parse("dcdcdcdcd"), 300).edge).not.toBeNull();
  });
});

describe("a long box never clips a card", () => {
  // Every tile drawn the way the stylesheet draws it must sit inside the row, as long as the dividers at their
  // 24px floor and the padding leave it any room at all (a row can hold at most (width - 20) / 24 dividers).
  const tiles = (n: number, every: number): TileKind[] => Array.from({ length: n }, (_, i) => (every > 0 && i % every === 0 ? "divider" : "card"));

  it.each([
    [400, 0, 800],
    [400, 0, 360],
    [400, 13, 800],
    [400, 13, 780],
    [400, 20, 600],
    [90, 7, 400],
  ])("%i tiles, a divider every %i, in %ipx", (n, every, width) => {
    const kinds = tiles(n, every);
    const layout = stackLayout(kinds, width);
    expect(layout.step).toBeGreaterThan(0);
    expect(drawn(kinds, layout)).toBeLessThanOrEqual(width + 1e-6);
  });

  it("with a section spread out, the pile around it still fits when the section does", () => {
    const kinds = tiles(120, 12);
    const section = sectionOf(kinds, 12);
    const layout = stackLayout(kinds, 1300, section);
    expect(drawn(kinds, layout, section)).toBeLessThanOrEqual(1300 + 1e-6);
  });
});

describe("one continuous collapse", () => {
  it("as tiles are added, every measure only falls, and the phases come in order", () => {
    const width = 900;
    const pattern = "dccccccc";
    let previous: ReturnType<typeof collapse> | null = null;
    let phase = 1;
    const seen = new Set<number>();
    for (let n = 1; n <= 700; n++) {
      const kinds = parse(pattern.repeat(Math.ceil(n / pattern.length)).slice(0, n));
      if (fits(n, width)) continue;
      const layout = stackLayout(kinds, width);
      const now = collapse(layout);
      if (previous) for (let k = 0; k < 4; k++) expect(now[k], `n=${n}`).toBeLessThanOrEqual(previous[k]);
      expect(phaseOf(layout), `n=${n}`).toBeGreaterThanOrEqual(phase);
      phase = phaseOf(layout);
      seen.add(phase);
      // Always one line: past the dividers' 24px, they give too.
      expect(drawn(kinds, layout), `n=${n}`).toBeLessThanOrEqual(width + 1e-6);
      previous = now;
    }
    expect([...seen].sort()).toEqual([1, 2, 3, 4]);
  });

  it("as the row narrows, the same holds, with no jump at a phase change", () => {
    const kinds = parse("dcccccdcccccdcccccdccccc");
    let previous: ReturnType<typeof collapse> | null = null;
    let phase = 1;
    for (let width = 1600; width >= 40; width -= 1) {
      if (fits(kinds.length, width)) continue;
      const layout = stackLayout(kinds, width);
      const now = collapse(layout);
      if (previous) {
        for (let k = 0; k < 4; k++) expect(now[k], `width=${width}`).toBeLessThanOrEqual(previous[k]);
        // A pixel less room never costs a front card or a divider more than the share of a pixel it must give up
        // (the dividers' whole pixel shared by the four sections' worth of strips, rounded).
        expect(previous[0] - now[0], `step at ${width}`).toBeLessThan(4);
        expect(previous[1] - now[1], `head at ${width}`).toBeLessThan(4);
        expect(previous[2] - now[2], `edge at ${width}`).toBeLessThan(2);
      }
      expect(phaseOf(layout), `width=${width}`).toBeGreaterThanOrEqual(phase);
      phase = phaseOf(layout);
      previous = now;
    }
  });
});

describe("a spread section wider than the row", () => {
  // The section's own tiles as drawn: whole, with a gap before each but the row's first.
  const sectionTiles = (section: Section) => (section.end - section.start) * TILE + (section.end - section.start - (section.start === 0 ? 1 : 0)) * GAP;

  it("takes nothing from the pile: the other dividers stay 24px or more and the pile fits the row", () => {
    // A divider and forty cards (the open section: 3,120px of whole tiles) and ten sections of four cards.
    const kinds = parse(`d${"c".repeat(40)}${"dcccc".repeat(10)}`);
    const section = sectionOf(kinds, 0);
    expect(section).toEqual({ start: 0, end: 41 });
    for (const width of [900, 500, 420, 400]) {
      const layout = stackLayout(kinds, width, section);
      expect(layout.edge, `width=${width}`).toBeGreaterThanOrEqual(MIN_DIVIDER_EDGE);
      expect(drawn(kinds, layout, section) - sectionTiles(section), `width=${width}`).toBeLessThanOrEqual(width + 1e-6);
    }
  });

  it("with the section in the middle, the pile around it still fits the row and keeps its dividers", () => {
    const kinds = parse(`${"dcccc".repeat(4)}d${"c".repeat(60)}${"dcccc".repeat(4)}`);
    const section = sectionOf(kinds, 20);
    const layout = stackLayout(kinds, 500, section);
    expect(layout.edge).toBeGreaterThanOrEqual(MIN_DIVIDER_EDGE);
    expect(drawn(kinds, layout, section) - sectionTiles(section)).toBeLessThanOrEqual(500 + 1e-6);
  });

  it("a row that starts mid-section: the cards before the first divider keep a normal overlap step, and nothing overflows", () => {
    // Thirty cards, then a divider whose section (sixty cards, 4,800px of whole tiles) is the open one.
    const kinds = parse(`${"c".repeat(30)}d${"c".repeat(60)}`);
    const section = sectionOf(kinds, 30);
    expect(section).toEqual({ start: 30, end: 91 });
    for (const width of [900, 600, 400]) {
      const layout = stackLayout(kinds, width, section);
      // The thirty leading cards solved against the whole row: the first whole, the other twenty-nine sharing the rest.
      expect(layout, `width=${width}`).toEqual({ step: Math.floor(((width - PAD - TILE) / 29) * 100) / 100, head: TILE, edge: null, gap: GAP });
      expect(layout.step, `width=${width}`).toBeGreaterThanOrEqual(MIN_EDGE);
      // The leading cards as drawn, apart from the section that wraps on its own lines.
      expect(PAD + TILE + 29 * layout.step, `width=${width}`).toBeLessThanOrEqual(width + 1e-6);
    }
  });

  it("a section that fits the row but leaves the pile no room counts as wide: the other dividers never crush, with no jump across the band", () => {
    // Eight sections of twelve cards, the fourth open: 13 whole tiles, 1,008px, so it is not wider than the row at 1028-1050,
    // but with its gaps and the other seven dividers at 24px there is no room left for the pile.
    const kinds = parse(`d${"c".repeat(12)}`.repeat(8));
    const section = sectionOf(kinds, 39);
    expect(section).toEqual({ start: 39, end: 52 });
    let previous: StackLayout | null = null;
    for (let width = 1050; width >= 1020; width -= 1) {
      const layout = stackLayout(kinds, width, section);
      expect(layout.edge, `width=${width}`).not.toBeNull();
      expect(layout.edge ?? 0, `width=${width}`).toBeGreaterThanOrEqual(MIN_DIVIDER_EDGE);
      expect(layout.step, `width=${width}`).toBeGreaterThanOrEqual(MIN_EDGE);
      expect(drawn(kinds, layout, section) - sectionTiles(section), `width=${width}`).toBeLessThanOrEqual(width + 1e-6);
      if (previous) {
        expect(previous.step - layout.step, `step at ${width}`).toBeLessThan(2);
        expect(previous.head - layout.head, `head at ${width}`).toBeLessThan(4);
        expect((previous.edge ?? TILE) - (layout.edge ?? TILE), `edge at ${width}`).toBeLessThan(2);
      }
      previous = layout;
    }
  });

  it("opening a wide section leaves the other sections at their closed overlap step or wider", () => {
    // Six sections, the third thirty cards (31 whole tiles, 2,394px) and the rest eight.
    const kinds = parse(Array.from({ length: 6 }, (_, s) => "d" + "c".repeat(s === 2 ? 30 : 8)).join(""));
    const section = sectionOf(kinds, 18);
    expect(section).toEqual({ start: 18, end: 49 });
    for (const width of [1200, 1600, 2000, 2400]) {
      const closed = stackLayout(kinds, width);
      const open = stackLayout(kinds, width, section);
      expect(closed.edge, `width=${width}`).toBeNull();
      expect(open.edge, `width=${width}`).toBeNull();
      expect(open.step, `width=${width}`).toBeGreaterThanOrEqual(closed.step);
      expect(open.step, `width=${width}`).toBeGreaterThanOrEqual(MIN_EDGE);
    }
  });

  it("goes down as far as a pile of its own would when the room is short, never to nothing", () => {
    const kinds = parse(`d${"c".repeat(40)}d${"c".repeat(10)}`);
    const section = sectionOf(kinds, 0);
    const layout = stackLayout(kinds, 60, section);
    expect(layout.edge).toBeGreaterThan(0);
    expect(drawn(kinds, layout, section) - sectionTiles(section)).toBeLessThanOrEqual(60 + 1e-6);
  });
});

describe("no jump anywhere", () => {
  // The sorted row, ten sections; and the unsorted row, nothing but cards.
  const patterns: [string, string][] = [
    ["sorted", "dcccccccc"],
    ["sorted, short sections", "dccc"],
    ["unsorted", "c"],
  ];
  const row = (pattern: string, n: number) => parse(pattern.repeat(Math.ceil(n / pattern.length)).slice(0, n));

  it.each(patterns)("%s: a card added changes the drawn row by no more than 2px, in every phase", (_name, pattern) => {
    for (const width of [600, 794, 1000, 1280]) {
      let previous: number | null = null;
      for (let n = 1; n <= 150; n++) {
        const kinds = row(pattern, n);
        if (fits(n, width)) continue;
        const now = drawn(kinds, stackLayout(kinds, width));
        if (previous !== null) expect(Math.abs(now - previous), `width=${width} n=${n}`).toBeLessThanOrEqual(2);
        previous = now;
      }
    }
  });

  it.each(patterns)("%s: a pixel of resize changes the drawn row by no more than 2px, in every phase", (_name, pattern) => {
    for (const n of [60, 100, 200]) {
      const kinds = row(pattern, n);
      let previous: number | null = null;
      for (let width = 1600; width >= 60; width -= 1) {
        if (fits(n, width)) continue;
        const now = drawn(kinds, stackLayout(kinds, width));
        if (previous !== null) expect(Math.abs(previous - now), `n=${n} width=${width}`).toBeLessThanOrEqual(2);
        previous = now;
      }
    }
  });

  it("the gap in front of the dividers and front cards falls from 6 to 0 before the front cards narrow", () => {
    const kinds = parse("dcccccdcccccdccccc");
    // The overlap ends at 518; the strips start with the gaps whole, and 5 gaps give up 30px by 488.
    expect(stackLayout(kinds, 517)).toEqual({ step: MIN_EDGE, head: TILE, edge: TILE, gap: 5.8 });
    expect(stackLayout(kinds, 503)).toMatchObject({ head: TILE, edge: TILE, gap: 3 });
    expect(stackLayout(kinds, 488)).toEqual({ step: MIN_EDGE, head: TILE, edge: TILE, gap: 0 });
    expect(stackLayout(kinds, 487).head).toBeLessThan(TILE);
  });
});

describe("a spread-out section", () => {
  const kinds = parse("dcccccdcccccdccccc");

  it("keeps its tiles whole, so the pile around it overlaps more", () => {
    // Tiles 6..11 stand whole: fixed grows to 794, with 8 overlapped.
    const section = sectionOf(kinds, 6);
    expect(section).toEqual({ start: 6, end: 12 });
    expect(stackLayout(kinds, 900, section)).toEqual({ step: 13.25, head: TILE, edge: null, gap: GAP });
  });

  it("counts its tiles whole when the rest goes edge-on", () => {
    // Padding 20, the six tiles of the section at 78 each (468), ten cards at 3px (30) and the 6px gap
    // before the divider that follows the section: 524. The two dividers still in the pile share the rest.
    expect(stackLayout(kinds, 600, sectionOf(kinds, 6))).toEqual({ step: MIN_EDGE, head: MIN_EDGE, edge: 38, gap: 0 });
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

describe("sections at the edges of a row", () => {
  it("an open section ending at the row's last tile runs to the row's end", () => {
    const kinds = parse("ccdcc");
    expect(sectionOf(kinds, 2)).toEqual({ start: 2, end: 5 });
    const plan = planRow(kinds, 330, false, 2);
    expect(plan).toMatchObject({ mode: "stacked", spread: { start: 2, end: 5 } });
    if (plan.mode === "stacked") expect(drawn(kinds, plan, plan.spread)).toBeLessThanOrEqual(330 + 0.5);
  });

  it("a spread section at index 0 keeps its tiles whole and the pile after it fits", () => {
    const kinds = parse("dccccccc");
    const plan = planRow(kinds, 250, false, 0);
    expect(plan).toMatchObject({ mode: "stacked", spread: { start: 0, end: 8 } });
    // The section is the whole row, so the pile is empty and there is nothing to solve.
    expect(stackLayout(kinds, 250, { start: 0, end: 8 })).toEqual({ step: FULL, head: TILE, edge: null, gap: GAP });
    const mixed = parse("dcccdccccc");
    const layout = stackLayout(mixed, 450, { start: 0, end: 4 });
    expect(drawn(mixed, layout, { start: 0, end: 4 })).toBeLessThanOrEqual(450 + 0.5);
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
    // Past the row's end is no section either.
    expect(planRow(kinds, 300, false, 99)).toMatchObject({ mode: "stacked", spread: null });
  });
});
