/**
 * NEO-711 (Jason, 2026-11-30): the title cut list as whole-numbered steps, one
 * test each, plus the Tidy Up steps, college teams at step 12, and the
 * per-call quiet steps behind "Drop Team / Drop Number when necessary".
 * NEO-1099 reordered them (26 steps; step 3, a split season's end, has nothing
 * using it yet, so no test).
 *
 * Every step test names the card it builds, the title in full (`raw`, every
 * token in, nothing cut, nothing trimmed) and the title the cut list gives it
 * (`shortened`). Each card is over 80 by exactly what its step frees, too
 * much for the small trims to fix, and carries the token of a LATER step that
 * stays: so the step under test fires, nothing earlier is needed, and the
 * later step is not reached. The raw title comes from the same generator with
 * the 80-character cap lifted (`uncapped`), so it is the real full title.
 * Every such card also checks that quiet (below) leaves its title alone.
 *
 *   1-10, 13, 17   quiet cuts
 *   11, 12         the unnumbered print run and part of a team: listed as left
 *                  out, never Tidy Up
 *   14, 19, 20     Case Hit, SP and RC: listed as left out, never Tidy Up
 *   15, 16, 18,    Tidy Up while still out after the refill (16 and 18 may be
 *   21-26          made quiet by the caller)
 *
 * The steps only the build before NEO-1099 had (a repeated AUTO) are tested on
 * `preNeo864Inputs`.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import {
  assessListingTitle,
  earlierBuildInputs,
  leftOutOfTitle,
  preNeo1099Inputs,
  preNeo864Inputs,
  TIDY_UP_STEP_NUMBER,
  TIDY_UP_STEP_TEAM,
  type ListingCardInputs,
  type ListingTitleAssessment,
} from "./generateListing";
import { generatedTitleTruncatedFlag, titleCutReasonFor } from "./listingInputs";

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

/**
 * D1: quiet never changes a title, a fit, a first name, the box or the steps,
 * only who goes to Tidy Up. Checked on every card this file builds.
 */
function expectQuietKeepsTheTitle(card: ListingCardInputs) {
  const loud = assessListingTitle(card);
  for (const quiet of [{ team: true }, { number: true }, { team: true, number: true }]) {
    const q = assessListingTitle(card, { quiet });
    expect(q.title).toBe(loud.title);
    expect(q.fits).toBe(loud.fits);
    expect(q.firstNameLost).toBe(loud.firstNameLost);
    expect(q.shortNameUsed).toBe(loud.shortNameUsed);
    expect(q.tidyUpSteps).toEqual(loud.tidyUpSteps);
  }
}

/** `card`'s full title is `raw`; the cut list shortens it to `shortened`. */
function shortens(card: ListingCardInputs, raw: string, shortened: string): ListingTitleAssessment {
  expect(uncapped.assessListingTitle(card).title).toBe(raw);
  const a = assessListingTitle(card);
  expect(a.title).toBe(shortened);
  expect(a.title.length).toBeLessThanOrEqual(80);
  expectQuietKeepsTheTitle(card);
  return a;
}

/** A quiet step: nothing listed as left out, no Tidy Up, no box. */
function quiet(a: ListingTitleAssessment) {
  expect(a.dropped).toEqual([]);
  expect(a.tidyUp).toBe(false);
  expect(a.tidyUpSteps).toEqual([]);
  expect(a.coreFits).toBe(true);
}

/**
 * NEO-746 — a real loss that is never Tidy Up (14, 19, 20): `left`
 * is listed as left out, and the card is not sent to Tidy Up.
 */
function leftOut(a: ListingTitleAssessment, left: string[]) {
  expect(a.dropped).toEqual(left);
  expect(a.tidyUp).toBe(false);
  expect(a.tidyUpSteps).toEqual([]);
  expect(a.coreFits).toBe(true);
}

/** A Tidy Up step: `left` listed as left out, and the card goes to Tidy Up at `step`. */
function tidyUp(a: ListingTitleAssessment, step: number, left: string[]) {
  expect(a.dropped).toEqual(left);
  expect(a.tidyUp).toBe(true);
  expect(a.tidyUpSteps).toEqual([step]);
  expect(a.coreFits).toBe(false);
}

