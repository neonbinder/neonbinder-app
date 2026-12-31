/**
 * NEO-535 — the title cut loop, golden. Every worked example in the approved
 * spec, one test per cut step, the small trims (NEO-711; they replace the
 * 81-character "#" rule), the refill, the first-name rule, the box (cases a and b) and the
 * STOP. Strings are exact: a change here is a change to what goes on eBay.
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  generateListingDescription,
  leftOutOfTitle,
  preNeo1099Inputs,
  preNeo864Inputs,
  titleDescription,
  withoutFirstName,
  type ListingCardInputs,
} from "./generateListing";
import { checkTitleAnswer, setDescriptionForTitles } from "./listingInputs";
import { titleChainFacts, type TitleChainRow } from "../listingShortName";

const leafMetal = {
  year: "2026",
  manufacturer: "Leaf",
  setName: "Leaf Metal",
  insertName: "1991 Gold Leaf Prospects Autographs",
  parallelName: "Prismatic Silver",
  parallelIsRole: true,
  autographed: "On Card",
  printRun: 5,
  sport: "Baseball",
} satisfies Partial<ListingCardInputs>;

const ohtaniTrout = {
  year: "2024",
  manufacturer: "Topps",
  setName: "Topps Chrome",
  insertName: "Dual Autographs",
  parallelName: "Gold Refractor",
  parallelIsRole: true,
  cardNumber: "DA-OT",
  playerNames: ["Shohei Ohtani", "Mike Trout"],
  autographed: "On Card",
  printRun: 50,
  teamNames: ["Los Angeles Dodgers", "Los Angeles Angels"],
  sport: "Baseball",
} satisfies ListingCardInputs;

const vladUpdate = {
  year: "2019",
  manufacturer: "Topps",
  setName: "Topps Chrome Update",
  parallelName: "Gold Refractor",
  parallelIsRole: true,
  cardNumber: "85",
  playerNames: ["Vladimir Guerrero Jr."],
  printRun: 50,
  isRookie: true,
  teamNames: ["Toronto Blue Jays"],
  sport: "Baseball",
} satisfies ListingCardInputs;

const chromeUpdateSeries = {
  year: "2024",
  manufacturer: "Topps",
  setName: "Topps Chrome Update Series",
  cardNumber: "USC150",
  isRookie: true,
  teamNames: ["Baltimore Orioles"],
  sport: "Baseball",
} satisfies ListingCardInputs;

const ellyHeritage = {
  year: "2024",
  manufacturer: "Topps",
  setName: "Topps Heritage High Number",
  cardNumber: "713",
  playerNames: ["Elly De La Cruz"],
  isRookie: true,
  shortPrint: "SSP",
  teamNames: ["Cincinnati Reds"],
  sport: "Baseball",
} satisfies ListingCardInputs;

function golden(inputs: ListingCardInputs, title: string, length: number) {
  const a = assessListingTitle(inputs);
  expect(a.title).toBe(title);
  expect(a.title.length).toBe(length);
  return a;
}

describe("NEO-535 worked examples", () => {
  test("1. Leaf Metal, Aiva Arquette: the number goes, nothing else (Tidy Up since NEO-609)", () => {
    const a = golden(
      { ...leafMetal, cardNumber: "91A-AA1", playerNames: ["Aiva Arquette"] },
      "2026 Leaf Metal 1991 Gold Prospects Autographs Prismatic Silver Aiva Arquette /5",
      80,
    );
    expect(a.fits).toBe(true);
    expect(a.firstNameLost).toBe(false);
    expect(a.dropped).toEqual(["#91A-AA1"]);
    // NEO-609: the card number is a Tidy Up cut (step 18 since NEO-1099).
    expect(a.tidyUp).toBe(true);
    expect(a.coreFits).toBe(false);
  });

  test("2. Alejandro Rosario, no box: the number then his first name", () => {
    const a = golden(
      { ...leafMetal, cardNumber: "91A-AR1", playerNames: ["Alejandro Rosario"] },
      // NEO-1099 (ruling 12): the maker's "Leaf" inside the insert's name takes
      // the "Insert" label's place, with no plural trimmed to keep that label.
      "2026 Leaf Metal 1991 Gold Leaf Prospects Autographs Prismatic Silver Rosario /5",
      79,
    );
    expect(a.firstNameLost).toBe(true);
    expect(a.dropped).toEqual(["#91A-AR1", "Alejandro"]);
    expect(a.coreFits).toBe(false);
    expect(a.shortNameUsed).toBeUndefined();
  });

  test("2b. the same card with a box: the box keeps his whole name", () => {
    const a = golden(
      {
        ...leafMetal,
        cardNumber: "91A-AR1",
        playerNames: ["Alejandro Rosario"],
        setShortName: "2026 Leaf Metal 1991 Gold Prospect Autograph Prismatic",
      },
      "2026 Leaf Metal 1991 Gold Prospect Autograph Prismatic Alejandro Rosario /5",
      75,
    );
    expect(a.shortNameUsed).toBe(true);
    expect(a.firstNameLost).toBe(false);
    // In the dialog all the same: it is on the box.
    expect(a.coreFits).toBe(false);
    expect(a.dropped).toEqual(["#91A-AR1"]);
  });

  test("3. the sport goes, then the '#' alone (trim 1) and the second Rookie stays", () => {
    // NEO-711: cutting the sport (step 9) leaves 81, and the "#" is the first
    // small trim, tried before every step, so it goes and "Rookie" stays. It
    // was "... Colton Cowser #USC150 RC Baltimore Orioles" (74), the second
    // Rookie cut under the old "'#' waits for the Tidy Up line" rule.
    const a = golden(
      { ...chromeUpdateSeries, playerNames: ["Colton Cowser"] },
      "2024 Topps Chrome Update Series Colton Cowser USC150 RC Baltimore Orioles Rookie",
      80,
    );
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
  });

  test("3. the same card with no sport: 81 in full, so the '#' alone goes (trim 1)", () => {
    const { sport: _sport, ...noSport } = chromeUpdateSeries;
    // NEO-711: trim 1 is tried before step 1. It was the second Rookie cut
    // (old row 9), "... #USC150 RC Baltimore Orioles" (74).
    golden(
      { ...noSport, playerNames: ["Colton Cowser"] },
      "2024 Topps Chrome Update Series Colton Cowser USC150 RC Baltimore Orioles Rookie",
      80,
    );
  });

  test("4. Ohtani & Trout dual autograph: both full names stay", () => {
    const a = golden(
      ohtaniTrout,
      "2024 Topps Chrome Dual Autographs Gold Refractor Shohei Ohtani & Mike Trout /50",
      79,
    );
    expect(a.dropped).toEqual(["Los Angeles Angels", "Los Angeles Dodgers", "#DA-OT"]);
  });

  test("5. a longer insert: every cut made, still over — STOP, flagged, nothing of the description cut", () => {
    const a = golden(
      { ...ohtaniTrout, insertName: "Update All-Star Game Dual Autographs" },
      "2024 Topps Chrome Update All-Star Game Dual Autographs Gold Refractor Ohtani & Trout /50",
      88,
    );
    expect(a.fits).toBe(false);
    expect(a.firstNameLost).toBe(true);
    expect(a.dropped).toEqual([
      "Los Angeles Angels",
      "Los Angeles Dodgers",
      "#DA-OT",
      "Mike",
      "Shohei",
    ]);
  });

  test("6. Vladimir Guerrero Jr. Gold Refractor: the team goes, the second Rookie comes back", () => {
    golden(
      vladUpdate,
      "2019 Topps Chrome Update Gold Refractor Vladimir Guerrero Jr. #85 /50 RC Rookie",
      79,
    );
  });

  test("7. Padparadscha /1: the team and the number go, RC and his first name stay", () => {
    // NEO-1099 (NEO-1042): the team (step 16) and the number (18) go ahead of
    // RC (20), so RC is never cut; his first name (step 23) is never reached.
    const card = { ...vladUpdate, parallelName: "Sapphire Edition Padparadscha", printRun: 1 };
    const a = golden(
      card,
      "2019 Topps Chrome Update Sapphire Edition Padparadscha Vladimir Guerrero /1 RC",
      78,
    );
    expect(a.dropped).toEqual(["Toronto Blue Jays", "#85"]);
    expect(a.tidyUpSteps).toEqual([16, 18]);
    // Before NEO-1099 RC went first and the number came back.
    golden(
      preNeo1099Inputs(card),
      "2019 Topps Chrome Update Sapphire Edition Padparadscha Vladimir Guerrero #85 /1",
      79,
    );
  });

  test("8. Jackson Holliday Update Series: the sport and second Rookie go", () => {
    golden(
      { ...chromeUpdateSeries, playerNames: ["Jackson Holliday"] },
      "2024 Topps Chrome Update Series Jackson Holliday #USC150 RC Baltimore Orioles",
      77,
    );
  });

  test("9. Rookie Relics: the team goes, and 'Rookie' stays in the insert's name", () => {
    // NEO-1099 (NEO-1042): "Rookie" -> "RC" is step 17, after the whole team
    // (16); once the team is out the title fits, so the swap is never made.
    const a = golden(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Topps Chrome",
        insertName: "Rookie Relics",
        parallelName: "Orange Refractor",
        parallelIsRole: true,
        cardNumber: "CRR-JC",
        playerNames: ["Jackson Chourio"],
        isRelic: true,
        isRookie: true,
        printRun: 25,
        teamNames: ["Milwaukee Brewers"],
        sport: "Baseball",
      },
      "2024 Topps Chrome Rookie Relics Orange Refractor Jackson Chourio #CRR-JC /25",
      76,
    );
    // RC and RELIC are repeats ("Rookie Relics"): never listed.
    expect(a.dropped).toEqual(["Milwaukee Brewers"]);
  });

  test("10. Topps Chrome Black relic: RELIC and RC are not repeats and stay", () => {
    golden(
      {
        year: "2023",
        manufacturer: "Topps",
        setName: "Topps Chrome Black",
        parallelName: "Orange Refractor",
        parallelIsRole: true,
        cardNumber: "CBR-GH",
        playerNames: ["Gunnar Henderson"],
        isRelic: true,
        isRookie: true,
        printRun: 25,
        teamNames: ["Baltimore Orioles"],
        sport: "Baseball",
      },
      "2023 Topps Chrome Black Orange Refractor Gunnar Henderson #CBR-GH RELIC /25 RC",
      78,
    );
  });

  // NEO-693 (Jason, 2026-11-29): a variation reads "Variation: <name>" and is
  // cut down by steps 4, 21 and 25. NEO-1099 (NEO-1015): a name that says
  // "Variation" takes no label, and SSP and RC (19, 20) outlast the team (16)
  // and the number (18) (NEO-1042).
  test("11. Heritage Action Image Variation: the team and the number go, the name, RC and SSP stay", () => {
    const card = {
      ...ellyHeritage,
      parallelName: "Action Image Variation",
      cardVariation: "Action Image Variation",
    };
    const a = golden(
      card,
      "2024 Topps Heritage High Number Elly De La Cruz Action Image Variation RC SSP",
      77,
    );
    expect(a.dropped).toEqual(["Cincinnati Reds", "#713"]);
    const before = golden(
      preNeo1099Inputs(card),
      "2024 Topps Heritage High Number Elly De La Cruz #713 VAR: Action Image Variation",
      80,
    );
    expect(before.dropped).toEqual(["Cincinnati Reds", "SSP", "RC"]);
  });

  test("12. a longer variation: the name comes down to \"Variation\" (21) after the team, and RC and SSP stay", () => {
    const card = {
      ...ellyHeritage,
      parallelName: "Action Image Variation Batting Helmet",
      cardVariation: "Action Image Variation Batting Helmet",
    };
    const a = golden(
      card,
      "2024 Topps Heritage High Number Elly De La Cruz #713 Variation RC SSP Rookie",
      76,
    );
    expect(a.dropped).toEqual(["Cincinnati Reds", "Action Image Variation Batting Helmet"]);
    const before = golden(
      preNeo1099Inputs(card),
      "2024 Topps Heritage High Number Elly De La Cruz 713 Variation RC Cincinnati Reds",
      80,
    );
    expect(before.dropped).toEqual(["SSP", "Action Image Variation Batting Helmet"]);
  });

  test("13. 1996 Score Dugout Collection: fits whole, Insert label and sport included", () => {
    const a = golden(
      {
        year: "1996",
        manufacturer: "Score",
        setName: "Score",
        insertName: "Dugout Collection",
        cardNumber: "2",
        playerNames: ["Ken Griffey Jr."],
        teamNames: ["Seattle Mariners"],
        sport: "Baseball",
      },
      "1996 Score Dugout Collection Insert Ken Griffey Jr. #2 Seattle Mariners Baseball",
      80,
    );
    expect(a.dropped).toEqual([]);
    expect(a.coreFits).toBe(true);
  });

  test("14. Museum Collection Quad Patch Relics Gold: first name and RC go", () => {
    golden(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Topps Museum Collection",
        insertName: "Primary Pieces Quad Patch Relics",
        parallelName: "Gold",
        parallelIsRole: true,
        cardNumber: "PPQ-JH",
        playerNames: ["Jackson Holliday"],
        isRelic: true,
        isRookie: true,
        printRun: 25,
        teamNames: ["Baltimore Orioles"],
        sport: "Baseball",
      },
      "2024 Topps Museum Collection Primary Pieces Quad Patch Relics Gold Holliday /25",
      79,
    );
  });
});

/**
 * Pads the set name so the FULL (uncut) title is exactly `fullLength`. The
 * base must fit uncut with a one-letter set name.
 */
