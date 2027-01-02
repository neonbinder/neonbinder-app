/**
 * NEO-1075: a card with no number never says "NNO" in its title.
 *
 * Jason: "the NNO drop should be global", "NNO is never a valuable thing in a
 * title". The description is unchanged, and a title stored with "#NNO" is
 * still read as the builder's own.
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  generateListingDescription,
  generateListingTitle,
  leftOutOfTitle,
  preNeo1075Inputs,
  preNeo1099Inputs,
  preNeo693Inputs,
  preNeo742Inputs,
  preNeo743Inputs,
  preNeo773Inputs,
  preNeo852Inputs,
  preNeo864Inputs,
  preNeo915Inputs,
  TIDY_UP_STEP_NUMBER,
  type ListingCardInputs,
} from "./generateListing";
import { carriedTitleRest } from "./carriedTitle";
import { titleCutFields } from "./listingInputs";
import { generatedTextForms } from "../storedCardTitle";

const NNO_WORD = /(^|\s)#?nno[.:]?(\s|$)/i;

const card: ListingCardInputs = {
  cardNumber: "NNO",
  year: "2026",
  manufacturer: "Topps",
  setName: "Chrome Update Series Sapphire Gold",
  playerNames: ["Mike Trout"],
  teamNames: ["Atlanta Braves"],
  sport: "Baseball",
};

const long: ListingCardInputs = {
  ...card,
  setName: "Topps Chrome Update Series Sapphire Edition Gold Refractor",
  playerNames: ["Bartholomew Maximilian"],
  teamNames: ["Cincinnati Reds"],
};

describe("a card with no number", () => {
  test.each(["NNO", "#NNO", "nno", "NNO."])("%s is in no title, left-out list or cut", (cardNumber) => {
    for (const base of [card, long]) {
      const inputs = { ...base, cardNumber };
      const a = assessListingTitle(inputs);
      expect(a.title).not.toMatch(NNO_WORD);
      expect(a.dropped.join(" ")).not.toMatch(/nno/i);
      expect(a.tidyUpSteps).not.toContain(TIDY_UP_STEP_NUMBER);
      expect(leftOutOfTitle(inputs, a.title).join(" ")).not.toMatch(/nno/i);
      expect(leftOutOfTitle(inputs, "").join(" ")).not.toMatch(/nno/i);
      expect(a.title).toBe(assessListingTitle({ ...inputs, cardNumber: "" }).title);
    }
  });

  test("the stored cut reason never blames the number", () => {
    const a = assessListingTitle(long);
    expect(a.tidyUp).toBe(true);
    const reason = titleCutFields(long, a, a.title).listingTitleCutReason;
    expect(reason?.cut).toEqual({ team: true, number: false });
  });

  test("a real number is said and cut as before", () => {
    const numbered = { ...card, cardNumber: "118" };
    expect(assessListingTitle(numbered).title).toBe(assessListingTitle(preNeo1075Inputs(numbered)).title);
    expect(assessListingTitle({ ...numbered, setName: "Chrome" }).title).toBe(
      "2026 Topps Chrome Mike Trout #118 Atlanta Braves Baseball",
    );
    const cut = assessListingTitle({
      ...long,
      setName: `${long.setName} Autograph Variation`,
      cardNumber: "118",
    });
    expect(cut.dropped).toContain("#118");
    expect(cut.tidyUpSteps).toContain(TIDY_UP_STEP_NUMBER);
  });

  test("the other pieces take the room the number had", () => {
    expect(assessListingTitle(card).title).toBe(
      "2026 Topps Chrome Update Series Sapphire Gold Mike Trout Atlanta Braves Baseball",
    );
    expect(assessListingTitle(preNeo1075Inputs(card)).title).not.toContain("Baseball");
  });

  test("the description is unchanged", () => {
    const description = generateListingDescription(card);
    expect(description).toContain("#NNO");
    expect(description).toBe(generateListingDescription(preNeo1075Inputs(card)));
  });

  test.each(["NNO", "#NNO", ""])("with only a set name (%j) the title is not blank", (cardNumber) => {
    expect(generateListingTitle({ cardNumber, setName: "Vivid" })).toBe("Vivid");
  });
});

describe("a title stored with #NNO is still the builder's own", () => {
  const rich: ListingCardInputs = {
    ...card,
    setName: "Chrome Update",
    insertName: "Update Autographs",
    teamNames: ["Atlanta Braves"],
    teamSplits: [{ teamName: "Atlanta Braves", location: "Atlanta", name: "Braves", titleShortNames: ["ATL"] }],
    autographed: "On Card",
    isVariation: true,
    cardVariation: "Gold AU",
    isCaseHit: true,
    otherAttributes: ["FY", "XYZ"],
    attributeTags: [{ token: "XYZ", meaning: { name: "Xyzzy", chip: "SP" } }],
  };

  // Every title that says "#NNO" was written by the rules before NEO-1099,
  // which ships with NEO-1075.
  const flagged = preNeo1075Inputs(preNeo1099Inputs(rich));
  const oldest = preNeo852Inputs(preNeo864Inputs(flagged));
  const builds: Array<[string, ListingCardInputs]> = [
    ["today's", flagged],
    ["before NEO-693", preNeo773Inputs(preNeo693Inputs(oldest))],
    ["before NEO-742", preNeo773Inputs(preNeo742Inputs(oldest))],
    ["before NEO-743", preNeo773Inputs(preNeo743Inputs(oldest))],
    ["before NEO-773", preNeo773Inputs(oldest)],
    ["before NEO-864", preNeo864Inputs(flagged)],
    ...preNeo915Inputs(flagged).map(
      (b, i): [string, ListingCardInputs] => [`before NEO-915 (${i})`, b],
    ),
  ];

  test.each(builds)("the build %s", (_, build) => {
    const stored = assessListingTitle(build).title;
    expect(stored).toContain("NNO");
    expect(generatedTextForms(rich).titles).toContain(stored);
  });

  test("today's title is first and says no NNO", () => {
    expect(generatedTextForms(rich).titles[0]).toBe(assessListingTitle(rich).title);
    expect(generatedTextForms(rich).titles[0]).not.toContain("NNO");
  });

  test("it is no hand edit to carry onto a parallel copy", () => {
    const stored = assessListingTitle(preNeo1075Inputs(card)).title;
    expect(stored).toContain("#NNO");
    expect(
      carriedTitleRest({ sourceTitle: stored, sourceFlagged: false, sourceInputs: card }),
    ).toBeUndefined();
  });

  test("a hand edit is carried without its NNO", () => {
    const inputs = { ...card, setName: "Chrome" };
    expect(
      carriedTitleRest({
        sourceTitle: "2026 Topps Chrome Mike Trout #NNO nno Braves HOT",
        sourceFlagged: false,
        sourceInputs: inputs,
      }),
    ).toBe("Mike Trout Braves HOT");
  });
});
