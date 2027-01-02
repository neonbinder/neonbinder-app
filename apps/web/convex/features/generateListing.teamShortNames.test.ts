/**
 * NEO-852 — a team row's ordered `titleShortNames` at title step 12.
 *
 * A non-empty list REPLACES the automatic short form (the nickname, or a
 * college team's school): the cut sets the shortest listed name, the refill
 * tries the whole name and then each listed name in the OPERATOR's order, and a
 * short name restored is only part of the team back, so the repeats (AUTO, RC,
 * RELIC) stay held back. An absent or empty list is exactly what it was.
 *
 * Every title below is the generator's exact output. Set "Fan Stars League PL
 * Promo V1", maker Bandai, year 2026 (the plan's section 7 fixtures).
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  leftOutOfTitle,
  type ListingCardInputs,
  type ListingTeamSplit,
} from "./generateListing";

const EAGLES = "Tohoku Rakuten Golden Eagles";
const GIANTS = "Yomiuri Giants";
const NISHIGUCHI = "2026 Bandai Fan Stars League PL Promo V1 Naoto Nishiguchi #BBP01-074";

const base: ListingCardInputs = {
  year: "2026",
  manufacturer: "Bandai",
  setName: "Fan Stars League PL Promo V1",
  playerNames: ["Naoto Nishiguchi"],
  cardNumber: "BBP01-074",
};

/** An unsplit team (blank Location) carrying a list: the form `titleSplitOfTeam` builds. */
const listed = (name: string, titleShortNames: string[]): ListingTeamSplit => ({
  location: "",
  name,
  titleShortNames,
});

const eagles = (splits?: ListingTeamSplit[]): ListingCardInputs => ({
  ...base,
  sport: "Baseball",
  teamNames: [EAGLES],
  ...(splits ? { teamSplits: splits } : {}),
});

/** Pads the set name so the FULL (uncut) title is exactly `fullLength`. */
function atFullLength(
  inputs: Omit<ListingCardInputs, "setName"> & { setTail?: string },
  fullLength: number,
): ListingCardInputs {
  const { setTail, ...rest } = inputs;
  const build = (pad: string) => ({ ...rest, setName: [pad, setTail].filter(Boolean).join(" ") });
  const shortest = assessListingTitle(build("S")).title;
  return build("S".padEnd(1 + fullLength - shortest.length, "x"));
}

describe("Nishiguchi — an NPB team with no Location", () => {
  test("a list [Rakuten Eagles, Eagles] puts the team back as Eagles: nothing left out, no Tidy Up", () => {
    const inputs = eagles([listed(EAGLES, ["Rakuten Eagles", "Eagles"])]);
    const a = assessListingTitle(inputs);
    expect(a.title).toBe(`${NISHIGUCHI} Eagles`);
    expect(a.title).toHaveLength(75);
    expect(a.fits).toBe(true);
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
    expect(a.tidyUpSteps).toEqual([]);
    expect(leftOutOfTitle(inputs, a.title)).toEqual([]);
  });

  test("with no list the team goes at step 16 and the title falls back to the sport word", () => {
    const a = assessListingTitle(eagles());
    expect(a.title).toBe(`${NISHIGUCHI} Baseball`);
    expect(a.dropped).toEqual([EAGLES]);
    expect(a.tidyUp).toBe(true);
    expect(a.tidyUpSteps).toEqual([16]);
  });

  test("an unsplit team with no list entry in teamSplits behaves as no list", () => {
    expect(assessListingTitle(eagles([{ location: "", name: EAGLES }])).title).toBe(
      assessListingTitle(eagles()).title,
    );
  });

  test("a Location split with a list: the list, not the nickname, is what the title says", () => {
    const withList = assessListingTitle(
      eagles([
        { location: "Tohoku", name: "Rakuten Golden Eagles", titleShortNames: ["Rakuten Eagles", "Eagles"] },
      ]),
    );
    expect(withList.title).toBe(`${NISHIGUCHI} Eagles`);
    const noList = assessListingTitle(
      eagles([{ location: "Tohoku", name: "Rakuten Golden Eagles" }]),
    );
    expect(noList.title).toBe(`${NISHIGUCHI} Baseball`);
  });
});