function atFullLength(
  inputs: Omit<ListingCardInputs, "setName"> & { setTail?: string },
  fullLength: number,
): ListingCardInputs {
  const { setTail, ...rest } = inputs;
  const build = (pad: string) => ({
    ...rest,
    setName: [pad, setTail].filter(Boolean).join(" "),
  });
  const base = assessListingTitle(build("S")).title;
  if (base.length > 80) throw new Error(`base too long: ${base}`);
  return build("S".padEnd(1 + fullLength - base.length, "x"));
}

const ichiro = { year: "2001", cardNumber: "7", playerNames: ["Ichiro"] };

/**
 * NEO-609 (Jason, 2026-11-18) — the cut rows, one focused test each, numbered
 * by NEO-1099's whole steps 1-26 (`generateListing.steps.test.ts` has one test
 * per step with the full titles). Each card carries the token of the step
 * under test AND of a later step, and its full title is over the cap by
 * exactly the room the step under test frees. So the step fires, the later
 * one stays, and nothing earlier is needed. Tidy Up: steps 15, 16, 18 and
 * 21-26. Where a new order or the trims moved a case, the test says so.
 */
describe("NEO-609 cut rows, as NEO-711 steps", () => {
  const NY = { location: "New York", name: "Yankees" };
  const room = (...words: string[]) => words.reduce((sum, w) => sum + w.length + 1, 0);
  const cut = (inputs: Parameters<typeof atFullLength>[0], tokens: number) =>
    assessListingTitle(atFullLength(inputs, 80 + tokens));
  const noNumber = { ...ichiro, cardNumber: "" };

  test("step 2: Base goes, before a repeated AUTO", () => {
    const a = cut(
      {
        ...ichiro,
        titleLevels: [{ name: "Base", base: true }],
        setTail: "Autographs",
        autographed: "On Card",
        // NEO-904: the current build never adds an AUTO the title already says; these
        // cards are built as the build before it (`preNeo864`), whose repeat step 4 cut.
        preNeo864: true,
      },
      room("Base"),
    );
    expect(a.title).not.toMatch(/\bBase\b/);
    expect(a.title).toMatch(/Autographs Ichiro #7 AUTO$/);
    expect(a.title.length).toBe(80);
    // Base is a quiet cut: not a loss, not Tidy Up.
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
  });

  test("step 2: a type named Base goes too, before the next level's type name", () => {
    const a = cut(
      {
        ...ichiro,
        titleLevels: [{ name: "Gold", typeName: "Base" }],
        parallelName: undefined,
      },
      room("Base"),
    );
    expect(a.title).not.toMatch(/\bBase\b/);
    expect(a.title).toMatch(/ Gold Ichiro #7$/);
  });

  test("before NEO-1099, step 4: AUTO goes when the title says Autographs, before a repeated RC", () => {
    const a = cut(
      // NEO-904: built as the build before it (`preNeo864Inputs`, which is also
      // before NEO-1099); the current build never adds an AUTO the title says.
      { ...ichiro, setTail: "Autographs Rookies", autographed: "On Card", isRookie: true, preNeo864: true, preNeo1099: true },
      room("AUTO"),
    );
    expect(a.title).not.toMatch(/\bAUTO\b/);
    expect(a.title).toMatch(/Ichiro #7 RC$/);
    expect(a.tidyUp).toBe(false);
  });

  test("step 5: RC goes when the title says Rookies, before a repeated RELIC", () => {
    const a = cut(
      { ...ichiro, setTail: "Rookies Relic", isRookie: true, isRelic: true },
      room("RC"),
    );
    expect(a.title).not.toMatch(/\bRC\b/);
    expect(a.title).toMatch(/Ichiro #7 RELIC$/);
    expect(a.tidyUp).toBe(false);
  });

  test("step 6: RELIC goes when the title says Relic, before the top level's type name", () => {
    const a = cut(
      {
        ...ichiro,
        setTail: "Relic",
        isRelic: true,
        titleLevels: [{ name: "Gold Rush", typeName: "Inserts" }],
      },
      room("RELIC"),
    );
    expect(a.title).not.toMatch(/\bRELIC\b/);
    expect(a.title).toMatch(/Gold Rush Insert Ichiro #7$/);
    expect(a.tidyUp).toBe(false);
  });

  test("step 7: the top level's type name goes, the next level's stays", () => {
    const a = cut(
      {
        ...ichiro,
        titleLevels: [
          { name: "Gold Rush", typeName: "Inserts" },
          { name: "Silver", typeName: "Parallels" },
        ],
      },
      room("Insert"),
    );
    expect(a.title).toMatch(/Gold Rush Silver Parallel Ichiro #7$/);
    expect(a.dropped).toEqual([]);
  });

  test("step 8: the next type names go, top level first, before a cameo", () => {
    const levels = [
      { name: "Gold Rush", typeName: "Inserts" },
      { name: "Silver", typeName: "Parallels" },
      { name: "Wave", typeName: "Proofs" },
    ];
    const one = cut({ ...ichiro, titleLevels: levels, cameoNames: ["Ken Griffey Jr."] }, room("Insert", "Parallel"));
    expect(one.title).toMatch(/Gold Rush Silver Wave Proof Ichiro & Ken Griffey Jr\. #7$/);
    const all = cut(
      { ...ichiro, titleLevels: levels, cameoNames: ["Ken Griffey Jr."] },
      room("Insert", "Parallel", "Proof"),
    );
    // NEO-711 (2026-12-01): "Jr" is step 13 now, not a trim, so the trims
    // ("#", the period, " & ") free only 4 of the last 6 and "Proof" goes at
    // step 8, before step 13 is reached. (With "Jr" a trim this read "...
    // Proof Ichiro Ken Griffey 7".)
    expect(all.title).toMatch(/Gold Rush Silver Wave Ichiro & Ken Griffey Jr\. #7$/);
    expect(all.dropped).toEqual([]);
  });

  // NEO-711: the cameos come after the sport. Step 15 since NEO-1099.
  test("step 15: the sport goes before the cameos, and the trims then keep both", () => {
    const a = cut(
      { ...ichiro, cameoNames: ["Ken Griffey Jr.", "Zed Smith"], sport: "Baseball" },
      3 + "Zed Smith".length,
    );
    // NEO-711: cameos moved below the sport (15 vs 9). The sport goes, then
    // the trims fit. It was "... Ichiro & Ken Griffey Jr. #7 Baseball" with
    // "Zed Smith" left out. NEO-713: three over, two instances do it: the "#"
    // and the first join as " " (saves 2); the period stays.
    expect(a.title).toMatch(/Ichiro Ken Griffey Jr\. & Zed Smith 7$/);
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
    expect(a.coreFits).toBe(true);
  });

  test("step 9: the sport goes, the second Rookie stays", () => {
    const a = cut({ ...ichiro, isRookie: true, sport: "Baseball" }, room("Baseball"));
    expect(a.title).toMatch(/Ichiro #7 RC Rookie$/);
    expect(a.dropped).toEqual([]);
  });

  test("step 10: the second Rookie goes, before a team gives up its city", () => {
    const a = cut(
      { ...ichiro, isRookie: true, teamNames: ["New York Yankees"], teamSplits: [NY] },
      room("Rookie"),
    );
    expect(a.title).toMatch(/Ichiro #7 RC New York Yankees$/);
    expect(a.dropped).toEqual([]);
  });

  test("step 12: a team gives up its city before Rookie becomes RC in a level's name", () => {
    const a = cut(
      {
        ...ichiro,
        titleLevels: [{ name: "Rookie Debut" }],
        teamNames: ["New York Yankees"],
        teamSplits: [NY],
      },
      "Rookie".length - "RC".length,
    );
    expect(a.title).toMatch(/ Rookie Debut Ichiro #7 Yankees$/);
    expect(a.dropped).toEqual([]);
  });

  test("step 17: Rookie becomes RC in a level's name once the whole team has gone, before the number", () => {
    const a = cut(
      {
        ...ichiro,
        titleLevels: [{ name: "Rookie Debut" }],
        teamNames: ["New York Yankees"],
        teamSplits: [NY],
      },
      room("New", "York", "Yankees") + "Rookie".length - "RC".length,
    );
    expect(a.title).toMatch(/ RC Debut Ichiro #7$/);
    expect(a.title.length).toBe(80);
    // An abbreviation is not a loss: only the team is left out.
    expect(a.dropped).toEqual(["New York Yankees"]);
    expect(a.tidyUpSteps).toEqual([16]);
  });

  test("step 12: a team gives up its city, last team first, and that alone is not Tidy Up", () => {
    const a = cut(
      {
        ...ichiro,
        teamNames: ["Boston Red Sox", "New York Yankees"],
        teamSplits: [{ location: "Boston", name: "Red Sox" }, NY],
      },
      room("New", "York"),
    );
    expect(a.title).toMatch(/#7 Boston Red Sox Yankees$/);
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
    expect(a.coreFits).toBe(true);
  });

  test("step 16: a whole team goes once its city is out, and that is Tidy Up", () => {
    const a = cut(
      { ...ichiro, teamNames: ["New York Yankees"], teamSplits: [NY] },
      room("New", "York", "Yankees"),
    );
    expect(a.title).toMatch(/Ichiro #7$/);
    expect(a.dropped).toEqual(["New York Yankees"]);
    expect(a.tidyUp).toBe(true);
    expect(a.coreFits).toBe(false);
  });

  test("step 16: teams go last first, nicknames included, before the card number", () => {
    const a = cut(
      { ...ichiro, teamNames: ["Seattle Mariners", "Orix BlueWave"] },
      room("Orix", "BlueWave"),
    );
    expect(a.title).toMatch(/#7 Seattle Mariners$/);
    expect(a.dropped).toEqual(["Orix BlueWave"]);
    expect(a.tidyUp).toBe(true);
  });

  test("step 18: the card number goes before a first name, and is Tidy Up", () => {
    const a = cut({ ...ichiro, playerNames: ["Ichiro Suzuki"], cardNumber: "123" }, room("#123"));
    expect(a.title).toMatch(/ Ichiro Suzuki$/);
    expect(a.dropped).toEqual(["#123"]);
    expect(a.tidyUp).toBe(true);
  });

  test("step 22: RELIC goes when the title says Memorabilia, before AUTO", () => {
    const a = cut(
      { ...noNumber, setTail: "Memorabilia", isRelic: true, autographed: "On Card" },
      room("RELIC"),
    );
    expect(a.title).not.toMatch(/\bRELIC\b/);
    expect(a.title).toMatch(/Ichiro AUTO$/);
    expect(a.tidyUp).toBe(true);
  });

  test("step 23: a first name goes before AUTO, even when the title says Signatures (NEO-1025)", () => {
    const card = {
      ...noNumber,
      playerNames: ["Ichiro Suzuki"],
      setTail: "Signatures",
      autographed: "On Card",
    };
    const a = cut(card, room("AUTO"));
    expect(a.title).toMatch(/Signatures Suzuki AUTO$/);
    expect(a.dropped).toEqual(["Ichiro"]);
    expect(a.tidyUp).toBe(true);
    // Before NEO-1099 AUTO went ahead of the first name.
    const before = assessListingTitle(preNeo1099Inputs(atFullLength(card, 80 + room("AUTO"))));
    expect(before.title).toMatch(/Signatures Ichiro Suzuki$/);
    expect(before.dropped).toEqual(["AUTO"]);
  });

  test("step 19: SP goes before RELIC (step 24), and never Tidy Up", () => {
    const a = cut({ ...noNumber, shortPrint: "SSP", isRelic: true }, room("SSP"));
    // NEO-746 (Jason, 2026-12-06): SP/SSP moved ahead of RELIC (step 19 now).
    // It was "... Ichiro SSP" with "RELIC" left out, and Tidy Up.
    expect(a.title).toMatch(/Ichiro RELIC$/);
    expect(a.dropped).toEqual(["SSP"]);
    expect(a.tidyUp).toBe(false);
  });

  test("step 14: Case Hit goes before SP (step 19), and never Tidy Up", () => {
    const a = cut({ ...noNumber, isCaseHit: true, shortPrint: "SP" }, room("Case", "Hit"));
    expect(a.title).toMatch(/Ichiro SP$/);
    expect(a.dropped).toEqual(["Case Hit"]);
    expect(a.tidyUp).toBe(false);
  });

  test("step 23: a first name goes before RELIC (step 24)", () => {
    const a = cut({ ...noNumber, playerNames: ["Ichiro Suzuki"], isRelic: true }, room("RELIC"));
    // NEO-711: first names (23) come before RELIC (24). It was "... Ichiro
    // Suzuki" with "RELIC" left out.
    expect(a.title).toMatch(/ Suzuki RELIC$/);
    expect(a.dropped).toEqual(["Ichiro"]);
  });

  test("step 23: first names go last player first, one per cut", () => {
    const a = cut(
      { ...noNumber, playerNames: ["Ichiro Suzuki", "Ken Griffey Jr."], printRun: 10 },
      room("Ken"),
    );
    // NEO-711: 4 over is what step 13 frees here (" Jr."; the trims, the
    // period and " & ", free 3), so no first name goes. It was "... Ichiro
    // Suzuki & Griffey Jr. /10" with "Ken" left out, and then (with "Jr" a
    // trim) "... Ichiro Suzuki Ken Griffey /10".
    expect(a.title).toMatch(/ Ichiro Suzuki & Ken Griffey \/10$/);
    expect(a.firstNameLost).toBe(false);
    expect(a.dropped).toEqual([]);
    const both = cut(
      { ...noNumber, playerNames: ["Ichiro Suzuki", "Ken Griffey Jr."], printRun: 10 },
      // NEO-711: plus the room of " Jr.", which step 13 frees first.
      room("Ken", "Ichiro", "Jr."),
    );
    expect(both.title).toMatch(/ Suzuki & Griffey \/10$/);
    expect(both.dropped).toEqual(["Ken", "Ichiro"]);
  });

  test("step 20: RC goes (after its second Rookie) before AUTO, and never Tidy Up", () => {
    const a = cut(
      { ...noNumber, isRookie: true, autographed: "On Card" },
      room("Rookie", "RC"),
    );
    expect(a.title).toMatch(/Ichiro AUTO$/);
    expect(a.dropped).toEqual(["RC"]);
    expect(a.tidyUp).toBe(false);
  });

  test("step 26: AUTO is the last cut; /N is never cut", () => {
    const a = cut({ ...noNumber, autographed: "On Card", printRun: 99 }, room("AUTO"));
    expect(a.title).toMatch(/ Ichiro \/99$/);
    expect(a.dropped).toEqual(["AUTO"]);
    expect(a.tidyUp).toBe(true);
  });

  test("never cut, however far over: year, set, level names, /N, surname; the variation comes down to VAR and stays", () => {
    const a = assessListingTitle({
      year: "2026",
      manufacturer: "Leaf",
      setName: "Vivid",
      titleLevels: [{ name: "Animated Autographs Pre-Production Proofs Lazer Red", typeName: "Proof" }],
      cardNumber: "NNO",
      playerNames: ["Cole Carlon"],
      // NEO-711: with /1 the title reaches 81 after RC (step 20), and trim 5
      // ("Autographs" -> "Autograph") tried before step 26 then fits it. /10
      // keeps it over, which is what this case is about.
      printRun: 10,
      cardVariation: "Wearing an extraordinarily long throwback uniform",
      isRookie: true,
      autographed: "On Card",
      isRelic: true,
      shortPrint: "SSP",
      cameoNames: ["Ken Griffey Jr."],
      teamNames: ["Arizona State Sun Devils baseball"],
      sport: "Baseball",
    });
    expect(a.fits).toBe(false);
    for (const kept of [
      "2026 Leaf Vivid",
      "Animated Autographs Pre-Production Proofs Lazer Red",
      "Carlon",
      "/10",
      // NEO-693: the name goes (step 25), the word VAR never does.
      "VAR",
    ]) {
      expect(a.title).toContain(kept);
    }
    expect(a.title).not.toContain("Wearing");
  });
});

describe("NEO-609 the Tidy Up line", () => {
  const NY = { location: "New York", name: "Yankees" };
  const ichiro = { year: "2001", cardNumber: "7", playerNames: ["Ichiro"] };
  const fit = (inputs: Parameters<typeof atFullLength>[0], over: number) =>
    assessListingTitle(atFullLength(inputs, 80 + over));

  test("cutting only a team's city (step 12) is not Tidy Up", () => {
    const a = fit({ ...ichiro, teamNames: ["New York Yankees"], teamSplits: [NY] }, 9);
    expect(a.title).toMatch(/#7 Yankees$/);
    expect(a.tidyUp).toBe(false);
    expect(a.coreFits).toBe(true);
  });

  test("one more character over: the city cut lands on 81 and the '#' alone (trim 1) goes, not the team", () => {
    const a = fit({ ...ichiro, teamNames: ["New York Yankees"], teamSplits: [NY] }, 10);
    expect(a.title).toMatch(/Ichiro 7 Yankees$/);
    expect(a.title.length).toBe(80);
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
  });

  test("a character beyond that the whole team goes (step 16): Tidy Up", () => {
    const a = fit({ ...ichiro, teamNames: ["New York Yankees"], teamSplits: [NY] }, 11);
    expect(a.title).toMatch(/Ichiro #7$/);
    expect(a.tidyUp).toBe(true);
    expect(a.coreFits).toBe(false);
  });

  test("a '#' dropped on its own (trim 1) at exactly 81 is not Tidy Up", () => {
    const a = fit(ichiro, 1);
    expect(a.title).toMatch(/Ichiro 7$/);
    expect(a.title.length).toBe(80);
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
    expect(a.coreFits).toBe(true);
  });

  test("at 82 the whole number goes: Tidy Up", () => {
    const a = fit(ichiro, 2);
    expect(a.title).toMatch(/Ichiro$/);
    expect(a.dropped).toEqual(["#7"]);
    expect(a.tidyUp).toBe(true);
  });

  test("a cut that the refill undoes is not Tidy Up", () => {
    // The number is cut for room and comes back bare once a first name frees
    // more: only what is STILL out after the refill counts.
    const a = fit({ ...ichiro, cardNumber: "12345", playerNames: ["Alexander Ichiro"] }, 11);
    expect(a.title).toMatch(/ Ichiro 12345$/);
    expect(a.tidyUp).toBe(true); // the first name is the Tidy Up cut that stays
    expect(a.dropped).toEqual(["Alexander"]);
  });

  test("at 81 the '#' (trim 1) goes before any quiet cut, even with a Tidy Up cut waiting", () => {
    // 81 in full with a sport and a team on. NEO-711: the "#" is tried before
    // step 1, so it alone goes and the sport stays. It was the sport cut (old
    // row 8), "#7 Seattle Mariners".
    const a = fit(
      { ...ichiro, sport: "Baseball", teamNames: ["Seattle Mariners"] },
      "Baseball".length + 1 - 8,
    );
    expect(a.title).toMatch(/ Ichiro 7 Seattle Mariners Baseball$/);
    expect(a.tidyUp).toBe(false);
  });
});

describe("NEO-535 the refill and the stop", () => {
  test("the number comes back without its '#' when that is the only way it fits", () => {
    const a = assessListingTitle(
      atFullLength({ ...ichiro, cardNumber: "12345", playerNames: ["Alexander Ichiro"] }, 91),
    );
    expect(a.title).toMatch(/ Ichiro 12345$/);
    expect(a.title.length).toBe(80);
    expect(a.dropped).toEqual(["Alexander"]);
  });

  test("a repeat stays out while a real token is still out", () => {
    const a = assessListingTitle(
      atFullLength(
        {
          ...ichiro,
          setTail: "Autographs",
          autographed: "On Card",
          teamNames: ["Long Team Name Here"],
          // NEO-904: built as the build before it (`preNeo864`), which cut a repeated AUTO.
          preNeo864: true,
          preNeo1099: true,
        },
        90,
      ),
    );
    expect(a.title).toMatch(/Autographs Ichiro #7$/);
    expect(a.title.length).toBe(65);
  });

  test("a repeat comes back once no real token is out", () => {
    const a = assessListingTitle(
      atFullLength(
        // NEO-904: built as the build before it (`preNeo864`), which cut a repeated AUTO.
        { ...ichiro, setTail: "Autographs", autographed: "On Card", sport: "Baseball", preNeo864: true, preNeo1099: true },
        87,
      ),
    );
    expect(a.title).toMatch(/Autographs Ichiro #7 AUTO$/);
    expect(a.title.length).toBe(78);
  });

  test("the stop never cuts a description word, a surname or /N", () => {
    const a = assessListingTitle({
      year: "2024",
      manufacturer: "Panini",
      setName: "Panini National Treasures Collegiate",
      insertName: "Signature Dual Material Laundry Tag Booklet",
      cardNumber: "SDM-1",
      playerNames: ["Caleb Williams"],
      printRun: 1,
      sport: "Football",
    });
    expect(a.fits).toBe(false);
    expect(a.title).toBe(
      "2024 Panini National Treasures Collegiate Signature Dual Material Laundry Tag Booklet Williams /1",
    );
  });
});

describe("NEO-535 first names", () => {
  test.each([
    ["Aiva Arquette", "Arquette"],
    ["Vladimir Guerrero Jr.", "Guerrero Jr."],
    ["Elly De La Cruz", "De La Cruz"],
    ["J.D. Martinez", "Martinez"],
    ["Cal Ripken III", "Ripken III"],
    ["Ichiro", undefined],
    ["Griffey Jr.", undefined],
  ])("%s → %s", (name, short) => {
    expect(withoutFirstName(name)).toBe(short);
  });
});

describe("NEO-535 the box (Set name in titles)", () => {
  const rosario = { ...leafMetal, cardNumber: "91A-AR1", playerNames: ["Alejandro Rosario"] };

  test("never on a title that fits with nothing Tidy Up cut", () => {
    const fits = {
      ...leafMetal,
      setName: "Metal",
      insertName: undefined,
      parallelName: undefined,
      cardNumber: "7",
      playerNames: ["Aiva Arquette"],
    };
    const without = assessListingTitle(fits);
    expect(without.tidyUp).toBe(false);
    const a = assessListingTitle({ ...fits, setShortName: "Leaf Metal" });
    expect(a.shortNameUsed).toBeUndefined();
    expect(a.title).toBe(without.title);
    expect(a.coreFits).toBe(true);
  });

  // NEO-637 — a title that shows the "Left out to fit" line takes the box
  // whatever the boxed version comes to (NEO-618 kept the builder's title when
  // the boxed one did not fit).
  test("(b) a title that left something out takes the box even when the box version does not fit", () => {
    const builder = assessListingTitle(rosario);
    expect(builder.dropped.length).toBeGreaterThan(0);
    const a = assessListingTitle({
      ...rosario,
      setShortName: "2026 Leaf Metal 1991 Gold Prospects Autographs Prismatic Silver Edition",
    });
    expect(a.shortNameUsed).toBe(true);
    expect(a.title).toBe(
      "2026 Leaf Metal 1991 Gold Prospects Autographs Prismatic Silver Edition Rosario /5",
    );
    expect(a.fits).toBe(false);
  });

  // NEO-618 — the Tidy Up cuts other than a first name (a whole team, the
  // number, SP, RELIC, RC, AUTO) earn the box the same way.
  describe("NEO-618 the box applies to any title that needs Tidy Up", () => {
    const chromamax = {
      cardNumber: "CM-CD",
      year: "2026",
      manufacturer: "Pulse",
      setName: "Aura",
      sport: "Baseball",
      playerNames: ["Chase Dollander"],
      teamNames: ["Colorado Rockies"],
      insertName: "Chromamax",
      parallelName: "Special Purple Light Blue",
      parallelIsRole: true,
    } satisfies Partial<ListingCardInputs>;

    test("the fixture fits but its team is out: that alone is Tidy Up", () => {
      const a = assessListingTitle(chromamax);
      // NEO-713: the refill re-picks the fewest trims, so "Insert" is back and the "#" is the trim.
      expect(a.title).toBe("2026 Pulse Aura Chromamax Insert Special Purple Light Blue Chase Dollander CM-CD");
      expect(a.fits).toBe(true);
      expect(a.firstNameLost).toBe(false);
      expect(a.dropped).toEqual(["Colorado Rockies"]);
      expect(a.tidyUp).toBe(true);
    });

    test("a team-only Tidy Up uses the box when the box version fits", () => {
      const a = assessListingTitle({
        ...chromamax,
        setShortName: "2026 Pulse Aura Chromamax Special Light Blue",
      });
      expect(a.shortNameUsed).toBe(true);
      expect(a.title).toBe("2026 Pulse Aura Chromamax Special Light Blue Chase Dollander #CM-CD Baseball");
      // The box is longer than the team has room for: still a Tidy Up card.
      expect(a.dropped).toEqual(["Colorado Rockies"]);
      expect(a.tidyUp).toBe(true);
      expect(a.coreFits).toBe(false);
    });

    test("a shorter box brings the team back, and the card is no longer Tidy Up", () => {
      const a = assessListingTitle({ ...chromamax, setShortName: "2026 Aura Chromamax Light Blue" });
      expect(a.shortNameUsed).toBe(true);
      expect(a.title).toBe(
        "2026 Aura Chromamax Light Blue Chase Dollander #CM-CD Colorado Rockies Baseball",
      );
      expect(a.dropped).toEqual([]);
      expect(a.tidyUp).toBe(false);
      // Built from the box, so it is still born flagged for the Card titles step.
      expect(a.coreFits).toBe(false);
    });

    test("a builder title that left the team out takes the box even when the box version does not fit (NEO-637)", () => {
      const long = "2026 Pulse Aura Chromamax Special Purple Light Blue Extra Words Past The Cap Edition";
      expect(long.length).toBeGreaterThan(80);
      const a = assessListingTitle({ ...chromamax, setShortName: long });
      expect(a.shortNameUsed).toBe(true);
      expect(a.title.startsWith(`${long} `)).toBe(true);
      expect(a.fits).toBe(false);
    });

    test("a missing number is Tidy Up too", () => {
      const noBox = assessListingTitle({ ...rosario, setShortName: undefined });
      expect(noBox.dropped).toContain("#91A-AR1");
      const a = assessListingTitle({ ...rosario, setShortName: "Leaf Metal Prismatic" });
      expect(a.shortNameUsed).toBe(true);
      expect(a.dropped).toEqual([]);
    });
  });

  test("(a) an over-cap title is rebuilt from the box", () => {
    const a = assessListingTitle({
      ...ohtaniTrout,
      insertName: "Update All-Star Game Dual Autographs",
      setShortName: "2024 Topps Chrome ASG Dual Auto Gold Refractor",
    });
    expect(a.shortNameUsed).toBe(true);
    expect(a.fits).toBe(true);
    expect(a.title).toBe(
      "2024 Topps Chrome ASG Dual Auto Gold Refractor Shohei Ohtani & Mike Trout /50",
    );
    expect(a.coreFits).toBe(false);
  });

  test("(a) a box that is over too: STOP on the box version", () => {
    const a = assessListingTitle({
      ...ohtaniTrout,
      insertName: "Update All-Star Game Dual Autographs",
      setShortName: "2024 Topps Chrome Update All-Star Game Dual Autographs Gold Refractor Edition",
    });
    expect(a.fits).toBe(false);
    expect(a.shortNameUsed).toBe(true);
    expect(a.title).toBe(
      "2024 Topps Chrome Update All-Star Game Dual Autographs Gold Refractor Edition Ohtani & Trout /50",
    );
  });

  test("the box is used verbatim: no Insert/Parallel labels, nothing prepended", () => {
    const a = assessListingTitle({ ...rosario, setShortName: "Leaf Metal Prismatic" });
    expect(a.shortNameUsed).toBe(true);
    // No year added, no labels; AUTO is no longer a repeat (the box says no autograph).
    expect(a.title).toBe("Leaf Metal Prismatic Alejandro Rosario #91A-AR1 AUTO /5 Baseball");
  });
});

describe("NEO-535 leftOutOfTitle reads any text", () => {
  const inputs: ListingCardInputs = {
    ...leafMetal,
    cardNumber: "91A-AA1",
    playerNames: ["Aiva Arquette"],
    isRookie: true,
    teamNames: ["Seattle Mariners"],
  };

  test("the number with or without '#' is present; without it, it is listed with '#'", () => {
    const base = "2026 Leaf Metal 1991 Gold Prospects Autographs Prismatic Silver Aiva Arquette /5 RC";
    expect(leftOutOfTitle(inputs, `${base} 91A-AA1`)).toEqual(["Seattle Mariners"]);
    expect(leftOutOfTitle(inputs, `${base} #91A-AA1`)).toEqual(["Seattle Mariners"]);
    expect(leftOutOfTitle(inputs, base)).toEqual(["Seattle Mariners", "#91A-AA1"]);
  });

  test("a surname alone reports the first name; a missing player reports the whole name", () => {
    expect(leftOutOfTitle(inputs, "2026 Leaf Metal 1991 Gold Prospects Autographs Prismatic Silver Arquette #91A-AA1 /5 RC Seattle Mariners")).toEqual(["Aiva"]);
    expect(leftOutOfTitle(inputs, "2026 Leaf Metal 1991 Gold Prospects Autographs Prismatic Silver #91A-AA1 /5 RC Seattle Mariners")).toEqual(["Aiva Arquette"]);
  });

  test("description words the operator removed are listed; the box text in the field stands in for them", () => {
    expect(
      leftOutOfTitle(inputs, "2026 Leaf Metal Prismatic Aiva Arquette #91A-AA1 /5 RC Seattle Mariners"),
    ).toEqual(["1991 Gold Prospects Autographs", "Silver", "AUTO"]);
    // The box text stands in for the description; AUTO is still owed, because
    // the text no longer says autograph anywhere.
    expect(
      leftOutOfTitle(
        { ...inputs, setShortName: "2026 Leaf Metal Prismatic" },
        "2026 Leaf Metal Prismatic Aiva Arquette #91A-AA1 /5 RC Seattle Mariners",
      ),
    ).toEqual(["AUTO"]);
  });

  test("attributes: RC, AUTO and /N are listed unless the text says them; repeats never", () => {
    const text = "2026 Leaf Metal 1991 Gold Prospects Prismatic Silver Aiva Arquette #91A-AA1 Seattle Mariners";
    // "Autographs" is gone from the description: listed, and AUTO is then not a repeat.
    expect(leftOutOfTitle(inputs, text)).toEqual(["Autographs", "RC", "AUTO", "/5"]);
    expect(leftOutOfTitle(inputs, `${text} Rookie Autographs /5`)).toEqual([]);
  });

  test("labels, the sport and the second Rookie are never listed", () => {
    const score: ListingCardInputs = {
      year: "1996",
      manufacturer: "Score",
      setName: "Score",
      insertName: "Dugout Collection",
      parallelName: "Gold",
      parallelIsRole: true,
      cardNumber: "2",
      playerNames: ["Ken Griffey Jr."],
      isRookie: true,
      sport: "Baseball",
    };
    expect(leftOutOfTitle(score, "1996 Score Dugout Collection Gold Ken Griffey Jr. #2 RC")).toEqual([]);
  });
});

describe("NEO-535 the builder's description and the prefill", () => {
  test("year and maker words come out of the insert's and parallel's names", () => {
    expect(
      titleDescription({ ...leafMetal, cardNumber: "1", parallelName: "2026 Leaf Prismatic Silver" }),
    ).toBe("2026 Leaf Metal 1991 Gold Prospects Autographs Prismatic Silver");
  });

  test("an insert named after its set still collapses into it", () => {
    expect(
      titleDescription({
        cardNumber: "1",
        year: "2024",
        manufacturer: "Topps",
        setName: "Topps Chrome",
        insertName: "Topps Chrome Refractor",
      }),
    ).toBe("2024 Topps Chrome Refractor");
  });

  test("setDescriptionForTitles: the leaf's description, never the stored box", () => {
    expect(
      setDescriptionForTitles({
        sportValue: "Baseball",
        setNameValue: "Leaf Metal",
        inheritedFeatures: { season: "2026", manufacturer: "Leaf" },
        insertNameValue: "1991 Gold Leaf Prospects Autographs",
        insertIsRole: true,
        parallelLeafValue: "Prismatic Silver",
        listingShortName: "Leaf 1991",
      }),
    ).toBe("2026 Leaf Metal 1991 Gold Prospects Autographs Prismatic Silver");
  });
});

describe("NEO-535 a stored box covers its row and everything above it", () => {
  const variantType = (title: string): TitleChainRow => ({ level: "variantType", value: title });
  const setRow = (short?: string): TitleChainRow => ({
    level: "setName",
    value: "Leaf Metal",
    ...(short ? { metadata: { listingShortName: short } } : {}),
  });
  const insertRow = (short?: string): TitleChainRow => ({
    level: "insert",
    value: "1991 Gold Leaf Prospects Autographs",
    ...(short ? { metadata: { listingShortName: short } } : {}),
  });
  const parallelLeaf = (short?: string): TitleChainRow => ({
    level: "parallel",
    value: "Prismatic Silver",
    ...(short ? { metadata: { listingShortName: short } } : {}),
  });

  test("on the leaf: used as typed", () => {
    expect(
      titleChainFacts([parallelLeaf("Leaf Metal Gold Prismatic"), insertRow(), variantType("Insert"), setRow()])
        .listingShortName,
    ).toBe("Leaf Metal Gold Prismatic");
  });

  test("on the insert row above a parallel leaf: the parallel's name is added", () => {
    expect(
      titleChainFacts([parallelLeaf(), insertRow("Leaf Metal Gold Prospects"), variantType("Insert"), setRow()])
        .listingShortName,
    ).toBe("Leaf Metal Gold Prospects Prismatic Silver");
  });

  test("on the set row: the insert's and the parallel's names are added", () => {
    expect(
      titleChainFacts([parallelLeaf(), insertRow(), variantType("Insert"), setRow("2026 Leaf Metal")])
        .listingShortName,
    ).toBe("2026 Leaf Metal 1991 Gold Leaf Prospects Autographs Prismatic Silver");
  });

  test("a name the box already says is not added twice", () => {
    expect(
      titleChainFacts([parallelLeaf(), insertRow(), variantType("Insert"), setRow("Leaf Prismatic Silver")])
        .listingShortName,
    ).toBe("Leaf Prismatic Silver 1991 Gold Leaf Prospects Autographs");
  });
});

describe("NEO-535 the description carries every fact", () => {
  const inputs: ListingCardInputs = {
    year: "2026",
    manufacturer: "Leaf",
    setName: "Leaf Metal",
    insertName: "1991 Gold Leaf Prospects Autographs",
    parallelName: "Prismatic Silver",
    parallelIsRole: true,
    cardNumber: "91A-AA1",
    playerNames: ["Dwight Gooden", "Aiva Arquette"],
    autographed: "On Card",
    isRelic: true,
    isRookie: true,
    shortPrint: "SSP",
    printRun: 5,
    cardVariation: "Image Variation",
    teamNames: ["New York Mets", "Seattle Mariners"],
    sport: "Baseball",
  };

  test("long and short forms, full names in reading order, the number with its '#'", () => {
    const d = generateListingDescription(inputs);
    for (const fact of [
      "2026",
      "Leaf Metal",
      "1991 Gold Leaf Prospects Autographs",
      "Prismatic Silver",
      "Dwight Gooden",
      "Aiva Arquette",
      "#91A-AA1",
      "/5",
      "Serial numbered to 5",
      "AUTO",
      "Autographed",
      "RELIC",
      "relic",
      "RC",
      "Rookie Card",
      "SSP",
      "Super Short Print",
      "Image Variation",
      "New York Mets",
      "Seattle Mariners",
      "Baseball",
    ]) {
      expect(d).toContain(fact);
    }
    expect(d).not.toContain("Gooden, Dwight");
  });

  test("deterministic: the same inputs give the same text", () => {
    expect(generateListingDescription(inputs)).toBe(generateListingDescription({ ...inputs }));
  });
});

describe("NEO-535 checkTitleAnswer", () => {
  test("a kept title may be over the cap (the step showed it); the operator's own may not", () => {
    const over = "x".repeat(88);
    expect(checkTitleAnswer({ listingTitleKept: over }, "Card #1")).toEqual({ listingTitleKept: over });
    expect(() => checkTitleAnswer({ listingTitle: over }, "Card #1")).toThrow(/limit is 80/);
  });
});

describe("NEO-535 a token the title already said comes back when what said it is cut", () => {
  test("a team said by the variation comes back once the variation is cut to \"Variation\" (NEO-693, step 21)", () => {
    const a = assessListingTitle({
      cardNumber: "T-12",
      year: "1999",
      manufacturer: "Topps",
      setName: "Topps Stadium Club Chrome",
      playerNames: ["Ken Griffey Jr."],
      cardVariation: "Seattle Mariners Turn Ahead The Clock Jersey Variation",
      teamNames: ["Seattle Mariners"],
      sport: "Baseball",
    });
    // The name goes to "Variation" (step 21: that cut alone brings the title
    // to the cap), the team it said is no longer said and returns, and the
    // number and first name come back with the room.
    expect(a.title).toBe("1999 Topps Stadium Club Chrome Ken Griffey Jr. #T-12 Variation Seattle Mariners");
    expect(a.fits).toBe(true);
    expect(a.tidyUp).toBe(true);
    expect(a.dropped).toEqual(["Seattle Mariners Turn Ahead The Clock Jersey Variation"]);
  });

  test("while the variation stays in, the team stays latent (said once, not twice)", () => {
    const a = assessListingTitle({
      cardNumber: "T-12",
      year: "1999",
      manufacturer: "Topps",
      setName: "Topps",
      playerNames: ["Ken Griffey Jr."],
      cardVariation: "Seattle Mariners Turn Ahead",
      teamNames: ["Seattle Mariners"],
      sport: "Baseball",
    });
    expect(a.title).toBe("1999 Topps Ken Griffey Jr. #T-12 Variation: Seattle Mariners Turn Ahead Baseball");
    expect(a.dropped).toEqual([]);
  });

  test("a sport said by a team returns once the team is cut", () => {
    const a = assessListingTitle(
      atFullLength(
        { ...ichiro, teamNames: ["Oregon Ducks Baseball Club Of Eugene"], sport: "Baseball" },
        95,
      ),
    );
    expect(a.title).toMatch(/ Ichiro #7 Baseball$/);
    expect(a.dropped).toEqual(["Oregon Ducks Baseball Club Of Eugene"]);
  });

  test("a latent team comes back once the team that said it is cut", () => {
    // "Mariners" is said by "Seattle Mariners", so it starts latent. The first
    // team is cut whole (step 16); the refill then offers the latent one back,
    // and its nickname alone fits where the full name did not.
    const a = assessListingTitle(
      atFullLength({ ...ichiro, teamNames: ["Seattle Mariners", "Mariners"] }, 88),
    );
    expect(a.title).toMatch(/ Ichiro #7 Mariners$/);
    expect(a.title.length).toBe(80);
    expect(a.tidyUp).toBe(true);
  });
});

describe("NEO-535 the same player named twice", () => {
  test("listed once in the title, the left-out list and the description", () => {
    const inputs: ListingCardInputs = {
      cardNumber: "19",
      setName: "Topps Chrome",
      playerNames: ["Mike Trout", " Mike  Trout ", "mike trout"],
      sport: "Baseball",
    };
    const a = assessListingTitle(inputs);
    expect(a.title).toBe("Topps Chrome Mike Trout #19 Baseball");
    expect(leftOutOfTitle(inputs, "Topps Chrome #19")).toEqual(["Mike Trout"]);
    expect(generateListingDescription(inputs)).toContain("card of Mike Trout, #19.");
  });

  test("a three-word name loses only its first word (the stored-card parity case)", () => {
    const a = assessListingTitle({
      cardNumber: "19",
      setName: "Topps Chrome",
      playerNames: [
        "Bartholomew Maximilian Fitzgerald-Worthington",
        "Bartholomew Maximilian Fitzgerald-Worthington",
      ],
      sport: "Baseball",
    });
    expect(a.title).toBe("Topps Chrome Bartholomew Maximilian Fitzgerald-Worthington #19 Baseball");
    expect(a.fits).toBe(true);
  });
});

describe("NEO-535 an insert's name enters the title on its ROLE, never on its name", () => {
  const set = "ttlw8-abcdefxxxxxxxxx"; // the E2E fixture's 21-character set name
  const card = {
    cardNumber: "91A-AA1234567",
    playerNames: ["George Brett"],
    year: "2024",
    manufacturer: "Topps",
    setName: set,
    sport: "Baseball",
  } satisfies ListingCardInputs;
  const setRow: TitleChainRow = { level: "setName", value: set };
  const row = (value: string): TitleChainRow => ({ level: "insert", value });
  const type = (title: string): TitleChainRow => ({ level: "variantType", value: title });

  test("a row named Base under an Insert type is an insert called Base: name and label", () => {
    const facts = titleChainFacts([row("Base"), type("Insert"), setRow]);
    expect(facts).toMatchObject({ insertNameValue: "Base", insertIsRole: true });
    const a = assessListingTitle({ ...card, insertName: facts.insertNameValue });
    // 81 in full. NEO-711: the "#" is trim 1, tried before step 7 ("Insert"),
    // so it alone goes and the label stays. It was "... Base George Brett
    // #91A-AA1234567 Baseball" (74), the label cut.
    expect(a.title).toBe(`2024 Topps ${set} Base Insert George Brett 91A-AA1234567 Baseball`);
    expect(a.title.length).toBe(80);
  });

  test("the same row under the Base type confers no insert role: no name, no label", () => {
    const facts = titleChainFacts([row("Base"), type("Base"), setRow]);
    expect(facts.insertNameValue).toBeUndefined();
    expect(facts.insertIsRole).toBeUndefined();
    expect(assessListingTitle({ ...card, insertName: facts.insertNameValue }).title).toBe(
      `2024 Topps ${set} George Brett #91A-AA1234567 Baseball`,
    );
  });
});

describe("NEO-535 + NEO-528 cameos in the cut loop", () => {
  const cameo = "Ken Griffey Jr.";

  test("(a) an over-cap builder title is rebuilt from the box, and the cameo is the first thing the box version drops", () => {
    const a = assessListingTitle({
      ...ohtaniTrout,
      insertName: "Update All-Star Game Dual Autographs",
      setShortName: "2024 Topps Chrome ASG Dual Auto Gold Refractor",
      cameoNames: [cameo],
    });
    expect(a.shortNameUsed).toBe(true);
    expect(a.title).toBe(
      "2024 Topps Chrome ASG Dual Auto Gold Refractor Shohei Ohtani & Mike Trout /50",
    );
    // The cameo is listed first; the box text carries no team or number.
    expect(a.dropped).toEqual([cameo, "Los Angeles Angels", "Los Angeles Dodgers", "#DA-OT"]);
    expect(a.firstNameLost).toBe(false);
  });

  test("(b) the builder title left the cameo out, so the box is used (NEO-637), and it loses the same names", () => {
    const a = assessListingTitle({
      ...leafMetal,
      cardNumber: "91A-AR1",
      playerNames: ["Alejandro Rosario"],
      cameoNames: [cameo],
      setShortName: "2026 Leaf Metal 1991 Gold Prospects Autographs Prismatic Silver Edition",
    });
    expect(a.shortNameUsed).toBe(true);
    expect(a.title).toBe(
      "2026 Leaf Metal 1991 Gold Prospects Autographs Prismatic Silver Edition Rosario /5",
    );
    expect(a.dropped).toEqual([cameo, "#91A-AR1", "Alejandro"]);
  });

  test("refill: the cameo is tried back before the sport, so a title with room for one gets the cameo", () => {
    const a = assessListingTitle(
      atFullLength(
        {
          year: "2001",
          cardNumber: "7",
          playerNames: ["Ichiro"],
          cameoNames: ["Al Bo"],
          teamNames: ["Los Angeles Dodgers"],
          sport: "Baseball",
        },
        105,
      ),
    );
    // NEO-711: the cameo (step 15) ranks below the sport (step 9), so
    // the refill offers it back first. It was the sport back and "Al Bo"
    // left out.
    expect(a.title).toMatch(/ Ichiro & Al Bo #7$/);
    expect(a.title).not.toContain("Baseball");
    expect(a.title).not.toContain("Dodgers");
    expect(a.title.length).toBeLessThanOrEqual(80);
    expect(a.dropped).toEqual(["Los Angeles Dodgers"]);
  });

  test("refill: a repeat stays out while a cameo is still out", () => {
    const a = assessListingTitle(
      atFullLength(
        {
          ...ichiro,
          setTail: "Autographs",
          autographed: "On Card",
          cameoNames: ["Zed Gggggggggggggg"],
        },
        90,
      ),
    );
    expect(a.title).not.toMatch(/\bAUTO\b/);
    expect(a.title).not.toContain("Zed");
    expect(a.title.length).toBeLessThanOrEqual(80);
    expect(a.dropped).toEqual(["Zed Gggggggggggggg"]);
  });

  test("a repeat goes before a cameo, which then stays in", () => {
    const a = assessListingTitle(
      atFullLength(
        {
          ...ichiro,
          setTail: "Autographs",
          autographed: "On Card",
          cameoNames: ["Zed Gg"],
          // NEO-904: built as the build before it (`preNeo864`), which cut a repeated AUTO.
          preNeo864: true,
          preNeo1099: true,
        },
        84,
      ),
    );
    // Only the repeat AUTO had to go; the cameo never left, so nothing is out.
    expect(a.title).toContain("Ichiro & Zed Gg #7");
    expect(a.dropped).toEqual([]);
  });

  test("several cameos and a first name: both cameos go (last first), then the number, then the first name", () => {
    const a = assessListingTitle(
      atFullLength(
        {
          year: "2001",
          cardNumber: "91A-AR1",
          playerNames: ["Alejandro Rosario"],
          cameoNames: [cameo, "Mike Trout"],
        },
        130,
      ),
    );
    expect(a.title).not.toContain("Griffey");
    expect(a.title).not.toContain("Trout");
    expect(a.title).not.toContain("91A-AR1");
    expect(a.title).toMatch(/ Rosario$/);
    expect(a.firstNameLost).toBe(true);
    expect(a.dropped).toEqual(["Mike Trout", cameo, "#91A-AR1", "Alejandro"]);
  });
});

describe("NEO-535 + NEO-528 leftOutOfTitle lists a dropped cameo", () => {
  const inputs: ListingCardInputs = {
    year: "2024",
    manufacturer: "Topps",
    setName: "Chrome",
    cardNumber: "17",
    playerNames: ["Shohei Ohtani"],
    teamNames: ["Los Angeles Dodgers"],
    cameoNames: ["Ken Griffey Jr.", "Mike Trout"],
  };
  const text = "2024 Topps Chrome Shohei Ohtani";

  test("each cameo the text lacks is listed, last first, before teams and the number", () => {
    expect(leftOutOfTitle(inputs, text)).toEqual([
      "Mike Trout",
      "Ken Griffey Jr.",
      "Los Angeles Dodgers",
      "#17",
    ]);
  });

  test("a cameo the text names is not listed", () => {
    expect(leftOutOfTitle(inputs, `${text} & Ken Griffey Jr. #17 Dodgers`)).toEqual(["Mike Trout"]);
  });

  test("a cameo equal to the card's own player is never listed, and a repeated cameo is listed once", () => {
    expect(
      leftOutOfTitle(
        { ...inputs, cameoNames: ["shohei ohtani", "Mike Trout", "mike trout"] },
        `${text} #17 Dodgers`,
      ),
    ).toEqual(["Mike Trout"]);
  });
});

/**
 * NEO-618 / NEO-637 — the box gate, branch by branch. The box (`setShortName`)
 * replaces the builder's description when the builder's title is over 80, or
 * leaves something out ("Left out to fit"), whatever the box version comes to.
 */
describe("NEO-618 the box gate", () => {
  const NY = { location: "New York", name: "Yankees" };
  const room = (...words: string[]) => words.reduce((sum, w) => sum + w.length + 1, 0);
  const at = (inputs: Parameters<typeof atFullLength>[0], tokens: number) =>
    atFullLength(inputs, 80 + tokens);
  const noNumber = { ...ichiro, cardNumber: "" };
  /** A word string of exactly `n` characters. */
  const boxOf = (n: number) => `Box ${"x".repeat(n - 4)}`;
  /** Fits at 80 once the Yankees go; nothing in it can be cut but the team. */
  const teamTidy = at(
    { ...noNumber, teamNames: ["New York Yankees"], teamSplits: [NY] },
    room("New", "York", "Yankees"),
  );

  test("the fixture is what it claims: it fits at 80 with only the team out", () => {
    const a = assessListingTitle(teamTidy);
    expect(a.title).toHaveLength(80);
    expect(a.dropped).toEqual(["New York Yankees"]);
    expect(a.tidyUp).toBe(true);
    expect(a.shortNameUsed).toBeUndefined();
  });

  // Each cut that is listed as left out (steps 11, 12 and 14 on) alone sends a fitting
  // box to the title (NEO-637: the box follows the "Left out to fit" line).
  // NEO-746: Case Hit, SP and RC (14, 19, 20) are never Tidy Up, so the
  // builder's title is not Tidy Up, and the box is still used. RELIC and the
  // first name are each set beside a token of a LATER step (autographed),
  // and the first-name card has no "Jr." (the trims would make the room).
  const tidyCuts: Array<
    [string, Parameters<typeof atFullLength>[0], string[], string, boolean]
  > = [
    ["team", { ...ichiro, teamNames: ["New York Yankees"], teamSplits: [NY] }, ["New", "York", "Yankees"], "New York Yankees", true],
    ["number", { ...ichiro, playerNames: ["Ichiro Suzuki"], cardNumber: "123" }, ["#123"], "#123", true],
    ["Case Hit", { ...noNumber, isCaseHit: true, autographed: "On Card" }, ["Case", "Hit"], "Case Hit", false],
    ["SP", { ...noNumber, shortPrint: "SSP", autographed: "On Card" }, ["SSP"], "SSP", false],
    ["RC", { ...noNumber, isRookie: true, autographed: "On Card" }, ["Rookie", "RC"], "RC", false],
    ["RELIC", { ...noNumber, isRelic: true, autographed: "On Card" }, ["RELIC"], "RELIC", true],
    ["first name", { ...noNumber, playerNames: ["Ichiro Suzuki", "Ken Griffey"], printRun: 10 }, ["Ken"], "Ken", true],
    ["AUTO", { ...noNumber, autographed: "On Card", printRun: 99 }, ["AUTO"], "AUTO", true],
  ];

  test.each(tidyCuts)("%s cut: a fitting box is used (shortNameUsed)", (_name, inputs, words, dropped, tidy) => {
    const card = at(inputs, room(...words));
    const builder = assessListingTitle(card);
    expect(builder.fits).toBe(true);
    expect(builder.tidyUp).toBe(tidy);
    expect(builder.dropped).toContain(dropped);
    expect(builder.shortNameUsed).toBeUndefined();

    const boxed = assessListingTitle({ ...card, setShortName: "Box Set" });
    expect(boxed.shortNameUsed).toBe(true);
    expect(boxed.fits).toBe(true);
    expect(boxed.title.startsWith("Box Set ")).toBe(true);
  });

  test("builder over 80 and the box over 80: the box version is returned, not fitting", () => {
    const card = { ...noNumber, setName: `S${"x".repeat(89)}` };
    expect(assessListingTitle(card).fits).toBe(false);
    const box = boxOf(85);
    const a = assessListingTitle({ ...card, setShortName: box });
    expect(a.fits).toBe(false);
    expect(a.shortNameUsed).toBe(true);
    expect(a.title).toBe(`${box} Ichiro`);
  });

  test("a Tidy Up box version wins over a Tidy Up builder, as long as it fits", () => {
    // 66 + " Ichiro" is 73; the team still has to go, but the title fits.
    const a = assessListingTitle({ ...teamTidy, setShortName: boxOf(66) });
    expect(a.shortNameUsed).toBe(true);
    expect(a.fits).toBe(true);
    expect(a.tidyUp).toBe(true);
    expect(a.dropped).toEqual(["New York Yankees"]);
    expect(a.title).toBe(`${boxOf(66)} Ichiro`);
  });

  test("a whitespace-only box on a Tidy Up card is no box", () => {
    expect(assessListingTitle({ ...teamTidy, setShortName: "   " })).toEqual(
      assessListingTitle({ ...teamTidy, setShortName: undefined }),
    );
  });

  test("the box version at exactly 80 is used", () => {
    const a = assessListingTitle({ ...teamTidy, setShortName: boxOf(73) });
    expect(a.title).toHaveLength(80);
    expect(a.shortNameUsed).toBe(true);
  });

  test("the box version at 81 is used too (NEO-637): the builder title left the team out", () => {
    const a = assessListingTitle({ ...teamTidy, setShortName: boxOf(74) });
    expect(a.shortNameUsed).toBe(true);
    expect(a.fits).toBe(false);
    expect(a.title).toBe(`${boxOf(74)} Ichiro`);
  });
});

/**
 * NEO-637 (Jason, 2026-11-21) — the box follows exactly the rule the Card
 * titles dialog's yellow "Left out to fit" line follows: a title the line
 * would sit under takes the box, a title with no line is left as it is.
 */
describe("NEO-637 the box follows the Left out to fit line", () => {
  const ichiro = { year: "2001", cardNumber: "7", playerNames: ["Ichiro"] };
  /**
   * Over the cap by exactly the room a cameo takes: only the cameo goes
   * (step 15). NEO-711 (Jason, 2026-12-01: "Cameo goes into Tidy Up now"):
   * that is a Tidy Up step now, so the line and Tidy Up agree on this card.
   */
  // NEO-711: no sport any more: the sport (step 9) now goes before a cameo,
  // and its room plus the trims would keep the cameo in.
  const cameoOnly = atFullLength(
    { ...ichiro, cameoNames: ["Ken Griffey Jr.", "Zed Smith"] },
    80 + 3 + "Zed Smith".length,
  );

  test("the fixture is what it claims: a cameo is left out, and that is Tidy Up (step 15)", () => {
    const a = assessListingTitle(cameoOnly);
    expect(a.dropped).toEqual(["Zed Smith"]);
    // NEO-711: was `false` while the cameo was above the line.
    expect(a.tidyUp).toBe(true);
    expect(a.tidyUpSteps).toEqual([15]);
    expect(a.shortNameUsed).toBeUndefined();
  });

  // NEO-711 — was "a loss that is not Tidy Up": the cameo is Tidy Up now
  // (step 15). The box still follows the line, as it did.
  test("a cameo loss takes the box, since the line shows", () => {
    const a = assessListingTitle({ ...cameoOnly, setShortName: "Box Set" });
    expect(a.shortNameUsed).toBe(true);
    expect(a.title.startsWith("Box Set ")).toBe(true);
    // Built from the box, so the card is born flagged for the Card titles step.
    expect(a.coreFits).toBe(false);
  });

  test("the title's own line decides: leftOutOfTitle empty means the box is not used", () => {
    const fits = { ...ichiro, sport: "Baseball" };
    const builder = assessListingTitle(fits);
    expect(leftOutOfTitle(fits, builder.title)).toEqual([]);
    const a = assessListingTitle({ ...fits, setShortName: "Box Set" });
    expect(a).toEqual(builder);
  });

  test("an over-cap title with nothing left to cut still takes the box (the description alone is too long)", () => {
    const card = { ...ichiro, cardNumber: "", setName: `S${"x".repeat(89)}` };
    const builder = assessListingTitle(card);
    expect(builder.fits).toBe(false);
    expect(builder.dropped).toEqual([]);
    const a = assessListingTitle({ ...card, setShortName: "Box Set" });
    expect(a.shortNameUsed).toBe(true);
    expect(a.fits).toBe(true);
  });
});