describe("NEO-711 the cut list, steps 1-26, one each", () => {
  test("step 1: the other chips (ERR) go first, before Base (2)", () => {
    const card: ListingCardInputs = {
      year: "2023",
      manufacturer: "Topps",
      setName: "Chrome Update Series Sapphire Edition Platinum",
      titleLevels: [{ name: "Base", base: true }],
      cardNumber: "251",
      playerNames: ["Ronald Acuna"],
      otherAttributes: ["ERR"],
    };
    const a = shortens(
      card,
      "2023 Topps Chrome Update Series Sapphire Edition Platinum Base Ronald Acuna #251 ERR",
      "2023 Topps Chrome Update Series Sapphire Edition Platinum Base Ronald Acuna #251",
    );
    quiet(a);
    // The operator's line still names the chip (NEO-693 "List them").
    expect(leftOutOfTitle(card, a.title)).toEqual(["ERR"]);
  });

  test("step 2: Base goes, before AUTO the title already says (old step 4)", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Platinum Autographs",
        titleLevels: [{ name: "Base", base: true }],
        cardNumber: "BA-JH",
        playerNames: ["Jackson Holliday"],
        autographed: "On Card",
        // NEO-904: the current build never adds an AUTO the title already says;
        // this step is the one the build before it (`preNeo864`, which is also
        // before NEO-1099) cut.
        preNeo864: true,
        preNeo1099: true,
      },
      "2024 Topps Chrome Update Series Platinum Autographs Base Jackson Holliday #BA-JH AUTO",
      "2024 Topps Chrome Update Series Platinum Autographs Jackson Holliday #BA-JH AUTO",
    );
    quiet(a);
  });

  test("before NEO-1099, step 3: \"Variation: X\" becomes \"VAR: X\", before AUTO the title already says (4)", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Black Gold Autographs",
        cardNumber: "CA-EC",
        playerNames: ["Elly De La Cruz"],
        autographed: "On Card",
        cardVariation: "Sliding",
        // NEO-904: the current build never adds an AUTO the title already says;
        // this step is the one the build before it (`preNeo864`, which is also
        // before NEO-1099) cut.
        preNeo864: true,
        preNeo1099: true,
      },
      "2024 Topps Chrome Black Gold Autographs Elly De La Cruz #CA-EC AUTO Variation: Sliding",
      "2024 Topps Chrome Black Gold Autographs Elly De La Cruz #CA-EC AUTO VAR: Sliding",
    );
    quiet(a);
  });

  test("before NEO-1099, step 4: AUTO goes when the title already says Autographs, before RC it already says (5)", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Gold Rookie Autographs",
        cardNumber: "RA-JC",
        playerNames: ["Jackson Chourio"],
        autographed: "On Card",
        isRookie: true,
        // NEO-904: the current build never adds an AUTO the title already says;
        // this step is the one the build before it (`preNeo864`, which is also
        // before NEO-1099) cut.
        preNeo864: true,
        preNeo1099: true,
      },
      "2024 Topps Chrome Update Series Gold Rookie Autographs Jackson Chourio #RA-JC AUTO RC",
      "2024 Topps Chrome Update Series Gold Rookie Autographs Jackson Chourio #RA-JC RC",
    );
    quiet(a);
  });

  test("NEO-904 live: step 2 cuts Base alone and AUTO stays", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Gold Wave Prisms",
        titleLevels: [{ name: "Base", base: true }],
        cardNumber: "BA-JH",
        playerNames: ["Jackson Holliday"],
        autographed: "On Card",
      },
      "2024 Topps Chrome Update Series Gold Wave Prisms Base Jackson Holliday #BA-JH AUTO",
      "2024 Topps Chrome Update Series Gold Wave Prisms Jackson Holliday #BA-JH AUTO",
    );
    quiet(a);
  });

  test("NEO-904 live: step 4 turns Variation: into VAR: alone and AUTO stays", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Gold",
        cardNumber: "BA-JH",
        playerNames: ["Jackson Holliday"],
        autographed: "On Card",
        cardVariation: "Sliding",
      },
      "2024 Topps Chrome Update Series Gold Jackson Holliday #BA-JH AUTO Variation: Sliding",
      "2024 Topps Chrome Update Series Gold Jackson Holliday #BA-JH AUTO VAR: Sliding",
    );
    quiet(a);
  });

  test("step 5: RC goes when the title already says Rookie, before RELIC it already says (6)", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Black Gold Rookie Relic",
        cardNumber: "RR-PS",
        playerNames: ["Paul Skenes"],
        isRookie: true,
        isRelic: true,
      },
      "2024 Topps Chrome Update Series Black Gold Rookie Relic Paul Skenes #RR-PS RELIC RC",
      "2024 Topps Chrome Update Series Black Gold Rookie Relic Paul Skenes #RR-PS RELIC",
    );
    quiet(a);
  });

  test("step 6: RELIC goes when the title already says Relic, before the top level's type name (7)", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Sapphire Edition Relic",
        titleLevels: [{ name: "Gold Rush", typeName: "Inserts" }],
        cardNumber: "GR-7",
        playerNames: ["Gunnar Henderson"],
        isRelic: true,
      },
      "2024 Topps Chrome Sapphire Edition Relic Gold Rush Insert Gunnar Henderson #GR-7 RELIC",
      "2024 Topps Chrome Sapphire Edition Relic Gold Rush Insert Gunnar Henderson #GR-7",
    );
    quiet(a);
  });

  test("step 7: the top level's type name (\"Insert\") goes, before the next level's (8)", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series",
        titleLevels: [
          { name: "Future Stars", typeName: "Inserts" },
          { name: "Gold", typeName: "Parallels" },
        ],
        cardNumber: "FS-12",
        playerNames: ["Corbin Carroll"],
      },
      "2024 Topps Chrome Update Series Future Stars Insert Gold Parallel Corbin Carroll #FS-12",
      "2024 Topps Chrome Update Series Future Stars Gold Parallel Corbin Carroll #FS-12",
    );
    quiet(a);
  });

  test("step 8: the next level's type name (\"Parallel\") goes, before the sport (9)", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Panini",
        setName: "Contenders Draft Pick",
        titleLevels: [{ name: "Prizm" }, { name: "Silver", typeName: "Parallels" }],
        cardNumber: "101",
        playerNames: ["Victor Wembanyama"],
        sport: "Basketball",
      },
      "2024 Panini Contenders Draft Pick Prizm Silver Parallel Victor Wembanyama #101 Basketball",
      "2024 Panini Contenders Draft Pick Prizm Silver Victor Wembanyama #101 Basketball",
    );
    quiet(a);
  });

  test("step 9: the sport goes, before the second Rookie (10)", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Gold Wave Platinum",
        cardNumber: "350",
        playerNames: ["Wyatt Langford"],
        isRookie: true,
        sport: "Baseball",
      },
      "2024 Topps Chrome Update Series Gold Wave Platinum Wyatt Langford #350 RC Rookie Baseball",
      "2024 Topps Chrome Update Series Gold Wave Platinum Wyatt Langford #350 RC Rookie",
    );
    quiet(a);
  });

  test("step 10: the second Rookie goes, before part of the team (12)", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Purple",
        cardNumber: "215",
        playerNames: ["Jasson Dominguez"],
        isRookie: true,
        teamNames: ["New York Yankees"],
        teamSplits: [{ location: "New York", name: "Yankees" }],
      },
      "2024 Topps Chrome Update Series Purple Jasson Dominguez #215 RC New York Yankees Rookie",
      "2024 Topps Chrome Update Series Purple Jasson Dominguez #215 RC New York Yankees",
    );
    quiet(a);
  });

  test("step 17: \"Rookie\" becomes \"RC\" in a level's name, before the card number (18): quiet", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Shimmer Wave",
        titleLevels: [{ name: "Rookie Debut" }],
        cardNumber: "RD-4",
        playerNames: ["Evan Carter"],
      },
      "2024 Topps Chrome Update Series Sapphire Shimmer Wave Rookie Debut Evan Carter #RD-4",
      "2024 Topps Chrome Update Series Sapphire Shimmer Wave RC Debut Evan Carter #RD-4",
    );
    quiet(a);
  });

  test("step 12: a team drops its location (\"New York Yankees\" -> \"Yankees\"), before the cameo (15)", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Pink Shimmer",
        cardNumber: "99",
        playerNames: ["Aaron Judge"],
        cameoNames: ["Juan Soto"],
        teamNames: ["New York Yankees"],
        teamSplits: [{ location: "New York", name: "Yankees" }],
      },
      "2024 Topps Chrome Update Series Pink Shimmer Aaron Judge & Juan Soto #99 New York Yankees",
      "2024 Topps Chrome Update Series Pink Shimmer Aaron Judge & Juan Soto #99 Yankees",
    );
    // The title still names the team, so nothing is left out.
    quiet(a);
  });

  test("step 12: a college team drops its mascot (\"Michigan Wolverines\" -> \"Michigan\"), before the cameo (15)", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Bowman",
        setName: "Chrome Update Series Black",
        cardNumber: "BC-9",
        playerNames: ["Jac Caglianone"],
        cameoNames: ["Max Clark"],
        teamNames: ["Michigan Wolverines"],
        teamSplits: [{ location: "Michigan", name: "Wolverines", college: true }],
      },
      "2024 Bowman Chrome Update Series Black Jac Caglianone & Max Clark #BC-9 Michigan Wolverines",
      "2024 Bowman Chrome Update Series Black Jac Caglianone & Max Clark #BC-9 Michigan",
    );
    // The school still names the team: nothing is left out.
    quiet(a);
  });

  // NEO-711 (Jason, 2026-12-01): the old trim 5 ("Jr") widened to every
  // generational suffix, as one cut. Step 13 since NEO-1099.
  test("step 13: \"Jr.\" goes, before the whole team (16): quiet", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Edition Gold Wave",
        cardNumber: "7",
        playerNames: ["Bobby Witt Jr."],
        teamNames: ["Royals"],
      },
      // 83: the trims ("#" and the period) free 2, not enough.
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Bobby Witt Jr. #7 Royals",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Bobby Witt #7 Royals",
    );
    // A dropped suffix is never left out and never Tidy Up.
    quiet(a);
  });

  test("step 13: \"Sr.\" goes the same way", () => {
    const a = shortens(
      {
        year: "1989",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Edition Gold Wave",
        cardNumber: "30",
        playerNames: ["Ken Griffey Sr."],
        teamNames: ["Reds"],
      },
      "1989 Topps Chrome Update Series Sapphire Edition Gold Wave Ken Griffey Sr. #30 Reds",
      "1989 Topps Chrome Update Series Sapphire Edition Gold Wave Ken Griffey #30 Reds",
    );
    quiet(a);
  });

  test("step 13: \"III\" goes the same way", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Bowman",
        setName: "Chrome Update Series Sapphire Gold",
        cardNumber: "BCP-1",
        playerNames: ["Robert Hassell III"],
        teamNames: ["Nationals"],
      },
      // 82: only the "#" trim applies (no period), not enough.
      "2024 Bowman Chrome Update Series Sapphire Gold Robert Hassell III #BCP-1 Nationals",
      "2024 Bowman Chrome Update Series Sapphire Gold Robert Hassell #BCP-1 Nationals",
    );
    quiet(a);
  });

  test("step 13: two players' suffixes go in the one step", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Gold",
        cardNumber: "",
        playerNames: ["Vladimir Guerrero Jr.", "Fernando Tatis Jr."],
        teamNames: ["Padres"],
      },
      // 86: the trims (two periods, the join's ", " and its comma) free 4.
      "2024 Topps Chrome Update Series Gold Vladimir Guerrero Jr. & Fernando Tatis Jr. Padres",
      "2024 Topps Chrome Update Series Gold Vladimir Guerrero & Fernando Tatis Padres",
    );
    quiet(a);
  });

  test("step 13: a cameo's suffix goes too, and the cameo itself stays (15 not reached)", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Edition Gold",
        cardNumber: "",
        playerNames: ["Shohei Ohtani"],
        cameoNames: ["Ken Griffey Jr."],
        teamNames: ["Dodgers"],
      },
      // 84: the trims (the period, the join) free 3.
      "2024 Topps Chrome Update Series Edition Gold Shohei Ohtani & Ken Griffey Jr. Dodgers",
      "2024 Topps Chrome Update Series Edition Gold Shohei Ohtani & Ken Griffey Dodgers",
    );
    quiet(a);
  });

  test("step 13: a cameo whose only cut is its suffix is kept, and nothing is left out or sent to Tidy Up", () => {
    const card: ListingCardInputs = {
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome Update Series Edition Gold",
      cardNumber: "",
      playerNames: ["Shohei Ohtani"],
      cameoNames: ["Ken Griffey Jr."],
      teamNames: ["Dodgers"],
    };
    const a = assessListingTitle(card);
    expect(a.title).toBe("2024 Topps Chrome Update Series Edition Gold Shohei Ohtani & Ken Griffey Dodgers");
    // The cameo stays (step 15 not reached); only its suffix went.
    expect(a.title).toContain("Ken Griffey");
    expect(a.title).not.toMatch(/\bJr\b/);
    expect(a.tidyUpSteps).not.toContain(15);
    // A suffix that went at step 13 is never a loss: not on "Left out", no Tidy Up.
    expect(leftOutOfTitle(card, a.title)).toEqual([]);
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
  });

  test("step 13 is not reached when the title fits, or the trims alone fit it: the suffix stays", () => {
    const fits: ListingCardInputs = {
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome",
      cardNumber: "7",
      playerNames: ["Bobby Witt Jr."],
      teamNames: ["Royals"],
    };
    expect(assessListingTitle(fits).title).toBe("2024 Topps Chrome Bobby Witt Jr. #7 Royals");
    // 81: trim 1 (the "#") fits it, so the loop stops before step 13.
    const a = shortens(
      { ...fits, setName: "Chrome Update Series Sapphire Edition Magenta" },
      "2024 Topps Chrome Update Series Sapphire Edition Magenta Bobby Witt Jr. #7 Royals",
      "2024 Topps Chrome Update Series Sapphire Edition Magenta Bobby Witt Jr. 7 Royals",
    );
    quiet(a);
  });

  // NEO-746 (Jason, 2026-12-06: "Case Hit should not be where it is"): Case
  // Hit, SP / SSP and RC (14, 19, 20 since NEO-1099) are each listed as left
  // out, none sends the card to Tidy Up.
  test("step 14: Case Hit goes, before SP / SSP (19): listed as left out, not Tidy Up", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Edition Gold Wave Black",
        cardNumber: "",
        playerNames: ["Spencer Strider"],
        isCaseHit: true,
      },
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Black Spencer Strider Case Hit",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Black Spencer Strider",
    );
    leftOut(a, ["Case Hit"]);
  });

  test("step 19: SSP goes, before RC (20): listed as left out, not Tidy Up", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Edition Gold Wave Refractor",
        cardNumber: "",
        playerNames: ["Ichiro"],
        shortPrint: "SSP",
        autographed: "On Card",
      },
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Refractor Ichiro AUTO SSP",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Refractor Ichiro AUTO",
    );
    leftOut(a, ["SSP"]);
  });

  test("step 20: RC goes (its second Rookie went at 10): listed as left out, not Tidy Up", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Edition Orange Wave Shimmer",
        cardNumber: "",
        playerNames: ["Ichiro"],
        isRookie: true,
        autographed: "On Card",
      },
      "2024 Topps Chrome Update Series Sapphire Edition Orange Wave Shimmer Ichiro AUTO RC Rookie",
      "2024 Topps Chrome Update Series Sapphire Edition Orange Wave Shimmer Ichiro AUTO",
    );
    leftOut(a, ["RC"]);
  });

  // NEO-711 (Jason, 2026-12-01: "Cameo goes into Tidy Up now"): the first
  // Tidy Up step, 15 since NEO-1099.
  test("step 15: the cameo goes, the first Tidy Up step, before the whole team (16): Tidy Up", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Edition Gold",
        cardNumber: "300",
        playerNames: ["Shohei Ohtani"],
        cameoNames: ["Mookie Betts"],
        teamNames: ["Dodgers"],
      },
      "2024 Topps Chrome Update Series Sapphire Edition Gold Shohei Ohtani & Mookie Betts #300 Dodgers",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Shohei Ohtani #300 Dodgers",
    );
    tidyUp(a, 15, ["Mookie Betts"]);
  });

  test("step 16: the whole team goes, before the card number (18): Tidy Up", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Edition Gold Wave",
        cardNumber: "27",
        playerNames: ["Vladimir Guerrero"],
        teamNames: ["Blue Jays"],
      },
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Vladimir Guerrero #27 Blue Jays",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Vladimir Guerrero #27",
    );
    tidyUp(a, 16, ["Blue Jays"]);
  });

  test("step 18: the card number goes, before \"VAR: X\" -> \"Variation\" (21): Tidy Up", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Gold Wave Black",
        cardNumber: "SSP-44",
        playerNames: ["Juan Soto"],
        cardVariation: "Throwback Uniform",
      },
      "2024 Topps Chrome Update Series Gold Wave Black Juan Soto #SSP-44 Variation: Throwback Uniform",
      // Step 4 made it "VAR: ..." on the way.
      "2024 Topps Chrome Update Series Gold Wave Black Juan Soto VAR: Throwback Uniform",
    );
    tidyUp(a, 18, ["#SSP-44"]);
  });

  test("step 21: \"VAR: X\" -> \"Variation\" when that cut alone fits, before RELIC when Memorabilia is said (22): Tidy Up", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Gold Wave Memorabilia",
        cardNumber: "",
        playerNames: ["Bobby Witt"],
        cardVariation: "Throwback Uniform",
        isRelic: true,
      },
      "2024 Topps Chrome Update Series Gold Wave Memorabilia Bobby Witt RELIC Variation: Throwback Uniform",
      "2024 Topps Chrome Update Series Gold Wave Memorabilia Bobby Witt RELIC Variation",
    );
    tidyUp(a, 21, ["Throwback Uniform"]);
  });

  test("step 22: RELIC goes when the title says Memorabilia, before AUTO (26): Tidy Up", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Black Signature Memorabilia",
        cardNumber: "",
        playerNames: ["Julio Rodriguez"],
        isRelic: true,
        autographed: "On Card",
      },
      "2024 Topps Chrome Update Series Black Signature Memorabilia Julio Rodriguez AUTO RELIC",
      "2024 Topps Chrome Update Series Black Signature Memorabilia Julio Rodriguez AUTO",
    );
    tidyUp(a, 22, ["RELIC"]);
  });

  // NEO-1099 (NEO-1025): a first name always goes before AUTO.
  test("step 23: a first name goes even when the title says Signatures, before AUTO (26): Tidy Up", () => {
    const card: ListingCardInputs = {
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome Update Series Pink Shimmer Sapphire Signatures",
      cardNumber: "",
      playerNames: ["Adley Rutschman"],
      autographed: "On Card",
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Pink Shimmer Sapphire Signatures Adley Rutschman AUTO",
      "2024 Topps Chrome Update Series Pink Shimmer Sapphire Signatures Rutschman AUTO",
    );
    tidyUp(a, 23, ["Adley"]);
    expect(a.firstNameLost).toBe(true);
    // Before NEO-1099, AUTO beside "Signature(s)" went first (old step 23).
    const before = assessListingTitle(preNeo1099Inputs(card));
    expect(before.title).toBe(
      "2024 Topps Chrome Update Series Pink Shimmer Sapphire Signatures Adley Rutschman",
    );
    expect(before.tidyUpSteps).toEqual([23]);
    expect(before.dropped).toEqual(["AUTO"]);
  });

  test("step 23: a first name goes, before RELIC (24): Tidy Up", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Edition Gold Wave Refractor",
        cardNumber: "",
        playerNames: ["Mike Trout"],
        isRelic: true,
      },
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Refractor Mike Trout RELIC",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Refractor Trout RELIC",
    );
    tidyUp(a, 23, ["Mike"]);
    expect(a.firstNameLost).toBe(true);
  });

  test("step 24: RELIC goes, before AUTO (26): Tidy Up", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Edition Orange Wave Shimmer",
        cardNumber: "",
        playerNames: ["Ichiro"],
        isRelic: true,
        autographed: "On Card",
      },
      "2024 Topps Chrome Update Series Sapphire Edition Orange Wave Shimmer Ichiro AUTO RELIC",
      "2024 Topps Chrome Update Series Sapphire Edition Orange Wave Shimmer Ichiro AUTO",
    );
    tidyUp(a, 24, ["RELIC"]);
  });

  test("step 25: \"VAR: X\" -> \"VAR\" when step 21 alone would not fit, before AUTO (26): Tidy Up", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Edition Gold Wave Red",
        cardNumber: "",
        playerNames: ["Ichiro"],
        cardVariation: "Sliding",
        autographed: "On Card",
      },
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Red Ichiro AUTO Variation: Sliding",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Red Ichiro AUTO VAR",
    );
    tidyUp(a, 25, ["Sliding"]);
  });

  test("step 26: AUTO is the last cut, and /N is never cut: Tidy Up", () => {
    const a = shortens(
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Edition Orange Wave Pristine",
        cardNumber: "",
        playerNames: ["Ichiro"],
        autographed: "On Card",
        printRun: 99,
      },
      "2024 Topps Chrome Update Series Sapphire Edition Orange Wave Pristine Ichiro AUTO /99",
      "2024 Topps Chrome Update Series Sapphire Edition Orange Wave Pristine Ichiro /99",
    );
    tidyUp(a, 26, ["AUTO"]);
  });
});

