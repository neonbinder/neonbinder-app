import { describe, expect, test } from "vitest";
import { cflSeasonOf, inCflSeason } from "./season";

describe("cfl.ca season window", () => {
  test("opens at the start of June 1 and closes at the end of October 31 (UTC)", () => {
    expect(inCflSeason(Date.UTC(2027, 4, 31, 23, 59, 59, 999))).toBe(false);
    expect(inCflSeason(Date.UTC(2027, 5, 1, 0, 0, 0, 0))).toBe(true);
    expect(inCflSeason(Date.UTC(2027, 9, 31, 23, 59, 59, 999))).toBe(true);
    expect(inCflSeason(Date.UTC(2027, 10, 1, 0, 0, 0, 0))).toBe(false);
  });

  test("is closed from January to May and in December", () => {
    for (const month of [0, 1, 2, 3, 4, 10, 11]) {
      expect(inCflSeason(Date.UTC(2027, month, 15))).toBe(false);
    }
  });

  test("the season is the calendar year", () => {
    expect(cflSeasonOf(Date.UTC(2027, 0, 1))).toBe(2027);
    expect(cflSeasonOf(Date.UTC(2027, 11, 31, 23, 59))).toBe(2027);
  });
});
