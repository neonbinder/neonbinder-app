import { describe, expect, test } from "vitest";
import { stintRange } from "./stint-range";

describe("stintRange", () => {
  test("a closed stint prints both years", () => {
    expect(stintRange({ fromYear: 1998, toYear: 2004 })).toBe("1998–2004");
  });

  test("an open stint prints present", () => {
    expect(stintRange({ fromYear: 2012 })).toBe("2012–present");
  });

  test("a one-season stint prints the year twice", () => {
    expect(stintRange({ fromYear: 2026, toYear: 2026 })).toBe("2026–2026");
  });

  test("a stint with no from year is years unknown, whatever its to year", () => {
    expect(stintRange({})).toBe("years unknown");
    expect(stintRange({ toYear: 2004 })).toBe("years unknown");
  });
});