/**
 * NEO-746 (Jason, 2026-12-06: "Case Hit should not be where it is"). A card whose only remaining cut is Case Hit, SP / SSP or RC is not
 * flagged Tidy Up, has no cut reason, and is not kept in Tidy Up, yet the
 * token is still listed as left out ("Left out to fit").
 */
describe("NEO-746 Case Hit, SP and RC never send a card to Tidy Up", () => {
  const cards: Array<[string, ListingCardInputs, string]> = [
    [
      "Case Hit",
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Edition Gold Wave Black",
        cardNumber: "",
        playerNames: ["Spencer Strider"],
        isCaseHit: true,
      },
      "Case Hit",
    ],
    [
      "SP",
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Edition Gold Wave Refractor",
        cardNumber: "",
        playerNames: ["Ichiro"],
        shortPrint: "SP",
        autographed: "On Card",
      },
      "SP",
    ],
    [
      "RC",
      {
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome Update Series Sapphire Edition Orange Wave Shimmer",
        cardNumber: "",
        playerNames: ["Ichiro"],
        isRookie: true,
        autographed: "On Card",
      },
      "RC",
    ],
  ];

  test.each(cards)("%s is the only cut: listed as left out, never Tidy Up", (_name, card, token) => {
    const a = assessListingTitle(card);
    expect(a.title).not.toMatch(new RegExp(`\\b${token}\\b`));
    expect(a.fits).toBe(true);
    expect(a.tidyUp).toBe(false);
    expect(a.tidyUpSteps).toEqual([]);
    expect(a.coreFits).toBe(true);
    // Still a real loss: the left-out line and the assessment both name it.
    expect(a.dropped).toEqual([token]);
    expect(leftOutOfTitle(card, a.title)).toEqual([token]);
    // Not kept in Tidy Up: no flag on the stored title, no cut reason.
    expect(generatedTitleTruncatedFlag(a)).toBeUndefined();
    expect(titleCutReasonFor(card, a, a.title)).toBeUndefined();
  });
});

