/**
 * NEO-939 — scans that show what a version looks like (`matchReferences`), and
 * the checklists an admin has stopped NB using them from
 * (`matchReferenceStops`). This module is the ONLY writer of both (the test and
 * global resets aside).
 *
 * A reference is a private pointer to the live front photo of a collector's
 * copy. One row per copy, kept in step with that copy:
 *
 *  - its front photo added, replaced, swapped, edited, undone or reattached
 *    (`copyPhotos.ts`): `syncMatchReference`; dropped or detached:
 *    `endMatchReference`;
 *  - its version changed (`copyVersion.changeVersion`): `syncMatchReference`
 *    at the collector tier;
 *  - its card moved to another row (`setShapeMove`): `followMovedCopies`;
 *  - its line removed, sold away or filed onto a catalog card
 *    (`collection.applyCopyChanges`, which every copy write passes through):
 *    `syncMatchReference`, unless `endMatchReference` has run in that call;
 *  - copies saved before this existed: the armed backfill
 *    (`matchReferenceActions.backfillMatchReferences`).
 *
 * The row is derived: rebuilt from the copy, its photo and (for the tier) the
 * intake pair that saved it. A reader still re-checks it (`liveFrontOf`), so a
 * row left behind is never used.
 *
 * ## The tier
 *
 * How sure NB is that the scan shows its version (`MATCH_REFERENCE_TIER`), from
 * the pair that saved the copy (`intakeMatches.by_saved_copy`). Only the pair's
 * own front scan, or an edit of it, can earn one (`isPairScan`): a hand upload,
 * the pair's other side swapped to the front and a copy with no intake pair get
 * `NOT_OWN_SCAN_TIER`. Then, in this order:
 *
 * | Stored state | Tier |
 * |---|---|
 * | the copy's card is not the pair's card (the version was changed since) | collector |
 * | the pair was picked by the collector (`byUser`) | collector |
 * | no `versionBand`, its check weighed versions (a wide answer kept into one checklist) | keptMatched |
 * | no `versionBand` (a run on one checklist) | singleChecklist |
 * | `versionBand` likelyBase or checkThis | none: never a reference |
 * | matched, `decidedBy` serial or printedName | printed |
 * | matched, anything else | keptMatched |
 *
 * A row keeps its tier only while both the card and the photo are the same. A
 * changed photo is read again from the stored state, so it never keeps what the
 * old one earned. A line removed and put back by Undo is a new line, so its
 * pair is found again from the scan its photo was made from.
 *
 * ## Border numbers
 *
 * A Base reference with none is measured on `intakeCheckPool`, at most
 * `MAX_BORDER_MEASUREMENTS_PER_HOUR` a collector. Over that nothing is queued;
 * the backfill measures what is missing.
 *
 * Signed-in admins read here; `ownerId` never leaves the server.
 */

import { HOUR, RateLimiter } from "@convex-dev/rate-limiter";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { requireAdmin } from "./auth";
import { copyPhotoObjectKey, copyPhotoReadUrl } from "./copyPhotos";
import { intakeCheckPool } from "./intakeCheckPool";
import {
  CatalogReader,
  catalogCardValidator,
  setRefValidator,
  variantRefValidator,
} from "./lib/catalogView";
import { BORDER_VALUE_COUNT } from "./lib/borderDistance";
import { MATCH_REFERENCE_TIER, matchReferenceTierValidator } from "./schema";
import { variantTypeKind } from "./variantRole";

export type MatchReferenceTier = Infer<typeof matchReferenceTierValidator>;

type Row = Doc<"matchReferences">;
type CopyRow = Doc<"collectionCopies">;
type PhotoRow = Doc<"collectionCopyPhotos">;
type MatchRow = Doc<"intakeMatches">;
type CopyId = Id<"collectionCopies">;

/** Rows of one copy read at once: there is one, so more is a fault to clear. */
const ROWS_PER_COPY = 5;
/** Runs of one job, and pairs of one run, read to find a restored copy's pair. */
const RECOVERY_RUNS = 5;
const RECOVERY_PAIRS = 1000;
/** Moved copies followed in the move's own transaction (about three operations each). */
export const MOVED_REFERENCES_INLINE = 100;
/** Moved copies per `followMatchReferenceMoves` run. */
export const MOVED_REFERENCES_PER_PAGE = 200;
/** Border measurements queued for one collector's scans in an hour. */
export const MAX_BORDER_MEASUREMENTS_PER_HOUR = 60;
/** Scans one pool job measures. */
export const BORDERS_PER_JOB = 20;

