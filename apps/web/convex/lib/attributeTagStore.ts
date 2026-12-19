/**
 * NEO-743 — the ONLY reader of the `attributeTags` table.
 *
 * Every other module asks this one: the listing code through `loadTagMap` /
 * `tagMapForAttributes`, the admin list and the define / forget upserts
 * through `loadTagRows` / `findTagRow`. A read of the table anywhere else is
 * a second reading of the vocabulary and is how the title, the description
 * and eBay would come to disagree.
 *
 * NEO-915: the STARTING tags are an overlay applied here, once (`tagsInForce`):
 * a starting tag with no row reads as its starting record (`STARTING_TAGS`), a
 * stored row always wins, and a forgotten starting tag's row is hidden. Every
 * reader below sees it, and every meaning comes out as `{chip?, name?}`.
 *
 * A leaf module on purpose (types and the pure lib only): the stored-card
 * reader that calls it sits in an import chain with `players.ts` and
 * `selectorOptions.ts`, and a static path back into either closes a cycle.
 */

import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { cardTraits, isCodeAttributeToken } from "./cardAttributes";
import {
  ATTRIBUTE_TAG_RANGE,
  normalizeTagToken,
  startingTagMap,
  tagMapFromRows,
  tagsInForce,
  type AttributeTagMap,
  type TagInForce,
} from "./attributeTags";
import { nameTagSetOf, type NameTagSet } from "../../lib/cards/staff-code-tokens";

/** All a reader needs: the database's `query`. */
export type TagReadCtx = { db: Pick<QueryCtx["db"], "query"> };

/**
 * The table's rows as stored, in token order, bounded: every tag in force plus
 * the hidden rows of forgotten starting tags (NEO-915). Only the overlay and
 * the writers read these; a reader of the vocabulary wants `loadTagRows`.
 */
export async function loadStoredTagRows(ctx: TagReadCtx): Promise<Array<Doc<"attributeTags">>> {
  return await ctx.db
    .query("attributeTags")
    .withIndex("by_token")
    .take(ATTRIBUTE_TAG_RANGE);
}

/**
 * The tags in force, in token order: the live rows plus the starting record of
 * each starting tag with no row (`tagsInForce`, NEO-915). Every reader of the
 * vocabulary sees this one reading.
 */
export async function loadTagRows(ctx: TagReadCtx): Promise<TagInForce[]> {
  return tagsInForce(await loadStoredTagRows(ctx));
}

/** The vocabulary as the listing code reads it (`tagMapFromRows` over the tags in force). */
export async function loadTagMap(ctx: TagReadCtx): Promise<AttributeTagMap> {
  return tagMapFromRows(await loadTagRows(ctx));
}

/**
 * NEO-915 — the tags a name's end may hold (`nameTagSetOf`: every tag in force
 * of the right shape, plus MGR and CO). One read: a mutation calls this, an
 * action asks `internal.attributeTags.nameTagTokens` once instead.
 */
export async function loadNameTags(ctx: TagReadCtx): Promise<NameTagSet> {
  return nameTagSetOf((await loadTagRows(ctx)).map((row) => row.token));
}

/**
 * The STORED row for a token, or null (a forgotten starting tag's row is
 * returned: the writers need it). `.first()` and never `.unique()`: a duplicate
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
  if (typeof reader.db?.query !== "function") return startingTagMap();
  const map = await loadTagMap(reader as TagReadCtx);
  if (cache) cache.map = map;
  return map;
}
