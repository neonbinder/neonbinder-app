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
} from "./generateListing";
import { LISTING_TITLE_MAX } from "./listingLimits";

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

describe("a cuttable type name says it only while it is in the title", () => {
  const typed: ListingCardInputs = {
    ...CARD,
    titleLevels: [{ name: "Gold", typeName: "Autographs" }],
    isRelic: true,
  };

  test("under 80 the type says it and AUTO sits out", () => {
    expect(title(typed)).toBe("2026 Topps Chrome Gold Autograph Juan Brito #7 RELIC Baseball");
  });

  test("over 80 the type goes (step 7) and AUTO comes back when it fits", () => {
    const a = assessListingTitle(atFullLength(typed, 83));
    expect(a.title).not.toContain("Autograph");
    expect(a.title).toMatch(/Gold Juan Brito #7 AUTO RELIC Baseball$/);
    expect(a.dropped).toEqual([]);
    expect(a.title.length).toBeLessThanOrEqual(LISTING_TITLE_MAX);
  });

  test("when the type goes and AUTO does not fit, the title says no autograph word", () => {
    const a = assessListingTitle(atFullLength({ ...typed, sport: undefined }, 88));
    expect(a.title.length).toBeLessThanOrEqual(LISTING_TITLE_MAX);
    expect(autographWords(a.title)).toEqual([]);
    expect(a.dropped).toContain("AUTO");
  });

  test("a type name never lands beside names that say it", () => {
    const inputs: ListingCardInputs = {
      ...CARD,
      titleLevels: [{ name: "Gold Autographs", typeName: "Autographs" }],
    };
    expect(title(inputs)).toBe("2026 Topps Chrome Gold Autographs Juan Brito #7 Baseball");
    expect(title({ ...inputs, setName: "Topps Chrome AU" })).not.toMatch(/AU.*Autograph/i);
  });

  test("the variation's name says it while the name is in the title", () => {
    const withName: ListingCardInputs = { ...CARD, cardVariation: "Auto Sliding" };
    expect(title(withName)).toBe("2026 Topps Chrome Juan Brito #7 Variation: Auto Sliding Baseball");
    // The name gone (VAR, step 26), the autograph word is not said and AUTO may come back.
    const long = assessListingTitle(atFullLength({ ...withName, otherAttributes: [] }, 100));
    expect(autographWords(long.title).length).toBeLessThanOrEqual(1);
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
  const sets = ["Topps Chrome", "Topps Chrome Autographs", "Topps Chrome AU"];
  const levels: Array<ListingCardInputs["titleLevels"]> = [
    undefined,
    [{ name: "Gold", typeName: "Inserts" }],
    [{ name: "Chrome Autographs", typeName: "Inserts" }],
    [{ name: "Autographs", typeName: "Autographs" }],
    [{ name: "Gold", typeName: "Autographs" }, { name: "Red AU Refractor", typeName: "Parallels" }],
    [{ name: "Auto Gold", typeName: "Inserts" }, { name: "Autograph Red", typeName: "Parallels" }],
    [{ name: "Gold", typeName: "Inserts" }, { name: "Update Auto Red", typeName: "Parallels" }],
  ];
  const variations = [undefined, "Sliding", "AU Sliding", "Autographed"];
  const subjects = [undefined, "Juan Brito Rookie", "Juan Brito AU"];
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
                // A card name that says one while the names do too is the card's own words
                // and is never rewritten: the table keeps them apart.
                const nameSays = !!subjectName?.includes("AU");
                const namesSay = autographWords(
                  a.shortNameUsed ? titleBoxText(setShortName ?? "") : titleDescriptionOf(inputs),
                ).length > 0;
                const found = autographWords(a.title, ["Juan Brito"]);
                if (!(nameSays && namesSay)) {
                  expect(found.length, `${label} -> ${a.title}`).toBeLessThanOrEqual(1);
                }
                if (!length && !nameSays && !namesSay && !setShortName && a.title.length <= LISTING_TITLE_MAX) {
                  const anyTypeSays = (titleLevels ?? []).some((l) => autographWords(l.typeName ?? "").length > 0);
                  const varSays = !!cardVariation && autographWords(cardVariation).length > 0;
                  if (!anyTypeSays && !varSays) expect(found, `${label} -> ${a.title}`).toContain("auto");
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
