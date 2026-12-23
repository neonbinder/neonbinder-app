import { describe, expect, test } from "vitest";
import { borderDistance, smallestBorderDistance } from "./borderDistance";

const a = [50, 128, 128, 60, 130, 120, 70, 140, 110, 80, 150, 100];
// Strip distances from `a`: 5, 0, 12, 50.
const b = [53, 132, 128, 60, 130, 120, 70, 140, 98, 110, 190, 100];

describe("borderDistance", () => {
  // Golden: the locked Python `dist` on the same strips.
  test("the median of the four strip distances", () => {
    expect(borderDistance(a, b)).toBe(8.5);
    expect(borderDistance(a, a)).toBe(0);
  });

  test("refuses anything but 12 numbers", () => {
    expect(() => borderDistance(a.slice(0, 9), b)).toThrow();
  });

  test("the smallest over the references", () => {
    expect(smallestBorderDistance(a, [b, a])).toBe(0);
    expect(smallestBorderDistance(a, [b])).toBe(8.5);
  });

  test("no usable reference is null, not zero", () => {
    expect(smallestBorderDistance(a, [])).toBeNull();
    expect(smallestBorderDistance(a, [[]])).toBeNull();
  });
});