const limiter = new RateLimiter(components.rateLimiter);
const BORDER_LIMIT = "matchReferenceBordersOwner";

/**
 * The tier of a photo that is not the pair's own scan. It is meant to rank
 * below every stored tier and still serve when nothing better exists, but
 * `schema.MATCH_REFERENCE_TIER` has no such value, so for now it is not a
 * reference at all. A value added here must also be kept out of border
 * measuring and `matchReferenceReads.baseBorders`.
 */
const NOT_OWN_SCAN_TIER: MatchReferenceTier | null = null;

// ───────────────────────────────────────────────────────────────────────────
// Deriving one copy's row
// ───────────────────────────────────────────────────────────────────────────

/** The copy's live front photo, or null. */
async function liveFront(ctx: Pick<QueryCtx, "db">, copy: CopyRow): Promise<PhotoRow | null> {
  const photos = await ctx.db
    .query("collectionCopyPhotos")
    .withIndex("by_copy_and_status", (q) => q.eq("copyId", copy._id).eq("status", "live"))
    .take(2);
  return photos.find((p) => p.side === "front" && p.ownerId === copy.ownerId) ?? null;
}

/** One job's saved pairs, as far as this call has read them. */
type JobPairs = {
  runIds: Array<Id<"intakeRuns">>;
  /** The run being read, the last `_creationTime` read in it and how many. */
  run: number;
  after: number;
  read: number;
  /** The first saved pair seen for each scanned entry. */
  byEntry: Map<number, MatchRow>;
};

/** Keyed on `ctx.db`, which is one per function call: nothing outlives it. */
const jobPairsOfCall = new WeakMap<object, Map<string, JobPairs>>();

/** The saved pair of the owner's job that scanned this entry, read no further than that. */
async function pairOfScan(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
  scan: NonNullable<PhotoRow["scan"]>,
): Promise<MatchRow | null> {
  let jobs = jobPairsOfCall.get(ctx.db);
  if (!jobs) jobPairsOfCall.set(ctx.db, (jobs = new Map()));
  const key = JSON.stringify([ownerId, scan.jobId]);
  let job = jobs.get(key);
  if (!job) {
    const runs = await ctx.db
      .query("intakeRuns")
      .withIndex("by_job", (q) => q.eq("jobId", scan.jobId))
      .take(RECOVERY_RUNS);
    const runIds = runs.filter((run) => run.userId === ownerId).map((run) => run._id);
    jobs.set(key, (job = { runIds, run: 0, after: 0, read: 0, byEntry: new Map() }));
  }
  const known = job.byEntry.get(scan.entryIndex);
  if (known) return known;
  while (job.run < job.runIds.length) {
    const runId = job.runIds[job.run];
    const after = job.after;
    const rows = ctx.db
      .query("intakeMatches")
      .withIndex("by_run", (q) => q.eq("runId", runId).gt("_creationTime", after));
    for await (const pair of rows) {
      job.after = pair._creationTime;
      job.read++;
      if (pair.savedCopyId !== undefined) {
        for (const entry of [pair.frontIndex, pair.backIndex]) {
          if (!job.byEntry.has(entry)) job.byEntry.set(entry, pair);
        }
      }
      const found = job.byEntry.get(scan.entryIndex);
      if (found) return found;
      if (job.read >= RECOVERY_PAIRS) break;
    }
    job.run++;
    job.after = 0;
    job.read = 0;
  }
  return null;
}

/**
 * The intake pair that saved the copy. A line put back by an Undo is a new row
 * the pair does not name, so a scan's photo leads back to it through the job
 * and entry it was made from.
 *
 * NEO-974 — a split save puts one pair's scans on two lines. One scan is one
 * reference: `savedCopyId`'s line holds it, so while that line stands the run
 * home's line (or one Undo put back) is given no pair.
 */
async function intakeOf(
  ctx: Pick<QueryCtx, "db">,
  copy: CopyRow,
  front: PhotoRow,
): Promise<MatchRow | null> {
  const saved = await ctx.db
    .query("intakeMatches")
    .withIndex("by_saved_copy", (q) => q.eq("savedCopyId", copy._id))
    .first();
  if (saved) return saved;
  const pair =
    (await ctx.db
      .query("intakeMatches")
      .withIndex("by_saved_rest_copy", (q) => q.eq("savedRestCopyId", copy._id))
      .first()) ?? (front.scan ? await pairOfScan(ctx, copy.ownerId, front.scan) : null);
  if (pair?.savedRestCopyId && pair.savedCopyId && (await ctx.db.get(pair.savedCopyId))) return null;
  return pair;
}

