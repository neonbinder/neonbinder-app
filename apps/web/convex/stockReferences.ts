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
 * A Base keeps the 12 border numbers of at most `MAX_BASE_BORDER_SAMPLE` rows,
 * the sample the version check compares against. Only a photo that may give
 * them is sampled (`givesBorder`: off an Add Cards scan, and either reviewed or
 * with a tier), chosen by highest rank, then a spread by card id, never newest
 * first (`sampleChoiceOrder`).
 *
 * `topUpBaseSample` fills a Base that is short: first with the numbers a photo
 * already carries (`catalogCardPhotos.scanBorder`), then by queueing ONE
 * measurement on `intakeCheckPool` and booking its next turn, so a burst gives
 * every set one before any gets a second. A measurement spends the hourly
 * allowance (`MAX_BORDER_MEASUREMENTS_PER_HOUR`) of whoever added the photo;
 * over it the turn waits for the window, Bases with fewer numbers first, spread
 * over `BORDER_TURN_MS` by checklist id so they don't all wake together.
 * `borderQueuedAt` marks a measurement in flight, or one that failed, and
 * `borderNextTurnAt` a booked turn. A booked turn that follows a queued
 * measurement takes only photos never queued; one that follows a refusal is the
 * same kind of turn as the refused one, so a refused retry of a failed photo
 * still happens.
 *
 * A Base at five with any of them only in flight books one follow-up turn
 * (`borderFollowUp`) for just after the newest mark stops counting, while an
 * untried photo is left. A follow-up never holds back another turn.
 *
 * A top up follows a sampled row being lost (photo replaced, rejected or
 * removed; card moved or deleted), a card moved to a Base, and a photo that may
 * give numbers reaching one. A failed measurement books nothing itself: the
 * follow-up replaces it.
 * `matchReferenceActions.backfillStockReferences` trims and fills every Base.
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
/** Rows of one Base that keep border numbers. */
export const MAX_BASE_BORDER_SAMPLE = 5;
/** Measured rows of one Base read at once: more only before the repair has trimmed it. */
const BASE_MEASURED_ROWS = 1000;
/** A Base's rows of one rank looked through for one to sample. */
const BASE_CANDIDATE_ROWS = 500;
/** Usable candidates looked at, for the ones that carry their numbers. */
const BASE_CANDIDATE_PHOTOS = 25;
/** Border measurements queued in an hour for one person's stock photos: 60 new Bases' samples. */
export const MAX_BORDER_MEASUREMENTS_PER_HOUR = 300;
/** How long a queued measurement counts as coming. */
export const BORDER_IN_FLIGHT_MS = HOUR;
/** A Base waits this long for each number it already has before its next turn. */
export const BORDER_TURN_MS = 30_000;
/** Photos one pool job measures at most. */
export const BORDERS_PER_JOB = 20;
/** Checklists one step of a walk over the Bases passes at most. */
const CHECKLISTS_PER_STEP = 25;

/** The ranks that may be sampled, highest first. */
const SAMPLE_RANKS = Object.values(STOCK_REFERENCE_RANK)
  .filter((rank) => rank > STOCK_REFERENCE_RANK.unsure)
  .sort((a, b) => b - a);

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
  borderQueuedAt: number | undefined;
  borderNextTurnAt: number | undefined;
  borderFollowUp: boolean | undefined;
};

/** What one card's rows should become. */
export type StockReferencePlan = {
  insert?: Fields;
  patch?: { id: Id<"stockReferences">; fields: Fields };
  remove: Array<Id<"stockReferences">>;
  /** The Base checklists whose sample this may leave short, or may now fill. */
  topUp: Array<Id<"selectorOptions">>;
};

/** Whether a row holds a place in a sample: measured, or about to be. */
const sampled = (row: Pick<StockReferenceRow, "border" | "borderQueuedAt">) =>
  row.border !== undefined || row.borderQueuedAt !== undefined;

