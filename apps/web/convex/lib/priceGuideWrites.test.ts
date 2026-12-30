/**
 * NEO-1098 — scheduling a price read from an Add Cards run: what is scheduled,
 * and that a failure to schedule reaches neither the run nor its sync.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { schedulePriceRead, schedulePriceReadsOnMatch } from "./priceGuideWrites";

const runId = "run1" as Id<"intakeRuns">;
const variantId = "variant1" as Id<"selectorOptions">;
const card = "card1" as Id<"cardChecklist">;
const run = { _id: runId, userId: "u1", createdAt: 42, variantId, defaults: { condition: "Good" as const } };

function stub(runAfter = vi.fn(async (_delay: number, _ref: unknown, _args: unknown) => "f1")) {
  return { ctx: { scheduler: { runAfter } } as unknown as MutationCtx, runAfter };
}

afterEach(() => vi.restoreAllMocks());

describe("schedulePriceRead", () => {
  test("asks for the checklist under the run's condition, since the run started", async () => {
    const { ctx, runAfter } = stub();
    await schedulePriceRead(ctx, run, variantId);
    expect(runAfter.mock.calls.map((c) => [c[0], c[2]])).toEqual([
      [0, { ownerId: "u1", checklistId: variantId, condition: "Good", since: 42 }],
    ]);
  });

  test("a match schedules the run's checklist, or the walk over its cards for a wider pick", async () => {
    const one = stub();
    await schedulePriceReadsOnMatch(one.ctx, run, [{ cardId: card }]);
    expect(one.runAfter.mock.calls.map((c) => c[2])).toEqual([
      { ownerId: "u1", checklistId: variantId, condition: "Good", since: 42 },
    ]);
    const wide = stub();
    await schedulePriceReadsOnMatch(wide.ctx, { ...run, variantId: undefined }, [{}, { cardId: card }]);
    expect(wide.runAfter.mock.calls.map((c) => c[2])).toEqual([{ runId }]);
  });

  test("a graded run, or a page with no card matched, schedules nothing", async () => {
    const { ctx, runAfter } = stub();
    const graded = { ...run, defaults: { grading: { grader: "PSA" as const, grade: "10" } } };
    await schedulePriceRead(ctx, graded, variantId);
    await schedulePriceReadsOnMatch(ctx, graded, [{ cardId: card }]);
    await schedulePriceReadsOnMatch(ctx, run, [{}]);
    expect(runAfter).not.toHaveBeenCalled();
  });

  test("a failure to schedule is logged and swallowed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ctx } = stub(
      vi.fn(async () => {
        throw new Error("too many scheduled");
      }),
    );
    await expect(schedulePriceRead(ctx, run, variantId)).resolves.toBeUndefined();
    await expect(schedulePriceReadsOnMatch(ctx, { ...run, variantId: undefined }, [{ cardId: card }])).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0][0])).toContain("price_guide_schedule_failed");
  });
});
