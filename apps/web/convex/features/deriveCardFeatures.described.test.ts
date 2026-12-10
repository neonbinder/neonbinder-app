/**
 * NEO-773 — `describedFeatureFacts`: which filled-in card features earn a line
 * in the listing description (Jason, 2026-12-09: "any feature that is filled
 * in/turned on and not the default value").
 */
import { describe, expect, test } from "vitest";
import { CARD_FEATURE_DEFAULTS, describedFeatureFacts } from "./deriveCardFeatures";

describe("describedFeatureFacts: defaults and blanks give nothing", () => {
  test.each([
    ["Standard size", { cardSize: "Standard" }],
    ["case-folded and padded default size", { cardSize: " standard " }],
    ["default material", { cardMaterial: "Card Stock" }],
    ["default thickness", { cardThickness: "20" }],
    ["default thickness stored with its unit", { cardThickness: "20pt" }],
    ["default language", { language: "English" }],
    ["default country, case-folded", { countryOfOrigin: "usa" }],
  ])("%s", (_name, features) => {
    expect(describedFeatureFacts(features)).toBeUndefined();
  });

  test("absent features and blank values give nothing", () => {
    expect(describedFeatureFacts(undefined)).toBeUndefined();
    expect(describedFeatureFacts({})).toBeUndefined();
    expect(
      describedFeatureFacts({ signedBy: "  ", cardSize: "", eventTournament: " ", conventionEvent: "\n" }),
    ).toBeUndefined();
  });

  test("every default together gives nothing", () => {
    expect(
      describedFeatureFacts({
        cardSize: CARD_FEATURE_DEFAULTS.cardSize,
        cardMaterial: CARD_FEATURE_DEFAULTS.cardMaterial,
        cardThickness: CARD_FEATURE_DEFAULTS.cardThickness,
        language: CARD_FEATURE_DEFAULTS.language,
        countryOfOrigin: CARD_FEATURE_DEFAULTS.countryOfOrigin,
      }),
    ).toBeUndefined();
  });

  test("features the description never carries give nothing", () => {
    expect(describedFeatureFacts({ era: "Modern", season: "2024", manufacturer: "Topps" })).toBeUndefined();
  });
});

describe("describedFeatureFacts: thickness", () => {
  test.each([
    ["21", 21],
    ["35", 35],
    ["35pt", 35],
    ["130", 130],
  ])("%s is described as %i", (stored, pt) => {
    expect(describedFeatureFacts({ cardThickness: stored })).toEqual({ cardThicknessPt: pt });
  });

  test.each(["thick", "0", "19", "", "  "])("%j gives no thickness", (stored) => {
    expect(describedFeatureFacts({ cardThickness: stored })).toBeUndefined();
  });
});

describe("describedFeatureFacts: each other fact qualifies on its own, trimmed", () => {
  test.each([
    ["signedBy", " Ken Griffey Jr. ", "Ken Griffey Jr."],
    ["countryOfOrigin", " Japan", "Japan"],
    ["cardSize", "Mini ", "Mini"],
    ["cardMaterial", "Metal", "Metal"],
    ["language", "Spanish", "Spanish"],
    ["eventTournament", "World Series", "World Series"],
    ["conventionEvent", "National", "National"],
  ])("%s", (key, stored, expected) => {
    expect(describedFeatureFacts({ [key]: stored })).toEqual({ [key]: expected });
  });
});

describe("describedFeatureFacts: Signed By equal to the card's players is the seed, not news", () => {
  test("the players joined with a comma, trimmed and ignoring case, give nothing", () => {
    const players = ["Ken Griffey Jr.", "Barry Bonds"];
    expect(describedFeatureFacts({ signedBy: "Ken Griffey Jr., Barry Bonds" }, players)).toBeUndefined();
    expect(describedFeatureFacts({ signedBy: "  ken griffey jr., BARRY BONDS " }, players)).toBeUndefined();
  });

  test("someone else, or only one of the players, is described", () => {
    const players = ["Ken Griffey Jr.", "Barry Bonds"];
    expect(describedFeatureFacts({ signedBy: "Barry Bonds" }, players)).toEqual({ signedBy: "Barry Bonds" });
    expect(describedFeatureFacts({ signedBy: "Someone Else" }, players)).toEqual({ signedBy: "Someone Else" });
  });

  test("with no players on the card, any Signed By is described", () => {
    expect(describedFeatureFacts({ signedBy: "Someone" })).toEqual({ signedBy: "Someone" });
  });
});
