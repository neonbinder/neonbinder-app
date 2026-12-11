/**
 * NEO-787 chart samples: the pieces the chosen one keeps. The weekday comes
 * from the Central date string itself (no time zone can move it), a scale
 * never divides by zero, and a snapshot without every `daily` draws nothing.
 */

import { describe, expect, it } from "vitest";
import type { UsageView } from "../usage";
import { dailyData, dayOf, fraction, scaleMax, weekdayOf } from "./daily";

const DAYS = ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"];

const stat = (daily?: number[]) => ({ total: 10, new7d: 0, partial: false, ...(daily ? { daily } : {}) });
const view = (daily?: number[]): UsageView => ({ users: stat(daily), collection: stat(daily), inventory: stat(daily) });

describe("weekday labels from Central date strings", () => {
  it("names the weekday of the date as written", () => {
    expect(DAYS.map(weekdayOf)).toEqual(["Wed", "Thu", "Fri", "Sat", "Sun", "Mon", "Tue"]);
  });

  it("names the day across a month and a year boundary", () => {
    expect(weekdayOf("2026-12-31")).toBe("Thu");
    expect(weekdayOf("2027-01-01")).toBe("Fri");
    expect(dayOf("2026-12-02")).toBe("Dec 2");
    expect(dayOf("2027-01-01")).toBe("Jan 1");
  });

  it("reads a string that is not a date as itself", () => {
    expect(weekdayOf("yesterday")).toBe("yesterday");
    expect(dayOf("2026-12")).toBe("2026-12");
  });
});

describe("the scale", () => {
  it("tops out at the largest value", () => {
    expect(scaleMax([1, 0, 12, 3])).toBe(12);
  });

  it("an all-zero week, or no values, scales to 1, so nothing divides by zero", () => {
    expect(scaleMax([0, 0, 0, 0, 0, 0, 0])).toBe(1);
    expect(scaleMax([])).toBe(1);
    expect(fraction(0, scaleMax([0, 0]))).toBe(0);
  });

  it("keeps zero at zero and any count above zero visible", () => {
    expect(fraction(0, 12)).toBe(0);
    expect(fraction(12, 12)).toBe(1);
    expect(fraction(6, 12)).toBe(0.5);
    expect(fraction(1, 1000)).toBeGreaterThan(0);
  });
});

describe("the daily data", () => {
  it("pairs each count's seven numbers with its label, in the order the stats read", () => {
    const data = dailyData(view([1, 0, 3, 2, 1, 4, 1]), DAYS);
    expect(data?.series.map((s) => s.label)).toEqual(["Users", "Cards in collections", "Cards in inventory"]);
    expect(data?.series[0]?.values).toEqual([1, 0, 3, 2, 1, 4, 1]);
    expect(data?.days).toEqual(DAYS);
  });

  it("is null when the days or any count's numbers are missing or the wrong length", () => {
    expect(dailyData(view(), DAYS)).toBeNull();
    expect(dailyData(view([1, 2, 3, 4, 5, 6, 7]), undefined)).toBeNull();
    expect(dailyData(view([1, 2, 3]), DAYS)).toBeNull();
    const partial = { ...view([1, 2, 3, 4, 5, 6, 7]), inventory: stat() };
    expect(dailyData(partial, DAYS)).toBeNull();
  });
});
