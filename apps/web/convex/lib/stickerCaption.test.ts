import { describe, expect, test } from "vitest";
import { generateListingTitle, type ListingCardInputs } from "../features/generateListing";
import {
  captionLevel,
  captionSingular,
  captionWordKey,
  copySerialText,
  normalizeStickerCaption,
  NO_CAPTION_WORDS,
  stickerCaptionBeforeNeo1056,
  STICKER_CAPTION_FIT,
  STICKER_CAPTION_MAX,
  gradedCaptionLevel,
  isGeneratedStickerCaption,
  stickerCaptionFor as captionFor,
  stickerCaptionResult as captionResult,
  type CaptionWords,
} from "./stickerCaption";

/**
 * The table every test below that does not name its own words reads: the two
 * droppable words the table starts with (NEO-863 had them in code), and nothing
 * else, so the generator's older behaviour is held as it was.
 */
const TABLE: CaptionWords = { ...NO_CAPTION_WORDS, droppable: new Set(["dual", "refractor"]) };
const stickerCaptionFor = (inputs: ListingCardInputs, words: CaptionWords = TABLE) => captionFor(inputs, words);
const stickerCaptionResult = (inputs: ListingCardInputs, words: CaptionWords = TABLE) => captionResult(inputs, words);

/**
 * NEO-831 — the sticker caption generator. Jason, 2026-12-14: full form
 * "[Year] [Set] [Insert] [Parallel] [card number] [Last Name] [Print Run]",
 * dropped in the order year, set, number, last name, insert, parallel, print
 * run to fit 15, never fewer than 2 pieces, "Gold /50" and "#38 Griffey" as the
 * floor's examples, the "#" dropped silently when it does not fit. Since NEO-929
 * the last name is held to 20 (Jason, 2026-12-21: "we should drop name but at 20
 * not 15 character limits"). Since NEO-1056 the order is year, set, last name,
 * the variant levels, card number, print run (Jason, 2026-12-28: "card number is
 * more valuable than name. Most names are printed on the card.", and "Drop the
 * insert name"), and past the year and set a caption with its number stands at
 * 20, so that first example is now "Gold #5 Griffey /50". The dropped pieces
 * then come back where they fit (Jason, 2026-12-28: "drop things one at a time
 * but bring back to maximize usage of the 15-20 characters"), the year and set
 * only when the "#" can stay (Jason: "Keep the #"). The serial number outlasts
 * the card number (Jason: "Serial Number should always stay"; "PR N": "Keep it
 * to the end"), so a number too long to sit beside the print run is left out;
 * the year and set do not take its place.
 */

const griffey: ListingCardInputs = {
  cardNumber: "38",
  playerNames: ["Ken Griffey Jr."],
  year: "1989",
  manufacturer: "Upper Deck",
  setName: "Upper Deck",
  parallelName: "Base",
};

describe("Jason's examples", () => {
  test("a base card keeps its number and last name: the year does not come back at the cost of the #", () => {
    // "1989 38 Griffey" would be 15 (Jason: "Keep the #").
    expect(stickerCaptionFor(griffey)).toBe("#38 Griffey");
    expect(stickerCaptionFor({ ...griffey, year: undefined })).toBe("#38 Griffey");
  });

  test("a numbered parallel keeps every piece that fits 20: Gold #5 Griffey /50", () => {
    expect(
      stickerCaptionFor({
        ...griffey,
        cardNumber: "5",
        parallelName: "Gold",
        parallelIsRole: true,
        printRun: 50,
      }),
    ).toBe("Gold #5 Griffey /50");
  });

  test("the # drops silently when it will not fit", () => {
    expect(stickerCaptionFor({ cardNumber: "123", playerNames: ["Hank Schlegelste"] })).toBe("123 Schlegelste");
  });
});

describe("the full form and the drop order", () => {
  test("a caption that fits 15 keeps every piece, in reading order", () => {
    expect(stickerCaptionFor({ cardNumber: "7", playerNames: ["Ken Griffey Jr."], printRun: 5 })).toBe("#7 Griffey /5");
    expect(stickerCaptionFor({ cardNumber: "1", manufacturer: "Topps", setName: "Finest" })).toBe("Topps Finest #1");
  });

  test("the year drops first, then the set, then the last name", () => {
    const card: ListingCardInputs = {
      cardNumber: "7",
      playerNames: ["Ken Griffey Jr."],
      year: "1996",
      setName: "Score",
      insertName: "Hit",
      printRun: 5,
    };
    // "1996 Score Hit #7 Griffey /5" 28 -> "Score Hit #7 Griffey /5" 23
    // -> "Hit #7 Griffey /5" 17, which stands: the name and number are held to 20.
    expect(stickerCaptionFor(card)).toBe("Hit #7 Griffey /5");
    // Over 20 with the name: the name goes and the number stays, and the set comes back.
    expect(stickerCaptionFor({ ...card, playerNames: ["Hank Schlegelsteinhaus"] })).toBe("Score Hit #7 /5");
  });

  test("the last name drops first, then the top level, then the one under it; the number stays", () => {
    const card: ListingCardInputs = {
      cardNumber: "7",
      playerNames: ["Ken Griffey Jr."],
      insertName: "Dugout Collection",
      parallelName: "Refractor Gold",
      parallelIsRole: true,
      printRun: 25,
    };
    expect(stickerCaptionFor(card)).toBe("Refractor Gold 7 /25");
    // One level and the number are 24 with the serial number, so the level goes too, and the name is back.
    expect(stickerCaptionFor({ ...card, parallelName: undefined })).toBe("#7 Griffey /25");
    // The name goes first: the insert and number are two pieces, 19 without the "#".
    expect(stickerCaptionFor({ ...card, parallelName: undefined, printRun: undefined })).toBe("Dugout Collection 7");
  });

  test("the # goes on its own, before a piece drops, when that is enough", () => {
    // "1989 #38 Griffey" is 16; without the "#" it is 15, and the year stays.
    const card = { ...griffey, manufacturer: undefined, setName: undefined };
    expect(stickerCaptionFor(card)).toBe("1989 38 Griffey");
    // One character more in the number and the # cannot save it: the year goes.
    expect(stickerCaptionFor({ ...card, cardNumber: "438" })).toBe("#438 Griffey");
  });
});

describe("a copy's own serial number (NEO-929)", () => {
  const withSerial = (inputs: ListingCardInputs, serial: string) =>
    captionResult(inputs, TABLE, copySerialText(serial, inputs.printRun));

  test("Jason's example: card 146 of 200 says Name 146/200", () => {
    const card = { ...griffey, printRun: 200 };
    expect(stickerCaptionFor(card)).toBe("38 Griffey /200");
    expect(withSerial(card, "146/200")).toEqual({ caption: "#38 Griffey 146/200", level: "check" });
  });

  test("reads the ways a seller types it; anything else is no serial number", () => {
    expect(copySerialText("146/200", 200)).toBe("146/200");
    expect(copySerialText(" 146 / 200 ", 200)).toBe("146/200");
    expect(copySerialText("#146", 200)).toBe("146/200");
    expect(copySerialText("146 of 200", undefined)).toBe("146/200");
    expect(copySerialText("07/25", 25)).toBe("07/25");
    expect(copySerialText("200/200", 200)).toBe("200/200");
    expect(copySerialText("146", undefined)).toBeUndefined();
    // Not a number this card can carry: out of another run, over the run, or 0.
    expect(copySerialText("146/200", 250)).toBeUndefined();
    expect(copySerialText("300/200", 200)).toBeUndefined();
    expect(copySerialText("300", 200)).toBeUndefined();
    expect(copySerialText("0", 200)).toBeUndefined();
    expect(copySerialText("0/0", undefined)).toBeUndefined();
    expect(copySerialText("on back", 200)).toBeUndefined();
    expect(copySerialText("", 200)).toBeUndefined();
    expect(copySerialText(undefined, 200)).toBeUndefined();
  });

  test("the levels go before the number and the serial number, and the last name comes back", () => {
    const card: ListingCardInputs = {
      cardNumber: "7",
      playerNames: ["Ken Griffey Jr."],
      insertName: "Dugout Collection",
      printRun: 25,
    };
    expect(withSerial(card, "12/25")).toEqual({ caption: "#7 Griffey 12/25", level: "check" });
  });

  test("a number that can't sit beside the serial number and PR N is left out, and the name comes back", () => {
    const card: ListingCardInputs = {
      cardNumber: "USC104b",
      playerNames: ["Ken Fox"],
      insertName: "Dugout Collection",
      printRun: 25,
      unnumberedPrintRun: 25812,
    };
    expect(withSerial(card, "12/25")).toEqual({ caption: "Fox 12/25 PR 25812", level: "check" });
  });
});

describe("the last name is held to 20, not 15 (NEO-929)", () => {
  const card: ListingCardInputs = {
    cardNumber: "5",
    playerNames: ["Juan Soto"],
    year: "2024",
    setName: "Chrome",
    titleLevels: [{ name: "Gold" }],
    printRun: 250,
  };

  test("with the serial number, parallel, number and name: Gold #5 Soto 146/250, blue", () => {
    expect(stickerCaptionResult(card)).toEqual({ caption: "Gold #5 Soto /250", level: "check" });
    expect(captionResult(card, TABLE, "146/250")).toEqual({ caption: "Gold #5 Soto 146/250", level: "check" });
  });

  test("exactly 20 keeps the name; at 21 it drops", () => {
    const named = (name: string) => stickerCaptionResult({ ...card, playerNames: [name], printRun: 50 });
    expect(named("Hank Abcdefgh")).toEqual({ caption: "Gold #5 Abcdefgh /50", level: "check" });
    // 21 with the "#", 20 without it: the "#" goes and the name stays.
    expect(named("Hank Abcdefghi")).toEqual({ caption: "Gold 5 Abcdefghi /50", level: "check" });
    // Too long to come back; the year would fit only without the "#", so it stays out too.
    expect(named("Hank Abcdefghij")).toEqual({ caption: "Gold #5 /50", level: "clean" });
  });

  test("the year and set still drop at 15, before the name is weighed", () => {
    // "2024 Gold #5 Soto" is 17 and would fit 20; the year still goes.
    expect(stickerCaptionFor({ ...card, setName: undefined, printRun: undefined })).toBe("Gold #5 Soto");
  });

  test("with the number there, the levels are held to 20 too", () => {
    const two = { ...card, titleLevels: [{ name: "Anime" }, { name: "Gold Patch" }] };
    expect(stickerCaptionResult(two)).toEqual({ caption: "Gold Patch #5 /250", level: "check" });
  });
});

