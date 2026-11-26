/**
 * NEO-681 — adversarial pass on the Set Up fetch cache core: an answer that
 * must replay byte for byte at the real chunk boundary, a purge that lands in
 * the middle of a read, a retry over leftovers from an earlier generation, and
 * the over-cap answer's second ask.
 *
 * The happy paths are `marketplaceFetchCache.test.ts`; this file only tries to
 * break them. Same fixtures (copied: a test file owns its fixture).
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { CHUNK_CHARS, MAX_ENTRY_CHUNKS, READ_CHUNKS_PER_QUERY } from "./lib/fetchCacheKey";
import {
  beginCacheWrite,
  readCachedAnswer,
  storeCachedAnswer,
  type CacheTarget,
} from "./lib/fetchCacheSeam";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const SENTINEL = 1_700_000_000_000;
const NOW = 1_800_000_000_000;
const USER = "admin_neo681_cache_adv";
const KEY = '{"request":1}';

type T = ReturnType<typeof convexTest>;
type SetId = Id<"selectorOptions">;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function seedSet(t: T): Promise<SetId> {
  return t.run(async (ctx) => {
    const set = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Bowman",
      platformData: {},
      children: [],
      lastUpdated: SENTINEL,
    });
    await ctx.db.insert("setUpRuns", {
      setId: set,
      startedByUserId: USER,
      startedAt: NOW,
      lastActivityAt: NOW,
    });
    return set;
  });
}

const target = (set: SetId): CacheTarget => ({
  setId: set,
  side: "bsc",
  kind: "checklist",
  requestKey: KEY,
  domain: "deployment",
  userId: USER,
});

/** An action ctx whose queries and mutations are the real ones; `between` runs after each query. */
function actionCtx(t: T, between?: (queryNumber: number) => Promise<void>) {
  let queries = 0;
  return {
    runQuery: (async (fn: Parameters<T["query"]>[0], args: Parameters<T["query"]>[1]) => {
      const out = await t.query(fn, args);
      queries += 1;
      if (between) await between(queries);
      return out;
    }) as never,
    runMutation: ((fn: Parameters<T["mutation"]>[0], args: Parameters<T["mutation"]>[1]) =>
      t.mutation(fn, args)) as never,
  };
}

const chunkRows = (t: T) =>
  t.run(async (ctx) => ctx.db.query("marketplaceFetchCacheChunks").collect());

describe("an answer at the real chunk boundary", () => {
  test("a surrogate pair straddling CHUNK_CHARS is kept whole and replays byte for byte", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSet(t);
    const ctx = actionCtx(t);
    // The pair would start at the last unit of chunk 0: the cut must move before it.
    const text = "a".repeat(CHUNK_CHARS - 1) + "😀" + "b".repeat(10);
    const write = await beginCacheWrite(ctx, target(set));
    expect(await storeCachedAnswer(ctx, target(set), write!, text, { rowCount: 1, nonVariationCount: 1 })).toBe(true);

    const rows = (await chunkRows(t)).sort((a, b) => a.seq - b.seq);
    expect(rows).toHaveLength(2);
    expect(rows[0].json.length).toBe(CHUNK_CHARS - 1);
    expect(rows[1].json.startsWith("😀")).toBe(true);
    expect(await readCachedAnswer(ctx, target(set))).toEqual({ live: true, json: text });
  });

  test("two chunks of the widest text (3 UTF-8 bytes a unit) are within the byte cap and replay", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSet(t);
    const ctx = actionCtx(t);
    const text = "€".repeat(CHUNK_CHARS + 5);
    const write = await beginCacheWrite(ctx, target(set));
    expect(await storeCachedAnswer(ctx, target(set), write!, text, { rowCount: 1, nonVariationCount: 1 })).toBe(true);
    expect(await chunkRows(t)).toHaveLength(2);
    const read = await readCachedAnswer(ctx, target(set));
    expect(read.json === text).toBe(true);
  });

  test("an answer over the first query's worth of chunks is finished by a second read and replays", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSet(t);
    const ctx = actionCtx(t);
    const text = "z".repeat(CHUNK_CHARS * (READ_CHUNKS_PER_QUERY + 2) + 3);
    const write = await beginCacheWrite(ctx, target(set));
    expect(await storeCachedAnswer(ctx, target(set), write!, text, { rowCount: 1, nonVariationCount: 1 })).toBe(true);
    expect((await readCachedAnswer(ctx, target(set))).json === text).toBe(true);
  });
});

