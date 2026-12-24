/**
 * NEO-939 — `intakeCheckPool`'s width. convex-test cannot mount the workpool
 * component, so the numbers and options are what is pinned.
 */

import { describe, expect, test, vi } from "vitest";
import { intakeCheckParallelism, intakeCheckPool } from "./intakeCheckPool";
import { PREPROCESS_CAPACITY } from "./preprocessCapacity";

describe("intakeCheckParallelism", () => {
  test("defaults to a quarter of the FAST ceiling, two lanes at least", () => {
    expect(intakeCheckParallelism(undefined, PREPROCESS_CAPACITY.fast.prod)).toBe(5);
    expect(intakeCheckParallelism("", PREPROCESS_CAPACITY.fast.preview)).toBe(2);
  });

  test("takes a whole number from 1 to the ceiling", () => {
    expect(intakeCheckParallelism("1", 20)).toBe(1);
    expect(intakeCheckParallelism("20", 20)).toBe(20);
  });

  test.each(["0", "21", "2.5", "many", "-1"])("ignores %s, with a warning", (raw) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(intakeCheckParallelism(raw, 20)).toBe(5);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  test("does not retry by itself: a retried check is billed again", () => {
    expect(intakeCheckPool.options.retryActionsByDefault).toBe(false);
  });
});