describe("the last name goes before the card number (NEO-1056)", () => {
  const level = (...names: string[]) => names.map((name) => ({ name }));
  const daniels: ListingCardInputs = {
    cardNumber: "11",
    playerNames: ["Jayden Daniels"],
    year: "2024",
    setName: "Prizm",
    titleLevels: level("Black"),
  };

  test("Black #11 Daniels: the last name stays while the caption fits 20", () => {
    expect(stickerCaptionResult(daniels)).toEqual({ caption: "Black #11 Daniels", level: "check" });
  });

  test("Base Auto Orange /49: the variant name goes, the number stays, and the last name comes back", () => {
    expect(
      stickerCaptionResult({
        cardNumber: "BA-AC1",
        playerNames: ["Anthony Colandrea"],
        titleLevels: level("Base Auto Orange"),
        printRun: 49,
      }),
    ).toEqual({ caption: "BA-AC1 Colandrea /49", level: "check" });
  });

  test("Blackout Red Lee /9: the name goes, then the insert, and the name comes back: Red #BL-BI Lee /9", () => {
    expect(
      stickerCaptionResult({ cardNumber: "BL-BI", playerNames: ["Brooks Lee"], titleLevels: level("Blackout", "Red"), printRun: 9 }),
    ).toEqual({ caption: "Red #BL-BI Lee /9", level: "check" });
  });

  test("a level that fits beside the number stays when the name is too long: Orange #BA-AC1 /49", () => {
    expect(
      stickerCaptionResult({
        cardNumber: "BA-AC1",
        playerNames: ["Hank Schlegelsteinhausenberg"],
        titleLevels: level("Orange"),
        printRun: 49,
      }),
    ).toEqual({ caption: "Orange #BA-AC1 /49", level: "check" });
  });

  test("when only one of the two fits, it is the number", () => {
    // "Gold Soto /50" would fit 15; the name goes anyway.
    expect(
      stickerCaptionResult({ cardNumber: "ABCDEFG", playerNames: ["Juan Soto"], titleLevels: level("Gold"), printRun: 50 }),
    ).toEqual({ caption: "Gold #ABCDEFG /50", level: "check" });
  });

  test("a level stands at exactly 20; its # goes at 21; at 22 the level goes", () => {
    // A last name too long to come back.
    const named = (name: string) =>
      stickerCaptionResult({ cardNumber: "BL-BI", playerNames: ["Hank Schlegelsteinhausenberg"], titleLevels: level(name), printRun: 9 });
    expect(named("Abcdefghij")).toEqual({ caption: "Abcdefghij #BL-BI /9", level: "check" });
    expect(named("Abcdefghijk")).toEqual({ caption: "Abcdefghijk BL-BI /9", level: "check" });
    expect(named("Abcdefghijkl")).toEqual({ caption: "#BL-BI /9", level: "clean" });
  });

  test("the number stays while it sits beside the print run at 20; at 21 it goes and the rest comes back", () => {
    const numbered = (cardNumber: string) =>
      stickerCaptionResult({ cardNumber, playerNames: ["Juan Soto"], titleLevels: level("Gold"), printRun: 50 });
    expect(numbered("ABCDEFGHIJ")).toEqual({ caption: "Gold #ABCDEFGHIJ /50", level: "check" });
    expect(numbered("ABCDEFGHIJK")).toEqual({ caption: "Gold ABCDEFGHIJK /50", level: "check" });
    expect(numbered("ABCDEFGHIJKL")).toEqual({ caption: "ABCDEFGHIJKL /50", level: "check" });
    // 20 without the "#".
    expect(numbered("ABCDEFGHIJKLMNOP")).toEqual({ caption: "ABCDEFGHIJKLMNOP /50", level: "check" });
    expect(numbered("ABCDEFGHIJKLMNOPQ")).toEqual({ caption: "Gold Soto /50", level: "clean" });
  });

  test("a card with no player holds its levels to 20 the same way", () => {
    expect(stickerCaptionFor({ cardNumber: "ABCDEFGHIJ", titleLevels: level("Gold"), printRun: 50 })).toBe(
      "Gold #ABCDEFGHIJ /50",
    );
  });

  test("a card with no number holds its name to 20, not its levels: a level over 15 goes and the name comes back", () => {
    const card: ListingCardInputs = {
      cardNumber: "NNO",
      playerNames: ["Juan Soto"],
      titleLevels: level("Anime", "Gold Patches"),
      printRun: 25,
    };
    for (const cardNumber of ["NNO", ""]) {
      // "Anime Gold Patch /25" is 20 and would stand beside a number.
      expect(stickerCaptionResult({ ...card, cardNumber })).toEqual({ caption: "Gold Patch Soto /25", level: "check" });
    }
    expect(stickerCaptionResult({ ...card, cardNumber: "5" })).toEqual({ caption: "Gold Patch #5 /25", level: "check" });
    // Its name is still held to 20.
    expect(
      stickerCaptionFor({ cardNumber: "NNO", playerNames: ["Brooks Lee"], titleLevels: level("Blackout", "Red"), printRun: 9 }),
    ).toBe("Blackout Red Lee /9");
  });

  test("the old drop order, for the backfill: the number went first and only the name was held to 20", () => {
    expect(stickerCaptionBeforeNeo1056(daniels, TABLE)).toBe("Black Daniels");
    // The old order puts nothing back: today's caption can have the year or set again.
    const sapphire = { cardNumber: "5", playerNames: ["Juan Soto"], year: "2024", setName: "Topps Chrome Sapphire" };
    expect(stickerCaptionBeforeNeo1056(sapphire, TABLE)).toBe("#5 Soto");
    expect(stickerCaptionFor(sapphire)).toBe("2024 #5 Soto");
    // The same caption either way when nothing was dropped.
    const whole = { ...griffey, year: undefined };
    expect(stickerCaptionBeforeNeo1056(whole, TABLE)).toBe(stickerCaptionFor(whole));
  });

  // The expected strings are what origin/main's generator printed for these cards.
  test.each<[string, ListingCardInputs]>([
    ["Orange Trout /49", { cardNumber: "BA-AC1", playerNames: ["Mike Trout"], titleLevels: level("Orange"), printRun: 49 }],
    [
      "Black Gold Daniels",
      { cardNumber: "11", playerNames: ["Jayden Daniels"], year: "2024", setName: "Prizm", titleLevels: level("Black", "Gold") },
    ],
    [
      "Blackout Red Lee /9",
      { cardNumber: "BL-BI", playerNames: ["Brooks Lee"], titleLevels: level("Blackout", "Red"), printRun: 9 },
    ],
    [
      "Orange Colandrea /49",
      { cardNumber: "BA-AC1", playerNames: ["Anthony Colandrea"], titleLevels: level("Orange"), printRun: 49 },
    ],
    [
      "Base Auto Orange /49",
      { cardNumber: "BA-AC1", playerNames: ["Anthony Colandrea"], titleLevels: level("Base Auto Orange"), printRun: 49 },
    ],
  ])("the old drop order kept the last name at 16 to 20: %s", (old, card) => {
    expect(stickerCaptionBeforeNeo1056(card, TABLE)).toBe(old);
  });
});

describe("the 2-piece floor", () => {
  test("never fewer than 2 pieces, even when they are over 20 characters", () => {
    const caption = stickerCaptionFor({
      cardNumber: "9",
      playerNames: ["Ken Griffey Jr."],
      insertName: "Dugout Collection",
      parallelName: "Refractor Gold",
      parallelIsRole: true,
      printRun: 25,
    });
    expect(caption).toBe("Refractor Gold 9 /25");
    expect(stickerCaptionFor({
      cardNumber: "9",
      playerNames: ["Ken Griffey Jr."],
      insertName: "Dugout Collection",
    })).toBe("Dugout Collection 9");
  });

  test("a floor still over 15 loses its #, silently", () => {
    // Only two pieces: number and a long last name.
    expect(stickerCaptionFor({ cardNumber: "12", playerNames: ["Giancarlo Stanton"] })).toBe("#12 Stanton");
    expect(stickerCaptionFor({ cardNumber: "123", playerNames: ["Hank Schlegelsteinhau"] })).toBe(
      "123 Schlegelsteinhau",
    );
    expect(
      stickerCaptionFor({ cardNumber: "2", playerNames: ["Mike Trout", "Shohei Ohtani"], year: "2024", setName: "Chrome" }),
    ).toBe("2 Trout & Ohtani");
  });

  test("a card with one piece keeps it, and a card with none is empty", () => {
    expect(stickerCaptionFor({ cardNumber: "38" })).toBe("#38");
    expect(stickerCaptionFor({ cardNumber: "" })).toBe("");
  });
});

