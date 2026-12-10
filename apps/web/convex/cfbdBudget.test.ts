/**
 * NEO-772 (C2, P3): the CFBD monthly call budget and the staged-blob record.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { CFBD_MONTHLY_BUDGET, reserveCall } from "./cfbdBudget";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const JAN = Date.UTC(2027, 0, 15, 12);
const FEB = Date.UTC(2027, 1, 1, 0, 0, 1);

const makeT = () => convexTest(schema, modules);
type T = ReturnType<typeof makeT>;

describe("reserveCall (pure)", () => {
  test("starts at 1 from nothing, then counts up", () => {
    expect(reserveCall(undefined, JAN)).toEqual({ ok: true, next: { month: "2027-01", calls: 1 } });
    expect(reserveCall({ month: "2027-01", calls: 41 }, JAN)).toEqual({
      ok: true,
      next: { month: "2027-01", calls: 42 },
    });
  });

  test("refuses at 800, and 799 is the last reserve", () => {
    expect(CFBD_MONTHLY_BUDGET).toBe(800);
    expect(reserveCall({ month: "2027-01", calls: 799 }, JAN)).toEqual({
      ok: true,
      next: { month: "2027-01", calls: 800 },
    });
    expect(reserveCall({ month: "2027-01", calls: 800 }, JAN)).toEqual({ ok: false, calls: 800 });
    expect(reserveCall({ month: "2027-01", calls: 950 }, JAN)).toEqual({ ok: false, calls: 950 });
  });

  test("a new UTC month restarts at 0", () => {
    expect(reserveCall({ month: "2027-01", calls: 800 }, FEB)).toEqual({
      ok: true,
      next: { month: "2027-02", calls: 1 },
    });
    // the last instant of January UTC is still January
    expect(reserveCall({ month: "2027-01", calls: 800 }, Date.UTC(2027, 1, 1) - 1)).toEqual({ ok: false, calls: 800 });
  });
});

describe("reserveCfbdCall", () => {
  test("creates the college row on first use and counts every reserve", async () => {
    const t = convexTest(schema, modules);
    const a = await t.mutation(internal.cfbdBudget.reserveCfbdCall, { now: JAN });
    const b = await t.mutation(internal.cfbdBudget.reserveCfbdCall, { now: JAN });
    expect(a).toEqual({ ok: true, calls: 1 });
    expect(b).toEqual({ ok: true, calls: 2 });
    const rows = await t.run((ctx) =>
      ctx.db.query("footballSyncState").withIndex("by_pass", (q) => q.eq("pass", "collegeRosters")).collect(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].cfbdCalls).toEqual({ month: "2027-01", calls: 2 });
  });

  test("refuses at the budget without changing the count, never decrements, restarts next month", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) =>
      ctx.db.insert("footballSyncState", {
        pass: "collegeRosters",
        cfbdCalls: { month: "2027-01", calls: 799 },
        lease: { runId: "r", expiresAt: 5 },
      }),
    );
    expect(await t.mutation(internal.cfbdBudget.reserveCfbdCall, { now: JAN })).toEqual({ ok: true, calls: 800 });
    expect(await t.mutation(internal.cfbdBudget.reserveCfbdCall, { now: JAN })).toEqual({ ok: false, calls: 800 });
    expect(await t.mutation(internal.cfbdBudget.reserveCfbdCall, { now: JAN })).toEqual({ ok: false, calls: 800 });
    expect(await t.mutation(internal.cfbdBudget.reserveCfbdCall, { now: FEB })).toEqual({ ok: true, calls: 1 });
    const row = await t.run((ctx) =>
      ctx.db.query("footballSyncState").withIndex("by_pass", (q) => q.eq("pass", "collegeRosters")).first(),
    );
    expect(row?.cfbdCalls).toEqual({ month: "2027-02", calls: 1 });
    // the lease on the same row is untouched
    expect(row?.lease).toEqual({ runId: "r", expiresAt: 5 });
  });
});

describe("the staged blob record", () => {
  const store = (t: T, body: string) =>
    t.run((ctx) => ctx.storage.store(new Blob([body])));
  const stagedOf = (t: T) =>
    t.run(async (ctx) => {
      const row = await ctx.db
        .query("footballSyncState")
        .withIndex("by_pass", (q) => q.eq("pass", "collegeRosters"))
        .first();
      return row?.cfbdStagedBlob ?? null;
    });
  const exists = (t: T, id: string) =>
    t.run(async (ctx) => (await ctx.storage.getUrl(id as never)) !== null);

  test("records the run's blob; the next run's record deletes the orphan", async () => {
    const t = convexTest(schema, modules);
    const first = await store(t, "one");
    const second = await store(t, "two");
    await t.mutation(internal.cfbdBudget.recordStagedBlob, { runId: "r1", storageId: first });
    expect(await stagedOf(t)).toEqual({ runId: "r1", storageId: first });
    await t.mutation(internal.cfbdBudget.recordStagedBlob, { runId: "r2", storageId: second });
    expect(await stagedOf(t)).toEqual({ runId: "r2", storageId: second });
    expect(await exists(t, first)).toBe(false);
    expect(await exists(t, second)).toBe(true);
  });

  test("recording the same file again keeps it", async () => {
    const t = convexTest(schema, modules);
    const id = await store(t, "one");
    await t.mutation(internal.cfbdBudget.recordStagedBlob, { runId: "r1", storageId: id });
    await t.mutation(internal.cfbdBudget.recordStagedBlob, { runId: "r1", storageId: id });
    expect(await exists(t, id)).toBe(true);
  });

  test("clear with a run id removes only that run's entry; without one, whatever is there", async () => {
    const t = convexTest(schema, modules);
    const id = await store(t, "one");
    await t.mutation(internal.cfbdBudget.recordStagedBlob, { runId: "r1", storageId: id });
    expect(await t.mutation(internal.cfbdBudget.clearStagedBlob, { runId: "other" })).toEqual({ cleared: false });
    expect(await stagedOf(t)).not.toBeNull();
    expect(await t.mutation(internal.cfbdBudget.clearStagedBlob, { runId: "r1" })).toEqual({ cleared: true });
    expect(await stagedOf(t)).toBeNull();
    expect(await exists(t, id)).toBe(false);
    // a retry is a no-op
    expect(await t.mutation(internal.cfbdBudget.clearStagedBlob, { runId: "r1" })).toEqual({ cleared: false });

    const again = await store(t, "two");
    await t.mutation(internal.cfbdBudget.recordStagedBlob, { runId: "r2", storageId: again });
    expect(await t.mutation(internal.cfbdBudget.clearStagedBlob, {})).toEqual({ cleared: true });
    expect(await exists(t, again)).toBe(false);
  });

  test("clear with no row is a no-op and does not create one", async () => {
    const t = convexTest(schema, modules);
    expect(await t.mutation(internal.cfbdBudget.clearStagedBlob, {})).toEqual({ cleared: false });
    const n = await t.run(async (ctx) => (await ctx.db.query("footballSyncState").collect()).length);
    expect(n).toBe(0);
  });
});
