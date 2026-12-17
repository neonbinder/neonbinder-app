/**
 * NEO-608 — `storeSetBuckets`: the Sets sync's per-brand set stores, in one
 * transaction under one shared write budget. What is pinned is EQUIVALENCE with
 * storing bucket by bucket through `storeSelectorOptions`, and that a budget
 * cut resumes where it stopped and finishes with the same rows. Lives at the
 * convex/ root for the `import.meta.glob` reason in
 * `bscTeamEnrichmentQueue.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { MAX_SYNC_ITEMS } from "./selectorSyncStore";
import {
  SELECTOR_STORE_WRITE_BUDGET,
  SET_BUCKET_FIXED_OPS,
  storeSetBucketsUntilDone,
} from "./selectorOptions";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo608_store_set_buckets",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo608_store_set_buckets",
  name: "Admin User",
  role: "admin",
};

type T = ReturnType<typeof convexTest>;
type Option = { value: string; platformData: { bsc: string } };

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const BRANDS = ["Topps", "Bowman", "Fleer"];

/**
 * NEO-859 — a new set's team lookup spends reads against the shared budget. Here
 * the year has no sport above it, so a name is never looked up and a brand's
 * only cost is its scope: the sport walk (brand, year) and the year walk
 * (brand, year), 4 `get`s, once per brand per transaction.
 */
const BRAND_SCOPE_READS = 4;

/** A year, three brands, and a set already stored under the first of them. */
async function seed(t: T) {
  return t.run(async (ctx) => {
    const year = await ctx.db.insert("selectorOptions", {
      level: "year",
      value: "1997",
      platformData: {},
      features: { sport: "Hockey" },
      children: [],
      lastUpdated: 1,
    });
    const brands: Id<"selectorOptions">[] = [];
    for (const value of BRANDS) {
      brands.push(
        await ctx.db.insert("selectorOptions", {
          level: "manufacturer",
          value,
          platformData: {},
          parentId: year,
          children: [],
          features: { sport: "Hockey", manufacturer: value },
          lastUpdated: 1,
        }),
      );
    }
    // Already stored by name, with no marketplace id yet: a matched item that
    // gets patched, not an insert, so the batch covers both write paths.
    await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Set 0-1",
      platformData: {},
      parentId: brands[0],
      children: [],
      lastUpdated: 1,
    });
    return brands;
  });
}

const options = (bucket: number, size: number): Option[] =>
  Array.from({ length: size }, (_, i) => ({
    value: `Set ${bucket}-${i}`,
    platformData: { bsc: `bsc-${bucket}-${i}` },
  }));

/** Everything a store leaves behind, minus the run-specific ids and times. */
async function stored(t: T, brands: Id<"selectorOptions">[]) {
  return t.run(async (ctx) => {
    const out = [];
    for (const parentId of brands) {
      const rows = await ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) =>
          q.eq("level", "setName").eq("parentId", parentId),
        )
        .collect();
      const parent = await ctx.db.get(parentId);
      out.push({
        sets: rows
          .map((r) => ({
            value: r.value,
            platformData: r.platformData,
            platformLabels: r.platformLabels,
            features: r.features,
            children: r.children,
          }))
          .sort((a, b) => a.value.localeCompare(b.value)),
        parentChildrenAreTheSets:
          JSON.stringify([...(parent?.children ?? [])].sort()) ===
          JSON.stringify(rows.map((r) => r._id).sort()),
      });
    }
    return out;
  });
}