describe("NEO-711 college teams at step 12", () => {
  const michigan = { location: "Michigan", name: "Wolverines", college: true };
  const card: ListingCardInputs = {
    year: "2024",
    manufacturer: "Bowman",
    setName: "Chrome Update Series Sapphire Black",
    cardNumber: "BC-9",
    playerNames: ["Jac Caglianone"],
    teamNames: ["Michigan Wolverines"],
  };
  const raw = "2024 Bowman Chrome Update Series Sapphire Black Jac Caglianone #BC-9 Michigan Wolverines";

  test("college: the school stays, the mascot goes", () => {
    const a = shortens(
      { ...card, teamSplits: [michigan] },
      raw,
      "2024 Bowman Chrome Update Series Sapphire Black Jac Caglianone #BC-9 Michigan",
    );
    quiet(a);
  });

  test("the same team, not college, drops its location instead", () => {
    const a = shortens(
      { ...card, teamSplits: [{ ...michigan, college: false }] },
      raw,
      "2024 Bowman Chrome Update Series Sapphire Black Jac Caglianone #BC-9 Wolverines",
    );
    quiet(a);
  });

  test("a college team with no split has nothing to cut at 12: it can only go whole (16)", () => {
    const a = shortens(
      { ...card, teamSplits: [] },
      raw,
      "2024 Bowman Chrome Update Series Sapphire Black Jac Caglianone #BC-9",
    );
    tidyUp(a, 16, ["Michigan Wolverines"]);
  });

  test("when the school alone does not fit either, the whole team goes (16)", () => {
    const a = shortens(
      { ...card, setName: "Chrome Update Series Sapphire Edition Black Gold", teamSplits: [michigan] },
      "2024 Bowman Chrome Update Series Sapphire Edition Black Gold Jac Caglianone #BC-9 Michigan Wolverines",
      // The number is cut (18) and comes back without its "#" once the team is out.
      "2024 Bowman Chrome Update Series Sapphire Edition Black Gold Jac Caglianone BC-9",
    );
    tidyUp(a, 16, ["Michigan Wolverines"]);
  });

  test("a title naming the school, or the mascot, still names the team", () => {
    const inputs = { ...card, teamSplits: [michigan] };
    const head = "2024 Bowman Chrome Update Series Sapphire Black Jac Caglianone #BC-9";
    expect(leftOutOfTitle(inputs, `${head} Michigan`)).toEqual([]);
    expect(leftOutOfTitle(inputs, `${head} Wolverines`)).toEqual([]);
    expect(leftOutOfTitle(inputs, head)).toEqual(["Michigan Wolverines"]);
  });
});

