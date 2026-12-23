/**
 * NEO-939 — the reference scans as the version check reads them. Internal only:
 * the storage keys carry each photo's read token. No reply names an owner.
 *
 * Apart from `matchReferences.ts` (the writer) because a set's Base is read
 * with `setShapeMove.baseOf`, and the writer is imported by `setShapeMove` and
 * the copy modules.
 *
 * Every read re-checks the row (`liveFrontOf`), skips a stopped checklist and
 * never returns a scan of a card being checked: a reference is always a
 * different card.
 */

import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalQuery, type QueryCtx } from "./_generated/server";
import { copyPhotoObjectKey } from "./copyPhotos";
import { liveFrontOf, referencesStopped } from "./matchReferences";
import { baseOf } from "./setShapeMove";

/** Versions one check asks references for. */
export const MAX_REFERENCE_VERSIONS = 8;
/** A version's rows looked through for one that is live and of another card. */
const ROWS_PER_VERSION = 25;
/** A Base checklist's rows looked through for border numbers. */
const BASE_BORDER_ROWS = 100;

async function bestRows(ctx: QueryCtx, checklistId: Id<"selectorOptions">, limit: number) {
  return await ctx.db
    .query("matchReferences")
    .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId))
    .order("desc")
    .take(limit);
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
      for (const row of await bestRows(ctx, checklistId, ROWS_PER_VERSION)) {
        if (excluded.has(row.cardId)) continue;
        const photo = await liveFrontOf(ctx, row);
        if (!photo) continue;
        out.push({
          checklistId,
          key: copyPhotoObjectKey(photo.token, "image", photo.contentType),
          contentType: photo.contentType,
        });
        break;
      }
    }
    return out;
  },
});

/**
 * The border numbers of a set's confirmed Base scans, for
 * `lib/borderDistance.smallestBorderDistance`. Empty when the set has none (no
 * one Base row, a stopped Base checklist, or no measured scan of another card).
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
    const out: number[][] = [];
    for (const row of await bestRows(ctx, base._id, BASE_BORDER_ROWS)) {
      if (!row.border || excluded.has(row.cardId)) continue;
      if (await liveFrontOf(ctx, row)) out.push(row.border);
    }
    return out;
  },
});
