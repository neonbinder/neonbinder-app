/**
 * NEO-743 — the ONLY reader of the `attributeTags` table.
 *
 * Every other module asks this one: the listing code through `loadTagMap` /
 * `tagMapForAttributes`, the admin list and the define / forget upserts
 * through `loadTagRows` / `findTagRow`. A read of the table anywhere else is
 * a second reading of the vocabulary and is how the title, the description
 * and eBay would come to disagree.
 *
 * A leaf module on purpose (types and the pure lib only): the stored-card
 * reader that calls it sits in an import chain with `players.ts` and
 * `selectorOptions.ts`, and a static path back into either closes a cycle.
 */

import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { cardTraits, isCodeAttributeToken } from "./cardAttributes";
import {
  MAX_ATTRIBUTE_TAGS,
  normalizeTagToken,
  tagMapFromRows,
  type AttributeTagMap,
} from "./attributeTags";

/** All a reader needs: the database's `query`. */
export type TagReadCtx = { db: Pick<QueryCtx["db"], "query"> };

/** The whole vocabulary's rows, in token order, bounded by `MAX_ATTRIBUTE_TAGS`. */
export async function loadTagRows(ctx: TagReadCtx): Promise<Array<Doc<"attributeTags">>> {
  return await ctx.db
    .query("attributeTags")
    .withIndex("by_token")
    .take(MAX_ATTRIBUTE_TAGS);
}

/** The vocabulary as the listing code reads it (`tagMapFromRows` over the range). */
export async function loadTagMap(ctx: TagReadCtx): Promise<AttributeTagMap> {
  return tagMapFromRows(await loadTagRows(ctx));
}

/**
 * The row for a token, or null. `.first()` and never `.unique()`: a duplicate
 * (which the one writer cannot make) must never brick a page.
 */
export async function findTagRow(
  ctx: TagReadCtx,
  rawToken: string,
): Promise<Doc<"attributeTags"> | null> {
  const token = normalizeTagToken(rawToken);
  return await ctx.db
    .query("attributeTags")
    .withIndex("by_token", (q) => q.eq("token", token))
    .first();
}

/**
 * One transaction's reading of the vocabulary: read once, on the first card
 * that carries a chip the code does not know, and shared by every card the
 * transaction titles. Never shared across transactions: a later page must see
 * a later define.
 */
export type AttributeTagReadCache = { map?: AttributeTagMap };

export function newAttributeTagReadCache(): AttributeTagReadCache {
  return {};
}

/**
 * The vocabulary for a card whose chips are `attributes`, or undefined when no
 * chip needs it (no chip outside the code table). Most cards have no such chip
 * and cost no read. `ctx` may be a reader with no `query` (the Set Up demo's
 * and the rename overlay's `get`-only readers): then nothing is read and every
 * tag reads as unknown, which is production's text.
 */
export async function tagMapForAttributes(
  ctx: { db: object },
  attributes: ReadonlyArray<string> | null | undefined,
  cache?: AttributeTagReadCache,
): Promise<AttributeTagMap | undefined> {
  if (!attributes || attributes.length === 0) return undefined;
  const needed = cardTraits({ attributes }).other.some((t) => !isCodeAttributeToken(t));
  if (!needed) return undefined;
  if (cache?.map) return cache.map;
  const reader = ctx as Partial<TagReadCtx>;
  if (typeof reader.db?.query !== "function") return undefined;
  const map = await loadTagMap(reader as TagReadCtx);
  if (cache) cache.map = map;
  return map;
}
