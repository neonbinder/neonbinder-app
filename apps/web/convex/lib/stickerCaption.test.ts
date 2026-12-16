import { describe, expect, test } from "vitest";
import { generateListingTitle, type ListingCardInputs } from "../features/generateListing";
import {
  captionLevel,
  captionSingular,
  normalizeStickerCaption,
  STICKER_CAPTION_FIT,
  STICKER_CAPTION_MAX,
  gradedCaptionLevel,
  stickerCaptionFor,
  stickerCaptionResult,
} from "./stickerCaption";

/**
 * NEO-831 — the sticker caption generator. Jason, 2026-12-14: full form
 * "[Year] [Set] [Insert] [Parallel] [card number] [Last Name] [Print Run]",
 * dropped in the order year, set, number, last name, insert, parallel, print
 * run to fit 15, never fewer than 2 pieces, "Gold /50" and "#38 Griffey" as the
 * floor's examples, the "#" dropped silently when it does not fit.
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
  test("a base card keeps its number and last name: #38 Griffey", () => {
    expect(stickerCaptionFor(griffey)).toBe("#38 Griffey");
  });

  test("a numbered parallel keeps its name and print run: Gold /50", () => {
    expect(
      stickerCaptionFor({
        ...griffey,
        cardNumber: "5",
        parallelName: "Gold",
        parallelIsRole: true,
        printRun: 50,
      }),
    ).toBe("Gold /50");
  });

  test("the # drops silently when it will not fit", () => {
    expect(stickerCaptionFor({ cardNumber: "123", playerNames: ["Hank Schlegelsteinhausen"] })).toBe(
      "123 Schlegelsteinhausen",
    );
  });
});

describe("the full form and the drop order", () => {
  test("a caption that fits 15 keeps every piece, in reading order", () => {
    expect(stickerCaptionFor({ cardNumber: "7", playerNames: ["Ken Griffey Jr."], printRun: 5 })).toBe("#7 Griffey /5");
    expect(stickerCaptionFor({ cardNumber: "1", manufacturer: "Topps", setName: "Finest" })).toBe("Topps Finest #1");
  });

  test("the year drops first, then the set, then the number", () => {
    const card: ListingCardInputs = {
      cardNumber: "7",
      playerNames: ["Ken Griffey Jr."],
      year: "1996",
      setName: "Score",
      insertName: "Hit",
      printRun: 5,
    };
    // "1996 Score Hit #7 Griffey /5" 28 -> "Score Hit #7 Griffey /5" 23
    // -> "Hit #7 Griffey /5" 17 (the # alone does not reach 15) -> number gone.
    expect(stickerCaptionFor(card)).toBe("Hit Griffey /5");
  });

  test("the last name drops before the insert, the insert before the parallel, the parallel before the print run", () => {
    const card: ListingCardInputs = {
      cardNumber: "7",
      playerNames: ["Ken Griffey Jr."],
      insertName: "Dugout Collection",
      parallelName: "Refractor Gold",
      parallelIsRole: true,
      printRun: 25,
    };
    expect(stickerCaptionFor(card)).toBe("Refractor Gold /25");
    expect(stickerCaptionFor({ ...card, parallelName: undefined })).toBe("Dugout Collection /25");
    // Rule 3: the insert and name are too long, so the number and name stand in.
    expect(stickerCaptionFor({ ...card, parallelName: undefined, printRun: undefined })).toBe("#7 Griffey");
  });

  test("the # goes on its own, before a piece drops, when that is enough", () => {
    // "1989 #38 Griffey" is 16; without the "#" it is 15, and the year stays.
    const card = { ...griffey, manufacturer: undefined, setName: undefined };
    expect(stickerCaptionFor(card)).toBe("1989 38 Griffey");
    // One character more in the number and the # cannot save it: the year goes.
    expect(stickerCaptionFor({ ...card, cardNumber: "438" })).toBe("#438 Griffey");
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
    expect(caption).toBe("Refractor Gold /25");
    expect(stickerCaptionFor({
      cardNumber: "9",
      playerNames: ["Ken Griffey Jr."],
      insertName: "Dugout Collection",
    })).toBe("#9 Griffey");
  });

  test("a floor still over 15 loses its #, silently", () => {
    // Only two pieces: number and a long last name.
    expect(stickerCaptionFor({ cardNumber: "12", playerNames: ["Giancarlo Stanton"] })).toBe("#12 Stanton");
    expect(stickerCaptionFor({ cardNumber: "123", playerNames: ["Hank Schlegelsteinhausen"] })).toBe(
      "123 Schlegelsteinhausen",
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
  test("a Base card says no parallel (a parallel is by role, not by name)", () => {
    expect(stickerCaptionFor({ cardNumber: "1", year: "99", parallelName: "Gold" })).toBe("99 #1");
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

  test("NNO is the title's number token", () => {
    expect(stickerCaptionFor({ cardNumber: "NNO", playerNames: ["Mike Trout"] })).toBe("#NNO Trout");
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

describe("Rule 3: number and name when insert and name are too long", () => {
  test("1996 Score Dugout Collection #DC5 Thomas is #DC5 Thomas, blue", () => {
    const card: ListingCardInputs = {
      cardNumber: "DC5",
      playerNames: ["Frank Thomas"],
      year: "1996",
      setName: "Score",
      insertName: "Dugout Collection",
    };
    expect(stickerCaptionResult(card)).toEqual({ caption: "#DC5 Thomas", level: "check" });
    expect(stickerCaptionFor(card)).toBe("#DC5 Thomas");
  });

  test("a parallel and name too long gives the number and name, blue", () => {
    expect(
      stickerCaptionResult({
        cardNumber: "12",
        playerNames: ["Cal Ripken Jr."],
        parallelName: "Members Only Special Edition",
        parallelIsRole: true,
      }),
    ).toEqual({ caption: "#12 Ripken", level: "check" });
  });

  test("an insert 'Members Only Special Edition' #12 Ripken is #12 Ripken, blue", () => {
    expect(
      stickerCaptionResult({
        cardNumber: "12",
        playerNames: ["Cal Ripken Jr."],
        insertName: "Members Only Special Edition",
      }),
    ).toEqual({ caption: "#12 Ripken", level: "check" });
  });

  test("the # drops silently when only the number and name fit without it", () => {
    expect(
      stickerCaptionResult({
        cardNumber: "1234",
        playerNames: ["Hank Griffeyson"],
        insertName: "Members Only Special Edition",
      }),
    ).toEqual({ caption: "1234 Griffeyson", level: "check" });
  });

  test("number and name still over 15 keeps the insert result, graded by length", () => {
    const result = stickerCaptionResult({
      cardNumber: "DC5",
      playerNames: ["Hank Schlegelsteinhausenberg"],
      insertName: "Dugout Collection",
    });
    expect(result.caption).toBe("Dugout Collection Schlegelsteinhausenberg");
    expect(result.level).toBe("fix");
  });

  test("an insert and name that fit 15 are not touched, and neither are base or Gold /50", () => {
    expect(stickerCaptionResult({ cardNumber: "7", playerNames: ["Ken Griffey Jr."], insertName: "Hit" })).toEqual({
      caption: "Hit #7 Griffey",
      level: "clean",
    });
    expect(stickerCaptionResult(griffey)).toEqual({ caption: "#38 Griffey", level: "clean" });
  });

  test("no number, no fallback: the insert result stands", () => {
    expect(
      stickerCaptionResult({ cardNumber: "", playerNames: ["Frank Thomas"], insertName: "Dugout Collection" }).caption,
    ).toBe("Dugout Collection Thomas");
  });

  test("a stored caption is graded by the generator's level only while it is the generated text", () => {
    const generated = { caption: "#DC5 Thomas", level: "check" as const };
    expect(gradedCaptionLevel("#DC5 Thomas", generated)).toBe("check");
    expect(gradedCaptionLevel("#DC5 Thomas!", generated)).toBe("clean");
    expect(gradedCaptionLevel("x".repeat(18), generated)).toBe("check");
  });
});

describe("Rule 5: insert + parallel is a stop, and plurals always drop", () => {
  test("insert + parallel is a two-piece stop; the caption's plural is singular and the insert's words are said once", () => {
    const card: ListingCardInputs = {
      cardNumber: "7",
      playerNames: ["Ken Griffey Jr."],
      year: "2026",
      manufacturer: "Bowman",
      setName: "Bowman",
      insertName: "Anime",
      parallelName: "Black Refractors",
      parallelIsRole: true,
    };
    // Parallel "Black Refractors" under insert "Anime": 21 characters, pink.
    expect(stickerCaptionResult(card)).toEqual({ caption: "Anime Black Refractor", level: "fix" });
    // The parallel repeating its insert says it once (parallelAfterInsert).
    expect(stickerCaptionResult({ ...card, parallelName: "Anime Black Refractors" })).toEqual({
      caption: "Anime Black Refractor",
      level: "fix",
    });
    expect(stickerCaptionFor({ ...card, parallelName: "Anime" })).toBe("Anime 7 Griffey");
  });

  test("an insert + a listed-plural parallel drops the plural: Anime Gold Patches is Anime Gold Patch", () => {
    expect(
      stickerCaptionResult({
        cardNumber: "7",
        playerNames: ["Ken Griffey Jr."],
        year: "2026",
        setName: "Bowman",
        insertName: "Anime",
        parallelName: "Gold Patches",
        parallelIsRole: true,
      }),
    ).toEqual({ caption: "Anime Gold Patch", level: "check" });
  });

  test("an insert named Autographs says Autograph with a player", () => {
    expect(
      stickerCaptionResult({ cardNumber: "1", playerNames: ["Ken Fox"], insertName: "Autographs" }),
    ).toEqual({ caption: "Autograph 1 Fox", level: "clean" });
  });

  test("Autographed becomes Autograph, in a parallel too", () => {
    expect(
      stickerCaptionFor({ cardNumber: "1", playerNames: ["Ken Fox"], parallelName: "Autographed", parallelIsRole: true }),
    ).toBe("Autograph 1 Fox");
  });

  test("the set keeps its plurals; an insert Heroes is Hero", () => {
    expect(stickerCaptionFor({ cardNumber: "1", setName: "Jerseys" })).toBe("Jerseys #1");
    expect(stickerCaptionFor({ cardNumber: "1", insertName: "Heroes" })).toBe("Hero #1");
  });
});

describe("Ruling 6: every plural word in an insert or parallel is singular, caption only", () => {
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
    for (const word of ["Class", "Plus", "Series", "Bonus", "Chaos", "Gs", "Axis", "Rookie's", "90s", "Plus Series Class"]) {
      expect(captionSingular(word)).toBe(word);
    }
  });

  test("in a caption: the Class, Plus and Series cases stay as they are", () => {
    expect(stickerCaptionFor({ cardNumber: "1", insertName: "Class" })).toBe("Class #1");
    expect(stickerCaptionFor({ cardNumber: "1", insertName: "Plus" })).toBe("Plus #1");
    expect(stickerCaptionFor({ cardNumber: "1", insertName: "Series" })).toBe("Series #1");
  });

  test("a parallel's plural drops without an insert too, but only by role", () => {
    expect(stickerCaptionFor({ cardNumber: "1", parallelName: "Gold Stars", parallelIsRole: true })).toBe("Gold Star #1");
    expect(stickerCaptionFor({ cardNumber: "1", parallelName: "Gold Stars" })).toBe("#1");
  });
});
