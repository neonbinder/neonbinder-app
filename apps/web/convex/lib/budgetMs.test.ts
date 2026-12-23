import { describe, expect, test } from "vitest";
import { BUDGET_MS_FLOOR, clampBudgetMs } from "./budgetMs";

const DEFAULT = 240_000;

describe("clampBudgetMs (NEO-928)", () => {
  test("omitted is today's default, exactly", () => {
    expect(clampBudgetMs(undefined, DEFAULT)).toBe(DEFAULT);
  });

  test("a value inside the range is kept", () => {
    expect(clampBudgetMs(20_000, DEFAULT)).toBe(20_000);
    expect(clampBudgetMs(BUDGET_MS_FLOOR, DEFAULT)).toBe(BUDGET_MS_FLOOR);
    expect(clampBudgetMs(DEFAULT, DEFAULT)).toBe(DEFAULT);
  });

  test("below the 5 s floor is raised to it, never to zero", () => {
    expect(BUDGET_MS_FLOOR).toBe(5_000);
    expect(clampBudgetMs(0, DEFAULT)).toBe(5_000);
    expect(clampBudgetMs(-1, DEFAULT)).toBe(5_000);
    expect(clampBudgetMs(4_999, DEFAULT)).toBe(5_000);
  });

  test("above the default is cut to the default: a caller never gets more than the web app", () => {
    expect(clampBudgetMs(DEFAULT + 1, DEFAULT)).toBe(DEFAULT);
    expect(clampBudgetMs(Number.MAX_SAFE_INTEGER, DEFAULT)).toBe(DEFAULT);
    expect(clampBudgetMs(Infinity, DEFAULT)).toBe(DEFAULT);
  });

  test("not a number is the default", () => {
    expect(clampBudgetMs(Number.NaN, DEFAULT)).toBe(DEFAULT);
  });
});
