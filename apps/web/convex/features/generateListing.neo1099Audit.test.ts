/**
 * NEO-1099: ruling 13 ("filler never costs") and the audit fixes.
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  earlierBuildInputs,
  leftOutOfTitle,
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

  test("an older title under today's rules with only its NNO words taken out", () => {
    expect(generatedTextForms({ ...card, playerNames: ["Fernando MMM"], subjectName: "Fernando MMM" }).titles).toContain(
      "2026 Topps Midnight RC Horizon Signature Fernando MMM AUTO Las Vegas Raiders",
    );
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

// Set names of growing length, to walk a card across the 80 characters.
const PADS = Array.from({ length: 60 }, (_, index) => "S".repeat(index + 1));

describe("a piece of steps 1 to 6 takes the filler's place rather than go without", () => {
  const card = football({
    year: "2026",
    manufacturer: "Topps",
    setName: "Topps Chrome",
    titleLevels: [insert("2026 Topps Chrome Rookies"), parallel("Gold")],
    playerNames: ["T.J. Watt"],
    cardNumber: "158",
    isRookie: true,
    ...nfl("Las Vegas", "Raiders"),
  });

  test('a repeated RC stays and "Insert" goes', () => {
    expect(title(card)).toBe(
      "2026 Topps Chrome Rookies Gold T.J. Watt #158 RC Las Vegas Raiders Football",
    );
  });

  // The "#" and the initials save the three characters " RC" takes.
  test("at no length does a type word stay where RC would fit trimmed", () => {
    for (const setName of PADS) {
      const got = title({
        year: "2001",
        setName,
        titleLevels: [insert("Rookie Debut"), parallel("Gold")],
        playerNames: ["T.J. Watt"],
        cardNumber: "158",
        isRookie: true,
      });
      if (/\b(Insert|Parallel)\b/.test(got)) expect(got, setName).toMatch(/ RC$/);
    }
  });
});

describe("held-back words go in ahead of any level's filler", () => {
  const card = (setName: string): ListingCardInputs => ({
    year: "2026",
    manufacturer: "Topps",
    setName,
    sport: "Football",
    titleLevels: [insert("Triumvirates"), parallel("Team Topps")],
    playerNames: ["J.D. Martinez"],
    cardNumber: "4",
    isRelic: true,
    printRun: 275,
  });

  test('"Team Topps" below takes the place of the "Insert" above', () => {
    expect(title(card("Topps Reserve"))).toBe(
      "2026 Topps Reserve Triumvirates Team Topps J.D. Martinez #4 RELIC /275 Football",
    );
  });

  // " Topps" is shorter than " Insert", so where one fits the other does.
  test('at no length does "Insert" stay while "Topps" is left out', () => {
    for (const pad of PADS) {
      const got = title(card(pad));
      if (/\bInsert\b/.test(got)) expect(got, pad).toContain("Team Topps");
    }
  });
});

describe('held-back words take the place of "Insert" or "Parallel" only', () => {
  const card = (typeName: string, cardNumber: string): ListingCardInputs => ({
    year: "2026",
    manufacturer: "Topps",
    setName: "Topps Reserve",
    sport: "Football",
    titleLevels: [{ name: "Triumvirates" }, { name: "Team Topps", typeName }],
    playerNames: ["J.D. Martinez"],
    cardNumber,
    printRun: 275,
  });

  test.each([
    ["Autographs", "4", "Team Autograph J.D. Martinez #4"],
    ["Relics", "TR-4", "Team Relic J.D. Martinez #TR-4"],
  ])('"%s" is not dropped to fit "Topps"', (typeName, cardNumber, said) => {
    expect(title(card(typeName, cardNumber))).toBe(
      `2026 Topps Reserve Triumvirates ${said} /275 Football`,
    );
  });

  test("both are printed where both fit", () => {
    expect(title(card("Relics", "4"))).toBe(
      "2026 Topps Reserve Triumvirates Team Topps Relic J.D. Martinez #4 /275 Football",
    );
  });
});

describe("the trims are tried after AUTO, the last step, too", () => {
  const card = (setName: string): ListingCardInputs =>
    football({
      year: "2026",
      manufacturer: "Topps",
      setName,
      titleLevels: [{ name: "Heroes of the Diamond" }, { name: "Horizon Signatures" }],
      playerNames: ["Fernando Mendoza", "J.D. Martinez"],
      cardNumber: "1",
      printRun: 1,
      isAutograph: true,
    });

  test("the & goes, so the title fits", () => {
    expect(title(card("Topps Midnight"))).toBe(
      "2026 Topps Midnight Heroes of the Diamond Horizon Signatures Mendoza Martinez /1",
    );
  });

  // The join (2) and the plural (1) are all there is to trim.
  test("at no length is a title left 1 to 3 over", () => {
    for (const pad of PADS) {
      const got = title(card(`Topps ${pad}`));
      expect(got.length <= 80 || got.length > 83, `${got.length} ${got}`).toBe(true);
    }
  });
});

describe("a card number is no person's initials (ruling 8)", () => {
  const NUMBER = "P.P.9-123456789012345678";
  const card: ListingCardInputs = {
    year: "2024",
    manufacturer: "Topps",
    setName: "ttlabcdefghijkl",
    sport: "Baseball",
    titleLevels: [insert("Patches", "Insert")],
    playerNames: ["George Brett"],
    cardNumber: NUMBER,
  };
  const TITLE = `2024 Topps ttlabcdefghijkl Patch George Brett #${NUMBER} Baseball`;

  test("is trimmed as before: the plural first, nothing left out", () => {
    const got = assessListingTitle(card);
    expect(got.title).toBe(TITLE);
    expect(got.dropped).toEqual([]);
    expect(title(preNeo1099Inputs(card))).toBe(TITLE);
  });

  test('a "Set name in titles" saved on the row is not used', () => {
    const got = assessListingTitle({ ...card, setShortName: "2024 Topps Patches" });
    expect(got.title).toBe(TITLE);
    expect(got.shortNameUsed).toBeUndefined();
  });

  test('its periods go one at a time, and only after its "#"', () => {
    for (const setName of PADS) {
      const got = title({ ...card, setName });
      if (got.includes("123456789012345678") && !got.includes(NUMBER)) {
        expect(got, setName).not.toContain("#");
      }
    }
  });

  test('one that lost a period and kept its "#" is not left out', () => {
    const typed = TITLE.replace("#P.P.9", "#P.P9");
    expect(leftOutOfTitle(card, typed)).toEqual([]);
    expect(leftOutOfTitle(card, TITLE.replace("#P.P.9", "#PP9"))).toEqual([]);
    // A build before NEO-1099 reads it as it did.
    expect(leftOutOfTitle(preNeo1099Inputs(card), typed)).toEqual([`#${NUMBER}`]);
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

describe("trims that save the same with the same number of changes", () => {
  test('runs of initials are trimmed before the "#"', () => {
    // 84 characters: the two short runs, not the long run and the "#".
    const got = title({
      year: "2001",
      setName: "S".repeat(50),
      playerNames: ["T.J. Ab C.J. Cd J.R.R. Ef"],
      cardNumber: "7",
    });
    expect(got).toBe(`2001 ${"S".repeat(50)} TJ Ab CJ Cd J.R.R. Ef #7`);
  });
});
