import { describe, expect, it } from "vitest";
import {
  ebayCopyTitle,
  titleAddOnSuggestions,
  titleAddOnView,
  TITLE_TAKEN,
  TITLE_TOO_LONG,
  type CardTitleFacts,
} from "./title-add-on";

// NEO-979 — two 1/1 copies of one card, each with its own slide in it.
const FACTS: CardTitleFacts = {
  listingTitle: "2026 HA America's 250 Slideshow of America Jennifer Lopez NNO RELIC /1 Non Sport",
  printRun: 1,
  sport: "Non-Sport",
};
const FOX =
  "Waist-up portrait, hair down, silver beaded dress with thin straps, FOX backdrop. Slide mount ©1999.";
const GQ = "Full-length portrait, hair up, strapless white dress, GQ Men of the Year backdrop. Slide mount ©1997.";

describe("ebayCopyTitle", () => {
  it("adds the words, dropping the sport and then NNO to fit", () => {
    expect(ebayCopyTitle(FACTS, { listingLabel: "FOX backdrop" })).toBe(
      "2026 HA America's 250 Slideshow of America Jennifer Lopez RELIC /1 FOX backdrop",
    );
    expect(ebayCopyTitle(FACTS, {})).toBe(FACTS.listingTitle);
  });

  it("spaces the words as the server stores them", () => {
    expect(ebayCopyTitle(FACTS, { listingLabel: "  FOX   backdrop " })).toBe(
      ebayCopyTitle(FACTS, { listingLabel: "FOX backdrop" }),
    );
  });
});

describe("titleAddOnSuggestions", () => {
  it("offers the note's phrases that fit, at most four", () => {
    expect(titleAddOnSuggestions({ facts: FACTS, note: FOX, otherNotes: [GQ] })).toEqual([
      // "Waist-up portrait", "silver beaded dress with thin straps" and "Slide mount ©1999"
      // are too long for the title.
      "hair down",
      "FOX backdrop",
    ]);
  });

  it("leaves out a phrase another copy's note holds too, whatever the case", () => {
    expect(
      titleAddOnSuggestions({ facts: FACTS, note: "Slide mount; fox backdrop", otherNotes: ["SLIDE MOUNT."] }),
    ).toEqual(["fox backdrop"]);
  });

  it("stops at four and offers each phrase once", () => {
    const facts: CardTitleFacts = { listingTitle: "Card /1", printRun: 1 };
    expect(titleAddOnSuggestions({ facts, note: "a, b, A, c; d. e", otherNotes: [] })).toEqual(["a", "b", "c", "d"]);
  });

  it("never offers a phrase longer than the add-on holds", () => {
    const facts: CardTitleFacts = { listingTitle: "Card /1", printRun: 1 };
    expect(titleAddOnSuggestions({ facts, note: "x".repeat(41), otherNotes: [] })).toEqual([]);
  });
});

describe("titleAddOnView", () => {
  const other = { notes: GQ, distinct: true };

  it("shows the field alone until the card's facts are in", () => {
    expect(titleAddOnView({ facts: undefined, copy: { notes: FOX }, others: [other] })).toEqual({ suggestions: [] });
  });

  it("says when another distinct copy has the same title, case aside", () => {
    expect(titleAddOnView({ facts: FACTS, copy: { notes: FOX }, others: [other] }).error).toBe(TITLE_TAKEN);
    expect(
      titleAddOnView({
        facts: FACTS,
        copy: { notes: FOX, listingLabel: "fox backdrop" },
        others: [{ ...other, listingLabel: "FOX backdrop" }],
      }).error,
    ).toBe(TITLE_TAKEN);
  });

  it("says nothing when the titles differ, or the other copy lists in a stack", () => {
    const apart = titleAddOnView({ facts: FACTS, copy: { notes: FOX, listingLabel: "FOX backdrop" }, others: [other] });
    expect(apart.error).toBeUndefined();
    expect(apart.preview).toEqual({
      title: "2026 HA America's 250 Slideshow of America Jennifer Lopez RELIC /1 FOX backdrop",
      max: 80,
    });
    expect(
      titleAddOnView({ facts: FACTS, copy: { notes: FOX }, others: [{ notes: "", distinct: false }] }).error,
    ).toBeUndefined();
  });

  it("says when the title is over eBay's limit", () => {
    const view = titleAddOnView({
      facts: FACTS,
      copy: { notes: "", listingLabel: "silver beaded dress with thin straps" },
      others: [],
    });
    expect(view.error).toBe(TITLE_TOO_LONG);
    expect(view.preview!.title.length).toBeGreaterThan(80);
  });
});
