/**
 * NEO-711 (Jason, 2026-11-30) — the small trims. They are not steps:
 *
 *   initials  NEO-1099 (NEO-1046): every period of one run of initials at once
 *             ("T.J." -> "TJ", never "TJ."), one instance (saves one a period)
 *   "#"       the "#" off the card number (saves 1)
 *   period    any other period, except one between two digits ("1.5" stays)
 *             (saves 1)
 *   join      the " & " between the card's people (players and cameos)
 *             becomes ", " (saves 1) or " " (saves 2)
 *   plural    a listed plural word, singular, and "Autographed" ->
 *             "Autograph", in the levels' own names only (saves the letters)
 *
 * NEO-713 (Jason, 2026-12-01: "What if for the trims we count how many of each
 * type we have and then apply the minimal number of them to get to what we
 * need."): every instance is its own choice, and the combination that removes
 * the FEWEST characters and still brings the title to 80 is applied. Among
 * equal savings, "Fewer changes win" (the fewest instances changed), then
 * "Production order": the order of the list above, runs of initials first,
 * then "#", then other periods, then ", " joins, then " " joins, plurals last, and the earliest instance.
 * None reaching 80 means none applied.
 *
 * The old trim 5, "Jr", is cut step 13 now, for every generational suffix
 * (Jason, 2026-12-01: "lets take trim 5 (the Jr) and move it to be the new
 * step 13. And lets make it trim all postfixes (jr, sr, III)"). Step 13's own
 * tests are in generateListing.steps.test.ts; the ones here check it against
 * the trims around it.
 *
 * The joins act on that join only (Jason, 2026-12-01: "The & rule should only
 * apply to players/teams when there are multiples put together it should not
 * apply to the whole title"): an " & " inside a set, brand, insert, parallel,
 * card or team name is never touched.
 *
 * They are tried before step 1 and again before every numbered step while the
 * title is over 80; if none fits, none is applied and the step runs.
 * "These should never trigger tidy up on their own only the numbered steps
 * can do that." A trim never changes what the title says, so the left-out
 * list never names one.
 *
 * Each test names the card, its full title (`raw`, the cap lifted) and the
 * title it lists with (`shortened`).
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import {
  assessListingTitle,
  leftOutOfTitle,
  preNeo1099Inputs,
  titleWithPieceBack,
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
      setName: "Chrome Update Series Sapphire Edition Black Ex",
      cardNumber: "",
      playerNames: ["Aaron Judge"],
      cameoNames: ["Juan Soto"],
    };
    // NEO-713 — one over, and no "#" or period to take first: the join's ", ".
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Black Ex Aaron Judge & Juan Soto",
      "2024 Topps Chrome Update Series Sapphire Edition Black Ex Aaron Judge, Juan Soto",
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

  // NEO-711: was "trim 5: Jr goes"; "Jr" is step 13 now, so the trims all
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

  test("the plural trim: a listed plural in a level's name goes singular (\"Jersey Patches\" -> \"Jersey Patch\")", () => {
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

describe("NEO-713 the fewest trims that fit, and none when none fits", () => {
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

  // The whole team is step 16 since NEO-1099.
  test("ten over: no trim is enough, so they all go back and step 16 takes the team", () => {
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
    expect(a.tidyUpSteps).toEqual([16]);
  });

  // NEO-1099: team 16, number 18. After the team, two over: both periods of
  // "J.T." go together (NEO-1046), so the "#" stays.
  test("twelve over: the team goes (16), then the initials finish it before the number (18) is needed", () => {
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
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Green JT Realmuto #27",
    );
    // The number is still there, so only the team is left out.
    expect(a.dropped).toEqual(["Blue Jays"]);
    expect(a.tidyUpSteps).toEqual([16]);
    // Before NEO-1099 the "#" and one period went instead.
    expect(assessListingTitle(preNeo1099Inputs(card)).title).toBe(
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Green JT. Realmuto 27",
    );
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
      "2024 Pucks Autographs Chrome Update Series Orange Jersey Swatch Paul Skenes #A-1",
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
      setName: "Allen & Ginter Chrome Gold Wave Refractors Exo",
      cardNumber: "",
    };
    const a = shortens(
      card,
      "2024 Topps Allen & Ginter Chrome Gold Wave Refractors Exo Aaron Judge & Juan Soto",
      "2024 Topps Allen & Ginter Chrome Gold Wave Refractors Exo Aaron Judge, Juan Soto",
    );
    trimmedOnly(card, a);
  });

  test("an \" & \" in the brand stays while the players' join becomes \", \" (trim 3)", () => {
    // "Rock & Roll" is a made-up brand, to prove the brand is never touched.
    const card: ListingCardInputs = {
      year: "2024",
      manufacturer: "Rock & Roll",
      setName: "Chrome Update Series Gold Refractor Exot",
      ...people,
      cardNumber: "",
    };
    const a = shortens(
      card,
      "2024 Rock & Roll Chrome Update Series Gold Refractor Exot Aaron Judge & Juan Soto",
      "2024 Rock & Roll Chrome Update Series Gold Refractor Exot Aaron Judge, Juan Soto",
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
      setName: "Chrome Update Series Gold Exo",
      subjectName: "Fenway & Wrigley",
      cardNumber: "",
      cameoNames: ["Aaron Judge", "Juan Soto"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Gold Exo Fenway & Wrigley Aaron Judge & Juan Soto",
      "2024 Topps Chrome Update Series Gold Exo Fenway & Wrigley Aaron Judge, Juan Soto",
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

describe("NEO-711 the plural trim: \"Autographed\" -> \"Autograph\" in the levels' own names", () => {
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

  // The whole team is step 16.
  test("put back with the others when all five do not fit: step 16 takes the team", () => {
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
    expect(a.tidyUpSteps).toEqual([16]);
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


/**
 * NEO-713 — Jason, 2026-12-01: "81 characters we'd remove just the "s"; 82 the
 * "es"; 83 both the "s" and "es"" ... and his museum card, where shortening one
 * plural fits, so only that one is shortened.
 *
 * Ties, ruled the same day: "Fewer changes win", then "Production order" ("#",
 * periods, ", " joins, " " joins, plurals last). So the crowd card at 81 turns
 * one "&" into "," and keeps both plurals.
 */