describe("Bernardo Silva — a split soccer club", () => {
  const silva: ListingCardInputs = {
    ...base,
    playerNames: ["Bernardo Silva"],
    cardNumber: "PLP01-014",
    sport: "Soccer",
    teamNames: ["Manchester City"],
  };
  const head = "2026 Bandai Fan Stars League PL Promo V1 Bernardo Silva #PLP01-014";

  test("a list [Man City] ends the title on Man City", () => {
    const a = assessListingTitle({
      ...silva,
      teamSplits: [{ location: "Manchester", name: "City", titleShortNames: ["Man City"] }],
    });
    expect(a.title).toBe(`${head} Man City`);
    expect(a.title).toHaveLength(75);
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
  });

  test("with no list it is the automatic nickname plus the sport word", () => {
    const a = assessListingTitle({ ...silva, teamSplits: [{ location: "Manchester", name: "City" }] });
    expect(a.title).toBe(`${head} City Soccer`);
    expect(a.title).toHaveLength(78);
  });
});

describe("the operator's order, never the length", () => {
  // Full title 90 over: both "Rakuten Eagles" (76) and "Eagles" (68) fit.
  const at90 = (list: string[]) =>
    atFullLength(
      { year: "2001", cardNumber: "7", playerNames: ["Ichiro"], teamNames: [EAGLES], teamSplits: [listed(EAGLES, list)] },
      90,
    );
  const head = "2001 Sxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx Ichiro #7";

  test("[Rakuten Eagles, Eagles] keeps the longer name that fits", () => {
    expect(assessListingTitle(at90(["Rakuten Eagles", "Eagles"])).title).toBe(`${head} Rakuten Eagles`);
  });

  test("[Eagles, Rakuten Eagles] keeps Eagles although Rakuten Eagles would fit too", () => {
    const a = assessListingTitle(at90(["Eagles", "Rakuten Eagles"]));
    expect(a.title).toBe(`${head} Eagles`);
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
  });

  test("when only the shorter name fits, the list's first entry is skipped for the second", () => {
    // 96 over, "Rakuten Eagles" (the first entry) no longer fits.
    const inputs = atFullLength(
      { year: "2001", cardNumber: "7", playerNames: ["Ichiro"], teamNames: [EAGLES], teamSplits: [listed(EAGLES, ["Rakuten Eagles", "Eagles"])] },
      96,
    );
    const a = assessListingTitle(inputs);
    expect(a.title.endsWith(" Ichiro #7 Eagles")).toBe(true);
    expect(a.title).toHaveLength(74);
    expect(a.dropped).toEqual([]);
  });

  test("a name as long as the whole name is never a short name", () => {
    const a = assessListingTitle(eagles([listed(EAGLES, [EAGLES])]));
    expect(a.title).toBe(`${NISHIGUCHI} Baseball`);
    expect(a.dropped).toEqual([EAGLES]);
  });
});

describe("an unsplit team that has a list", () => {
  const giants: ListingCardInputs = { ...base, sport: "Baseball", teamNames: [GIANTS] };

  test("unsplit Yomiuri Giants with no list is dropped at step 16", () => {
    const a = assessListingTitle(giants);
    expect(a.title).toBe(`${NISHIGUCHI} Baseball`);
    expect(a.dropped).toEqual([GIANTS]);
    expect(a.tidyUpSteps).toEqual([16]);
  });

  test("with the list [Giants] it ends on Giants", () => {
    const a = assessListingTitle({ ...giants, teamSplits: [listed(GIANTS, ["Giants"])] });
    expect(a.title).toBe(`${NISHIGUCHI} Giants`);
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
  });
});