describe("the pieces are the title's", () => {
  test("a Base card says no variant, and a named variant is said", () => {
    expect(stickerCaptionFor({ cardNumber: "1", year: "99", parallelName: "Base" })).toBe("99 #1");
    expect(stickerCaptionFor({ cardNumber: "1", year: "99", parallelName: "Gold", parallelIsRole: true })).toBe(
      "99 Gold #1",
    );
  });

  test("the set is the title's branded name and respects an unidentified brand", () => {
    expect(stickerCaptionFor({ cardNumber: "1", manufacturer: "Topps", setName: "Topps Finest" })).toBe("Topps Finest #1");
    expect(
      stickerCaptionFor({ cardNumber: "1", manufacturer: "All Brands", manufacturerBrandUnknown: true, setName: "Finest" }),
    ).toBe("Finest #1");
  });

  test("last names follow the title: first name cut, suffix cut, joined with &", () => {
    expect(stickerCaptionFor({ cardNumber: "2", playerNames: ["Mike Trout", "Shohei Ohtani"] })).toBe("2 Trout & Ohtani");
    expect(stickerCaptionFor({ cardNumber: "2", playerNames: ["Vladimir Guerrero Jr."] })).toBe("#2 Guerrero");
    expect(stickerCaptionFor({ cardNumber: "2", playerNames: ["Elly De La Cruz"] })).toBe("#2 De La Cruz");
    expect(stickerCaptionFor({ cardNumber: "2", playerNames: ["Pele"] })).toBe("#2 Pele");
  });

  test("cameos are left out", () => {
    expect(stickerCaptionFor({ cardNumber: "2", playerNames: ["Mike Trout"], cameoNames: ["Shohei Ohtani"] })).toBe(
      "#2 Trout",
    );
  });

  test("a card name stands whole and is never cut", () => {
    expect(
      stickerCaptionFor({ cardNumber: "3", subjectName: "Checklist", playerNames: ["Mike Trout"] }),
    ).toBe("#3 Checklist");
    expect(
      stickerCaptionFor({ cardNumber: "3", subjectName: "Team Leaders", playerNames: ["Mike Trout"] }),
    ).toBe("#3 Team Leaders");
  });

  test("print run tokens are the title's: /N and PR N", () => {
    expect(stickerCaptionFor({ cardNumber: "4", printRun: 99 })).toBe("#4 /99");
    expect(stickerCaptionFor({ cardNumber: "4", unnumberedPrintRun: 25812 })).toBe("#4 PR 25812");
    expect(stickerCaptionFor({ cardNumber: "4", printRun: 99, unnumberedPrintRun: 25812 })).toBe("#4 /99 PR 25812");
  });

  test("an NNO number is skipped, however it is written; the title skips it too", () => {
    for (const cardNumber of ["NNO", "nno", "#NNO", "NNO."]) {
      expect(stickerCaptionFor({ cardNumber, playerNames: ["Mike Trout"] })).toBe("Trout");
    }
    const card: ListingCardInputs = { cardNumber: "NNO", playerNames: ["Mike Trout"], year: "2011" };
    expect(stickerCaptionFor(card)).toBe("2011 Trout");
    expect(stickerCaptionFor({ ...card, printRun: 10 })).toBe("2011 Trout /10");
    expect(generateListingTitle(card)).not.toContain("NNO");
  });

  test("an NNO card over 20 still falls back, without the number", () => {
    const long: ListingCardInputs = { cardNumber: "NNO", insertName: "Dugout Collection", playerNames: ["Ken Griffey Jr."] };
    expect(stickerCaptionResult(long)).toEqual({ caption: "Griffey", level: "check" });
    expect(
      stickerCaptionResult({ ...long, insertName: "Rookie Patch Autographs", playerNames: ["Pete Crow-Armstrong"], printRun: 10 }),
    ).toEqual({ caption: "Crow-Armstrong /10", level: "check" });
    // A name too long for any step: the last variant level and the serial number, still no number.
    expect(
      stickerCaptionResult({
        cardNumber: "NNO",
        titleLevels: [{ name: "Members Only Edition" }, { name: "Gold" }],
        playerNames: ["Hank Schlegelsteinhausenberg"],
        printRun: 10,
      }).caption,
    ).toBe("Gold /10");
    const signed: ListingCardInputs = {
      cardNumber: "NNO",
      titleLevels: [{ name: "Members Only Special Edition" }],
      playerNames: ["Ashton Jeanty", "Hank Schlegelsteinhausen"],
      isAutograph: true,
      printRun: 10,
    };
    expect(stickerCaptionResult(signed)).toEqual({ caption: "Dual AU /10", level: "check" });
    const shortName: CaptionWords = { ...TABLE, playerShortNames: new Map([["Pete Crow-Armstrong", "PCA"]]) };
    expect(
      stickerCaptionResult(
        { cardNumber: "NNO", titleLevels: [{ name: "Members Only Special" }], playerNames: ["Pete Crow-Armstrong"], printRun: 10000 },
        shortName,
      ),
    ).toEqual({ caption: "PCA /10000", level: "check" });
    // Nothing but the number fits: "#NNO", so the sticker still prints, and never a bare "/10".
    const two: ListingCardInputs = { cardNumber: "NNO", playerNames: ["Vladimir Guerrero", "Pete Crow-Armstrong"], printRun: 10 };
    expect(stickerCaptionResult(two)).toEqual({ caption: "#NNO /10", level: "check" });
    // A copy's own serial number does not bring it back: over 20, the sticker keeps the card's caption.
    expect(captionResult(two, TABLE, "4/10").level).toBe("fix");
  });
});

describe("the title is unchanged by the caption's export", () => {
  test("generateListingTitle still names the whole card", () => {
    expect(generateListingTitle(griffey)).toBe(generateListingTitle({ ...griffey }));
    expect(generateListingTitle(griffey)).toContain("Ken Griffey Jr. #38");
  });
});

describe("captionLevel", () => {
  test("clean to 15, blue 16 to 20, pink over 20", () => {
    expect(captionLevel("")).toBe("clean");
    expect(captionLevel("a".repeat(15))).toBe("clean");
    expect(captionLevel("a".repeat(16))).toBe("check");
    expect(captionLevel("a".repeat(20))).toBe("check");
    expect(captionLevel("a".repeat(21))).toBe("fix");
  });
});

describe("normalizeStickerCaption", () => {
  test("squashes whitespace and trims", () => {
    expect(normalizeStickerCaption("  #38   Griffey \n")).toEqual({ ok: true, caption: "#38 Griffey" });
  });

  test("accepts exactly 20 and refuses 21 with the count", () => {
    expect(normalizeStickerCaption("a".repeat(STICKER_CAPTION_MAX))).toEqual({ ok: true, caption: "a".repeat(20) });
    expect(normalizeStickerCaption("a".repeat(21))).toEqual({
      ok: false,
      reason: "Caption is 21 characters; the limit is 20.",
    });
  });

  test("counts after squashing", () => {
    expect(normalizeStickerCaption(`${"a".repeat(10)}      ${"b".repeat(9)}`)).toEqual({
      ok: true,
      caption: `${"a".repeat(10)} ${"b".repeat(9)}`,
    });
  });

  test("refuses a blank caption", () => {
    expect(normalizeStickerCaption("")).toEqual({ ok: false, reason: "Caption can't be blank." });
    expect(normalizeStickerCaption(" \t\n ")).toEqual({ ok: false, reason: "Caption can't be blank." });
  });

  test("refuses control and hidden characters", () => {
    for (const bad of ["a\u0000b", "a​b", "a‮b", "a\u0007b"]) {
      expect(normalizeStickerCaption(bad).ok).toBe(false);
    }
  });
});

describe("the last option is # and name, when the drops leave it over 20 (NEO-855)", () => {
  const thomas: ListingCardInputs = { cardNumber: "DC5", playerNames: ["Frank Thomas"], year: "1996", setName: "Score" };
  const level = (...names: string[]) => names.map((name) => ({ name }));

  test("1996 Score Dugout Collection #DC5 Thomas is #DC5 Thomas, blue", () => {
    expect(stickerCaptionResult({ ...thomas, insertName: "Dugout Collection" })).toEqual({
      caption: "#DC5 Thomas",
      level: "check",
    });
  });

  test.each([
    ["two levels", "#DC5 Thomas", { titleLevels: level("Rookie Autographs", "Black & White Mini-Diamond Refractors") }],
    ["one level and the name", "#DC5 Thomas", { titleLevels: level("Members Only Special Edition") }],
    // A level above the one that doesn't fit comes back (NEO-1056), costing the "#".
    ["three levels", "Autograph DC5 Thomas", { titleLevels: level("1990 Pro Set", "Autographs", "Prismatic Red Minis") }],
  ])("%s over 20 falls back", (_, caption, extra) => {
    expect(stickerCaptionResult({ ...thomas, ...extra })).toEqual({ caption, level: "check" });
  });

  test("an unnumbered print run stays when the levels go, and the last name comes back beside it", () => {
    expect(
      stickerCaptionResult({ ...thomas, titleLevels: level("Members Only Special Edition"), unnumberedPrintRun: 25812 }),
    ).toEqual({ caption: "#DC5 Thomas PR 25812", level: "check" });
  });

  test("what is left at 16 to 20 stands, blue", () => {
    // 21 with the "#", 20 without it.
    expect(stickerCaptionResult({ ...thomas, titleLevels: level("Gold Shimmer"), printRun: 25 })).toEqual({
      caption: "Gold Shimmer DC5 /25",
      level: "check",
    });
    expect(stickerCaptionResult({ ...thomas, titleLevels: level("Anime", "Gold Patches") })).toEqual({
      caption: "Anime Gold Patch DC5",
      level: "check",
    });
  });

  test("the level and number stand at exactly 20; at 21 the fallbacks run", () => {
    expect(stickerCaptionFor({ ...thomas, titleLevels: level("Anime Black Foil") })).toBe("Anime Black Foil DC5");
    expect(stickerCaptionFor({ ...thomas, titleLevels: level("Anime Black Shine") })).toBe("#DC5 Thomas");
  });

  test("the # goes when that brings it to 15, and stays at 16 to 20", () => {
    const long = { ...thomas, titleLevels: level("Members Only Special Edition") };
    expect(stickerCaptionFor({ ...long, cardNumber: "1234", playerNames: ["Hank Griffeyson"] })).toBe("1234 Griffeyson");
    expect(stickerCaptionResult({ ...long, cardNumber: "90CB-6", playerNames: ["Alex Rodriguez"] })).toEqual({
      caption: "#90CB-6 Rodriguez",
      level: "check",
    });
  });

  test("# and name over 20 too: the number alone, blue", () => {
    const long = { ...thomas, titleLevels: level("Members Only Special Edition") };
    // The year and set come back beside it (NEO-1056).
    expect(stickerCaptionResult({ ...long, playerNames: ["Hank Schlegelsteinhausenberg"] })).toEqual({
      caption: "1996 Score #DC5",
      level: "check",
    });
    // With a serial number it is the drops that leave the number, so no fallback grades it.
    expect(stickerCaptionResult({ ...long, playerNames: [], printRun: 25 })).toEqual({ caption: "Score #DC5 /25", level: "clean" });
  });

  test("no number, or a number over 20 too: the dropped caption stays, pink", () => {
    const long = { ...thomas, titleLevels: level("Members Only Special Edition") };
    expect(stickerCaptionResult({ ...long, cardNumber: "" })).toEqual({
      caption: "Member Only Special Edition Thomas",
      level: "fix",
    });
    expect(
      stickerCaptionResult({ ...long, cardNumber: "ABCDEFGHIJKLMNOPQRSTU", playerNames: ["Hank Schlegelsteinhausenberg"] }),
    ).toEqual({ caption: "Member Only Special Edition ABCDEFGHIJKLMNOPQRSTU", level: "fix" });
  });

  test("a stored caption is graded by the generator's level only while it is the generated text", () => {
    const generated = { caption: "#DC5 Thomas", level: "check" as const };
    expect(gradedCaptionLevel("#DC5 Thomas", generated)).toBe("check");
    expect(gradedCaptionLevel("#DC5 Thomas!", generated)).toBe("clean");
    expect(gradedCaptionLevel("x".repeat(18), generated)).toBe("check");
  });
});

