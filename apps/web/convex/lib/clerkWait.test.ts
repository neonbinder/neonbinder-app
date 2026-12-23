/**
 * NEO-940 — the pure side of "a Clerk 429 is a wait": the Retry-After parse, the back-off, the budget.
 */

import { describe, expect, test } from "vitest";
import {
  CLERK_WAIT_BASE_MS,
  CLERK_WAIT_BUDGET_MS,
  CLERK_WAIT_CAP_MS,
  clerkWaitDelayMs,
  parseRetryAfterMs,
  recordClerkWait,
} from "./clerkWait";

describe("parseRetryAfterMs", () => {
  test("seconds, fractional seconds and an HTTP date", () => {
    expect(parseRetryAfterMs("7")).toBe(7_000);
    expect(parseRetryAfterMs(" 2.5 ")).toBe(2_500);
    const now = Date.parse("2026-12-23T12:00:00Z");
    expect(parseRetryAfterMs("Wed, 23 Dec 2026 12:00:30 GMT", now)).toBe(30_000);
    // A date already past is no wait at all.
    expect(parseRetryAfterMs("Wed, 23 Dec 2026 11:59:00 GMT", now)).toBe(0);
  });

  test("nothing usable is undefined, and one absurd header is capped at the budget", () => {
    for (const bad of [null, undefined, "", "soon"]) expect(parseRetryAfterMs(bad as never)).toBeUndefined();
    expect(parseRetryAfterMs("86400")).toBe(CLERK_WAIT_BUDGET_MS);
  });
});

describe("clerkWaitDelayMs: the larger of Retry-After and a full-jitter exponential back-off", () => {
  test("base 5 s doubling to a 60 s cap, drawn from 0 to the ceiling", () => {
    expect(CLERK_WAIT_BASE_MS).toBe(5_000);
    expect(CLERK_WAIT_CAP_MS).toBe(60_000);
    const top = () => 0.999999;
    expect(clerkWaitDelayMs(undefined, 0, top)).toBeLessThan(5_000);
    expect(clerkWaitDelayMs(undefined, 1, top)).toBeLessThan(10_000);
    expect(clerkWaitDelayMs(undefined, 1, top)).toBeGreaterThanOrEqual(9_000);
    expect(clerkWaitDelayMs(undefined, 3, top)).toBeGreaterThanOrEqual(39_000);
    for (const count of [4, 5, 9, 50]) {
      expect(clerkWaitDelayMs(undefined, count, top)).toBeLessThan(60_000);
      expect(clerkWaitDelayMs(undefined, count, top)).toBeGreaterThanOrEqual(59_000);
    }
    expect(clerkWaitDelayMs(undefined, 4, () => 0)).toBe(0);
  });

  test("Retry-After wins when it is longer, the back-off when it is", () => {
    expect(clerkWaitDelayMs(30_000, 0, () => 0.5)).toBe(30_000);
    expect(clerkWaitDelayMs(1_000, 4, () => 0.5)).toBe(30_000);
    expect(clerkWaitDelayMs(0, 0, () => 0.5)).toBe(2_500);
  });
});

describe("recordClerkWait: the 10-minute budget from the first wait", () => {
  test("the first wait starts the clock, the count goes up, the budget ends 10 minutes on", () => {
    const first = recordClerkWait(undefined, 1_000);
    expect(first).toEqual({ state: { since: 1_000, count: 1 }, within: true, delayCount: 0 });
    const later = recordClerkWait(first.state, 1_000 + CLERK_WAIT_BUDGET_MS - 1);
    expect(later).toEqual({ state: { since: 1_000, count: 2 }, within: true, delayCount: 1 });
    const past = recordClerkWait(later.state, 1_000 + CLERK_WAIT_BUDGET_MS);
    expect(past.within).toBe(false);
    expect(past.state.since).toBe(1_000);
  });
});