describe("two teams on one card", () => {
  const two = (splits?: ListingTeamSplit[]): ListingCardInputs => ({
    ...base,
    setName: "Fan Stars League",
    teamNames: [EAGLES, GIANTS],
    ...(splits ? { teamSplits: splits } : {}),
  });

  test("each team is said by its own list, in the card's team order", () => {
    const a = assessListingTitle(
      two([listed(EAGLES, ["Rakuten Eagles", "Eagles"]), listed(GIANTS, ["Giants"])]),
    );
    expect(a.title).toBe("2026 Bandai Fan Stars League Naoto Nishiguchi #BBP01-074 Rakuten Eagles Giants");
    expect(a.title).toHaveLength(78);
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
  });

  test("with no lists the last team is dropped first", () => {
    const a = assessListingTitle(two());
    expect(a.title).toBe("2026 Bandai Fan Stars League Naoto Nishiguchi #BBP01-074 Yomiuri Giants");
    expect(a.dropped).toEqual([EAGLES]);
    expect(a.tidyUpSteps).toEqual([16]);
  });

  test("when only one team's short form fits, the other goes at step 16 and is reported", () => {
    const a = assessListingTitle({
      ...two([listed(EAGLES, ["Rakuten Eagles", "Eagles"]), listed(GIANTS, ["Giants"])]),
      setName: base.setName,
    });
    expect(a.title).toBe(`${NISHIGUCHI} Eagles`);
    expect(a.dropped).toEqual([GIANTS]);
    expect(a.tidyUpSteps).toEqual([16]);
  });
});

describe("a college team with a list", () => {
  const michigan = (titleShortNames?: string[]): ListingCardInputs => ({
    ...base,
    sport: "Football",
    teamNames: ["Michigan Wolverines"],
    teamSplits: [
      { location: "Michigan", name: "Wolverines", college: true, ...(titleShortNames ? { titleShortNames } : {}) },
    ],
  });

  test("with no list the school stands for the team", () => {
    expect(assessListingTitle(michigan()).title).toBe(`${NISHIGUCHI} Michigan`);
  });

  test("the list replaces the school form: [Wolverines] says the mascot", () => {
    const a = assessListingTitle(michigan(["Wolverines"]));
    expect(a.title).toBe(`${NISHIGUCHI} Wolverines`);
    expect(a.dropped).toEqual([]);
  });

  test("[UM, Wolverines] says UM, the first entry that fits, not the school", () => {
    expect(assessListingTitle(michigan(["UM", "Wolverines"])).title).toBe(`${NISHIGUCHI} UM Football`);
  });
});

describe("no listed name fits", () => {
  test("the team goes at step 16 exactly as it does without a list", () => {
    // "Rakuten Golden Eagles" is shorter than the whole name but 90 long here.
    const a = assessListingTitle(eagles([listed(EAGLES, ["Rakuten Golden Eagles"])]));
    expect(a.title).toBe(`${NISHIGUCHI} Baseball`);
    expect(a.dropped).toEqual([EAGLES]);
    expect(a.tidyUp).toBe(true);
    expect(a.tidyUpSteps).toEqual([16]);
    expect(a.title).toBe(assessListingTitle(eagles()).title);
  });
});

describe("a team the variation already said (a latent team)", () => {
  const latent = (splits?: ListingTeamSplit[]): ListingCardInputs => ({
    year: "2026",
    manufacturer: "Bandai",
    setName: "Fan Stars League PL",
    playerNames: ["Naoto Nishiguchi"],
    cardNumber: "BBP01-074",
    sport: "Baseball",
    isVariation: true,
    cardVariation: EAGLES,
    teamNames: [EAGLES],
    ...(splits ? { teamSplits: splits } : {}),
  });

  test("with no list the title closes on the sport word", () => {
    const a = assessListingTitle(latent());
    expect(a.title).toBe("2026 Bandai Fan Stars League PL Naoto Nishiguchi #BBP01-074 Variation Baseball");
    expect(a.tidyUpSteps).toEqual([21]);
  });

  test("with a list the refill offers the listed names too, in order", () => {
    const a = assessListingTitle(latent([listed(EAGLES, ["Rakuten Eagles", "Eagles"])]));
    expect(a.title).toBe("2026 Bandai Fan Stars League PL Naoto Nishiguchi #BBP01-074 Variation Eagles");
    expect(a.title).toHaveLength(76);
  });

  test("the refill keeps the operator's first fitting entry, not the shortest", () => {
    const a = assessListingTitle(latent([listed(EAGLES, ["Eagles", "Eagle"])]));
    expect(a.title).toBe("2026 Bandai Fan Stars League PL Naoto Nishiguchi #BBP01-074 Variation Eagles");
  });
});

