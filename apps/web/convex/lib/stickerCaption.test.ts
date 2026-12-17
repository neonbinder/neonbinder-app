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
    // 21 and 24 characters: over 20, so the number and name stand in.
    expect(stickerCaptionFor({ ...card, parallelName: undefined })).toBe("#7 Griffey");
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
    ["two levels", { titleLevels: level("Rookie Autographs", "Black & White Mini-Diamond Refractors") }],
    ["a level and a print run", { titleLevels: level("Members Only Special Edition"), printRun: 25 }],
    ["one level and the name", { titleLevels: level("Members Only Special Edition") }],
    ["three levels", { titleLevels: level("1990 Pro Set", "Autographs", "Prismatic Red Minis") }],
  ])("%s over 20 falls back the same way", (_, extra) => {
    expect(stickerCaptionResult({ ...thomas, ...extra })).toEqual({ caption: "#DC5 Thomas", level: "check" });
  });

  test("what is left at 16 to 20 stands, blue", () => {
    expect(stickerCaptionResult({ ...thomas, titleLevels: level("Gold Refractors"), printRun: 25 })).toEqual({
      caption: "Gold Refractor /25",
      level: "check",
    });
    expect(stickerCaptionResult({ ...thomas, titleLevels: level("Anime", "Gold Patches") })).toEqual({
      caption: "Anime Gold Patch",
      level: "check",
    });
  });

  test("exactly 20 stands and 21 falls back", () => {
    expect(stickerCaptionFor({ ...thomas, titleLevels: level("Anime", "Black Refracto") })).toBe("Anime Black Refracto");
    expect(stickerCaptionFor({ ...thomas, titleLevels: level("Anime", "Black Refractors") })).toBe("#DC5 Thomas");
  });

  test("the # goes when that brings it to 15, and stays at 16 to 20", () => {
    const long = { ...thomas, titleLevels: level("Members Only Special Edition") };
    expect(stickerCaptionFor({ ...long, cardNumber: "1234", playerNames: ["Hank Griffeyson"] })).toBe("1234 Griffeyson");
    expect(stickerCaptionResult({ ...long, cardNumber: "90CB-6", playerNames: ["Alex Rodriguez"] })).toEqual({
      caption: "#90CB-6 Rodriguez",
      level: "check",
    });
  });

  test("# and name over 20 too, no number, or no name: the dropped caption stays, pink", () => {
    const long = { ...thomas, titleLevels: level("Members Only Special Edition") };
    expect(stickerCaptionResult({ ...long, playerNames: ["Hank Schlegelsteinhausenberg"] })).toEqual({
      caption: "Member Only Special Edition Schlegelsteinhausenberg",
      level: "fix",
    });
    expect(stickerCaptionResult({ ...long, cardNumber: "" })).toEqual({
      caption: "Member Only Special Edition Thomas",
      level: "fix",
    });
    expect(stickerCaptionResult({ ...long, playerNames: [], printRun: 25 })).toEqual({
      caption: "Member Only Special Edition /25",
      level: "fix",
    });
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

  test("exactly 20 with the #; 21 with it drops it; 21 without it stays pink", () => {
    expect(stickerCaptionResult(signed("ABCDEFGHIJK", jeantyBowers))).toEqual({
      caption: "#ABCDEFGHIJK Dual AU",
      level: "check",
    });
    expect(stickerCaptionResult(signed("ABCDEFGHIJKL", jeantyBowers))).toEqual({
      caption: "ABCDEFGHIJKL Dual AU",
      level: "check",
    });
    expect(stickerCaptionResult(signed("ABCDEFGHIJKLM", jeantyBowers))).toEqual({
      caption: "Member Only Special Edition Jeanty & Bowers",
      level: "fix",
    });
  });

  test("unsigned two players, three signers, one signer and no number are as before, pink", () => {
    expect(stickerCaptionResult(signed("CS-AJ-BB", jeantyBowers, { isAutograph: undefined }))).toEqual({
      caption: "Member Only Special Edition Jeanty & Bowers",
      level: "fix",
    });
    expect(stickerCaptionResult(signed("CS-AJ-BB", [...jeantyBowers, "Jeremiyah Love"]))).toEqual({
      caption: "Member Only Special Edition Jeanty & Bowers & Love",
      level: "fix",
    });
    expect(stickerCaptionResult(signed("CS-AJ-BB", ["Hank Schlegelsteinhausenberg"]))).toEqual({
      caption: "Member Only Special Edition Schlegelsteinhausenberg",
      level: "fix",
    });
    expect(stickerCaptionResult(signed("", jeantyBowers))).toEqual({
      caption: "Member Only Special Edition Jeanty & Bowers",
      level: "fix",
    });
  });

  test("one player and a cameo is not two signers", () => {
    expect(
      stickerCaptionResult(signed("CS-AJ-BB", ["Hank Schlegelsteinhausenberg"], { cameoNames: ["Brock Bowers"] })),
    ).toEqual({ caption: "Member Only Special Edition Schlegelsteinhausenberg", level: "fix" });
  });

  test("a format alone makes the card autographed; None does not", () => {
    expect(stickerCaptionFor(signed("CS-AJ-BB", jeantyBowers, { isAutograph: undefined, autographed: "On Card" }))).toBe(
      "#CS-AJ-BB Dual AU",
    );
    expect(
      stickerCaptionResult(signed("CS-AJ-BB", jeantyBowers, { isAutograph: undefined, autographed: "None" })).level,
    ).toBe("fix");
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
    expect(stickerCaptionFor({ ...card, titleLevels: [{ name: "Mail-In" }] })).toBe("Mail-In Griffey");
  });

  test("a row under any type gets the same caption, whatever the type is called", () => {
    for (const typeName of ["Insert", "Parallel", "Promo", "Mail-In"]) {
      expect(stickerCaptionFor({ ...card, titleLevels: [{ name: "Gold Stars", typeName }] })).toBe("Gold Star Griffey");
    }
  });

  test("an edited or cleared variation's old text, still in the features' parallel name, is not said", () => {
    const old = { ...card, parallelName: "Blue Jersey", titleLevels: [{ name: "Base", base: true as const }] };
    expect(stickerCaptionFor({ ...old, cardVariation: "Red Jersey" })).toBe("#7 Griffey");
    expect(stickerCaptionFor(old)).toBe("#7 Griffey");
    expect(stickerCaptionFor({ ...old, titleLevels: [{ name: "Gold" }] })).toBe("Gold #7 Griffey");
  });

  test("a double space inside a row's name is one space", () => {
    expect(stickerCaptionFor({ ...card, titleLevels: [{ name: "Gold  Ice" }] })).toBe("Gold Ice Griffey");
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
    ).toBe("Refractor Gold /25");
    expect(stickerCaptionFor({ ...card, titleLevels: [{ name: "Anime" }, { name: "Anime" }] })).toBe("Anime 7 Griffey");
    expect(stickerCaptionFor({ ...card, titleLevels: [{ name: "Anime" }, { name: "Anime Gold Patches" }] })).toBe(
      "Anime Gold Patch",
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
