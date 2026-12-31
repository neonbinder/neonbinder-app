/**
 * NEO-1099: ruling 13 ("filler never costs") and the audit fixes.
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  earlierBuildInputs,
  preNeo1075Inputs,
  preNeo1099Inputs,
  titleSubjectParts,
  titleSurnames,
  type ListingCardInputs,
} from "./generateListing";
import { generatedTextForms } from "../storedCardTitle";
import {
  isGeneratedStickerCaption,
  NO_CAPTION_WORDS,
  stickerCaptionFor,
} from "../lib/stickerCaption";

const title = (inputs: ListingCardInputs) => assessListingTitle(inputs).title;
const football = (inputs: ListingCardInputs): ListingCardInputs => ({
  sport: "Football",
  subjectName: (inputs.playerNames ?? []).join(" & "),
  ...inputs,
});
const insert = (name: string, typeName = "Inserts") => ({ name, typeName });
const parallel = (name: string) => ({ name, typeName: "Parallel" });
const nfl = (location: string, name: string) => ({
  teamNames: [`${location} ${name}`],
  teamSplits: [{ location, name }],
});

const HORIZON = football({
  year: "2026",
  manufacturer: "Topps",
  setName: "Topps Midnight",
  titleLevels: [insert("Rookie Horizon Signatures")],
  playerNames: ["Fernando Mendoza"],
  cardNumber: "RHS-FM",
  isAutograph: true,
  isRookie: true,
  ...nfl("Las Vegas", "Raiders"),
});

describe('filler never costs: "Insert" and "Parallel" (ruling 13)', () => {
  test("the type word goes before anything is trimmed for it", () => {
    expect(title(HORIZON)).toBe(
      "2026 Topps Midnight Rookie Horizon Signatures Fernando Mendoza #RHS-FM AUTO",
    );
  });

  // 80 characters with the type word, "#" and the plural, less `over`.
  const card = (typeName: string, pad: number): ListingCardInputs => ({
    year: "2001",
    setName: "S".repeat(pad),
    titleLevels: [insert("Signatures", typeName)],
    playerNames: ["Ichiro"],
    cardNumber: "7",
  });
  const PAD = 80 - title(card("Inserts", 1)).length + 1;

  test.each(["Insert", "Inserts", "Parallel", "Parallels"])("%s is filler", (typeName) => {
    const at80 = assessListingTitle(card(typeName, PAD - (typeName.startsWith("P") ? 2 : 0)));
    expect(at80.title).toMatch(/Signatures (Insert|Parallel) Ichiro #7$/);
    expect(at80.title).toHaveLength(80);
    const at81 = assessListingTitle(card(typeName, PAD + 1 - (typeName.startsWith("P") ? 2 : 0)));
    expect(at81.title).toMatch(/Signatures Ichiro #7$/);
    expect(at81.dropped).toEqual([]);
  });

  test.each(["Relics", "Memorabilia"])("%s says something, and is trimmed for", (typeName) => {
    // One over with the type word in: the "#" goes and the word stays.
    const pad = 81 - title(card(typeName, 1)).length + 1;
    expect(title(card(typeName, pad))).toContain(`Signatures ${typeName.replace(/s$/, "")}`);
    expect(title(card(typeName, pad))).toMatch(/Ichiro 7$/);
  });

  test("no title, at any length, trims something and keeps a type word", () => {
    for (let pad = 1; pad <= 60; pad += 1) {
      const got = title({
        year: "2001",
        setName: "S".repeat(pad),
        sport: "Baseball",
        titleLevels: [insert("Autographs Heroes"), parallel("Gold")],
        playerNames: ["T.J. Watt", "Bo Nix"],
        cardNumber: "7",
        otherAttributes: ["ERR"],
      });
      if (/\b(Insert|Parallel)\b/.test(got) && got.length <= 80) {
        expect(got, String(pad)).toContain("Autographs Heroes");
        expect(got, String(pad)).toContain("#7");
        expect(got, String(pad)).toContain("T.J. Watt & Bo Nix");
      }
    }
  });

  test("the cut order is otherwise unchanged: a chip still goes first where no trim would do", () => {
    const base = card("Inserts", PAD);
    const chip = assessListingTitle({ ...base, otherAttributes: ["ERR"] });
    expect(chip.title).toBe(title(base));
  });

  test("a title written before keeps its trims", () => {
    expect(title(preNeo1099Inputs(HORIZON))).toBe(
      "2026 Topps Midnight RC Horizon Signatures Fernando Mendoza #RHS-FM AUTO Raiders",
    );
  });
});

describe("a title the NNO repair writes is still the builder's own", () => {
  const card: ListingCardInputs = football({
    year: "2026",
    manufacturer: "Topps",
    setName: "Topps Midnight",
    titleLevels: [insert("Rookie Horizon Signatures")],
    playerNames: ["Fernando Mendoza"],
    cardNumber: "NNO",
    isAutograph: true,
    isRookie: true,
    ...nfl("Las Vegas", "Raiders"),
  });
  const withoutNno = (text: string) =>
    text
      .split(" ")
      .filter((word) => !/^#?nno$/i.test(word))
      .join(" ");

  test("built before NEO-1099 without the number", () => {
    const written = title(preNeo1099Inputs(card));
    expect(written).not.toMatch(/nno/i);
    expect(generatedTextForms(card).titles).toContain(written);
  });

  test("an older title with only its NNO words taken out", () => {
    const older = title(preNeo1075Inputs(preNeo1099Inputs(card)));
    expect(older).toContain("NNO");
    expect(generatedTextForms(card).titles).toContain(withoutNno(older));
    // It is not what any build without the number writes.
    expect(withoutNno(older)).not.toBe(title(preNeo1099Inputs(card)));
  });

  test("a typed title is not", () => {
    const older = withoutNno(title(preNeo1075Inputs(preNeo1099Inputs(card))));
    expect(generatedTextForms(card).titles).not.toContain(`${older} Mint`);
  });

  test.each(["7", ""])("a card numbered %j builds no such form", (cardNumber) => {
    const builds = earlierBuildInputs({ ...card, cardNumber });
    expect(builds.filter((b) => b.nnoWordsRemoved)).toEqual([]);
  });
});

describe("a maker's word that opens a level's name is said once at every level", () => {
  test('"Topps Black" under another insert is "Black"', () => {
    expect(
      title({
        year: "2026",
        manufacturer: "Topps",
        setName: "Topps Chrome",
        titleLevels: [insert("Future Stars"), parallel("Topps Black")],
        playerNames: ["Bo Nix"],
        cardNumber: "7",
      }),
    ).toBe("2026 Topps Chrome Future Stars Insert Black Parallel Bo Nix #7");
  });
});

describe("a card name's spelling", () => {
  const card: ListingCardInputs = {
    year: "2026",
    manufacturer: "Topps",
    setName: "Topps Chrome",
    subjectName: "Ronald Acuna Jr.",
    playerNames: ["Ronald Acuña Jr."],
    cardNumber: "7",
  };

  test("is the linked player's in the title, and as typed in the sticker caption", () => {
    expect(title(card)).toContain("Ronald Acuña Jr.");
    expect(titleSubjectParts(card).people).toEqual(["Ronald Acuña Jr."]);
    expect(titleSubjectParts(card, { asTyped: true }).people).toEqual(["Ronald Acuna Jr."]);
    expect(titleSurnames(card)).toEqual(["Acuna"]);
    const caption = stickerCaptionFor(card, NO_CAPTION_WORDS);
    expect(caption).toContain("Acuna");
    expect(isGeneratedStickerCaption(caption, card, NO_CAPTION_WORDS)).toBe(true);
    expect(
      isGeneratedStickerCaption(caption.replace("Acuna", "Acuña"), card, NO_CAPTION_WORDS),
    ).toBe(false);
  });

  test("a very long run of spaces costs nothing to split", () => {
    const spaced = { ...card, subjectName: `Ronald${" ".repeat(200_000)}Acuna Jr.` };
    expect(title(spaced)).toBe(title(card));
  });
});

describe('"Rookie" read as "RC" does not hold a repeated RC back', () => {
  test("the second RC comes back into the room it leaves", () => {
    const card = (pad: number): ListingCardInputs => ({
      year: "2026",
      setName: "S".repeat(pad),
      titleLevels: [{ name: "Rookie Debut" }],
      playerNames: ["Ichiro"],
      isRookie: true,
    });
    // 81 without the trailing RC, so "Rookie" must be read as "RC".
    const pad = 81 - title({ ...card(1), isRookie: false }).length + 1;
    expect(title(card(pad))).toBe(`2026 ${"S".repeat(pad)} RC Debut Ichiro RC`);
  });
});

describe("titles the rulings list", () => {
  test.each<[string, ListingCardInputs]>([
    [
      "2026 Historic Autographs 1963 Cut Autographs Insert Hank Aaron /3",
      {
        year: "2026",
        manufacturer: "Historic Autographs",
        setName: "Historic Autographs 1963",
        titleLevels: [insert("Cut Autographs")],
        playerNames: ["Hank Aaron"],
        cardNumber: "NNO",
        printRun: 3,
        isAutograph: true,
      },
    ],
    [
      "2026 Bowman University Best of 2026 Autographs Dylan Lonergan #BOA-DL Rutgers",
      football({
        year: "2026",
        manufacturer: "Bowman",
        setName: "Bowman University Best",
        titleLevels: [insert("Best of 2026 Autographs")],
        playerNames: ["Dylan Lonergan"],
        cardNumber: "BOA-DL",
        isAutograph: true,
        teamNames: ["Rutgers Scarlet Knights"],
        teamSplits: [{ location: "Rutgers", name: "Scarlet Knights", college: true }],
      }),
    ],
    [
      "2026 Finest Team Finest Insert Ja'Marr Chase #TF-7 Cincinnati Bengals Football",
      football({
        year: "2026",
        manufacturer: "Finest",
        setName: "Finest",
        titleLevels: [insert("Team Finest")],
        playerNames: ["Ja'Marr Chase"],
        cardNumber: "TF-7",
        ...nfl("Cincinnati", "Bengals"),
      }),
    ],
    [
      "2026 Topps Inception Inception Trey McBride #4 /1 Arizona Cardinals Football",
      football({
        year: "2026",
        manufacturer: "Topps",
        setName: "Topps Inception",
        titleLevels: [insert("Inception", "Parallels")],
        playerNames: ["Trey McBride"],
        cardNumber: "4",
        printRun: 1,
        ...nfl("Arizona", "Cardinals"),
      }),
    ],
    [
      "2026 Topps Holiday Stocking Stuffer Gingerbread Man Fernando Mendoza #151 RC SSP",
      football({
        year: "2026",
        manufacturer: "Topps",
        setName: "Topps Holiday",
        titleLevels: [insert("Stocking Stuffer Gingerbread Man")],
        playerNames: ["Fernando Mendoza"],
        cardNumber: "151",
        shortPrint: "SSP",
        isRookie: true,
        ...nfl("Las Vegas", "Raiders"),
      }),
    ],
  ])("%s", (expected, inputs) => {
    expect(title(inputs)).toBe(expected);
  });
});
