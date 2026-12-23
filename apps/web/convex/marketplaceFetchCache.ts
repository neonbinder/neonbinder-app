/**
 * NEO-681 — the Set Up wizard's temporary marketplace fetch cache.
 *
 * Jason: "We need to ensure as we build this wizard we fetch from BSC exactly
 * once. If we need to build a temporary cache table then we can do that."
 *
 * One HEADER per marketplace REQUEST (`marketplaceFetchCache`), its raw answer
 * as JSON text in chunks (`marketplaceFetchCacheChunks`). The adapters read and
 * write it at the single-request seam (`lib/fetchCacheSeam.ts`), so every later
 * step of a Set Up run replays the answer instead of asking again.
 *
 * ## What it is, and is not
 *
 * Marketplace INPUT only (product rule 2a). It is never NB data, never decides
 * NB behaviour, and is never returned to a client: `statusForSet` projects
 * header status and counts, nothing else. A run's last built job purges it
 * (`purgeSet`); a run idle for 7 days purges itself (`idleCheck`), with no cron.
 *
 * ## Only while a run exists
 *
 * Every function that reads or writes an answer first checks that the set is a
 * `setName` row with a live `setUpRuns` row. Without one the answer is "not
 * live" and the caller behaves exactly as it did before this module: fetch,
 * write nothing.
 *
 * ## Generations (a retry cannot be corrupted by a straggler)
 *
 * `begin` takes a header over and bumps its generation. Chunks carry the
 * generation they were written under, and `writeChunks`, `finish` and `fail`
 * refuse a generation that is no longer the header's, so a slow earlier
 * attempt cannot overwrite or finish a later one. Readers read the header's
 * current generation only. A `fetching` header older than `FETCHING_STALE_MS`
 * reads as failed and may be taken over; a fresh one belongs to its writer, and
 * `begin` answers `in_flight` (the caller fetches live and writes nothing).
 *
 * Every internal function here is for the adapters' seam, the Set Up fetch
 * step and the queue. Only `statusForSet` is public (admin).
 */

