/**
 * NEO-714: the cut list's ORDER, one test per pair of neighbouring steps.
 *
 * `generateListing.steps.test.ts` proves each step fires before some LATER step,
 * never before its immediate neighbour, so two adjacent rows of `ROW` could be
 * swapped without a red. Here each card holds the tokens of steps N and N+1
 * and is padded (a filler word in the set name, one character at a time) to
 * the first length at which the generator has to cut one of them. The lower
 * step's token must be the one that goes; the higher step's must survive.
 *
 * NEO-1099 numbers the steps 1-26: Jr (13) and Case Hit (14) come before the
 * cameos (15) and the whole team (16), "Rookie" -> "RC" is 17, the number 18,
 * SP 19, RC 20, and a first name (23) always goes before AUTO (26).
 *
 * NEO-904: the current build never adds an AUTO the title already says, and the
 * steps that cut one are only in the build before NEO-1099. Those two pairs are
 * built with `preNeo864Inputs`.
 *
 * Not covered: 2/3 and 3/4 (step 3, a split season's end, has no token yet),
 * and 2 against 4 (a variation card never says Base, NEO-693).
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  preNeo864Inputs,
  type ListingCardInputs,
} from "./generateListing";

type Pair = {
  /** A pair of the table production ran before NEO-1099. */
  before?: true;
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
/** The card as the build before NEO-864 (and so before NEO-1099) built it. */
const before = (card: (setName: string) => ListingCardInputs) => (setName: string) =>
  preNeo864Inputs(card(setName));

const PAIRS: Pair[] = [
  {
    lo: 1, hi: 2, set: "Chrome Update Series",
    card: base({ titleLevels: [{ name: "Base", base: true }], otherAttributes: ["ERR"] }),
    loIn: /\bERR\b/, hiIn: /\bBase\b/,
  },
  {
    before: true,
    lo: 3, hi: 4, set: "Chrome Black Gold Autographs",
    card: before(base({ cardVariation: "Sliding", autographed: "On Card" })),
    loIn: /Variation: Sliding/, hiIn: /\bAUTO\b/,
  },
  {
    before: true,
    lo: 4, hi: 5, set: "Chrome Gold Rookie Autographs",
    card: before(base({ autographed: "On Card", isRookie: true })),
    loIn: /\bAUTO\b/, hiIn: /\bRC\b/,
  },
  {
    lo: 4, hi: 5, set: "Chrome Gold Rookie",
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
    lo: 10, hi: 11, set: "Chrome Update Series",
    card: base({ isRookie: true, unnumberedPrintRun: 25812 }),
    loIn: /\bRC Rookie\b/, hiIn: /PR 25812/,
  },
  {
    lo: 11, hi: 12, set: "Chrome Update Series",
    card: base({
      unnumberedPrintRun: 25812,
      teamNames: ["Los Angeles Dodgers"],
      teamSplits: [{ location: "Los Angeles", name: "Dodgers" }],
    }),
    loIn: /PR 25812/, hiIn: /Los Angeles Dodgers/,
  },
  {
    lo: 12, hi: 13, set: "Chrome Update Series Gold",
    card: base({
      playerNames: ["Bobby Witt Jr."],
      teamNames: ["New York Yankees"],
      teamSplits: [{ location: "New York", name: "Yankees" }],
    }),
    loIn: /New York/, hiIn: /Witt Jr\b/,
  },
  {
    lo: 13, hi: 14, set: "Chrome Update Series Gold",
    card: base({ playerNames: ["Bobby Witt Jr."], isCaseHit: true }),
    loIn: /Witt Jr\b/, hiIn: /Case Hit/,
  },
  {
    lo: 14, hi: 15, set: "Chrome Update Series Gold",
    card: base({ isCaseHit: true, cameoNames: ["Mookie Betts"] }),
    loIn: /Case Hit/, hiIn: /Mookie Betts/,
  },
  {
    lo: 15, hi: 16, set: "Chrome Update Series Gold",
    card: base({ cameoNames: ["Mookie Betts"], teamNames: ["Dodgers"] }),
    loIn: /Mookie Betts/, hiIn: /\bDodgers\b/,
  },
  {
    lo: 16, hi: 17, set: "Chrome Update Series Gold",
    card: base({ titleLevels: [{ name: "Rookie Debut" }], teamNames: ["Dodgers"] }),
    loIn: /\bDodgers\b/, hiIn: /Rookie Debut/,
  },
  {
    lo: 17, hi: 18, set: "Chrome Update Series Gold",
    card: base({ titleLevels: [{ name: "Rookie Debut" }], cardNumber: "300" }),
    loIn: /Rookie Debut/, hiIn: /300/,
  },
  {
    lo: 18, hi: 19, set: "Chrome Update Series Gold",
    card: base({ cardNumber: "300", shortPrint: "SSP" }),
    loIn: /300/, hiIn: /\bSSP\b/,
  },
  {
    lo: 19, hi: 20, set: "Chrome Update Series Gold",
    card: base({ shortPrint: "SSP", isRookie: true }),
    loIn: /\bSSP\b/, hiIn: /\bRC\b/,
  },
  {
    lo: 20, hi: 21, set: "Chrome Update Series Gold",
    card: base({ isRookie: true, cardVariation: "Throwback Uniform" }),
    loIn: /\bRC\b/, hiIn: /Throwback Uniform/,
  },
  {
    lo: 21, hi: 22, set: "Chrome Gold Wave Memorabilia",
    card: base({ cardVariation: "Throwback Uniform", isRelic: true }),
    loIn: /Throwback Uniform/, hiIn: /\bRELIC\b/,
  },
  {
    lo: 22, hi: 23, set: "Chrome Black Gold Memorabilia",
    card: base({ playerNames: ["Mike Trout"], isRelic: true }),
    loIn: /\bRELIC\b/, hiIn: /\bMike\b/,
  },
  {
    lo: 23, hi: 24, set: "Chrome Update Series Gold",
    card: base({ playerNames: ["Mike Trout"], isRelic: true }),
    loIn: /\bMike\b/, hiIn: /\bRELIC\b/,
  },
  {
    lo: 24, hi: 25, set: "Chrome Update Series Gold",
    card: base({ isRelic: true, cardVariation: "Go" }),
    loIn: /\bRELIC\b/, hiIn: /: Go\b/,
  },
  {
    lo: 25, hi: 26, set: "Chrome Update Series Gold",
    card: base({ cardVariation: "Go", autographed: "On Card" }),
    loIn: /: Go\b/, hiIn: /\bAUTO\b/,
  },
  {
    // NEO-1025: the first name goes before AUTO, even beside "Signatures".
    lo: 23, hi: 26, set: "Chrome Pink Shimmer Signatures",
    card: base({ playerNames: ["Mike Trout"], autographed: "On Card" }),
    loIn: /\bMike\b/, hiIn: /\bAUTO\b/,
  },
];

/** The padded card's title, and its full (uncut) length is whatever the generator makes of it. */
function titleAt(p: Pair, pad: number): string {
  const setName = pad === 0 ? p.set : `${p.set} ${"X".repeat(pad)}`;
  return assessListingTitle(p.card(setName)).title;
}

describe("NEO-714 neighbouring cut steps: the lower goes first, the higher survives", () => {
  for (const p of PAIRS) {
    test(`${p.before ? "before NEO-1099, " : ""}step ${p.lo} goes before step ${p.hi}`, () => {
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
