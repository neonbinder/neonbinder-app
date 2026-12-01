/**
 * NEO-712 — `titleWithPieceBack`: a piece the "Left out to fit" list names is
 * put back where the generator's own full title (every cut step undone) says
 * it goes. Strings are exact: they are what an operator is handed to edit.
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  leftOutOfTitle,
  titleWithPieceBack,
  type ListingCardInputs,
} from "./generateListing";

const card = {
  year: "1996",
  manufacturer: "Score",
  setName: "Score Dugout Collection",
  cardNumber: "DD-11",
  playerNames: ["Mike Trout"],
  teamNames: ["Cincinnati Reds"],
  sport: "Baseball",
  isRookie: true,
  isRelic: true,
  printRun: 99,
} satisfies ListingCardInputs;


describe("titleWithPieceBack", () => {
  test("the order below is the generator's own for this card when nothing needs cutting", () => {
    expect(assessListingTitle({ ...card, teamNames: [], sport: undefined }).title).toBe(
      "1996 Score Dugout Collection Mike Trout #DD-11 RELIC /99 RC Rookie",
    );
  });

  test.each([
    // [text, item, result]
    ["1996 Score Dugout Collection Trout #DD-11 RELIC /99", "Mike", "1996 Score Dugout Collection Mike Trout #DD-11 RELIC /99"],
    ["1996 Score Dugout Collection Mike Trout RELIC /99 RC", "#DD-11", "1996 Score Dugout Collection Mike Trout #DD-11 RELIC /99 RC"],
    ["1996 Score Dugout Collection Mike Trout #DD-11 RELIC /99", "RC", "1996 Score Dugout Collection Mike Trout #DD-11 RELIC /99 RC"],
    ["1996 Score Dugout Collection Mike Trout #DD-11 RC", "RELIC", "1996 Score Dugout Collection Mike Trout #DD-11 RELIC RC"],
    ["1996 Score Dugout Collection Mike Trout DD-11 RELIC RC", "/99", "1996 Score Dugout Collection Mike Trout DD-11 RELIC /99 RC"],
    ["1996 Score Dugout Collection Mike Trout #DD-11 RELIC /99 RC", "Cincinnati Reds", "1996 Score Dugout Collection Mike Trout #DD-11 RELIC /99 RC Cincinnati Reds"],
    ["Mike Trout #DD-11", "1996 Score", "1996 Score Mike Trout #DD-11"],
  ])("%s + %s", (text, item, result) => {
    expect(titleWithPieceBack(card, text, item)).toBe(result);
  });

  test("a piece goes after the nearest earlier word of the full title the text still has", () => {
    // No "#DD-11" or RELIC in the text: /99 follows the player, the nearest word before it the text has.
    expect(titleWithPieceBack(card, "Mike Trout RC", "/99")).toBe("Mike Trout /99 RC");
  });

  test("with nothing before it in the text, it goes before the nearest later word, else at the end", () => {
    expect(titleWithPieceBack(card, "RC Cincinnati Reds", "Mike")).toBe("Mike RC Cincinnati Reds");
    expect(titleWithPieceBack(card, "", "RC")).toBe("RC");
    expect(titleWithPieceBack(card, "Something typed by hand", "RC")).toBe("Something typed by hand RC");
  });

  test("two copies of a word are told apart by their place (a team nickname after a parallel that says it)", () => {
    const reds = { ...card, parallelName: "Cincinnati Reds Red", parallelIsRole: true };
    const out = titleWithPieceBack(reds, "1996 Score Dugout Collection Cincinnati Reds Red Mike Trout", "RC");
    expect(out.endsWith(" RC")).toBe(true);
  });

  test("the box text stands in for the description when the title carries it", () => {
    const boxed = { ...card, setShortName: "Dugout" };
    expect(titleWithPieceBack(boxed, "Dugout Trout #DD-11", "Mike")).toBe("Dugout Mike Trout #DD-11");
  });

  test("a text with more copies of a word than the full title has still places the piece by the word's place in the full title", () => {
    // "Trout" is printed once in the full title, so its one place is its first copy in the text.
    expect(titleWithPieceBack(card, "Mike Trout Trout Trout RC", "#DD-11")).toBe("Mike Trout #DD-11 Trout Trout RC");
    expect(titleWithPieceBack(card, "1996 1996 Score Mike Trout 1996 RC", "Collection")).toBe(
      "1996 1996 Score Collection Mike Trout 1996 RC",
    );
  });

  describe("box text only partly in the title", () => {
    const boxed = { ...card, setShortName: "Dugout Collection" };

    test("the box is read as the description only when the title carries all of it", () => {
      // Only "Dugout" of "Dugout Collection": the description is the builder's own, so the
      // year and set words come before it, and "Collection" follows the word the text has.
      expect(titleWithPieceBack(boxed, "Dugout Mike Trout #DD-11", "1996 Score")).toBe(
        "1996 Score Dugout Mike Trout #DD-11",
      );
      expect(titleWithPieceBack(boxed, "Dugout Mike Trout #DD-11", "Collection")).toBe(
        "Dugout Collection Mike Trout #DD-11",
      );
      expect(titleWithPieceBack(boxed, "Dugout Trout #DD-11", "Mike")).toBe("Dugout Mike Trout #DD-11");
    });

    test("the whole box in the title: the year and set words it stands in for are not the full title's, so they go at the end as listed", () => {
      expect(titleWithPieceBack(boxed, "Dugout Collection Trout #DD-11", "Mike")).toBe(
        "Dugout Collection Mike Trout #DD-11",
      );
      expect(titleWithPieceBack(boxed, "Dugout Collection Mike Trout #DD-11", "RC")).toBe(
        "Dugout Collection Mike Trout #DD-11 RC",
      );
      expect(titleWithPieceBack(boxed, "Dugout Collection Mike Trout #DD-11", "1996 Score")).toBe(
        "Dugout Collection Mike Trout #DD-11 1996 Score",
      );
    });
  });

  describe("a piece with no word in it (only punctuation)", () => {
    test("there is no word to place it by, so it goes on the end as given", () => {
      expect(titleWithPieceBack(card, "1996 Score Dugout Collection Mike Trout #DD-11", "&")).toBe(
        "1996 Score Dugout Collection Mike Trout #DD-11 &",
      );
      expect(titleWithPieceBack(card, "", "&")).toBe("&");
    });

    test("an & in the text is glue, never the word a piece is placed by", () => {
      const two = { ...card, playerNames: ["Mike Trout", "Mookie Betts"] };
      expect(titleWithPieceBack(two, "Mike Trout & & Betts", "Mookie")).toBe("Mike Trout & Mookie & Betts");
    });
  });

  test("every listed piece put back, one after another, leaves nothing out and reads in the generator's order", () => {
    let text = "1996 Score Dugout Collection Trout";
    for (const item of leftOutOfTitle(card, text)) text = titleWithPieceBack(card, text, item);
    expect(leftOutOfTitle(card, text)).toEqual([]);
    expect(text).toBe("1996 Score Dugout Collection Mike Trout #DD-11 RELIC /99 RC Cincinnati Reds");
  });

  test("whitespace in the text collapses to single spaces", () => {
    expect(titleWithPieceBack(card, "  Mike   Trout  ", "RC")).toBe("Mike Trout RC");
  });

  // NEO-712 — every kind of pill, put back as the FULL title writes it. The
  // card's title is generated whole (it fits), the piece is cut out of it by
  // hand, and the pill the list then shows must put exactly that piece back:
  // the result is the generated title, character for character.
  describe("each pill kind restores what the full title prints", () => {
    const base = {
      year: "1996",
      manufacturer: "Score",
      setName: "Score Dugout Collection",
      cardNumber: "DD-11",
      playerNames: ["Mike Trout"],
    } satisfies ListingCardInputs;

    // [name, card, the piece as the full title prints it, the pill's label]
    const kinds: Array<[string, ListingCardInputs, string, string]> = [
      ["variation (a name)", { ...base, cardVariation: "Gold" }, "Variation: Gold", "Gold"],
      ["variation (no name)", { ...base, isVariation: true }, "Variation", "Variation"],
      ["team", { ...base, teamNames: ["Cincinnati Reds"] }, "Cincinnati Reds", "Cincinnati Reds"],
      ["card number", base, "#DD-11", "#DD-11"],
      ["print run", { ...base, printRun: 99 }, "/99", "/99"],
      ["RELIC", { ...base, isRelic: true }, "RELIC", "RELIC"],
      ["AUTO", { ...base, isAutograph: true }, "AUTO", "AUTO"],
      ["SP", { ...base, shortPrint: "SSP" }, "SSP", "SSP"],
      ["Reprint", { ...base, isReprint: true }, "Reprint", "Reprint"],
      ["Case Hit", { ...base, isCaseHit: true }, "Case Hit", "Case Hit"],
      ["a code", { ...base, otherAttributes: ["ERR"] }, "ERR", "ERR"],
      ["a cameo", { ...base, cameoNames: ["Shohei Ohtani"] }, "Shohei Ohtani", "Shohei Ohtani"],
      [
        "a second player, whole name (with the & the title prints)",
        { ...base, playerNames: ["Mike Trout", "Mookie Betts"] },
        "& Mookie Betts",
        "Mookie Betts",
      ],
      [
        "a first name",
        { ...base, playerNames: ["Mike Trout", "Mookie Betts"] },
        "Mike",
        "Mike",
      ],
      ["a year and set word", base, "Collection", "Collection"],
    ];

    test.each(kinds)("%s", (_name, inputs, printed, label) => {
      const fullTitle = assessListingTitle(inputs).title;
      expect(fullTitle).toContain(printed);
      // The first-name pill is the one piece cut from inside a name: cut it
      // from "Mike Trout" and the second player's whole name stays.
      const cut = fullTitle.replace(printed, "").replace(/\s+/g, " ").trim();
      expect(leftOutOfTitle(inputs, cut)).toContain(label);
      const back = titleWithPieceBack(inputs, cut, label);
      expect(back).toBe(fullTitle);
      expect(leftOutOfTitle(inputs, back)).toEqual([]);
    });

    test("RC is put back as RC alone: the title's second spelling, Rookie, is never listed", () => {
      const inputs = { ...base, isRookie: true };
      expect(assessListingTitle(inputs).title).toBe("1996 Score Dugout Collection Mike Trout #DD-11 RC Rookie");
      expect(leftOutOfTitle(inputs, "1996 Score Dugout Collection Mike Trout #DD-11")).toEqual(["RC"]);
      expect(titleWithPieceBack(inputs, "1996 Score Dugout Collection Mike Trout #DD-11", "RC")).toBe(
        "1996 Score Dugout Collection Mike Trout #DD-11 RC",
      );
    });

    test("a variation's pill restores 'Variation: <name>' between the number and the rest, not the bare name", () => {
      const inputs = { ...base, cardVariation: "Gold", isRookie: true };
      expect(titleWithPieceBack(inputs, "1996 Score Dugout Collection Mike Trout #DD-11 RC", "Gold")).toBe(
        "1996 Score Dugout Collection Mike Trout #DD-11 Variation: Gold RC",
      );
    });

    test("a second player's name is not given a second & when the text already has one", () => {
      const inputs = { ...base, playerNames: ["Mike Trout", "Mookie Betts"] };
      expect(titleWithPieceBack(inputs, "1996 Score Dugout Collection Mike Trout & Betts #DD-11", "Mookie")).toBe(
        "1996 Score Dugout Collection Mike Trout & Mookie Betts #DD-11",
      );
    });

    test("a team the full title does not print on its own (the variation says it) goes in as listed, at the end", () => {
      const inputs = { ...base, cardVariation: "Cincinnati Reds Red", teamNames: ["Cincinnati Reds"] };
      expect(titleWithPieceBack(inputs, "1996 Score Dugout Collection Mike Trout #DD-11", "Cincinnati Reds")).toBe(
        "1996 Score Dugout Collection Mike Trout #DD-11 Cincinnati Reds",
      );
    });
  });
});
