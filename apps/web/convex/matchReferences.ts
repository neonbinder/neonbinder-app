/**
 * NEO-939 / NEO-976 — the references the version check compares a scan against:
 * the admins' view of one checklist's, the switch that stops NB using them, and
 * the operator's walks.
 *
 * The references are stock photos (`stockReferences`, written by
 * `stockReferences.ts`). `matchReferences` (private scans) is no longer written:
 * it is read only while `MATCH_REFERENCES_LEGACY` is "true", and emptied by the
 * armed drain (`matchReferenceActions.drainMatchReferences`). This module is the
 * only writer of `matchReferenceStops` (the test and global resets aside).
 *
 * Signed-in admins read here; no collector's id ever leaves the server.
 */

import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type QueryCtx,
} from "./_generated/server";
import { requireAdmin } from "./auth";
import {
  CatalogReader,
  catalogCardValidator,
  setRefValidator,
  variantRefValidator,
} from "./lib/catalogView";
import { catalogPhotoUrlsOf } from "./lib/catalogPhotoRows";
import { STOCK_REFERENCE_RANK } from "./schema";
import { sharesPhotos } from "./stockPhotoConsent";
import { applyStockPlan, liveStockFrontOf, planStockReference } from "./stockReferences";

type Row = Doc<"matchReferences">;
type PhotoRow = Doc<"collectionCopyPhotos">;

// ───────────────────────────────────────────────────────────────────────────
// The old table (private scans)
// ───────────────────────────────────────────────────────────────────────────

export const LEGACY_REFERENCES_ENV = "MATCH_REFERENCES_LEGACY";

/** Whether the version check still reads the old private references. Absent: no. */
export function referencesFromPrivateScans(): boolean {
  const value = process.env[LEGACY_REFERENCES_ENV]?.trim();
  if (value && value !== "true" && value !== "false") {
    console.warn(
      JSON.stringify({ msg: "intake_setting_invalid", variable: LEGACY_REFERENCES_ENV, configured: value, using: false }),
    );
  }
  return value === "true";
}

/**
 * The photo an old row may be used with, or null: the copy exists, still holds
 * that card on that checklist, the photo is its live front, and its owner
 * shares their photos (NEO-976).
 */
export async function liveFrontOf(ctx: Pick<QueryCtx, "db">, row: Row): Promise<PhotoRow | null> {
  const copy = await ctx.db.get(row.copyId);
  if (!copy || copy.cardId !== row.cardId || copy.variantId !== row.checklistId) return null;
  const card = await ctx.db.get(row.cardId);
  if (!card || card.selectorOptionId !== row.checklistId) return null;
  const photo = await ctx.db.get(row.photoId);
  if (!photo || photo.status !== "live" || photo.side !== "front" || photo.copyId !== row.copyId) return null;
  return (await sharesPhotos(ctx, row.ownerId)) ? photo : null;
}

async function stopOf(ctx: Pick<QueryCtx, "db">, checklistId: Id<"selectorOptions">) {
  return await ctx.db
    .query("matchReferenceStops")
    .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId))
    .first();
}

/** Whether an admin has stopped NB using this checklist's references. */
export async function referencesStopped(
  ctx: Pick<QueryCtx, "db">,
  checklistId: Id<"selectorOptions">,
): Promise<boolean> {
  return (await stopOf(ctx, checklistId)) !== null;
}

// ───────────────────────────────────────────────────────────────────────────
// Admin: one checklist's reference scans
// ───────────────────────────────────────────────────────────────────────────

/** Rows one page of the admin list reads at most. */
export const MAX_REFERENCE_PAGE = 50;
/** Rows the admin counts read at most. */
export const MAX_REFERENCE_COUNT = 500;
/** Rows of one checklist's stops cleared at once. */
const STOPS_PER_RESUME = 5;

const referenceValidator = v.object({
  referenceId: v.id("stockReferences"),
  photoId: v.id("catalogCardPhotos"),
  card: catalogCardValidator,
  /** An admin has approved or added the photo. */
  reviewed: v.boolean(),
  hasBorder: v.boolean(),
  referencedAt: v.number(),
  imageUrl: v.string(),
  thumbUrl: v.string(),
});

