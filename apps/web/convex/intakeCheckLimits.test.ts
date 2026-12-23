/**
 * NEO-939 — the daily card check limits, against the real rate limiter
 * component.
 */

import { DAY, RateLimiter } from "@convex-dev/rate-limiter";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { components } from "./_generated/api";
import { takeIntakeChecks } from "./intakeCheckLimits";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

function setUp() {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t, "rateLimiter");
  const take = (owner: string, wanted: number, perOwner: number, perDeployment: number) =>
    t.run((ctx) =>
      takeIntakeChecks(ctx, owner, wanted, { cardsPerOwnerPerDay: perOwner, cardsPerDay: perDeployment }),
    );
  return { t, take };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-05-10T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("takeIntakeChecks", () => {
  test("grants a chunk, then only what is left, then nothing", async () => {
    const { take } = setUp();
    expect(await take("a", 30, 50, 1000)).toBe(30);
    expect(await take("a", 30, 50, 1000)).toBe(20);
    expect(await take("a", 30, 50, 1000)).toBe(0);
    // Each collector has a count of their own.
    expect(await take("b", 30, 50, 1000)).toBe(30);
  });

  test("starts again the next day", async () => {
    const { take } = setUp();
    expect(await take("a", 5, 5, 100)).toBe(5);
    expect(await take("a", 1, 5, 100)).toBe(0);
    vi.setSystemTime(new Date("2026-05-11T00:00:01Z"));
    expect(await take("a", 5, 5, 100)).toBe(5);
  });

  test("the deployment limit holds across collectors, and spends no more of a collector's", async () => {
    const { t, take } = setUp();
    expect(await take("a", 8, 100, 10)).toBe(8);
    expect(await take("b", 8, 100, 10)).toBe(2);
    expect(await take("b", 8, 100, 10)).toBe(0);
    // b was charged the 2 that were granted, not the 8 asked for twice.
    const left = (count: number) =>
      t.run(async (ctx) => {
        const check = await new RateLimiter(components.rateLimiter).check(ctx, "intakeCardChecksOwner", {
          key: "b",
          count,
          config: { kind: "fixed window", period: DAY, start: 0, rate: 100 },
        });
        return check.ok;
      });
    expect(await left(98)).toBe(true);
    expect(await left(99)).toBe(false);
  });

  test("a sharded deployment limit takes a chunk larger than one shard holds", async () => {
    const { take } = setUp();
    expect(await take("a", 1500, 3000, 5000)).toBe(1500);
  });

  test("a limit of 0 grants nothing without asking the component", async () => {
    // Unregistered: asking it would throw.
    const t = convexTest(schema, modules);
    const run = (perOwner: number, perDeployment: number) =>
      t.run((ctx) =>
        takeIntakeChecks(ctx, "a", 10, { cardsPerOwnerPerDay: perOwner, cardsPerDay: perDeployment }),
      );
    expect(await run(0, 100)).toBe(0);
    expect(await run(100, 0)).toBe(0);
  });

  test("asking for nothing takes nothing", async () => {
    const { take } = setUp();
    expect(await take("a", 0, 5, 5)).toBe(0);
    expect(await take("a", -3, 5, 5)).toBe(0);
    expect(await take("a", 5, 5, 5)).toBe(5);
  });

  test("reads the limits from the deployment when none are passed", async () => {
    process.env.INTAKE_CARDS_PER_OWNER_PER_DAY = "3";
    const { t } = setUp();
    expect(await t.run((ctx) => takeIntakeChecks(ctx, "a", 10))).toBe(3);
    delete process.env.INTAKE_CARDS_PER_OWNER_PER_DAY;
  });
});