describe("NEO-713 the fewest characters that fit", () => {
  const museum = (parallel: string): ListingCardInputs => ({
    year: "2026",
    setName: "Museum Collection",
    titleLevels: [{ name: "Signature Swatches" }, { name: "Triple Relic Autographs" }, { name: parallel }],
    cardNumber: "",
    playerNames: ["Arozarena"],
  });

  test("one over: only \"Autographs\" goes singular, \"Swatches\" stays", () => {
    const card = museum("Black");
    const a = shortens(
      card,
      "2026 Museum Collection Signature Swatches Triple Relic Autographs Black Arozarena",
      "2026 Museum Collection Signature Swatches Triple Relic Autograph Black Arozarena",
    );
    expect(uncapped.assessListingTitle(card).title.length).toBe(81);
    trimmedOnly(card, a);
  });

  test("two over: only \"Swatches\" goes singular, \"Autographs\" stays", () => {
    const card = museum("Orange");
    const a = shortens(
      card,
      "2026 Museum Collection Signature Swatches Triple Relic Autographs Orange Arozarena",
      "2026 Museum Collection Signature Swatch Triple Relic Autographs Orange Arozarena",
    );
    expect(uncapped.assessListingTitle(card).title.length).toBe(82);
    trimmedOnly(card, a);
  });

  test("three over: both go singular", () => {
    const card = museum("Magenta");
    const a = shortens(
      card,
      "2026 Museum Collection Signature Swatches Triple Relic Autographs Magenta Arozarena",
      "2026 Museum Collection Signature Swatch Triple Relic Autograph Magenta Arozarena",
    );
    expect(uncapped.assessListingTitle(card).title.length).toBe(83);
    trimmedOnly(card, a);
  });

  // Five " & " joins (six people), one plural that drops "s" (saves 1) and one
  // that drops "es" (saves 2): 13 characters to save at most.
  const crowd = (setLength: number): ListingCardInputs => ({
    year: "2024",
    manufacturer: "Topps",
    setName: "S".repeat(setLength),
    titleLevels: [{ name: "Autographs" }, { name: "Swatches" }],
    cardNumber: "",
    playerNames: ["Ichiro"],
    cameoNames: ["Soto", "Judge", "Ohtani", "Trout", "Betts"],
  });
  /** The crowd card whose full title is `length` long. */
  const crowdAt = (length: number): ListingCardInputs => {
    const grow = length - uncapped.assessListingTitle(crowd(1)).title.length;
    return crowd(1 + grow);
  };

  /** What a title did: plurals shortened, and how many joins became ", " and " ". */
  const did = (title: string) => {
    const joins = title.slice(title.indexOf("Ichiro"));
    const and = joins.split(" & ").length - 1;
    const comma = joins.split(", ").length - 1;
    return {
      s: !title.includes("Autographs"),
      es: !title.includes("Swatches"),
      comma,
      space: 5 - and - comma,
    };
  };

  /**
   * The brute-force answer: fewest characters, then fewest changed, then
   * production order (more ", " joins, then more " " joins, the plurals last).
   */
  const oracle = (over: number) => {
    let best: { saved: number; changed: number; s: boolean; es: boolean; comma: number; space: number } | undefined;
    const better = (
      a: NonNullable<typeof best>,
      b: NonNullable<typeof best>,
    ): boolean => {
      if (a.saved !== b.saved) return a.saved < b.saved;
      if (a.changed !== b.changed) return a.changed < b.changed;
      if (a.comma !== b.comma) return a.comma > b.comma;
      if (a.space !== b.space) return a.space > b.space;
      return false;
    };
    for (const s of [false, true]) {
      for (const es of [false, true]) {
        for (let comma = 0; comma <= 5; comma += 1) {
          for (let space = 0; comma + space <= 5; space += 1) {
            const saved = (s ? 1 : 0) + (es ? 2 : 0) + comma + 2 * space;
            if (saved < over) continue;
            const candidate = { saved, changed: Number(s) + Number(es) + comma + space, s, es, comma, space };
            if (!best || better(candidate, best)) best = candidate;
          }
        }
      }
    }
    return best;
  };

  // Jason, 2026-12-01 (the crowd card at 81): one "&" becomes "," and both
  // plurals stay. The joins come before the plurals in the production order.
  test("81: one \"&\" becomes \",\" and both plurals stay; 82: one join goes to \" \"; 83: a \", \" and a \" \"", () => {
    const at = (length: number) => assessListingTitle(crowdAt(length)).title;
    expect(did(at(81))).toEqual({ s: false, es: false, comma: 1, space: 0 });
    expect(did(at(82))).toEqual({ s: false, es: false, comma: 0, space: 1 });
    expect(did(at(83))).toEqual({ s: false, es: false, comma: 1, space: 1 });
  });

  test.each(Array.from({ length: 13 }, (_, i) => 81 + i))(
    "%i characters: exactly the fewest characters that reach 80 are removed",
    (length) => {
      const card = crowdAt(length);
      expect(uncapped.assessListingTitle(card).title.length).toBe(length);
      const a = assessListingTitle(card);
      const expected = oracle(length - 80);
      expect(expected).toBeDefined();
      expect(did(a.title)).toEqual({
        s: expected!.s,
        es: expected!.es,
        comma: expected!.comma,
        space: expected!.space,
      });
      expect(a.title.length).toBe(length - expected!.saved);
      expect(a.title.length).toBeLessThanOrEqual(80);
      // Trims alone: every person and word is still said.
      expect(a.dropped).toEqual([]);
      expect(a.tidyUp).toBe(false);
      expect(a.coreFits).toBe(true);
      expect(leftOutOfTitle(card, a.title)).toEqual([]);
    },
  );

  test("93 characters: every join goes, and both plurals", () => {
    const a = assessListingTitle(crowdAt(93));
    expect(did(a.title)).toEqual({ s: true, es: true, comma: 0, space: 5 });
    expect(a.title.length).toBe(80);
  });

  test("a mix is accepted: four over takes two joins (as \" \"), and leaves the other joins and both plurals", () => {
    const a = assessListingTitle(crowdAt(84));
    expect(did(a.title)).toEqual({ s: false, es: false, comma: 0, space: 2 });
    expect(a.title).toContain(" & ");
    expect(a.title.length).toBe(80);
  });
});