import { ConvexError, getConvexSize, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { requireAdmin } from "./auth";
import {
  ACTIVITY_TOUCH_MS,
  FETCHING_STALE_MS,
  IDLE_PURGE_MS,
  MAX_LABEL_CHARS,
  MAX_CHUNK_BYTES,
  PURGE_CHUNKS_PER_MUTATION,
  PURGE_HEADERS_PER_RUN,
  PURGE_JOBS_PER_RUN,
  READ_CHUNKS_PER_QUERY,
  WRITE_CHUNKS_PER_MUTATION,
  MAX_ENTRY_CHUNKS,
} from "./lib/fetchCacheKey";
import { fetchFailureKindValidator, fetchLineFailureKindValidator } from "./lib/marketplaceFetchFailure";
import { EXECUTOR_SESSION_RECHECK_MS, runHoldsExecutorSession } from "./lib/setUpRunState";
import {
  fetchCacheKindValidator,
  fetchCacheSideValidator,
  fetchCacheStatusValidator,
} from "./schema";

type Header = Doc<"marketplaceFetchCache">;

/** Most headers `statusForSet` returns (a set has a few dozen lines). */
export const MAX_STATUS_LINES = 500;

/**
 * Most headers one set keeps. A set has a few dozen lines (`MAX_FETCH_LINES`
 * per `fetchOptions` call) and the key carries a per-user domain on the fake, so
 * without a bound repeated calls grow the table. Past it a request is fetched
 * live and nothing is written (the same answer as no run).
 */
export const MAX_HEADERS_PER_SET = 2_000;

/** Whether the set can take one more header; logs when it cannot. */
async function setHasRoomForHeader(
  ctx: Pick<QueryCtx, "db">,
  setId: Id<"selectorOptions">,
  operation: string,
): Promise<boolean> {
  const held = await ctx.db
    .query("marketplaceFetchCache")
    .withIndex("by_set_side_key", (q) => q.eq("setId", setId))
    .take(MAX_HEADERS_PER_SET);
  if (held.length < MAX_HEADERS_PER_SET) return true;
  console.warn(
    `[marketplaceFetchCache] ${operation}: set holds ${MAX_HEADERS_PER_SET} headers, ` +
      `the most it keeps; fetching live, writing nothing`,
  );
  return false;
}

/** Why `begin` did not hand out a write. */
export const beginRefusalValidator = v.union(
  v.literal("no_run"), // no live run on that set: behave as before, write nothing
  v.literal("ok_exists"), // an answer is already kept; read it instead
  v.literal("in_flight"), // another attempt is fetching it now
  v.literal("over_cap"), // answered, but too big to keep: every ask fetches live, the header stays as it is
);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * The set's live run, or null: the set exists, is a `setName` row, and has a
 * `setUpRuns` row. The one definition of "the cache is live for this set".
 */
export async function liveRun(
  ctx: Pick<QueryCtx, "db">,
  setId: Id<"selectorOptions">,
): Promise<Doc<"setUpRuns"> | null> {
  const set = await ctx.db.get(setId);
  if (!set || set.level !== "setName") return null;
  return await ctx.db
    .query("setUpRuns")
    .withIndex("by_set", (q) => q.eq("setId", setId))
    .first();
}

/** `fetching` past `FETCHING_STALE_MS` reads as failed. */
export function effectiveStatus(header: Header, now: number): Header["status"] {
  if (
    header.status === "fetching" &&
    now - (header.attemptStartedAt ?? 0) >= FETCHING_STALE_MS
  ) {
    return "failed";
  }
  return header.status;
}

async function headerForKey(
  ctx: Pick<QueryCtx, "db">,
  args: {
    setId: Id<"selectorOptions">;
    side: Header["side"];
    requestKey: string;
  },
): Promise<Header | null> {
  return await ctx.db
    .query("marketplaceFetchCache")
    .withIndex("by_set_side_key", (q) =>
      q.eq("setId", args.setId).eq("side", args.side).eq("requestKey", args.requestKey),
    )
    .first();
}

/** Touch the run's `lastActivityAt`, only when older than `ACTIVITY_TOUCH_MS`. */
export async function touchRunActivity(
  ctx: Pick<MutationCtx, "db">,
  run: Doc<"setUpRuns">,
  now: number,
): Promise<void> {
  if (now - run.lastActivityAt >= ACTIVITY_TOUCH_MS) {
    await ctx.db.patch(run._id, { lastActivityAt: now });
  }
}

const cut = (text: string | undefined): string | undefined =>
  text === undefined ? undefined : text.slice(0, MAX_LABEL_CHARS);

/**
 * The set's id when it has a live Set Up run, else null. The callers that hold
 * a chain ask this before they name `cacheSetId` to an adapter, so a set with
 * no run sends the adapter exactly the arguments it always did.
 */
export const liveSet = internalQuery({
  args: { setId: v.id("selectorOptions") },
  returns: v.union(v.id("selectorOptions"), v.null()),
  handler: async (ctx, args) => ((await liveRun(ctx, args.setId)) ? args.setId : null),
});

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/**
 * Is there a kept answer for this request, and if so its first chunks.
 *
 * `live: false` means the set has no live run: the caller fetches as it always
 * did and writes nothing. `entry` is absent for a request never asked. For an
 * `ok` entry `firstChunks` carries chunks 0..`READ_CHUNKS_PER_QUERY`-1 of the
 * header's current generation (one hop for every answer that fits); a longer
 * answer is finished with `readChunks`.
 */
export const lookup = internalQuery({
  args: {
    setId: v.id("selectorOptions"),
    side: fetchCacheSideValidator,
    requestKey: v.string(),
  },
  returns: v.object({
    live: v.boolean(),
    entry: v.optional(
      v.object({
        cacheId: v.id("marketplaceFetchCache"),
        status: fetchCacheStatusValidator,
        generation: v.number(),
        chunkCount: v.optional(v.number()),
        firstChunks: v.optional(v.array(v.string())),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    if (!(await liveRun(ctx, args.setId))) return { live: false };
    const header = await headerForKey(ctx, args);
    if (!header) return { live: true };
    const status = effectiveStatus(header, Date.now());
    const base: {
      cacheId: Id<"marketplaceFetchCache">;
      status: Header["status"];
      generation: number;
      chunkCount?: number;
      firstChunks?: string[];
    } = {
      cacheId: header._id,
      status,
      generation: header.generation,
      ...(header.chunkCount !== undefined ? { chunkCount: header.chunkCount } : {}),
    };
    if (status !== "ok" || !header.chunkCount) return { live: true, entry: base };
    const rows = await ctx.db
      .query("marketplaceFetchCacheChunks")
      .withIndex("by_cache_generation_seq", (q) =>
        q.eq("cacheId", header._id).eq("generation", header.generation),
      )
      .take(Math.min(header.chunkCount, READ_CHUNKS_PER_QUERY));
    return {
      live: true,
      entry: { ...base, firstChunks: rows.map((row) => row.json) },
    };
  },
});

/**
 * The chunks of one generation from `fromSeq`, at most `READ_CHUNKS_PER_QUERY`.
 * `stale: true` (and no chunks) when the header moved on to another generation
 * or is no longer `ok`: the caller discards what it read and fetches live.
 */
export const readChunks = internalQuery({
  args: {
    cacheId: v.id("marketplaceFetchCache"),
    generation: v.number(),
    fromSeq: v.number(),
  },
  returns: v.object({ stale: v.boolean(), chunks: v.array(v.string()) }),
  handler: async (ctx, args) => {
    const header = await ctx.db.get(args.cacheId);
    if (!header || header.generation !== args.generation || header.status !== "ok") {
      return { stale: true, chunks: [] };
    }
    const rows = await ctx.db
      .query("marketplaceFetchCacheChunks")
      .withIndex("by_cache_generation_seq", (q) =>
        q
          .eq("cacheId", args.cacheId)
          .eq("generation", args.generation)
          .gte("seq", args.fromSeq),
      )
      .take(READ_CHUNKS_PER_QUERY);
    return { stale: false, chunks: rows.map((row) => row.json) };
  },
});

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/**
 * Declare a Fetch-step line before anything is fetched: a `waiting` header with
 * the display fields, so the ledger can list every request. An existing header
 * keeps its status and answer; only its display fields are refreshed. Refused
 * (`null`) without a live run.
 */
export const declareLine = internalMutation({
  args: {
    setId: v.id("selectorOptions"),
    side: fetchCacheSideValidator,
    kind: fetchCacheKindValidator,
    requestKey: v.string(),
    domain: v.string(),
    label: v.optional(v.string()),
    platformValue: v.optional(v.string()),
    variantTypeId: v.optional(v.id("selectorOptions")),
    createdByUserId: v.string(),
  },
  returns: v.union(v.id("marketplaceFetchCache"), v.null()),
  handler: async (ctx, args) => {
    const run = await liveRun(ctx, args.setId);
    if (!run) return null;
    await touchRunActivity(ctx, run, Date.now());
    const display = {
      ...(args.label !== undefined ? { label: cut(args.label) } : {}),
      ...(args.platformValue !== undefined ? { platformValue: cut(args.platformValue) } : {}),
      ...(args.variantTypeId !== undefined ? { variantTypeId: args.variantTypeId } : {}),
    };
    const existing = await headerForKey(ctx, args);
    if (existing) {
      if (Object.keys(display).length > 0) await ctx.db.patch(existing._id, display);
      return existing._id;
    }
    if (!(await setHasRoomForHeader(ctx, args.setId, "declareLine"))) return null;
    return await ctx.db.insert("marketplaceFetchCache", {
      setId: args.setId,
      side: args.side,
      kind: args.kind,
      requestKey: args.requestKey,
      domain: args.domain,
      ...display,
      status: "waiting",
      generation: 0,
      createdByUserId: args.createdByUserId,
    });
  },
});

/** Most lines one `declareLines` call takes (`fetchOptions` sends batches of this size). */
export const MAX_DECLARE_LINES_PER_CALL = 100;

/**
 * NEO-754 — `declareLine` for a batch. The same rows and fields N serial
 * `declareLine` calls write, in the given order, but the set's headers are read
 * ONCE for the cap (serial calls each read the whole set to check the cap, so 300 lines
 * were O(n²) and held write locks that the Base check's `begin` then lost to).
 * A line whose header exists is a point read, as in `declareLine`; the set's whole
 * header range is read once, at the batch's first new line, so a batch of existing
 * lines (a second `fetchOptions` beside running `fetchLine` writes) never reads it.
 *
 *  - Existing header: keeps its status and answer; a display field that differs
 *    is refreshed, and the patch is skipped when nothing differs.
 *  - New header: a `waiting` header, unless the set already holds
 *    `MAX_HEADERS_PER_SET` (counting this batch's own inserts, as serial calls
 *    would): that line, and every later new one, answers `null`, while lines
 *    whose header exists are still refreshed.
 *  - A line repeated in the batch meets the header its first copy made.
 *
 * Answers one entry per line, in order: the header's id or `null`. Every entry
 * is `null` without a live run.
 */
export const declareLines = internalMutation({
  args: {
    setId: v.id("selectorOptions"),
    lines: v.array(
      v.object({
        side: fetchCacheSideValidator,
        kind: fetchCacheKindValidator,
        requestKey: v.string(),
        domain: v.string(),
        label: v.optional(v.string()),
        platformValue: v.optional(v.string()),
        variantTypeId: v.optional(v.id("selectorOptions")),
      }),
    ),
    createdByUserId: v.string(),
  },
  returns: v.array(v.union(v.id("marketplaceFetchCache"), v.null())),
  handler: async (ctx, args) => {
    if (args.lines.length > MAX_DECLARE_LINES_PER_CALL) {
      throw new ConvexError(`declareLines takes at most ${MAX_DECLARE_LINES_PER_CALL} lines.`);
    }
    const run = await liveRun(ctx, args.setId);
    if (!run) return args.lines.map(() => null);
    await touchRunActivity(ctx, run, Date.now());

    type Held = {
      _id: Id<"marketplaceFetchCache">;
      label?: string;
      platformValue?: string;
      variantTypeId?: Id<"selectorOptions">;
    };
    // Each line is a point read (as `declareLine` does); a repeat in the batch meets the
    // header its first copy made or read. The set's whole header range is read once, at the
    // batch's first NEW line, for the cap; a batch of existing lines never reads it.
    const byKey = new Map<string, Held>();
    let count: number | null = null;
    let warned = false;

    const ids: Array<Id<"marketplaceFetchCache"> | null> = [];
    for (const line of args.lines) {
      const display: Pick<Held, "label" | "platformValue" | "variantTypeId"> = {
        ...(line.label !== undefined ? { label: cut(line.label) } : {}),
        ...(line.platformValue !== undefined ? { platformValue: cut(line.platformValue) } : {}),
        ...(line.variantTypeId !== undefined ? { variantTypeId: line.variantTypeId } : {}),
      };
      const key = `${line.side}\u0000${line.requestKey}`;
      let existing = byKey.get(key);
      if (!existing) {
        const header = await headerForKey(ctx, {
          setId: args.setId,
          side: line.side,
          requestKey: line.requestKey,
        });
        if (header) {
          // `first()` keeps the first header on a duplicate key; so does the Map.
          if (!byKey.has(key)) byKey.set(key, header);
          existing = byKey.get(key);
        }
      }
      if (existing) {
        const changed =
          (display.label !== undefined && display.label !== existing.label) ||
          (display.platformValue !== undefined &&
            display.platformValue !== existing.platformValue) ||
          (display.variantTypeId !== undefined &&
            display.variantTypeId !== existing.variantTypeId);
        if (changed) {
          await ctx.db.patch(existing._id, display);
          Object.assign(existing, display);
        }
        ids.push(existing._id);
        continue;
      }
      if (count === null) {
        count = (
          await ctx.db
            .query("marketplaceFetchCache")
            .withIndex("by_set_side_key", (q) => q.eq("setId", args.setId))
            .take(MAX_HEADERS_PER_SET)
        ).length;
      }
      if (count >= MAX_HEADERS_PER_SET) {
        if (!warned) {
          warned = true;
          console.warn(
            `[marketplaceFetchCache] declareLines: set holds ${MAX_HEADERS_PER_SET} headers, ` +
              `the most it keeps; fetching live, writing nothing`,
          );
        }
        ids.push(null);
        continue;
      }
      const id = await ctx.db.insert("marketplaceFetchCache", {
        setId: args.setId,
        side: line.side,
        kind: line.kind,
        requestKey: line.requestKey,
        domain: line.domain,
        ...display,
        status: "waiting",
        generation: 0,
        createdByUserId: args.createdByUserId,
      });
      count += 1;
      byKey.set(key, { _id: id, ...display });
      ids.push(id);
    }
    return ids;
  },
});

/**
 * Take a request's header for a fresh attempt: `fetching`, a new generation.
 * Creates the header when the request was never declared. Refused with
 * `no_run`, `ok_exists` (read it), `in_flight` (a fresh attempt owns it) or
 * `over_cap` (answered, too big to keep: fetch live, write nothing);
 * a new header past `MAX_HEADERS_PER_SET` answers `no_run` (fetch live, write nothing);
 * a `waiting`, `failed` or stale `fetching` header is taken over.
 */
export const begin = internalMutation({
  args: {
    setId: v.id("selectorOptions"),
    side: fetchCacheSideValidator,
    kind: fetchCacheKindValidator,
    requestKey: v.string(),
    domain: v.string(),
    label: v.optional(v.string()),
    platformValue: v.optional(v.string()),
    variantTypeId: v.optional(v.id("selectorOptions")),
    createdByUserId: v.string(),
  },
  returns: v.union(
    v.object({
      ok: v.literal(true),
      cacheId: v.id("marketplaceFetchCache"),
      generation: v.number(),
    }),
    v.object({ ok: v.literal(false), reason: beginRefusalValidator }),
  ),
  handler: async (ctx, args) => {
    const run = await liveRun(ctx, args.setId);
    if (!run) return { ok: false as const, reason: "no_run" as const };
    const now = Date.now();
    await touchRunActivity(ctx, run, now);
    const display = {
      ...(args.label !== undefined ? { label: cut(args.label) } : {}),
      ...(args.platformValue !== undefined ? { platformValue: cut(args.platformValue) } : {}),
      ...(args.variantTypeId !== undefined ? { variantTypeId: args.variantTypeId } : {}),
    };
    const existing = await headerForKey(ctx, args);
    if (!existing) {
      if (!(await setHasRoomForHeader(ctx, args.setId, "begin"))) {
        return { ok: false as const, reason: "no_run" as const };
      }
      const cacheId = await ctx.db.insert("marketplaceFetchCache", {
        setId: args.setId,
        side: args.side,
        kind: args.kind,
        requestKey: args.requestKey,
        domain: args.domain,
        ...display,
        status: "fetching",
        generation: 1,
        attemptStartedAt: now,
        createdByUserId: args.createdByUserId,
      });
      return { ok: true as const, cacheId, generation: 1 };
    }
    const status = effectiveStatus(existing, now);
    if (status === "ok") return { ok: false as const, reason: "ok_exists" as const };
    if (status === "fetching") return { ok: false as const, reason: "in_flight" as const };
    // An answer too big to keep stays one header saying so: taking it over would
    // flip it back to `fetching` and write it again for nothing.
    if (existing.skippedOverCap) return { ok: false as const, reason: "over_cap" as const };

    const generation = existing.generation + 1;
    await ctx.db.patch(existing._id, {
      ...display,
      status: "fetching",
      generation,
      attemptStartedAt: now,
      failureKind: undefined,
      skippedOverCap: undefined,
      rowCount: undefined,
      nonVariationCount: undefined,
      byteSize: undefined,
      chunkCount: undefined,
      fetchedAt: undefined,
    });
    // Best effort, bounded: chunks an earlier failed attempt left behind. The
    // purge deletes whatever this leaves.
    const stale = await ctx.db
      .query("marketplaceFetchCacheChunks")
      .withIndex("by_cache_generation_seq", (q) =>
        q.eq("cacheId", existing._id).lt("generation", generation),
      )
      .take(PURGE_CHUNKS_PER_MUTATION);
    for (const chunk of stale) await ctx.db.delete(chunk._id);
    return { ok: true as const, cacheId: existing._id, generation };
  },
});

/**
 * Write up to `WRITE_CHUNKS_PER_MUTATION` chunk slices, `seq` from `startSeq`.
 * `false` (nothing written) when the generation is stale, the header is not
 * `fetching`, there are too many slices, or a slice is over `MAX_CHUNK_BYTES`.
 */
export const writeChunks = internalMutation({
  args: {
    cacheId: v.id("marketplaceFetchCache"),
    generation: v.number(),
    startSeq: v.number(),
    chunks: v.array(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (args.chunks.length > WRITE_CHUNKS_PER_MUTATION) return false;
    if (args.startSeq < 0 || args.startSeq + args.chunks.length > MAX_ENTRY_CHUNKS) {
      return false;
    }
    const header = await ctx.db.get(args.cacheId);
    if (!header || header.generation !== args.generation || header.status !== "fetching") {
      return false;
    }
    if (args.chunks.some((json) => getConvexSize(json) > MAX_CHUNK_BYTES)) return false;
    for (let i = 0; i < args.chunks.length; i++) {
      await ctx.db.insert("marketplaceFetchCacheChunks", {
        cacheId: args.cacheId,
        generation: args.generation,
        seq: args.startSeq + i,
        json: args.chunks[i],
      });
    }
    return true;
  },
});

/** Mark the attempt's answer complete. `false` when the generation is stale. */
export const finish = internalMutation({
  args: {
    cacheId: v.id("marketplaceFetchCache"),
    generation: v.number(),
    rowCount: v.number(),
    nonVariationCount: v.number(),
    byteSize: v.number(),
    chunkCount: v.number(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const header = await ctx.db.get(args.cacheId);
    if (!header || header.generation !== args.generation || header.status !== "fetching") {
      return false;
    }
    if (args.chunkCount < 1 || args.chunkCount > MAX_ENTRY_CHUNKS) return false;
    await ctx.db.patch(args.cacheId, {
      status: "ok",
      failureKind: undefined,
      rowCount: args.rowCount,
      nonVariationCount: args.nonVariationCount,
      byteSize: args.byteSize,
      chunkCount: args.chunkCount,
      fetchedAt: Date.now(),
    });
    return true;
  },
});

/**
 * Mark the attempt failed, so Retry re-asks only this request. `skippedOverCap`
 * records an answer too big to keep (used live, no Retry). `false` when the
 * generation is stale (a later attempt owns the header).
 */
export const fail = internalMutation({
  args: {
    cacheId: v.id("marketplaceFetchCache"),
    generation: v.number(),
    failureKind: v.optional(fetchFailureKindValidator),
    skippedOverCap: v.optional(v.object({ rowCount: v.number(), byteSize: v.number() })),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const header = await ctx.db.get(args.cacheId);
    if (!header || header.generation !== args.generation || header.status !== "fetching") {
      return false;
    }
    await ctx.db.patch(args.cacheId, {
      status: "failed",
      ...(args.failureKind ? { failureKind: args.failureKind } : {}),
      ...(args.skippedOverCap ? { skippedOverCap: args.skippedOverCap } : {}),
    });
    return true;
  },
});

/** One header, for the Fetch step to re-run exactly the request it names. Internal. */
export const headerById = internalQuery({
  args: { cacheId: v.id("marketplaceFetchCache") },
  returns: v.union(
    v.object({
      setId: v.id("selectorOptions"),
      side: fetchCacheSideValidator,
      kind: fetchCacheKindValidator,
      requestKey: v.string(),
      domain: v.string(),
      status: fetchCacheStatusValidator,
      label: v.optional(v.string()),
      platformValue: v.optional(v.string()),
      variantTypeId: v.optional(v.id("selectorOptions")),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const header = await ctx.db.get(args.cacheId);
    if (!header) return null;
    // Re-verified: a row deleted since the line was declared drops the field.
    const variantType =
      header.variantTypeId !== undefined ? await ctx.db.get(header.variantTypeId) : null;
    return {
      setId: header.setId,
      side: header.side,
      kind: header.kind,
      requestKey: header.requestKey,
      domain: header.domain,
      status: effectiveStatus(header, Date.now()),
      ...(header.label !== undefined ? { label: header.label } : {}),
      ...(header.platformValue !== undefined ? { platformValue: header.platformValue } : {}),
      ...(variantType ? { variantTypeId: variantType._id } : {}),
    };
  },
});

// ---------------------------------------------------------------------------
// The operator's view: status and counts, never an answer
// ---------------------------------------------------------------------------

/**
 * NEO-854 — the set's fetch lines a card count reads (side, kind, status, the
 * set it asked for and how many rows came back), one range read of the headers
 * `statusForSet` shows, with the same stale-`fetching` reading. A server-side
 * twin of what `useRowCardCounts` reads off `statusForSet`.
 */
export async function fetchLinesForCounts(
  ctx: Pick<QueryCtx, "db">,
  setId: Id<"selectorOptions">,
  now: number,
): Promise<
  Array<{
    side: Header["side"];
    kind: Header["kind"];
    status: Header["status"];
    platformValue?: string;
    rowCount?: number;
  }>
> {
  const headers = await ctx.db
    .query("marketplaceFetchCache")
    .withIndex("by_set_side_key", (q) => q.eq("setId", setId))
    .take(MAX_STATUS_LINES);
  return headers.map((header) => ({
    side: header.side,
    kind: header.kind,
    status: effectiveStatus(header, now),
    ...(header.platformValue !== undefined ? { platformValue: header.platformValue } : {}),
    ...(header.rowCount !== undefined ? { rowCount: header.rowCount } : {}),
  }));
}

/**
 * The Fetch ledger's lines for a set: one per request, header fields only.
 * Never the domain, the request key, a chunk or a row of an answer. A line's
 * `variantTypeId` is re-verified: a row deleted since the line was declared
 * drops the field rather than pointing at nothing.
 */
export const statusForSet = query({
  args: { setId: v.id("selectorOptions") },
  returns: v.object({
    lines: v.array(
      v.object({
        cacheId: v.id("marketplaceFetchCache"),
        side: fetchCacheSideValidator,
        kind: fetchCacheKindValidator,
        status: fetchCacheStatusValidator,
        failureKind: v.optional(fetchLineFailureKindValidator),
        label: v.optional(v.string()),
        platformValue: v.optional(v.string()),
        variantTypeId: v.optional(v.id("selectorOptions")),
        rowCount: v.optional(v.number()),
        nonVariationCount: v.optional(v.number()),
        skippedOverCap: v.optional(v.object({ rowCount: v.number(), byteSize: v.number() })),
        fetchedAt: v.optional(v.number()),
      }),
    ),
    truncated: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const now = Date.now();
    const headers = await ctx.db
      .query("marketplaceFetchCache")
      .withIndex("by_set_side_key", (q) => q.eq("setId", args.setId))
      .take(MAX_STATUS_LINES + 1);
    const lines = [];
    for (const header of headers.slice(0, MAX_STATUS_LINES)) {
      const variantType =
        header.variantTypeId !== undefined ? await ctx.db.get(header.variantTypeId) : null;
      lines.push({
        cacheId: header._id,
        side: header.side,
        kind: header.kind,
        status: effectiveStatus(header, now),
        ...(header.failureKind ? { failureKind: header.failureKind } : {}),
        ...(header.label !== undefined ? { label: header.label } : {}),
        ...(header.platformValue !== undefined ? { platformValue: header.platformValue } : {}),
        ...(variantType ? { variantTypeId: variantType._id } : {}),
        ...(header.rowCount !== undefined ? { rowCount: header.rowCount } : {}),
        ...(header.nonVariationCount !== undefined
          ? { nonVariationCount: header.nonVariationCount }
          : {}),
        ...(header.skippedOverCap ? { skippedOverCap: header.skippedOverCap } : {}),
        ...(header.fetchedAt !== undefined ? { fetchedAt: header.fetchedAt } : {}),
      });
    }
    return { lines, truncated: headers.length > MAX_STATUS_LINES };
  },
});

// ---------------------------------------------------------------------------
// Purge and the 7-day idle check
// ---------------------------------------------------------------------------

/**
 * Delete a set's cache, then (unless `cacheOnly`) its jobs and run. Paged: at
 * most `PURGE_CHUNKS_PER_MUTATION` chunk deletes, `PURGE_HEADERS_PER_RUN`
 * headers and `PURGE_JOBS_PER_RUN` jobs per call, re-scheduling itself
 * (`runAfter(0)`) while more remain. Order: chunks, headers, jobs, run, so a
 * crash part way leaves a run that still names what is left. Safe to call
 * twice and with no run.
 */
export const purgeSet = internalMutation({
  args: {
    setId: v.id("selectorOptions"),
    /** Keep the jobs and the run: the cache alone is purged. */
    cacheOnly: v.optional(v.boolean()),
  },
  returns: v.object({ more: v.boolean() }),
  handler: async (ctx, args) => {
    let chunkBudget = PURGE_CHUNKS_PER_MUTATION;
    let more = false;

    const headers = await ctx.db
      .query("marketplaceFetchCache")
      .withIndex("by_set_side_key", (q) => q.eq("setId", args.setId))
      .take(PURGE_HEADERS_PER_RUN + 1);
    if (headers.length > PURGE_HEADERS_PER_RUN) more = true;
    for (const header of headers.slice(0, PURGE_HEADERS_PER_RUN)) {
      const chunks = await ctx.db
        .query("marketplaceFetchCacheChunks")
        .withIndex("by_cache_generation_seq", (q) => q.eq("cacheId", header._id))
        .take(chunkBudget);
      for (const chunk of chunks) await ctx.db.delete(chunk._id);
      chunkBudget -= chunks.length;
      // Fewer than asked for: that header has no chunks left. Exactly the
      // budget: it may have more, so stop here and let the next run finish it.
      if (chunkBudget === 0) {
        more = true;
        break;
      }
      await ctx.db.delete(header._id);
    }

    if (!more && !args.cacheOnly) {
      const run = await ctx.db
        .query("setUpRuns")
        .withIndex("by_set", (q) => q.eq("setId", args.setId))
        .first();
      if (run && runHoldsExecutorSession(run)) {
        // NEO-940 (F2): the run keeps a Clerk session of the executor's. The session sweep revokes it
        // by id and clears it; until then the run (and its jobs) stay, and this asks again hourly. A
        // purge that deleted the run first would orphan the session for its full 7 days.
        await ctx.scheduler.runAfter(
          EXECUTOR_SESSION_RECHECK_MS,
          internal.marketplaceFetchCache.purgeSet,
          { setId: args.setId },
        );
      } else if (run) {
        const jobs = await ctx.db
          .query("setUpJobs")
          .withIndex("by_run_and_status", (q) => q.eq("runId", run._id))
          .take(PURGE_JOBS_PER_RUN);
        for (const job of jobs) await ctx.db.delete(job._id);
        if (jobs.length === PURGE_JOBS_PER_RUN) {
          more = true;
        } else {
          if (run.purgeCheckId) {
            try {
              await ctx.scheduler.cancel(run.purgeCheckId);
            } catch {
              // Already ran (this may be it): nothing to cancel.
            }
          }
          await ctx.db.delete(run._id);
        }
      }
    }

    if (more) {
      await ctx.scheduler.runAfter(0, internal.marketplaceFetchCache.purgeSet, {
        setId: args.setId,
        ...(args.cacheOnly ? { cacheOnly: true } : {}),
      });
    }
    return { more };
  },
});

/**
 * Arm the run's idle check: one `idleCheck` scheduled for
 * `lastActivityAt + IDLE_PURGE_MS`, its id kept on the run. A pending check is
 * left alone, so calling this again is safe. The queue's `go` arms it when it
 * makes a run; `idleCheck` re-arms itself while the run is active.
 */
export async function armIdleCheck(
  ctx: Pick<MutationCtx, "db" | "scheduler">,
  run: Doc<"setUpRuns">,
): Promise<void> {
  if (run.purgeCheckId) {
    const pending = await ctx.db.system.get(run.purgeCheckId);
    if (pending && pending.state.kind === "pending") return;
  }
  const checkId = await ctx.scheduler.runAt(
    run.lastActivityAt + IDLE_PURGE_MS,
    internal.marketplaceFetchCache.idleCheck,
    { runId: run._id },
  );
  await ctx.db.patch(run._id, { purgeCheckId: checkId });
}

/**
 * The 7-day backstop, no cron: once `IDLE_PURGE_MS` has passed since the run's
 * last activity, purge the set (cache, jobs, run); otherwise re-arm for the
 * new deadline. Exits quietly when its run is gone (the last job built and the
 * purge already ran).
 */
export const idleCheck = internalMutation({
  args: { runId: v.id("setUpRuns") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return null;
    if (Date.now() - run.lastActivityAt >= IDLE_PURGE_MS) {
      await ctx.scheduler.runAfter(0, internal.marketplaceFetchCache.purgeSet, {
        setId: run.setId,
      });
      return null;
    }
    await armIdleCheck(ctx, { ...run, purgeCheckId: undefined });
    return null;
  },
});
