/**
 * NEO-939 / NEO-976 — the references as the version check reads them. Internal
 * only: the storage keys carry each photo's read token. No reply names an owner.
 *
 * The references are live front stock photos (`stockReferences`).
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
import { catalogPhotoObjectKey } from "./lib/catalogPhotoRows";
import { referencesStopped } from "./matchReferences";
import { baseOf } from "./setShapeMove";
import { baseSample, liveStockFrontOf } from "./stockReferences";

/** Versions one check asks references for. */
export const MAX_REFERENCE_VERSIONS = 8;
/** A version's rows looked through for one that is live and of another card. */
const ROWS_PER_VERSION = 25;

/** Highest rank first (`STOCK_REFERENCE_RANK`), newest within it. */
async function stockRows(ctx: QueryCtx, checklistId: Id<"selectorOptions">, limit: number) {
  return await ctx.db
    .query("stockReferences")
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
    const out = [];
    for (const checklistId of [...new Set(args.checklistIds)].slice(0, MAX_REFERENCE_VERSIONS)) {
      if (await referencesStopped(ctx, checklistId)) continue;
      const found = await bestStockPhoto(ctx, checklistId, excluded);
      if (found) out.push({ checklistId, ...found });
    }
    return out;
  },
});

/**
 * The border numbers of a set's Base sample (`stockReferences.baseSample`), for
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
    return (await baseSample(ctx, base._id, excluded)).flatMap((row) => (row.border ? [row.border] : []));
  },
});