/**
 * Admin: a checklist's reference photos (stock photos) in the order the check
 * tries them (`STOCK_REFERENCE_RANK`, then newest), each with its card and its read URLs. Nothing about who
 * added it. A row a reader would refuse is left out, so a page can run short.
 * A bad id is an empty, finished page.
 */
export const listChecklistReferences = query({
  args: { checklistId: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(referenceValidator),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const checklistId = ctx.db.normalizeId("selectorOptions", args.checklistId);
    if (!checklistId) return { page: [], isDone: true, continueCursor: "" };
    const result = await ctx.db
      .query("stockReferences")
      .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId))
      .order("desc")
      .paginate({
        ...args.paginationOpts,
        numItems: Math.max(1, Math.min(args.paginationOpts.numItems, MAX_REFERENCE_PAGE)),
      });
    const reader = new CatalogReader(ctx);
    const page: Array<Infer<typeof referenceValidator>> = [];
    for (const row of result.page) {
      const photo = await liveStockFrontOf(ctx, row);
      const card = photo ? await ctx.db.get(row.cardId) : null;
      if (!photo || !card) continue;
      page.push({
        referenceId: row._id,
        photoId: photo._id,
        card: await reader.card(card),
        reviewed: !photo.needsReview,
        hasBorder: row.border !== undefined,
        referencedAt: row._creationTime,
        ...catalogPhotoUrlsOf(photo),
      });
    }
    return { ...result, page };
  },
});

/**
 * Admin: a checklist's counts and whether it is stopped. `truncated` when there
 * are more than `MAX_REFERENCE_COUNT`. Null for a bad or gone id.
 */
export const checklistReferenceSummary = query({
  args: { checklistId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      checklistId: v.id("selectorOptions"),
      set: v.union(setRefValidator, v.null()),
      variant: v.union(variantRefValidator, v.null()),
      total: v.number(),
      truncated: v.boolean(),
      reviewed: v.number(),
      unreviewed: v.number(),
      stoppedAt: v.union(v.number(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const checklistId = ctx.db.normalizeId("selectorOptions", args.checklistId);
    if (!checklistId || !(await ctx.db.get(checklistId))) return null;
    const rows = await ctx.db
      .query("stockReferences")
      .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId))
      .take(MAX_REFERENCE_COUNT + 1);
    const counted = rows.slice(0, MAX_REFERENCE_COUNT);
    const reviewed = counted.filter((r) => r.rank === STOCK_REFERENCE_RANK.reviewed).length;
    const reader = new CatalogReader(ctx);
    return {
      checklistId,
      set: await reader.setRef(checklistId),
      variant: await reader.variantRef(checklistId),
      total: counted.length,
      truncated: rows.length > MAX_REFERENCE_COUNT,
      reviewed,
      unreviewed: counted.length - reviewed,
      stoppedAt: (await stopOf(ctx, checklistId))?.stoppedAt ?? null,
    };
  },
});

/** Admin: stop NB using a checklist's reference scans. Stopping twice keeps the first. */
export const stopChecklistReferences = mutation({
  args: { checklistId: v.id("selectorOptions") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const adminId = await requireAdmin(ctx);
    if (!(await ctx.db.get(args.checklistId))) {
      throw new ConvexError("That checklist isn't in the catalog any more.");
    }
    if (await stopOf(ctx, args.checklistId)) return null;
    await ctx.db.insert("matchReferenceStops", {
      checklistId: args.checklistId,
      stoppedBy: adminId,
      stoppedAt: Date.now(),
    });
    return null;
  },
});

