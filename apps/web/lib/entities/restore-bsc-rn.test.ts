/**
 * NEO-867 — BSC drops an interior "rn" from a variant name and leaves a space
 * ("Co erstones"). The helper joins two pieces only when they spell a known
 * word with the "rn" put back; anything else stays as BSC sent it.
 */

import { describe, expect, test } from "vitest";
import { KNOWN_RN_WORDS, restoreLostRn } from "./restore-bsc-rn";

/** What BSC does to a word: its interior "rn" becomes a space. */
const breakWord = (word: string): string => word.replace("rn", " ");

describe("restoreLostRn: the names seen on BSC", () => {
  test.each([
    ["Chromatic Co erstones Red Refractor", "Chromatic Cornerstones Red Refractor"],
    ["Prospects Inte ational Refractor", "Prospects International Refractor"],
    ["Future Co erstones Autographs FoilFractors", "Future Cornerstones Autographs FoilFractors"],
    ["Inte ational Ink", "International Ink"],
    ["Faces of the Tou ament", "Faces of the Tournament"],
    ["Jou ey Mode", "Journey Mode"],
  ])("%s -> %s", (broken, repaired) => {
    expect(restoreLostRn(broken)).toBe(repaired);
  });
});

describe("restoreLostRn: left as BSC sent it", () => {
  test.each([
    "Beast Mode Autographs", // "Mode" + "Autographs" is not a word
    "Modern Artists",
    "Cornerstones",
    "Tournament Titans",
    "Much To Ado", // tornado is deliberately not a known word
    "Arnold Palmer", // arnold: a + old, both ordinary words
    "Cornfield Classics", // one word already
    "Co field",
    "What We've On Deck", // vernon: the run after an apostrophe is "ve"
    "Kung Fu Ace", // furnace
    "Born to Run",
    "Northern Lights",
    "Chromatic Refractor",
    "",
    "   ",
    "Co",
  ])("%j is unchanged", (name) => {
    expect(restoreLostRn(name)).toBe(name);
  });

  test("two spaces, a tab or a hyphen between the pieces is not a lost rn", () => {
    expect(restoreLostRn("Co  erstones")).toBe("Co  erstones");
    expect(restoreLostRn("Co\terstones")).toBe("Co\terstones");
    expect(restoreLostRn("Co-erstones")).toBe("Co-erstones");
    expect(restoreLostRn("Co/erstones")).toBe("Co/erstones");
  });

  test("only whole letter runs join: a piece that is part of a longer word does not", () => {
    // "Xco" is a different run from "co".
    expect(restoreLostRn("Xco erstones")).toBe("Xco erstones");
    expect(restoreLostRn("Co erstonesx")).toBe("Co erstonesx");
  });

  test("a run that could join both of its neighbours is not a certain reading", () => {
    // inferno = infe|o and ornament = o|ament share the run "o".
    expect(restoreLostRn("Infe o ament")).toBe("Infe o ament");
    // Either pair alone is still repaired.
    expect(restoreLostRn("Infe o")).toBe("Inferno");
    expect(restoreLostRn("o ament")).toBe("ornament");
  });
});