async function basesAmong(ctx: Pick<QueryCtx, "db">, checklistIds: Set<Id<"selectorOptions">>) {
  const out: Array<Id<"selectorOptions">> = [];
  for (const id of checklistIds) if (await isBaseChecklist(ctx, id)) out.push(id);
  return out;
}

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
  if (!card || !front) {
    const left = new Set(rows.filter(sampled).map((r) => r.checklistId));
    return { remove: rows.map((r) => r._id), topUp: await basesAmong(ctx, left) };
  }

  const existing = rows[0] ?? null;
  const samePhoto = existing?.photoId === front._id;
  const moved = existing !== null && existing.checklistId !== card.selectorOptionId;
  // A new photo or checklist starts with no numbers: `topUpBaseSample` chooses.
  const kept = samePhoto && !moved && givesBorder(front) ? existing : null;
  const fields: Fields = {
    checklistId: card.selectorOptionId,
    cardId,
    photoId: front._id,
    rank: stockReferenceRank(front),
    border: kept?.border,
    borderQueuedAt: kept?.borderQueuedAt,
    borderNextTurnAt: kept?.borderNextTurnAt,
    borderFollowUp: kept?.borderFollowUp,
  };
  const nowSure = existing?.rank === STOCK_REFERENCE_RANK.unsure && fields.rank !== STOCK_REFERENCE_RANK.unsure;

  const touched = new Set(rows.slice(1).filter(sampled).map((r) => r.checklistId));
  if (existing && sampled(existing) && !sampled(fields)) touched.add(existing.checklistId);
  if (moved || (givesBorder(front) && (!existing || !samePhoto || nowSure))) touched.add(fields.checklistId);
  const topUp = await basesAmong(ctx, touched);

  const remove = rows.slice(1).map((r) => r._id);
  if (!existing) return { insert: fields, remove, topUp };
  const changed =
    moved ||
    !samePhoto ||
    existing.rank !== fields.rank ||
    existing.borderQueuedAt !== fields.borderQueuedAt ||
    JSON.stringify(existing.border) !== JSON.stringify(fields.border);
  return { ...(changed ? { patch: { id: existing._id, fields } } : {}), remove, topUp };
}

export async function applyStockPlan(ctx: MutationCtx, plan: StockReferencePlan): Promise<void> {
  for (const id of plan.remove) await ctx.db.delete(id);
  if (plan.insert) {
    const { border, borderQueuedAt, borderNextTurnAt, borderFollowUp, ...rest } = plan.insert;
    await ctx.db.insert("stockReferences", rest);
  }
  // An `undefined` field clears the numbers and marks of a photo that is gone.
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
  for (const checklistId of plan.topUp) {
    await ctx.scheduler.runAfter(0, internal.stockReferences.topUpBaseSample, { checklistId });
  }
}

// ───────────────────────────────────────────────────────────────────────────
// A Base's sample
// ───────────────────────────────────────────────────────────────────────────

/** FNV-1a: a fixed spread of ids (a sample's cards, refused Bases' wake times). */
function spreadOf(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return hash >>> 0;
}

/** Which rows a Base samples first: highest rank, then the spread. */
export function sampleChoiceOrder(
  a: Pick<StockReferenceRow, "rank" | "cardId">,
  b: Pick<StockReferenceRow, "rank" | "cardId">,
): number {
  return b.rank - a.rank || spreadOf(a.cardId) - spreadOf(b.cardId);
}

/** A checklist's measured rows, in choice order. */
async function measuredRows(ctx: Pick<QueryCtx, "db">, checklistId: Id<"selectorOptions">) {
  const rows = await ctx.db
    .query("stockReferences")
    .withIndex("by_checklist_and_border", (q) => q.eq("checklistId", checklistId).gt("border", undefined))
    .take(BASE_MEASURED_ROWS);
  return rows.sort(sampleChoiceOrder);
}

