/**
 * NEO-711 (Jason, 2026-11-30) — the small trims. They are not steps:
 *
 *   "#"       the "#" off the card number (saves 1)
 *   period    a period, except one between two digits ("1.5" stays) (saves 1)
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
 * "Production order": the order of the list above, "#" first, then periods,
 * then ", " joins, then " " joins, plurals last, and the earliest instance.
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
  // NEO-713 — after the team, two over: the "#" and one period (the earlier).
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
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Green JT. Realmuto 27",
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
