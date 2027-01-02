/**
 * NEO-864 (Jason): "When the last words of the set's name are the first words
 * of the insert's name, say them once. It applies to every set and every
 * variant type." "2026 Topps Chrome Update Chrome Update Autographs ..." reads
 * "2026 Topps Chrome Update Autographs ...". The words must be side by side:
 * the set's LAST words and the level's FIRST words. The set keeps its words;
 * the level loses the repeat. Title and description agree; the "Insert: X."
 * lines still say the whole name. Text written before (`preNeo864`) reads as
 * it did.
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  generateListingDescription,
  preNeo864Inputs,
  titleDescription,
  type ListingCardInputs,
} from "./generateListing";
import { afterSetTail } from "../listingShortName";

const CARD: ListingCardInputs = {
  year: "2026",
  manufacturer: "Topps",
  setName: "Topps Chrome Update",
  playerNames: ["Juan Brito"],
  cardNumber: "AC-JB",
  sport: "Baseball",
};

/** The set's one-line description (no cut, no player): what the title says of the set and levels. */
const said = (inputs: ListingCardInputs) => titleDescription(inputs);
const title = (inputs: ListingCardInputs) => assessListingTitle(inputs).title;
const opening = (inputs: ListingCardInputs) => generateListingDescription(inputs).split("\n")[0];

describe("afterSetTail — the helper", () => {
  test.each([
    ["Topps Chrome Update", "Chrome Update Autographs", "Autographs"],
    ["Topps Chrome Update", "Update Autographs", "Autographs"],
    ["Topps Chrome Update", "Autographs", "Autographs"],
    ["Topps Chrome Update", "Chrome Update", ""],
    ["Topps Chrome Update", "chrome UPDATE autographs", "autographs"],
    ["Topps Chrome Updates", "Update Autographs", "Autographs"],
    ["Topps Chrome Autographs", "Auto Rookies", "Rookies"],
    ["Topps Allen & Ginter", "Allen & Ginter Relics", "Relics"],
    // an "&" is compared as itself, not as nothing
    ["Topps Allen & Ginter", "Allen Ginter Relics", "Allen Ginter Relics"],
    ["Topps Allen & Ginter", "Allen - Ginter Relics", "Allen - Ginter Relics"],
    // longest run wins
    ["Topps Gold Gold", "Gold Gold Rookies", "Rookies"],
    // only the set's trailing words, only the name's leading words
    ["Topps Chrome Update", "Update Chrome Update", "Chrome Update"],
    ["Topps Chrome Update", "Autographs Chrome Update", "Autographs Chrome Update"],
  ])("%s + %s reads %j", (set, name, expected) => {
    expect(afterSetTail(name, set)).toBe(expected);
  });

  test("nothing overlapping returns the name itself", () => {
    const name = "  Gold   Prospects ";
    expect(afterSetTail(name, "Topps Chrome")).toBe(name);
  });
});

