import { describe, expect, test } from "vitest";
import { MLB_WORDS, SOURCE_WORDS, sourceWordsOf } from "./source-words";
import { SYNC_SOURCES } from "../../convex/lib/sourceSlots";

describe("source words", () => {
  test("every sync source has words, so a row never shows its raw key", () => {
    for (const source of SYNC_SOURCES) {
      expect(SOURCE_WORDS[source]).toBeDefined();
      expect(sourceWordsOf(source)).toBe(SOURCE_WORDS[source]);
    }
  });

  test("NEO-827: npb reads NPB and plays baseball", () => {
    expect(sourceWordsOf("npb")).toEqual({ name: "NPB", sport: "baseball" });
  });

  test("NEO-834: the basketball keys read hoopR, wehoop and ESPN and play basketball", () => {
    expect(sourceWordsOf("hoopr")).toEqual({ name: "hoopR", sport: "basketball" });
    expect(sourceWordsOf("wehoop")).toEqual({ name: "wehoop", sport: "basketball" });
    expect(sourceWordsOf("espnBasketball")).toEqual({ name: "ESPN", sport: "basketball" });
  });

  test("NEO-835: the college basketball keys read hoopR, wehoop and ESPN and play basketball", () => {
    expect(sourceWordsOf("hooprCollege")).toEqual({ name: "hoopR", sport: "basketball" });
    expect(sourceWordsOf("wehoopCollege")).toEqual({ name: "wehoop", sport: "basketball" });
    expect(sourceWordsOf("espnCollegeBasketball")).toEqual({ name: "ESPN", sport: "basketball" });
  });

  test("NEO-907: nhl reads NHL and plays hockey", () => {
    expect(sourceWordsOf("nhl")).toEqual({ name: "NHL", sport: "hockey" });
  });

  test("NEO-1033: cfl reads CFL and plays football", () => {
    expect(sourceWordsOf("cfl")).toEqual({ name: "CFL", sport: "football" });
  });

  test("a row with no source is MLB's; an unknown key reads as itself", () => {
    expect(sourceWordsOf(undefined)).toBe(MLB_WORDS);
    expect(sourceWordsOf("other")).toEqual({ name: "other", sport: "other" });
  });
});