/**
 * NEO-713 adversarial pass — the trims against a brute-force answer, and on the
 * edges where an instance's real saving could differ from the one the picker
 * assumes (a period ending a piece, a name made of periods, a number with a
 * period, a plural in both the insert and the parallel, a repeated word,
 * accents), and where the picked trims meet put-back and the final re-pick.
 */
describe("NEO-713 adversarial: the picker against a brute-force answer", () => {
  // A small seeded generator, so a failure names its seed.
  const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const NAMES = ["J.R. Richard", "St. Pierre", "Ichiro", "A.J. Pollock", "Soto", "Judge", "T.J. Rivers", "Ohtani", "Trout", "Betts", "Rojas", "Cole", "Gray"];
  const PLURALS: Array<[string, number]> = [
    ["Autographs", 1],
    ["Swatches", 2],
    ["Signatures", 1],
    ["Autographed", 2],
    ["Patches", 2],
  ];

  /**
   * Every sum the instances can reach: the "#" and a lone period one way, a run
   * of initials all its periods at once (NEO-1046), joins two, plurals one each.
   */
  const reachable = (options: number[][]): Set<number> => {
    let sums = new Set<number>([0]);
    for (const savings of options) {
      const next = new Set<number>(sums);
      for (const s of sums) for (const v of savings) next.add(s + v);
      sums = next;
    }
    return sums;
  };

  test.each(Array.from({ length: 60 }, (_, i) => i + 1))(
    "seed %i: the title loses exactly the fewest characters that reach 80, and says everything",
    (seed) => {
      const next = rng(seed * 7919);
      const pool = [...NAMES].sort(() => next() - 0.5);
      let people = pool.slice(0, 1 + Math.floor(next() * 8));
      // Distinct words: a repeated level word is said once, and is one instance.
      const levels = [...PLURALS].sort(() => next() - 0.5).slice(0, 1 + Math.floor(next() * 2));
      const withHash = next() < 0.7;
      const base = (who: string[], grow: number): ListingCardInputs => ({
        year: "2024",
        manufacturer: "Topps",
        setName: "S".repeat(grow),
        titleLevels: levels.map(([name]) => ({ name })),
        cardNumber: withHash ? "12" : "",
        playerNames: [who[0]],
        cameoNames: who.slice(1),
      });
      // Few enough people that the filler set name is still a word or more.
      while (uncapped.assessListingTitle(base(people, 1)).title.length > 70) people = people.slice(0, -1);
      const options: number[][] = [];
      if (withHash) options.push([1]);
      const raw1 = uncapped.assessListingTitle(base(people, 1)).title;
      const runs = raw1.match(/(?:[A-Z]\.){2,}/g) ?? [];
      options.push(...runs.map((run) => [run.split(".").length - 1]));
      const others = raw1.replace(/(?:[A-Z]\.){2,}/g, "");
      options.push(...Array.from(others.matchAll(/(?<!\d)\.|\.(?!\d)/g), () => [1]));
      for (let i = 1; i < people.length; i += 1) options.push([1, 2]);
      for (const [, saved] of levels) options.push([saved]);
      const sums = reachable(options);
      const most = Math.max(...sums);
      const need = 1 + Math.floor(next() * most);
      const card = base(people, 1 + (80 + need - raw1.length));
      const raw = uncapped.assessListingTitle(card).title;
      expect(raw.length).toBe(80 + need);
      const fewest = Math.min(...[...sums].filter((s) => s >= need));
      const a = assessListingTitle(card);
      expect(a.title.length).toBe(raw.length - fewest);
      expect(a.title.length).toBeLessThanOrEqual(80);
      expect(a.dropped).toEqual([]);
      expect(a.tidyUp).toBe(false);
      expect(leftOutOfTitle(card, a.title)).toEqual([]);
    },
  );

  test("a card with 14 people and many periods is picked in well under a second", () => {
    const names = Array.from({ length: 14 }, (_, i) => `A.${String.fromCharCode(66 + i)}. Smith`);
    const card: ListingCardInputs = {
      year: "2024",
      manufacturer: "Topps",
      setName: "S".repeat(40),
      cardNumber: "9",
      playerNames: [names[0]],
      cameoNames: names.slice(1),
    };
    const started = Date.now();
    const a = assessListingTitle(card);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(a.title.length).toBeLessThanOrEqual(80);
  });
});