describe("storeSetBuckets (NEO-608)", () => {
  test("stores the same rows and counts as one storeSelectorOptions call per bucket", async () => {
    const sizes = [12, 7, 20];
    const serial = convexTest(schema, modules);
    const serialBrands = await seed(serial);
    const batch = convexTest(schema, modules);
    const batchBrands = await seed(batch);

    const serialResults = [];
    for (const [b, size] of sizes.entries()) {
      serialResults.push(
        await serial
          .withIdentity(ADMIN)
          .mutation(api.selectorOptions.storeSelectorOptions, {
            level: "setName",
            parentId: serialBrands[b],
            options: options(b, size),
          }),
      );
    }
    const out = await batch.mutation(internal.selectorOptions.storeSetBuckets, {
      buckets: sizes.map((size, b) => ({
        parentId: batchBrands[b],
        options: options(b, size),
      })),
    });

    expect(out.resume).toBeNull();
    expect(out.results.map((r) => r.bucketIndex)).toEqual([0, 1, 2]);
    for (const [b, { result }] of out.results.entries()) {
      const expected = serialResults[b];
      expect(result.optionsCount).toBe(expected.optionsCount);
      expect(result.writeOps).toBe(expected.writeOps);
      expect(result.itemsProcessed).toBe(expected.itemsProcessed);
      expect(result.hasMore).toBe(false);
      expect(result.unlinked).toEqual(expected.unlinked);
      expect(result.message).toBe(expected.message);
    }
    expect(await stored(batch, batchBrands)).toEqual(
      await stored(serial, serialBrands),
    );
    // The seeded set was matched and linked, not duplicated.
    const first = (await stored(batch, batchBrands))[0].sets;
    expect(first).toHaveLength(sizes[0]);
    expect(first.find((s) => s.value === "Set 0-1")?.platformData).toEqual({
      bsc: { b0: "bsc-0-1" },
    });
  });

  test("replaying a finished batch writes nothing", async () => {
    const t = convexTest(schema, modules);
    const brands = await seed(t);
    const buckets = brands.map((parentId, b) => ({
      parentId,
      options: options(b, 9),
    }));
    await t.mutation(internal.selectorOptions.storeSetBuckets, { buckets });
    const before = await stored(t, brands);

    const again = await t.mutation(internal.selectorOptions.storeSetBuckets, {
      buckets,
    });

    expect(again.resume).toBeNull();
    expect(again.results.every((r) => r.result.writeOps === 0)).toBe(true);
    expect(await stored(t, brands)).toEqual(before);
  });

  test("a budget cut mid-bucket returns where it stopped, and replaying from there finishes with the same rows", async () => {
    // Bucket 0 takes all but 40 of the budget, bucket 1 is cut after the rest
    // (less each bucket's fixed ops), bucket 2 is not reached.
    const sizes = [SELECTOR_STORE_WRITE_BUDGET - 40, 40, 5];
    const buckets = (brands: Id<"selectorOptions">[]) =>
      sizes.map((size, b) => ({ parentId: brands[b], options: options(b, size) }));

    const serial = convexTest(schema, modules);
    const serialBrands = await seed(serial);
    for (const [b, size] of sizes.entries()) {
      await serial.withIdentity(ADMIN).mutation(
        api.selectorOptions.storeSelectorOptions,
        {
          level: "setName",
          parentId: serialBrands[b],
          options: options(b, size),
        },
      );
    }

    const t = convexTest(schema, modules);
    const brands = await seed(t);
    const page1 = await t.mutation(internal.selectorOptions.storeSetBuckets, {
      buckets: buckets(brands),
    });

    expect(page1.results.map((r) => r.bucketIndex)).toEqual([0, 1]);
    expect(page1.results[0].result.hasMore).toBe(false);
    expect(page1.results[1].result.hasMore).toBe(true);
    // Bucket 0 spent the budget but for 10 and its fixed ops, so bucket 1 was
    // given what was left of those 10 (the first bucket's fixed ops come out),
    // and its own brand's scope reads (NEO-859: the sport walk and the year walk,
    // 4 `get`s here, one set of them per brand) come out of that too.
    expect(page1.results[1].result.itemsProcessed).toBe(
      SELECTOR_STORE_WRITE_BUDGET -
        page1.results[0].result.writeOps -
        SET_BUCKET_FIXED_OPS -
        BRAND_SCOPE_READS,
    );
    expect(page1.resume).toEqual({
      bucketIndex: 1,
      offset: page1.results[1].result.itemsProcessed,
    });
    // Bucket 2 was not touched.
    expect((await stored(t, brands))[2].sets).toEqual([]);

    const page2 = await t.mutation(internal.selectorOptions.storeSetBuckets, {
      buckets: buckets(brands),
      fromBucket: page1.resume!.bucketIndex,
    });

    expect(page2.resume).toBeNull();
    expect(page2.results.map((r) => r.bucketIndex)).toEqual([1, 2]);
    // The cut bucket's last page recomputes over everything it reached.
    expect(page2.results[0].result.optionsCount).toBe(sizes[1]);
    expect(page2.results[1].result.optionsCount).toBe(sizes[2]);
    expect(await stored(t, brands)).toEqual(await stored(serial, serialBrands));
  });

  test("a bucket cut at the budget leaves the buckets after it for the next call", async () => {
    const t = convexTest(schema, modules);
    const brands = await seed(t);
    const page1 = await t.mutation(internal.selectorOptions.storeSetBuckets, {
      buckets: [
        { parentId: brands[0], options: options(0, SELECTOR_STORE_WRITE_BUDGET + 1) },
        { parentId: brands[1], options: options(1, 3) },
      ],
    });
    expect(page1.results.map((r) => r.bucketIndex)).toEqual([0]);
    expect(page1.resume?.bucketIndex).toBe(0);
    expect((await stored(t, brands))[1].sets).toEqual([]);
  });

  test("a re-sync that matches every item (no writes) across buckets over MAX_SYNC_ITEMS splits into more than one call and ends where the serial result does", async () => {
    const size = Math.floor(MAX_SYNC_ITEMS * 0.45);
    const sizes = [size, size, size];
    expect(sizes.reduce((a, b) => a + b, 0)).toBeGreaterThan(MAX_SYNC_ITEMS);
    const buckets = (brands: Id<"selectorOptions">[]) =>
      sizes.map((n, b) => ({ parentId: brands[b], options: options(b, n) }));

    const serial = convexTest(schema, modules);
    const serialBrands = await seed(serial);
    for (const [b, n] of sizes.entries()) {
      let hasMore = true;
      while (hasMore) {
        ({ hasMore } = await serial.withIdentity(ADMIN).mutation(
          api.selectorOptions.storeSelectorOptions,
          { level: "setName", parentId: serialBrands[b], options: options(b, n) },
        ));
      }
    }

    const t = convexTest(schema, modules);
    const brands = await seed(t);
    const first = {
      runMutation: (ref: never, args: never) => t.mutation(ref, args),
    } as unknown as Parameters<typeof storeSetBucketsUntilDone>[0];
    await storeSetBucketsUntilDone(first, buckets(brands));

    // The replay: every item matches, so no write ever spends the budget.
    const replay = await t.mutation(internal.selectorOptions.storeSetBuckets, {
      buckets: buckets(brands),
    });
    expect(replay.results.every((r) => r.result.writeOps === 0)).toBe(true);
    expect(replay.resume).toEqual({ bucketIndex: 2, offset: 0 });

    let calls = 0;
    const ctx = {
      runMutation: (ref: never, args: never) => {
        calls++;
        return t.mutation(ref, args);
      },
    } as unknown as Parameters<typeof storeSetBucketsUntilDone>[0];
    const merged = await storeSetBucketsUntilDone(ctx, buckets(brands));

    expect(calls).toBeGreaterThan(1);
    expect(merged.map((m) => m.optionsCount)).toEqual(sizes);
    expect(await stored(t, brands)).toEqual(await stored(serial, serialBrands));
  }, 60_000);
});