/**
 * Contract C1: `assessListingTitle(inputs, { quiet })`. "Drop Team when
 * necessary" makes step 16 quiet, "Drop Number when necessary" step 18. Quiet
 * changes who goes to Tidy Up, never the title.
 */
describe("NEO-711 quiet steps 16 and 18", () => {
  const teamOnly: ListingCardInputs = {
    year: "2024",
    manufacturer: "Topps",
    setName: "Chrome Update Series Sapphire Edition Gold Wave",
    cardNumber: "27",
    playerNames: ["Vladimir Guerrero"],
    teamNames: ["Blue Jays"],
  };
  const numberOnly: ListingCardInputs = {
    year: "2024",
    manufacturer: "Topps",
    setName: "Chrome Update Series Gold Wave Black",
    cardNumber: "SSP-44",
    playerNames: ["Juan Soto"],
    cardVariation: "Throwback Uniform",
  };
  const both: ListingCardInputs = {
    year: "2024",
    manufacturer: "Topps",
    setName: "Chrome Update Series Sapphire Edition Gold Wave Black",
    cardNumber: "SSP-44",
    playerNames: ["Juan Soto"],
    teamNames: ["Blue Jays"],
  };

  test("the steps are 16 and 18", () => {
    expect(TIDY_UP_STEP_TEAM).toBe(16);
    expect(TIDY_UP_STEP_NUMBER).toBe(18);
  });

  test("Drop Team: a card that lost only its team leaves Tidy Up; its title does not change", () => {
    const loud = assessListingTitle(teamOnly);
    const q = assessListingTitle(teamOnly, { quiet: { team: true } });
    expect(q.title).toBe("2024 Topps Chrome Update Series Sapphire Edition Gold Wave Vladimir Guerrero #27");
    expect(q.title).toBe(loud.title);
    expect(q.tidyUpSteps).toEqual([16]);
    expect(q.tidyUp).toBe(false);
    expect(q.coreFits).toBe(true);
    expect(q.dropped).toEqual([]);
    expect(generatedTitleTruncatedFlag(q)).toBeUndefined();
    expect(generatedTitleTruncatedFlag(loud)).toBe(true);
    // Drop Number does nothing for it.
    expect(assessListingTitle(teamOnly, { quiet: { number: true } }).tidyUp).toBe(true);
  });

  test("Drop Number: a card that lost only its number leaves Tidy Up; its title does not change", () => {
    const q = assessListingTitle(numberOnly, { quiet: { number: true } });
    expect(q.title).toBe("2024 Topps Chrome Update Series Gold Wave Black Juan Soto VAR: Throwback Uniform");
    expect(q.tidyUpSteps).toEqual([18]);
    expect(q.tidyUp).toBe(false);
    expect(q.coreFits).toBe(true);
    expect(q.dropped).toEqual([]);
    expect(assessListingTitle(numberOnly, { quiet: { team: true } }).tidyUp).toBe(true);
  });

  test("a card that lost both leaves only when both are on", () => {
    const loud = shortens(
      both,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Black Juan Soto #SSP-44 Blue Jays",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Black Juan Soto",
    );
    expect(loud.tidyUpSteps).toEqual([16, 18]);
    expect(loud.dropped).toEqual(["Blue Jays", "#SSP-44"]);
    const team = assessListingTitle(both, { quiet: { team: true } });
    expect(team.tidyUp).toBe(true);
    expect(team.dropped).toEqual(["#SSP-44"]);
    const number = assessListingTitle(both, { quiet: { number: true } });
    expect(number.tidyUp).toBe(true);
    expect(number.dropped).toEqual(["Blue Jays"]);
    const bothOn = assessListingTitle(both, { quiet: { team: true, number: true } });
    expect(bothOn.tidyUp).toBe(false);
    expect(bothOn.coreFits).toBe(true);
    expect(bothOn.dropped).toEqual([]);
    expect(bothOn.title).toBe(loud.title);
  });

  test("any other Tidy Up step still sends the card, quiet or not", () => {
    const card: ListingCardInputs = {
      ...both,
      setName: "Chrome Update Series Sapphire Edition Gold Wave Black Pink",
      cameoNames: ["Mookie Betts"],
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Black Pink Juan Soto & Mookie Betts #SSP-44 Blue Jays",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Black Pink Juan Soto",
    );
    expect(a.tidyUpSteps).toEqual([15, 16, 18]);
    expect(a.dropped).toEqual(["Mookie Betts", "Blue Jays", "#SSP-44"]);
    expect(a.tidyUp).toBe(true);
    const q = assessListingTitle(card, { quiet: { team: true, number: true } });
    expect(q.tidyUpSteps).toEqual([15, 16, 18]);
    expect(q.tidyUp).toBe(true);
    expect(q.coreFits).toBe(false);
    expect(q.dropped).toEqual(["Mookie Betts"]);
  });

  // NEO-746: Case Hit (14) is never Tidy Up: with the team and the number
  // cut too it is listed beside them, but only 16 and 18 are Tidy Up steps, so
  // making both quiet leaves the card out of Tidy Up.
  test("Case Hit cut beside the team and the number is listed, but is never a Tidy Up step", () => {
    const card: ListingCardInputs = {
      ...both,
      setName: "Chrome Update Series Sapphire Edition Gold Wave Black Pink",
      isCaseHit: true,
    };
    const a = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Black Pink Juan Soto #SSP-44 Case Hit Blue Jays",
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Black Pink Juan Soto",
    );
    expect(a.tidyUpSteps).toEqual([16, 18]);
    expect(a.dropped).toEqual(["Blue Jays", "#SSP-44", "Case Hit"]);
    expect(a.tidyUp).toBe(true);
    const q = assessListingTitle(card, { quiet: { team: true, number: true } });
    expect(q.tidyUpSteps).toEqual([16, 18]);
    expect(q.tidyUp).toBe(false);
    expect(q.coreFits).toBe(true);
    expect(q.dropped).toEqual(["Case Hit"]);
  });

  test("a box title missing only its team is released by Drop Team (the box choice itself does not move)", () => {
    const card: ListingCardInputs = {
      ...teamOnly,
      teamNames: ["Toronto Blue Jays Baseball Club Of Ontario Canada"],
      setShortName: "2024 Topps Chrome Update",
    };
    const loud = shortens(
      card,
      "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Vladimir Guerrero #27 Toronto Blue Jays Baseball Club Of Ontario Canada",
      "2024 Topps Chrome Update Vladimir Guerrero #27",
    );
    expect(loud.shortNameUsed).toBe(true);
    expect(loud.dropped).toEqual(["Toronto Blue Jays Baseball Club Of Ontario Canada"]);
    expect(generatedTitleTruncatedFlag(loud)).toBe(true);
    const q = assessListingTitle(card, { quiet: { team: true } });
    expect(q.shortNameUsed).toBe(true);
    expect(q.title).toBe(loud.title);
    expect(q.dropped).toEqual([]);
    expect(q.tidyUp).toBe(false);
    // Built from the box, so `coreFits` stays false; the flag reads the box
    // version's left-out list, which quiet has emptied (NEO-645).
    expect(q.coreFits).toBe(false);
    expect(generatedTitleTruncatedFlag(q)).toBeUndefined();
  });

  test("a card that went to Tidy Up for nothing has no steps, quiet or not", () => {
    const fits: ListingCardInputs = { ...teamOnly, setName: "Chrome" };
    expect(assessListingTitle(fits).tidyUpSteps).toEqual([]);
    expect(assessListingTitle(fits, { quiet: { team: true, number: true } })).toEqual(
      assessListingTitle(fits),
    );
  });

  test("invariant: quiet never changes a title (every `shortens` card checks it too)", () => {
    for (const card of [teamOnly, numberOnly, both, { ...teamOnly, setShortName: "Box Set" }]) {
      expectQuietKeepsTheTitle(card);
    }
  });
});

