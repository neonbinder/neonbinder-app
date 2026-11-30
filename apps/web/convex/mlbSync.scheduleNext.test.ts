/**
 * NEO-677 delta fix (D2): a throw while scheduling the next step happens outside
 * every step's own try. It must still end in `finish`, which records the failure
 * and releases the lease, and (for a real night) throws so Sentry hears of it.
 * A dry run never throws.
 */
import { describe, expect, test, vi } from "vitest";
import type { ActionCtx } from "./_generated/server";
import { emptyRunCounts } from "./lib/mlbSync/runCounts";
import { scheduleNext } from "./mlbSync";

type Call = { args: Record<string, unknown> };

function fakeCtx(runAfter: () => Promise<unknown>) {
  const mutations: Call[] = [];
  const ctx = {
    scheduler: { runAfter: vi.fn(runAfter) },
    runMutation: vi.fn(async (_ref: unknown, args: Record<string, unknown>) => {
      mutations.push({ args });
      return null;
    }),
    runAction: vi.fn(async () => null),
  };
  return { ctx: ctx as unknown as ActionCtx, mutations, raw: ctx };
}

const run = (dryRun: boolean) => ({
  runId: "run-1",
  startedAt: Date.now() - 1000,
  dryRun,
  override: false,
  cursors: {},
});
const carry = () => ({
  phase: "plan" as const,
  seasons: {},
  teams: [],
  skipRosters: false,
  counts: emptyRunCounts(),
  failures: [],
  planned: [],
});

describe("scheduleNext", () => {
  test("schedules the step and does nothing else when the scheduler answers", async () => {
    const { ctx, mutations, raw } = fakeCtx(async () => "id");
    await scheduleNext(ctx, run(false), "rosters", { kind: "people" }, carry());
    expect(raw.scheduler.runAfter).toHaveBeenCalledTimes(1);
    expect(mutations).toEqual([]);
  });

  test("a refused schedule on a real night finishes the run with the failure, then throws", async () => {
    const { ctx, mutations } = fakeCtx(async () => {
      throw new Error("argument too large");
    });
    const c = carry();
    await expect(
      scheduleNext(ctx, run(false), "rosters", { kind: "people" }, c),
    ).rejects.toThrow(/could not schedule its next step/);
    // finishRun ran once: the failure is recorded and the lease released by it.
    expect(mutations).toHaveLength(1);
    const passes = mutations[0].args.passes as Record<string, { outcome: string; error?: string; detail: { failures: string[] } }>;
    expect(passes.rosters.outcome).toBe("failed");
    expect(passes.rosters.detail.failures.join(" ")).toMatch(/next step could not be scheduled: argument too large/);
    expect(mutations[0].args).toMatchObject({ runId: "run-1", dryRun: false });
    expect(c.failures).toHaveLength(1);
  });

  test("a refused schedule on a dry run is reported, never thrown", async () => {
    const { ctx, mutations } = fakeCtx(async () => {
      throw new Error("argument too large");
    });
    await scheduleNext(ctx, run(true), "people", { kind: "end" }, carry());
    expect(mutations).toHaveLength(1);
    expect(mutations[0].args).toMatchObject({ dryRun: true });
  });
});