describe("the title says the set's last words once", () => {
  test("the ticket's example, with the chain's levels", () => {
    const inputs: ListingCardInputs = {
      ...CARD,
      titleLevels: [
        { name: "Chrome Update Autographs", typeName: "Inserts" },
        { name: "Black Geometric Refractors", typeName: "Parallels" },
      ],
    };
    expect(title(inputs)).toBe(
      "2026 Topps Chrome Update Autographs Black Geometric Refractors Juan Brito #AC-JB",
    );
    expect(title(preNeo864Inputs(inputs))).toBe(
      "2026 Topps Chrome Update Chrome Update Autographs Black Geometric Refractors Brito",
    );
  });

  test("the same card with only an insert name and a parallel name", () => {
    const inputs: ListingCardInputs = {
      ...CARD,
      insertName: "Chrome Update Autographs",
      parallelName: "Black Geometric Refractors",
    };
    expect(title(inputs)).toBe(
      "2026 Topps Chrome Update Autographs Black Geometric Refractors Juan Brito #AC-JB",
    );
  });

  test("one word overlapping", () => {
    expect(said({ ...CARD, insertName: "Update Autographs" })).toBe("2026 Topps Chrome Update Autographs");
    expect(said({ ...CARD, titleLevels: [{ name: "Update Autographs", typeName: "Inserts" }] })).toBe(
      "2026 Topps Chrome Update Autographs",
    );
  });

  test("several words overlapping", () => {
    expect(said({ ...CARD, insertName: "Chrome Update Autographs" })).toBe(
      "2026 Topps Chrome Update Autographs",
    );
  });

  test("an ampersand is a word of its own", () => {
    const set = { ...CARD, setName: "Topps Allen & Ginter" };
    expect(said({ ...set, insertName: "Allen & Ginter Relics" })).toBe("2026 Topps Allen & Ginter Relics");
    // not the same words: left as they are
    expect(said({ ...set, insertName: "Allen Ginter Relics" })).toBe(
      "2026 Topps Allen & Ginter Allen Ginter Relics",
    );
  });

  test("case, a plural and the autograph spellings are folded", () => {
    expect(said({ ...CARD, insertName: "CHROME update Autographs" })).toBe(
      "2026 Topps Chrome Update Autographs",
    );
    expect(said({ ...CARD, setName: "Topps Chrome Updates", insertName: "Update Autographs" })).toBe(
      "2026 Topps Chrome Updates Autographs",
    );
    expect(said({ ...CARD, setName: "Topps Chrome Autographs", insertName: "Auto Rookies" })).toBe(
      "2026 Topps Chrome Autographs Rookies",
    );
  });

  test("the longest run wins", () => {
    expect(said({ ...CARD, setName: "Topps Gold Gold", insertName: "Gold Gold Rookies" })).toBe(
      "2026 Topps Gold Gold Rookies",
    );
  });

  test("a maker or year word stripped from the insert's name leaves no repeat behind", () => {
    expect(said({ ...CARD, insertName: "Topps Update Autographs" })).toBe(
      "2026 Topps Chrome Update Autographs",
    );
    expect(said({ ...CARD, insertName: "2026 Update Autographs" })).toBe(
      "2026 Topps Chrome Update Autographs",
    );
  });

  test("words that are not side by side stay", () => {
    const inputs: ListingCardInputs = { ...CARD, insertName: "1991 Topps Chrome Autographs" };
    expect(said(inputs)).toBe("2026 Topps Chrome Update 1991 Chrome Autographs");
    expect(said(inputs)).toBe(said(preNeo864Inputs(inputs)));
    const first: ListingCardInputs = { ...CARD, insertName: "Chrome Gold" };
    expect(said(first)).toBe("2026 Topps Chrome Update Chrome Gold");
  });

  test("no overlap reads as it did", () => {
    const inputs: ListingCardInputs = { ...CARD, insertName: "Autographs", parallelName: "Gold" };
    expect(said(inputs)).toBe("2026 Topps Chrome Update Autographs Gold");
    expect(title(inputs)).toBe(title(preNeo864Inputs(inputs)));
  });

  test("the whole set name and the last token collapse as they always did", () => {
    expect(said({ ...CARD, insertName: "Topps Chrome Update Autographs" })).toBe(
      "2026 Topps Chrome Update Autographs",
    );
    expect(said({ ...CARD, setName: "Chrome Update", insertName: "Chrome Update Autographs" })).toBe(
      "2026 Topps Chrome Update Autographs",
    );
    for (const inputs of [
      { ...CARD, insertName: "Topps Chrome Update Autographs" },
      { ...CARD, setName: "Chrome Update", insertName: "Chrome Update Autographs" },
    ]) {
      expect(said(inputs)).toBe(said(preNeo864Inputs(inputs)));
    }
  });

  test("an insert the set already says is left out, whole words or folded", () => {
    expect(said({ ...CARD, insertName: "Chrome Update" })).toBe("2026 Topps Chrome Update");
    expect(said({ ...CARD, insertName: "Chrome Updates" })).toBe("2026 Topps Chrome Update");
    expect(said({ ...CARD, titleLevels: [{ name: "Chrome Updates", typeName: "Inserts" }] })).toBe(
      "2026 Topps Chrome Update",
    );
  });

  test("every variant type: a Promo, a Parallel, a Short Print named after the set's tail", () => {
    for (const typeName of ["Promos", "Parallels", "Short Prints", "Rookies"]) {
      expect(said({ ...CARD, titleLevels: [{ name: "Chrome Update Gold", typeName }] })).toBe(
        "2026 Topps Chrome Update Gold",
      );
    }
  });

  test("a parallel that repeats the insert's words reads once under the collapsed insert", () => {
    const inputs: ListingCardInputs = {
      ...CARD,
      titleLevels: [
        { name: "Chrome Update Autographs", typeName: "Inserts" },
        { name: "Chrome Update Autographs Black", typeName: "Parallels" },
      ],
    };
    expect(said(inputs)).toBe("2026 Topps Chrome Update Autographs Black");
    const insertOnly: ListingCardInputs = {
      ...CARD,
      insertName: "Chrome Update Autographs",
      parallelName: "Chrome Update Autographs Black",
    };
    expect(said(insertOnly)).toBe("2026 Topps Chrome Update Autographs Black");
  });

  test("the type name still follows its level", () => {
    const inputs: ListingCardInputs = {
      ...CARD,
      titleLevels: [{ name: "Chrome Update Autographs", typeName: "Inserts" }],
    };
    expect(title(inputs)).toBe("2026 Topps Chrome Update Autographs Insert Juan Brito #AC-JB Baseball");
    expect(
      title({ ...CARD, titleLevels: [{ name: "Chrome Update Autographs Insert", typeName: "Inserts" }] }),
    ).toBe("2026 Topps Chrome Update Autographs Insert Juan Brito #AC-JB Baseball");
    // NEO-1099 (ruling 12): a level that is wholly the set's words is printed
    // when it fits, and takes the type name's place when both do not.
    const whole = { ...CARD, titleLevels: [{ name: "Chrome Update", typeName: "Inserts" }] };
    expect(title(whole)).toBe("2026 Topps Chrome Update Chrome Update Insert Juan Brito #AC-JB Baseball");
    expect(title({ ...whole, playerNames: ["Juan Brito Hernandez"] })).toBe(
      "2026 Topps Chrome Update Chrome Update Juan Brito Hernandez #AC-JB Baseball",
    );
  });
});