/** The first `MAX_BASE_BORDER_SAMPLE` of `measured` that are usable and of no excluded card. */
async function usableSample(
  ctx: Pick<QueryCtx, "db">,
  measured: StockReferenceRow[],
  excluded: ReadonlySet<Id<"cardChecklist">>,
): Promise<StockReferenceRow[]> {
  const out: StockReferenceRow[] = [];
  for (const row of measured) {
    if (out.length >= MAX_BASE_BORDER_SAMPLE) break;
    if (excluded.has(row.cardId)) continue;
    const photo = await liveStockFrontOf(ctx, row);
    if (photo && givesBorder(photo)) out.push(row);
  }
  return out;
}

/** The rows whose numbers the version check compares against. */
export async function baseSample(
  ctx: Pick<QueryCtx, "db">,
  checklistId: Id<"selectorOptions">,
  excluded: ReadonlySet<Id<"cardChecklist">> = new Set(),
): Promise<StockReferenceRow[]> {
  return await usableSample(ctx, await measuredRows(ctx, checklistId), excluded);
}

type Candidate = { row: StockReferenceRow; photo: CatalogPhotoRow };

/**
 * A Base's unmeasured rows that may be sampled, in choice order, the never
 * queued ones first.
 */
async function sampleCandidates(
  ctx: Pick<QueryCtx, "db">,
  checklistId: Id<"selectorOptions">,
  wanted: (row: StockReferenceRow) => boolean = () => true,
): Promise<Candidate[]> {
  // A read per rank: one full of photos that give no border hides none below it.
  const rows: StockReferenceRow[] = [];
  for (const rank of SAMPLE_RANKS) {
    const ranked = await ctx.db
      .query("stockReferences")
      .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId).eq("rank", rank))
      .order("desc")
      .take(BASE_CANDIDATE_ROWS);
    rows.push(...ranked);
  }
  const tried = (row: StockReferenceRow) => Number(row.borderQueuedAt !== undefined);
  const waiting = rows
    .filter((row) => row.border === undefined && wanted(row))
    .sort((a, b) => tried(a) - tried(b) || sampleChoiceOrder(a, b));
  const out: Candidate[] = [];
  for (const row of waiting) {
    if (out.length >= BASE_CANDIDATE_PHOTOS) break;
    const photo = await liveStockFrontOf(ctx, row);
    if (photo && givesBorder(photo)) out.push({ row, photo });
  }
  return out;
}

/** The numbers candidates already carry, for the places a sample has left. */
function freeNumbers(candidates: Candidate[], room: number) {
  return candidates
    .flatMap(({ row, photo }) => (photo.scanBorder ? [{ id: row._id, border: photo.scanBorder }] : []))
    .slice(0, Math.max(0, room));
}

async function takeNumbers(ctx: MutationCtx, numbers: Array<{ id: Id<"stockReferences">; border: number[] }>) {
  for (const { id, border } of numbers) await ctx.db.patch(id, { border, borderQueuedAt: undefined });
}

/** A Base's turns still to come: at most one of each kind. */
async function bookedTurns(ctx: Pick<QueryCtx, "db">, checklistId: Id<"selectorOptions">, now: number) {
  return await ctx.db
    .query("stockReferences")
    .withIndex("by_checklist_and_next_turn", (q) => q.eq("checklistId", checklistId).gt("borderNextTurnAt", now))
    .take(MAX_BASE_BORDER_SAMPLE);
}

/**
 * For a Base at five: when any of them is only in flight, one turn once the
 * newest mark stops counting, so a failed one is replaced. None when one is
 * already booked or no untried photo is left. `unused` is the turn's candidates
 * it did not take, when it has read them: never queued ones sort first, so any
 * there are among them.
 */
