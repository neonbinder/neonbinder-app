/**
 * NEO-694 — the pool lane for Tidy Up's name lookups: `enqueueTidyLookups`
 * puts work items on the 5-wide `wikidataPool` 25 per mutation and continues
 * through the scheduler, each carrying the completion backstop and the
 * generation it was asked under; `onTidyLookupComplete` is that backstop.
 *
 * convex-test cannot mount the workpool component, so the real `Workpool`
 * instance is spied on (as `wikidataPool.retry.test.ts` does) and the
 * continuation is read from the held scheduler.
 */

import { convexTest } from "convex-test";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { WIKIDATA_ENQUEUE_CHUNK_SIZE, wikidataPool } from "./wikidataPool";
import { cancelScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
const live: T[] = [];
beforeEach(() => {
  // Hold the scheduler: the continuation is read, then run by hand.
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function seedRows(count: number) {
  const t = convexTest(schema, modules);
  live.push(t);
  const ids = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    const out: Array<Id<"tidyLookups">> = [];
    for (let i = 0; i < count; i++) {
      out.push(
        await ctx.db.insert("tidyLookups", {
          leafId: sportId,
          kind: "player",
          nameKey: `name ${i}`,
          name: `Name ${i}`,
          sportId,
          status: "queued",
          gen: 0,
          expiresAt: Date.now() + 60_000,
        }),
      );
    }
    return out;
  });
  return { t, ids };
}

const continuation = async (t: T) => {
  const all = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return all.filter((r) => r.name.includes("enqueueTidyLookups") && r.state.kind === "pending");
};

describe("enqueueTidyLookups", () => {
  test("enqueues 25 per mutation on the pool, each with its completion backstop, then schedules the rest", async () => {
    const { t, ids } = await seedRows(60);
    const spy = vi.spyOn(wikidataPool, "enqueueAction").mockImplementation(async () => "work" as never);
    const items = ids.map((rowId, i) => ({ rowId, gen: i % 3 }));

    await t.mutation(internal.wikidataPool.enqueueTidyLookups, { items });
    expect(WIKIDATA_ENQUEUE_CHUNK_SIZE).toBe(25);
    expect(spy).toHaveBeenCalledTimes(25);
    const first = spy.mock.calls[0];
    expect(getFunctionName(first[1] as never)).toBe("adapters/wikidata:runTidyLookup");
    expect(first[2]).toEqual({ rowId: ids[0], gen: 0 });
    expect(getFunctionName((first[3] as { onComplete: never }).onComplete)).toBe(
      "wikidataPool:onTidyLookupComplete",
    );
    expect((first[3] as { context: unknown }).context).toEqual({ rowId: ids[0], gen: 0 });
    // The generation each item was asked under rides along.
    expect(spy.mock.calls[2][2]).toEqual({ rowId: ids[2], gen: 2 });

    let next = await continuation(t);
    expect(next).toHaveLength(1);
    expect(next[0].args[0]).toMatchObject({ from: 25 });
    await t.mutation(internal.wikidataPool.enqueueTidyLookups, next[0].args[0] as never);
    expect(spy).toHaveBeenCalledTimes(50);

    next = await continuation(t);
    expect(next).toHaveLength(2);
    const last = next.find((r) => (r.args[0] as { from?: number }).from === 50)!;
    await t.mutation(internal.wikidataPool.enqueueTidyLookups, last.args[0] as never);
    expect(spy).toHaveBeenCalledTimes(60);
    expect(await continuation(t)).toHaveLength(2);
  });

  test("a short list is one mutation and schedules nothing", async () => {
    const { t, ids } = await seedRows(3);
    const spy = vi.spyOn(wikidataPool, "enqueueAction").mockImplementation(async () => "work" as never);
    await t.mutation(internal.wikidataPool.enqueueTidyLookups, {
      items: ids.map((rowId) => ({ rowId, gen: 0 })),
    });
    expect(spy).toHaveBeenCalledTimes(3);
    expect(await continuation(t)).toEqual([]);
  });
});

describe("onTidyLookupComplete", () => {
  const result = { kind: "failed" as const, error: "wikidata_unavailable kind=player reason=timeout" };

  test("a row still queued at the item's generation becomes error", async () => {
    const { t, ids } = await seedRows(1);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await t.mutation(internal.wikidataPool.onTidyLookupComplete, {
      workId: "w1",
      context: { rowId: ids[0], gen: 0 },
      result,
    });
    expect((await t.run((ctx) => ctx.db.get(ids[0])))!.status).toBe("error");
  });

  test("an answered row, a newer generation and a deleted row are left alone", async () => {
    const { t, ids } = await seedRows(3);
    await t.run(async (ctx) => {
      await ctx.db.patch(ids[0], { status: "ready" });
      await ctx.db.patch(ids[1], { gen: 1 });
      await ctx.db.delete(ids[2]);
    });
    for (const rowId of ids) {
      await t.mutation(internal.wikidataPool.onTidyLookupComplete, {
        workId: "w",
        context: { rowId, gen: 0 },
        result,
      });
    }
    expect((await t.run((ctx) => ctx.db.get(ids[0])))!.status).toBe("ready");
    expect((await t.run((ctx) => ctx.db.get(ids[1])))!.status).toBe("queued");
  });
});
