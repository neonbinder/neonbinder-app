/**
 * NEO-681 — the Set Up fetch cache core: lookup, begin, writeChunks, finish,
 * fail, the generation rules, the operator's status projection, the paged
 * purge and the 7-day idle check.
 *
 * The adapter seam (a fetch spy over the real BSC adapter) is
 * `fetchBscChecklist.cache.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal, api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import {
  CHUNK_CHARS,
  FETCHING_STALE_MS,
  IDLE_PURGE_MS,
  MAX_CHUNK_BYTES,
  MAX_ENTRY_CHUNKS,
  PURGE_CHUNKS_PER_MUTATION,
  PURGE_JOBS_PER_RUN,
  READ_CHUNKS_PER_QUERY,
  WRITE_CHUNKS_PER_MUTATION,
} from "./lib/fetchCacheKey";
import { splitIntoChunks, joinChunks } from "./lib/fetchCacheChunks";
import {
  beginCacheWrite,
  failCachedAnswer,
  readCachedAnswer,
  storeCachedAnswer,
  type CacheTarget,
} from "./lib/fetchCacheSeam";
import {
  armIdleCheck,
  declareLines,
  MAX_DECLARE_LINES_PER_CALL,
  MAX_HEADERS_PER_SET,
} from "./marketplaceFetchCache";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo681_cache",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo681_cache",
  name: "Admin",
  role: "admin",
};

const SENTINEL = 1_700_000_000_000;
const NOW = 1_800_000_000_000;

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

async function seedSet(t: T, opts: { run?: boolean; level?: "setName" | "year" } = {}) {
  return t.run(async (ctx) => {
    const set = await ctx.db.insert("selectorOptions", {
      level: opts.level ?? "setName",
      value: "Bowman",
      platformData: {},
      children: [],
      lastUpdated: SENTINEL,
    });
    const run =
      opts.run === false
        ? null
        : await ctx.db.insert("setUpRuns", {
            setId: set,
            startedByUserId: ADMIN.subject,
            startedAt: NOW,
            lastActivityAt: NOW,
          });
    return { set, run };
  });
}

const KEY = '{"request":1}';
const lookupArgs = (setId: SetId, requestKey = KEY) => ({
  setId,
  side: "bsc" as const,
  requestKey,
});
const beginArgs = (setId: SetId, requestKey = KEY) => ({
  ...lookupArgs(setId, requestKey),
  kind: "checklist" as const,
  domain: "deployment",
  createdByUserId: ADMIN.subject,
});

const counts = { rowCount: 3, nonVariationCount: 2, byteSize: 9 };

async function begin(t: T, setId: SetId, requestKey = KEY) {
  return t.mutation(internal.marketplaceFetchCache.begin, beginArgs(setId, requestKey));
}

async function storeFully(t: T, setId: SetId, chunks: string[], requestKey = KEY) {
  const begun = await begin(t, setId, requestKey);
  if (!begun.ok) throw new Error(`begin refused: ${begun.reason}`);
  for (let at = 0; at < chunks.length; at += WRITE_CHUNKS_PER_MUTATION) {
    expect(
      await t.mutation(internal.marketplaceFetchCache.writeChunks, {
        cacheId: begun.cacheId,
        generation: begun.generation,
        startSeq: at,
        chunks: chunks.slice(at, at + WRITE_CHUNKS_PER_MUTATION),
      }),
    ).toBe(true);
  }
  expect(
    await t.mutation(internal.marketplaceFetchCache.finish, {
      cacheId: begun.cacheId,
      generation: begun.generation,
      ...counts,
      chunkCount: chunks.length,
    }),
  ).toBe(true);
  return begun;
}

const countRows = (t: T, table: "marketplaceFetchCache" | "marketplaceFetchCacheChunks" | "setUpRuns" | "setUpJobs") =>
  t.run(async (ctx) => (await ctx.db.query(table).collect()).length);

describe("lookup", () => {
  test("a set with no run is not live; a non-set row is not live", async () => {
    const t = convexTest(schema, modules);
    const noRun = await seedSet(t, { run: false });
    const notASet = await seedSet(t, { level: "year" });
    expect(await t.query(internal.marketplaceFetchCache.lookup, lookupArgs(noRun.set))).toEqual({
      live: false,
    });
    expect(await t.query(internal.marketplaceFetchCache.lookup, lookupArgs(notASet.set))).toEqual({
      live: false,
    });
  });

  test("a set with a run and no entry is live with nothing kept", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    expect(await t.query(internal.marketplaceFetchCache.lookup, lookupArgs(set))).toEqual({
      live: true,
    });
  });

  test("a kept answer comes back chunk for chunk, more than one query's worth through readChunks", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    const chunks = Array.from({ length: READ_CHUNKS_PER_QUERY + 3 }, (_, i) => `chunk-${i}|`);
    const begun = await storeFully(t, set, chunks);

    const found = await t.query(internal.marketplaceFetchCache.lookup, lookupArgs(set));
    expect(found.entry?.status).toBe("ok");
    expect(found.entry?.chunkCount).toBe(chunks.length);
    expect(found.entry?.firstChunks).toEqual(chunks.slice(0, READ_CHUNKS_PER_QUERY));

    const rest = await t.query(internal.marketplaceFetchCache.readChunks, {
      cacheId: begun.cacheId,
      generation: begun.generation,
      fromSeq: READ_CHUNKS_PER_QUERY,
    });
    expect(rest).toEqual({ stale: false, chunks: chunks.slice(READ_CHUNKS_PER_QUERY) });
  });

  test("a different key, side or set is a different entry", async () => {
    const t = convexTest(schema, modules);
    const a = await seedSet(t);
    const b = await seedSet(t);
    await storeFully(t, a.set, ["[]"]);
    expect((await t.query(internal.marketplaceFetchCache.lookup, lookupArgs(a.set, '{"request":2}'))).entry).toBeUndefined();
    expect(
      (
        await t.query(internal.marketplaceFetchCache.lookup, {
          ...lookupArgs(a.set),
          side: "sportlots",
        })
      ).entry,
    ).toBeUndefined();
    expect((await t.query(internal.marketplaceFetchCache.lookup, lookupArgs(b.set))).entry).toBeUndefined();
  });
});

describe("begin and the generation rules", () => {
  test("no run: refused, nothing written", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t, { run: false });
    expect(await begin(t, set)).toEqual({ ok: false, reason: "no_run" });
    expect(await countRows(t, "marketplaceFetchCache")).toBe(0);
  });

  test("an answer already kept is read, not re-fetched; a fresh attempt in flight is not taken over", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    const first = await begin(t, set);
    expect(first).toMatchObject({ ok: true, generation: 1 });
    expect(await begin(t, set)).toEqual({ ok: false, reason: "in_flight" });

    if (!first.ok) throw new Error("unreachable");
    await t.mutation(internal.marketplaceFetchCache.writeChunks, {
      cacheId: first.cacheId,
      generation: 1,
      startSeq: 0,
      chunks: ["[]"],
    });
    await t.mutation(internal.marketplaceFetchCache.finish, {
      cacheId: first.cacheId,
      generation: 1,
      ...counts,
      chunkCount: 1,
    });
    expect(await begin(t, set)).toEqual({ ok: false, reason: "ok_exists" });
  });

  test("a failed attempt is retried under a new generation; the earlier attempt's chunks are cleared", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    const first = await begin(t, set);
    if (!first.ok) throw new Error("unreachable");
    await t.mutation(internal.marketplaceFetchCache.writeChunks, {
      cacheId: first.cacheId,
      generation: 1,
      startSeq: 0,
      chunks: ["partial"],
    });
    expect(
      await t.mutation(internal.marketplaceFetchCache.fail, {
        cacheId: first.cacheId,
        generation: 1,
        failureKind: "network",
      }),
    ).toBe(true);
    expect((await t.query(internal.marketplaceFetchCache.lookup, lookupArgs(set))).entry).toMatchObject({
      status: "failed",
    });

    const second = await begin(t, set);
    expect(second).toMatchObject({ ok: true, generation: 2, cacheId: first.cacheId });
    expect(await countRows(t, "marketplaceFetchCacheChunks")).toBe(0);
    const header = await t.run(async (ctx) => ctx.db.get(first.cacheId));
    expect(header?.status).toBe("fetching");
    expect(header?.failureKind).toBeUndefined();
  });

  test("a straggler from an earlier generation can neither write, finish nor fail the new attempt", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    const first = await begin(t, set);
    if (!first.ok) throw new Error("unreachable");
    // The first attempt goes quiet; its header goes stale and is taken over.
    vi.setSystemTime(NOW + FETCHING_STALE_MS + 1);
    const second = await begin(t, set);
    expect(second).toMatchObject({ ok: true, generation: 2 });
    if (!second.ok) throw new Error("unreachable");

    const stale = { cacheId: first.cacheId, generation: 1 };
    expect(
      await t.mutation(internal.marketplaceFetchCache.writeChunks, {
        ...stale,
        startSeq: 0,
        chunks: ["old"],
      }),
    ).toBe(false);
    expect(
      await t.mutation(internal.marketplaceFetchCache.finish, { ...stale, ...counts, chunkCount: 1 }),
    ).toBe(false);
    expect(await t.mutation(internal.marketplaceFetchCache.fail, stale)).toBe(false);

    // The new attempt is untouched and completes.
    expect(
      await t.mutation(internal.marketplaceFetchCache.writeChunks, {
        cacheId: second.cacheId,
        generation: 2,
        startSeq: 0,
        chunks: ["new"],
      }),
    ).toBe(true);
    expect(
      await t.mutation(internal.marketplaceFetchCache.finish, {
        cacheId: second.cacheId,
        generation: 2,
        ...counts,
        chunkCount: 1,
      }),
    ).toBe(true);
    const found = await t.query(internal.marketplaceFetchCache.lookup, lookupArgs(set));
    expect(found.entry?.firstChunks).toEqual(["new"]);
    // And an old generation's reader is told it is stale.
    expect(
      await t.query(internal.marketplaceFetchCache.readChunks, {
        cacheId: first.cacheId,
        generation: 1,
        fromSeq: 0,
      }),
    ).toEqual({ stale: true, chunks: [] });
  });

  test("a fetching header past the stale window reads as failed", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    await begin(t, set);
    expect((await t.query(internal.marketplaceFetchCache.lookup, lookupArgs(set))).entry?.status).toBe("fetching");
    vi.setSystemTime(NOW + FETCHING_STALE_MS);
    expect((await t.query(internal.marketplaceFetchCache.lookup, lookupArgs(set))).entry?.status).toBe("failed");
  });

  test("writeChunks refuses an oversize slice, too many slices and a slot past the entry cap", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    const begun = await begin(t, set);
    if (!begun.ok) throw new Error("unreachable");
    const write = (startSeq: number, chunks: string[]) =>
      t.mutation(internal.marketplaceFetchCache.writeChunks, {
        cacheId: begun.cacheId,
        generation: 1,
        startSeq,
        chunks,
      });
    expect(await write(0, ["x".repeat(MAX_CHUNK_BYTES + 1)])).toBe(false);
    expect(await write(0, Array(WRITE_CHUNKS_PER_MUTATION + 1).fill("x"))).toBe(false);
    expect(await write(MAX_ENTRY_CHUNKS, ["x"])).toBe(false);
    expect(await countRows(t, "marketplaceFetchCacheChunks")).toBe(0);
    // A full-size slice (CHUNK_CHARS of ASCII) is within the byte ceiling.
    expect(await write(0, ["x".repeat(CHUNK_CHARS)])).toBe(true);
  });

  test("declareLine makes a waiting header; begin keeps its label and the run's activity is touched once an hour", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await seedSet(t);
    const variantType = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Insert",
        parentId: set,
        platformData: {},
        children: [],
        lastUpdated: SENTINEL,
      }),
    );
    const declared = await t.mutation(internal.marketplaceFetchCache.declareLine, {
      ...beginArgs(set),
      label: "Anime",
      platformValue: "anime",
      variantTypeId: variantType,
    });
    expect(declared).not.toBeNull();
    const waiting = await t.run(async (ctx) => ctx.db.get(declared!));
    expect(waiting).toMatchObject({ status: "waiting", generation: 0, label: "Anime" });

    // 61 minutes later the run's activity moves.
    vi.setSystemTime(NOW + 61 * 60 * 1000);
    const begun = await begin(t, set);
    expect(begun).toMatchObject({ ok: true, generation: 1, cacheId: declared });
    const header = await t.run(async (ctx) => ctx.db.get(declared!));
    expect(header).toMatchObject({ status: "fetching", label: "Anime", platformValue: "anime" });
    expect((await t.run(async (ctx) => ctx.db.get(run!)))?.lastActivityAt).toBe(NOW + 61 * 60 * 1000);
  });

  test("declareLine without a run declares nothing", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t, { run: false });
    expect(
      await t.mutation(internal.marketplaceFetchCache.declareLine, { ...beginArgs(set), label: "x" }),
    ).toBeNull();
  });
});

describe("declareLines (NEO-754)", () => {
  type Line = {
    side: "bsc" | "sportlots";
    kind: "checklist";
    requestKey: string;
    domain: string;
    label?: string;
    platformValue?: string;
    variantTypeId?: Id<"selectorOptions">;
  };
  const line = (n: number | string, extra: Partial<Line> = {}): Line => ({
    side: "bsc",
    kind: "checklist",
    requestKey: `{"request":${JSON.stringify(n)}}`,
    domain: "deployment",
    label: `Line ${n}`,
    ...extra,
  });

  /** A set's headers in creation order, with the ids that differ between two sets removed. */
  const headersOf = (t: T, setId: SetId) =>
    t.run(async (ctx) =>
      (
        await ctx.db
          .query("marketplaceFetchCache")
          .withIndex("by_set_side_key", (q) => q.eq("setId", setId))
          .collect()
      )
        .sort((a, b) => a._creationTime - b._creationTime || (a.requestKey < b.requestKey ? -1 : 1))
        .map(({ _id, _creationTime, setId: _set, variantTypeId, ...rest }) => ({
          ...rest,
          hasVariantType: variantTypeId !== undefined,
        })),
    );
  const idsToKeys = (t: T, ids: Array<Id<"marketplaceFetchCache"> | null>) =>
    t.run(async (ctx) =>
      Promise.all(ids.map(async (id) => (id === null ? null : (await ctx.db.get(id))!.requestKey))),
    );
  const serial = async (t: T, set: SetId, lines: Line[]) => {
    const ids: Array<Id<"marketplaceFetchCache"> | null> = [];
    for (const l of lines) {
      ids.push(
        await t.mutation(internal.marketplaceFetchCache.declareLine, {
          setId: set,
          ...l,
          createdByUserId: ADMIN.subject,
        }),
      );
    }
    return ids;
  };
  const batched = (t: T, set: SetId, lines: Line[]) =>
    t.mutation(internal.marketplaceFetchCache.declareLines, {
      setId: set,
      lines,
      createdByUserId: ADMIN.subject,
    });
  async function fill(t: T, setId: SetId, count: number) {
    await t.run(async (ctx) => {
      for (let i = 0; i < count; i++) {
        await ctx.db.insert("marketplaceFetchCache", {
          setId,
          side: "bsc",
          kind: "checklist",
          requestKey: `{"filler":${i}}`,
          domain: "deployment",
          label: `Filler ${i}`,
          status: "waiting",
          generation: 0,
          createdByUserId: ADMIN.subject,
        });
      }
    });
  }

  test("writes exactly the rows N serial declareLine calls write, in order, repeats and existing headers included", async () => {
    const t = convexTest(schema, modules);
    const a = await seedSet(t);
    const b = await seedSet(t);
    const variantOf = (set: SetId) =>
      t.run(async (ctx) =>
        ctx.db.insert("selectorOptions", {
          level: "variantType",
          value: "Insert",
          parentId: set,
          platformData: {},
          children: [],
          lastUpdated: SENTINEL,
        }),
      );
    const [vtA, vtB] = [await variantOf(a.set), await variantOf(b.set)];
    // One header already there, answered by a fetch; the batch refreshes its label only.
    for (const [t2, set] of [[t, a.set], [t, b.set]] as const) {
      await storeFully(t2, set, ['[{"x":1}]'], line("kept").requestKey);
    }
    const mk = (vt: Id<"selectorOptions">): Line[] => [
      line(1, { platformValue: "p1", variantTypeId: vt }),
      line("kept", { label: "Renamed" }),
      line(2, { side: "sportlots", domain: "sportlots", platformValue: "p2", variantTypeId: vt }),
      line(1, { label: "Line 1 again" }), // a repeat meets its first copy's header
      line(3, { label: undefined }), // no display fields at all
    ];
    const serialIds = await serial(t, a.set, mk(vtA));
    const batchIds = await batched(t, b.set, mk(vtB));

    expect(await headersOf(t, b.set)).toEqual(await headersOf(t, a.set));
    expect(await idsToKeys(t, batchIds)).toEqual(await idsToKeys(t, serialIds));
    expect(batchIds[0]).toBe(batchIds[3]);
    const kept = (await headersOf(t, b.set)).find((h) => h.requestKey === line("kept").requestKey);
    expect(kept).toMatchObject({ status: "ok", label: "Renamed" });
  });

  test("is idempotent: a second identical call leaves every row as it was", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    const lines = [line(1, { platformValue: "p1" }), line(2), line(3)];
    const first = await batched(t, set, lines);
    const before = await t.run(async (ctx) =>
      ctx.db.query("marketplaceFetchCache").withIndex("by_set_side_key", (q) => q.eq("setId", set)).collect(),
    );
    const second = await batched(t, set, lines);
    const after = await t.run(async (ctx) =>
      ctx.db.query("marketplaceFetchCache").withIndex("by_set_side_key", (q) => q.eq("setId", set)).collect(),
    );
    expect(second).toEqual(first);
    expect(after).toEqual(before);
  });

  test("a cap cut gives what serial calls give: new lines past it answer null, held headers are still refreshed", async () => {
    const t = convexTest(schema, modules);
    const a = await seedSet(t);
    const b = await seedSet(t);
    await fill(t, a.set, MAX_HEADERS_PER_SET - 2);
    await fill(t, b.set, MAX_HEADERS_PER_SET - 2);
    const lines = [
      line("n1"),
      line("n2"),
      { ...line("x", { label: "Refreshed" }), requestKey: '{"filler":5}' },
      line("n3"),
      line("n2", { label: "n2 again" }), // already made in this batch: not new
      line("n4"),
    ];
    const serialIds = await serial(t, a.set, lines);
    const batchIds = await batched(t, b.set, lines);

    expect(batchIds.map((id) => id === null)).toEqual(serialIds.map((id) => id === null));
    expect(batchIds.map((id) => id === null)).toEqual([false, false, false, true, false, true]);
    expect(await idsToKeys(t, batchIds)).toEqual(await idsToKeys(t, serialIds));
    expect(await headersOf(t, b.set)).toEqual(await headersOf(t, a.set));
    expect(await countRows(t, "marketplaceFetchCache")).toBe(2 * MAX_HEADERS_PER_SET);
  });

  test("without a live run every line answers null and nothing is written; more than the batch size is refused", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t, { run: false });
    expect(await batched(t, set, [line(1), line(2)])).toEqual([null, null]);
    expect(await countRows(t, "marketplaceFetchCache")).toBe(0);

    const live = await seedSet(t);
    const tooMany = Array.from({ length: MAX_DECLARE_LINES_PER_CALL + 1 }, (_, i) => line(i));
    await expect(batched(t, live.set, tooMany)).rejects.toThrow(/at most/);
    expect(await countRows(t, "marketplaceFetchCache")).toBe(0);
  });

  test("reads the set's whole header range only for a new line: a batch of existing lines does point reads alone", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    await batched(t, set, [line(1), line(2), line(3)]);
    type Query = Record<string, unknown>;
    const run = (lines: Line[]) =>
      t.run(async (ctx) => {
        const reads = { range: 0, point: 0 };
        const wrap = (q: Query): Query =>
          new Proxy(q, {
            get(target, prop) {
              const member = target[prop as string];
              if (typeof member !== "function") return member;
              return (...a: unknown[]) => {
                if (prop === "take" || prop === "collect") reads.range += 1;
                if (prop === "first") reads.point += 1;
                const out = member.apply(target, a) as unknown;
                return typeof out === "object" && out !== null && !("then" in out) ? wrap(out as Query) : out;
              };
            },
          });
        const db = new Proxy(ctx.db as unknown as Query, {
          get(target, prop) {
            const member = target[prop as string];
            if (typeof member !== "function") return member;
            return (...a: unknown[]) => {
              const out = member.apply(target, a) as unknown;
              return prop === "query" && a[0] === "marketplaceFetchCache" ? wrap(out as Query) : out;
            };
          },
        });
        const ids = await (
          declareLines as unknown as {
            _handler: (c: unknown, a: unknown) => Promise<unknown[]>;
          }
        )._handler({ ...ctx, db }, { setId: set, lines, createdByUserId: ADMIN.subject });
        return { reads, ids: ids.map((id) => (id === null ? null : String(id))) };
      });

    const existing = await run([line(1, { label: "Renamed" }), line(2), line(3), line(1)]);
    expect(existing.reads.range).toBe(0);
    expect(existing.reads.point).toBe(3);
    expect(existing.ids.every((id) => id !== null)).toBe(true);

    const withNew = await run([line(1), line(4), line(5)]);
    expect(withNew.reads.range).toBe(1);
  });

  test("touches the run's activity once, like the first serial call", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await seedSet(t);
    vi.setSystemTime(NOW + 61 * 60 * 1000);
    await batched(t, set, [line(1), line(2)]);
    expect((await t.run(async (ctx) => ctx.db.get(run!)))?.lastActivityAt).toBe(NOW + 61 * 60 * 1000);
  });
});

