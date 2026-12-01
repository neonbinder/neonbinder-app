/**
 * NEO-711 (Jason, 2026-11-30) — the five small trims. They are not steps:
 *
 *   1  "#" off the card number
 *   2  periods, except a period between two digits ("1.5" stays)
 *   3  the " & " between the card's people (players and cameos) becomes ", "
 *   4  ...and that comma goes too (that " & " becomes " ")
 *   5  the listed plural words, singular, and "Autographed" -> "Autograph",
 *      in the levels' own names only
 *
 * The old trim 5, "Jr", is cut step 13 now, for every generational suffix
 * (Jason, 2026-12-01: "lets take trim 5 (the Jr) and move it to be the new
 * step 13. And lets make it trim all postfixes (jr, sr, III)"); the old trim
 * 6 is trim 5. Step 13's own tests are in generateListing.steps.test.ts; the
 * ones here check it against the trims around it.
 *
 * Trims 3 and 4 act on that join only (Jason, 2026-12-01: "The & rule should
 * only apply to players/teams when there are multiples put together it should
 * not apply to the whole title"): an " & " inside a set, brand, insert,
 * parallel, card or team name is never touched.
 *
 * They are tried cumulatively (1, then 1-2, then 1-3 ...) before step 1 and
 * again before every numbered step while the title is over 80; the first one
 * that fits stops there, and if none fits they all go back and the step runs.
 * "These should never trigger tidy up on their own only the numbered steps
 * can do that." A trim never changes what the title says, so the
 * left-out list never names one.
 *
 * Each test names the card, its full title (`raw`, the cap lifted) and the
 * title it lists with (`shortened`).
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import {
  assessListingTitle,
  leftOutOfTitle,
  type ListingCardInputs,
  type ListingTitleAssessment,
} from "./generateListing";

/** The generator with the cap lifted: what the title says before any cut. */
let uncapped: typeof import("./generateListing");
beforeAll(async () => {
  vi.resetModules();
  vi.doMock("./listingLimits", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./listingLimits")>()),
    LISTING_TITLE_MAX: 100_000,
  }));
  uncapped = await import("./generateListing");
  vi.doUnmock("./listingLimits");
});

/** `card`'s full title is `raw`; the cut list shortens it to `shortened`. */
function shortens(card: ListingCardInputs, raw: string, shortened: string): ListingTitleAssessment {
  expect(uncapped.assessListingTitle(card).title).toBe(raw);
  const a = assessListingTitle(card);
  expect(a.title).toBe(shortened);
  expect(a.title.length).toBeLessThanOrEqual(80);
  return a;
}

/** Trims alone: nothing left out, no Tidy Up, and the title still says it all. */
function trimmedOnly(card: ListingCardInputs, a: ListingTitleAssessment) {
  expect(a.dropped).toEqual([]);
  expect(a.tidyUp).toBe(false);
  expect(a.tidyUpSteps).toEqual([]);
  expect(a.coreFits).toBe(true);
  expect(leftOutOfTitle(card, a.title)).toEqual([]);
}

const topps = { year: "2024", manufacturer: "Topps" } as const;