describe("NEO-713 adversarial: where an instance's saving could differ from the one assumed", () => {
  /** A card from `make(filler)`, its set name grown so the full title is `length` long. */
  const grownTo = (make: (setName: string) => ListingCardInputs, length: number): ListingCardInputs => {
    const grow = length - uncapped.assessListingTitle(make("S")).title.length;
    expect(grow).toBeGreaterThanOrEqual(0);
    return make("S".repeat(1 + grow));
  };
  const base = { year: "2024", manufacturer: "Topps" } as const;

  test("exactly 80 changes nothing: the \"#\" and every period stay", () => {
    const card = grownTo(
      (setName) => ({ ...base, setName, cardNumber: "12", playerNames: ["J.T. Realmuto"] }),
      80,
    );
    expect(assessListingTitle(card).title).toBe(uncapped.assessListingTitle(card).title);
    expect(assessListingTitle(card).title).toContain("#12");
    expect(assessListingTitle(card).title).toContain("J.T.");
  });

  test("81: exactly one character goes, and it is the \"#\" (the earliest kind), not a period", () => {
    const card = grownTo(
      (setName) => ({ ...base, setName, cardNumber: "12", playerNames: ["J.T. Realmuto"] }),
      81,
    );
    const a = assessListingTitle(card);
    expect(a.title.length).toBe(80);
    expect(a.title).toContain("J.T.");
    expect(a.title.endsWith(" 12")).toBe(true);
    trimmedOnly(card, a);
  });

  test("a period that ends a piece (\"Jr.\") is one instance that saves one", () => {
    const card = grownTo(
      (setName) => ({ ...base, setName, cardNumber: "", playerNames: ["Pierre Jr."] }),
      81,
    );
    const a = assessListingTitle(card);
    expect(a.title.length).toBe(80);
    expect(a.title.endsWith(" Pierre Jr")).toBe(true);
    trimmedOnly(card, a);
  });

  test("a number with a period between digits keeps it: only the \"#\" goes", () => {
    const card = grownTo(
      (setName) => ({ ...base, setName, cardNumber: "1.5", playerNames: ["Ichiro"] }),
      81,
    );
    const a = assessListingTitle(card);
    expect(a.title.endsWith(" Ichiro 1.5")).toBe(true);
    expect(a.title.length).toBe(80);
  });

  test("a number with a trailing period: two over takes the \"#\" and that period, never the inner one", () => {
    const card = grownTo(
      (setName) => ({ ...base, setName, cardNumber: "1.5.", playerNames: ["Ichiro"] }),
      82,
    );
    const a = assessListingTitle(card);
    expect(a.title.endsWith(" Ichiro 1.5")).toBe(true);
    expect(a.title.length).toBe(80);
  });

  test("a name made only of periods: each is an instance that saves one, and three over takes all three", () => {
    const card = grownTo(
      (setName) => ({ ...base, setName, cardNumber: "", playerNames: ["Ichiro ..."] }),
      83,
    );
    const a = assessListingTitle(card);
    expect(a.title.length).toBe(80);
    expect(a.title).not.toContain(".");
  });

  test("the same plural in the insert and the parallel: one over goes singular in the earlier, two over in both", () => {
    const make = (setName: string): ListingCardInputs => ({
      ...base,
      setName,
      // NEO-904: a title carries one autograph word, so the repeated plural is a
      // word that is no autograph word.
      titleLevels: [{ name: "Relics" }, { name: "Red Relics" }],
      cardNumber: "",
      playerNames: ["Ichiro"],
    });
    const one = assessListingTitle(grownTo(make, 81)).title;
    expect(one).toContain("Relic Red Relics");
    const two = assessListingTitle(grownTo(make, 82)).title;
    expect(two).toContain("Relic Red Relic ");
    expect(two.length).toBe(80);
  });

  test("a listed plural in capitals or with an accent beside it shortens, case kept", () => {
    const card = grownTo(
      (setName) => ({
        ...base,
        setName,
        titleLevels: [{ name: "AUTOGRAPHS" }],
        cardNumber: "",
        playerNames: ["José Ramírez"],
      }),
      81,
    );
    const a = assessListingTitle(card);
    expect(a.title).toContain(" AUTOGRAPH José Ramírez");
    expect(a.title.length).toBe(80);
    trimmedOnly(card, a);
  });

  test("an accented name with a period (\"Á.\") loses the period and is not listed as left out", () => {
    const card = grownTo(
      (setName) => ({ ...base, setName, cardNumber: "", playerNames: ["Á. Núñez"] }),
      81,
    );
    const a = assessListingTitle(card);
    expect(a.title.endsWith(" Á Núñez")).toBe(true);
    trimmedOnly(card, a);
  });

  test("twelve people: the fewest characters that reach 80, over a range of overshoots", () => {
    const people = Array.from({ length: 12 }, (_, i) => `P${String.fromCharCode(97 + i)}`);
    const make = (setName: string): ListingCardInputs => ({
      ...base,
      setName,
      cardNumber: "",
      playerNames: [people[0]],
      cameoNames: people.slice(1),
    });
    // Eleven joins save 11 as ", " and up to 22 as " ": every overshoot has an exact answer.
    for (let over = 1; over <= 22; over += 1) {
      const card = grownTo(make, 80 + over);
      const a = assessListingTitle(card);
      expect(a.title.length).toBe(80);
      trimmedOnly(card, a);
    }
  });
});