describe("two signers fall back to Dual AU when # and names are over 20 (NEO-860)", () => {
  // A long insert, so the drops end over 20 and # and names do too.
  const long = { titleLevels: [{ name: "Members Only Special Edition" }] };
  const signed = (cardNumber: string, playerNames: string[], extra: Partial<ListingCardInputs> = {}): ListingCardInputs => ({
    ...long,
    cardNumber,
    playerNames,
    isAutograph: true,
    ...extra,
  });
  const jeantyBowers = ["Ashton Jeanty", "Brock Bowers"];

  test("#CS-AJ-BB Dual AU, blue", () => {
    expect(stickerCaptionResult(signed("CS-AJ-BB", jeantyBowers))).toEqual({
      caption: "#CS-AJ-BB Dual AU",
      level: "check",
    });
  });

  test("#RC-FMMW Dual AU, blue", () => {
    expect(stickerCaptionResult(signed("RC-FMMW", ["Fernando Mendoza", "Mike Washington"]))).toEqual({
      caption: "#RC-FMMW Dual AU",
      level: "check",
    });
  });

  test("a card with its own name counts its two players, not its one subject", () => {
    const named = (subjectName: string) => stickerCaptionResult(signed("CS-AJ-BB", jeantyBowers, { subjectName }));
    expect(named("Silver and Black Backfield")).toEqual({ caption: "#CS-AJ-BB Dual AU", level: "check" });
    // A name that fits beside the number stands, as for any card.
    expect(named("Raiders")).toEqual({ caption: "#CS-AJ-BB Raiders", level: "check" });
  });

  test("when the names fit, # and names stand, unchanged", () => {
    expect(stickerCaptionResult(signed("RC-CBJL", ["Carson Beck", "Jeremiyah Love"]))).toEqual({
      caption: "#RC-CBJL Beck & Love",
      level: "check",
    });
  });

  test("15 or fewer is still blue, and keeps its # (the # goes only to reach 20)", () => {
    expect(stickerCaptionResult(signed("CS-12", jeantyBowers))).toEqual({ caption: "#CS-12 Dual AU", level: "check" });
    expect(stickerCaptionResult(signed("CS-123", jeantyBowers))).toEqual({ caption: "#CS-123 Dual AU", level: "check" });
    expect(stickerCaptionResult(signed("CS-1234", jeantyBowers))).toEqual({
      caption: "#CS-1234 Dual AU",
      level: "check",
    });
  });

  test("exactly 20 with the #; 21 with it drops it; 21 without it is the number alone, or pink past 20", () => {
    expect(stickerCaptionResult(signed("ABCDEFGHIJK", jeantyBowers))).toEqual({
      caption: "#ABCDEFGHIJK Dual AU",
      level: "check",
    });
    expect(stickerCaptionResult(signed("ABCDEFGHIJKL", jeantyBowers))).toEqual({
      caption: "ABCDEFGHIJKL Dual AU",
      level: "check",
    });
    expect(stickerCaptionResult(signed("ABCDEFGHIJKLM", jeantyBowers))).toEqual({
      caption: "#ABCDEFGHIJKLM",
      level: "check",
    });
    expect(stickerCaptionResult(signed("ABCDEFGHIJKLMNOPQRSTU", jeantyBowers))).toEqual({
      caption: "Member Only Special Edition ABCDEFGHIJKLMNOPQRSTU",
      level: "fix",
    });
  });

  test("unsigned two players, three signers, one signer and no number get no Dual AU", () => {
    expect(stickerCaptionResult(signed("CS-AJ-BB", jeantyBowers, { isAutograph: undefined }))).toEqual({
      caption: "#CS-AJ-BB",
      level: "check",
    });
    expect(stickerCaptionResult(signed("CS-AJ-BB", [...jeantyBowers, "Jeremiyah Love"]))).toEqual({
      caption: "#CS-AJ-BB",
      level: "check",
    });
    expect(stickerCaptionResult(signed("CS-AJ-BB", ["Hank Schlegelsteinhausenberg"]))).toEqual({
      caption: "#CS-AJ-BB",
      level: "check",
    });
    expect(stickerCaptionResult(signed("", jeantyBowers))).toEqual({
      caption: "Member Only Special Edition Jeanty & Bowers",
      level: "fix",
    });
  });

  test("one player and a cameo is not two signers", () => {
    expect(
      stickerCaptionResult(signed("CS-AJ-BB", ["Hank Schlegelsteinhausenberg"], { cameoNames: ["Brock Bowers"] })),
    ).toEqual({ caption: "#CS-AJ-BB", level: "check" });
  });

  test("a format alone makes the card autographed; None does not", () => {
    expect(stickerCaptionFor(signed("CS-AJ-BB", jeantyBowers, { isAutograph: undefined, autographed: "On Card" }))).toBe(
      "#CS-AJ-BB Dual AU",
    );
    expect(
      stickerCaptionFor(signed("CS-AJ-BB", jeantyBowers, { isAutograph: undefined, autographed: "None" })),
    ).toBe("#CS-AJ-BB");
  });

  test("a stored Dual AU caption stays blue while it is the generated text", () => {
    const generated = stickerCaptionResult(signed("CS-AJ-BB", jeantyBowers));
    expect(gradedCaptionLevel("#CS-AJ-BB Dual AU", generated)).toBe("check");
    expect(gradedCaptionLevel("#CS-12 Dual AU", generated)).toBe("clean");
    expect(gradedCaptionLevel("x".repeat(21), generated)).toBe("fix");
  });
});

describe("every variant type is said the same way (NEO-855)", () => {
  const card: ListingCardInputs = { cardNumber: "7", playerNames: ["Ken Griffey Jr."] };

  test("a card directly on a Promo or Mail-In type says it", () => {
    expect(stickerCaptionFor({ ...card, titleLevels: [{ name: "Promo" }] })).toBe("Promo 7 Griffey");
    expect(stickerCaptionFor({ ...card, titleLevels: [{ name: "Mail-In" }] })).toBe("Mail-In #7 Griffey");
  });

  test("a row under any type gets the same caption, whatever the type is called", () => {
    for (const typeName of ["Insert", "Parallel", "Promo", "Mail-In"]) {
      expect(stickerCaptionFor({ ...card, titleLevels: [{ name: "Gold Stars", typeName }] })).toBe("Gold Star #7 Griffey");
    }
  });

  test("an edited or cleared variation's old text, still in the features' parallel name, is not said", () => {
    const old = { ...card, parallelName: "Blue Jersey", titleLevels: [{ name: "Base", base: true as const }] };
    expect(stickerCaptionFor({ ...old, cardVariation: "Red Jersey" })).toBe("#7 Griffey");
    expect(stickerCaptionFor(old)).toBe("#7 Griffey");
    expect(stickerCaptionFor({ ...old, titleLevels: [{ name: "Gold" }] })).toBe("Gold #7 Griffey");
  });

  test("a double space inside a row's name is one space", () => {
    expect(stickerCaptionFor({ ...card, titleLevels: [{ name: "Gold  Ice" }] })).toBe("Gold Ice #7 Griffey");
  });

  test("a Base level is not said", () => {
    expect(stickerCaptionFor({ ...card, titleLevels: [{ name: "Base", base: true }] })).toBe("#7 Griffey");
  });

  test("the top level drops before the one under it, and shared words are said once", () => {
    expect(
      stickerCaptionFor({
        ...card,
        titleLevels: [{ name: "Dugout Collection" }, { name: "Refractor Gold" }],
        printRun: 25,
      }),
    ).toBe("Refractor Gold 7 /25");
    expect(stickerCaptionFor({ ...card, titleLevels: [{ name: "Anime" }, { name: "Anime" }] })).toBe("Anime 7 Griffey");
    expect(stickerCaptionFor({ ...card, titleLevels: [{ name: "Anime" }, { name: "Anime Gold Patches" }] })).toBe(
      "Anime Gold Patch #7",
    );
  });

  test("Autographs and Autographed say Autograph; the set keeps its plurals", () => {
    expect(stickerCaptionFor({ ...card, playerNames: ["Ken Fox"], titleLevels: [{ name: "Autographs" }] })).toBe("Autograph 7 Fox");
    expect(stickerCaptionFor({ ...card, playerNames: ["Ken Fox"], titleLevels: [{ name: "Autographed" }] })).toBe("Autograph 7 Fox");
    expect(stickerCaptionFor({ cardNumber: "1", setName: "Jerseys" })).toBe("Jerseys #1");
  });
});

describe("Ruling 6: every plural word in a variant level is singular, caption only", () => {
  test("captionSingular makes plurals singular", () => {
    expect(captionSingular("Refractors")).toBe("Refractor");
    expect(captionSingular("Stars")).toBe("Star");
    expect(captionSingular("Patches")).toBe("Patch");
    expect(captionSingular("Rookies")).toBe("Rookie");
    expect(captionSingular("Heroes")).toBe("Hero");
    expect(captionSingular("Legacies")).toBe("Legacy");
    expect(captionSingular("Gold Stars & Stripes")).toBe("Gold Star & Stripe");
    expect(captionSingular("MVPs")).toBe("MVP");
  });

  test("words that only look plural stay", () => {
    for (const word of ["Class", "Plus", "Series", "Bonus", "Chaos", "Gs", "Axis", "Rookie's", "90s", "Topps", "Plus Series Class"]) {
      expect(captionSingular(word)).toBe(word);
    }
  });

  test("in a caption: the Class, Plus and Series cases stay as they are", () => {
    expect(stickerCaptionFor({ cardNumber: "1", insertName: "Class" })).toBe("Class #1");
    expect(stickerCaptionFor({ cardNumber: "1", insertName: "Plus" })).toBe("Plus #1");
    expect(stickerCaptionFor({ cardNumber: "1", insertName: "Series" })).toBe("Series #1");
  });

  test("a plural drops with one level too", () => {
    expect(stickerCaptionFor({ cardNumber: "1", parallelName: "Gold Stars", parallelIsRole: true })).toBe("Gold Star #1");
  });
});