describe("a set keeps a bounded number of headers", () => {
  /** The set's headers, direct inserts (a thousand mutations would be the slow way to the same state). */
  async function fillHeaders(t: T, setId: SetId, count: number) {
    await t.run(async (ctx) => {
      for (let i = 0; i < count; i++) {
        await ctx.db.insert("marketplaceFetchCache", {
          setId,
          side: "bsc",
          kind: "checklist",
          requestKey: `{"filler":${i}}`,
          domain: "deployment",
          status: "waiting",
          generation: 0,
          createdByUserId: ADMIN.subject,
        });
      }
    });
  }

  test("begin past the cap answers no_run, writes nothing and logs; an existing header still begins", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    await fillHeaders(t, set, MAX_HEADERS_PER_SET);
    const warn = vi.spyOn(console, "warn");

    expect(await begin(t, set, '{"request":"new"}')).toEqual({ ok: false, reason: "no_run" });
    expect(await countRows(t, "marketplaceFetchCache")).toBe(MAX_HEADERS_PER_SET);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("begin"));

    // A header the set already holds is taken over as ever.
    const held = await begin(t, set, '{"filler":7}');
    expect(held.ok).toBe(true);
    expect(await countRows(t, "marketplaceFetchCache")).toBe(MAX_HEADERS_PER_SET);
  });

  test("one under the cap still begins; another set is not counted", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    const other = await seedSet(t);
    await fillHeaders(t, set, MAX_HEADERS_PER_SET - 1);
    await fillHeaders(t, other.set, 5);
    expect((await begin(t, set, '{"request":"last"}')).ok).toBe(true);
    expect(await begin(t, set, '{"request":"over"}')).toEqual({ ok: false, reason: "no_run" });
    expect((await begin(t, other.set, '{"request":"fine"}')).ok).toBe(true);
  });

  test("declareLine past the cap declares nothing", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    await fillHeaders(t, set, MAX_HEADERS_PER_SET);
    expect(
      await t.mutation(internal.marketplaceFetchCache.declareLine, {
        ...beginArgs(set, '{"request":"new"}'),
        label: "x",
      }),
    ).toBeNull();
    expect(await countRows(t, "marketplaceFetchCache")).toBe(MAX_HEADERS_PER_SET);
  });
});

