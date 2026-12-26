/**
 * NEO-976 — `stockPhotoPool`'s width. convex-test cannot mount the workpool
 * component, so the numbers and options are what is pinned.
 */

import { describe, expect, test } from "vitest";
import { PREPROCESS_CAPACITY } from "./preprocessCapacity";
import { stockPhotoParallelism, stockPhotoPool } from "./stockPhotoPool";

describe("stockPhotoParallelism", () => {
  test("is two lanes on prod and one on dev and previews", () => {
    expect(stockPhotoParallelism(PREPROCESS_CAPACITY.fast.prod)).toBe(2);
    expect(stockPhotoParallelism(PREPROCESS_CAPACITY.fast.dev)).toBe(1);
    expect(stockPhotoParallelism(PREPROCESS_CAPACITY.fast.preview)).toBe(1);
  });

  test("never drops below one lane or grows past two", () => {
    expect(stockPhotoParallelism(1)).toBe(1);
    expect(stockPhotoParallelism(50)).toBe(2);
  });

  test("does not retry by itself", () => {
    expect(stockPhotoPool.options.retryActionsByDefault).toBe(false);
  });
});
