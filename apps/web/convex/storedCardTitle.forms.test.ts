/**
 * NEO-693 (Q4: existing text is never rewritten) — `generatedTextForms`: every
 * text the builder would have written for a card, today's and the one it wrote
 * before the chips were the record. The write paths that refresh GENERATED
 * text accept either, so a card written before NEO-693 keeps refreshing.
 */
import { describe, expect, test } from "vitest";
import { generatedTextForms } from "./storedCardTitle";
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