describe("more fallbacks inside the over-20 branch (NEO-863)", () => {
  const level = (...names: string[]) => names.map((name) => ({ name }));
  const blue = (caption: string) => ({ caption, level: "check" });
  const pink = (caption: string) => ({ caption, level: "fix" });
  const ptp: ListingCardInputs = {
    cardNumber: "PTP-26",
    playerNames: ["Brendan McGonigle", "Trea Trammell"],
    year: "2025",
    manufacturer: "Topps",
    setName: "Chrome",
  };
  // A level long enough that nothing the drops leave fits 20.
  const long = "Members Only Special Edition";
  const solo = (cardNumber: string, titleLevels: { name: string }[], extra: Partial<ListingCardInputs> = {}): ListingCardInputs => ({
    cardNumber,
    playerNames: ["Hank Schlegelsteinhausenberg"],
    titleLevels,
    ...extra,
  });

  describe("the expected captions", () => {
    test("an insert whose name ends in Dual, unsigned: the droppable word goes", () => {
      expect(
        stickerCaptionResult({
          cardNumber: "4",
          playerNames: ["Ben Chambliss", "Archie Manning"],
          year: "2025",
          manufacturer: "Topps",
          setName: "Chrome",
          titleLevels: level("Black Color Blast Dual"),
        }),
      ).toEqual(blue("Black Color Blast #4"));
    });

    test("a base card's number and last name, with the last name closed up", () => {
      expect(
        stickerCaptionResult({
          cardNumber: "USC104b",
          playerNames: ["Cristian De Los Santos"],
          year: "2024",
          manufacturer: "Topps",
          setName: "Chrome",
          titleLevels: [{ name: "Base", base: true }],
        }),
      ).toEqual(blue("#USC104b DeLosSantos"));
    });

    test("MLB Debut Patch Autographs: the # goes to reach 20", () => {
      expect(
        stickerCaptionResult({
          cardNumber: "RDPA-CMD",
          playerNames: ["Carlos Montes De Oca"],
          titleLevels: level("MLB Debut Patch Autographs"),
        }),
      ).toEqual(blue("RDPA-CMD MontesDeOca"));
    });

    test("an insert alone is the number alone", () => {
      expect(stickerCaptionResult({ ...ptp, titleLevels: level("Past to Present") })).toEqual(blue("2025 #PTP-26"));
    });

    test("a parallel under it: Black, Refractor and SuperFractor", () => {
      const under = (parallel: string) => stickerCaptionResult({ ...ptp, titleLevels: level("Past to Present", parallel) });
      expect(under("Black Refractors")).toEqual(blue("Black #PTP-26"));
      // NEO-1056: the parallel and number are what the drops leave, so the floor takes the "#".
      expect(under("Refractors")).toEqual(blue("Refractor PTP-26"));
      expect(under("SuperFractor")).toEqual(blue("SuperFractor PTP-26"));
    });
  });

  describe("the order of the steps", () => {
    // NEO-1056: with a print run the drops end on number and print run, and the number goes before any
    // fallback does. The fallbacks run on a card with no print run, or when nothing fits beside it.
    const longRun = { printRun: 10000, unnumberedPrintRun: 25812 };

    test("1: number and last name come first", () => {
      expect(stickerCaptionFor({ ...ptp, playerNames: ["Brendan Smith"], titleLevels: level(long) })).toBe("#PTP-26 Smith");
    });

    test("2: the closed-up last name comes before Dual AU", () => {
      const signed = { ...ptp, cardNumber: "26", isAutograph: true, titleLevels: level(long) };
      // "#26 Montes De Oca & Ng" is 22 and "26 Montes De Oca & Ng" 21; closed up it is 20.
      expect(stickerCaptionFor({ ...signed, playerNames: ["Carlos Montes De Oca", "Ng"] })).toBe("#26 MontesDeOca & Ng");
      // Closed up it is still over 20, so Dual AU follows.
      expect(stickerCaptionFor({ ...signed, playerNames: ["Carlos Montes De Oca", "Mike Washington"] })).toBe("#26 Dual AU");
    });

    test("3: Dual AU comes before the variant levels", () => {
      const signed = {
        ...ptp,
        cardNumber: "4",
        isAutograph: true,
        playerNames: ["Hank Schlegelsteinhausenberg", "Ivan Mastroiannicolaou"],
        titleLevels: level("Black Color Blast Dual"),
      };
      expect(stickerCaptionFor(signed)).toBe("2025 #4 Dual AU");
      expect(stickerCaptionFor({ ...signed, isAutograph: undefined })).toBe("Black Color Blast #4");
      // NEO-1056: one short level and the number fit 20 once the names go, so no fallback runs; the
      // refill says "Dual AU" in the names' place.
      expect(stickerCaptionFor({ ...signed, titleLevels: level("Gold") })).toBe("Gold #4 Dual AU");
    });

    test("4: the last level beside the number and serial number, when nothing fits beside the print run", () => {
      expect(stickerCaptionFor(solo("ABCDE", level("Members Only", "Rainbow"), longRun))).toBe("Rainbow ABCDE /10000");
    });

    test("5: the last level without droppable words", () => {
      expect(stickerCaptionFor(solo("7", level("Members Only Dual", "Rainbow Flare Refractors")))).toBe("Rainbow Flare #7");
    });

    test("6: the number alone, and the level above the one that doesn't fit comes back", () => {
      expect(stickerCaptionFor(solo("7", level("Members Only", "Rainbow Shimmer Edition")))).toBe("Member Only #7");
    });
  });

  describe("the # goes only to reach 20, in each new step", () => {
    test("2: the closed-up name", () => {
      const base = (cardNumber: string): ListingCardInputs => ({
        cardNumber,
        playerNames: ["Cristian De Los Santos"],
        titleLevels: [{ name: "Base", base: true }],
      });
      expect(stickerCaptionFor(base("USC104b"))).toBe("#USC104b DeLosSantos");
      expect(stickerCaptionFor(base("USC1040b"))).toBe("USC1040b DeLosSantos");
      // 21 without the "#" too: the number alone.
      expect(stickerCaptionFor(base("USC10400b"))).toBe("#USC10400b");
    });

    test("6: all levels without droppable words", () => {
      const one = (cardNumber: string) => stickerCaptionFor(solo(cardNumber, level("Rainbow Flare Refractor Dual")));
      expect(one("ABCDE")).toBe("Rainbow Flare #ABCDE");
      expect(one("ABCDEF")).toBe("Rainbow Flare ABCDEF");
      expect(one("ABCDEFG")).toBe("#ABCDEFG");
    });

    test("7: the last level without droppable words", () => {
      const two = (cardNumber: string) =>
        stickerCaptionFor(solo(cardNumber, level("Members Only", "Rainbow Flare Refractor Dual")));
      expect(two("ABCDE")).toBe("Rainbow Flare #ABCDE");
      expect(two("ABCDEF")).toBe("Rainbow Flare ABCDEF");
      // The level above comes back beside the number alone.
      expect(two("ABCDEFG")).toBe("Member Only #ABCDEFG");
    });

    test("8: the number alone is 20 with or without its #, and pink past that", () => {
      const only = (cardNumber: string) => stickerCaptionResult(solo(cardNumber, level(long)));
      expect(only("A".repeat(19))).toEqual(blue(`#${"A".repeat(19)}`));
      expect(only("A".repeat(20))).toEqual(blue("A".repeat(20)));
      expect(only("A".repeat(21)).level).toBe("fix");
      expect(only("A".repeat(21)).caption).toBe(`Member Only Special Edition ${"A".repeat(21)}`);
    });
  });

  describe("droppable words", () => {
    test("whole words, any case, after the plural is made singular", () => {
      expect(stickerCaptionFor(solo("7", level("Rainbow DUAL Dualist Refractors Dual")))).toBe("Rainbow Dualist #7");
      expect(stickerCaptionFor(solo("7", level("Black Refractors Edition")))).toBe("Black Edition #7");
    });

    test("SuperFractor is not Refractor", () => {
      expect(stickerCaptionFor(solo("7", level("SuperFractor Rainbow Shimmer Flare")))).toBe("#7");
    });

    test("a level made only of droppable words is never said empty", () => {
      // The insert comes back without its parallel, as after the drops (Jason: "Yes, if it fits").
      expect(stickerCaptionFor(solo("PTP-26", level("Gold", "Dual Refractors")))).toBe("Gold #PTP-26");
      expect(stickerCaptionFor(solo("PTP-26", level("Members Only Special", "Dual Refractors")))).toBe("#PTP-26");
      expect(stickerCaptionFor(solo("PTP-26", level("Dual Refractors")))).toBe("#PTP-26");
    });
  });

  describe("a serial number always stays", () => {
    const numbered = (titleLevels: { name: string }[], extra: Partial<ListingCardInputs> = {}) =>
      stickerCaptionResult({ ...ptp, titleLevels, printRun: 10, ...extra });
    const clean = (caption: string) => ({ caption, level: "clean" });

    // NEO-1056: the levels go before the number, so the drops alone leave "#<number> /N".
    test("a level that fits beside the number and serial number stays", () => {
      expect(numbered(level("Orange"))).toEqual(blue("Orange #PTP-26 /10"));
    });

    test("a level comes back beside the number and serial number without its droppable words", () => {
      expect(numbered(level("Past to Present", "Black Refractors"))).toEqual(blue("Black #PTP-26 /10"));
      expect(numbered(level("Gold Wave Refractors"), { printRun: 50 })).toEqual(blue("Gold Wave PTP-26 /50"));
    });

    test("the last name or Dual AU comes back once the levels are gone", () => {
      expect(numbered(level(long), { playerNames: ["Brendan Smith"] })).toEqual(blue("#PTP-26 Smith /10"));
      const signed = { cardNumber: "RC-CBJL", isAutograph: true, playerNames: ["Carson Beck", "Jeremiyah Love"] };
      expect(numbered(level(long), { ...signed, printRun: 25 })).toEqual(blue("#RC-CBJL Dual AU /25"));
    });

    test("the floor takes the # past 15; over 20 the number goes, never the serial number", () => {
      const only = (cardNumber: string) => numbered(level(long), { cardNumber });
      expect(only("A".repeat(10))).toEqual(clean(`#${"A".repeat(10)} /10`));
      expect(only("A".repeat(16))).toEqual(blue(`${"A".repeat(16)} /10`));
      // The year is not put in the number's place.
      expect(only("A".repeat(17))).toEqual({ caption: `${"A".repeat(17)} /10`, level: "fix" });
    });

    test("an unnumbered print run that fits stands, and the levels go first", () => {
      expect(numbered(level(long), { unnumberedPrintRun: 25812 })).toEqual(blue("PTP-26 /10 PR 25812"));
    });

    test("over 20 with it and nothing else fitting, the fallbacks leave PR N out and keep the serial number", () => {
      const pr = { cardNumber: "90CB-6XY", unnumberedPrintRun: 25812 };
      expect(numbered(level(long), pr)).toEqual(blue("#90CB-6XY /10"));
      // Where something does fit beside both print runs, the number goes instead (NEO-1056).
      expect(numbered(level(long), { ...pr, playerNames: ["Ken Fox"] })).toEqual(blue("Fox /10 PR 25812"));
      expect(
        numbered(level(long), { ...pr, isAutograph: true, playerNames: ["Carson Beck", "Jeremiyah Love"] }),
      ).toEqual(blue("Dual AU /10 PR 25812"));
    });
  });

  describe("what a fallback does not do", () => {
    test("a card name is never closed up, so that card skips step 2", () => {
      // Closed up "#USC10412 TeamLeaders" would be 21 and "USC10412 TeamLeaders" 20.
      expect(
        stickerCaptionResult({ cardNumber: "USC10412", subjectName: "Team Leaders", titleLevels: [{ name: "Base", base: true }] }),
      ).toEqual(blue("#USC10412"));
    });

    test("a name with no spaces is the same as step 1, which already failed", () => {
      expect(stickerCaptionResult(solo("7", level(long)))).toEqual(blue("#7"));
    });

    test("a Base card has no level, so it skips 4 to 7", () => {
      expect(
        stickerCaptionResult({ cardNumber: "7", playerNames: ["Hank Schlegelsteinhausenberg"], titleLevels: [{ name: "Base", base: true }] }),
      ).toEqual(blue("#7"));
    });

    test("every variant type is treated the same, whatever it is called", () => {
      for (const typeName of ["Insert", "Parallel", "Promo", "Mail-In", "Wavelength"]) {
        expect(
          stickerCaptionFor(solo("4", [{ name: "Black Color Blast Dual", typeName }] as { name: string }[])),
        ).toBe("Black Color Blast #4");
      }
    });

    test("no number: the dropped caption stands, pink", () => {
      expect(stickerCaptionResult(solo("", level(long)))).toEqual(pink("Member Only Special Edition Schlegelsteinhausenberg"));
    });

    test("a number over 20 even alone: the dropped caption stands, pink", () => {
      expect(stickerCaptionResult(solo("A".repeat(21), level("Rainbow"))).level).toBe("fix");
    });
  });

  test("a stored fallback caption stays blue while it is the generated text", () => {
    const generated = stickerCaptionResult(solo("4", level("Black Color Blast Dual")));
    expect(generated).toEqual(blue("Black Color Blast #4"));
    expect(gradedCaptionLevel("Black Color Blast #4", generated)).toBe("check");
    expect(gradedCaptionLevel("#4", generated)).toBe("clean");
    expect(gradedCaptionLevel("x".repeat(21), generated)).toBe("fix");
  });
});