describe("statusForSet", () => {
  test("is admin only", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    await expect(t.query(api.marketplaceFetchCache.statusForSet, { setId: set })).rejects.toThrow();
    await expect(
      t.withIdentity({ ...ADMIN, role: "user" }).query(api.marketplaceFetchCache.statusForSet, { setId: set }),
    ).rejects.toThrow();
  });

  test("projects status and counts only: no domain, key, chunk or answer; a deleted variant type drops its id", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    const variantType = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Insert",
        parentId: set,
        platformData: {},
        children: [],
        lastUpdated: SENTINEL,
      }),
    );
    await t.mutation(internal.marketplaceFetchCache.declareLine, {
      ...beginArgs(set, "waiting-key"),
      label: "Anime",
      platformValue: "anime",
      variantTypeId: variantType,
    });
    await t.mutation(internal.marketplaceFetchCache.declareLine, {
      ...beginArgs(set, "ok-key"),
      label: "Chrome",
      variantTypeId: variantType,
    });
    await storeFully(t, set, ['[{"zzanswer":"zzrow"}]'], "ok-key");

    const view = await t.withIdentity(ADMIN).query(api.marketplaceFetchCache.statusForSet, { setId: set });
    expect(view.truncated).toBe(false);
    const byLabel = Object.fromEntries(view.lines.map((l) => [l.label, l]));
    expect(byLabel.Anime).toMatchObject({
      status: "waiting",
      platformValue: "anime",
      variantTypeId: variantType,
    });
    expect(byLabel.Chrome).toMatchObject({ status: "ok", rowCount: 3, nonVariationCount: 2 });
    const text = JSON.stringify(view);
    for (const secret of ["deployment", "ok-key", "waiting-key", "zzanswer", "zzrow"]) {
      expect(text).not.toContain(secret);
    }

    await t.run(async (ctx) => ctx.db.delete(variantType));
    const after = await t.withIdentity(ADMIN).query(api.marketplaceFetchCache.statusForSet, { setId: set });
    expect(after.lines.every((l) => l.variantTypeId === undefined)).toBe(true);
    const header = await t.query(internal.marketplaceFetchCache.headerById, {
      cacheId: after.lines[0].cacheId,
    });
    expect(header?.variantTypeId).toBeUndefined();
  });
});