describe("storeSetBucketsUntilDone (NEO-608)", () => {
  test("replays until every bucket is stored and reports each bucket's own count", async () => {
    const sizes = [SELECTOR_STORE_WRITE_BUDGET + 50, 30, SELECTOR_STORE_WRITE_BUDGET - 5];
    const serial = convexTest(schema, modules);
    const serialBrands = await seed(serial);
    for (const [b, size] of sizes.entries()) {
      // What the sync did before: replay the same bucket until it is all in.
      let hasMore = true;
      while (hasMore) {
        ({ hasMore } = await serial.withIdentity(ADMIN).mutation(
          api.selectorOptions.storeSelectorOptions,
          { level: "setName", parentId: serialBrands[b], options: options(b, size) },
        ));
      }
    }

    const t = convexTest(schema, modules);
    const brands = await seed(t);
    let calls = 0;
    const ctx = {
      runMutation: (ref: never, args: never) => {
        calls++;
        return t.mutation(ref, args);
      },
    } as unknown as Parameters<typeof storeSetBucketsUntilDone>[0];

    const merged = await storeSetBucketsUntilDone(
      ctx,
      sizes.map((size, b) => ({ parentId: brands[b], options: options(b, size) })),
    );

    expect(merged.map((m) => m.optionsCount)).toEqual(sizes);
    // 1,700-odd writes under an 800 budget: a handful of calls, not one per bucket.
    expect(calls).toBeGreaterThan(1);
    expect(calls).toBeLessThanOrEqual(4);
    expect(await stored(t, brands)).toEqual(await stored(serial, serialBrands));
  });

  test("a bucket that never converges is skipped, and the buckets after it still store", async () => {
    const t = convexTest(schema, modules);
    const brands = await seed(t);
    const buckets = [
      { parentId: brands[0], options: options(0, 5) },
      { parentId: brands[1], options: options(1, 6) },
      { parentId: brands[2], options: options(2, 7) },
    ];
    // Bucket 0 answers "resume here, 3 in" every time it is asked for.
    const ctx = {
      runMutation: (ref: never, args: { fromBucket?: number }) =>
        (args.fromBucket ?? 0) === 0
          ? Promise.resolve({ results: [], resume: { bucketIndex: 0, offset: 3 } })
          : t.mutation(ref, args as never),
    } as unknown as Parameters<typeof storeSetBucketsUntilDone>[0];

    const merged = await storeSetBucketsUntilDone(ctx, buckets);

    expect(merged.map((m) => m.optionsCount)).toEqual([0, 6, 7]);
    const rows = await stored(t, brands);
    expect(rows[1].sets).toHaveLength(6);
    expect(rows[2].sets).toHaveLength(7);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  test("no buckets is no calls", async () => {
    const ctx = {
      runMutation: () => {
        throw new Error("must not be called");
      },
    } as unknown as Parameters<typeof storeSetBucketsUntilDone>[0];
    expect(await storeSetBucketsUntilDone(ctx, [])).toEqual([]);
  });
});