describe("NEO-711 each trim, on a card that needs exactly that many", () => {
  test("trim 1: the \"#\" goes", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Gold Wave Gold",
      cardNumber: "251",
      playerNames: ["Ronald Acuna"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Gold Ronald Acuna #251",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Gold Ronald Acuna 251",
    );
    trimmedOnly(card, a);
  });

  test("trim 2: the periods go (\"J.T.\" -> \"JT\")", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Gold Wave Black",
      cardNumber: "251",
      playerNames: ["J.T. Realmuto"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Black J.T. Realmuto #251",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Black JT Realmuto 251",
    );
    trimmedOnly(card, a);
  });

  test("trim 3: \" & \" becomes \", \"", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Black",
      cardNumber: "99",
      playerNames: ["Aaron Judge"],
      cameoNames: ["Juan Soto"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Black Aaron Judge & Juan Soto #99",
      "2024 Topps Chrome Update Series Sapphire Edition Black Aaron Judge, Juan Soto 99",
    );
    trimmedOnly(card, a);
  });

  test("trim 4: the comma goes too (\" & \" becomes \" \")", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Purple",
      cardNumber: "99",
      playerNames: ["Aaron Judge"],
      cameoNames: ["Juan Soto"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Purple Aaron Judge & Juan Soto #99",
      "2024 Topps Chrome Update Series Sapphire Edition Purple Aaron Judge Juan Soto 99",
    );
    trimmedOnly(card, a);
  });

  // NEO-711 — was "trim 5: Jr goes"; "Jr" is step 13 now, so the trims all
  // fail first (they free 2), step 13 frees 4, and trim 1 finishes it.
  test("step 13 (was trim 5): \"Jr\" goes, then the \"#\"", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Gold Wave Purple",
      cardNumber: "24",
      playerNames: ["Ken Griffey Jr."],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Purple Ken Griffey Jr. #24",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Purple Ken Griffey 24",
    );
    trimmedOnly(card, a);
  });

  // NEO-711 — was trim 5; step 13 takes the comma before the suffix, as the
  // trim did, and the "#" is not needed.
  test("step 13 (was trim 5): \"Jr\" goes with the comma before it", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Gold Wave Pink",
      cardNumber: "24",
      playerNames: ["Ken Griffey, Jr."],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Pink Ken Griffey, Jr. #24",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Pink Ken Griffey #24",
    );
    trimmedOnly(card, a);
  });

  test("trim 5 (was 6): a listed plural in a level's name goes singular (\"Jersey Patches\" -> \"Jersey Patch\")", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Gold Wave Platinum",
      titleLevels: [{ name: "Jersey Patches" }],
      cardNumber: "JP-7",
      playerNames: ["Paul Skenes"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Gold Wave Platinum Jersey Patches Paul Skenes #JP-7",
      "2024 Topps Chrome Update Series Gold Wave Platinum Jersey Patch Paul Skenes JP-7",
    );
    trimmedOnly(card, a);
  });
});

describe("NEO-711 trims stop at the first fit, and go back when none fits", () => {
  test("one character over: only the \"#\" goes, the periods stay", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Gold Wave Red",
      cardNumber: "251",
      playerNames: ["J.T. Realmuto"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Red J.T. Realmuto #251",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Red J.T. Realmuto 251",
    );
    trimmedOnly(card, a);
  });

  // NEO-711 — the whole team was step 14, now 15 (step 13 and the cameo, 14, went in above it).
  test("ten over: no trim is enough, so they all go back and step 15 takes the team", () => {
    const a = shortens(
      {
        ...topps,
        setName: "Chrome Update Series Sapphire Edition Gold Wave Red",
        cardNumber: "27",
        playerNames: ["J.T. Realmuto"],
        teamNames: ["Blue Jays"],
      },
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Red J.T. Realmuto #27 Blue Jays",
      // "J.T." and "#27" are back: the step alone fits.
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Red J.T. Realmuto #27",
    );
    expect(a.dropped).toEqual(["Blue Jays"]);
    expect(a.tidyUpSteps).toEqual([15]);
  });

  // NEO-711 — team 14 -> 15, number 15 -> 16.
  test("twelve over: the team goes (15), then two trims finish it before the number (16) is needed", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Gold Wave Green",
      cardNumber: "27",
      playerNames: ["J.T. Realmuto"],
      teamNames: ["Blue Jays"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Green J.T. Realmuto #27 Blue Jays",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Green JT Realmuto 27",
    );
    // The number is still there, so only the team is left out.
    expect(a.dropped).toEqual(["Blue Jays"]);
    expect(a.tidyUpSteps).toEqual([15]);
  });
});

describe("NEO-711 trims are tried before every step, step 1 included", () => {
  test("before step 1: the \"#\" goes and the ERR chip stays", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Black Gold",
      cardNumber: "251",
      playerNames: ["Ronald Acuna"],
      otherAttributes: ["ERR"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Black Gold Ronald Acuna #251 ERR",
      "2024 Topps Chrome Update Series Sapphire Edition Black Gold Ronald Acuna 251 ERR",
    );
    trimmedOnly(card, a);
  });

  test("before step 2: ERR goes (1), then the \"#\" rather than Base", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Gold Wave",
      titleLevels: [{ name: "Base", base: true }],
      cardNumber: "251",
      playerNames: ["Ronald Acuna"],
      otherAttributes: ["ERR"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Base Ronald Acuna #251 ERR",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Base Ronald Acuna 251",
    );
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
    // The operator's line still names the chip step 1 took.
    expect(leftOutOfTitle(card, a.title)).toEqual(["ERR"]);
  });
});