describe("NEO-713 adversarial: trims with put-back, and the title the operator reads", () => {
  const base = { year: "2024", manufacturer: "Topps" } as const;
  const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const NAMES = ["J.R. Richard", "St. Pierre", "Ichiro", "A.J. Pollock", "Soto", "Judge Jr.", "T.J. Rivers", "Ohtani", "Trout", "Betts", "Rojas", "Cole", "Gray Sr."];

  // Cards that need cuts AND trims: whatever the cut loop, the refill and the
  // final re-pick settle on, the title fits, its left-out list is what the
  // card reports, and every listed piece can be put back without losing a
  // word of the title.
  test.each(Array.from({ length: 80 }, (_, i) => i + 1))(
    "seed %i: a trimmed, cut title fits, lists what it left out, and puts each piece back",
    (seed) => {
      const next = rng(seed * 31);
      const pool = [...NAMES].sort(() => next() - 0.5);
      const card: ListingCardInputs = {
        ...base,
        setName: "S".repeat(10 + Math.floor(next() * 40)),
        titleLevels: [
          { name: next() < 0.5 ? "Autographs" : "Swatches" },
          { name: next() < 0.5 ? "Autographs Red" : "Relics Gold" },
        ],
        cardNumber: next() < 0.7 ? "12" : "",
        playerNames: [pool[0]],
        cameoNames: pool.slice(1, 1 + Math.floor(next() * 8)),
      };
      const a = assessListingTitle(card);
      if (a.coreFits) expect(a.title.length).toBeLessThanOrEqual(80);
      const left = leftOutOfTitle(card, a.title, { codes: false });
      expect(a.dropped).toEqual(left);
      const words = a.title.split(/\s+/);
      for (const item of left) {
        const back = titleWithPieceBack(card, a.title, item);
        const backWords = back.split(/\s+/);
        for (const word of words) expect(backWords).toContain(word);
        expect(leftOutOfTitle(card, back, { codes: false })).not.toContain(item);
      }
    },
  );
});

/**
 * NEO-713 — the refill puts a word back with the fewest trims that fit
 * (Jason, NEO-711: "more minor cleanups rather than word drops"; NEO-713:
 * "apply the minimal number of them to get to what we need"). The trims chosen
 * for the title without the word leave no room for it, so each put-back picks
 * again for the title with the word in it.
 */