/** Whether a front photo is the pair's own front scan, or an edit of it (an edit keeps `scan`). */
function isPairScan(pair: Pick<MatchRow, "frontIndex">, front: Pick<PhotoRow, "scan">): boolean {
  return front.scan !== undefined && front.scan.entryIndex === pair.frontIndex;
}

/** The tier table in the header. Null: not a reference. */
export function referenceTier(
  pair: Pick<MatchRow, "cardId" | "byUser" | "versionBand" | "decidedBy" | "frontIndex"> | null,
  cardId: Id<"cardChecklist">,
  front: Pick<PhotoRow, "scan">,
  /** The pair's check weighed versions (`wideCheckDecided`). */
  wideDecided = false,
): MatchReferenceTier | null {
  if (!pair || !isPairScan(pair, front)) return NOT_OWN_SCAN_TIER;
  if (pair.cardId !== cardId || pair.byUser) return MATCH_REFERENCE_TIER.collector;
  if (pair.versionBand === undefined) {
    // Narrowing to one checklist clears a Matched pair's band, not its check.
    return wideDecided ? MATCH_REFERENCE_TIER.keptMatched : MATCH_REFERENCE_TIER.singleChecklist;
  }
  if (pair.versionBand !== "matched") return null;
  return pair.decidedBy === "serial" || pair.decidedBy === "printedName"
    ? MATCH_REFERENCE_TIER.printed
    : MATCH_REFERENCE_TIER.keptMatched;
}

/** Whether a wide check decided the pair's card: only one weighs versions. */
async function wideCheckDecided(ctx: Pick<QueryCtx, "db">, pair: MatchRow | null): Promise<boolean> {
  if (!pair || pair.versionBand !== undefined || pair.byUser) return false;
  const check = await ctx.db
    .query("intakePairChecks")
    .withIndex("by_match", (q) => q.eq("matchId", pair._id))
    .first();
  return check?.versions !== undefined;
}

/**
 * The border numbers the pair's check measured, when the front photo is that
 * very scan: not swapped to the back scan, hand edited or uploaded.
 */
async function checkedBorder(
  ctx: Pick<QueryCtx, "db">,
  pair: MatchRow | null,
  front: PhotoRow,
): Promise<number[] | undefined> {
  if (!pair || front.source !== "intake" || front.scan?.entryIndex !== pair.frontIndex) return undefined;
  const check = await ctx.db
    .query("intakePairChecks")
    .withIndex("by_match", (q) => q.eq("matchId", pair._id))
    .first();
  return check?.border?.length === BORDER_VALUE_COUNT ? check.border : undefined;
}

/** Whether a checklist is a set's Base: its Base-kind variant type (NEO-334). */
async function isBaseChecklist(ctx: Pick<QueryCtx, "db">, checklistId: Id<"selectorOptions">): Promise<boolean> {
  const row = await ctx.db.get(checklistId);
  return row !== null && row.level === "variantType" && variantTypeKind(row) === "base";
}

type Fields = {
  checklistId: Id<"selectorOptions">;
  cardId: Id<"cardChecklist">;
  copyId: CopyId;
  photoId: Id<"collectionCopyPhotos">;
  ownerId: string;
  tier: MatchReferenceTier;
  border: number[] | undefined;
};

/** What one copy's rows should become. */
type Plan = {
  insert?: Fields;
  patch?: { id: Id<"matchReferences">; fields: Fields };
  remove: Array<Id<"matchReferences">>;
  /** The row will be on a Base checklist with no border numbers. */
  needsBorder: boolean;
  /** The photo or checklist is new to the row, so nobody is computing them yet. */
  isNewWork: boolean;
};

