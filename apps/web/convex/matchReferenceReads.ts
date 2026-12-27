/**
 * NEO-939 / NEO-976 — the references as the version check reads them. Internal
 * only: the storage keys carry each photo's read token. No reply names an owner.
 *
 * The references are live front stock photos (`stockReferences`). While
 * `MATCH_REFERENCES_LEGACY` is "true" both reads use the old private rows
 * (`matchReferences`) instead.
 *
 * Apart from `matchReferences.ts` because a set's Base is read with
 * `setShapeMove.baseOf`.
 *
 * Every read re-checks the row, skips a stopped checklist and never returns a
 * photo of a card being checked: a reference is always a different card.
 */

import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalQuery, type QueryCtx } from "./_generated/server";
import { copyPhotoObjectKey } from "./copyPhotos";
import { catalogPhotoObjectKey } from "./lib/catalogPhotoRows";
import { liveFrontOf, referencesFromPrivateScans, referencesStopped } from "./matchReferences";
import { baseOf } from "./setShapeMove";
import { givesBorder, liveStockFrontOf } from "./stockReferences";

/** Versions one check asks references for. */
export const MAX_REFERENCE_VERSIONS = 8;
/** A version's rows looked through for one that is live and of another card. */
const ROWS_PER_VERSION = 25;
/** A Base checklist's rows used for border numbers. */
const BASE_BORDER_ROWS = 100;
/** Its stock rows looked through for those: many (an admin's uploads) can have none. */
const BASE_STOCK_ROWS = 500;

/** Highest rank first (`STOCK_REFERENCE_RANK`), newest within it. */
async function stockRows(ctx: QueryCtx, checklistId: Id<"selectorOptions">, limit: number) {
  return await ctx.db
    .query("stockReferences")
    .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId))
    .order("desc")
    .take(limit);
}

/** The old rows: highest tier first, newest within it. */
async function scanRows(ctx: QueryCtx, checklistId: Id<"selectorOptions">, limit: number) {
  return await ctx.db
    .query("matchReferences")
    .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId))
    .order("desc")
    .take(limit);
}

type Found = { key: string; contentType: "image/jpeg" | "image/webp" };

/** The checklist's best usable stock photo of a card not being checked. */
async function bestStockPhoto(
  ctx: QueryCtx,
  checklistId: Id<"selectorOptions">,
  excluded: ReadonlySet<Id<"cardChecklist">>,
): Promise<Found | null> {
  for (const row of await stockRows(ctx, checklistId, ROWS_PER_VERSION)) {
    if (excluded.has(row.cardId)) continue;
    const photo = await liveStockFrontOf(ctx, row);
    if (!photo) continue;
    return { key: catalogPhotoObjectKey(photo.token, "image", photo.contentType), contentType: photo.contentType };
  }
  return null;
}

/** The same from the old private rows. */
async function bestScan(
  ctx: QueryCtx,
  checklistId: Id<"selectorOptions">,
  excluded: ReadonlySet<Id<"cardChecklist">>,
): Promise<Found | null> {
  for (const row of await scanRows(ctx, checklistId, ROWS_PER_VERSION)) {
    if (excluded.has(row.cardId)) continue;
    const photo = await liveFrontOf(ctx, row);
    if (!photo) continue;
    return { key: copyPhotoObjectKey(photo.token, "image", photo.contentType), contentType: photo.contentType };
  }
  return null;
}

/**
 * The best reference per checklist, in the order asked, for at most
 * `MAX_REFERENCE_VERSIONS`. A checklist with none is left out.
 */
export const referencesForCheck = internalQuery({
  args: {
    checklistIds: v.array(v.id("selectorOptions")),
    /** The cards the pair being checked could be. */
    excludeCardIds: v.array(v.id("cardChecklist")),
  },
  returns: v.array(
    v.object({
      checklistId: v.id("selectorOptions"),
      key: v.string(),
      contentType: v.union(v.literal("image/jpeg"), v.literal("image/webp")),
    }),
  ),
  handler: async (ctx, args) => {
    const excluded = new Set(args.excludeCardIds);
    const best = referencesFromPrivateScans() ? bestScan : bestStockPhoto;
    const out = [];
    for (const checklistId of [...new Set(args.checklistIds)].slice(0, MAX_REFERENCE_VERSIONS)) {
      if (await referencesStopped(ctx, checklistId)) continue;
      const found = await best(ctx, checklistId, excluded);
      if (found) out.push({ checklistId, ...found });
    }
    return out;
  },
});

/**
 * The Base's border numbers, from every photo that may give them
 * (`stockReferences.givesBorder`): a card is compared to the nearest one, so
 * leaving some out makes a Base look unlike it.
 */
async function stockBorders(
  ctx: QueryCtx,
  baseId: Id<"selectorOptions">,
  excluded: ReadonlySet<Id<"cardChecklist">>,
): Promise<number[][]> {
  const out: number[][] = [];
  const measured = (await stockRows(ctx, baseId, BASE_STOCK_ROWS)).filter((row) => row.border);
  for (const row of measured.slice(0, BASE_BORDER_ROWS)) {
    if (!row.border || excluded.has(row.cardId)) continue;
    const photo = await liveStockFrontOf(ctx, row);
    if (photo && givesBorder(photo)) out.push(row.border);
  }
  return out;
}

async function scanBorders(
  ctx: QueryCtx,
  baseId: Id<"selectorOptions">,
  excluded: ReadonlySet<Id<"cardChecklist">>,
): Promise<number[][]> {
  const out: number[][] = [];
  for (const row of await scanRows(ctx, baseId, BASE_BORDER_ROWS)) {
    if (!row.border || excluded.has(row.cardId)) continue;
    if (await liveFrontOf(ctx, row)) out.push(row.border);
  }
  return out;
}

/**
 * The border numbers of a set's Base references, for
 * `lib/borderDistance.smallestBorderDistance`. Empty when the set has none (no
 * one Base row, a stopped Base checklist, or no measured photo of another card).
 */
export const baseBorders = internalQuery({
  args: {
    setId: v.id("selectorOptions"),
    excludeCardIds: v.array(v.id("cardChecklist")),
  },
  returns: v.array(v.array(v.number())),
  handler: async (ctx, args) => {
    const base = await baseOf(ctx, args.setId);
    if (!base || (await referencesStopped(ctx, base._id))) return [];
    const excluded = new Set(args.excludeCardIds);
    return referencesFromPrivateScans()
      ? await scanBorders(ctx, base._id, excluded)
      : await stockBorders(ctx, base._id, excluded);
  },
});
