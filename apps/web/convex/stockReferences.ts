/**
 * NEO-976 — stock photos that show what a version looks like
 * (`stockReferences`). This module is the table's ONLY writer (the global reset
 * aside).
 *
 * One row per card with a live front stock photo (`catalogCardPhotos`), filed
 * under the card's checklist, so the version check can compare a scan against
 * examples of each version. Only stock photos: a collector's private scan is
 * never one.
 *
 * The row is DERIVED from the card and its live front. `syncStockReference`
 * rebuilds it, so every write that changes either calls it in the same
 * transaction: a stock photo going live, replaced, edited, removed, undone,
 * swapped, approved or rejected (`catalogPhotos.ts`) and the card deleted
 * (`cardRowDelete.ts`). A card moved to another row is
 * `followMovedStockPhotos` (`setShapeMove.ts`). A reader still re-checks the
 * row (`liveStockFrontOf`), so one left behind is never used.
 *
 * The rank (`STOCK_REFERENCE_RANK`), highest tried first, newest within one:
 *   `reviewed`  an admin approved the photo, or added it;
 *   the tier    not reviewed, but its scan earned one: printed, collector,
 *               single checklist, kept Matched (`stockPhotoEvidence.ts`);
 *   `unsure`    not reviewed, and it earned none.
 * A photo still waiting for review (`submitted`) is not live, so it has no row.
 *
 * ## Border numbers
 *
 * A Base row gets its photo's 12 border numbers, but only from a photo that may
 * give them (`givesBorder`): off an Add Cards scan, and either reviewed or with
 * a tier. A photo approved later gets them then. They are the ones its pair's
 * check measured (`catalogCardPhotos.scanBorder`), else they are measured from
 * the stock photo's own file on `intakeCheckPool`, at most
 * `MAX_BORDER_MEASUREMENTS_PER_HOUR` for whoever added the photos. A row keeps
 * them while its photo is the same. Over the allowance nothing is queued;
 * `matchReferenceActions.backfillStockReferences` measures what is missing.
 */

import { HOUR, RateLimiter } from "@convex-dev/rate-limiter";
import { v, type Infer } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { intakeCheckPool } from "./intakeCheckPool";
import { BORDER_VALUE_COUNT } from "./lib/borderDistance";
import {
  CARD_ROWS_CAP,
  catalogPhotoObjectKey,
  liveCatalogPhotosOf,
  type CatalogPhotoRow,
} from "./lib/catalogPhotoRows";
import { STOCK_REFERENCE_RANK, type stockReferenceRankValidator } from "./schema";
import { variantTypeKind } from "./variantRole";

export type StockReferenceRow = Doc<"stockReferences">;
export type StockReferenceRank = Infer<typeof stockReferenceRankValidator>;

/** Rows of one card read at once: there is one, so more is a fault to clear. */
const ROWS_PER_CARD = 5;
/** Moved cards followed in the move's own transaction. */
export const MOVED_STOCK_PHOTOS_INLINE = 100;
/** Moved cards per `followStockPhotoMoves` run. */
export const MOVED_STOCK_PHOTOS_PER_PAGE = 100;
/** Border measurements queued in an hour for one person's stock photos. */
export const MAX_BORDER_MEASUREMENTS_PER_HOUR = 60;
/** Photos one pool job measures. */
export const BORDERS_PER_JOB = 20;

const limiter = new RateLimiter(components.rateLimiter);
const BORDER_LIMIT = "stockReferenceBordersOwner";

/** Whether a checklist is a set's Base: its Base-kind variant type (NEO-334). */
async function isBaseChecklist(ctx: Pick<QueryCtx, "db">, checklistId: Id<"selectorOptions">): Promise<boolean> {
  const row = await ctx.db.get(checklistId);
  return row !== null && row.level === "variantType" && variantTypeKind(row) === "base";
}

/** Where a photo comes in the order its checklist's photos are tried. */
export function stockReferenceRank(photo: Pick<CatalogPhotoRow, "needsReview" | "evidence">): StockReferenceRank {
  if (!photo.needsReview) return STOCK_REFERENCE_RANK.reviewed;
  return photo.evidence ?? STOCK_REFERENCE_RANK.unsure;
}

/** Whether a photo's border may stand for its Base (the header). */
export function givesBorder(photo: Pick<CatalogPhotoRow, "fromScan" | "needsReview" | "evidence">): boolean {
  return photo.fromScan === true && stockReferenceRank(photo) !== STOCK_REFERENCE_RANK.unsure;
}

// ───────────────────────────────────────────────────────────────────────────
// Deriving one card's row
// ───────────────────────────────────────────────────────────────────────────

type Fields = {
  checklistId: Id<"selectorOptions">;
  cardId: Id<"cardChecklist">;
  photoId: Id<"catalogCardPhotos">;
  rank: StockReferenceRank;
  border: number[] | undefined;
};

