/**
 * NEO-904 (Jason, 2026-12-18): "only AU or AUTO or Autograph should be in a
 * title, never more than one of those". The forms are AU, AUTO, Autos,
 * Autograph, Autographs and Autographed, whole words. A title that already
 * says one is given no other: not the AUTO token, not a second word out of the
 * set, insert, parallel or variation names, not a box text's later ones. Titles
 * only: the description and sticker captions are untouched. The build before
 * (`preNeo864`) reads as it did.
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  generateListingDescription,
  leftOutOfTitle,
  preNeo864Inputs,
  titleBoxText,
  titleDescription,
  titleWithPieceBack,
  type ListingCardInputs,
  autographWordCount,
  preNeo1099Inputs,
} from "./generateListing";
import { LISTING_TITLE_MAX } from "./listingLimits";
import { carriedTitleRest, assessParallelCopyTitle } from "./carriedTitle";
import { retitleForSetName, titleShowsLeftOut } from "./setNameInTitles";

const WORDS = new Set(["au", "auto", "autos", "autograph", "autographs", "autographed"]);
/** How many autograph words a title carries (a person's own word aside). */
function autographWords(text: string, people: string[] = []): string[] {
  const own = new Set(people.flatMap((p) => p.toLowerCase().split(/\s+/)));
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter((w) => WORDS.has(w) && !own.has(w));
}

const CARD: ListingCardInputs = {
  year: "2026",
  manufacturer: "Topps",
  setName: "Topps Chrome",
  playerNames: ["Juan Brito"],
  cardNumber: "7",
  sport: "Baseball",
  autographed: "On Card",
};

/** Pads the set name so the title says its full words at exactly `fullLength` (as the cut tests do). */
function atFullLength(inputs: ListingCardInputs, fullLength: number): ListingCardInputs {
  const build = (pad: string): ListingCardInputs => ({
    ...inputs,
    setName: [inputs.setName ?? "", pad].filter(Boolean).join(" "),
  });
  const base = assessListingTitle(build("S")).title;
  if (base.length > LISTING_TITLE_MAX) throw new Error(`base too long: ${base}`);
  return build("S".padEnd(1 + fullLength - base.length, "x"));
}

/** The set name padded by `n` letters (a title whose length is known to the test). */
function padded(inputs: ListingCardInputs, n: number): ListingCardInputs {
  return { ...inputs, setName: `${inputs.setName ?? ""} ${"x".repeat(n)}` };
}

const title = (inputs: ListingCardInputs) => assessListingTitle(inputs).title;

describe("AU is an autograph word", () => {
  test("a set, insert or parallel that says AU gets no AUTO, under 80 and over", () => {
    for (const inputs of [
      { ...CARD, setName: "Topps Chrome AU" },
      { ...CARD, insertName: "AU Rookies" },
      { ...CARD, insertName: "Rookies", parallelName: "Gold AU" },
    ]) {
      expect(title(inputs)).not.toMatch(/\bAUTO\b/);
      expect(autographWords(title(inputs))).toEqual(["au"]);
      const over = assessListingTitle(atFullLength(inputs, 90));
      expect(autographWords(over.title).length).toBe(1);
      expect(over.title.length).toBeLessThanOrEqual(LISTING_TITLE_MAX);
    }
  });

  test("the title says AU, so leftOutOfTitle does not list AUTO", () => {
    const inputs = { ...CARD, setName: "Topps Chrome AU" };
    expect(leftOutOfTitle(inputs, "2026 Topps Chrome AU Juan Brito #7")).toEqual([]);
    for (const said of ["AU", "AUTO", "Autos", "Autograph", "Autographs", "Autographed"]) {
      expect(leftOutOfTitle(CARD, `2026 Topps Chrome Juan Brito #7 ${said}`), said).toEqual([]);
    }
    expect(leftOutOfTitle(CARD, "2026 Topps Chrome Juan Brito #7")).toEqual(["AUTO"]);
  });
});