describe("the seam helpers", () => {
  /** An action ctx whose queries and mutations are the real ones. */
  const actionCtx = (t: T) => ({
    runQuery: ((fn: Parameters<T["query"]>[0], args: Parameters<T["query"]>[1]) =>
      t.query(fn, args)) as never,
    runMutation: ((fn: Parameters<T["mutation"]>[0], args: Parameters<T["mutation"]>[1]) =>
      t.mutation(fn, args)) as never,
  });
  const target = (set: SetId, requestKey = KEY): CacheTarget => ({
    setId: set,
    side: "bsc",
    kind: "checklist",
    requestKey,
    domain: "deployment",
    userId: ADMIN.subject,
  });

  test("store then read replays the text byte for byte, across several chunks", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    const ctx = actionCtx(t);
    // A surrogate pair at every chunk boundary, and enough text for many chunks.
    const text = JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ id: i, name: "😀é".repeat(30) })));
    expect(splitIntoChunks(text, 7).join("")).toBe(text);

    const write = await beginCacheWrite(ctx, target(set));
    expect(write).not.toBeNull();
    expect(await storeCachedAnswer(ctx, target(set), write!, text, { rowCount: 40, nonVariationCount: 40 })).toBe(true);
    expect(await readCachedAnswer(ctx, target(set))).toEqual({ live: true, json: text });
  });

  test("an answer over the entry cap is used live and recorded as skipped, never kept", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    const ctx = actionCtx(t);
    const write = await beginCacheWrite(ctx, target(set));
    const big = "x".repeat(CHUNK_CHARS * MAX_ENTRY_CHUNKS + 1);
    expect(await storeCachedAnswer(ctx, target(set), write!, big, { rowCount: 9, nonVariationCount: 9 })).toBe(false);
    expect(await countRows(t, "marketplaceFetchCacheChunks")).toBe(0);
    const found = await t.query(internal.marketplaceFetchCache.lookup, lookupArgs(set));
    expect(found.entry?.status).toBe("failed");
    const view = await t.withIdentity(ADMIN).query(api.marketplaceFetchCache.statusForSet, { setId: set });
    expect(view.lines[0].skippedOverCap).toEqual({ rowCount: 9, byteSize: big.length });
    // A later read is a miss, so the caller fetches live.
    expect(await readCachedAnswer(ctx, target(set))).toEqual({ live: true });
  });

  test("a set with no run reads as not live and begins nothing", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t, { run: false });
    const ctx = actionCtx(t);
    expect(await readCachedAnswer(ctx, target(set))).toEqual({ live: false });
    expect(await beginCacheWrite(ctx, target(set))).toBeNull();
  });

  test("an unreachable cache is no cache: no throw, not live", async () => {
    const broken = {
      runQuery: (async () => {
        throw new Error("down");
      }) as never,
      runMutation: (async () => {
        throw new Error("down");
      }) as never,
    };
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    expect(await readCachedAnswer(broken, target(set))).toEqual({ live: false });
    expect(await beginCacheWrite(broken, target(set))).toBeNull();
    await expect(
      failCachedAnswer(broken, target(set), { cacheId: "x" as never, generation: 1 }),
    ).resolves.toBeUndefined();
  });

  test("a failed attempt is recorded with its kind and read as a miss", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    const ctx = actionCtx(t);
    const write = await beginCacheWrite(ctx, target(set));
    await failCachedAnswer(ctx, target(set), write!, "paced");
    const view = await t.withIdentity(ADMIN).query(api.marketplaceFetchCache.statusForSet, { setId: set });
    expect(view.lines[0]).toMatchObject({ status: "failed", failureKind: "paced" });
    expect(await readCachedAnswer(ctx, target(set))).toEqual({ live: true });
  });
});

