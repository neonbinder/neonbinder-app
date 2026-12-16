import { describe, expect, it } from "vitest";
import { ConvexError } from "convex/values";
import {
  SHORT_NAMES_REFUSAL_PREFIX,
  parseShortNames,
  shortNamesRefusalText,
  withoutShortNamesPrefix,
} from "./team-short-names";

describe("parseShortNames", () => {
  it("splits on a comma or a new line, keeping the typed order", () => {
    expect(parseShortNames("Fighters\nNippon-Ham Fighters")).toEqual([
      "Fighters",
      "Nippon-Ham Fighters",
    ]);
    expect(parseShortNames("Fighters, Nippon-Ham Fighters\r\nEagles")).toEqual([
      "Fighters",
      "Nippon-Ham Fighters",
      "Eagles",
    ]);
  });

  it("drops blanks and case-folded repeats", () => {
    expect(parseShortNames(",\n Fighters ,, \nFIGHTERS\n")).toEqual(["Fighters"]);
  });
});

describe("shortNamesRefusalText", () => {
  it("reads the sentence off a ConvexError's data", () => {
    const e = new ConvexError(`${SHORT_NAMES_REFUSAL_PREFIX}Too many.`);
    expect(shortNamesRefusalText(e)).toBe("Too many.");
  });

  it("is null for any other refusal", () => {
    expect(shortNamesRefusalText(new ConvexError("NAME_TAKEN:abc"))).toBeNull();
    expect(shortNamesRefusalText(new Error("Server Error"))).toBeNull();
    expect(shortNamesRefusalText(undefined)).toBeNull();
  });

  it("falls back to a wrapped dev message", () => {
    const e = new Error(`[CONVEX M(teams:saveTeamFields)] Uncaught ConvexError: ${SHORT_NAMES_REFUSAL_PREFIX}Too long.\n  at x`);
    expect(shortNamesRefusalText(e)).toBe("Too long.");
  });
});

describe("withoutShortNamesPrefix", () => {
  it("strips a leading prefix and leaves other text alone", () => {
    expect(withoutShortNamesPrefix(`${SHORT_NAMES_REFUSAL_PREFIX}Too many.`)).toBe("Too many.");
    expect(withoutShortNamesPrefix("Could not save.")).toBe("Could not save.");
  });
});
