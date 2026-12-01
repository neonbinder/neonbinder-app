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

  test("every listed piece put back, one after another, leaves nothing out and reads in the generator's order", () => {
    let text = "1996 Score Dugout Collection Trout";
    for (const item of leftOutOfTitle(card, text)) text = titleWithPieceBack(card, text, item);
    expect(leftOutOfTitle(card, text)).toEqual([]);
    expect(text).toBe("1996 Score Dugout Collection Mike Trout #DD-11 RELIC /99 RC Cincinnati Reds");
  });

  test("whitespace in the text collapses to single spaces", () => {
    expect(titleWithPieceBack(card, "  Mike   Trout  ", "RC")).toBe("Mike Trout RC");
  });
});