/**
 * NEO-1099: Jason's rulings on real cards. Each pins the title as it is built
 * now, and that the title production wrote before is still recognised as the
 * builder's own. The card's name is its players, as these cards are stored.
 */
describe("NEO-1099 real cards", () => {
  const nfl = (location: string, name: string) => ({
    teamNames: [`${location} ${name}`],
    teamSplits: [{ location, name }],
  });
  const card = (over: Partial<ListingCardInputs> & { playerNames: string[]; cardNumber: string }) => ({
    year: "2026",
    manufacturer: "Topps",
    sport: "Football",
    subjectName: over.playerNames.join(" & "),
    ...over,
  });
  const insert = (name: string, typeName = "Inserts") => ({ name, typeName });

  const cases: Array<[string, ListingCardInputs, string, string]> = [
    [
      "RC outlasts the team",
      card({
        setName: "Topps Holiday",
        titleLevels: [insert("Chrome Orange Sparkle Refractor", "Parallel")],
        playerNames: ["Taylen Green"],
        cardNumber: "158",
        printRun: 25,
        isRookie: true,
        ...nfl("Cleveland", "Browns"),
      }),
      "2026 Topps Holiday Chrome Orange Sparkle Refractor Taylen Green #158 /25 RC",
      "2026 Topps Holiday Chrome Orange Sparkle Refractor Taylen Green #158 /25 Browns",
    ],
    [
      "RC and SSP outlast the team, and the number keeps its \"#\"",
      card({
        setName: "Topps Holiday",
        titleLevels: [insert("Stocking Stuffer Gingerbread Man")],
        playerNames: ["Fernando Mendoza"],
        cardNumber: "151",
        shortPrint: "SSP",
        isRookie: true,
        ...nfl("Las Vegas", "Raiders"),
      }),
      "2026 Topps Holiday Stocking Stuffer Gingerbread Man Fernando Mendoza #151 RC SSP",
      "2026 Topps Holiday Stocking Stuffer Gingerbread Man Fernando Mendoza 151 Raiders",
    ],
    [
      "\"Rookie\" stays in the insert's name once the team is gone",
      card({
        setName: "Topps Midnight",
        titleLevels: [insert("Rookie Horizon Signatures")],
        playerNames: ["Fernando Mendoza"],
        cardNumber: "RHS-FM",
        isAutograph: true,
        isRookie: true,
        ...nfl("Las Vegas", "Raiders"),
      }),
      // Ruling 13: "Insert" would cost the "#" and the "s", so it goes.
      "2026 Topps Midnight Rookie Horizon Signatures Fernando Mendoza #RHS-FM AUTO",
      "2026 Topps Midnight RC Horizon Signatures Fernando Mendoza #RHS-FM AUTO Raiders",
    ],
    [
      "a generational suffix goes before the team",
      card({
        setName: "Topps Chrome NSCC",
        titleLevels: [insert("National Annual Refractor", "Parallel")],
        playerNames: ["Luther Burden III"],
        cardNumber: "NFL-31",
        printRun: 26,
        ...nfl("Chicago", "Bears"),
      }),
      "2026 Topps Chrome NSCC National Annual Refractor Luther Burden #NFL-31 /26 Bears",
      "2026 Topps Chrome NSCC National Annual Refractor Luther Burden #NFL-31 /26 Bears",
    ],
    [
      "a first name goes before AUTO, though the set says Signature",
      card({
        manufacturer: "Bowman",
        setName: "Bowman University Signature",
        setShortName: "2026 Bowman U Signature Chrome Orange Refractor",
        titleLevels: [insert("Chrome Autographs"), insert("Orange Refractor", "Parallel")],
        playerNames: ["Jaron-Keawe Sagapolutele"],
        cardNumber: "BCA-JKS",
        printRun: 25,
        isAutograph: true,
        teamNames: ["California Golden Bears"],
        teamSplits: [{ location: "California", name: "Golden Bears", college: true }],
      }),
      "2026 Bowman U Signature Chrome Orange Refractor Sagapolutele #BCA-JKS AUTO /25",
      "2026 Bowman U Signature Chrome Orange Refractor Jaron-Keawe Sagapolutele /25",
    ],
    [
      "initials lose their periods together",
      card({
        setName: "Topps Inception",
        titleLevels: [insert("Aqua", "Parallel")],
        playerNames: ["T.J. Watt"],
        cardNumber: "129",
        printRun: 75,
        ...nfl("Pittsburgh", "Steelers"),
      }),
      // Ruling 13: "Parallel" would cost the periods, so it goes and they stay.
      "2026 Topps Inception Aqua T.J. Watt #129 /75 Pittsburgh Steelers Football",
      "2026 Topps Inception Aqua Parallel TJ. Watt 129 /75 Pittsburgh Steelers Football",
    ],
    [
      "a variation that says Variation takes no label",
      card({
        setName: "Topps Chrome",
        titleLevels: [{ name: "Base", base: true }],
        playerNames: ["Fernando Mendoza"],
        cardNumber: "301",
        isVariation: true,
        cardVariation: "Image Variation",
        shortPrint: "SP",
        isRookie: true,
        ...nfl("Las Vegas", "Raiders"),
      }),
      "2026 Topps Chrome Fernando Mendoza #301 Image Variation RC SP Las Vegas Raiders",
      "2026 Topps Chrome Fernando Mendoza 301 VAR: Image Variation RC SP Raiders Rookie",
    ],
  ];

  test.each(cases)("%s", (_name, inputs, now, before) => {
    expect(assessListingTitle(inputs).title).toBe(now);
    expect(now.length).toBeLessThanOrEqual(80);
    expect(assessListingTitle(preNeo1099Inputs(inputs)).title).toBe(before);
    expect(earlierBuildInputs(inputs).map((b) => assessListingTitle(b).title)).toContain(before);
  });

  test("every earlier form is built by the old table, and preNeo864 implies it", () => {
    for (const [, inputs] of cases) {
      for (const form of earlierBuildInputs(inputs)) expect(form.preNeo1099).toBe(true);
      expect(preNeo864Inputs(inputs).preNeo1099).toBe(true);
      expect(inputs.preNeo1099).toBeUndefined();
    }
  });

  test("an \"NNO\" card's old title, \"#NNO\" included, is still recognised", () => {
    const [, green] = cases[0];
    const numberless = { ...green, cardNumber: "NNO" };
    const titles = earlierBuildInputs(numberless).map((b) => assessListingTitle(b).title);
    expect(titles.some((t) => t.includes("#NNO") && t.includes("Browns"))).toBe(true);
  });
});

