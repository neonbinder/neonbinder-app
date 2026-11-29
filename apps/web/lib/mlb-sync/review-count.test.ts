import { describe, expect, it } from "vitest";
import { reviewCountOf } from "./review-count";

describe("reviewCountOf", () => {
  it("is undefined while the read is loading", () => {
    expect(reviewCountOf(undefined)).toBeUndefined();
  });

  it("counts a target once however many suggestions it has", () => {
    expect(reviewCountOf({ targetIds: ["a", "a", "b"], capped: false })).toEqual({ count: 2, capped: false });
  });

  it("carries capped through", () => {
    expect(reviewCountOf({ targetIds: ["a"], capped: true })).toEqual({ count: 1, capped: true });
  });
});