describe("AUTO is never added when the title says an autograph word", () => {
  test.each(["AU", "AUTO", "Autos", "Autograph", "Autographs", "Autographed"])(
    "a set that says %s",
    (word) => {
      const inputs = { ...CARD, setName: `Topps Chrome ${word}` };
      expect(title(inputs)).toBe(`2026 Topps Chrome ${word} Juan Brito #7 Baseball`);
      const over = assessListingTitle(atFullLength(inputs, 95));
      expect(over.title).not.toMatch(/\bAUTO\b/i.test(word) ? /\bAUTO\b.*\bAUTO\b/ : /\bAUTO\b/);
      expect(autographWords(over.title).length).toBe(1);
      expect(over.dropped).not.toContain("AUTO");
    },
  );

  test("a card with names that say none still gets AUTO, under 80", () => {
    expect(title(CARD)).toBe("2026 Topps Chrome Juan Brito #7 AUTO Baseball");
    expect(title({ ...CARD, insertName: "Rookies", parallelName: "Gold" })).toContain("AUTO");
  });

  test("a repeated AUTO is not a step-4 cut: the full title never says it", () => {
    const inputs = atFullLength({ ...CARD, setName: "Topps Chrome Autographs", isRelic: true }, 80);
    const a = assessListingTitle(inputs);
    // At exactly 80 nothing is cut: no AUTO was ever there to cut first.
    expect(a.title.length).toBe(80);
    expect(a.title).toMatch(/Autographs Sx+ Juan Brito #7 RELIC Baseball$/);
    expect(a.tidyUp).toBe(false);
  });

  test("EXCH acts as it does when the card's name says AUTO: an ordinary chip, step 1", () => {
    const inputs = { ...CARD, setName: "Topps Chrome Autographs", otherAttributes: ["EXCH"] };
    expect(title(inputs)).toBe("2026 Topps Chrome Autographs Juan Brito #7 EXCH Baseball");
    // Beside AUTO, EXCH stays with it.
    expect(title({ ...CARD, otherAttributes: ["EXCH"] })).toBe("2026 Topps Chrome Juan Brito #7 AUTO EXCH Baseball");
    // The same chip goes first when the title is over (step 1), as with a card name that says AUTO.
    const over = assessListingTitle(atFullLength(inputs, 83));
    expect(over.title).not.toContain("EXCH");
    expect(over.tidyUp).toBe(false);
  });
});

describe("the card's name says it, in any form", () => {
  test.each(["AU", "AUTO", "Autos", "Autograph", "Autographs", "Autographed"])(
    "a card name with %s: no AUTO, under 80 and over",
    (word) => {
      const inputs = { ...CARD, subjectName: `Juan Brito ${word} Rookie` };
      expect(title(inputs)).toContain(`Juan Brito ${word} Rookie`);
      expect(autographWords(title(inputs)).length).toBe(1);
      const over = assessListingTitle(atFullLength(inputs, 92));
      expect(autographWords(over.title).length).toBe(1);
      expect(over.dropped).not.toContain("AUTO");
    },
  );

  test("a word that is a linked player's own name is never an autograph word", () => {
    const inputs: ListingCardInputs = { ...CARD, playerNames: ["Kevin Au"] };
    expect(title(inputs)).toBe("2026 Topps Chrome Kevin Au #7 AUTO Baseball");
    expect(autographWords(title(inputs), ["Kevin Au"])).toEqual(["auto"]);
    // The title is read the same way: "Au" the surname does not say it.
    expect(leftOutOfTitle(inputs, "2026 Topps Chrome Kevin Au #7")).toEqual(["AUTO"]);
    expect(leftOutOfTitle(inputs, "2026 Topps Chrome Kevin Au #7 AUTO")).toEqual([]);
    // A card name that carries the surname is the person, not the autograph.
    const named: ListingCardInputs = { ...inputs, subjectName: "Kevin Au Rookie Card" };
    expect(title(named)).toContain("AUTO");
  });
});

describe("a type name that says it is the one that yields (main's step 7 cut, made at the start)", () => {
  const typed: ListingCardInputs = {
    ...CARD,
    titleLevels: [{ name: "Gold", typeName: "Autographs" }],
    isRelic: true,
  };

  test("a signed card: the type sits out from the start and AUTO stays, under 80 and over", () => {
    expect(title(typed)).toBe("2026 Topps Chrome Gold Juan Brito #7 AUTO RELIC Baseball");
    const a = assessListingTitle(atFullLength(typed, 83));
    expect(a.title).not.toContain("Autograph");
    expect(a.title).toMatch(/Gold Juan Brito #7 AUTO RELIC/);
    expect(a.title.length).toBeLessThanOrEqual(LISTING_TITLE_MAX);
    // No piece hides and reappears: the type is never in the title on the way.
    for (let n = 0; n <= 70; n += 1) {
      const b = assessListingTitle(padded(typed, n));
      expect(b.title, `${n}`).not.toContain("Autograph");
      expect(autographWords(b.title).length, `${n}: ${b.title}`).toBeLessThanOrEqual(1);
    }
  });

  test("the example: insert Future Stars, type Autographs, AU on, is main's own title", () => {
    const inputs: ListingCardInputs = {
      year: "2024",
      setName: "Topps",
      insertName: "Future Stars",
      titleLevels: [{ name: "Future Stars", typeName: "Autographs" }],
      playerNames: ["Aiva Arquette"],
      cardNumber: "FS-12",
      teamNames: ["Seattle Mariners"],
      sport: "Baseball",
      autographed: "On Card",
    };
    expect(title(inputs)).toBe("2024 Topps Future Stars Aiva Arquette #FS-12 AUTO Seattle Mariners Baseball");
    expect(title(inputs)).toBe(title(preNeo864Inputs(inputs)));
  });

  test("a card that is not signed keeps the type's word, once", () => {
    const unsigned: ListingCardInputs = { ...typed, autographed: undefined };
    expect(title(unsigned)).toBe("2026 Topps Chrome Gold Autograph Juan Brito #7 RELIC Baseball");
  });

  test("the type sits out when the names, the card's name or the variation's name say one", () => {
    const unsigned: ListingCardInputs = { ...typed, autographed: undefined };
    expect(title({ ...unsigned, titleLevels: [{ name: "Dual Autographs", typeName: "Autographs" }] })).toBe(
      "2026 Topps Chrome Dual Autographs Juan Brito #7 RELIC Baseball",
    );
    expect(title({ ...unsigned, subjectName: "Juan Brito AU" })).toBe(
      "2026 Topps Chrome Gold Juan Brito AU #7 RELIC Baseball",
    );
    expect(title({ ...unsigned, cardVariation: "Auto Sliding" })).toBe(
      "2026 Topps Chrome Gold Juan Brito #7 RELIC Variation: Auto Sliding Baseball",
    );
  });

  test("a later type name goes when an earlier one stays", () => {
    const unsigned: ListingCardInputs = {
      ...CARD,
      autographed: undefined,
      titleLevels: [
        { name: "Gold", typeName: "Autographs" },
        { name: "Red", typeName: "Autos" },
      ],
    };
    expect(autographWords(title(unsigned))).toEqual(["autograph"]);
  });

  test("a type name never lands beside names that say it", () => {
    const inputs: ListingCardInputs = {
      ...CARD,
      titleLevels: [{ name: "Gold Autographs", typeName: "Autographs" }],
    };
    expect(title(inputs)).toBe("2026 Topps Chrome Gold Autographs Juan Brito #7 Baseball");
    expect(title({ ...inputs, setName: "Topps Chrome AU" })).not.toMatch(/AU.*Autograph/i);
  });

  test("the variation's name says it: AUTO is not given, as main treats the name as a repeat", () => {
    const withName: ListingCardInputs = { ...CARD, cardVariation: "Auto Sliding" };
    expect(title(withName)).toBe("2026 Topps Chrome Juan Brito #7 Variation: Auto Sliding Baseball");
    const long = assessListingTitle(atFullLength({ ...withName, otherAttributes: [] }, 100));
    expect(autographWords(long.title).length).toBeLessThanOrEqual(1);
  });
});

describe("a variation's name that says the word means AUTO is never given", () => {
  const varied: ListingCardInputs = { ...CARD, cardVariation: "Auto Sliding", isRelic: true };

  test("under 80 the variation's name says it and AUTO is not printed", () => {
    expect(title(varied)).toBe("2026 Topps Chrome Juan Brito #7 RELIC Variation: Auto Sliding Baseball");
  });

  test("the name is cut as ever (step 26) and AUTO never appears", () => {
    for (let n = 0; n <= 70; n += 1) {
      const a = assessListingTitle(padded(varied, n));
      expect(autographWords(a.title).length, `${n}: ${a.title}`).toBeLessThanOrEqual(1);
      expect(a.title, `${n}`).not.toMatch(/\bAUTO\b(?! Sliding)/);
    }
  });

  test("a card with no autograph word anywhere is cut to Tidy Up at step 26 (AUTO)", () => {
    const a = assessListingTitle(padded(CARD, 60));
    expect(a.tidyUpSteps).toEqual([18, 23, 26]);
    expect(a.dropped).toContain("AUTO");
    expect(a.title).toBe(assessListingTitle(preNeo864Inputs(padded(CARD, 60))).title);
  });

  test("EXCH is an ordinary chip while a name says the word; beside AUTO it rides with it", () => {
    const withExch: ListingCardInputs = { ...varied, otherAttributes: ["EXCH"] };
    expect(title(withExch)).toBe("2026 Topps Chrome Juan Brito #7 EXCH RELIC Variation: Auto Sliding Baseball");
    const signed: ListingCardInputs = {
      ...CARD,
      titleLevels: [{ name: "Gold", typeName: "Dual Autographs" }],
      isRelic: true,
      otherAttributes: ["EXCH"],
    };
    // The type sits out from the start, AUTO is given and EXCH follows it, at every length.
    for (let n = 0; n <= 70; n += 1) {
      const a = assessListingTitle(padded(signed, n));
      const words = a.title.split(/\s+/);
      if (words.includes("AUTO")) expect(words[words.indexOf("AUTO") + 1], a.title).toBe("EXCH");
      expect(autographWords(a.title).length, a.title).toBeLessThanOrEqual(1);
    }
    expect(title(padded(signed, 8))).toBe(`2026 Topps Chrome ${"x".repeat(8)} Gold Juan Brito #7 AUTO EXCH RELIC Baseball`);
  });

  test("a type name says nothing when the variation's name does: it sits out, and the name keeps its word", () => {
    const both: ListingCardInputs = {
      ...CARD,
      autographed: undefined,
      titleLevels: [{ name: "Gold", typeName: "Dual Autographs" }],
      cardVariation: "AU Sliding",
    };
    expect(title(both)).toBe("2026 Topps Chrome Gold Juan Brito #7 Variation: AU Sliding Baseball");
    for (let n = 0; n <= 60; n += 1) {
      const a = assessListingTitle(padded(both, n));
      expect(autographWords(a.title).length, `${n}: ${a.title}`).toBeLessThanOrEqual(1);
    }
  });

  test("the build before it reads as it did: AUTO is a repeat of the name and the steps are main's", () => {
    const a = assessListingTitle(preNeo864Inputs(padded(varied, 40)));
    expect(a.title).toBe(`2026 Topps Chrome ${"x".repeat(40)} Juan Brito RELIC VAR`);
  });
});

describe("the never-cut words keep to one too: the first in reading order stays", () => {
  const trout: ListingCardInputs = {
    ...CARD,
    playerNames: ["Mike Trout"],
    subjectName: "Mike Trout AU",
    insertName: "Chrome Autographs",
  };

  test("a set name that carries two keeps the first", () => {
    expect(title({ ...CARD, setName: "Topps Chrome Autographs AU" })).toBe(
      "2026 Topps Chrome Autographs Juan Brito #7 Baseball",
    );
    expect(titleDescription({ ...CARD, setName: "Topps Chrome Auto Autograph" })).toBe("2026 Topps Chrome Auto");
    // The build before it says the set whole.
    expect(titleDescription(preNeo864Inputs({ ...CARD, setName: "Topps Chrome Autographs AU" }))).toBe(
      "2026 Topps Chrome Autographs AU",
    );
  });

  test("the description says one: the card's name drops its later word, in the title only", () => {
    expect(title(trout)).toBe("2026 Topps Chrome Autographs Insert Mike Trout #7 Baseball");
    expect(title({ ...CARD, setName: "Topps Chrome Autographs AU", subjectName: "Juan Brito Auto" })).toBe(
      "2026 Topps Chrome Autographs Juan Brito #7 Baseball",
    );
    // The stored name is not changed.
    expect(trout.subjectName).toBe("Mike Trout AU");
    const over = assessListingTitle(atFullLength(trout, 95));
    expect(autographWords(over.title, ["Mike Trout"])).toEqual(["autographs"]);
  });

  test("a type name that says one sits out when the card's name does: the name keeps its word", () => {
    const typed: ListingCardInputs = {
      ...CARD,
      autographed: undefined,
      subjectName: "Juan Brito AU",
      titleLevels: [{ name: "Gold", typeName: "Autographs" }],
    };
    expect(title(typed)).toBe("2026 Topps Chrome Gold Juan Brito AU #7 Baseball");
    const over = assessListingTitle(atFullLength(typed, 84));
    expect(autographWords(over.title, ["Juan Brito"])).toEqual(["au"]);
  });

  test("with the description silent, the card's name keeps its word and AUTO is not added", () => {
    expect(title({ ...CARD, subjectName: "Juan Brito AU" })).toBe("2026 Topps Chrome Juan Brito AU #7 Baseball");
    expect(title({ ...CARD, subjectName: "Juan Brito AU Auto" })).toBe("2026 Topps Chrome Juan Brito AU Auto #7 Baseball");
  });

  test("a word that belongs to a linked player's name stays, and the name is never left empty", () => {
    expect(
      title({ ...CARD, playerNames: ["Kevin Au"], subjectName: "Kevin Au Rookie", insertName: "Autographs" }),
    ).toBe("2026 Topps Chrome Autographs Insert Kevin Au Rookie #7 Baseball");
    expect(title({ ...CARD, subjectName: "AU", insertName: "Autographs" })).toBe(
      "2026 Topps Chrome Autographs Insert AU #7 Baseball",
    );
  });

  test("the dropped word and the name are not left out", () => {
    const a = assessListingTitle(trout);
    expect(leftOutOfTitle(trout, a.title)).toEqual([]);
    expect(titleShowsLeftOut(trout, a.title)).toBe(false);
    expect(titleWithPieceBack(trout, a.title, "AU")).toBe(a.title);
    expect(titleWithPieceBack(trout, a.title, "AUTO")).toBe(a.title);
    expect(a.dropped).toEqual([]);
  });
});

describe("names that say more than one: the first in reading order stays", () => {
  const chain: ListingCardInputs = {
    ...CARD,
    titleLevels: [
      { name: "Chrome Autographs", typeName: "Inserts" },
      { name: "Gold AU Refractor", typeName: "Parallels" },
    ],
  };

  test("the insert's word stays and the parallel's later one goes, under 80 and over", () => {
    expect(title(chain)).toContain("Autograph");
    expect(autographWords(title(chain)).length).toBe(1);
    expect(titleDescription(chain)).toBe("2026 Topps Chrome Autographs Gold Refractor");
    const over = assessListingTitle(atFullLength(chain, 95));
    expect(autographWords(over.title).length).toBe(1);
    expect(over.title).not.toMatch(/\bAU\b/);
  });

  test("with only an insert name and a parallel name", () => {
    const inputs: ListingCardInputs = { ...CARD, insertName: "Autographs", parallelName: "Gold Auto Refractor" };
    expect(titleDescription(inputs)).toBe("2026 Topps Chrome Autographs Gold Refractor");
  });

  test("the set's word counts first", () => {
    const inputs: ListingCardInputs = { ...CARD, setName: "Topps Chrome Auto", insertName: "Autographs Gold" };
    expect(titleDescription(inputs)).toBe("2026 Topps Chrome Auto Gold");
  });

  test("the first one of a name that says two", () => {
    expect(titleDescription({ ...CARD, insertName: "AU Autographs Gold" })).toBe("2026 Topps Chrome AU Gold");
  });

  test("a level left with nothing reads as the level above", () => {
    expect(titleDescription({ ...CARD, insertName: "Autographs", parallelName: "AU" })).toBe(
      "2026 Topps Chrome Autographs",
    );
  });

  test("the Insert: and Parallel: lines of the description are unchanged", () => {
    const lines = generateListingDescription(chain).split("\n");
    expect(lines).toContain("Insert: Chrome Autographs.");
    expect(lines).toContain("Parallel: Gold AU Refractor.");
    expect(lines[0]).toContain("Gold AU Refractor");
  });

  test("the variation's name drops its autograph words when the description says one first", () => {
    const inputs: ListingCardInputs = { ...CARD, setName: "Topps Chrome Autographs", cardVariation: "AU Sliding" };
    expect(title(inputs)).toBe("2026 Topps Chrome Autographs Juan Brito #7 Variation: Sliding Baseball");
    // Nothing left: the token reads Variation alone.
    expect(title({ ...inputs, cardVariation: "AU" })).toBe(
      "2026 Topps Chrome Autographs Juan Brito #7 Variation Baseball",
    );
    // Over 80 the name is cut as ever.
    const over = assessListingTitle(atFullLength(inputs, 90));
    expect(autographWords(over.title).length).toBe(1);
  });

  test("the card's name comes before the variation", () => {
    const inputs: ListingCardInputs = { ...CARD, subjectName: "Juan Brito Auto Rookie", cardVariation: "AU Sliding" };
    expect(title(inputs)).toBe("2026 Topps Chrome Juan Brito Auto Rookie #7 Variation: Sliding Baseball");
  });

  test("the variation's own words: the first stays", () => {
    expect(title({ ...CARD, cardVariation: "Auto Autograph Gold" })).toBe(
      "2026 Topps Chrome Juan Brito #7 Variation: Auto Gold Baseball",
    );
  });

  test("leftOutOfTitle reads the name as the title says it", () => {
    const inputs: ListingCardInputs = { ...CARD, setName: "Topps Chrome Autographs", cardVariation: "AU Sliding" };
    const a = assessListingTitle(inputs);
    expect(leftOutOfTitle(inputs, a.title)).toEqual([]);
    // A text that says another autograph word leaves the variation's out, never to be put back.
    expect(leftOutOfTitle({ ...CARD, cardVariation: "Auto Gold" }, "2026 Topps Chrome Juan Brito AU #7 Variation: Gold")).toEqual([]);
  });
});

describe("the box text keeps only the first autograph word", () => {
  test("none or one stays verbatim", () => {
    expect(titleBoxText("2026 Topps Chrome Gold")).toBe("2026 Topps Chrome Gold");
    expect(titleBoxText("2026 Topps Chrome Autographs Gold")).toBe("2026 Topps Chrome Autographs Gold");
    expect(titleBoxText("  2026 Topps Chrome AU  ")).toBe("2026 Topps Chrome AU");
  });

  test("two or more: the later ones go", () => {
    expect(titleBoxText("2026 Topps Chrome Autographs Gold AU Refractor")).toBe(
      "2026 Topps Chrome Autographs Gold Refractor",
    );
    expect(titleBoxText("Autos Autographed Auto AU")).toBe("Autos");
  });

  test("the build before it says the box whole", () => {
    expect(titleBoxText("Chrome Autographs AU", preNeo864Inputs(CARD))).toBe("Chrome Autographs AU");
  });

  test("a title built from the box says one; the left-out line reads it that way", () => {
    // A long player and team push the builder's title over, so the box stands in.
    const inputs: ListingCardInputs = {
      ...CARD,
      setName: "Topps Chrome Update Series Sapphire Edition",
      setShortName: "2026 Topps Chrome Autographs Gold AU Refractor",
      playerNames: ["Alexander Hamilton Wellington"],
      teamNames: ["Los Angeles Dodgers Of Anaheim Alliance"],
      cardNumber: "ABCDEFGH-12345",
      printRun: 99,
    };
    const a = assessListingTitle(inputs);
    if (a.shortNameUsed) {
      expect(a.title).toContain("2026 Topps Chrome Autographs Gold Refractor");
      expect(autographWords(a.title)).toEqual(["autographs"]);
    }
    // The title that carries the whole box text, as an earlier build wrote it, is still the box's.
    expect(
      leftOutOfTitle({ ...inputs, setShortName: "Topps Chrome Autographs Gold AU Refractor" }, "Topps Chrome Autographs Gold AU Refractor Juan"),
    ).not.toContain("Topps");
  });
});

describe("a put-back never makes a second autograph word", () => {
  test("AUTO goes back once, when the text says none", () => {
    const text = "2026 Topps Chrome Juan Brito #7 Baseball";
    const back = titleWithPieceBack(CARD, text, "AUTO");
    expect(autographWords(back)).toEqual(["auto"]);
  });

  test("a piece that says one is not put back into text that already says one", () => {
    const inputs: ListingCardInputs = { ...CARD, setName: "Topps Chrome Autographs" };
    // The line can list "Autographs" and "AUTO" together when the text says neither.
    const text = "2026 Topps Chrome Juan Brito #7";
    const once = titleWithPieceBack(inputs, text, "Autographs");
    expect(autographWords(once)).toEqual(["autographs"]);
    expect(titleWithPieceBack(inputs, once, "AUTO")).toBe(once);
    expect(titleWithPieceBack(inputs, "2026 Topps Chrome Juan Brito #7 AUTO", "Autographs")).toBe(
      "2026 Topps Chrome Juan Brito #7 AUTO",
    );
    // The build before it puts both back.
    expect(autographWords(titleWithPieceBack(preNeo864Inputs(inputs), once, "AUTO")).length).toBe(2);
  });

  test("an autograph word the text lacks is not left out when the text has another", () => {
    const inputs: ListingCardInputs = { ...CARD, setName: "Topps Chrome Autographs" };
    expect(leftOutOfTitle(inputs, "2026 Topps Chrome Juan Brito #7 AUTO")).toEqual([]);
  });
});

describe("every combination keeps to one autograph word, and a signed card still says one", () => {
  const sets = ["Topps Chrome", "Topps Chrome Autographs", "Topps Chrome AU", "Topps Chrome Autographs AU"];
  const levels: Array<ListingCardInputs["titleLevels"]> = [
    undefined,
    [{ name: "Gold", typeName: "Inserts" }],
    [{ name: "Gold", typeName: "Autographs" }],
    [{ name: "Chrome Autographs", typeName: "Inserts" }],
    [{ name: "Autographs", typeName: "Autographs" }],
    [{ name: "Gold", typeName: "Autographs" }, { name: "Red AU Refractor", typeName: "Parallels" }],
    [{ name: "Auto Gold", typeName: "Inserts" }, { name: "Autograph Red", typeName: "Parallels" }],
    [{ name: "Gold", typeName: "Inserts" }, { name: "Update Auto Red", typeName: "Parallels" }],
  ];
  const variations = [undefined, "Sliding", "AU Sliding", "Autographed", "Auto"];
  const subjects = [undefined, "Juan Brito Rookie", "Juan Brito AU", "Auto Juan Brito Rookie"];
  const boxes = [undefined, "2026 Topps Chrome Gold", "2026 Topps Chrome Autographs Gold AU Refractor"];
  const lengths = [undefined, 84, 100];

  test("no title carries two, and a card whose names say none still gets AUTO under 80", () => {
    let checked = 0;
    for (const setName of sets)
      for (const titleLevels of levels)
        for (const cardVariation of variations)
          for (const subjectName of subjects)
            for (const setShortName of boxes)
              for (const length of lengths) {
                const raw: ListingCardInputs = {
                  ...CARD,
                  setName,
                  ...(titleLevels ? { titleLevels } : {}),
                  ...(cardVariation ? { cardVariation } : {}),
                  ...(subjectName ? { subjectName } : {}),
                  ...(setShortName ? { setShortName } : {}),
                };
                const inputs = length ? atFullLength(raw, length) : raw;
                const a = assessListingTitle(inputs);
                const label = JSON.stringify({ setName, titleLevels, cardVariation, subjectName, setShortName, length });
                const nameSays = autographWords(subjectName ?? "").length > 0;
                const namesSay = autographWords(
                  a.shortNameUsed ? titleBoxText(setShortName ?? "") : titleDescriptionOf(inputs),
                ).length > 0;
                const found = autographWords(a.title, ["Juan Brito"]);
                // At most one, ever: the set, the names, the card's name, the type names and the variation.
                expect(found.length, `${label} -> ${a.title}`).toBeLessThanOrEqual(1);
                if (!length && !nameSays && !namesSay && !setShortName && a.title.length <= LISTING_TITLE_MAX) {
                  // A type name yields: it never stops AUTO. Only the variation's name does.
                  const varSays = !!cardVariation && autographWords(cardVariation).length > 0;
                  if (!varSays) expect(found, `${label} -> ${a.title}`).toContain("auto");
                }
                checked += 1;
              }
    expect(checked).toBe(sets.length * levels.length * variations.length * subjects.length * boxes.length * lengths.length);
  });
});

/** The names' words as the title says them. */
function titleDescriptionOf(inputs: ListingCardInputs): string {
  return titleDescription(inputs);
}

describe("text written before NEO-904 reads as it did", () => {
  test("the build before it says AUTO beside a name that says Autographs, and AU is no autograph word", () => {
    const inputs = preNeo864Inputs({ ...CARD, setName: "Topps Chrome Autographs" });
    expect(title(inputs)).toBe("2026 Topps Chrome Autographs Juan Brito #7 AUTO Baseball");
    expect(title(preNeo864Inputs({ ...CARD, setName: "Topps Chrome AU" }))).toBe(
      "2026 Topps Chrome AU Juan Brito #7 AUTO Baseball",
    );
  });
});

describe("old text and hand edits read as main reads them", () => {
  const VLAD: ListingCardInputs = {
    year: "2024",
    manufacturer: "Topps",
    setName: "Topps Chrome Update",
    playerNames: ["Vladimir Guerrero Jr."],
    cardNumber: "CUA-VG",
    printRun: 25,
    sport: "Baseball",
    autographed: "On Card",
    titleLevels: [
      { name: "Rookie Autographs", typeName: "Inserts" },
      { name: "Orange Wave Autograph", typeName: "Parallels" },
    ],
  };

  test("D2: a piece goes back into an untouched old title where the build before it placed it", () => {
    const old = assessListingTitle(preNeo864Inputs(VLAD)).title;
    expect(old).toBe("2024 Topps Chrome Update RC Autographs Orange Wave Autograph Guerrero CUA-VG /25");
    expect(titleWithPieceBack(VLAD, old, "Vladimir")).toBe(
      "2024 Topps Chrome Update RC Autographs Orange Wave Autograph Vladimir Guerrero CUA-VG /25",
    );
    // The same as the build before it puts it back.
    expect(titleWithPieceBack(VLAD, old, "Vladimir")).toBe(titleWithPieceBack(preNeo864Inputs(VLAD), old, "Vladimir"));
  });

  test("D2: an old title with the set's last words twice, a piece goes back where the build before it put it", () => {
    const card: ListingCardInputs = {
      ...CARD,
      setName: "Topps Chrome Update",
      autographed: undefined,
      titleLevels: [
        { name: "Chrome Update Autographs", typeName: "Inserts" },
        { name: "Black Geometric Refractors", typeName: "Parallels" },
      ],
    };
    const old = assessListingTitle(preNeo864Inputs(card)).title;
    expect(old).toContain("Chrome Update Chrome Update Autographs Black");
    for (const piece of ["Autographs", "Black", "Geometric", "Refractors"]) {
      const text = old.replace(` ${piece}`, "");
      expect(titleWithPieceBack(card, text, piece), piece).toBe(old);
    }
  });

  const HAND: ListingCardInputs = {
    year: "2024",
    manufacturer: "Topps",
    setName: "Topps Chrome",
    playerNames: ["Vladimir Guerrero Jr."],
    cardNumber: "CUA-VG",
    printRun: 25,
    sport: "Baseball",
    teamNames: ["Seattle Mariners"],
    autographed: "On Card",
    titleLevels: [
      { name: "Rookie Autographs", typeName: "Inserts" },
      { name: "Gold Autographs", typeName: "Parallels" },
    ],
  };
  const EDIT = "2024 Topps Chrome Rookie Autographs Gold Auto Vladimir Guerrero Jr. #CUA-VG /25";

  test("D3: a hand edit with a stray autograph word after today's shorter description is not matched", () => {
    expect(titleDescription(HAND)).toBe("2024 Topps Chrome Rookie Autographs Gold");
    const out = retitleForSetName({
      storedTitle: EDIT,
      inputsAfter: { ...HAND, setShortName: "2024 Chrome RC Auto Gold" },
      oldShortName: undefined,
      newShortName: "2024 Chrome RC Auto Gold",
    });
    // No swap that leaves "Auto Gold Auto": main finds no match and rebuilds.
    expect(out.kind).toBe("generated");
    const same = retitleForSetName({
      storedTitle: EDIT,
      inputsAfter: preNeo864Inputs({ ...HAND, setShortName: "2024 Chrome RC Auto Gold" }),
      oldShortName: undefined,
      newShortName: "2024 Chrome RC Auto Gold",
    });
    expect(same.kind).toBe("generated");
  });

  test("D3: the same hand edit carries nothing for a parallel copy", () => {
    expect(carriedTitleRest({ sourceTitle: EDIT, sourceFlagged: false, sourceInputs: HAND })).toBeUndefined();
    expect(
      carriedTitleRest({ sourceTitle: EDIT, sourceFlagged: false, sourceInputs: preNeo864Inputs(HAND) }),
    ).toBeUndefined();
  });

  test("D5: box text goes into a title through titleBoxText; carried words add no second autograph word", () => {
    const box = "2024 Heritage Autos Black Auto";
    const copy: ListingCardInputs = {
      year: "2024",
      manufacturer: "Topps",
      setName: "Topps Heritage Autos Black Auto Refractor Sapphire Edition Padparadscha Superfractor",
      setShortName: box,
      playerNames: ["Vladimir Guerrero Jr."],
      cardNumber: "CUA-VG",
      printRun: 25,
      sport: "Baseball",
      teamNames: ["Seattle Mariners"],
      autographed: "On Card",
    };
    const a = assessParallelCopyTitle(copy, "Vladimir Guerrero Jr. Auto #CUA-VG");
    expect(a.title.startsWith("2024 Heritage Autos Black ")).toBe(true);
    expect(autographWords(a.title, ["Vladimir Guerrero Jr."])).toEqual(["autos"]);
    // The set-name swap puts the box text in the same way, and the carried words add none.
    const stored = "Signed 2024 Topps Heritage Autos Black Auto Refractor Auto Vladimir Guerrero Jr.";
    const out = retitleForSetName({
      storedTitle: stored,
      inputsAfter: { ...copy, setName: "Topps Heritage Autos Black Auto Refractor", setShortName: box },
      oldShortName: "2024 Topps Heritage Autos Black Auto Refractor",
      newShortName: box,
    });
    expect(out).toEqual({ kind: "swapped", title: "Signed 2024 Heritage Autos Black Vladimir Guerrero Jr." });
  });
});

/**
 * NEO-1099 (ruling 3b). Jason: "I'm fine with "Historic Autographs" couting as
 * AUTO for cards that also have Signature in them" and "we shouldn't lose the
 * Autographs from the insert name".
 */
describe("a maker's name is never the title's autograph word", () => {
  const aaron: ListingCardInputs = {
    year: "2026",
    manufacturer: "Historic Autographs",
    setName: "Historic Autographs 1963",
    titleLevels: [{ name: "Cut Autographs", typeName: "Inserts" }],
    playerNames: ["Hank Aaron"],
    cardNumber: "NNO",
    printRun: 3,
    isAutograph: true,
    sport: "Non Sport",
  };
  const inserted = (name: string): ListingCardInputs => ({
    ...aaron,
    titleLevels: [{ name, typeName: "Inserts" }],
  });

  test("the insert keeps its own Autographs", () => {
    expect(title(aaron)).toBe(
      "2026 Historic Autographs 1963 Cut Autographs Insert Hank Aaron /3 Non Sport",
    );
    expect(title(preNeo1099Inputs(aaron))).toBe(
      "2026 Historic Autographs 1963 Cut Insert Hank Aaron /3 Non Sport",
    );
  });

  test("a signed card whose words say neither gets AUTO", () => {
    expect(title(inserted("Legends"))).toBe(
      "2026 Historic Autographs 1963 Legends Insert Hank Aaron AUTO /3 Non Sport",
    );
    expect(leftOutOfTitle(inserted("Legends"), "2026 Historic Autographs 1963 Legends Hank Aaron /3")).toEqual([
      "AUTO",
    ]);
    expect(
      titleWithPieceBack(inserted("Legends"), "2026 Historic Autographs 1963 Legends Hank Aaron /3", "AUTO"),
    ).toContain("AUTO");
  });

  test("beside Signature the maker counts as the AUTO, and none is added or left out", () => {
    const signed = inserted("Cut Signatures");
    const a = assessListingTitle(signed);
    expect(a.title).toBe("2026 Historic Autographs 1963 Cut Signatures Insert Hank Aaron /3 Non Sport");
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
    expect(leftOutOfTitle(signed, a.title)).toEqual([]);
  });

  test("the box text and the word count pass over the maker's name", () => {
    const box = "Historic Autographs Cut Autographs AUTO";
    expect(titleBoxText(box, aaron)).toBe("Historic Autographs Cut Autographs");
    expect(titleBoxText(box, preNeo1099Inputs(aaron))).toBe("Historic Autographs Cut");
    expect(autographWordCount(aaron, "Historic Autographs Cut Autographs")).toBe(1);
    expect(autographWordCount(aaron, "Historic Autographs Cuts")).toBe(0);
  });
});