describe("NEO-713 the refill keeps a word back with the fewest trims that fit", () => {
  const quiet = { quiet: { team: true } } as const;
  const base = { year: "2024", manufacturer: "Topps" } as const;

  /** A card from `make(filler)`, its set name grown so the full title is `length` long. */
  const grownTo = (make: (setName: string) => ListingCardInputs, length: number): ListingCardInputs => {
    const grow = length - uncapped.assessListingTitle(make("S")).title.length;
    expect(grow).toBeGreaterThanOrEqual(0);
    return make("S".repeat(1 + grow));
  };

  // Production keeps "34" here and leaves out Phillies and Juan.
  const swatches: ListingCardInputs = {
    year: "2024",
    manufacturer: "Topps",
    setName: "Chrome Update " + "S".repeat(22),
    titleLevels: [{ name: "Jersey Swatches" }, { name: "Patches" }],
    cardNumber: "34",
    playerNames: ["Juan Soto"],
    teamNames: ["Philadelphia Phillies"],
    sport: "Baseball",
    // AUTO (step 26) is the token that stays.
    autographed: "On Card",
  };

  test("the number comes back bare, with both plurals singular, instead of staying out", () => {
    const a = assessListingTitle(swatches, quiet);
    expect(a.title).toBe("2024 Topps Chrome Update SSSSSSSSSSSSSSSSSSSSSS Jersey Swatch Patch Soto 34 AUTO");
    expect(a.title.length).toBe(80);
    // Only the team (16) and the first name (23) are out; the number is not.
    expect(a.dropped).toEqual(["Juan"]);
    expect(a.tidyUpSteps).toEqual([16, 23]);
    expect(leftOutOfTitle(swatches, a.title)).not.toContain("#34");
    expect(a.title).toContain(" 34 ");
  });

  test("the trims are the fewest for that title: the full title without what is left out needs all three", () => {
    // The same card without the pieces left out: 85 long, so 5 off. "#" (1)
    // and the two plurals (2 each) are the only way to take exactly 5.
    const without: ListingCardInputs = {
      ...swatches,
      playerNames: ["Soto"],
      teamNames: [],
      sport: undefined,
    };
    const raw = uncapped.assessListingTitle(without).title;
    expect(raw.length).toBe(85);
    const a = assessListingTitle(swatches, quiet);
    // 85 - 5 = 80: the title is exactly the full one less those five.
    expect(a.title.length).toBe(raw.length - 5);
    expect(a.title).not.toContain("#");
    expect(a.title).toContain("Swatch Patch ");
  });

  test("a cameo stays, its join and the periods trimmed, and the card is not Tidy Up", () => {
    const card: ListingCardInputs = {
      ...base,
      // Twelve periods, each its own instance (no run of initials).
      setName: "ABCDEFGHIJKL............ " + "S".repeat(33),
      cardNumber: "7",
      playerNames: ["Juan Soto"],
      cameoNames: ["Bo Ek"],
      teamNames: ["Los Angeles Dodgers"],
      sport: "Baseball",
      isRookie: true,
    };
    const a = assessListingTitle(card, quiet);
    expect(a.title).toBe(
      "2024 Topps ABCDEFGHIJKL.. SSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSS Juan Soto Bo Ek 7 RC",
    );
    expect(a.title.length).toBeLessThanOrEqual(80);
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
    // Only the team (step 16, quiet here) is out.
    expect(a.tidyUpSteps).toEqual([16]);
    // The two people are one thing to put back or leave out: the cameo is in.
    expect(leftOutOfTitle(card, a.title)).not.toContain("Bo Ek");
  });

  test("a word that fits with no trim at all comes back without any being picked", () => {
    const card = grownTo(
      (setName) => ({ ...base, setName, cardNumber: "12", playerNames: ["J.T. Realmuto"], teamNames: ["Blue Jays"] }),
      80,
    );
    expect(assessListingTitle(card).title).toBe(uncapped.assessListingTitle(card).title);
  });

  // Cuts run, a trim is chosen, the refill tries every piece back, and the
  // title is picked once more at the end: it fits with the fewest trims (here
  // the one plural, 2: with it kept the title is 81), and what it lists as left
  // out is only words, never a trim.
  test("after cuts, a trim and the refill: the title fits on the fewest trims and lists no trim as left out", () => {
    const card: ListingCardInputs = {
      ...base,
      setName: "Chrome Update " + "S".repeat(26),
      titleLevels: [{ name: "Jersey Swatches" }],
      cardNumber: "12",
      playerNames: ["J.T. Realmuto"],
      cameoNames: ["Bo Ek"],
      teamNames: ["Houston Astros"],
      // AUTO (step 26) is the token that stays.
      autographed: "On Card",
    };
    const a = assessListingTitle(card, quiet);
    expect(a.title).toBe("2024 Topps Chrome Update SSSSSSSSSSSSSSSSSSSSSSSSSS Jersey Swatch Realmuto AUTO");
    expect(a.title.length).toBe(79);
    expect(a.dropped).toEqual(["Bo Ek", "#12", "J.T."]);
    const left = leftOutOfTitle(card, a.title);
    expect(left).not.toContain("Jersey Swatches");
    expect(left).not.toContain("Swatches");
    expect(a.dropped).toEqual(left.filter((item) => item !== "Houston Astros"));
    // Without the plural trim the title is 81: one trim, and the fewest.
    expect(a.title.length + 2).toBe(81);
  });

  describe("periods in two pieces: the earliest in the title go first", () => {
    const make = (setName: string): ListingCardInputs => ({
      ...base,
      setName,
      titleLevels: [{ name: "St. Patrick Gold" }],
      cardNumber: "",
      playerNames: ["J.T. Realmuto"],
    });

    test("one over: the level's \"St.\" loses its period, the player's two stay", () => {
      const card = grownTo(make, 81);
      const a = assessListingTitle(card);
      expect(a.title.length).toBe(80);
      expect(a.title).toContain("St Patrick Gold");
      expect(a.title).toContain("J.T. Realmuto");
      trimmedOnly(card, a);
    });

    test("two over: both periods of \"J.T.\" go together, one change, and \"St.\" stays (NEO-1046)", () => {
      const card = grownTo(make, 82);
      const a = assessListingTitle(card);
      expect(a.title.length).toBe(80);
      expect(a.title).toContain("St. Patrick Gold");
      expect(a.title).toContain("JT Realmuto");
      trimmedOnly(card, a);
    });

    test("three over: all three go", () => {
      const card = grownTo(make, 83);
      const a = assessListingTitle(card);
      expect(a.title.length).toBe(80);
      expect(a.title).toContain("St Patrick Gold");
      expect(a.title).toContain("JT Realmuto");
      trimmedOnly(card, a);
    });
  });

  describe("the picker's boundaries, through the title", () => {
    const make = (setName: string): ListingCardInputs => ({
      ...base,
      setName,
      cardNumber: "12",
      playerNames: ["J.T. Realmuto"],
    });

    test("the need is everything the trims can save: all of them go", () => {
      // "#" and two periods: 3.
      const card = grownTo(make, 83);
      const a = assessListingTitle(card);
      expect(a.title.length).toBe(80);
      expect(a.title.endsWith(" JT Realmuto 12")).toBe(true);
      trimmedOnly(card, a);
    });

    test("one more than they can save: none are applied, the number goes (18) and the periods stay", () => {
      const card = grownTo(make, 84);
      const a = assessListingTitle(card);
      expect(a.title).toContain("J.T. Realmuto");
      expect(a.title).not.toContain("12");
      expect(a.dropped).toEqual(["#12"]);
      expect(a.tidyUpSteps).toEqual([18]);
      expect(a.title.length).toBeLessThanOrEqual(80);
    });

    test("equal savings, one change each: the \"#\" before a period before a \", \"", () => {
      const withAll = grownTo(
        (setName) => ({ ...make(setName), playerNames: ["St. Pierre"], cameoNames: ["Bo Ek"] }),
        81,
      );
      const a = assessListingTitle(withAll);
      expect(a.title.length).toBe(80);
      expect(a.title).toContain("St. Pierre & Bo Ek");
      expect(a.title.endsWith(" 12")).toBe(true);
      trimmedOnly(withAll, a);
    });

    test("without a \"#\": the period before the \", \"", () => {
      const noNumber = grownTo(
        (setName) => ({ ...make(setName), cardNumber: "", playerNames: ["St. Pierre"], cameoNames: ["Bo Ek"] }),
        81,
      );
      const a = assessListingTitle(noNumber);
      expect(a.title.length).toBe(80);
      expect(a.title).toContain("St Pierre & Bo Ek");
      trimmedOnly(noNumber, a);
    });

    test("without a \"#\" or a period: the \", \" before the plural", () => {
      const joinOrPlural = grownTo(
        (setName) => ({
          ...base,
          setName,
          titleLevels: [{ name: "Autographs" }],
          cardNumber: "",
          playerNames: ["Juan Soto"],
          cameoNames: ["Bo Ek"],
        }),
        81,
      );
      const a = assessListingTitle(joinOrPlural);
      expect(a.title.length).toBe(80);
      expect(a.title).toContain("Autographs Juan Soto, Bo Ek");
      trimmedOnly(joinOrPlural, a);
    });
  });

  // What the loop guarantees (NEO-713; Jason, 2026-12-01: "lets remove the
  // guard"): every piece put back is tried with the fewest trims for the title
  // that has it, whether or not trims were in force, and the pieces restored
  // after it only add length. So on any title, no piece left out fits when
  // EVERY trim is applied to the title with it back in. A trim shows here as
  // the number's "#" gone: the card's "12" stands bare. Cards have a "#",
  // periods, cameos' joins, a team, RC and the sport (no plurals: every saving
  // is a character the check below can see).
  describe("nothing left out would have fit with every trim on", () => {
    const rng = (seed: number) => () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const NAMES = ["J.R. Richard", "St. Pierre", "Ichiro", "A.J. Pollock", "Soto", "Judge", "T.J. Rivers", "Ohtani", "Trout", "Betts", "Rojas", "Cole", "Gray"];
    const TEAMS = ["Boston Red Sox", "St. Louis Cardinals", "Houston Astros", "Los Angeles Dodgers"];
    /** The title with every small trim on: no "#", no period off a digit, no " & ". */
    const everyTrim = (text: string): string =>
      text
        .replace(/#(?=\S)/g, "")
        .replace(/(?<!\d)\.|\.(?!\d)/g, "")
        .replace(/ & |, /g, " ")
        .replace(/\s+/g, " ")
        .trim();

    test("over 600 seeded cards, every left-out piece is out only because it does not fit", () => {
      let exercised = 0;
      for (let seed = 1; seed <= 600; seed += 1) {
        const next = rng(seed * 131);
        const pool = [...NAMES].sort(() => next() - 0.5);
        const card: ListingCardInputs = {
          ...base,
          setName: (next() < 0.5 ? "A.B.C. " : "") + "S".repeat(8 + Math.floor(next() * 40)),
          cardNumber: next() < 0.7 ? "12" : "",
          playerNames: [pool[0]],
          cameoNames: pool.slice(1, 1 + Math.floor(next() * 6)),
          teamNames: next() < 0.6 ? [TEAMS[Math.floor(next() * TEAMS.length)]] : [],
          sport: next() < 0.5 ? "Baseball" : undefined,
          isRookie: next() < 0.6,
        };
        const a = assessListingTitle(card);
        expect(a.title.length, `seed ${seed}`).toBeLessThanOrEqual(80);
        for (const item of leftOutOfTitle(card, a.title, { codes: false })) {
          exercised += 1;
          const back = titleWithPieceBack(card, a.title, item);
          expect(everyTrim(back).length, `seed ${seed}: "${item}" would fit`).toBeGreaterThan(80);
        }
      }
      // The check is not vacuous.
      expect(exercised).toBeGreaterThan(40);
    });
  });
});

/**
 * NEO-1099 (Jason's ruling 8, NEO-1046): a run of initials loses its periods
 * together, and a tie between trims goes to the initials before the "#".
 */
describe("NEO-1099 a run of initials is one trim", () => {
  const base = { year: "2024", manufacturer: "Topps", setName: "S" } as const;
  const grownTo = (over: Partial<ListingCardInputs>, length: number): ListingCardInputs => {
    const grow = length - uncapped.assessListingTitle({ ...base, ...over } as ListingCardInputs).title.length;
    expect(grow).toBeGreaterThanOrEqual(0);
    return { ...base, ...over, setName: "S".repeat(1 + grow) } as ListingCardInputs;
  };
  const watt = { cardNumber: "", playerNames: ["T.J. Watt"] };

  test("one character over: both periods go, never \"TJ.\"", () => {
    const card = grownTo(watt, 81);
    const a = assessListingTitle(card);
    expect(a.title.endsWith(" TJ Watt")).toBe(true);
    expect(a.title).toHaveLength(79);
    trimmedOnly(card, a);
    // Before NEO-1099 one period at a time.
    expect(assessListingTitle(preNeo1099Inputs(card)).title.endsWith(" TJ. Watt")).toBe(true);
  });

  test("spaced initials go together too", () => {
    const card = grownTo({ cardNumber: "", playerNames: ["T. J. Watt"] }, 81);
    expect(assessListingTitle(card).title.endsWith(" T J Watt")).toBe(true);
  });

  test("a run in a set name and a run in a name are two instances", () => {
    const card = grownTo(watt, 81);
    const a = assessListingTitle({ ...card, setName: `U.S. ${card.setName.slice(5)}` });
    expect(a.title).toContain(" US ");
    expect(a.title.endsWith(" T.J. Watt")).toBe(true);
  });

  test("two over: the initials alone (one change) rather than the \"#\" and a period", () => {
    const card = grownTo({ cardNumber: "12", playerNames: ["T.J. Watt"] }, 82);
    expect(assessListingTitle(card).title.endsWith(" TJ Watt #12")).toBe(true);
    expect(assessListingTitle(preNeo1099Inputs(card)).title.endsWith(" TJ. Watt 12")).toBe(true);
  });

  test("equal savings and changes: the initials before the \"#\" and the \" & \"", () => {
    // Three over: initials + "#", initials + ", " and "#" + " " all take three
    // in two changes.
    const card = grownTo({ cardNumber: "12", playerNames: ["T.J. Watt"], cameoNames: ["Bo Ek"] }, 83);
    const a = assessListingTitle(card);
    expect(a.title.endsWith(" TJ Watt & Bo Ek 12")).toBe(true);
    expect(a.title).toHaveLength(80);
    trimmedOnly(card, a);
  });

  test("a single initial and \"Jr.\" are ordinary periods", () => {
    const card = grownTo({ cardNumber: "", playerNames: ["Michael A. Taylor Jr."] }, 81);
    const a = assessListingTitle(card);
    expect(a.title.endsWith(" Michael A Taylor Jr.")).toBe(true);
    expect(a.title).toHaveLength(80);
  });
});
