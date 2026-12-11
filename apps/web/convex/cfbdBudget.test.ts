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

  test("a stale caller (the lease is another run's) deletes only its own file and leaves the other run's blob and record", async () => {
    const t = convexTest(schema, modules);
    const mine = await store(t, "one");
    await t.mutation(internal.cfbdBudget.recordStagedBlob, { runId: "r2", storageId: mine });
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("footballSyncState")
        .withIndex("by_pass", (q) => q.eq("pass", "collegeRosters"))
        .first();
      await ctx.db.patch(row!._id, { lease: { runId: "r2", expiresAt: Date.now() + 60_000 } });
    });
    const stale = await store(t, "two");
    expect(await t.mutation(internal.cfbdBudget.recordStagedBlob, { runId: "r1", storageId: stale })).toEqual({
      recorded: false,
    });
    expect(await stagedOf(t)).toEqual({ runId: "r2", storageId: mine });
    expect(await exists(t, mine)).toBe(true);
    expect(await exists(t, stale)).toBe(false);
    // the lease holder itself still records and replaces its own earlier file
    const again = await store(t, "three");
    expect(await t.mutation(internal.cfbdBudget.recordStagedBlob, { runId: "r2", storageId: again })).toEqual({
      recorded: true,
    });
    expect(await stagedOf(t)).toEqual({ runId: "r2", storageId: again });
    expect(await exists(t, mine)).toBe(false);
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

describe("the budget adversarial (NEO-772)", () => {
  test("a thousand reserves in one month grant exactly 800 and never move the count past it", () => {
    let calls: { month: string; calls: number } | undefined;
    let granted = 0;
    for (let i = 0; i < 1000; i++) {
      const got = reserveCall(calls, JAN);
      if (got.ok) {
        granted += 1;
        calls = got.next;
      }
    }
    expect(granted).toBe(800);
    expect(calls).toEqual({ month: "2027-01", calls: 800 });
  });

  test("the month turns at the UTC instant, not the local one", () => {
    const lastMs = Date.UTC(2026, 11, 31, 23, 59, 59, 999);
    const prev = { month: "2026-12", calls: 800 };
    expect(reserveCall(prev, lastMs)).toEqual({ ok: false, calls: 800 });
    expect(reserveCall(prev, lastMs + 1)).toEqual({ ok: true, next: { month: "2027-01", calls: 1 } });
  });

  test("a month-old count at the budget does not block the new month, a full count in the same month does", () => {
    expect(reserveCall({ month: "2026-02", calls: 800 }, JAN).ok).toBe(true);
    expect(reserveCall({ month: "2027-01", calls: 800 }, JAN).ok).toBe(false);
  });

  test("a stricter budget argument is honoured (the cap is a parameter, 800 only the default)", () => {
    expect(reserveCall({ month: "2027-01", calls: 3 }, JAN, 3)).toEqual({ ok: false, calls: 3 });
  });

  test("concurrent reserves from 798 hand out exactly two, whatever the interleaving", async () => {
    const t = makeT();
    await t.run((ctx) =>
      ctx.db.insert("footballSyncState", { pass: "collegeRosters", cfbdCalls: { month: "2027-01", calls: 798 } }),
    );
    const results = await Promise.all(
      Array.from({ length: 6 }, () => t.mutation(internal.cfbdBudget.reserveCfbdCall, { now: JAN })),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    const row = await t.run((ctx) =>
      ctx.db.query("footballSyncState").withIndex("by_pass", (q) => q.eq("pass", "collegeRosters")).first(),
    );
    expect(row?.cfbdCalls).toEqual({ month: "2027-01", calls: 800 });
  });

  test("concurrent first-ever reserves create one college row, not several", async () => {
    const t = makeT();
    await Promise.all(Array.from({ length: 4 }, () => t.mutation(internal.cfbdBudget.reserveCfbdCall, { now: JAN })));
    const rows = await t.run((ctx) =>
      ctx.db.query("footballSyncState").withIndex("by_pass", (q) => q.eq("pass", "collegeRosters")).collect(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].cfbdCalls?.calls).toBe(4);
  });

  // A reserve whose `now` is from an EARLIER month than the stored count (an action that read its
  // clock just before midnight UTC, committing after another run's January reserve) never erases it.
  test("a reserve stamped with an earlier month than the stored count does not erase that count", () => {
    const got = reserveCall({ month: "2027-01", calls: 500 }, Date.UTC(2026, 11, 31, 23, 59, 59));
    expect(got).toEqual({ ok: true, next: { month: "2027-01", calls: 501 } });
    // and the budget still binds on the newer month's count
    expect(reserveCall({ month: "2027-01", calls: 800 }, Date.UTC(2026, 11, 31, 23, 59, 59))).toEqual({
      ok: false,
      calls: 800,
    });
  });
});
