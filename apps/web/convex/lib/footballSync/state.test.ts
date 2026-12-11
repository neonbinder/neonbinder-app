import { describe, expect, test } from "vitest";
import { cfbdMonthKey } from "./state";

describe("cfbdMonthKey (NEO-772 P3: the UTC calendar month)", () => {
  test.each([
    [Date.UTC(2026, 11, 10, 12), "2026-12"],
    [Date.UTC(2027, 0, 1, 0, 0, 0), "2027-01"],
    // The last millisecond of a month is still that month, in UTC.
    [Date.UTC(2027, 0, 1) - 1, "2026-12"],
    [Date.UTC(2026, 8, 30, 23, 59), "2026-09"],
  ])("%s → %s", (now, key) => {
    expect(cfbdMonthKey(now)).toBe(key);
  });
});