describe("restoreLostRn: casing, punctuation and repeats", () => {
  test("the pieces keep their casing", () => {
    expect(restoreLostRn("co erstones")).toBe("cornerstones");
    expect(restoreLostRn("CO erstones")).toBe("COrnerstones");
    expect(restoreLostRn("Co ERSTONES")).toBe("CornERSTONES");
    expect(restoreLostRn("INTE ATIONAL")).toBe("INTERNATIONAL");
    expect(restoreLostRn("Inte ational")).toBe("International");
  });

  test("a match is case-insensitive on the whole run", () => {
    expect(restoreLostRn("TOU AMENT")).toBe("TOURNAMENT");
    expect(restoreLostRn("tou ament")).toBe("tournament");
  });

  test("a digit next to a piece is not part of the word, so the repair still applies", () => {
    expect(restoreLostRn("2Co erstones")).toBe("2Cornerstones");
  });

  test("punctuation next to the word stays where it was", () => {
    expect(restoreLostRn("(Co erstones)")).toBe("(Cornerstones)");
    expect(restoreLostRn("Co erstones: Gold")).toBe("Cornerstones: Gold");
    expect(restoreLostRn("Co erstones, Inte ational.")).toBe("Cornerstones, International.");
    expect(restoreLostRn("\"Tou ament\" - Gold /50")).toBe("\"Tournament\" - Gold /50");
    expect(restoreLostRn("Co erstones' Best")).toBe("Cornerstones' Best");
    expect(restoreLostRn("Co erstones #1")).toBe("Cornerstones #1");
  });

  test("two losses in one name are both repaired", () => {
    expect(restoreLostRn("Inte ational Tou ament")).toBe("International Tournament");
    expect(restoreLostRn("Co erstones Inte ational Tou ament Jou ey")).toBe(
      "Cornerstones International Tournament Journey",
    );
  });

  test("a repaired name beside an intact one", () => {
    expect(restoreLostRn("Tournament Inte ational")).toBe("Tournament International");
  });

  test("an accented letter in a neighbour does not break the run boundary", () => {
    expect(restoreLostRn("Ríos Co erstones")).toBe("Ríos Cornerstones");
    expect(restoreLostRn("Co erstones Béisbol")).toBe("Cornerstones Béisbol");
  });
});

describe("restoreLostRn: idempotent", () => {
  test("a second pass changes nothing", () => {
    for (const name of [
      "Chromatic Co erstones Red Refractor",
      "Inte ational Tou ament",
      "CO ERSTONES",
      "Beast Mode Autographs",
    ]) {
      const once = restoreLostRn(name);
      expect(restoreLostRn(once)).toBe(once);
    }
  });

  test("every known word, repaired, is stable", () => {
    for (const word of KNOWN_RN_WORDS) {
      expect(restoreLostRn(word), word).toBe(word);
    }
  });
});

describe("the known word list", () => {
  test("is not tiny and has no repeats", () => {
    expect(KNOWN_RN_WORDS.length).toBeGreaterThanOrEqual(100);
    expect(new Set(KNOWN_RN_WORDS).size).toBe(KNOWN_RN_WORDS.length);
  });

  test("every word is lowercase letters with exactly one interior rn", () => {
    for (const word of KNOWN_RN_WORDS) {
      expect(word, word).toMatch(/^[a-z]+$/);
      const at = word.indexOf("rn");
      expect(at, word).toBeGreaterThan(0);
      expect(at + 2, word).toBeLessThan(word.length);
      expect(word.indexOf("rn", at + 1), word).toBe(-1);
    }
  });

  test("every word round-trips: break it, restore it", () => {
    for (const word of KNOWN_RN_WORDS) {
      const broken = breakWord(word);
      expect(broken, word).not.toBe(word);
      expect(restoreLostRn(broken), word).toBe(word);
      // Title case and all caps too.
      const title = broken.replace(/^./, (c) => c.toUpperCase());
      expect(restoreLostRn(title), word).toBe(word.replace(/^./, (c) => c.toUpperCase()));
      expect(restoreLostRn(broken.toUpperCase()), word).toBe(word.toUpperCase());
    }
  });

  test("a word whose two pieces are ordinary words is not on the list", () => {
    for (const out of ["tornado", "arnold", "cornfield", "cornflake", "cornwall", "cornhusker", "modernism",
      "barnyard", "barnstormer", "burnout", "burnside", "carnage", "turnover", "turnpike", "turnbull", "turned",
      "furnace", "vernon", "caverns", "maternal", "paternal", "adorned", "learned", "bernstein", "ornate"]) {
      expect(KNOWN_RN_WORDS, out).not.toContain(out);
    }
  });
});
