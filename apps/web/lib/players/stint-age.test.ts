/**
 * NEO-725 — the age-at-the-stint arithmetic: born at least 15 years before the
 * stint stays; later is ruled out; an undated birth is never ruled out.
 */

import { describe, expect, test } from "vitest";
import {
  MIN_AGE_AT_STINT,
  earliestStintSeason,
  ruledOutAtSeason,
} from "./stint-age";

describe("ruledOutAtSeason", () => {
  test("the minimum age is 15", () => {
    expect(MIN_AGE_AT_STINT).toBe(15);
  });

  test("born exactly 15 years before the stint stays", () => {
    expect(ruledOutAtSeason(1973, 1988)).toBe(false);
  });

  test("born one year later than that is ruled out", () => {
    expect(ruledOutAtSeason(1974, 1988)).toBe(true);
  });

  test("born long before stays; born after the stint is ruled out", () => {
    expect(ruledOutAtSeason(1950, 1988)).toBe(false);
    expect(ruledOutAtSeason(2005, 1988)).toBe(true);
  });

  test("an undated birth year is never ruled out", () => {
    expect(ruledOutAtSeason(undefined, 1988)).toBe(false);
    expect(ruledOutAtSeason(undefined, 1)).toBe(false);
  });
});

describe("earliestStintSeason", () => {
  test("the smallest dated fromYear", () => {
    expect(
      earliestStintSeason([{ fromYear: 1995 }, { fromYear: 1988 }, { fromYear: 1990 }]),
    ).toBe(1988);
  });

  test("undated stints are skipped among dated ones", () => {
    expect(earliestStintSeason([{}, { fromYear: 1992 }, { fromYear: undefined }])).toBe(1992);
  });

  test("no dated stint, or no stints, is undefined", () => {
    expect(earliestStintSeason([{}, { fromYear: undefined }])).toBeUndefined();
    expect(earliestStintSeason([])).toBeUndefined();
  });
});