describe("a purge in the middle of a read", () => {
  async function kept(t: T, set: SetId) {
    const ctx = actionCtx(t);
    const text = "q".repeat(CHUNK_CHARS * (READ_CHUNKS_PER_QUERY + 1));
    const write = await beginCacheWrite(ctx, target(set));
    await storeCachedAnswer(ctx, target(set), write!, text, { rowCount: 1, nonVariationCount: 1 });
    return text;
  }

  test("chunks deleted after the first query read as a miss, never as partial text", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSet(t);
    await kept(t, set);
    const ctx = actionCtx(t, async (n) => {
      if (n !== 1) return;
      await t.run(async (c) => {
        for (const row of await c.db.query("marketplaceFetchCacheChunks").collect()) await c.db.delete(row._id);
      });
    });
    const read = await readCachedAnswer(ctx, target(set));
    expect(read.json === undefined).toBe(true);
  });

  test("the whole set purged after the first query reads as a miss", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSet(t);
    await kept(t, set);
    const ctx = actionCtx(t, async (n) => {
      if (n !== 1) return;
      // The purge is paged: run it to the end.
      for (let more = true; more; ) {
        more = (await t.mutation(internal.marketplaceFetchCache.purgeSet, { setId: set })).more;
      }
    });
    const read = await readCachedAnswer(ctx, target(set));
    expect(read.json === undefined).toBe(true);
  });

  test("the header re-taken (new generation) after the first query reads as a miss, never mixed chunks", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSet(t);
    await kept(t, set);
    const ctx = actionCtx(t, async (n) => {
      if (n !== 1) return;
      // A forced retake: the header goes failed, then a new attempt begins.
      await t.run(async (c) => {
        const [h] = await c.db.query("marketplaceFetchCache").collect();
        await c.db.patch(h._id, { status: "failed" });
      });
      await t.mutation(internal.marketplaceFetchCache.begin, {
        setId: set,
        side: "bsc",
        kind: "checklist",
        requestKey: KEY,
        domain: "deployment",
        createdByUserId: USER,
      });
    });
    const read = await readCachedAnswer(ctx, target(set));
    expect(read.json === undefined).toBe(true);
  });
});

describe("a retry over what an earlier generation left behind", () => {
  test("more leftovers than one retake clears are never replayed: the new answer reads alone", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSet(t);
    const ctx = actionCtx(t);
    // Attempt 1 wrote 12 chunks and then failed.
    const first = await beginCacheWrite(ctx, target(set));
    await t.run(async (c) => {
      for (let seq = 0; seq < 12; seq++) {
        await c.db.insert("marketplaceFetchCacheChunks", {
          cacheId: first!.cacheId,
          generation: first!.generation,
          seq,
          json: `OLD${seq}`,
        });
      }
    });
    await t.mutation(internal.marketplaceFetchCache.fail, {
      cacheId: first!.cacheId,
      generation: first!.generation,
    });

    const second = await beginCacheWrite(ctx, target(set));
    expect(second?.generation).toBe(2);
    expect(await storeCachedAnswer(ctx, target(set), second!, "NEW", { rowCount: 1, nonVariationCount: 1 })).toBe(true);

    expect(await readCachedAnswer(ctx, target(set))).toEqual({ live: true, json: "NEW" });
  });

  test("a straggler's chunk write after the header is re-taken is refused, and nothing of it is read", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSet(t);
    const ctx = actionCtx(t);
    const slow = await beginCacheWrite(ctx, target(set));
    // The slow attempt goes stale (10 minutes), a second takes over and finishes.
    vi.setSystemTime(NOW + 11 * 60 * 1000);
    const fast = await beginCacheWrite(ctx, target(set));
    expect(fast?.generation).toBe(2);
    await storeCachedAnswer(ctx, target(set), fast!, "FAST", { rowCount: 1, nonVariationCount: 1 });
    // The slow attempt finally stores.
    expect(await storeCachedAnswer(ctx, target(set), slow!, "SLOW", { rowCount: 9, nonVariationCount: 9 })).toBe(false);
    expect(await readCachedAnswer(ctx, target(set))).toEqual({ live: true, json: "FAST" });
  });
});

describe("the over-cap answer", () => {
  // KNOWN GAP (reported, production untouched): an over-cap answer is stored as
  // a `failed` header, and `begin` takes a failed header over, so the NEXT step
  // that needs the same request asks the marketplace again, and again. The
  // header comment says "used live, no Retry"; the seam does not stop it.
  // Flip to `test` once an over-cap header refuses a re-take.
  test.fails("is not asked for again by the next step", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSet(t);
    const ctx = actionCtx(t);
    const write = await beginCacheWrite(ctx, target(set));
    const big = "x".repeat(CHUNK_CHARS * MAX_ENTRY_CHUNKS + 1);
    await storeCachedAnswer(ctx, target(set), write!, big, { rowCount: 9, nonVariationCount: 9 });
    expect(await beginCacheWrite(ctx, target(set))).toBeNull();
  });
});
