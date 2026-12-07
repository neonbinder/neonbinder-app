/**
 * NEO-742 (existing text is never rewritten) — a title the generator wrote on
 * main, before the card's name stood where the players go, is still the
 * builder's own: it is recognised by `generatedTextForms`, refreshes on a set
 * rename (`retitleForSetName`) and is not carried as a hand edit
 * (`carriedTitleRest`). A real hand edit is none of those.
 *
 * The stored titles below are what origin/main's generator built for these
 * cards (the card name dropped when it repeated the players, standing ahead of
 * them when it did not).
 */
import { describe, expect, test } from "vitest";
import { assessListingTitle, type ListingCardInputs } from "./generateListing";
import { carriedTitleRest } from "./carriedTitle";
import { retitleForSetName } from "./setNameInTitles";
import { generatedTextForms } from "../storedCardTitle";

const BASE: ListingCardInputs = {
  cardNumber: "537",
  teamNames: ["Cincinnati Reds"],
  year: "1991",
  manufacturer: "Upper Deck",
  setName: "Update Series",
  isRookie: true,
};

const trout: ListingCardInputs = {
  ...BASE,
  playerNames: ["Mike Trout"],
  subjectName: "Mike Trout",
  printedPlayerNames: ["Mike Trout"],
};
const rose: ListingCardInputs = {
  ...BASE,
  playerNames: ["Pete Rose"],
  subjectName: "1963 Topps Pete Rose #537 Graded",
  printedPlayerNames: ["Pete Rose"],
};
const troutRc: ListingCardInputs = { ...trout, subjectName: "Mike Trout RC" };

// What main built for each (probed against origin/main).
const MAIN = {
  trout:
    "1991 Upper Deck Update Series Mike Trout #537 RC Cincinnati Reds Rookie",
  rose: "1991 Upper Deck Update Series Pete Rose #537 RC Cincinnati Reds Rookie",
  troutRc:
    "1991 Upper Deck Update Series Mike Trout #537 RC Cincinnati Reds Rookie",
};

const cases: Array<[string, ListingCardInputs, string]> = [
  ["a card name that repeats its player", trout, MAIN.trout],
  ["a card name that contains its player and more", rose, MAIN.rose],
  ["a card name that says RC", troutRc, MAIN.troutRc],
];

describe("a title main generated is still the generator's own", () => {
  test("the new rule titles the card name, so these titles are no longer today's build", () => {
    expect(assessListingTitle(rose).title).not.toBe(MAIN.rose);
    expect(assessListingTitle(troutRc).title).not.toBe(MAIN.troutRc);
  });

  test.each(cases)(
    "generatedTextForms recognises it: %s",
    (_label, inputs, stored) => {
      expect(generatedTextForms(inputs).titles).toContain(stored);
    },
  );

  test("a hand edit is still none of the generator's forms", () => {
    expect(generatedTextForms(rose).titles).not.toContain(
      "Pete Rose 1963 Topps Reds graded nice",
    );
    expect(generatedTextForms(rose).titles).not.toContain(`${MAIN.rose} nice`);
  });

  test.each(cases.filter(([, inputs]) => inputs !== trout))(
    "a set rename refreshes it to the new rule: %s",
    (_label, inputs, stored) => {
      const inputsAfter = { ...inputs, setShortName: "UPD" };
      const out = retitleForSetName({
        storedTitle: stored,
        inputsAfter,
        oldShortName: undefined,
        newShortName: "UPD",
      });
      expect(out.kind).toBe("generated");
      if (out.kind !== "generated") return;
      expect(out.title).toBe(assessListingTitle(inputsAfter).title);
    },
  );

  test("a set rename that changes nothing leaves a main-era title that is still today's", () => {
    // The card name repeats the player: main and today build one title, so a
    // rename that does not move it is a no-op, as for any generated title.
    expect(assessListingTitle(trout).title).toBe(MAIN.trout);
    expect(
      retitleForSetName({
        storedTitle: MAIN.trout,
        inputsAfter: trout,
        oldShortName: undefined,
        newShortName: undefined,
      }).kind,
    ).toBe("leave");
  });

  test("a set rename leaves a real hand edit alone", () => {
    const out = retitleForSetName({
      storedTitle: `Wow ${assessListingTitle(rose).title} Cincinnati Reds`,
      inputsAfter: { ...rose, setShortName: "UPD" },
      oldShortName: undefined,
      newShortName: "UPD",
    });
    expect(out.kind).toBe("leave");
  });

  test.each(cases)(
    "a parallel carry does not read it as a hand edit: %s",
    (_label, inputs, stored) => {
      expect(
        carriedTitleRest({
          sourceTitle: stored,
          sourceFlagged: false,
          sourceInputs: inputs,
        }),
      ).toBeUndefined();
    },
  );

  test("a parallel carry still reads a hand edit as one", () => {
    expect(
      carriedTitleRest({
        sourceTitle:
          "1991 Upper Deck Update Series Pete Rose #537 RC Cincinnati Reds Signed",
        sourceFlagged: false,
        sourceInputs: rose,
      }),
    ).toBeDefined();
  });
});