/**
 * NEO-746 and NEO-1099: losing only SP or RC never sends a card to Tidy Up;
 * losing its team does.
 */
describe("NEO-1099 what sends a card to Tidy Up", () => {
  const head = "2024 Topps Chrome Update Series Sapphire Edition Gold Wave Refractor";
  const base: ListingCardInputs = {
    year: "2024",
    manufacturer: "Topps",
    setName: "Chrome Update Series Sapphire Edition Gold Wave Refractor",
    cardNumber: "",
    playerNames: ["Ichiro"],
  };

  test.each([
    ["RC", { isRookie: true, autographed: "On Card" }],
    ["SP", { shortPrint: "SP", autographed: "On Card" }],
  ])("a card that lost only %s is not in Tidy Up", (token, over) => {
    const a = assessListingTitle({ ...base, ...over });
    expect(a.title).toBe(`${head} Ichiro AUTO`);
    expect(a.dropped).toEqual([token]);
    expect(a.tidyUp).toBe(false);
    expect(a.tidyUpSteps).toEqual([]);
  });

  test("a card that lost its team is, and its RC stays", () => {
    const a = assessListingTitle({ ...base, isRookie: true, teamNames: ["Seattle Mariners"] });
    expect(a.title).toBe(`${head} Ichiro RC`);
    expect(a.dropped).toEqual(["Seattle Mariners"]);
    expect(a.tidyUp).toBe(true);
    expect(a.tidyUpSteps).toEqual([TIDY_UP_STEP_TEAM]);
  });
});