describe("NEO-711 what the trims leave alone", () => {
  test("\"1.5\" keeps its period; \"Vol.\" loses its own", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Red",
      titleLevels: [{ name: "Vol. 1.5" }],
      cardNumber: "15",
      playerNames: ["Gunnar Henderson"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Red Vol. 1.5 Gunnar Henderson #15",
      "2024 Topps Chrome Update Series Sapphire Edition Red Vol 1.5 Gunnar Henderson 15",
    );
    trimmedOnly(card, a);
  });

  test("\"A&G\" has no spaced \" & \", so it stays while the cameo's \" & \" goes", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "A&G Chrome Update Series Gold Wave Refractor",
      cardNumber: "15",
      playerNames: ["Ken Griffey Jr"],
      cameoNames: ["Juan Soto"],
    };
    const a = shortens(
      card,
      "2024 Topps A&G Chrome Update Series Gold Wave Refractor Ken Griffey Jr & Juan Soto #15",
      "2024 Topps A&G Chrome Update Series Gold Wave Refractor Ken Griffey Juan Soto 15",
    );
    trimmedOnly(card, a);
  });

  test("\"Heroes\" is not on the list, so it stays while \"Relics\" goes singular", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Orange Wave Shimmer",
      titleLevels: [{ name: "Heroes" }, { name: "Relics" }],
      cardNumber: "H-1",
      playerNames: ["Paul Skenes"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Orange Wave Shimmer Heroes Relics Paul Skenes #H-1",
      "2024 Topps Chrome Update Series Orange Wave Shimmer Heroes Relic Paul Skenes H-1",
    );
    trimmedOnly(card, a);
  });

  test("plurals in the set and the brand stay; only the level's goes singular", () => {
    // "Pucks" is a made-up brand, to prove the brand is never touched.
    const card: ListingCardInputs = {
      year: "2024",
      manufacturer: "Pucks",
      setName: "Autographs Chrome Update Series Orange",
      titleLevels: [{ name: "Jersey Swatches" }],
      cardNumber: "A-1",
      playerNames: ["Paul Skenes"],
    };
    const a = shortens(
      card,
      "2024 Pucks Autographs Chrome Update Series Orange Jersey Swatches Paul Skenes #A-1",
      "2024 Pucks Autographs Chrome Update Series Orange Jersey Swatch Paul Skenes A-1",
    );
    trimmedOnly(card, a);
  });
});