describe("the description's opening line agrees with the title", () => {
  test("with the chain's levels, and the type lines still say the whole name", () => {
    const inputs: ListingCardInputs = {
      ...CARD,
      titleLevels: [
        { name: "Chrome Update Autographs", typeName: "Inserts" },
        { name: "Black Geometric Refractors", typeName: "Parallels" },
      ],
    };
    const lines = generateListingDescription(inputs).split("\n");
    expect(lines[0]).toBe(
      "2026 Topps Chrome Update Autographs Black Geometric Refractors card of Juan Brito, #AC-JB.",
    );
    expect(lines).toContain("Insert: Chrome Update Autographs.");
    expect(lines).toContain("Parallel: Black Geometric Refractors.");
  });

  test("with only an insert name", () => {
    const inputs: ListingCardInputs = { ...CARD, insertName: "Chrome Update Autographs" };
    const lines = generateListingDescription(inputs).split("\n");
    expect(lines[0]).toBe("2026 Topps Chrome Update Autographs card of Juan Brito, #AC-JB.");
    expect(lines).toContain("Insert: Chrome Update Autographs.");
  });

  test("a parallel that opens with the insert stands for both", () => {
    const inputs: ListingCardInputs = {
      ...CARD,
      insertName: "Chrome Update",
      parallelName: "Chrome Update Autographs Black",
    };
    expect(opening(inputs)).toBe("2026 Topps Chrome Update Autographs Black card of Juan Brito, #AC-JB.");
  });

  test("an insert the set already says leaves only the set", () => {
    expect(opening({ ...CARD, insertName: "Chrome Updates" })).toBe(
      "2026 Topps Chrome Update card of Juan Brito, #AC-JB.",
    );
  });

  test("no overlap, and the whole-set-name and last-token cases, read as they did", () => {
    for (const inputs of [
      { ...CARD, insertName: "Autographs" },
      { ...CARD, insertName: "Topps Chrome Update Autographs" },
      { ...CARD, setName: "Chrome Update", insertName: "Chrome Update Autographs" },
      { ...CARD, insertName: "1991 Topps Chrome Autographs" },
    ]) {
      expect(generateListingDescription(inputs)).toBe(generateListingDescription(preNeo864Inputs(inputs)));
    }
  });

  test("text written before NEO-864 still says the words twice", () => {
    const inputs: ListingCardInputs = { ...CARD, insertName: "Chrome Update Autographs" };
    expect(opening(preNeo864Inputs(inputs))).toBe(
      "2026 Topps Chrome Update Chrome Update Autographs card of Juan Brito, #AC-JB.",
    );
  });
});
