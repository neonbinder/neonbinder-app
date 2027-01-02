/**
 * NEO-864 and NEO-904 (existing text is never rewritten) — a title or
 * description the generator wrote BEFORE these two rules is still the
 * builder's own after them, and a hand edit written around the old wording is
 * still a hand edit that can be carried or swapped:
 *
 *   NEO-864  "2026 Topps Chrome Update Chrome Update Autographs ..." now reads
 *            "2026 Topps Chrome Update Autographs ...";
 *   NEO-904  a title carries one autograph word: "... Autographs ... AUTO" now
 *            reads "... Autographs ...", and a box text keeps its first one.
 *
 * `preNeo864Inputs` is the one flag for both; `earlierBuildInputs` derives
 * every earlier form from it, plus one form with only that flag when the rules
 * change the text, and the helpers built on it (`generatedTextForms`,
 * `retitleForSetName`, `carriedTitleRest`) read it. Modelled on
 * `preNeo852.forms.test.ts`.
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  earlierBuildInputs,
  generateListingDescription,
  preNeo1099Inputs,
  preNeo864Inputs,
  titleBoxText,
  titleDescription,
  titleDescriptionForms,
  type ListingCardInputs,
} from "./generateListing";
import { carriedTitleRest } from "./carriedTitle";
import { retitleForSetName } from "./setNameInTitles";
import { generatedTextForms } from "../storedCardTitle";

/** The ticket's card: the set's last words open the insert's name. */
const OVERLAP: ListingCardInputs = {
  year: "2026",
  manufacturer: "Topps",
  setName: "Topps Chrome Update",
  playerNames: ["Juan Brito"],
  printedPlayerNames: ["Juan Brito"],
  cardNumber: "AC-JB",
  sport: "Baseball",
  titleLevels: [
    { name: "Chrome Update Autographs", typeName: "Inserts" },
    { name: "Black Geometric Refractors", typeName: "Parallels" },
  ],
};
const OVERLAP_OLD = "2026 Topps Chrome Update Chrome Update Autographs Black Geometric Refractors Brito";
const OVERLAP_NEW = "2026 Topps Chrome Update Autographs Black Geometric Refractors Juan Brito #AC-JB";

/** A signed card whose set already says Autographs: the title used to say AUTO as well. */
const SIGNED: ListingCardInputs = {
  year: "2026",
  manufacturer: "Topps",
  setName: "Topps Chrome Autographs",
  playerNames: ["Juan Brito"],
  printedPlayerNames: ["Juan Brito"],
  cardNumber: "7",
  sport: "Baseball",
  autographed: "On Card",
};
const SIGNED_OLD = "2026 Topps Chrome Autographs Juan Brito #7 AUTO Baseball";
const SIGNED_NEW = "2026 Topps Chrome Autographs Juan Brito #7 Baseball";

/** A card the two rules leave alone. */
const PLAIN: ListingCardInputs = {
  year: "2026",
  manufacturer: "Topps",
  setName: "Topps Chrome",
  playerNames: ["Juan Brito"],
  cardNumber: "7",
  sport: "Baseball",
  insertName: "Gold",
};

describe("the two builds", () => {
  test("NEO-864: the ticket's title, then and now", () => {
    expect(assessListingTitle(preNeo864Inputs(OVERLAP)).title).toBe(OVERLAP_OLD);
    expect(assessListingTitle(OVERLAP).title).toBe(OVERLAP_NEW);
  });

  test("NEO-904: AUTO beside Autographs, then and now", () => {
    expect(assessListingTitle(preNeo864Inputs(SIGNED)).title).toBe(SIGNED_OLD);
    expect(assessListingTitle(SIGNED).title).toBe(SIGNED_NEW);
  });

  test("preNeo864Inputs sets the flag and never mutates the caller's inputs", () => {
    const pre = preNeo864Inputs(OVERLAP);
    expect(pre.preNeo864).toBe(true);
    expect(OVERLAP.preNeo864).toBeUndefined();
  });

  test("the descriptions: NEO-864 changes the opening line, NEO-904 changes nothing", () => {
    expect(generateListingDescription(preNeo864Inputs(OVERLAP)).split("\n")[0]).toContain(
      "Chrome Update Chrome Update Autographs",
    );
    expect(generateListingDescription(OVERLAP).split("\n")[0]).not.toContain("Update Chrome Update");
    expect(generateListingDescription(SIGNED)).toBe(generateListingDescription(preNeo864Inputs(SIGNED)));
  });
});