/** NEO-1099 (NEO-1015): a variation name that says "Variation(s)". */
describe("NEO-1099 a variation that says Variation", () => {
  const card: ListingCardInputs = {
    year: "2024",
    manufacturer: "Topps",
    setName: "Topps Chrome",
    cardNumber: "30",
    playerNames: ["Bo Nix"],
    isVariation: true,
  };

  test.each(["Image Variation", "Photo Variations", "Variation"])("\"%s\" prints bare", (name) => {
    const a = assessListingTitle({ ...card, cardVariation: name });
    expect(a.title).toBe(`2024 Topps Chrome Bo Nix #30 ${name}`);
    expect(a.dropped).toEqual([]);
    expect(leftOutOfTitle({ ...card, cardVariation: name }, a.title)).toEqual([]);
  });

  test("a name that only starts like it keeps its label", () => {
    expect(assessListingTitle({ ...card, cardVariation: "Variational Art" }).title).toBe(
      "2024 Topps Chrome Bo Nix #30 Variation: Variational Art",
    );
  });

  test("too long, it comes down to \"Variation\" and then \"VAR\", never \"VAR: <name>\"", () => {
    const long = { ...card, cardVariation: "Wearing Sunglasses Image Variation", cardNumber: "" };
    const at = (filler: number) =>
      assessListingTitle({ ...long, setName: `Topps Chrome ${"X".repeat(filler)}` }).title;
    for (let filler = 1; filler <= 60; filler += 1) expect(at(filler)).not.toContain("VAR:");
    expect(at(30)).toMatch(/ Bo Nix Variation$/);
    expect(at(60)).toMatch(/ Nix VAR$/);
  });
});