describe("NEO-711 trims 3 and 4 touch only the join between the card's people", () => {
  const people = { cardNumber: "99", playerNames: ["Aaron Judge", "Juan Soto"] } as const;

  test("an \" & \" in the set name stays while the players' join becomes \", \" (trim 3)", () => {
    const card: ListingCardInputs = {
      ...topps,
      ...people,
      setName: "Allen & Ginter Chrome Gold Wave Refractors",
      cardNumber: "199",
    };
    const a = shortens(
      card,
      "2024 Topps Allen & Ginter Chrome Gold Wave Refractors Aaron Judge & Juan Soto #199",
      "2024 Topps Allen & Ginter Chrome Gold Wave Refractors Aaron Judge, Juan Soto 199",
    );
    trimmedOnly(card, a);
  });

  test("an \" & \" in the brand stays while the players' join becomes \", \" (trim 3)", () => {
    // "Rock & Roll" is a made-up brand, to prove the brand is never touched.
    const card: ListingCardInputs = {
      year: "2024",
      manufacturer: "Rock & Roll",
      setName: "Chrome Update Series Gold Refractor",
      ...people,
      cardNumber: "1999",
    };
    const a = shortens(
      card,
      "2024 Rock & Roll Chrome Update Series Gold Refractor Aaron Judge & Juan Soto #1999",
      "2024 Rock & Roll Chrome Update Series Gold Refractor Aaron Judge, Juan Soto 1999",
    );
    trimmedOnly(card, a);
  });

  test("an \" & \" in an insert's name stays while the players' join becomes \" \" (trim 4)", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Gold Wave",
      titleLevels: [{ name: "Rock & Roll" }],
      ...people,
      cardNumber: "1999",
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Gold Wave Rock & Roll Aaron Judge & Juan Soto #1999",
      "2024 Topps Chrome Update Series Gold Wave Rock & Roll Aaron Judge Juan Soto 1999",
    );
    trimmedOnly(card, a);
  });

  test("an \" & \" in an insert's and a parallel's name stays (trim 4)", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Gold",
      titleLevels: [{ name: "Rock & Roll" }, { name: "Black & White" }],
      ...people,
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Gold Rock & Roll Black & White Aaron Judge & Juan Soto #99",
      "2024 Topps Chrome Update Gold Rock & Roll Black & White Aaron Judge Juan Soto 99",
    );
    trimmedOnly(card, a);
  });

  test("an \" & \" in the card's own name stays while its cameos' join becomes \", \" (trim 3)", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Gold",
      subjectName: "Fenway & Wrigley",
      cardNumber: "199",
      cameoNames: ["Aaron Judge", "Juan Soto"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Gold Fenway & Wrigley Aaron Judge & Juan Soto #199",
      "2024 Topps Chrome Update Series Gold Fenway & Wrigley Aaron Judge, Juan Soto 199",
    );
    trimmedOnly(card, a);
  });

  test("an \" & \" in a team's name stays while the players' join becomes \" \" (trim 4)", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Red Ice",
      ...people,
      teamNames: ["Brighton & Hove Albion"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Red Ice Aaron Judge & Juan Soto #99 Brighton & Hove Albion",
      "2024 Topps Chrome Update Red Ice Aaron Judge Juan Soto 99 Brighton & Hove Albion",
    );
    trimmedOnly(card, a);
  });

  // NEO-711 — was "so trim 5 is the one that fits"; "Jr" is step 13 now, so
  // no trim fits and step 13 does, with the "#" kept.
  test("one player, no join: trims 3 and 4 change nothing, so no trim fits and step 13 takes the \"Jr\"", () => {
    // Read across the whole title, trim 4 alone would have fit ("Allen Ginter").
    const card: ListingCardInputs = {
      ...topps,
      setName: "Allen & Ginter Chrome Update Series Sapphire Gold Ice",
      cardNumber: "24",
      playerNames: ["Ken Griffey Jr."],
    };
    const a = shortens(
      card,
      "2024 Topps Allen & Ginter Chrome Update Series Sapphire Gold Ice Ken Griffey Jr. #24",
      "2024 Topps Allen & Ginter Chrome Update Series Sapphire Gold Ice Ken Griffey #24",
    );
    trimmedOnly(card, a);
  });
});

describe("NEO-711 trim 5 (was 6): \"Autographed\" -> \"Autograph\" in the levels' own names", () => {
  const card: ListingCardInputs = {
    ...topps,
    setName: "Chrome Update Series Gold Wave",
    titleLevels: [{ name: "Autographed Memorabilia" }],
    cardNumber: "AM-7",
    playerNames: ["Paul Skenes"],
  };

  test("applied when the title is over 80 and trims 1-4 are not enough", () => {
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Gold Wave Autographed Memorabilia Paul Skenes #AM-7",
      "2024 Topps Chrome Update Series Gold Wave Autograph Memorabilia Paul Skenes AM-7",
    );
    trimmedOnly(card, a);
  });

  test("not applied when an earlier trim fits: only the \"#\" goes", () => {
    const tight: ListingCardInputs = { ...card, setName: "Chrome Update Series Red Ice" };
    const a = shortens(
      tight,
      "2024 Topps Chrome Update Series Red Ice Autographed Memorabilia Paul Skenes #AM-7",
      "2024 Topps Chrome Update Series Red Ice Autographed Memorabilia Paul Skenes AM-7",
    );
    trimmedOnly(tight, a);
  });

  // NEO-711 — five trims now; the whole team is step 15 (was 14).
  test("put back with the others when all five do not fit: step 15 takes the team", () => {
    const over: ListingCardInputs = {
      ...card,
      setName: "Chrome Update Series Gold",
      teamNames: ["Pirates"],
    };
    const a = shortens(
      over,
      "2024 Topps Chrome Update Series Gold Autographed Memorabilia Paul Skenes #AM-7 Pirates",
      "2024 Topps Chrome Update Series Gold Autographed Memorabilia Paul Skenes #AM-7",
    );
    expect(a.dropped).toEqual(["Pirates"]);
    expect(a.tidyUpSteps).toEqual([15]);
  });

  test("never in the set name: the set's \"Autographed\" stays while the level's plural goes singular", () => {
    const inSet: ListingCardInputs = {
      ...topps,
      setName: "Autographed Chrome Update Series Orange",
      titleLevels: [{ name: "Jersey Swatches" }],
      cardNumber: "A-1",
      playerNames: ["Paul Skenes"],
    };
    const a = shortens(
      inSet,
      "2024 Topps Autographed Chrome Update Series Orange Jersey Swatches Paul Skenes #A-1",
      "2024 Topps Autographed Chrome Update Series Orange Jersey Swatch Paul Skenes A-1",
    );
    trimmedOnly(inSet, a);
  });

  test("leftOutOfTitle reads through it: \"Autograph\" says \"Autographed\"", () => {
    expect(
      leftOutOfTitle(card, "2024 Topps Chrome Update Series Gold Wave Autograph Memorabilia Paul Skenes AM-7"),
    ).toEqual([]);
    // A title with no autograph word at all still lists it.
    expect(
      leftOutOfTitle(card, "2024 Topps Chrome Update Series Gold Wave Memorabilia Paul Skenes AM-7"),
    ).toEqual(["Autographed"]);
  });
});