/** What one card's rows should become. */
export type StockReferencePlan = {
  insert?: Fields;
  patch?: { id: Id<"stockReferences">; fields: Fields };
  remove: Array<Id<"stockReferences">>;
  /** The row will be on a Base checklist, its photo may give border numbers, and it has none. */
  needsBorder: boolean;
  /** The photo or checklist is new to the row, or the photo was just approved: nobody is computing them yet. */
  isNewWork: boolean;
  /** Whose border allowance a measurement spends: who added the photo. */
  addedBy?: string;
};

export async function planStockReference(
  ctx: Pick<QueryCtx, "db">,
  cardId: Id<"cardChecklist">,
): Promise<StockReferencePlan> {
  const rows = await ctx.db
    .query("stockReferences")
    .withIndex("by_card", (q) => q.eq("cardId", cardId))
    .take(ROWS_PER_CARD);
  const card = await ctx.db.get(cardId);
  const front = card ? (await liveCatalogPhotosOf(ctx, cardId)).find((p) => p.side === "front") : undefined;
  if (!card || !front) return { remove: rows.map((r) => r._id), needsBorder: false, isNewWork: false };

  const existing = rows[0] ?? null;
  const samePhoto = existing?.photoId === front._id;
  const fields: Fields = {
    checklistId: card.selectorOptionId,
    cardId,
    photoId: front._id,
    rank: stockReferenceRank(front),
    border: givesBorder(front) ? ((samePhoto ? existing?.border : undefined) ?? front.scanBorder) : undefined,
  };
  const needsBorder =
    givesBorder(front) && fields.border === undefined && (await isBaseChecklist(ctx, fields.checklistId));
  const remove = rows.slice(1).map((r) => r._id);
  const rest = { needsBorder, addedBy: front.addedBy };
  if (!existing) return { insert: fields, remove, isNewWork: true, ...rest };

  const moved = existing.checklistId !== fields.checklistId;
  const changed =
    moved ||
    !samePhoto ||
    existing.rank !== fields.rank ||
    JSON.stringify(existing.border) !== JSON.stringify(fields.border);
  const nowSure = existing.rank === STOCK_REFERENCE_RANK.unsure && fields.rank !== STOCK_REFERENCE_RANK.unsure;
  return {
    ...(changed ? { patch: { id: existing._id, fields } } : {}),
    remove,
    isNewWork: moved || !samePhoto || nowSure,
    ...rest,
  };
}

export async function applyStockPlan(ctx: MutationCtx, plan: StockReferencePlan): Promise<void> {
  for (const id of plan.remove) await ctx.db.delete(id);
  if (plan.insert) {
    const { border, ...rest } = plan.insert;
    await ctx.db.insert("stockReferences", { ...rest, ...(border ? { border } : {}) });
  }
  // `border: undefined` clears the numbers of a photo that is gone.
  if (plan.patch) await ctx.db.patch(plan.patch.id, plan.patch.fields);
}

/**
 * Make the card's row match its live front stock photo: written, re-pointed,
 * re-ranked, or deleted when there is none or the card is gone. Safe to call
 * for any card, any number of times.
 */
export async function syncStockReference(ctx: MutationCtx, cardId: Id<"cardChecklist">): Promise<void> {
  const plan = await planStockReference(ctx, cardId);
  await applyStockPlan(ctx, plan);
  // Scheduled, so no caller's write carries the allowance or the queue, or fails with them.
  if (plan.needsBorder && plan.isNewWork && plan.addedBy !== undefined) {
    await ctx.scheduler.runAfter(0, internal.stockReferences.queueStockReferenceBorders, {
      wanted: [{ cardId, addedBy: plan.addedBy }],
    });
  }
}

