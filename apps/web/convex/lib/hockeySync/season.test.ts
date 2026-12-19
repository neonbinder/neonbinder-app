/**
 * NEO-907 (H2): a season is its START year; the lockout year is not a season.
 */
import { describe, expect, test } from "vitest";
import {
  fileLabelOfSeason,
  followsSeason,
  isNhlSeason,
  nextSeason,
  nhlSeasonId,
  previousSeason,
  seasonOfFileLabel,
  seasonOfNhlSeasonId,
  seasonRuns,
  seasonsInSpan,
} from "./season";

describe("the three spellings of a season", () => {
  test("NHL season id 20262027 is season 2026; file label 2027 is season 2026", () => {
    expect(seasonOfNhlSeasonId(20262027)).toBe(2026);
    expect(seasonOfNhlSeasonId("20252026")).toBe(2025);
    expect(seasonOfFileLabel(2027)).toBe(2026);
    expect(fileLabelOfSeason(2026)).toBe(2027);
    expect(nhlSeasonId(2026)).toBe(20262027);
  });

  test("an id that is not eight digits with consecutive years is no season", () => {
    for (const bad of [2026, "2026", 20262028, "2026202", "abcd2027", "", 202620270, "20262027 "]) {
      expect(seasonOfNhlSeasonId(bad)).toBeNull();
    }
  });
});

describe("the lockout year", () => {
  test("2004 is not a season; 1916 and fractions are not either", () => {
    expect(isNhlSeason(2004)).toBe(false);
    expect(isNhlSeason(2003)).toBe(true);
    expect(isNhlSeason(2005)).toBe(true);
    expect(isNhlSeason(1917)).toBe(true);
    expect(isNhlSeason(1916)).toBe(false);
    expect(isNhlSeason(2010.5)).toBe(false);
  });

  test("stepping skips it in both directions", () => {
    expect(nextSeason(2003)).toBe(2005);
    expect(previousSeason(2005)).toBe(2003);
    expect(nextSeason(2025)).toBe(2026);
    expect(followsSeason(2003, 2005)).toBe(true);
    expect(followsSeason(2003, 2004)).toBe(false);
    expect(followsSeason(2003, 2006)).toBe(false);
  });

  test("a span over it counts the seasons played", () => {
    expect(seasonsInSpan(2002, 2006)).toEqual([2002, 2003, 2005, 2006]);
    expect(seasonsInSpan(2010, 2010)).toEqual([2010]);
    expect(seasonsInSpan(2012, 2010)).toEqual([]);
    expect(seasonsInSpan(2010.5, 2012)).toEqual([]);
  });
});

describe("seasonRuns", () => {
  test("consecutive seasons are one run, across the lockout too", () => {
    expect(seasonRuns([2005, 2003, 2002])).toEqual([{ fromYear: 2002, toYear: 2005 }]);
  });

  test("a missing season breaks the run; duplicates are one", () => {
    expect(seasonRuns([2010, 2010, 2011, 2013])).toEqual([
      { fromYear: 2010, toYear: 2011 },
      { fromYear: 2013, toYear: 2013 },
    ]);
    expect(seasonRuns([2003, 2006])).toEqual([
      { fromYear: 2003, toYear: 2003 },
      { fromYear: 2006, toYear: 2006 },
    ]);
    expect(seasonRuns([])).toEqual([]);
  });
});