describe("NEO-711 a trim is never Tidy Up and never left out", () => {
  const card: ListingCardInputs = {
    ...topps,
    setName: "Chrome",
    titleLevels: [{ name: "Rookie Autographs" }, { name: "Vol. 1.5" }],
    cardNumber: "RA-1",
    playerNames: ["J.T. Realmuto Jr."],
    cameoNames: ["Juan Soto"],
  };
  const full = "2024 Topps Chrome Rookie Autographs Vol. 1.5 J.T. Realmuto Jr. & Juan Soto #RA-1";

  test("the full title, with no trim, leaves nothing out", () => {
    expect(uncapped.assessListingTitle(card).title).toBe(full);
    expect(leftOutOfTitle(card, full)).toEqual([]);
  });

  test.each([
    ["1: no \"#\"", "2024 Topps Chrome Rookie Autographs Vol. 1.5 J.T. Realmuto Jr. & Juan Soto RA-1"],
    ["2: no periods", "2024 Topps Chrome Rookie Autographs Vol 1.5 JT Realmuto Jr & Juan Soto RA-1"],
    ["3: a comma for \" & \"", "2024 Topps Chrome Rookie Autographs Vol 1.5 JT Realmuto Jr, Juan Soto RA-1"],
    ["4: a space for \" & \"", "2024 Topps Chrome Rookie Autographs Vol 1.5 JT Realmuto Jr Juan Soto RA-1"],
    ["5: singular plurals", "2024 Topps Chrome Rookie Autograph Vol 1.5 JT Realmuto Jr Juan Soto RA-1"],
    // NEO-711 — "Jr" is step 13 now (was trim 5); a dropped suffix is still never left out.
    ["5, and step 13's no \"Jr\"", "2024 Topps Chrome Rookie Autograph Vol 1.5 JT Realmuto Juan Soto RA-1"],
  ])("trims up to %s: nothing is left out", (_label, title) => {
    expect(leftOutOfTitle(card, title)).toEqual([]);
  });

  test("a trim and a real loss together: only the loss is named", () => {
    expect(leftOutOfTitle(card, "2024 Topps Chrome Rookie Autograph Vol 1.5 JT Realmuto RA-1")).toEqual([
      "Juan Soto",
    ]);
  });

  test("a card that fits by trims alone is never Tidy Up", () => {
    // Every trim on, nothing else: 80 exactly. NEO-711 — the set is three
    // shorter than before step 13 took "Jr" out of the trims, and the "Jr"
    // stays: the trims fit, so step 13 is never reached.
    const tight: ListingCardInputs = { ...card, setName: "Chrome Red Ice" };
    const a = shortens(
      tight,
      "2024 Topps Chrome Red Ice Rookie Autographs Vol. 1.5 J.T. Realmuto Jr. & Juan Soto #RA-1",
      "2024 Topps Chrome Red Ice Rookie Autograph Vol 1.5 JT Realmuto Jr Juan Soto RA-1",
    );
    trimmedOnly(tight, a);
  });
});