describe("purgeSet", () => {
  async function seedCache(t: T, set: SetId, headers: number, chunksEach: number) {
    await t.run(async (ctx) => {
      for (let h = 0; h < headers; h++) {
        const cacheId = await ctx.db.insert("marketplaceFetchCache", {
          setId: set,
          side: "bsc",
          kind: "checklist",
          requestKey: `k${h}`,
          domain: "deployment",
          status: "ok",
          generation: 1,
          chunkCount: chunksEach,
          createdByUserId: ADMIN.subject,
        });
        for (let seq = 0; seq < chunksEach; seq++) {
          await ctx.db.insert("marketplaceFetchCacheChunks", { cacheId, generation: 1, seq, json: "[]" });
        }
      }
    });
  }

  async function purgeToEnd(t: T, set: SetId, cacheOnly = false) {
    let calls = 0;
    for (;;) {
      calls += 1;
      const { more } = await t.mutation(internal.marketplaceFetchCache.purgeSet, {
        setId: set,
        ...(cacheOnly ? { cacheOnly: true } : {}),
      });
      if (!more) return calls;
      expect(calls).toBeLessThan(200);
    }
  }

  test("deletes chunks, headers, jobs and the run in bounded steps, then reports no more", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await seedSet(t);
    const other = await seedSet(t);
    await seedCache(t, set, 5, PURGE_CHUNKS_PER_MUTATION + 3);
    await seedCache(t, other.set, 1, 2);
    await t.run(async (ctx) => {
      for (let i = 0; i < 3; i++) {
        await ctx.db.insert("setUpJobs", {
          runId: run!,
          setId: set,
          leafId: set,
          kind: "checklist",
          status: "built",
          attempts: 1,
          updatedAt: NOW,
        });
      }
    });

    const first = await t.mutation(internal.marketplaceFetchCache.purgeSet, { setId: set });
    expect(first.more).toBe(true);
    // One step deletes at most the chunk budget.
    const chunksAfterFirst = await t.run(async (ctx) => (await ctx.db.query("marketplaceFetchCacheChunks").collect()).length);
    expect(chunksAfterFirst).toBe(5 * (PURGE_CHUNKS_PER_MUTATION + 3) + 2 - PURGE_CHUNKS_PER_MUTATION);

    await purgeToEnd(t, set);
    expect(await countRows(t, "setUpJobs")).toBe(0);
    expect(await countRows(t, "setUpRuns")).toBe(1); // the other set's
    // Only the other set's header and its two chunks are left.
    expect(await countRows(t, "marketplaceFetchCache")).toBe(1);
    expect(await countRows(t, "marketplaceFetchCacheChunks")).toBe(2);
  });

  test("cacheOnly keeps the run and its jobs", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await seedSet(t);
    await seedCache(t, set, 2, 2);
    await t.run(async (ctx) => {
      await ctx.db.insert("setUpJobs", {
        runId: run!,
        setId: set,
        leafId: set,
        kind: "checklist",
        status: "built",
        attempts: 1,
        updatedAt: NOW,
      });
    });
    await purgeToEnd(t, set, true);
    expect(await countRows(t, "marketplaceFetchCache")).toBe(0);
    expect(await countRows(t, "marketplaceFetchCacheChunks")).toBe(0);
    expect(await countRows(t, "setUpJobs")).toBe(1);
    expect(await countRows(t, "setUpRuns")).toBe(1);
  });

  test("jobs past one step's cap are deleted over several steps; the run goes last", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await seedSet(t);
    await t.run(async (ctx) => {
      for (let i = 0; i < PURGE_JOBS_PER_RUN + 5; i++) {
        await ctx.db.insert("setUpJobs", {
          runId: run!,
          setId: set,
          leafId: set,
          kind: "checklist",
          status: "built",
          attempts: 1,
          updatedAt: NOW,
        });
      }
    });
    const first = await t.mutation(internal.marketplaceFetchCache.purgeSet, { setId: set });
    expect(first.more).toBe(true);
    expect(await countRows(t, "setUpRuns")).toBe(1);
    expect(await countRows(t, "setUpJobs")).toBe(5);
    await purgeToEnd(t, set);
    expect(await countRows(t, "setUpJobs")).toBe(0);
    expect(await countRows(t, "setUpRuns")).toBe(0);
  });

  test("cancels the run's pending idle check, and a second purge with nothing left is a no-op", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await seedSet(t);
    await t.run(async (ctx) => {
      const row = (await ctx.db.get(run!))!;
      await armIdleCheck(ctx, row);
    });
    const pendingBefore = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(pendingBefore.filter((f) => f.state.kind === "pending")).toHaveLength(1);

    await purgeToEnd(t, set);
    const after = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(after.filter((f) => f.state.kind === "pending")).toHaveLength(0);
    expect(await t.mutation(internal.marketplaceFetchCache.purgeSet, { setId: set })).toEqual({ more: false });
  });
});