describe("repeats stay held back when a short name is restored", () => {
  // A set that says "Autographs" and an AUTO chip: before NEO-1099, AUTO is a
  // repeat (old step 4) and goes before the team is touched. 88 over, the team gives up its name
  // and "Rakuten Eagles" comes back with room to spare for AUTO (69 + 5).
  const auto = (splits?: ListingTeamSplit[]) =>
    atFullLength(
      {
        year: "2001",
        cardNumber: "7",
        playerNames: ["Ichiro"],
        teamNames: [EAGLES],
        setTail: "Autographs",
        autographed: "On Card",
        // NEO-904: built as the build before it (`preNeo864`, which is also
        // before NEO-1099), which cut a repeated AUTO.
        preNeo864: true,
        preNeo1099: true,
        ...(splits ? { teamSplits: splits } : {}),
      },
      88,
    );
  const head = "2001 Sxxxxxxxxxxxxxxxxxxxxxxxxxxx Autographs Ichiro #7";

  test("AUTO is not put back beside a short name, though it would fit", () => {
    const a = assessListingTitle(auto([listed(EAGLES, ["Rakuten Eagles", "Eagles"])]));
    expect(a.title).toBe(`${head} Rakuten Eagles`);
    expect(a.title).toHaveLength(69);
    expect(a.title).not.toMatch(/\bAUTO\b/);
    expect(a.dropped).toEqual([]);
    expect(a.fits).toBe(true);
  });

  test("with no list the same card drops the team (old step 19), and AUTO stays out with it", () => {
    const a = assessListingTitle(auto());
    expect(a.title).toBe(`${head}`);
    expect(a.dropped).toEqual([EAGLES]);
    expect(a.tidyUpSteps).toEqual([19]);
  });
});

describe("an empty list is no list", () => {
  test.each([
    ["unsplit", () => eagles([listed(EAGLES, [])])],
    ["split", () => eagles([{ location: "Tohoku", name: "Rakuten Golden Eagles", titleShortNames: [] }])],
    ["college", () => ({
      ...base,
      sport: "Football",
      teamNames: ["Michigan Wolverines"],
      teamSplits: [{ location: "Michigan", name: "Wolverines", college: true, titleShortNames: [] }],
    })],
  ])("%s: same title, dropped and Tidy Up steps as the absent field", (_label, build) => {
    const withEmpty = build();
    const without: ListingCardInputs = {
      ...withEmpty,
      teamSplits: withEmpty.teamSplits?.map(({ titleShortNames: _gone, ...split }) => split),
    };
    const a = assessListingTitle(withEmpty);
    const b = assessListingTitle(without);
    expect(a.title).toBe(b.title);
    expect(a.dropped).toEqual(b.dropped);
    expect(a.tidyUpSteps).toEqual(b.tidyUpSteps);
  });

  test("blank entries in a list are ignored", () => {
    const a = assessListingTitle(eagles([listed(EAGLES, ["", "  ", "Eagles"])]));
    expect(a.title).toBe(`${NISHIGUCHI} Eagles`);
  });
});

describe("leftOutOfTitle reads the list", () => {
  const hand = `${NISHIGUCHI} Rakuten Birds`;

  test("a team the title shows by a listed name is not left out", () => {
    expect(leftOutOfTitle(eagles([listed(EAGLES, ["Rakuten Birds"])]), hand)).toEqual([]);
  });

  test("the same title on a team with no list leaves the team out", () => {
    expect(leftOutOfTitle(eagles(), hand)).toEqual([EAGLES]);
  });
});