/**
 * NEO-856 — the table's words. Jason: "build a table in the admin section that
 * holds these accepted abbreviations for captions and only use those"; chosen
 * 2026-12-18: an abbreviation is used before any piece drops, and a player's
 * short name only when the last name makes the caption too long.
 */
describe("the caption words table (NEO-856)", () => {
  const level = (...names: string[]) => names.map((name) => ({ name }));
  const blue = (caption: string) => ({ caption, level: "check" });
  const words = (over: Partial<CaptionWords> = {}): CaptionWords => ({
    abbreviations: [{ key: captionWordKey("Diamond Kings"), short: "DK" }],
    droppable: new Set(["dual", "refractor"]),
    playerShortNames: new Map(),
    ...over,
  });
  const donruss: ListingCardInputs = {
    cardNumber: "5",
    playerNames: ["Ken Griffey Jr."],
    year: "2024",
    setName: "Donruss",
    titleLevels: level("Diamond Kings", "Gold"),
  };
  const pca: ListingCardInputs = {
    cardNumber: "RVA-27",
    playerNames: ["Pete Crow-Armstrong"],
    year: "2024",
    manufacturer: "Topps",
    setName: "Chrome",
    titleLevels: level("Rookie Variation Autographs", "Black"),
  };
  const pcaWords = (over: Partial<CaptionWords> = {}) =>
    words({ playerShortNames: new Map([["Pete Crow-Armstrong", "PCA"]]), ...over });

  describe("abbreviations come before any piece drops", () => {
    test("2024 Donruss Diamond Kings Gold #5 Griffey is DK Gold #5 Griffey", () => {
      expect(stickerCaptionResult(donruss, words())).toEqual({ caption: "DK Gold #5 Griffey", level: "check" });
    });

    test("without the row the drops run on the full names, as before", () => {
      expect(stickerCaptionFor(donruss, NO_CAPTION_WORDS)).toBe("Diamond King Gold #5");
    });

    test("a full caption that already fits 15 is not abbreviated", () => {
      expect(stickerCaptionFor({ cardNumber: "5", titleLevels: level("Diamond Kings") }, words())).toBe("Diamond King #5");
    });

    test("the longest name goes first: Diamond King is DK, not Diamond K", () => {
      const table = words({
        abbreviations: [
          { key: "king", short: "K" },
          { key: "diamond king", short: "DK" },
        ],
      });
      expect(stickerCaptionFor({ ...donruss, titleLevels: level("Diamond Kings") }, table)).toBe("DK #5 Griffey");
    });

    test("whole words, any case, singular or plural", () => {
      const table = words();
      expect(stickerCaptionFor({ ...donruss, titleLevels: level("diamond king", "Gold") }, table)).toBe("DK Gold #5 Griffey");
      const kingsley = { ...donruss, titleLevels: level("Diamond Kingsley", "Gold") };
      expect(stickerCaptionFor(kingsley, table)).toBe(stickerCaptionFor(kingsley, NO_CAPTION_WORDS));
    });

    test("never the set, the number or a name", () => {
      const table = words({ abbreviations: [{ key: "donruss", short: "D" }, { key: "griffey", short: "G" }, { key: "5", short: "F" }] });
      expect(stickerCaptionFor(donruss, table)).toBe(stickerCaptionFor(donruss, NO_CAPTION_WORDS));
    });

    test("the drops carry on from the shortened levels", () => {
      // "DK Gold #5 Griffey" is 18, so it stands; the long names would be 30 and lose the name.
      expect(stickerCaptionResult({ ...donruss, year: undefined, setName: undefined }, words())).toEqual({
        caption: "DK Gold #5 Griffey",
        level: "check",
      });
    });
  });

  describe("a player's short name", () => {
    // NEO-1056: the levels go before the number, so the drops end on "Black #RVA-27" and no short
    // name is tried. It is tried where the last level and the number don't fit 20.
    test("the levels go before the number, and the short name comes back: Black #RVA-27 PCA", () => {
      expect(stickerCaptionResult(pca, pcaWords())).toEqual(blue("Black #RVA-27 PCA"));
      expect(stickerCaptionResult(pca, words())).toEqual({ caption: "Black #RVA-27", level: "clean" });
    });

    test("#RVA-27 PCA when the level and number don't fit and the last name is too long", () => {
      const one = { ...pca, titleLevels: level("Rookie Variation Autographs") };
      expect(stickerCaptionResult(one, words())).toEqual(blue("2024 #RVA-27"));
      expect(stickerCaptionResult(one, pcaWords())).toEqual(blue("#RVA-27 PCA"));
    });

    test("every level comes first when it fits, then the short name", () => {
      // "Gold" alone: the drops reach "Gold #RVA-27" (NEO-1056, the name goes first), so no fallback runs.
      expect(stickerCaptionFor({ ...pca, titleLevels: level("Gold") }, pcaWords())).toBe("Gold #RVA-27 PCA");
      expect(stickerCaptionFor({ ...pca, titleLevels: level("Gold") }, words())).toBe("Gold #RVA-27");
    });

    test("a card whose last name fits keeps it: Crow-Armstrong", () => {
      expect(stickerCaptionFor({ cardNumber: "7", playerNames: ["Pete Crow-Armstrong"] }, pcaWords())).toBe("7 Crow-Armstrong");
    });

    test("a namesake with no row is never shortened", () => {
      // The table's row names another player (`captionWordsFromRows` keys on the id), so this card's
      // words carry no short name for the name its inputs hold.
      expect(stickerCaptionResult({ ...pca, titleLevels: level("Rookie Variation Autographs") }, words())).toEqual(
        blue("2024 #RVA-27"),
      );
    });

    test("with two players only the one with a row is swapped", () => {
      const two = { ...pca, playerNames: ["Pete Crow-Armstrong", "Ian Happ"] };
      expect(
        stickerCaptionResult({ ...two, titleLevels: level("Members Only Special Edition") }, pcaWords()),
      ).toEqual(blue("#RVA-27 PCA & Happ"));
      // NEO-1056: where the level and number fit 20 once the names go, no short name is tried.
      expect(stickerCaptionFor({ ...two, titleLevels: level("Black") }, pcaWords())).toBe("Black #RVA-27");
    });

    test("a card with its own name as subject is never shortened", () => {
      const named = { ...pca, subjectName: "Pete Crow-Armstrong Rookie Variation Special", titleLevels: level("Gold") };
      expect(stickerCaptionFor(named, pcaWords())).toBe(stickerCaptionFor(named, words()));
    });

    test("a serial number still comes last", () => {
      const long = { ...pca, printRun: 10, titleLevels: level("Rookie Variation Autographs", "Black Cracked Ice Shimmer") };
      // No short name: the year would fit only without the "#", so the number stands.
      expect(stickerCaptionResult(long, words())).toEqual({ caption: "#RVA-27 /10", level: "clean" });
      expect(stickerCaptionResult(long, pcaWords())).toEqual(blue("#RVA-27 PCA /10"));
      // With "PR N" the number can't sit beside both: it goes when something else fits, else "PR N" does.
      const pr = { ...long, cardNumber: "RVA-27-BLK", unnumberedPrintRun: 25812 };
      expect(stickerCaptionResult(pr, words())).toEqual(blue("#RVA-27-BLK /10"));
      expect(stickerCaptionResult(pr, pcaWords())).toEqual(blue("PCA /10 PR 25812"));
    });
  });

  describe("droppable words come from the table", () => {
    const dual = { cardNumber: "4", playerNames: ["Hank Schlegelsteinhausenberg"], titleLevels: level("Black Color Blast Dual") };
    test("a listed word goes", () => {
      expect(stickerCaptionResult(dual, words())).toEqual(blue("Black Color Blast #4"));
    });

    test("an empty table drops no words", () => {
      expect(stickerCaptionResult(dual, NO_CAPTION_WORDS)).toEqual(blue("#4"));
    });

    test("a word is matched singular, any case", () => {
      const table = words({ droppable: new Set([captionWordKey("Duals")]) });
      expect(stickerCaptionResult({ ...dual, titleLevels: level("Black Color Blast DUAL") }, table)).toEqual(blue("Black Color Blast #4"));
    });
  });

  test("captionWordKey: singular, lower case, single spaces", () => {
    expect(captionWordKey("  Diamond   Kings ")).toBe("diamond king");
    expect(captionWordKey("Diamond King")).toBe("diamond king");
  });
});