describe("earlierBuildInputs derives every form from the flag", () => {
  test("every earlier form carries it, but the one from before NEO-1099", () => {
    for (const card of [OVERLAP, SIGNED]) {
      const without = earlierBuildInputs(card).filter((b) => b.preNeo864 !== true);
      expect(without).toEqual([preNeo1099Inputs(card)]);
    }
  });

  test("a card the rules change has one more form: its title is the one written before", () => {
    const plain = earlierBuildInputs(PLAIN).length;
    expect(earlierBuildInputs(OVERLAP).length).toBe(plain + 1);
    expect(earlierBuildInputs(SIGNED).length).toBe(plain + 1);
    expect(earlierBuildInputs(OVERLAP).map((b) => assessListingTitle(b).title)).toContain(OVERLAP_OLD);
    expect(earlierBuildInputs(SIGNED).map((b) => assessListingTitle(b).title)).toContain(SIGNED_OLD);
  });

  test("a set name that carries two autograph words, or a card name that repeats the set's, is a change too", () => {
    const plain = earlierBuildInputs(PLAIN).length;
    // Nothing else on the card to read: no level, no signature, no variation, no box text.
    const twoInSet: ListingCardInputs = { ...PLAIN, insertName: undefined, setName: "Topps Chrome Autographs AU" };
    const named: ListingCardInputs = {
      ...PLAIN,
      insertName: undefined,
      setName: "Topps Chrome Autographs",
      subjectName: "Juan Brito AU",
    };
    expect(earlierBuildInputs(twoInSet)).toHaveLength(plain + 1);
    expect(earlierBuildInputs(named)).toHaveLength(plain + 1);
    expect(earlierBuildInputs(twoInSet).map((b) => assessListingTitle(b).title)).toContain(
      "2026 Topps Chrome Autographs AU Juan Brito #7 Baseball",
    );
    expect(earlierBuildInputs(named).map((b) => assessListingTitle(b).title)).toContain(
      "2026 Topps Chrome Autographs Juan Brito AU #7 Baseball",
    );
    // A name that says one with the set silent changes nothing: no extra form.
    expect(earlierBuildInputs({ ...PLAIN, insertName: undefined, subjectName: "Juan Brito AU" })).toHaveLength(plain);
  });

  test("a card they leave alone has no extra form (the forms it always had)", () => {
    expect(earlierBuildInputs(PLAIN)).toHaveLength(7);
    // A signed card whose names say nothing gets AUTO either way.
    expect(earlierBuildInputs({ ...PLAIN, autographed: "On Card" })).toHaveLength(7);
    // The form is the card's inputs from before NEO-1099 with only that flag
    // added; the pre-NEO-1099 form itself follows it.
    const extra = earlierBuildInputs(OVERLAP).at(-2);
    expect(extra).toEqual({ ...OVERLAP, preNeo1099: true, preNeo864: true });
  });

  test("no form from before NEO-864 builds today's title", () => {
    const older = earlierBuildInputs(OVERLAP).filter((b) => b.preNeo864 === true);
    expect(older.map((b) => assessListingTitle(b).title)).not.toContain(OVERLAP_NEW);
    // NEO-1099 leaves this card's title as it was, so its form reads as today.
    expect(assessListingTitle(preNeo1099Inputs(OVERLAP)).title).toBe(OVERLAP_NEW);
  });
});

describe("a title or description written before is still the generator's own", () => {
  test("generatedTextForms lists today's first, then the old one, and not a hand edit of it", () => {
    for (const [card, now, old] of [
      [OVERLAP, OVERLAP_NEW, OVERLAP_OLD],
      [SIGNED, SIGNED_NEW, SIGNED_OLD],
    ] as const) {
      const forms = generatedTextForms(card);
      expect(forms.titles[0]).toBe(now);
      expect(forms.titles).toContain(old);
      expect(forms.titles).not.toContain(`Signed ${old}`);
      expect(new Set(forms.titles).size).toBe(forms.titles.length);
    }
  });

  test("the old description is still the builder's own", () => {
    const forms = generatedTextForms(OVERLAP);
    expect(forms.descriptions[0]).toBe(generateListingDescription(OVERLAP));
    expect(forms.descriptions).toContain(generateListingDescription(preNeo864Inputs(OVERLAP)));
  });

  test("a card with neither change has the forms it always had", () => {
    expect(generatedTextForms(PLAIN).titles).toHaveLength(new Set(generatedTextForms(PLAIN).titles).size);
    const earlier = earlierBuildInputs(PLAIN).map((b) => assessListingTitle(b).title);
    expect(generatedTextForms(PLAIN).titles).toEqual([...new Set([assessListingTitle(PLAIN).title, ...earlier])]);
  });
});

