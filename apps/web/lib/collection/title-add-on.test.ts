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
  it("adds the words without NNO, dropping the sport to fit", () => {
    expect(ebayCopyTitle(FACTS, { listingLabel: "FOX backdrop" }, true)).toBe(
      "2026 HA America's 250 Slideshow of America Jennifer Lopez RELIC /1 FOX backdrop",
    );
    expect(ebayCopyTitle(FACTS, {}, true)).toBe(FACTS.listingTitle);
  });

  it("drops #NNO too, to fit eBay's 80 exactly", () => {
    const facts: CardTitleFacts = {
      listingTitle: "2026 HA America's 250 Slideshow of America Sylvester Stallone #NNO RELIC /1",
      printRun: 1,
    };
    const title = ebayCopyTitle(facts, { serialNumber: "1/1", listingLabel: "w/ Frank" }, true);
    expect(title).toBe("2026 HA America's 250 Slideshow of America Sylvester Stallone RELIC 1/1 w/ Frank");
    expect(title).toHaveLength(80);
    expect(titleAddOnView({
      facts,
      copy: { notes: "", serialNumber: "1/1", listingLabel: "w/ Frank" },
      others: [{ notes: "", distinct: true, listed: true }],
    }).error).toBeUndefined();
  });

  it("drops #NNO under the limit too, keeping the sport; a copy with no words keeps it", () => {
    const facts: CardTitleFacts = { listingTitle: "2026 Topps #NNO Baseball", sport: "Baseball" };
    expect(ebayCopyTitle(facts, { listingLabel: "gold" }, false)).toBe("2026 Topps Baseball gold");
    expect(ebayCopyTitle(facts, {}, true)).toBe("2026 Topps #NNO Baseball");
  });

  it("spaces the words as the server stores them", () => {
    expect(ebayCopyTitle(FACTS, { listingLabel: "  FOX   backdrop " }, true)).toBe(
      ebayCopyTitle(FACTS, { listingLabel: "FOX backdrop" }, true),
    );
  });

  it("puts the serial number in only when the card has another listing", () => {
    const facts: CardTitleFacts = { listingTitle: "Card /50", printRun: 50 };
    expect(ebayCopyTitle(facts, { serialNumber: "12/50" }, false)).toBe("Card /50");
    expect(ebayCopyTitle(facts, { serialNumber: "12/50" }, true)).toContain("12/50");
  });
});

describe("titleAddOnSuggestions", () => {
  it("offers the note's phrases that fit, at most four", () => {
    expect(titleAddOnSuggestions({ facts: FACTS, hasOtherListing: true, note: FOX, otherNotes: [GQ] })).toEqual([
      // "Waist-up portrait", "silver beaded dress with thin straps" and "Slide mount ©1999"
      // are too long for the title.
      "hair down",
      "FOX backdrop",
    ]);
  });

  it("leaves out a phrase another copy's note holds too, whatever the case", () => {
    expect(
      titleAddOnSuggestions({ facts: FACTS, hasOtherListing: true, note: "Slide mount; fox backdrop", otherNotes: ["SLIDE MOUNT."] }),
    ).toEqual(["fox backdrop"]);
  });

  it("stops at four and offers each phrase once", () => {
    const facts: CardTitleFacts = { listingTitle: "Card /1", printRun: 1 };
    expect(titleAddOnSuggestions({ facts, hasOtherListing: true, note: "a, b, A, c; d. e", otherNotes: [] })).toEqual(["a", "b", "c", "d"]);
  });

  it("never offers a phrase longer than the add-on holds", () => {
    const facts: CardTitleFacts = { listingTitle: "Card /1", printRun: 1 };
    expect(titleAddOnSuggestions({ facts, hasOtherListing: true, note: "x".repeat(41), otherNotes: [] })).toEqual([]);
  });
});

describe("titleAddOnView", () => {
  const other = { notes: GQ, distinct: true, listed: true };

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
      titleAddOnView({ facts: FACTS, copy: { notes: FOX }, others: [{ notes: "", distinct: false, listed: true }] }).error,
    ).toBeUndefined();
  });

  it("compares only with copies that are for sale", () => {
    expect(titleAddOnView({ facts: FACTS, copy: { notes: FOX }, others: [{ ...other, listed: false }] }).error).toBeUndefined();
  });

  it("previews a lone numbered copy under the card's own title", () => {
    const facts: CardTitleFacts = { listingTitle: "Card /50", printRun: 50 };
    const copy = { notes: "", serialNumber: "12/50" };
    expect(titleAddOnView({ facts, copy, others: [{ notes: "", distinct: false, listed: false }] }).preview!.title).toBe("Card /50");
    expect(titleAddOnView({ facts, copy, others: [{ notes: "", distinct: false, listed: true }] }).preview!.title).toContain("12/50");
  });

  it("does not call a shared title a bad entry", () => {
    expect(titleAddOnView({ facts: FACTS, copy: { notes: FOX }, others: [other] }).invalid).toBe(false);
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