describe("the dropped pieces come back where they fit (NEO-1056)", () => {
  const level = (...names: string[]) => names.map((name) => ({ name }));
  const blue = (caption: string) => ({ caption, level: "check" });
  const clean = (caption: string) => ({ caption, level: "clean" });
  // A level too long to come back, however it is said.
  const long = "Members Only Special Edition";
  const nobody = "Hank Schlegelsteinhausenberg";
  const words = (over: Partial<CaptionWords> = {}): CaptionWords => ({ ...TABLE, ...over });

  describe("Jason's accepted examples", () => {
    test("#7 Griffey /25", () => {
      expect(
        stickerCaptionResult({
          cardNumber: "7",
          playerNames: ["Ken Griffey Jr."],
          titleLevels: level("Dugout Collection"),
          printRun: 25,
        }),
      ).toEqual(clean("#7 Griffey /25"));
    });

    test("Red #BL-BI Lee /9", () => {
      expect(
        stickerCaptionResult({ cardNumber: "BL-BI", playerNames: ["Brooks Lee"], titleLevels: level("Blackout", "Red"), printRun: 9 }),
      ).toEqual(blue("Red #BL-BI Lee /9"));
    });

    test("Black #RVA-27 PCA: the short name when the last name does not fit", () => {
      const card = {
        cardNumber: "RVA-27",
        playerNames: ["Pete Crow-Armstrong"],
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome",
        titleLevels: level("Rookie Variation Autographs", "Black"),
      };
      expect(stickerCaptionResult(card, words({ playerShortNames: new Map([["Pete Crow-Armstrong", "PCA"]]) }))).toEqual(
        blue("Black #RVA-27 PCA"),
      );
    });
  });

  describe("most valuable first: the reverse of the drop order", () => {
    test("a level before the last name", () => {
      // "PTP-26 Montgomery /5" would fit; the level comes back first and leaves it no room.
      expect(
        stickerCaptionFor({ cardNumber: "PTP-26", playerNames: ["Bo Montgomery"], titleLevels: level("Gold Wave Refractors"), printRun: 5 }),
      ).toBe("Gold Wave #PTP-26 /5");
    });

    test("the lower level before the one above it", () => {
      // "Anime #PTP-26 /5" would fit too.
      expect(stickerCaptionFor({ cardNumber: "PTP-26", titleLevels: level("Anime", "Gold Wave Refractors"), printRun: 5 })).toBe(
        "Gold Wave #PTP-26 /5",
      );
    });

    test("the last name before the set", () => {
      expect(
        stickerCaptionFor({ cardNumber: "7", playerNames: ["Ken Griffey Jr."], setName: "Score", titleLevels: level(long), printRun: 25 }),
      ).toBe("#7 Griffey /25");
    });

    test("the set before the year, each in its place in reading order", () => {
      const card = { cardNumber: "7", year: "1996", setName: "Score", titleLevels: level(long), printRun: 25 };
      // "1996 #7 /25" would fit; "1996 Score #7 /25" is over 15.
      expect(stickerCaptionFor(card)).toBe("Score #7 /25");
      expect(stickerCaptionFor({ ...card, setName: undefined })).toBe("1996 #7 /25");
      // "1996 Pros 7 /25" is 15, but only without the "#".
      expect(stickerCaptionFor({ ...card, setName: "Pros" })).toBe("Pros #7 /25");
    });
  });

  describe("each piece comes back up to the limit it was dropped at", () => {
    test("the set and year to 15 with the #", () => {
      const set = (setName: string) => stickerCaptionFor({ cardNumber: "7", setName, titleLevels: level(long), printRun: 25 });
      expect(set("Abcdefgh")).toBe("Abcdefgh #7 /25");
      // "Abcdefghi 7 /25" is 15.
      expect(set("Abcdefghi")).toBe("#7 /25");
      const year = (cardNumber: string) =>
        stickerCaptionFor({ cardNumber, year: "1996", titleLevels: level(long), printRun: 25 });
      expect(year("ABCDE")).toBe("1996 #ABCDE /25");
      // "1996 ABCDEF /25" is 15.
      expect(year("ABCDEF")).toBe("#ABCDEF /25");
    });

    test("the last name to 20", () => {
      const named = (surname: string) =>
        stickerCaptionFor({ cardNumber: "7", playerNames: [`Hank ${surname}`], titleLevels: level(long), printRun: 25 });
      expect(named("Abcdefghijklm")).toBe("#7 Abcdefghijklm /25");
      expect(named("Abcdefghijklmn")).toBe("7 Abcdefghijklmn /25");
      expect(named("Abcdefghijklmno")).toBe("#7 /25");
    });

    test("a level to 20 on a card with a number", () => {
      const lower = (word: string) =>
        stickerCaptionFor({ cardNumber: "7", playerNames: [nobody], titleLevels: level(`${word} Refractors`), printRun: 25 });
      expect(lower("Abcdefghijklm")).toBe("Abcdefghijklm #7 /25");
      expect(lower("Abcdefghijklmn")).toBe("Abcdefghijklmn 7 /25");
      expect(lower("Abcdefghijklmno")).toBe("#7 /25");
    });

    test("a level to 15 on a card with no number", () => {
      const upper = (word: string) =>
        stickerCaptionFor({ cardNumber: "NNO", titleLevels: level(`${word} Refractors`, "Gold"), printRun: 25 });
      expect(upper("Abcdef")).toBe("Abcdef Gold /25");
      expect(upper("Abcdefg")).toBe("Gold /25");
    });
  });

  describe("a last name comes back in the first form that fits", () => {
    const signer = "Carlos Montes De Oca";
    const short = words({ playerShortNames: new Map([[signer, "CMO"]]) });
    const card = (over: Partial<ListingCardInputs> = {}): ListingCardInputs => ({
      cardNumber: "7",
      playerNames: [signer],
      titleLevels: level(long),
      printRun: 25,
      ...over,
    });

    test("the last name, by its length", () => {
      expect(stickerCaptionResult(card(), short)).toEqual(blue("#7 Montes De Oca /25"));
    });

    test("closed up, before the short name", () => {
      expect(stickerCaptionResult(card({ printRun: 10000 }), short)).toEqual(blue("7 MontesDeOca /10000"));
    });

    test("the player's short caption name", () => {
      expect(stickerCaptionResult(card({ cardNumber: "USC104", printRun: 10000 }), short)).toEqual(blue("#USC104 CMO /10000"));
    });

    test("Dual AU for two signers, after the names", () => {
      const two = card({ cardNumber: "CS-12", isAutograph: true, playerNames: ["Ashton Jeanty", "Brock Bowers"] });
      expect(stickerCaptionResult(two)).toEqual(blue("#CS-12 Dual AU /25"));
      expect(stickerCaptionFor({ ...two, playerNames: ["Ng", "Li"] })).toBe("#CS-12 Ng & Li /25");
      expect(stickerCaptionFor({ ...two, isAutograph: undefined })).toBe("#CS-12 /25");
      expect(stickerCaptionFor({ ...two, playerNames: ["Ashton Jeanty", "Brock Bowers", "Jeremiyah Love"] })).toBe("#CS-12 /25");
    });

    test("a shorter form is blue even at 15 or fewer", () => {
      const pca = words({ playerShortNames: new Map([["Pete Crow-Armstrong", "PCA"]]) });
      expect(stickerCaptionResult(card({ playerNames: ["Pete Crow-Armstrong"], printRun: 250 }), pca)).toEqual(
        blue("#7 PCA /250"),
      );
    });

    test("a card with its own name is never closed up or shortened", () => {
      expect(stickerCaptionFor(card({ subjectName: "Team Leaders", playerNames: [signer], printRun: 10000 }), short)).toBe(
        "#7 /10000",
      );
    });
  });

  describe("a level comes back in full or without its droppable words", () => {
    test("without them, blue even at 15 or fewer", () => {
      expect(stickerCaptionResult({ cardNumber: "7", playerNames: [nobody], titleLevels: level("Gold Wave Dual Refractors"), printRun: 25 })).toEqual(
        blue("Gold Wave #7 /25"),
      );
    });

    test("never when that leaves it empty", () => {
      expect(
        stickerCaptionFor({ cardNumber: "PTP-26", playerNames: [nobody], titleLevels: level("Dual Refractors Dual Refractors"), printRun: 25 }),
      ).toBe("#PTP-26 /25");
    });

    // Jason, asked whether the insert may come back while the parallel stays out: "Yes, if it fits".
    test("the upper level comes back while the one below it stays out, as the table says it", () => {
      const table = words({ abbreviations: [{ key: captionWordKey("Diamond Kings"), short: "DK" }] });
      expect(
        stickerCaptionResult(
          { cardNumber: "BL-BI", playerNames: ["Brooks Lee"], titleLevels: level("Diamond Kings", "Rainbow Shimmer"), printRun: 9 },
          table,
        ),
      ).toEqual(blue("DK #BL-BI Lee /9"));
    });
  });

  describe('the year and set only come back when the "#" can stay', () => {
    // Jason, shown "1989 38 Griffey" against "#38 Griffey": "Keep the #".
    test('1989 Topps #38 Griffey is "#38 Griffey"', () => {
      expect(
        stickerCaptionResult({ cardNumber: "38", playerNames: ["Ken Griffey Jr."], year: "1989", setName: "Topps" }),
      ).toEqual(clean("#38 Griffey"));
    });

    test("2024 #5 Soto still gets its year", () => {
      expect(
        stickerCaptionResult({ cardNumber: "5", playerNames: ["Juan Soto"], year: "2024", setName: "Topps Chrome Sapphire" }),
      ).toEqual(clean("2024 #5 Soto"));
    });

    test("the last name and a level may still cost the #", () => {
      expect(
        stickerCaptionFor({ cardNumber: "7", playerNames: ["Hank Abcdefghijklmn"], titleLevels: level(long), printRun: 25 }),
      ).toBe("7 Abcdefghijklmn /25");
      expect(
        stickerCaptionFor({ cardNumber: "7", playerNames: [nobody], titleLevels: level("Abcdefghijklmn Refractors"), printRun: 25 }),
      ).toBe("Abcdefghijklmn 7 /25");
    });

    test('a card with no number has no "#", so its year comes back up to 15', () => {
      const card = (surname: string) =>
        stickerCaptionFor({
          cardNumber: "NNO",
          playerNames: [`Ken ${surname}`],
          year: "1996",
          setName: "Topps Chrome Sapphire",
          printRun: 25,
        });
      expect(card("Abcdef")).toBe("1996 Abcdef /25");
      expect(card("Abcdefg")).toBe("Abcdefg /25");
    });
  });

  test("an unnumbered print run stays with the serial number", () => {
    expect(
      stickerCaptionResult({
        cardNumber: "7",
        playerNames: ["Ken Griffey Jr."],
        titleLevels: level("Dugout Collection"),
        unnumberedPrintRun: 25812,
      }),
    ).toEqual(blue("#7 Griffey PR 25812"));
  });

  test('a fallback caption gets its year back only when the "#" can stay', () => {
    // "1996 DC5 Thomas" is 15.
    expect(
      stickerCaptionFor({ cardNumber: "DC5", playerNames: ["Frank Thomas"], year: "1996", setName: "Score", titleLevels: level("Dugout Collection") }),
    ).toBe("#DC5 Thomas");
  });

  test("no piece comes back past its limit", () => {
    const surnames = ["Ng", "Griffey", "Crow-Armstrong", "Abcdefghijklmnop"];
    const levels = [[], ["Gold"], ["Blackout", "Red"], ["Dugout Collection"], ["Gold Wave Dual Refractors"], [long]];
    // Numbered cards only: with no number the set can be one of the 2 pieces the drops keep, up to 20.
    const numbers = ["7", "BL-BI", "USC104b", "CS-AJ-BB", "BCPA-CMD-BLK"];
    let over15 = 0;
    for (const surname of surnames) {
      for (const names of levels) {
        for (const cardNumber of numbers) {
          for (const printRun of [undefined, 9, 10000]) {
            const caption = stickerCaptionFor({
              cardNumber,
              playerNames: [`Hank ${surname}`],
              year: "1996",
              setName: "Score",
              titleLevels: level(...names),
              printRun,
            });
            expect(caption.length, caption).toBeLessThanOrEqual(STICKER_CAPTION_MAX);
            // The year and set are only ever in a caption of 15 or fewer.
            if (/1996|Score/.test(caption)) expect(caption.length, caption).toBeLessThanOrEqual(STICKER_CAPTION_FIT);
            if (caption.length > STICKER_CAPTION_FIT) over15 += 1;
          }
        }
      }
    }
    expect(over15).toBeGreaterThan(0);
  });
});

