/**
 * NEO-714 — the cut list's ORDER, one test per pair of neighbouring steps.
 *
 * `generateListing.steps.test.ts` proves each step fires before some LATER step,
 * never before its immediate neighbour, so two adjacent rows of `ROW` could be
 * swapped without a red. Here each card holds the tokens of steps N and N+1
 * and is padded (a filler word in the set name, one character at a time) to
 * the first length at which the generator has to cut one of them. The lower
 * step's token must be the one that goes; the higher step's must survive.
 *
 * Jason (NEO-714, 2026-12-01): "PR 25812" is cut at step 12, after "Rookie" ->
 * "RC" (11) and before part of a team (13); 13-27 are the old 12-26 in order.
 * NEO-746 (Jason, 2026-12-06): Case Hit, SP and RC moved to 15-17, right after
 * the generational suffixes (14) and above the Tidy Up line, so the cameo is
 * 18 and everything after it moved down to match.
 *
 * NEO-904 (Jason: "only AU or AUTO or Autograph should be in a title, never
 * more than one of those"): the current build never adds an AUTO the title
 * already says, so step 4 has no token on it. Pairs 3/4 and 4/5 are built as
 * the build before NEO-864 and NEO-904 (`preNeo864`), whose text a stored
 * title may still be.
 *
 * Not covered, because the two tokens cannot sit on one card: 2/3 (a variation
 * card never says Base, NEO-693) and 10/11 (the second Rookie is only added when
 * the title does not already say Rookie, and step 11 needs a level that says it).
 */
import { describe, expect, test } from "vitest";
import { assessListingTitle, type ListingCardInputs } from "./generateListing";

type Pair = {
  lo: number;
  hi: number;
  /** The card, its set name built from `set` plus the filler. */
  card: (setName: string) => ListingCardInputs;
  /** The set name before any filler. */
  set: string;
  /** The lower step's token is in the title (trim-tolerant: no "#", no periods, no commas). */
  loIn: RegExp;
  /** The higher step's token is in the title. */
  hiIn: RegExp;
};