async function planReference(
  ctx: Pick<QueryCtx, "db">,
  copyId: CopyId,
  tierOverride?: MatchReferenceTier,
): Promise<Plan> {
  const rows = await ctx.db
    .query("matchReferences")
    .withIndex("by_copy", (q) => q.eq("copyId", copyId))
    .take(ROWS_PER_COPY);
  const none: Plan = { remove: rows.map((r) => r._id), needsBorder: false, isNewWork: false };
  const existing = rows[0] ?? null;

  const copy = await ctx.db.get(copyId);
  if (!copy || !copy.variantId) return none;
  const cardId = ctx.db.normalizeId("cardChecklist", copy.cardId);
  if (!cardId) return none;
  const front = await liveFront(ctx, copy);
  if (!front) return none;
  if (!(await ctx.db.get(cardId))) return none;

  let pair: MatchRow | null | undefined;
  const pairOnce = async () => (pair === undefined ? (pair = await intakeOf(ctx, copy, front)) : pair);

  const sameCard = existing !== null && existing.cardId === cardId;
  let tier: MatchReferenceTier | null;
  if (tierOverride !== undefined) {
    // A version change: the collector's word covers the copy's own scan only.
    const own = await pairOnce();
    tier = own && isPairScan(own, front) ? tierOverride : NOT_OWN_SCAN_TIER;
  } else if (sameCard && existing.photoId === front._id) {
    tier = existing.tier;
  } else {
    const saved = await pairOnce();
    tier = referenceTier(saved, cardId, front, await wideCheckDecided(ctx, saved));
  }
  if (tier === null) return none;

  const kept = existing?.photoId === front._id ? existing.border : undefined;
  const border = kept ?? (await checkedBorder(ctx, await pairOnce(), front));
  const checklistId = copy.variantId;
  const fields: Fields = { checklistId, cardId, copyId, photoId: front._id, ownerId: copy.ownerId, tier, border };
  const needsBorder = border === undefined && (await isBaseChecklist(ctx, checklistId));

  // Another card: the old version's reference ends and the new one starts.
  if (!sameCard) return { insert: fields, remove: none.remove, needsBorder, isNewWork: true };

  const changed =
    existing.checklistId !== checklistId ||
    existing.photoId !== front._id ||
    existing.tier !== tier ||
    existing.ownerId !== copy.ownerId ||
    JSON.stringify(existing.border) !== JSON.stringify(border);
  return {
    ...(changed ? { patch: { id: existing._id, fields } } : {}),
    remove: rows.slice(1).map((r) => r._id),
    needsBorder,
    isNewWork: existing.photoId !== front._id || existing.checklistId !== checklistId,
  };
}

async function applyPlan(ctx: MutationCtx, plan: Plan): Promise<void> {
  for (const id of plan.remove) await ctx.db.delete(id);
  if (plan.insert) {
    const { border, ...rest } = plan.insert;
    await ctx.db.insert("matchReferences", { ...rest, ...(border ? { border } : {}) });
  }
  // `border: undefined` clears the numbers of a photo that is gone.
  if (plan.patch) await ctx.db.patch(plan.patch.id, plan.patch.fields);
}

/** A copy whose reference wants border numbers, and whose allowance that spends. */
const borderWantValidator = v.object({ copyId: v.id("collectionCopies"), ownerId: v.string() });
type BorderWant = Infer<typeof borderWantValidator>;

/**
 * Hand copies to `queueMatchReferenceBorders`, so no collector's write carries
 * the allowance or the queue, or fails with them.
 */
async function scheduleBorders(ctx: MutationCtx, wanted: BorderWant[]): Promise<void> {
  if (wanted.length === 0) return;
  await ctx.scheduler.runAfter(0, internal.matchReferences.queueMatchReferenceBorders, { wanted });
}

