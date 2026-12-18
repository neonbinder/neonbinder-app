/**
 * NEO-864 / NEO-904, the live build: a title built today says the set's last
 * words once ("2026 Topps Chrome Update Autographs ..."). A set-name change
 * refreshes such a title, swaps the new name into a hand edit that shows the
 * left-out line, and the operator's own words are carried from a hand edit of
 * it. The `preNeo864` forms are in `preNeo864.forms.test.ts`.
 */
import { describe, expect, test } from "vitest";
import { assessListingTitle, leftOutOfTitle, type ListingCardInputs } from "./generateListing";
import { carriedTitleRest } from "./carriedTitle";
import { retitleForSetName } from "./setNameInTitles";

const CARD: ListingCardInputs = {
  year: "2026",
  manufacturer: "Topps",
  setName: "Topps Chrome Update",
  playerNames: ["Juan Brito"],
  printedPlayerNames: ["Juan Brito"],
  cardNumber: "AC-JB",
  sport: "Baseball",
  titleLevels: [
    { name: "Chrome Update Autographs", typeName: "Inserts" },
    { name: "Black Geometric Refractors", typeName: "Parallels" },
  ],
};
const TODAY = "2026 Topps Chrome Update Autographs Black Geometric Refractors Juan Brito #AC-JB";

/** The same card with a parallel too long for the title: the title is cut, so a short name changes it. */
const LONG: ListingCardInputs = {
  ...CARD,
  titleLevels: [
    { name: "Chrome Update Autographs", typeName: "Inserts" },
    { name: "Black Geometric Refractors Gold Wave Edition", typeName: "Parallels" },
  ],
};
const LONG_TODAY = "2026 Topps Chrome Update Autographs Black Geometric Refractors Gold Wave Edition Brito";

const SHORT: ListingCardInputs = {
  year: "2026",
  manufacturer: "Topps",
  setName: "Topps Chrome Update",
  insertName: "Chrome Update Autographs",
  playerNames: ["Juan Brito"],
  cardNumber: "1",
};

describe("a title built with the repeat collapsed (NEO-864)", () => {
  test("the fixture is the live build's own title", () => {
    expect(assessListingTitle(CARD).title).toBe(TODAY);
  });

  test("refreshes to the new set name's title when the set name changes", () => {
    expect(assessListingTitle(LONG).title).toBe(LONG_TODAY);
    const inputsAfter = { ...LONG, setShortName: "CU" };
    const out = retitleForSetName({
      storedTitle: LONG_TODAY,
      inputsAfter,
      oldShortName: undefined,
      newShortName: "CU",
    });
    expect(out.kind).toBe("generated");
    if (out.kind === "generated") expect(out.title).toBe(assessListingTitle(inputsAfter).title);
  });

  test("a hand edit that shows the left-out line has the new name swapped for the collapsed description", () => {
    // The first name and the number are gone, so the line shows; the set's
    // words are the collapsed ones, not the doubled ones.
    const stored = "2026 Topps Chrome Update Autographs Black Geometric Refractors Brito";
    expect(leftOutOfTitle(CARD, stored).length).toBeGreaterThan(0);
    const out = retitleForSetName({
      storedTitle: stored,
      inputsAfter: { ...CARD, setShortName: "CU" },
      oldShortName: undefined,
      newShortName: "CU",
    });
    expect(out).toEqual({ kind: "swapped", title: "CU Brito" });
  });

  test("a hand edit that shows nothing left out stays as typed", () => {
    const stored = `Wow ${TODAY}`;
    const out = retitleForSetName({
      storedTitle: stored,
      inputsAfter: { ...CARD, setShortName: "CU" },
      oldShortName: undefined,
      newShortName: "CU",
    });
    expect(out.kind).toBe("leave");
  });

  test("carriedTitleRest carries the operator's words from a hand edit of it", () => {
    const now = assessListingTitle(SHORT).title;
    expect(now).toBe("2026 Topps Chrome Update Autographs Insert Juan Brito #1");
    expect(carriedTitleRest({ sourceTitle: now, sourceFlagged: false, sourceInputs: SHORT })).toBeUndefined();
    expect(carriedTitleRest({ sourceTitle: `Wow ${now}`, sourceFlagged: false, sourceInputs: SHORT })).toBe(
      "Wow Juan Brito #1",
    );
  });
});
