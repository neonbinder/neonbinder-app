/**
 * NEO-681 — the adapters' side of the Set Up fetch cache: read an answer,
 * take a request for writing, store the answer, or mark the attempt failed.
 *
 * Every function here is **no-throw by contract**. A cache that cannot be
 * reached, a refused write, a malformed entry: all read as "no cache", and the
 * caller fetches live exactly as it did before the cache existed. The cache can
 * therefore only ever save a request, never change what a caller gets.
 *
 * The functions take the narrow ctx they need, so a `convex-test` stub is a
 * handful of lines. Logs carry the platform, the operation, the outcome and
 * timing, never a request key, an id or a credential.
 */

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { fitsEntryCap, joinChunks, splitIntoChunks } from "./fetchCacheChunks";
import {
  WRITE_CHUNKS_PER_MUTATION,
  type FetchCacheKind,
  type FetchCacheSide,
} from "./fetchCacheKey";
import type { FetchFailureKind } from "./marketplaceFetchFailure";

/** One cached request: whose set, which marketplace, what it asked, in whose domain. */
export type CacheTarget = {
  setId: Id<"selectorOptions">;
  side: FetchCacheSide;
  kind: FetchCacheKind;
  /** From `fetchCacheKey(...)` and nothing else. */
  requestKey: string;
  /** `bscCallDomainFor(...).gateKey`, or `"deployment"`. */
  domain: string;
  /** The signed-in operator (`createdByUserId`). */
  userId: string;
};

/** A header taken for writing: the generation every later write must carry. */
export type CacheWrite = {
  cacheId: Id<"marketplaceFetchCache">;
  generation: number;
};

/** What a read found. `live: false` means no Set Up run: behave as before. */
export type CacheRead = { live: boolean; json?: string };

function logCache(target: Pick<CacheTarget, "side" | "kind">, outcome: string, startedAt: number): void {
  console.log(
    JSON.stringify({
      msg: "fetch_cache",
      platform: target.side,
      operation: target.kind,
      outcome,
      durationMs: Date.now() - startedAt,
    }),
  );
}

/**
 * The kept answer's JSON text, when a successful entry exists for the request
 * of a set with a live run. A missing, failed, in-flight or incomplete entry
 * is a miss (`json` absent); a set with no run, or any error, is `live: false`.
 */
export async function readCachedAnswer(
  ctx: Pick<ActionCtx, "runQuery">,
  target: CacheTarget,
): Promise<CacheRead> {
  const startedAt = Date.now();
  try {
    const found = await ctx.runQuery(internal.marketplaceFetchCache.lookup, {
      setId: target.setId,
      side: target.side,
      requestKey: target.requestKey,
    });
    if (!found.live) return { live: false };
    const entry = found.entry;
    if (!entry || entry.status !== "ok" || !entry.chunkCount || !entry.firstChunks) {
      return { live: true };
    }
    const chunks = [...entry.firstChunks];
    while (chunks.length < entry.chunkCount) {
      const more = await ctx.runQuery(internal.marketplaceFetchCache.readChunks, {
        cacheId: entry.cacheId,
        generation: entry.generation,
        fromSeq: chunks.length,
      });
      if (more.stale || more.chunks.length === 0) return { live: true };
      chunks.push(...more.chunks);
    }
    if (chunks.length !== entry.chunkCount) return { live: true };
    logCache(target, "hit", startedAt);
    return { live: true, json: joinChunks(chunks) };
  } catch (error) {
    console.warn(
      JSON.stringify({
        msg: "fetch_cache_unavailable",
        platform: target.side,
        operation: target.kind,
        step: "read",
        error: error instanceof Error ? error.name : "unknown",
      }),
    );
    return { live: false };
  }
}

/**
 * Take the request's header for a fresh attempt. `null` when there is no run,
 * an answer is already kept, another attempt is fetching it, or the cache
 * cannot be reached: the caller fetches live and writes nothing.
 */
export async function beginCacheWrite(
  ctx: Pick<ActionCtx, "runMutation">,
  target: CacheTarget,
  display: {
    label?: string;
    platformValue?: string;
    variantTypeId?: Id<"selectorOptions">;
  } = {},
): Promise<CacheWrite | null> {
  const startedAt = Date.now();
  try {
    const begun = await ctx.runMutation(internal.marketplaceFetchCache.begin, {
      setId: target.setId,
      side: target.side,
      kind: target.kind,
      requestKey: target.requestKey,
      domain: target.domain,
      createdByUserId: target.userId,
      ...display,
    });
    if (!begun.ok) {
      if (begun.reason === "in_flight") logCache(target, "in_flight", startedAt);
      return null;
    }
    return { cacheId: begun.cacheId, generation: begun.generation };
  } catch {
    return null;
  }
}

/**
 * Keep the answer: cut its JSON into chunks, write them, finish. An answer over
 * `MAX_ENTRY_CHUNKS` is not kept (the header is marked `skippedOverCap`); a
 * refused write marks the attempt failed. Never throws; returns whether the
 * answer is now kept.
 */
export async function storeCachedAnswer(
  ctx: Pick<ActionCtx, "runMutation">,
  target: Pick<CacheTarget, "side" | "kind">,
  write: CacheWrite,
  json: string,
  counts: { rowCount: number; nonVariationCount: number },
): Promise<boolean> {
  const startedAt = Date.now();
  try {
    const chunks = splitIntoChunks(json);
    if (!fitsEntryCap(chunks.length)) {
      await ctx.runMutation(internal.marketplaceFetchCache.fail, {
        cacheId: write.cacheId,
        generation: write.generation,
        skippedOverCap: { rowCount: counts.rowCount, byteSize: json.length },
      });
      logCache(target, "over_cap", startedAt);
      return false;
    }
    for (let at = 0; at < chunks.length; at += WRITE_CHUNKS_PER_MUTATION) {
      const wrote = await ctx.runMutation(internal.marketplaceFetchCache.writeChunks, {
        cacheId: write.cacheId,
        generation: write.generation,
        startSeq: at,
        chunks: chunks.slice(at, at + WRITE_CHUNKS_PER_MUTATION),
      });
      if (!wrote) throw new Error("chunk write refused");
    }
    const finished = await ctx.runMutation(internal.marketplaceFetchCache.finish, {
      cacheId: write.cacheId,
      generation: write.generation,
      rowCount: counts.rowCount,
      nonVariationCount: counts.nonVariationCount,
      byteSize: json.length,
      chunkCount: chunks.length,
    });
    logCache(target, finished ? "stored" : "stale", startedAt);
    return finished;
  } catch {
    await failCachedAnswer(ctx, target, write);
    return false;
  }
}

/** Mark the attempt failed (so Retry re-asks only this request). Never throws. */
export async function failCachedAnswer(
  ctx: Pick<ActionCtx, "runMutation">,
  target: Pick<CacheTarget, "side" | "kind">,
  write: CacheWrite,
  failureKind?: FetchFailureKind,
): Promise<void> {
  const startedAt = Date.now();
  try {
    await ctx.runMutation(internal.marketplaceFetchCache.fail, {
      cacheId: write.cacheId,
      generation: write.generation,
      ...(failureKind ? { failureKind } : {}),
    });
    logCache(target, "failed", startedAt);
  } catch {
    // The header stays `fetching` and reads as failed once it goes stale.
  }
}