describe("the card number gives way to the print run (NEO-1056)", () => {
  const level = (...names: string[]) => names.map((name) => ({ name }));
  const blue = (caption: string) => ({ caption, level: "check" });
  const clean = (caption: string) => ({ caption, level: "clean" });
  const daniels: ListingCardInputs = {
    cardNumber: "CPA-ABCD-EFGH-1234",
    playerNames: ["Jayden Daniels"],
    year: "2024",
    setName: "Topps",
    titleLevels: level("Black"),
    printRun: 99,
  };

  test("Black Daniels /99: a number too long to sit beside /99 is left out", () => {
    expect(stickerCaptionResult(daniels)).toEqual(blue("Black Daniels /99"));
  });

  test("PR N is kept and the number is left out", () => {
    expect(
      stickerCaptionResult({
        cardNumber: "ABCD-EFGH-12",
        playerNames: ["Ken Griffey Jr."],
        titleLevels: level("Black"),
        unnumberedPrintRun: 25812,
      }),
    ).toEqual(clean("Black PR 25812"));
  });

  test("a copy's own serial number counts: the number goes when 146/200 doesn't fit beside it", () => {
    const card: ListingCardInputs = { cardNumber: "ABCDEFGHIJKLM", playerNames: ["Juan Soto"], printRun: 200 };
    // "ABCDEFGHIJKLM /200" is 18; with "146/200" it is 21.
    expect(stickerCaptionResult(card)).toEqual(blue("ABCDEFGHIJKLM /200"));
    expect(captionResult(card, TABLE, "146/200")).toEqual(clean("Soto 146/200"));
  });

  test("a level comes back without the number up to 20, the limit it was dropped at", () => {
    const card = { cardNumber: "A".repeat(19), titleLevels: level("Abcdefghijklmnop"), printRun: 99 };
    expect(stickerCaptionResult(card)).toEqual(blue("Abcdefghijklmnop /99"));
  });

  test("the year and set don't stand in the number's place beside a print run", () => {
    const pr: ListingCardInputs = {
      cardNumber: "ABCD-EFGH-12",
      playerNames: ["Pete Crow-Armstrong"],
      year: "2024",
      unnumberedPrintRun: 25812,
    };
    expect(stickerCaptionResult(pr)).toEqual(blue("#ABCD-EFGH-12"));
    expect(stickerCaptionResult({ ...pr, setName: "Topps", titleLevels: level("Dugout Collection") })).toEqual(
      blue("#ABCD-EFGH-12"),
    );
  });

  test("with a long insert and name too, nothing comes back beside /99: pink, not the year and set", () => {
    const card: ListingCardInputs = {
      ...daniels,
      playerNames: ["Hank Schlegelsteinhaus"],
      titleLevels: level("Dugout Collection"),
    };
    expect(stickerCaptionResult(card)).toEqual({ caption: "CPA-ABCD-EFGH-1234 /99", level: "fix" });
    expect(stickerCaptionBeforeNeo1056(card, TABLE)).toBe("Dugout Collection /99");
  });

  test("the level comes back without the number, the set in front of it does not", () => {
    const card: ListingCardInputs = {
      cardNumber: "CPA-ABCD-EFGH-1234",
      playerNames: ["Pete Crow-Armstrong"],
      setName: "Topps",
      titleLevels: level("Gold"),
      printRun: 99,
    };
    expect(stickerCaptionResult(card)).toEqual(clean("Gold /99"));
  });

  test("with nothing to say beside the print run the number is not dropped: pink", () => {
    const card = { cardNumber: "A".repeat(17), printRun: 99 };
    expect(stickerCaptionResult(card)).toEqual({ caption: `${"A".repeat(17)} /99`, level: "fix" });
    // Only a PR N to sit beside the number: the fallbacks leave it out, as before.
    expect(stickerCaptionResult({ cardNumber: "ABCD-EFGH-12", unnumberedPrintRun: 25812 })).toEqual(blue("#ABCD-EFGH-12"));
  });

  test("a card with no print run keeps its number", () => {
    expect(stickerCaptionResult({ ...daniels, printRun: undefined })).toEqual(blue("#CPA-ABCD-EFGH-1234"));
  });

  test("a number over 20 on its own is left out with no print run too: Wide <name>, as the spec's cards", () => {
    // The E2E spec's N1: a 26-character number, level "Wide", a 15-character card name, no print run.
    const name = "Kcxxxxxxxxxxxxx";
    const card: ListingCardInputs = {
      cardNumber: "Nxxxxxxxxxxx00000000000000",
      subjectName: name,
      year: "2024",
      setName: "Topps",
      titleLevels: level("Wide"),
    };
    expect([name.length, card.cardNumber!.length]).toEqual([15, 26]);
    expect(stickerCaptionResult(card)).toEqual(blue(`Wide ${name}`));
    // The old drop order gave the number up first and said the same.
    expect(stickerCaptionBeforeNeo1056(card, TABLE)).toBe(`Wide ${name}`);
  });

  test("a number is left out only over 20: 20 characters stand alone, 21 do not", () => {
    const card = { playerNames: ["Jayden Daniels"], titleLevels: level("Black") };
    expect(stickerCaptionResult({ ...card, cardNumber: "A".repeat(20) })).toEqual(blue("A".repeat(20)));
    expect(stickerCaptionResult({ ...card, cardNumber: "A".repeat(21) })).toEqual(clean("Black Daniels"));
  });

  test("a number over 20 with nothing else to say stays, pink", () => {
    const number = "A".repeat(21);
    // At the floor, pink, the "#" is gone already.
    expect(stickerCaptionResult({ cardNumber: number })).toEqual({ caption: number, level: "fix" });
    // One other piece is not the 2 a caption keeps.
    expect(stickerCaptionResult({ cardNumber: number, titleLevels: level("Black") })).toEqual({
      caption: `Black ${number}`,
      level: "fix",
    });
    expect(stickerCaptionResult({ cardNumber: number, playerNames: ["Jayden Daniels"] })).toEqual({
      caption: `${number} Daniels`,
      level: "fix",
    });
  });

  test("the year and set don't stand in an oversized number's place", () => {
    const card = { cardNumber: "A".repeat(21), playerNames: ["Jayden Daniels"], year: "2024", setName: "Topps" };
    expect(stickerCaptionResult(card)).toEqual({ caption: `${"A".repeat(21)} Daniels`, level: "fix" });
    expect(stickerCaptionBeforeNeo1056(card, TABLE)).toBe(`${"A".repeat(21)} Daniels`);
  });

  test("the old drop order's oversized number is as before", () => {
    const number = "A".repeat(21);
    // Number and name are all that card has: pink under both rules.
    expect(stickerCaptionBeforeNeo1056({ cardNumber: number, playerNames: ["Juan Soto"] }, TABLE)).toBe(
      `${number} Soto`,
    );
  });

  test("the old drop order never leaves a number out for the print run", () => {
    expect(stickerCaptionBeforeNeo1056(daniels, TABLE)).toBe("Black Daniels /99");
    const long = { cardNumber: "A".repeat(17), titleLevels: level("Gold"), printRun: 99 };
    expect(stickerCaptionBeforeNeo1056(long, TABLE)).toBe("Gold /99");
  });
});

describe("a fallback is refilled too (NEO-1056)", () => {
  const level = (...names: string[]) => names.map((name) => ({ name }));
  const blue = (caption: string) => ({ caption, level: "check" });
  const table: CaptionWords = { ...TABLE, abbreviations: [{ key: captionWordKey("Diamond Kings"), short: "DK" }] };
  const kings: ListingCardInputs = {
    cardNumber: "BL-BI",
    playerNames: ["Brooks Lee"],
    titleLevels: level("Diamond Kings", "Rainbow Shimmer Prizm"),
  };

  test("DK #BL-BI Lee: a card with no print run says no less than its serial-numbered twin", () => {
    expect(stickerCaptionResult(kings, table)).toEqual(blue("DK #BL-BI Lee"));
    expect(stickerCaptionResult({ ...kings, printRun: 9 }, table)).toEqual(blue("DK #BL-BI Lee /9"));
  });

  test("a name the fallback says in a shorter form is not added again", () => {
    const signer = "Cristian De Los Santos";
    expect(
      stickerCaptionResult({ cardNumber: "USC104b", playerNames: [signer], titleLevels: [{ name: "Base", base: true }], year: "2024" }),
    ).toEqual(blue("#USC104b DeLosSantos"));
  });

  test("#NNO is left as it is", () => {
    expect(
      stickerCaptionResult({
        cardNumber: "NNO",
        year: "96",
        playerNames: ["Vladimir Guerrero", "Pete Crow-Armstrong"],
        printRun: 10,
      }),
    ).toEqual(blue("#NNO /10"));
  });

  test("a PR N the fallback left out comes back where it fits, on a card with no number", () => {
    expect(
      stickerCaptionResult({
        cardNumber: "NNO",
        titleLevels: level("Members Only Special Edition"),
        playerNames: ["Brooks Lee"],
        unnumberedPrintRun: 25812,
      }),
    ).toEqual(blue("Lee PR 25812"));
  });

  test("the old drop order's fallbacks are not refilled", () => {
    expect(stickerCaptionBeforeNeo1056(kings, table)).toBe("#BL-BI Lee");
  });
});

describe("isGeneratedStickerCaption (NEO-1056)", () => {
  const card: ListingCardInputs = {
    cardNumber: "11",
    playerNames: ["Jayden Daniels"],
    titleLevels: [{ name: "Black" }],
    printRun: 200,
  };
  const noRun = { ...card, printRun: undefined };
  const is = (stored: string) => isGeneratedStickerCaption(stored, card, TABLE);

  test("today's rule and the one before it, with the print run or without", () => {
    const made = [
      captionFor(card, TABLE),
      captionFor(noRun, TABLE),
      stickerCaptionBeforeNeo1056(card, TABLE),
      stickerCaptionBeforeNeo1056(noRun, TABLE),
    ];
    expect(made).toEqual(["Black #11 /200", "Black #11 Daniels", "Black Daniels /200", "Black Daniels"]);
    for (const stored of made) expect(is(stored), stored).toBe(true);
  });

  test("anything else is a hand edit", () => {
    for (const stored of ["Black Daniels!", "Daniels /200", "Black #11 /201", ""]) expect(is(stored), stored).toBe(false);
  });
});