/** Queue on `intakeCheckPool` what each adder's hourly allowance still covers. */
export const queueStockReferenceBorders = internalMutation({
  args: { wanted: v.array(v.object({ cardId: v.id("cardChecklist"), addedBy: v.string() })) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const spent = new Set<string>();
    const granted: Array<Id<"cardChecklist">> = [];
    for (const { cardId, addedBy } of args.wanted) {
      if (spent.has(addedBy)) continue;
      const { ok } = await limiter.limit(ctx, BORDER_LIMIT, {
        key: addedBy,
        config: { kind: "fixed window", period: HOUR, rate: MAX_BORDER_MEASUREMENTS_PER_HOUR },
      });
      if (ok) granted.push(cardId);
      else spent.add(addedBy);
    }
    for (let i = 0; i < granted.length; i += BORDERS_PER_JOB) {
      await intakeCheckPool.enqueueAction(ctx, internal.matchReferenceActions.computeStockReferenceBorders, {
        cardIds: granted.slice(i, i + BORDERS_PER_JOB),
      });
    }
    return null;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// A card moved to another row
// ───────────────────────────────────────────────────────────────────────────

/** Re-point one moved card's review-list group and its row. */
async function followMovedCard(ctx: MutationCtx, cardId: Id<"cardChecklist">): Promise<void> {
  const photos = await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_card_and_status", (q) => q.eq("cardId", cardId))
    .take(CARD_ROWS_CAP);
  // No stock photo row: no reference to move either.
  if (photos.length === 0) return;
  const card = await ctx.db.get(cardId);
  if (!card) return;
  for (const photo of photos) {
    if (photo.needsReview && photo.checklistId !== card.selectorOptionId) {
      await ctx.db.patch(photo._id, { checklistId: card.selectorOptionId });
    }
  }
  await syncStockReference(ctx, cardId);
}

/**
 * The hook for `setShapeMove.moveCards`, after the cards are re-parented. A big
 * move hands them to `followStockPhotoMoves`; a reader refuses a row that has
 * not caught up.
 */
export async function followMovedStockPhotos(
  ctx: MutationCtx,
  cardIds: Array<Id<"cardChecklist">>,
): Promise<void> {
  if (cardIds.length === 0) return;
  if (cardIds.length <= MOVED_STOCK_PHOTOS_INLINE) {
    for (const cardId of cardIds) await followMovedCard(ctx, cardId);
    return;
  }
  await ctx.scheduler.runAfter(0, internal.stockReferences.followStockPhotoMoves, { cardIds, index: 0 });
}

export const followStockPhotoMoves = internalMutation({
  args: { cardIds: v.array(v.id("cardChecklist")), index: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const start = Number.isInteger(args.index) && args.index >= 0 ? args.index : 0;
    const end = Math.min(start + MOVED_STOCK_PHOTOS_PER_PAGE, args.cardIds.length);
    for (const cardId of args.cardIds.slice(start, end)) await followMovedCard(ctx, cardId);
    if (end < args.cardIds.length) {
      await ctx.scheduler.runAfter(0, internal.stockReferences.followStockPhotoMoves, {
        cardIds: args.cardIds,
        index: end,
      });
    }
    return null;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// Liveness (every reader)
// ───────────────────────────────────────────────────────────────────────────

/**
 * The photo a row may be used with, or null: the card is still on that
 * checklist, and the photo is its live front.
 */
export async function liveStockFrontOf(
  ctx: Pick<QueryCtx, "db">,
  row: StockReferenceRow,
): Promise<CatalogPhotoRow | null> {
  const card = await ctx.db.get(row.cardId);
  if (!card || card.selectorOptionId !== row.checklistId) return null;
  const photo = await ctx.db.get(row.photoId);
  if (!photo || photo.status !== "live" || photo.side !== "front" || photo.cardId !== row.cardId) return null;
  return photo;
}

// ───────────────────────────────────────────────────────────────────────────
// Border numbers (`matchReferenceActions`)
// ───────────────────────────────────────────────────────────────────────────

async function rowOfCard(ctx: Pick<QueryCtx, "db">, cardId: Id<"cardChecklist">) {
  return await ctx.db
    .query("stockReferences")
    .withIndex("by_card", (q) => q.eq("cardId", cardId))
    .first();
}

/** The photo to measure, or null when the card's row wants no numbers. */
export const stockBorderTarget = internalQuery({
  args: { cardId: v.id("cardChecklist") },
  returns: v.union(
    v.null(),
    v.object({
      photoId: v.id("catalogCardPhotos"),
      key: v.string(),
      contentType: v.union(v.literal("image/jpeg"), v.literal("image/webp")),
    }),
  ),
  handler: async (ctx, args) => {
    const row = await rowOfCard(ctx, args.cardId);
    if (!row || row.border !== undefined || !(await isBaseChecklist(ctx, row.checklistId))) return null;
    const photo = await liveStockFrontOf(ctx, row);
    if (!photo || !givesBorder(photo)) return null;
    return {
      photoId: photo._id,
      key: catalogPhotoObjectKey(photo.token, "image", photo.contentType),
      contentType: photo.contentType,
    };
  },
});

/** Keep measured numbers, only while the row still points at the photo measured. */
export const saveStockBorder = internalMutation({
  args: {
    cardId: v.id("cardChecklist"),
    photoId: v.id("catalogCardPhotos"),
    border: v.array(v.number()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (args.border.length !== BORDER_VALUE_COUNT) return false;
    const row = await rowOfCard(ctx, args.cardId);
    if (!row || row.photoId !== args.photoId) return false;
    const photo = await liveStockFrontOf(ctx, row);
    if (!photo || !givesBorder(photo)) return false;
    await ctx.db.patch(row._id, { border: args.border });
    return true;
  },
});
