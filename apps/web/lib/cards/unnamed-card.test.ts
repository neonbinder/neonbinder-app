import { describe, expect, it } from "vitest";
import {
  cardSubjectName,
  hasCardName,
  isPeopleOnlyCardName,
  placeholderCardName,
} from "./unnamed-card";

describe("placeholderCardName", () => {
  it("is 'Card #n', and 'Card #NNO' for a blank number", () => {
    expect(placeholderCardName("38")).toBe("Card #38");
    expect(placeholderCardName(" 7b ")).toBe("Card #7b");
    expect(placeholderCardName("")).toBe("Card #NNO");
  });
});

describe("hasCardName", () => {
  it("is false for blank text and for NB's own placeholder, in any case or spacing", () => {
    for (const none of [undefined, "", "   ", "Card #38", "card #NNO", "Card # 7", "Card #", " Card #BDC-12 "]) {
      expect(hasCardName(none)).toBe(false);
    }
  });

  it("is true for any name a row printed, 'Checklist' and 'Team Card' included", () => {
    for (const name of ["Checklist", "Team Card", "Checklist 1-100", "Mike Trout", "Card Shop", "Card 38"]) {
      expect(hasCardName(name)).toBe(true);
    }
  });

  it("reads what placeholderCardName writes as no name", () => {
    expect(hasCardName(placeholderCardName("12"))).toBe(false);
    expect(hasCardName(placeholderCardName(""))).toBe(false);
  });
});

describe("cardSubjectName — the name a title carries", () => {
  it("is a name with nobody on the card, cameo or not", () => {
    expect(cardSubjectName({ cardName: "Checklist" })).toBe("Checklist");
    expect(cardSubjectName({ cardName: " Team Card ", cameoNames: ["Mike Trout"] })).toBe("Team Card");
    expect(cardSubjectName({ cardName: "Boston Red Sox" })).toBe("Boston Red Sox");
  });

  it("is nothing for a placeholder, a blank or no name", () => {
    for (const cardName of ["Card #3", "Card #NNO", "  ", "", undefined]) {
      expect(cardSubjectName({ cardName })).toBeUndefined();
    }
  });

  it("is the trimmed name whatever it says, players or not (NEO-742)", () => {
    expect(cardSubjectName({ cardName: " Dwight Gooden " })).toBe("Dwight Gooden");
    expect(cardSubjectName({ cardName: "Pete Rose / Johnny Bench" })).toBe("Pete Rose / Johnny Bench");
    expect(cardSubjectName({ cardName: "1963 Topps Pete Rose #537 Graded" })).toBe(
      "1963 Topps Pete Rose #537 Graded",
    );
  });
});

describe("isPeopleOnlyCardName", () => {
  it("is true when every word is a player's or a cameo's, in any spelling the fold reads", () => {
    const p = { playerNames: ["Dwight Gooden"] };
    expect(isPeopleOnlyCardName({ cardName: "Dwight Gooden", ...p })).toBe(true);
    expect(isPeopleOnlyCardName({ cardName: "Gooden", ...p })).toBe(true);
    expect(
      isPeopleOnlyCardName({
        cardName: "Pete Rose / Johnny Bench",
        playerNames: ["Johnny Bench", "Pete Rose"],
      }),
    ).toBe(true);
    expect(
      isPeopleOnlyCardName({ cardName: "Ronald Acuna Jr.", playerNames: ["Ronald Acuña Jr."] }),
    ).toBe(true);
    expect(
      isPeopleOnlyCardName({ cardName: "Ronald Acuña Jr.", cameoNames: ["Ronald Acuña Jr."] }),
    ).toBe(true);
  });

  it("counts the names the card printed for its players (nameOnCard) as people", () => {
    const p = { playerNames: ["Dwight Gooden"], printedPlayerNames: ["Doc Gooden"] };
    expect(isPeopleOnlyCardName({ cardName: "Doc Gooden", ...p })).toBe(true);
    expect(isPeopleOnlyCardName({ cardName: "Doc Gooden Graded", ...p })).toBe(false);
  });

  it("is false when the name has a word that is no one's", () => {
    expect(
      isPeopleOnlyCardName({ cardName: "Mike Trout Rookie Cup", playerNames: ["Mike Trout"] }),
    ).toBe(false);
    expect(isPeopleOnlyCardName({ cardName: "Mike Trout RC", playerNames: ["Mike Trout"] })).toBe(false);
    expect(isPeopleOnlyCardName({ cardName: "Doc Gooden", playerNames: ["Dwight Gooden"] })).toBe(false);
    expect(isPeopleOnlyCardName({ cardName: "Team Card", playerNames: ["Mike Trout"] })).toBe(false);
    expect(isPeopleOnlyCardName({ cardName: "Mike Trout" })).toBe(false);
  });
});
