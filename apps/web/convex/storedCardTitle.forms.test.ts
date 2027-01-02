/**
 * NEO-693 (Q4: existing text is never rewritten) — `generatedTextForms`: every
 * text the builder would have written for a card, today's and the one it wrote
 * before the chips were the record. The write paths that refresh GENERATED
 * text accept either, so a card written before NEO-693 keeps refreshing.
 */
import { describe, expect, test } from "vitest";
import {
  generatedDescriptionForms,
  generatedTextForms,
  isGeneratedTitle,
} from "./storedCardTitle";
import { descriptionIsGenerated } from "./cardSecondaryPlayers";
import {
  assessListingTitle,
  generateListingDescription,
  preNeo693Inputs,
  type ListingCardInputs,
} from "./features/generateListing";

const card: ListingCardInputs = {
  year: "2001",
  setName: "Chrome",
  cardNumber: "7",
  playerNames: ["Ichiro"],
  isVariation: true,
  cardVariation: "Sliding",
  isAutograph: true,
  isReprint: true,
  otherAttributes: ["UER", "FY"],
  cardError: "Wrong year",
};

describe("generatedTextForms", () => {
  test("titles: today's first, then the pre-NEO-693 one, no duplicates", () => {
    const { titles } = generatedTextForms(card);
    expect(titles).toEqual([
      assessListingTitle(card).title,
      assessListingTitle(preNeo693Inputs(card)).title,
    ]);
    expect(titles[0]).toContain("Variation: Sliding");
    expect(titles[1]).toBe("2001 Chrome Ichiro #7 Sliding");
    // A card the two builds title alike has one form.
    expect(generatedTextForms({ year: "2001", cardNumber: "7", playerNames: ["Ichiro"] }).titles).toHaveLength(1);
  });

  test("descriptions: each build, with the cameo line and without it", () => {
    const withCameo = { ...card, cameoNames: ["Ken Griffey Jr."] };
    const { descriptions } = generatedTextForms(withCameo);
    expect(descriptions).toContain(generateListingDescription(withCameo));
    expect(descriptions).toContain(generateListingDescription(withCameo, { cameoNames: [] }));
    expect(descriptions).toContain(generateListingDescription(preNeo693Inputs(withCameo)));
    expect(descriptions).toContain(
      generateListingDescription(preNeo693Inputs(withCameo), { cameoNames: [] }),
    );
    // Given cameos beat the inputs' own.
    expect(generatedTextForms(withCameo, { cameoNames: ["A B"] }).descriptions).toContain(
      generateListingDescription(withCameo, { cameoNames: ["A B"] }),
    );
  });

  test("descriptionIsGenerated accepts a description written before NEO-693, and still refuses typed text", () => {
    const old = generateListingDescription(preNeo693Inputs(card));
    expect(old).not.toBe(generateListingDescription(card));
    expect(descriptionIsGenerated(old, card, [])).toBe(true);
    expect(descriptionIsGenerated(generateListingDescription(card), card, [])).toBe(true);
    expect(descriptionIsGenerated("Mint condition.", card, [])).toBe(false);
    expect(descriptionIsGenerated(undefined, card, [])).toBe(false);
  });
});

/**
 * NEO-992 — the description and title checks that build less. Each must answer
 * exactly as `generatedTextForms` does.
 */
describe("generatedDescriptionForms and isGeneratedTitle", () => {
  const cards: Array<[string, ListingCardInputs]> = [
    ["the fixture above", card],
    ["with a cameo", { ...card, cameoNames: ["Ken Griffey Jr."] }],
    ["a plain card", { year: "2001", cardNumber: "7", playerNames: ["Ichiro"] }],
    ["an unnumbered card", { year: "2001", setName: "Chrome", cardNumber: "NNO", playerNames: ["Ichiro"] }],
    ["a split season", { ...card, splitSeason: true }],
    [
      "long names that are cut",
      {
        year: "2023",
        setName: "Bowman Chrome Prospects Autographs",
        insertName: "Anniversary Spectacular Superfractors",
        parallelName: "Anniversary Spectacular Superfractors Gold Refractor",
        cardNumber: "BCPA-VGJ",
        playerNames: ["Vladimir Guerrero Jr.", "Fernando Tatis Jr."],
        teamNames: ["Toronto Blue Jays", "San Diego Padres"],
        isRookie: true,
        isAutograph: true,
        printRun: 50,
      },
    ],
  ];

  test.each(cards)("%s: the same descriptions, cameos given or not", (_name, inputs) => {
    expect(generatedDescriptionForms(inputs)).toEqual(generatedTextForms(inputs).descriptions);
    const options = { cameoNames: ["A B"] };
    expect(generatedDescriptionForms(inputs, options)).toEqual(
      generatedTextForms(inputs, options).descriptions,
    );
  });

  test.each(cards)("%s: every built title is the builder's, today's and older", (_name, inputs) => {
    const { titles } = generatedTextForms(inputs);
    for (const title of titles) expect(isGeneratedTitle(inputs, title)).toBe(true);
  });

  test.each(cards)("%s: anything else is not", (_name, inputs) => {
    const { titles } = generatedTextForms(inputs);
    for (const stored of ["Hand typed title", "", `${titles[0]} mint`]) {
      expect(isGeneratedTitle(inputs, stored)).toBe(false);
    }
  });

  test("an older build's title is still recognised", () => {
    const old = assessListingTitle(preNeo693Inputs(card)).title;
    expect(old).not.toBe(assessListingTitle(card).title);
    expect(isGeneratedTitle(card, old)).toBe(true);
  });
});