/** Queue on `intakeCheckPool` what each owner's hourly allowance still covers. */
export const queueMatchReferenceBorders = internalMutation({
  args: { wanted: v.array(borderWantValidator) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const spent = new Set<string>();
    const granted: CopyId[] = [];
    for (const { copyId, ownerId } of args.wanted) {
      if (spent.has(ownerId)) continue;
      const { ok } = await limiter.limit(ctx, BORDER_LIMIT, {
        key: ownerId,
        config: { kind: "fixed window", period: HOUR, rate: MAX_BORDER_MEASUREMENTS_PER_HOUR },
      });
      if (ok) granted.push(copyId);
      else spent.add(ownerId);
    }
    for (let i = 0; i < granted.length; i += BORDERS_PER_JOB) {
      await intakeCheckPool.enqueueAction(ctx, internal.matchReferenceActions.computeMatchReferenceBorders, {
        copyIds: granted.slice(i, i + BORDERS_PER_JOB),
      });
    }
    return null;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// The hooks
// ───────────────────────────────────────────────────────────────────────────

/**
 * Bring one copy's reference in step with the copy, its front photo and the
 * pair that saved it. Safe to call for any copy id, any number of times; it
 * does nothing for a copy with no live front photo.
 *
 * The intake save needs no call of its own: it makes a line with no photos, and
 * the scan arriving (`copyPhotos.commitUpload`) is what creates the reference,
 * from the pair row as the save left it.
 */
export async function syncMatchReference(
  ctx: MutationCtx,
  copyId: CopyId,
  opts: { tier?: MatchReferenceTier } = {},
): Promise<void> {
  endedInCall.get(ctx.db)?.delete(copyId);
  const plan = await planReference(ctx, copyId, opts.tier);
  await applyPlan(ctx, plan);
  const row = plan.insert ?? plan.patch?.fields;
  if (row && plan.needsBorder && plan.isNewWork) await scheduleBorders(ctx, [{ copyId, ownerId: row.ownerId }]);
}

/** Copies whose reference this call has ended (one `ctx.db` per call). */
const endedInCall = new WeakMap<object, Set<CopyId>>();

/** Whether this call has ended the copy's reference, so there is nothing to sync. */
export function referenceEnded(ctx: Pick<QueryCtx, "db">, copyId: CopyId): boolean {
  return endedInCall.get(ctx.db)?.has(copyId) ?? false;
}

/** The copy's front photo, or the copy, is going: drop its reference. */
export async function endMatchReference(ctx: MutationCtx, copyId: CopyId): Promise<void> {
  const ended = endedInCall.get(ctx.db) ?? new Set<CopyId>();
  endedInCall.set(ctx.db, ended.add(copyId));
  const rows = await ctx.db
    .query("matchReferences")
    .withIndex("by_copy", (q) => q.eq("copyId", copyId))
    .take(ROWS_PER_COPY);
  for (const row of rows) await ctx.db.delete(row._id);
}

/** Point one moved copy's row at the copy's checklist. The owner, when it then wants border numbers. */
async function followCopy(ctx: MutationCtx, copyId: CopyId): Promise<BorderWant | null> {
  const row = await ctx.db
    .query("matchReferences")
    .withIndex("by_copy", (q) => q.eq("copyId", copyId))
    .first();
  if (!row) return null;
  const checklistId = (await ctx.db.get(copyId))?.variantId;
  if (!checklistId || checklistId === row.checklistId) return null;
  await ctx.db.patch(row._id, { checklistId });
  const wants = row.border === undefined && (await isBaseChecklist(ctx, checklistId));
  return wants ? { copyId, ownerId: row.ownerId } : null;
}

async function followPage(ctx: MutationCtx, copyIds: ReadonlyArray<CopyId>): Promise<void> {
  const borders: BorderWant[] = [];
  for (const copyId of copyIds) {
    const want = await followCopy(ctx, copyId);
    if (want) borders.push(want);
  }
  await scheduleBorders(ctx, borders);
}

/**
 * The hook for a card move, after the copies are re-pointed: each reference
 * follows its copy to the card's new checklist. Takes the photographed copies
 * only; a big move hands them to `followMatchReferenceMoves`, and a reader
 * refuses a row that has not caught up.
 */
export async function followMovedCopies(ctx: MutationCtx, copyIds: CopyId[]): Promise<void> {
  if (copyIds.length === 0) return;
  if (copyIds.length <= MOVED_REFERENCES_INLINE) return await followPage(ctx, copyIds);
  await ctx.scheduler.runAfter(0, internal.matchReferences.followMatchReferenceMoves, { copyIds, index: 0 });
}

export const followMatchReferenceMoves = internalMutation({
  args: { copyIds: v.array(v.id("collectionCopies")), index: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const start = Number.isInteger(args.index) && args.index >= 0 ? args.index : 0;
    const end = Math.min(start + MOVED_REFERENCES_PER_PAGE, args.copyIds.length);
    await followPage(ctx, args.copyIds.slice(start, end));
    if (end < args.copyIds.length) {
      await ctx.scheduler.runAfter(0, internal.matchReferences.followMatchReferenceMoves, {
        copyIds: args.copyIds,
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
 * The photo a row may be used with, or null: the copy exists, still holds that
 * card on that checklist, and the photo is its live front.
 */
export async function liveFrontOf(ctx: Pick<QueryCtx, "db">, row: Row): Promise<PhotoRow | null> {
  const copy = await ctx.db.get(row.copyId);
  if (!copy || copy.cardId !== row.cardId || copy.variantId !== row.checklistId) return null;
  const card = await ctx.db.get(row.cardId);
  if (!card || card.selectorOptionId !== row.checklistId) return null;
  const photo = await ctx.db.get(row.photoId);
  if (!photo || photo.status !== "live" || photo.side !== "front" || photo.copyId !== row.copyId) return null;
  return photo;
}

async function stopOf(ctx: Pick<QueryCtx, "db">, checklistId: Id<"selectorOptions">) {
  return await ctx.db
    .query("matchReferenceStops")
    .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId))
    .first();
}

/** Whether an admin has stopped NB using this checklist's scans. */
export async function referencesStopped(
  ctx: Pick<QueryCtx, "db">,
  checklistId: Id<"selectorOptions">,
): Promise<boolean> {
  return (await stopOf(ctx, checklistId)) !== null;
}

// ───────────────────────────────────────────────────────────────────────────
// Border numbers (`matchReferenceActions`)
// ───────────────────────────────────────────────────────────────────────────

/** The photo to measure, or null when the row no longer wants numbers. */
export const borderTarget = internalQuery({
  args: { copyId: v.id("collectionCopies") },
  returns: v.union(
    v.null(),
    v.object({
      photoId: v.id("collectionCopyPhotos"),
      key: v.string(),
      contentType: v.union(v.literal("image/jpeg"), v.literal("image/webp")),
    }),
  ),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("matchReferences")
      .withIndex("by_copy", (q) => q.eq("copyId", args.copyId))
      .first();
    if (!row || row.border !== undefined || !(await isBaseChecklist(ctx, row.checklistId))) return null;
    const photo = await liveFrontOf(ctx, row);
    if (!photo) return null;
    return {
      photoId: photo._id,
      key: copyPhotoObjectKey(photo.token, "image", photo.contentType),
      contentType: photo.contentType,
    };
  },
});

/** Keep measured numbers, only while the row still points at the photo measured. */
export const saveBorder = internalMutation({
  args: {
    copyId: v.id("collectionCopies"),
    photoId: v.id("collectionCopyPhotos"),
    border: v.array(v.number()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (args.border.length !== BORDER_VALUE_COUNT) return false;
    const row = await ctx.db
      .query("matchReferences")
      .withIndex("by_copy", (q) => q.eq("copyId", args.copyId))
      .first();
    if (!row || row.photoId !== args.photoId || !(await liveFrontOf(ctx, row))) return false;
    await ctx.db.patch(row._id, { border: args.border });
    return true;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// Admin: one checklist's reference scans
// ───────────────────────────────────────────────────────────────────────────

/** Rows one page of the admin list reads at most. */
export const MAX_REFERENCE_PAGE = 50;
/** Rows the admin counts read at most. */
export const MAX_REFERENCE_COUNT = 500;

const referenceValidator = v.object({
  referenceId: v.id("matchReferences"),
  card: catalogCardValidator,
  tier: matchReferenceTierValidator,
  hasBorder: v.boolean(),
  referencedAt: v.number(),
  imageUrl: v.string(),
  thumbUrl: v.string(),
});

/**
 * Admin: a checklist's reference scans, best tier first and newest within it,
 * each with its card and its photo's read URLs. Nothing about whose it is. A
 * row a reader would refuse is left out, so a page can run short. A bad id is
 * an empty, finished page.
 */
export const listChecklistReferences = query({
  args: { checklistId: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(referenceValidator),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const checklistId = ctx.db.normalizeId("selectorOptions", args.checklistId);
    if (!checklistId) return { page: [], isDone: true, continueCursor: "" };
    const result = await ctx.db
      .query("matchReferences")
      .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId))
      .order("desc")
      .paginate({
        ...args.paginationOpts,
        numItems: Math.max(1, Math.min(args.paginationOpts.numItems, MAX_REFERENCE_PAGE)),
      });
    const reader = new CatalogReader(ctx);
    const page: Array<Infer<typeof referenceValidator>> = [];
    for (const row of result.page) {
      const photo = await liveFrontOf(ctx, row);
      const card = photo ? await ctx.db.get(row.cardId) : null;
      if (!photo || !card) continue;
      page.push({
        referenceId: row._id,
        card: await reader.card(card),
        tier: row.tier,
        hasBorder: row.border !== undefined,
        referencedAt: row._creationTime,
        imageUrl: copyPhotoReadUrl(photo.token, "image"),
        thumbUrl: copyPhotoReadUrl(photo.token, "thumb"),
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
      byTier: v.object({
        printed: v.number(),
        collector: v.number(),
        singleChecklist: v.number(),
        keptMatched: v.number(),
      }),
      stoppedAt: v.union(v.number(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const checklistId = ctx.db.normalizeId("selectorOptions", args.checklistId);
    if (!checklistId || !(await ctx.db.get(checklistId))) return null;
    const rows = await ctx.db
      .query("matchReferences")
      .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId))
      .take(MAX_REFERENCE_COUNT + 1);
    const counted = rows.slice(0, MAX_REFERENCE_COUNT);
    const of = (tier: MatchReferenceTier) => counted.filter((r) => r.tier === tier).length;
    const reader = new CatalogReader(ctx);
    return {
      checklistId,
      set: await reader.setRef(checklistId),
      variant: await reader.variantRef(checklistId),
      total: counted.length,
      truncated: rows.length > MAX_REFERENCE_COUNT,
      byTier: {
        printed: of(MATCH_REFERENCE_TIER.printed),
        collector: of(MATCH_REFERENCE_TIER.collector),
        singleChecklist: of(MATCH_REFERENCE_TIER.singleChecklist),
        keptMatched: of(MATCH_REFERENCE_TIER.keptMatched),
      },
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
      .take(ROWS_PER_COPY);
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
// The backfill's page (the loop is `matchReferenceActions.backfillMatchReferences`)
// ───────────────────────────────────────────────────────────────────────────

export const BACKFILL_CONFIRM_TOKEN = "BACKFILL";
export const BACKFILL_ENV_FLAG = "ALLOW_MATCH_REFERENCE_BACKFILL";

export function backfillArmed(): boolean {
  const value = process.env[BACKFILL_ENV_FLAG];
  return value === "1" || value === "true";
}

/** Photo rows per page of the backfill and the verify walk. */
const PHOTOS_PER_PAGE = 25;
const MAX_PHOTOS_PER_PAGE = 100;
const ROWS_PER_VERIFY_PAGE = 100;

function clampPage(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) return PHOTOS_PER_PAGE;
  return Math.max(1, Math.min(Math.floor(requested), MAX_PHOTOS_PER_PAGE));
}

export const backfillCountsFields = {
  scanned: v.number(),
  fronts: v.number(),
  excluded: v.number(),
  inserted: v.number(),
  updated: v.number(),
  removed: v.number(),
  unchanged: v.number(),
  notEligible: v.number(),
  /** Front photos on a catalog card whose copy has no intake pair. */
  noPairScanPhoto: v.number(),
  noPairHandUpload: v.number(),
  bordersNeeded: v.number(),
};

const backfillPageValidator = v.object({
  ...backfillCountsFields,
  borderCopyIds: v.array(v.id("collectionCopies")),
  isDone: v.boolean(),
  continueCursor: v.string(),
});
export type BackfillPage = Infer<typeof backfillPageValidator>;

/**
 * One page of the backfill: live front photos, oldest first. `apply: false`
 * computes the same plan and writes nothing. An excluded copy is counted and
 * left alone. Border numbers are the caller's to compute, one at a time.
 */
export const backfillMatchReferencesPage = internalMutation({
  args: {
    cursor: v.union(v.string(), v.null()),
    apply: v.boolean(),
    pageSize: v.optional(v.number()),
    excludeCopyIds: v.array(v.id("collectionCopies")),
  },
  returns: backfillPageValidator,
  handler: async (ctx, args) => {
    if (args.apply && !backfillArmed()) throw new ConvexError("Refused: the reference backfill is not armed.");
    const page = await ctx.db
      .query("collectionCopyPhotos")
      .paginate({ cursor: args.cursor, numItems: clampPage(args.pageSize) });
    const excluded = new Set(args.excludeCopyIds);
    const out: BackfillPage = {
      scanned: page.page.length,
      fronts: 0,
      excluded: 0,
      inserted: 0,
      updated: 0,
      removed: 0,
      unchanged: 0,
      notEligible: 0,
      noPairScanPhoto: 0,
      noPairHandUpload: 0,
      bordersNeeded: 0,
      borderCopyIds: [],
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
    for (const photo of page.page) {
      if (photo.status !== "live" || photo.side !== "front") continue;
      out.fronts++;
      if (excluded.has(photo.copyId)) {
        out.excluded++;
        continue;
      }
      const copy = await ctx.db.get(photo.copyId);
      if (copy?.variantId && ctx.db.normalizeId("cardChecklist", copy.cardId)) {
        if (!(await intakeOf(ctx, copy, photo))) {
          if (photo.scan) out.noPairScanPhoto++;
          else out.noPairHandUpload++;
        }
      }
      const plan = await planReference(ctx, photo.copyId);
      if (plan.insert) out.inserted++;
      else if (plan.patch) out.updated++;
      else if (plan.remove.length > 0) out.removed++;
      else {
        const has = await ctx.db
          .query("matchReferences")
          .withIndex("by_copy", (q) => q.eq("copyId", photo.copyId))
          .first();
        if (has) out.unchanged++;
        else out.notEligible++;
      }
      if (plan.needsBorder) {
        out.bordersNeeded++;
        out.borderCopyIds.push(photo.copyId);
      }
      if (args.apply) await applyPlan(ctx, plan);
    }
    return out;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// The verify walk (read-only)
// ───────────────────────────────────────────────────────────────────────────

/** Copy ids kept per fault kind, to look one up by hand. */
const SAMPLE_LIMIT = 20;
/** A call stops after the first page past this; re-run with `resume`. */
const VERIFY_BUDGET_MS = 150_000;

const faultKindValidator = v.union(
  v.literal("missing"),
  v.literal("stale"),
  v.literal("ineligible"),
  v.literal("dead"),
  v.literal("missingBorder"),
  v.literal("excludedWithReference"),
);
type FaultKind = Infer<typeof faultKindValidator>;

const verifyCountsValidator = v.object({
  /** A front photo that should have a row and has none. */
  missing: v.number(),
  /** A row that disagrees with its copy. */
  stale: v.number(),
  /** A row on a copy whose pair says it should have none. */
  ineligible: v.number(),
  /** A row a reader would refuse. */
  dead: v.number(),
  /** A Base row with no border numbers. */
  missingBorder: v.number(),
  /** An excluded copy that has a row anyway. */
  excludedWithReference: v.number(),
});

const verifyStateValidator = v.object({
  /** Front photos first, then the table's own rows. */
  phase: v.union(v.literal("photos"), v.literal("rows")),
  cursor: v.union(v.string(), v.null()),
  photosScanned: v.number(),
  rowsScanned: v.number(),
  counts: verifyCountsValidator,
  samples: v.array(v.object({ kind: faultKindValidator, copyId: v.id("collectionCopies") })),
});
type VerifyState = Infer<typeof verifyStateValidator>;

function fault(state: VerifyState, kind: FaultKind, copyId: CopyId): void {
  state.counts[kind]++;
  if (state.samples.filter((s) => s.kind === kind).length < SAMPLE_LIMIT) state.samples.push({ kind, copyId });
}

export const verifyMatchReferencesPage = internalQuery({
  args: {
    state: verifyStateValidator,
    pageSize: v.optional(v.number()),
    excludeCopyIds: v.array(v.id("collectionCopies")),
  },
  returns: v.object({ state: verifyStateValidator, isDone: v.boolean() }),
  handler: async (ctx, args) => {
    const state: VerifyState = structuredClone(args.state);
    const excluded = new Set(args.excludeCopyIds);
    if (state.phase === "photos") {
      const page = await ctx.db
        .query("collectionCopyPhotos")
        .paginate({ cursor: state.cursor, numItems: clampPage(args.pageSize) });
      for (const photo of page.page) {
        if (photo.status !== "live" || photo.side !== "front" || excluded.has(photo.copyId)) continue;
        const plan = await planReference(ctx, photo.copyId);
        if (plan.insert) fault(state, "missing", photo.copyId);
        else if (plan.patch) fault(state, "stale", photo.copyId);
        else if (plan.remove.length > 0) {
          // A row a reader would refuse is counted as `dead` by the rows walk.
          const row = await ctx.db.get(plan.remove[0]);
          if (row && (await liveFrontOf(ctx, row))) fault(state, "ineligible", photo.copyId);
        }
        if (plan.needsBorder) fault(state, "missingBorder", photo.copyId);
      }
      state.photosScanned += page.page.length;
      state.cursor = page.isDone ? null : page.continueCursor;
      if (page.isDone) state.phase = "rows";
      return { state, isDone: false };
    }
    const page = await ctx.db
      .query("matchReferences")
      .paginate({ cursor: state.cursor, numItems: ROWS_PER_VERIFY_PAGE });
    for (const row of page.page) {
      if (excluded.has(row.copyId)) fault(state, "excludedWithReference", row.copyId);
      else if (!(await liveFrontOf(ctx, row))) fault(state, "dead", row.copyId);
    }
    state.rowsScanned += page.page.length;
    state.cursor = page.continueCursor;
    return { state, isDone: page.isDone };
  },
});

/**
 * Read-only: what the table lacks or holds wrongly, against every live front
 * photo. Pass the same `excludeCopyIds` as the backfill. Re-run with `resume`
 * until `complete`.
 */
export const verifyMatchReferences = internalAction({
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
      rowsScanned: 0,
      counts: { missing: 0, stale: 0, ineligible: 0, dead: 0, missingBorder: 0, excludedWithReference: 0 },
      samples: [],
    };
    const startedAt = Date.now();
    let complete = false;
    while (!complete) {
      const page: { state: VerifyState; isDone: boolean } = await ctx.runQuery(
        internal.matchReferences.verifyMatchReferencesPage,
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
    console.log(JSON.stringify({ msg: "verify_match_references", complete, ...state.counts }));
    return { complete, state };
  },
});