async function bookFollowUp(
  ctx: MutationCtx,
  checklistId: Id<"selectorOptions">,
  now: number,
  unused?: Candidate[],
): Promise<null> {
  if ((await bookedTurns(ctx, checklistId, now)).some((row) => row.borderFollowUp)) return null;
  const newest = await ctx.db
    .query("stockReferences")
    .withIndex("by_checklist_and_queued", (q) =>
      q.eq("checklistId", checklistId).gt("borderQueuedAt", now - BORDER_IN_FLIGHT_MS),
    )
    .order("desc")
    .first();
  if (newest?.borderQueuedAt === undefined) return null;
  const left = unused ?? (await sampleCandidates(ctx, checklistId));
  if (!left.some(({ row }) => row.borderQueuedAt === undefined)) return null;
  const at = newest.borderQueuedAt + BORDER_IN_FLIGHT_MS + 1;
  await ctx.db.patch(newest._id, { borderNextTurnAt: at, borderFollowUp: true });
  await ctx.scheduler.runAfter(at - now, internal.stockReferences.topUpBaseSample, { checklistId, booked: true });
  return null;
}

/** One turn of filling a Base's sample (the header). */
export const topUpBaseSample = internalMutation({
  args: {
    checklistId: v.id("selectorOptions"),
    /** A turn after a queued measurement: only photos never queued, so turns come to an end. */
    booked: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { checklistId } = args;
    const now = Date.now();
    // A turn already booked does the rest; a follow-up only checks on measurements.
    const holds = (await bookedTurns(ctx, checklistId, now)).some((row) => !row.borderFollowUp);
    if (holds || !(await isBaseChecklist(ctx, checklistId))) return null;
    let have = (await baseSample(ctx, checklistId)).length;
    if (have >= MAX_BASE_BORDER_SAMPLE) return null;
    const since = now - BORDER_IN_FLIGHT_MS;
    const coming = await ctx.db
      .query("stockReferences")
      .withIndex("by_checklist_and_queued", (q) => q.eq("checklistId", checklistId).gt("borderQueuedAt", since))
      .take(MAX_BASE_BORDER_SAMPLE);
    have += coming.length;
    if (have >= MAX_BASE_BORDER_SAMPLE) return await bookFollowUp(ctx, checklistId, now);

    const candidates = await sampleCandidates(ctx, checklistId, (row) =>
      row.borderQueuedAt === undefined ? true : !args.booked && row.borderQueuedAt <= since,
    );
    // Numbers NB already has cost nothing, so they go first.
    const free = freeNumbers(candidates, MAX_BASE_BORDER_SAMPLE - have);
    await takeNumbers(ctx, free);
    have += free.length;
    const taken = new Set(free.map((f) => f.id));
    const unused = () => candidates.filter(({ row }) => !taken.has(row._id));
    if (have >= MAX_BASE_BORDER_SAMPLE) return await bookFollowUp(ctx, checklistId, now, unused());

    const spent = new Set<string>();
    let chosen: StockReferenceRow | undefined;
    let refused: { row: StockReferenceRow; retryAfter: number } | undefined;
    for (const { row, photo } of candidates) {
      if (photo.scanBorder || spent.has(photo.addedBy)) continue;
      const { ok, retryAfter } = await limiter.limit(ctx, BORDER_LIMIT, {
        key: photo.addedBy,
        config: { kind: "fixed window", period: HOUR, rate: MAX_BORDER_MEASUREMENTS_PER_HOUR },
      });
      if (ok) {
        chosen = row;
        break;
      }
      spent.add(photo.addedBy);
      const wait = retryAfter ?? HOUR;
      if (!refused || wait < refused.retryAfter) refused = { row, retryAfter: wait };
    }
    if (chosen) {
      have++;
      taken.add(chosen._id);
      await ctx.db.patch(chosen._id, { borderQueuedAt: now });
      await intakeCheckPool.enqueueAction(ctx, internal.matchReferenceActions.computeStockReferenceBorders, {
        cardIds: [chosen.cardId],
      });
    }
    if (have >= MAX_BASE_BORDER_SAMPLE) return await bookFollowUp(ctx, checklistId, now, unused());
    const holder = chosen ?? refused?.row;
    if (!holder) return null;
    const wait = chosen ? 0 : (refused?.retryAfter ?? 0) + (spreadOf(checklistId) % BORDER_TURN_MS);
    const delay = wait + BORDER_TURN_MS * have;
    await ctx.db.patch(holder._id, { borderNextTurnAt: now + delay, borderFollowUp: undefined });
    await ctx.scheduler.runAfter(delay, internal.stockReferences.topUpBaseSample, {
      checklistId,
      booked: chosen !== undefined || args.booked === true,
    });
    return null;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// The repair's view of the samples (`matchReferences`)
// ───────────────────────────────────────────────────────────────────────────

/** The next Base with rows after `cursor`, walking the table's checklists. */
export async function nextSampledBase(
  ctx: Pick<QueryCtx, "db">,
  cursor: string | null,
): Promise<{ baseId: Id<"selectorOptions"> | null; scanned: number; cursor: string | null; isDone: boolean }> {
  let after = cursor === null ? null : ctx.db.normalizeId("selectorOptions", cursor);
  for (let scanned = 0; scanned < CHECKLISTS_PER_STEP; scanned++) {
    const from = after;
    const row = await ctx.db
      .query("stockReferences")
      .withIndex("by_checklist", (q) => (from === null ? q : q.gt("checklistId", from)))
      .first();
    if (!row) return { baseId: null, scanned, cursor: null, isDone: true };
    after = row.checklistId;
    if (await isBaseChecklist(ctx, after)) return { baseId: after, scanned: scanned + 1, cursor: after, isDone: false };
  }
  return { baseId: null, scanned: CHECKLISTS_PER_STEP, cursor: after, isDone: false };
}

export type BaseSamplePlan = {
  /** More rows than the sample holds have numbers. */
  over: boolean;
  /** Measured rows outside the sample. */
  trim: Array<Id<"stockReferences">>;
  free: Array<{ id: Id<"stockReferences">; border: number[] }>;
  measure: Array<{ id: Id<"stockReferences">; cardId: Id<"cardChecklist"> }>;
  /** More measured rows than one read holds: plan this Base again once applied. */
  more: boolean;
};

/** What the repair would do to one Base: trim it to the sample, or fill it. Reads only. */
export async function planBaseSample(
  ctx: Pick<QueryCtx, "db">,
  checklistId: Id<"selectorOptions">,
): Promise<BaseSamplePlan> {
  const measured = await measuredRows(ctx, checklistId);
  const keep = await usableSample(ctx, measured, new Set());
  const kept = new Set(keep.map((r) => r._id));
  const room = MAX_BASE_BORDER_SAMPLE - keep.length;
  const candidates = room > 0 ? await sampleCandidates(ctx, checklistId) : [];
  const free = freeNumbers(candidates, room);
  return {
    over: measured.length > MAX_BASE_BORDER_SAMPLE,
    trim: measured.filter((r) => !kept.has(r._id)).map((r) => r._id),
    free,
    measure: candidates
      .filter((c) => !c.photo.scanBorder)
      .slice(0, Math.max(0, room - free.length))
      .map(({ row }) => ({ id: row._id, cardId: row.cardId })),
    more: measured.length === BASE_MEASURED_ROWS,
  };
}

/** Write the plan's numbers; the caller measures `plan.measure`, marked here as coming. */
export async function applyBaseSamplePlan(ctx: MutationCtx, plan: BaseSamplePlan): Promise<void> {
  for (const id of plan.trim) await ctx.db.patch(id, { border: undefined });
  await takeNumbers(ctx, plan.free);
  for (const { id } of plan.measure) await ctx.db.patch(id, { borderQueuedAt: Date.now() });
}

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
    if ((await baseSample(ctx, row.checklistId)).length >= MAX_BASE_BORDER_SAMPLE) return null;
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
    const sample = await baseSample(ctx, row.checklistId);
    if (sample.length >= MAX_BASE_BORDER_SAMPLE && !sample.some((r) => r._id === row._id)) return false;
    await ctx.db.patch(row._id, { border: args.border, borderQueuedAt: undefined });
    return true;
  },
});
