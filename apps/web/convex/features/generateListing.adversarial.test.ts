/**
 * NEO-711 adversarial pass — the five small trims and the cut list on the
 * edges the builder's own tests do not reach: periods beside digits, "&"
 * glued to letters, words that merely start with "Jr" or a listed plural, the
 * trims stopping at the first fit, all five put back when they do not fit,
 * the trims switched off on an over-cap title, and a college team with no
 * location.
 *
 *   1  "#" off the card number
 *   2  periods, except a period between two digits
 *   3  the " & " between the card's people becomes ", " (never an " & "
 *      inside a name: Jason, 2026-12-01)
 *   4  ...and that comma goes too
 *   5  the listed plural words, singular, and "Autographed" -> "Autograph",
 *      in the levels' own names only
 *
 * The old trim 5, "Jr", is cut step 13 now, for every generational suffix
 * (Jason, 2026-12-01), and every step from the cameo on moved down one (the
 * cameo 13 -> 14, the whole team 14 -> 15 ... AUTO 25 -> 26).
 *
 * Every test reads as the card's full title (`raw`, the 80-character cap
 * lifted) -> the title it lists with (`shortened`). Every card also checks
 * that Drop Team / Drop Number (quiet) never changes its title.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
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

/** Quiet (Drop Team / Drop Number) changes who waits, never the title. */
function expectQuietKeepsTheTitle(card: ListingCardInputs) {
  const loud = assessListingTitle(card);
  for (const quiet of [{ team: true }, { number: true }, { team: true, number: true }]) {
    const q = assessListingTitle(card, { quiet });
    expect(q.title).toBe(loud.title);
    expect(q.tidyUpSteps).toEqual(loud.tidyUpSteps);
  }
}

/** `card`'s full title is `raw`; the cut list gives `shortened`. */
function shortens(card: ListingCardInputs, raw: string, shortened: string): ListingTitleAssessment {
  expect(uncapped.assessListingTitle(card).title).toBe(raw);
  const a = assessListingTitle(card);
  expect(a.title).toBe(shortened);
  expectQuietKeepsTheTitle(card);
  return a;
}

/** Trims alone: nothing left out, no Tidy Up. */
function trimmedOnly(card: ListingCardInputs, a: ListingTitleAssessment) {
  expect(a.title.length).toBeLessThanOrEqual(80);
  expect(a.dropped).toEqual([]);
  expect(a.tidyUp).toBe(false);
  expect(a.tidyUpSteps).toEqual([]);
  expect(leftOutOfTitle(card, a.title)).toEqual([]);
}

const topps = { year: "2024", manufacturer: "Topps" } as const;

describe("NEO-711 adversarial: a title that already fits is never trimmed", () => {
  it("80 characters exactly: the \"#\", the periods and the \" & \" all stay", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Purple Edition",
      cardNumber: "15",
      playerNames: ["J.T. Realmuto Jr.", "Juan Soto"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Purple Edition J.T. Realmuto Jr. & Juan Soto #15",
      "2024 Topps Chrome Update Series Purple Edition J.T. Realmuto Jr. & Juan Soto #15",
    );
    expect(a.title).toHaveLength(80);
    trimmedOnly(card, a);
  });
});

describe("NEO-711 adversarial: periods beside digits (trim 2)", () => {
  it("\"Vol.2\" loses its period (a letter before it), and the \"#\" goes first", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Purple",
      titleLevels: [{ name: "Vol.2" }],
      cardNumber: "15",
      playerNames: ["Gunnar Henderson"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Purple Vol.2 Gunnar Henderson #15",
      "2024 Topps Chrome Update Series Sapphire Edition Purple Vol2 Gunnar Henderson 15",
    );
    trimmedOnly(card, a);
  });

  // NEO-713 — two over: the "#" and one period of "J.T." (the earlier one)
  // change as many instances as its two periods, and the list prefers the "#".
  it("\"2.0\" in the set keeps its period while \"J.T.\" loses one of its own", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome 2.0 Update Series Sapphire Edition Gold Velvet",
      cardNumber: "27",
      playerNames: ["J.T. Realmuto"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome 2.0 Update Series Sapphire Edition Gold Velvet J.T. Realmuto #27",
      "2024 Topps Chrome 2.0 Update Series Sapphire Edition Gold Velvet JT. Realmuto 27",
    );
    trimmedOnly(card, a);
  });

  // NEO-713 — three over: the "#" and the two periods of "J.T." go; the
  // number's own period stays (the "#" comes first in the list).
  it("a card number ending in a period (\"#1.\") loses the \"#\" and the periods of \"J.T.\", and keeps its own", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Gold Wave Refrac",
      cardNumber: "1.",
      playerNames: ["J.T. Realmuto"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Refrac J.T. Realmuto #1.",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Refrac JT Realmuto 1.",
    );
    trimmedOnly(card, a);
  });
});