const base = (over: Partial<ListingCardInputs>) => (setName: string): ListingCardInputs => ({
  year: "2024",
  manufacturer: "Topps",
  setName,
  cardNumber: "",
  playerNames: ["Ichiro"],
  ...over,
});
const PAIRS: Pair[] = [
  {
    lo: 1, hi: 2, set: "Chrome Update Series",
    card: base({ titleLevels: [{ name: "Base", base: true }], otherAttributes: ["ERR"] }),
    loIn: /\bERR\b/, hiIn: /\bBase\b/,
  },
  {
    // Old build (`preNeo864`).
    lo: 3, hi: 4, set: "Chrome Black Gold Autographs",
    card: base({ cardVariation: "Sliding", autographed: "On Card", preNeo864: true }),
    loIn: /Variation: Sliding/, hiIn: /\bAUTO\b/,
  },
  {
    lo: 4, hi: 5, set: "Chrome Gold Rookie Autographs",
    card: base({ autographed: "On Card", isRookie: true, preNeo864: true }),
    loIn: /\bAUTO\b/, hiIn: /\bRC\b/,
  },
  {
    // NEO-904: the current build's pair that skips the AUTO step. The card's
    // names say no autograph word, so the title adds AUTO and step 4 has no token.
    lo: 3, hi: 5, set: "Chrome Gold Rookie",
    card: base({ cardVariation: "Sliding", isRookie: true, autographed: "On Card" }),
    loIn: /Variation: Sliding/, hiIn: /\bRC\b/,
  },
  {
    lo: 5, hi: 6, set: "Chrome Black Gold Rookie Relic",
    card: base({ isRookie: true, isRelic: true }),
    loIn: /\bRC\b/, hiIn: /\bRELIC\b/,
  },
  {
    lo: 6, hi: 7, set: "Chrome Sapphire Edition Relic",
    card: base({ titleLevels: [{ name: "Gold Rush", typeName: "Inserts" }], isRelic: true }),
    loIn: /\bRELIC\b/, hiIn: /Gold Rush Insert\b/,
  },
  {
    lo: 7, hi: 8, set: "Chrome Update Series",
    card: base({
      titleLevels: [{ name: "Future Stars", typeName: "Inserts" }, { name: "Gold", typeName: "Parallels" }],
    }),
    loIn: /Stars Insert\b/, hiIn: /Gold Parallel\b/,
  },
  {
    lo: 8, hi: 9, set: "Contenders Draft Pick",
    card: base({
      titleLevels: [{ name: "Prizm" }, { name: "Silver", typeName: "Parallels" }],
      sport: "Basketball",
    }),
    loIn: /Silver Parallel\b/, hiIn: /\bBasketball\b/,
  },
  {
    lo: 9, hi: 10, set: "Chrome Gold Wave Platinum",
    card: base({ sport: "Baseball", isRookie: true }),
    loIn: /\bBaseball\b/, hiIn: /\bRC Rookie\b/,
  },
  {
    lo: 11, hi: 12, set: "Chrome Update Series",
    card: base({ titleLevels: [{ name: "Rookie Debut" }], unnumberedPrintRun: 25812 }),
    loIn: /Rookie Debut/, hiIn: /PR 25812/,
  },
  {
    lo: 12, hi: 13, set: "Chrome Update Series",
    card: base({
      unnumberedPrintRun: 25812,
      teamNames: ["Los Angeles Dodgers"],
      teamSplits: [{ location: "Los Angeles", name: "Dodgers" }],
    }),
    loIn: /PR 25812/, hiIn: /Los Angeles Dodgers/,
  },
  {
    lo: 13, hi: 14, set: "Chrome Update Series Gold",
    card: base({
      playerNames: ["Bobby Witt Jr."],
      teamNames: ["New York Yankees"],
      teamSplits: [{ location: "New York", name: "Yankees" }],
    }),
    loIn: /New York/, hiIn: /Witt Jr\b/,
  },
  {
    lo: 14, hi: 15, set: "Chrome Update Series Gold",
    card: base({ playerNames: ["Bobby Witt Jr."], isCaseHit: true }),
    loIn: /Witt Jr\b/, hiIn: /Case Hit/,
  },
  {
    lo: 15, hi: 16, set: "Chrome Update Series Gold",
    card: base({ isCaseHit: true, shortPrint: "SP" }),
    loIn: /Case Hit/, hiIn: /\bSP\b/,
  },
  {
    lo: 16, hi: 17, set: "Chrome Update Series Gold",
    card: base({ shortPrint: "SSP", isRookie: true }),
    loIn: /\bSSP\b/, hiIn: /\bRC\b/,
  },
  {
    lo: 17, hi: 18, set: "Chrome Update Series Gold",
    card: base({ isRookie: true, cameoNames: ["Mookie Betts"] }),
    loIn: /\bRC\b/, hiIn: /Mookie Betts/,
  },
  {
    lo: 18, hi: 19, set: "Chrome Update Series Gold",
    card: base({ cameoNames: ["Mookie Betts"], teamNames: ["Dodgers"] }),
    loIn: /Mookie Betts/, hiIn: /\bDodgers\b/,
  },
  {
    lo: 19, hi: 20, set: "Chrome Update Series Gold",
    card: base({ cardNumber: "300", teamNames: ["Blue Jays"] }),
    loIn: /Blue Jays/, hiIn: /300/,
  },
  {
    lo: 20, hi: 21, set: "Chrome Update Series Gold",
    card: base({ cardNumber: "SSP-44", cardVariation: "Throwback Uniform" }),
    loIn: /SSP-44/, hiIn: /Throwback Uniform/,
  },
  {
    lo: 21, hi: 22, set: "Chrome Gold Wave Memorabilia",
    card: base({ cardVariation: "Throwback Uniform", isRelic: true }),
    loIn: /Throwback Uniform/, hiIn: /\bRELIC\b/,
  },
  {
    lo: 22, hi: 23, set: "Chrome Black Signature Memorabilia",
    card: base({ isRelic: true, autographed: "On Card" }),
    loIn: /\bRELIC\b/, hiIn: /\bAUTO\b/,
  },
  {
    lo: 23, hi: 24, set: "Chrome Pink Shimmer Signatures",
    card: base({ playerNames: ["Mike Trout"], autographed: "On Card" }),
    loIn: /\bAUTO\b/, hiIn: /\bMike\b/,
  },
  {
    lo: 24, hi: 25, set: "Chrome Update Series Gold",
    card: base({ playerNames: ["Mike Trout"], isRelic: true }),
    loIn: /\bMike\b/, hiIn: /\bRELIC\b/,
  },
  {
    lo: 25, hi: 26, set: "Chrome Update Series Gold",
    card: base({ isRelic: true, cardVariation: "Go" }),
    loIn: /\bRELIC\b/, hiIn: /: Go\b/,
  },
  {
    lo: 26, hi: 27, set: "Chrome Update Series Gold",
    card: base({ cardVariation: "Go", autographed: "On Card" }),
    loIn: /: Go\b/, hiIn: /\bAUTO\b/,
  },
];

/** The padded card's title, and its full (uncut) length is whatever the generator makes of it. */
function titleAt(p: Pair, pad: number): string {
  const setName = pad === 0 ? p.set : `${p.set} ${"X".repeat(pad)}`;
  return assessListingTitle(p.card(setName)).title;
}

describe("NEO-714 neighbouring cut steps: the lower goes first, the higher survives", () => {
  for (const p of PAIRS) {
    test(`step ${p.lo} goes before step ${p.hi}`, () => {
      // Unpadded, the title says both and is whole.
      const start = titleAt(p, 0);
      expect(p.loIn.test(start), `step ${p.lo} token in: ${start}`).toBe(true);
      expect(p.hiIn.test(start), `step ${p.hi} token in: ${start}`).toBe(true);
      expect(start.length).toBeLessThanOrEqual(80);

      // The first filler length at which the title loses either token.
      let pad = 1;
      let title = titleAt(p, pad);
      while (p.loIn.test(title) && p.hiIn.test(title) && pad < 120) title = titleAt(p, ++pad);
      expect(pad, "the filler never forced a cut").toBeLessThan(120);

      expect(p.loIn.test(title), `step ${p.lo} should have gone: ${title}`).toBe(false);
      expect(p.hiIn.test(title), `step ${p.hi} should have survived: ${title}`).toBe(true);
      expect(title.length).toBeLessThanOrEqual(80);
    });
  }
});
