/**
 * NEO-924 — the dryRun probe: a ConvexError's structured data survives
 * `ctx.runMutation` from an action, and the mutation's writes and scheduled
 * calls are rolled back.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

describe("dryRun probe", () => {
  test("ConvexError data survives runMutation; writes and scheduled calls roll back", async () => {
    const t = convexTest(schema, modules);
    const out = await t.action(internal.tidyAnswers.dryRunProbe, { value: 41 });
    expect(out.isConvexError).toBe(true);
    expect(out.caught).toEqual({ dryRunResult: { wrote: 41, nested: { list: [1, 2, 3] } } });
    expect(out.before).toEqual({ numbers: 0, scheduled: 0 });
    expect(out.after).toEqual({ numbers: 0, scheduled: 0 });
    const rows = await t.run(async (ctx) => ({
      numbers: await ctx.db.query("numbers").collect(),
      scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
    }));
    expect(rows.numbers).toEqual([]);
    expect(rows.scheduled).toEqual([]);
  });

  test("the same mutation without the throw would have written and scheduled (the probe can fail)", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await ctx.db.insert("numbers", { value: 1 });
      await ctx.scheduler.runAfter(0, internal.tidyAnswers.dryRunProbeScheduled, { value: 2 });
    });
    const counts = await t.query(internal.tidyAnswers.dryRunProbeCounts, {});
    expect(counts).toEqual({ numbers: 1, scheduled: 1 });
  });
});