describe("NEO-711 adversarial: \"&\" (trims 3 and 4)", () => {
  it("a spaced \"A & G\" in the set is never touched: trims 3 and 4 pass over it, and step 13 takes the \"Jr\"", () => {
    // Jason, 2026-12-01: "The & rule should only apply to players/teams when
    // there are multiples put together it should not apply to the whole
    // title". Read across the whole title, trim 4 would have fit here as
    // "A G"; with one player there is no join, so no trim fits. NEO-711 —
    // "Jr" was trim 5 and is step 13 now, so the "#" stays.
    const card: ListingCardInputs = {
      ...topps,
      setName: "A & G Chrome Update Series Sapphire Edition Gold Wave",
      cardNumber: "15",
      playerNames: ["Ken Griffey Jr."],
    };
    const a = shortens(
      card,
      "2024 Topps A & G Chrome Update Series Sapphire Edition Gold Wave Ken Griffey Jr. #15",
      "2024 Topps A & G Chrome Update Series Sapphire Edition Gold Wave Ken Griffey #15",
    );
    trimmedOnly(card, a);
    // The set's "A & G" is said as it stands, so it is never listed as left out.
    expect(leftOutOfTitle(card, a.title)).not.toContain("A & G");
    expect(leftOutOfTitle(card, a.title)).toEqual([]);
  });

  it("\"R&B\" is never touched while the players' \" & \" becomes \", \"", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "R&B Chrome Update Series Opal Edition Green Ex",
      cardNumber: "",
      playerNames: ["Juan Soto"],
      cameoNames: ["Aaron Judge"],
    };
    const a = shortens(
      card,
      "2024 Topps R&B Chrome Update Series Opal Edition Green Ex Juan Soto & Aaron Judge",
      "2024 Topps R&B Chrome Update Series Opal Edition Green Ex Juan Soto, Aaron Judge",
    );
    trimmedOnly(card, a);
  });

  it("every \" & \" goes at once: three people joined by spaces", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire",
      cardNumber: "15",
      playerNames: ["Juan Soto", "Aaron Judge"],
      cameoNames: ["Shohei Ohtani"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Juan Soto & Aaron Judge & Shohei Ohtani #15",
      "2024 Topps Chrome Update Series Sapphire Juan Soto Aaron Judge Shohei Ohtani #15",
    );
    trimmedOnly(card, a);
  });
});

describe("NEO-711 adversarial: words that only start like a trim", () => {
  // NEO-711 — was "trim 5 runs and passes over it, trim 6 fits": "Jr" is step
  // 13 now, which "Jrue" never triggers, and the plurals are trim 5.
  it("\"Jrue Holiday\" keeps \"Jr\": it is no suffix, and the plural trim fits", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition",
      titleLevels: [{ name: "Jersey Patches" }],
      cardNumber: "JP-1",
      playerNames: ["Jrue Holiday"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Jersey Patches Jrue Holiday #JP-1",
      "2024 Topps Chrome Update Series Sapphire Edition Jersey Patch Jrue Holiday #JP-1",
    );
    trimmedOnly(card, a);
  });

  it("\"Patchesworth\" is not \"Patches\": only \"Relics\" goes singular", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Green",
      titleLevels: [{ name: "Patchesworth Relics" }],
      cardNumber: "PR-1",
      playerNames: ["Juan Soto"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Green Patchesworth Relics Juan Soto #PR-1",
      "2024 Topps Chrome Update Series Sapphire Green Patchesworth Relic Juan Soto PR-1",
    );
    trimmedOnly(card, a);
  });

  it("an upper-case \"AUTOGRAPHS\" goes singular and stays upper case", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Silver",
      titleLevels: [{ name: "AUTOGRAPHS" }],
      cardNumber: "A-15",
      playerNames: ["Juan Soto"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Silver AUTOGRAPHS Juan Soto #A-15",
      "2024 Topps Chrome Update Series Sapphire Edition Silver AUTOGRAPH Juan Soto A-15",
    );
    trimmedOnly(card, a);
  });
});

