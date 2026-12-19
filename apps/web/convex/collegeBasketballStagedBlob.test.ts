/**
 * NEO-835: the college basketball run's staged-blob record, on the
 * `mcbbRosters` row of `basketballSyncState`. Ported from the football record's
 * tests (`cfbdBudget.test.ts`); the one difference is that no lease means no
 * record.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const makeT = () => convexTest(schema, modules);
type T = ReturnType<typeof makeT>;

const { recordStagedBlob, clearStagedBlob } = internal.collegeBasketballStagedBlob;

const store = (t: T, body: string) => t.run((ctx) => ctx.storage.store(new Blob([body])));
const exists = (t: T, id: Id<"_storage">) =>
  t.run(async (ctx) => (await ctx.storage.getUrl(id)) !== null);
const collegeRow = (t: T) =>
  t.run((ctx) =>
    ctx.db
      .query("basketballSyncState")
      .withIndex("by_pass", (q) => q.eq("pass", "mcbbRosters"))
      .first(),
  );
const stagedOf = async (t: T) => (await collegeRow(t))?.stagedBlob ?? null;

/** Give the college lease to `runId`, or release it. */
async function lease(t: T, runId: string | null) {
  const value = runId === null ? undefined : { runId, expiresAt: Date.now() + 60_000 };
  const row = await collegeRow(t);
  await t.run(async (ctx) => {
    if (row) await ctx.db.patch(row._id, { lease: value });
    else await ctx.db.insert("basketballSyncState", { pass: "mcbbRosters", ...(value ? { lease: value } : {}) });
  });
}

describe("the college basketball staged blob record", () => {
  test("records the run's blob; the next run's record deletes the orphan", async () => {
    const t = makeT();
    const first = await store(t, "one");
    const second = await store(t, "two");
    await lease(t, "r1");
    expect(await t.mutation(recordStagedBlob, { runId: "r1", storageId: first })).toEqual({ recorded: true });
    expect(await stagedOf(t)).toEqual({ runId: "r1", storageId: first });
    await lease(t, "r2");
    expect(await t.mutation(recordStagedBlob, { runId: "r2", storageId: second })).toEqual({ recorded: true });
    expect(await stagedOf(t)).toEqual({ runId: "r2", storageId: second });
    expect(await exists(t, first)).toBe(false);
    expect(await exists(t, second)).toBe(true);
  });

  test("a stale caller (the lease is another run's) deletes only its own file and leaves the other run's blob and record", async () => {
    const t = makeT();
    const mine = await store(t, "one");
    await lease(t, "r2");
    await t.mutation(recordStagedBlob, { runId: "r2", storageId: mine });
    const stale = await store(t, "two");
    expect(await t.mutation(recordStagedBlob, { runId: "r1", storageId: stale })).toEqual({ recorded: false });
    expect(await stagedOf(t)).toEqual({ runId: "r2", storageId: mine });
    expect((await collegeRow(t))?.lease?.runId).toBe("r2");
    expect(await exists(t, mine)).toBe(true);
    expect(await exists(t, stale)).toBe(false);
    // the lease holder itself still records and replaces its own earlier file
    const again = await store(t, "three");
    expect(await t.mutation(recordStagedBlob, { runId: "r2", storageId: again })).toEqual({ recorded: true });
    expect(await stagedOf(t)).toEqual({ runId: "r2", storageId: again });
    expect(await exists(t, mine)).toBe(false);
  });

  test("no lease at all: not recorded, and the caller's file is gone (unlike football's)", async () => {
    const t = makeT();
    const noRow = await store(t, "one");
    expect(await t.mutation(recordStagedBlob, { runId: "r1", storageId: noRow })).toEqual({ recorded: false });
    expect(await stagedOf(t)).toBeNull();
    expect(await exists(t, noRow)).toBe(false);

    // A fetch that outlives its run: the lease was held, then released.
    await lease(t, "r1");
    await lease(t, null);
    const late = await store(t, "two");
    expect(await t.mutation(recordStagedBlob, { runId: "r1", storageId: late })).toEqual({ recorded: false });
    expect(await stagedOf(t)).toBeNull();
    expect(await exists(t, late)).toBe(false);
  });

  test("recording the same file again keeps it", async () => {
    const t = makeT();
    const id = await store(t, "one");
    await lease(t, "r1");
    await t.mutation(recordStagedBlob, { runId: "r1", storageId: id });
    await t.mutation(recordStagedBlob, { runId: "r1", storageId: id });
    expect(await exists(t, id)).toBe(true);
    expect(await stagedOf(t)).toEqual({ runId: "r1", storageId: id });
  });

  test("clear with a run id removes only that run's entry; without one, whatever is there", async () => {
    const t = makeT();
    const id = await store(t, "one");
    await lease(t, "r1");
    await t.mutation(recordStagedBlob, { runId: "r1", storageId: id });
    expect(await t.mutation(clearStagedBlob, { runId: "other" })).toEqual({ cleared: false });
    expect(await stagedOf(t)).not.toBeNull();
    expect(await t.mutation(clearStagedBlob, { runId: "r1" })).toEqual({ cleared: true });
    expect(await stagedOf(t)).toBeNull();
    expect(await exists(t, id)).toBe(false);
    // the lease on the same row is untouched, and a retry is a no-op
    expect((await collegeRow(t))?.lease?.runId).toBe("r1");
    expect(await t.mutation(clearStagedBlob, { runId: "r1" })).toEqual({ cleared: false });

    // A crashed run's orphan, cleared by the next run before it records.
    const orphan = await store(t, "two");
    await t.mutation(recordStagedBlob, { runId: "r1", storageId: orphan });
    await lease(t, "r2");
    expect(await t.mutation(clearStagedBlob, {})).toEqual({ cleared: true });
    expect(await exists(t, orphan)).toBe(false);
  });

  test("a file that is already gone does not block clearing the record", async () => {
    const t = makeT();
    const id = await store(t, "one");
    await lease(t, "r1");
    await t.mutation(recordStagedBlob, { runId: "r1", storageId: id });
    await t.run((ctx) => ctx.storage.delete(id));
    expect(await t.mutation(clearStagedBlob, { runId: "r1" })).toEqual({ cleared: true });
    expect(await stagedOf(t)).toBeNull();
  });

  test("clear with no row is a no-op and does not create one", async () => {
    const t = makeT();
    expect(await t.mutation(clearStagedBlob, {})).toEqual({ cleared: false });
    const n = await t.run(async (ctx) => (await ctx.db.query("basketballSyncState").collect()).length);
    expect(n).toBe(0);
  });
});