describe("a set rename refreshes a generated title and leaves a real hand edit", () => {
  test.each([
    ["NEO-864", OVERLAP, OVERLAP_OLD, OVERLAP_NEW],
    ["NEO-904", SIGNED, SIGNED_OLD, SIGNED_NEW],
  ] as const)("%s: the old generated title refreshes to today's", (_name, card, old) => {
    const inputsAfter = { ...card, setShortName: "CU" };
    const out = retitleForSetName({
      storedTitle: old,
      inputsAfter,
      oldShortName: undefined,
      newShortName: "CU",
    });
    expect(out.kind).toBe("generated");
    if (out.kind !== "generated") return;
    expect(out.title).toBe(assessListingTitle(inputsAfter).title);
  });

  test.each([
    ["NEO-864", OVERLAP, OVERLAP_NEW],
    ["NEO-904", SIGNED, SIGNED_NEW],
  ] as const)("%s: a real hand edit of today's title stays", (_name, card, now) => {
    const out = retitleForSetName({
      storedTitle: `Wow ${now}`,
      inputsAfter: { ...card, setShortName: "CU" },
      oldShortName: undefined,
      newShortName: "CU",
    });
    expect(out.kind).toBe("leave");
  });

  test("a hand edit around the old doubled wording (NEO-864) still has its set name swapped", () => {
    const out = retitleForSetName({
      storedTitle: `Signed ${OVERLAP_OLD}`,
      inputsAfter: { ...OVERLAP, setShortName: "CU" },
      oldShortName: undefined,
      newShortName: "CU",
    });
    expect(out.kind).toBe("swapped");
    if (out.kind !== "swapped") return;
    expect(out.title).toBe("Signed CU Brito");
  });

  test("a hand edit around the title's old description with two autograph words (NEO-904) is swapped too", () => {
    const stored = "Signed 2026 Topps Chrome Autographs AU Brito";
    const card: ListingCardInputs = { ...SIGNED, insertName: "AU", setShortName: undefined };
    const out = retitleForSetName({
      storedTitle: stored,
      inputsAfter: { ...card, setShortName: "CU" },
      oldShortName: undefined,
      newShortName: "CU",
    });
    expect(out.kind).toBe("swapped");
    if (out.kind === "swapped") expect(out.title).toBe("Signed CU Brito");
    // The box text is swapped whole or as the title says it (its first autograph word only).
    const boxOld = "2026 Topps Chrome Autographs Gold AU Refractor";
    const boxCard: ListingCardInputs = { ...SIGNED, setShortName: boxOld };
    for (const said of [boxOld, titleBoxText(boxOld, boxCard)]) {
      const swapped = retitleForSetName({
        storedTitle: `Signed ${said} Brito`,
        inputsAfter: { ...boxCard, setShortName: "CU" },
        oldShortName: boxOld,
        newShortName: "CU",
      });
      expect(swapped.kind, said).toBe("swapped");
      if (swapped.kind === "swapped") expect(swapped.title).toBe("Signed CU Brito");
    }
  });
});

describe("a parallel carry reads the old wording", () => {
  // A title the hand edit may add a word to and still be 80 or under.
  const SHORT: ListingCardInputs = {
    year: "2026",
    manufacturer: "Topps",
    setName: "Topps Chrome Update",
    insertName: "Chrome Update Autographs",
    playerNames: ["Juan Brito"],
    cardNumber: "1",
  };
  const SHORT_OLD = "2026 Topps Chrome Update Chrome Update Autographs Insert Juan Brito #1";
  const SHORT_NEW = "2026 Topps Chrome Update Autographs Insert Juan Brito #1";

  test("the builder's own old title is no hand edit, and a hand edit of it is still carried", () => {
    expect(assessListingTitle(preNeo864Inputs(SHORT)).title).toBe(SHORT_OLD);
    expect(assessListingTitle(SHORT).title).toBe(SHORT_NEW);
    for (const [card, old] of [
      [SHORT, SHORT_OLD],
      [SIGNED, SIGNED_OLD],
    ] as const) {
      expect(carriedTitleRest({ sourceTitle: old, sourceFlagged: false, sourceInputs: card })).toBeUndefined();
      expect(
        carriedTitleRest({ sourceTitle: `Wow ${old}`, sourceFlagged: false, sourceInputs: card }),
      ).toBeDefined();
    }
  });

  test("the doubled description is found and carried as the rest, NEO-864", () => {
    expect(
      carriedTitleRest({ sourceTitle: `Wow ${SHORT_OLD}`, sourceFlagged: false, sourceInputs: SHORT }),
    ).toBe("Wow Juan Brito #1");
    expect(
      carriedTitleRest({ sourceTitle: `Wow ${SHORT_NEW}`, sourceFlagged: false, sourceInputs: SHORT }),
    ).toBe("Wow Juan Brito #1");
  });

  test("the un-deduped box text is found too, NEO-904", () => {
    const box = "2026 Topps Chrome Autographs Gold AU Refractor";
    const card: ListingCardInputs = { ...SIGNED, setShortName: box };
    for (const said of [box, titleBoxText(box, card)]) {
      expect(
        carriedTitleRest({ sourceTitle: `Wow ${said} Brito`, sourceFlagged: false, sourceInputs: card }),
      ).toBe("Wow Brito");
    }
  });

  test("the old forms are among the candidates", () => {
    expect(titleDescriptionForms(preNeo864Inputs(OVERLAP))).toContain(
      "2026 Topps Chrome Update Chrome Update Autographs Black Geometric Refractors",
    );
    expect(titleDescription(preNeo864Inputs(OVERLAP))).toBe(
      "2026 Topps Chrome Update Chrome Update Autographs Black Geometric Refractors",
    );
  });
});
