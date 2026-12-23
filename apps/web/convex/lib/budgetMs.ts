/**
 * The time budget a public set-pass action accepts from a caller (NEO-928 D6).
 *
 * `tidyOpenPass.runSet` and `tidyWorklist.setWorklist` work until a budget is
 * spent and hand back a cursor. A remote client with a short request window (the
 * MCP) asks for a shorter one. The request is clamped into
 * [`BUDGET_MS_FLOOR`, the function's own default]: a caller can never ask for
 * more than the web app gets, nor for so little that a call does no work.
 * Omitted (or not a finite number) is exactly today's default.
 */

/** The shortest budget a caller may ask for. */
export const BUDGET_MS_FLOOR = 5_000;

export function clampBudgetMs(requested: number | undefined, defaultMs: number): number {
  if (requested === undefined || !Number.isFinite(requested)) return defaultMs;
  return Math.min(defaultMs, Math.max(BUDGET_MS_FLOOR, requested));
}