/** Admin: use a checklist's reference scans again. */
export const resumeChecklistReferences = mutation({
  args: { checklistId: v.id("selectorOptions") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const adminId = await requireAdmin(ctx);
    const stops = await ctx.db
      .query("matchReferenceStops")
      .withIndex("by_checklist", (q) => q.eq("checklistId", args.checklistId))
      .take(STOPS_PER_RESUME);
    for (const stop of stops) await ctx.db.delete(stop._id);
    // A stop is a row; a resume deletes it, so this line is what remains.
    if (stops.length > 0) {
      console.log(
        JSON.stringify({
          msg: "match_references",
          action: "resume",
          checklistId: args.checklistId,
          resumedBy: adminId,
        }),
      );
    }
    return null;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// Operator walks (the loops of the armed ones are in `matchReferenceActions`)
// ───────────────────────────────────────────────────────────────────────────

export const BACKFILL_CONFIRM_TOKEN = "BACKFILL";
export const BACKFILL_ENV_FLAG = "ALLOW_MATCH_REFERENCE_BACKFILL";
export const DRAIN_CONFIRM_TOKEN = "DRAIN";
export const DRAIN_ENV_FLAG = "ALLOW_MATCH_REFERENCE_DRAIN";

/** Whether an operator has set an arming flag on this deployment. */
export function armedBy(flag: string): boolean {
  const value = process.env[flag];
  return value === "1" || value === "true";
}

/** Rows per page of a walk. */
const ROWS_PER_PAGE = 100;
const MAX_ROWS_PER_PAGE = 500;
/** A checklist's stock references looked through for one that is usable. */
const ROWS_PER_CHECKLIST = 25;

function clampPage(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) return ROWS_PER_PAGE;
  return Math.max(1, Math.min(Math.floor(requested), MAX_ROWS_PER_PAGE));
}

const liveStockPhotos = (ctx: QueryCtx) =>
  ctx.db.query("catalogCardPhotos").withIndex("by_status_and_since", (q) => q.eq("status", "live"));

export const backfillPhaseValidator = v.union(v.literal("photos"), v.literal("references"));

export const backfillCountsFields = {
  scanned: v.number(),
  inserted: v.number(),
  updated: v.number(),
  removed: v.number(),
  bordersNeeded: v.number(),
};

const backfillPageValidator = v.object({
  ...backfillCountsFields,
  borderCardIds: v.array(v.id("cardChecklist")),
  isDone: v.boolean(),
  continueCursor: v.string(),
});
export type BackfillPage = Infer<typeof backfillPageValidator>;

/**
 * One page of the repair: every live front stock photo, then every reference.
 * `apply: false` computes the same plan and writes nothing. Border numbers are
 * the caller's to compute, one at a time.
 */
export const backfillStockReferencesPage = internalMutation({
  args: {
    phase: backfillPhaseValidator,
    cursor: v.union(v.string(), v.null()),
    apply: v.boolean(),
    pageSize: v.optional(v.number()),
  },
  returns: backfillPageValidator,
  handler: async (ctx, args) => {
    if (args.apply && !armedBy(BACKFILL_ENV_FLAG)) {
      throw new ConvexError("Refused: the reference backfill is not armed.");
    }
    const opts = { cursor: args.cursor, numItems: clampPage(args.pageSize) };
    let cardIds: Array<Id<"cardChecklist">>;
    let scanned: number;
    let isDone: boolean;
    let continueCursor: string;
    if (args.phase === "photos") {
      const page = await liveStockPhotos(ctx).paginate(opts);
      cardIds = page.page.filter((p) => p.side === "front").map((p) => p.cardId);
      scanned = page.page.length;
      ({ isDone, continueCursor } = page);
    } else {
      // Only the rows a reader refuses: the photos walk has seen the rest.
      const page = await ctx.db.query("stockReferences").paginate(opts);
      cardIds = [];
      for (const row of page.page) if (!(await liveStockFrontOf(ctx, row))) cardIds.push(row.cardId);
      scanned = page.page.length;
      ({ isDone, continueCursor } = page);
    }
    const out: BackfillPage = {
      scanned,
      inserted: 0,
      updated: 0,
      removed: 0,
      bordersNeeded: 0,
      borderCardIds: [],
      isDone,
      continueCursor,
    };
    for (const cardId of cardIds) {
      const plan = await planStockReference(ctx, cardId);
      if (plan.insert) out.inserted++;
      if (plan.patch) out.updated++;
      out.removed += plan.remove.length;
      if (plan.needsBorder) {
        out.bordersNeeded++;
        out.borderCardIds.push(cardId);
      }
      if (args.apply) await applyStockPlan(ctx, plan);
    }
    return out;
  },
});

/**
 * One page of the drain of the old private rows. Armed, it deletes from the
 * front of the table; a dry run only counts, page by page. Never deletes while
 * the check still reads them.
 */
export const drainMatchReferencesPage = internalMutation({
  args: {
    apply: v.boolean(),
    cursor: v.union(v.string(), v.null()),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({ found: v.number(), isDone: v.boolean(), continueCursor: v.string() }),
  handler: async (ctx, args) => {
    const numItems = clampPage(args.pageSize);
    if (!args.apply) {
      const page = await ctx.db.query("matchReferences").paginate({ cursor: args.cursor, numItems });
      return { found: page.page.length, isDone: page.isDone, continueCursor: page.continueCursor };
    }
    if (!armedBy(DRAIN_ENV_FLAG)) throw new ConvexError("Refused: the reference drain is not armed.");
    if (referencesFromPrivateScans()) {
      throw new ConvexError(`Refused: ${LEGACY_REFERENCES_ENV} is on, so the check still reads these rows.`);
    }
    const rows = await ctx.db.query("matchReferences").take(numItems);
    for (const row of rows) await ctx.db.delete(row._id);
    return { found: rows.length, isDone: rows.length < numItems, continueCursor: "" };
  },
});

// ───────────────────────────────────────────────────────────────────────────
// The verify walk (read-only)
// ───────────────────────────────────────────────────────────────────────────

/** Ids kept per fault kind, to look one up by hand. */
const SAMPLE_LIMIT = 20;
/** A call stops after the first page past this; re-run with `resume`. */
const VERIFY_BUDGET_MS = 150_000;

const faultKindValidator = v.union(
  v.literal("missingReference"),
  v.literal("staleReference"),
  v.literal("deadReference"),
  v.literal("missingBorder"),
  v.literal("checklistWithoutStock"),
  v.literal("checklistWeakerStock"),
);
type FaultKind = Infer<typeof faultKindValidator>;

const verifyCountsValidator = v.object({
  /** A live front stock photo with no reference. */
  missingReference: v.number(),
  /** A reference that disagrees with its card or photo. */
  staleReference: v.number(),
  /** A reference whose photo is not the card's live front. */
  deadReference: v.number(),
  /** A Base front that may give border numbers and has none. */
  missingBorder: v.number(),
  /** A checklist with a usable old reference and no usable stock one. */
  checklistWithoutStock: v.number(),
  /** A checklist whose best usable stock photo ranks below its best usable old reference. */
  checklistWeakerStock: v.number(),
});

const verifyStateValidator = v.object({
  phase: v.union(v.literal("photos"), v.literal("references"), v.literal("legacy")),
  cursor: v.union(v.string(), v.null()),
  photosScanned: v.number(),
  referencesScanned: v.number(),
  legacyScanned: v.number(),
  /** The last old-table checklist judged, so its later rows are skipped. */
  judged: v.union(v.id("selectorOptions"), v.null()),
  counts: verifyCountsValidator,
  /** A card id, or a checklist id for `checklistWithoutStock` and `checklistWeakerStock`. */
  samples: v.array(v.object({ kind: faultKindValidator, id: v.string() })),
});
type VerifyState = Infer<typeof verifyStateValidator>;

function fault(state: VerifyState, kind: FaultKind, id: string): void {
  state.counts[kind]++;
  if (state.samples.filter((s) => s.kind === kind).length < SAMPLE_LIMIT) state.samples.push({ kind, id });
}

/** The rank of the best stock reference of the checklist the check could use; null with none. */
async function bestStockRank(ctx: QueryCtx, checklistId: Id<"selectorOptions">): Promise<number | null> {
  const rows = await ctx.db
    .query("stockReferences")
    .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId))
    .order("desc")
    .take(ROWS_PER_CHECKLIST);
  for (const row of rows) if (await liveStockFrontOf(ctx, row)) return row.rank;
  return null;
}

export const verifyStockReferencesPage = internalQuery({
  args: {
    state: verifyStateValidator,
    pageSize: v.optional(v.number()),
    excludeCopyIds: v.array(v.id("collectionCopies")),
  },
  returns: v.object({ state: verifyStateValidator, isDone: v.boolean() }),
  handler: async (ctx, args) => {
    const state: VerifyState = structuredClone(args.state);
    const opts = { cursor: state.cursor, numItems: clampPage(args.pageSize) };
    if (state.phase === "photos") {
      const page = await liveStockPhotos(ctx).paginate(opts);
      for (const photo of page.page) {
        if (photo.side !== "front") continue;
        const plan = await planStockReference(ctx, photo.cardId);
        if (plan.insert) fault(state, "missingReference", photo.cardId);
        else if (plan.patch) fault(state, "staleReference", photo.cardId);
        if (plan.needsBorder) fault(state, "missingBorder", photo.cardId);
      }
      state.photosScanned += page.page.length;
      state.cursor = page.isDone ? null : page.continueCursor;
      if (page.isDone) state.phase = "references";
      return { state, isDone: false };
    }
    if (state.phase === "references") {
      const page = await ctx.db.query("stockReferences").paginate(opts);
      for (const row of page.page) {
        if (!(await liveStockFrontOf(ctx, row))) fault(state, "deadReference", row.cardId);
      }
      state.referencesScanned += page.page.length;
      state.cursor = page.isDone ? null : page.continueCursor;
      if (page.isDone) state.phase = "legacy";
      return { state, isDone: false };
    }
    const excluded = new Set(args.excludeCopyIds);
    // In checklist order, so one checklist's rows come together, highest tier
    // first: the first usable one is its best (tiers and ranks share a scale).
    const page = await ctx.db.query("matchReferences").withIndex("by_checklist").order("desc").paginate(opts);
    for (const row of page.page) {
      if (row.checklistId === state.judged || excluded.has(row.copyId)) continue;
      if (!(await liveFrontOf(ctx, row))) continue;
      state.judged = row.checklistId;
      // A stopped checklist's old reference is not usable either.
      if (await referencesStopped(ctx, row.checklistId)) continue;
      const rank = await bestStockRank(ctx, row.checklistId);
      if (rank === null) fault(state, "checklistWithoutStock", row.checklistId);
      else if (rank < row.tier) fault(state, "checklistWeakerStock", row.checklistId);
    }
    state.legacyScanned += page.page.length;
    state.cursor = page.continueCursor;
    return { state, isDone: page.isDone };
  },
});

/**
 * Read-only: what the stock references lack or hold wrongly, and the checklists
 * that would lose their examples at the switch, or get a less sure one. `excludeCopyIds` are old
 * references that don't count. Re-run with `resume` until `complete`.
 */
export const verifyStockReferences = internalAction({
  args: {
    resume: v.optional(verifyStateValidator),
    pageSize: v.optional(v.number()),
    excludeCopyIds: v.optional(v.array(v.id("collectionCopies"))),
  },
  returns: v.object({ complete: v.boolean(), state: verifyStateValidator }),
  handler: async (ctx, args): Promise<{ complete: boolean; state: VerifyState }> => {
    let state: VerifyState = args.resume ?? {
      phase: "photos",
      cursor: null,
      photosScanned: 0,
      referencesScanned: 0,
      legacyScanned: 0,
      judged: null,
      counts: {
        missingReference: 0,
        staleReference: 0,
        deadReference: 0,
        missingBorder: 0,
        checklistWithoutStock: 0,
        checklistWeakerStock: 0,
      },
      samples: [],
    };
    const startedAt = Date.now();
    let complete = false;
    while (!complete) {
      const page: { state: VerifyState; isDone: boolean } = await ctx.runQuery(
        internal.matchReferences.verifyStockReferencesPage,
        {
          state,
          excludeCopyIds: args.excludeCopyIds ?? [],
          ...(args.pageSize === undefined ? {} : { pageSize: args.pageSize }),
        },
      );
      state = page.state;
      complete = page.isDone;
      if (Date.now() - startedAt >= VERIFY_BUDGET_MS) break;
    }
    console.log(JSON.stringify({ msg: "verify_stock_references", complete, ...state.counts }));
    return { complete, state };
  },
});