describe("the idle check", () => {
  const pending = (t: T) =>
    t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.state.kind === "pending"),
    );

  test("armIdleCheck schedules one check for last activity + 7 days and is safe to repeat", async () => {
    const t = convexTest(schema, modules);
    const { run } = await seedSet(t);
    await t.run(async (ctx) => armIdleCheck(ctx, (await ctx.db.get(run!))!));
    await t.run(async (ctx) => armIdleCheck(ctx, (await ctx.db.get(run!))!));
    const checks = await pending(t);
    expect(checks).toHaveLength(1);
    expect(checks[0].scheduledTime).toBe(NOW + IDLE_PURGE_MS);
    const row = await t.run(async (ctx) => ctx.db.get(run!));
    expect(row?.purgeCheckId).toBe(checks[0]._id);
  });

  test("a run that is gone exits quietly: nothing scheduled, nothing thrown", async () => {
    const t = convexTest(schema, modules);
    const { run } = await seedSet(t);
    await t.run(async (ctx) => ctx.db.delete(run!));
    expect(await t.mutation(internal.marketplaceFetchCache.idleCheck, { runId: run! })).toBeNull();
    expect(await pending(t)).toHaveLength(0);
  });

  test("a run with recent activity re-arms for its new deadline and purges nothing", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await seedSet(t);
    await t.run(async (ctx) => ctx.db.patch(run!, { lastActivityAt: NOW + 3 * 24 * 60 * 60 * 1000 }));
    vi.setSystemTime(NOW + IDLE_PURGE_MS + 1000);
    await t.mutation(internal.marketplaceFetchCache.idleCheck, { runId: run! });
    const checks = await pending(t);
    expect(checks).toHaveLength(1);
    expect(checks[0].scheduledTime).toBe(NOW + 3 * 24 * 60 * 60 * 1000 + IDLE_PURGE_MS);
    expect(await countRows(t, "setUpRuns")).toBe(1);
    void set;
  });

  test("an idle run is purged: cache, jobs and run", async () => {
    const t = convexTest(schema, modules);
    const { set, run } = await seedSet(t);
    await storeFully(t, set, ["[]"]);
    vi.setSystemTime(NOW + IDLE_PURGE_MS);
    await t.mutation(internal.marketplaceFetchCache.idleCheck, { runId: run! });
    const scheduled = await pending(t);
    expect(scheduled).toHaveLength(1);
    // Hand-run the purge it scheduled.
    let more = true;
    while (more) {
      more = (await t.mutation(internal.marketplaceFetchCache.purgeSet, { setId: set })).more;
    }
    expect(await countRows(t, "marketplaceFetchCache")).toBe(0);
    expect(await countRows(t, "marketplaceFetchCacheChunks")).toBe(0);
    expect(await countRows(t, "setUpRuns")).toBe(0);
  });
});

describe("chunk helpers", () => {
  test("join(split(text)) is the text, no slice is over the size, no pair is cut", () => {
    const text = "a😀b😀😀cé".repeat(50);
    for (const size of [1, 2, 3, 5, 8, 13]) {
      const chunks = splitIntoChunks(text, size);
      expect(joinChunks(chunks)).toBe(text);
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(Math.max(size, 2));
        const last = chunk.charCodeAt(chunk.length - 1);
        expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
      }
    }
    expect(splitIntoChunks("")).toEqual([]);
  });
});