describe("NEO-711 adversarial: first fit, all put back, none after the list", () => {
  // NEO-711 — five trims now, and the whole team is step 15 (was 14). Step 13
  // drops "Jr." on the way; the refill puts it back once the team is out.
  it("all five together are not enough: all five go back and step 15 takes the team", () => {
    // Every trim has something here ("#", "J.T.", "Jr.", " & ",
    // "Autographs"), together 7 characters; step 13's " Jr." is 4, the team 13.
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Sapphire Edition",
      titleLevels: [{ name: "Autographs" }],
      cardNumber: "A-1",
      playerNames: ["J.T. Realmuto Jr.", "Juan Soto"],
      teamNames: ["Diamondbacks"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Sapphire Edition Autographs J.T. Realmuto Jr. & Juan Soto #A-1 Diamondbacks",
      "2024 Topps Chrome Sapphire Edition Autographs J.T. Realmuto Jr. & Juan Soto #A-1",
    );
    expect(a.dropped).toEqual(["Diamondbacks"]);
    expect(a.tidyUpSteps).toEqual([15]);
  });

  // NEO-711 — number 15 -> 16, first name 20 -> 21; "Jr" goes at step 13.
  it("after a Tidy Up cut the trims are tried again, and it takes all five to fit", () => {
    // Over by 19: the trims (7) fail, step 13 takes " Jr." (4), they fail
    // again, the number (16) goes, they fail again, the last player's first
    // name (21) goes, then all five fit.
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Gold",
      titleLevels: [{ name: "Autographs" }],
      cardNumber: "A-1",
      playerNames: ["J.T. Realmuto Jr.", "Juan Soto"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Autographs J.T. Realmuto Jr. & Juan Soto #A-1",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Autograph JT Realmuto Soto",
    );
    expect(a.dropped).toEqual(["#A-1", "Juan"]);
    expect(a.tidyUpSteps).toEqual([16, 21]);
  });

  // NEO-711 — the last step is 26 (was 25), and step 13 has taken "Jr." (it
  // was a trim, and so put back, before).
  it("over the cap after step 26: no trim stays, and Reprint, VAR, the surnames and /25 are never cut", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Gold Wave Platinum Anniversary",
      titleLevels: [{ name: "Jersey Patches" }],
      cardNumber: "JP-1",
      playerNames: ["J.T. Realmuto Jr.", "Juan Soto"],
      isReprint: true,
      printRun: 25,
      isAutograph: true,
      cardVariation: "Throwback",
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Platinum Anniversary Jersey Patches J.T. Realmuto Jr. & Juan Soto #JP-1 Reprint AUTO /25 Variation: Throwback",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Platinum Anniversary Jersey Patches Realmuto & Soto Reprint /25 VAR",
    );
    expect(a.fits).toBe(false);
    expect(a.tidyUpSteps).toEqual([16, 21, 23, 26]);
  });
});

describe("NEO-711 adversarial: a college team with no location", () => {
  // NEO-711 — the whole team is step 15 (was 14).
  it("has nothing to cut at step 12, so the trims are tried, fail, and the whole team goes at 15", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Gold Wave",
      cardNumber: "15",
      playerNames: ["J.T. Realmuto"],
      teamNames: ["Wolverines"],
      teamSplits: [{ location: "", name: "Wolverines", college: true }],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave J.T. Realmuto #15 Wolverines",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave J.T. Realmuto #15",
    );
    expect(a.dropped).toEqual(["Wolverines"]);
    expect(a.tidyUpSteps).toEqual([15]);
  });

  it("fits by trims: the team stays whole", () => {
    const card: ListingCardInputs = {
      ...topps,
      setName: "Chrome Update Series Sapphire Edition Gold",
      cardNumber: "15",
      playerNames: ["J.T. Realmuto"],
      teamNames: ["Wolverines"],
      teamSplits: [{ location: "", name: "Wolverines", college: true }],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold J.T. Realmuto #15 Wolverines",
      "2024 Topps Chrome Update Series Sapphire Edition Gold JT. Realmuto 15 Wolverines",
    );
    trimmedOnly(card, a);
  });
});

describe("NEO-711 adversarial: the left-out line reads through trims, never past a real loss", () => {
  const fatherSon = (playerNames: string[]): ListingCardInputs => ({
    year: "1991",
    manufacturer: "Upper Deck",
    setName: "Father Son",
    cardNumber: "1",
    playerNames,
  });

  it("father and son: the title names the father once, so the son is left out", () => {
    const card = fatherSon(["Vladimir Guerrero", "Vladimir Guerrero Jr."]);
    expect(leftOutOfTitle(card, "1991 Upper Deck Father Son Vladimir Guerrero #1")).toEqual([
      "Vladimir Guerrero Jr.",
    ]);
  });

  it("father and son: \"Ken Griffey Sr.\" alone leaves out \"Ken Griffey Jr.\"", () => {
    const card = fatherSon(["Ken Griffey Sr.", "Ken Griffey Jr."]);
    expect(leftOutOfTitle(card, "1991 Upper Deck Father Son Ken Griffey Sr. #1")).toEqual([
      "Ken Griffey Jr.",
    ]);
  });

  it("father and son: the generator's trimmed run still says both", () => {
    const card = fatherSon(["Ken Griffey Jr.", "Ken Griffey Sr."]);
    expect(leftOutOfTitle(card, "1991 Upper Deck Father Son Ken Griffey Ken Griffey Sr 1")).toEqual(
      [],
    );
  });

  it("father and son: both said, the son's \"Jr\" dropped (step 13), nothing left out", () => {
    const card = fatherSon(["Vladimir Guerrero", "Vladimir Guerrero Jr."]);
    expect(
      leftOutOfTitle(card, "1991 Upper Deck Father Son Vladimir Guerrero Vladimir Guerrero 1"),
    ).toEqual([]);
  });

  it("a lone Jr player with the Jr dropped (step 13) is still said", () => {
    const card = fatherSon(["Ken Griffey Jr."]);
    expect(leftOutOfTitle(card, "1991 Upper Deck Father Son Ken Griffey 1")).toEqual([]);
  });
});
