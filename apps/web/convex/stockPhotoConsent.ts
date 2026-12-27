/**
 * NEO-976 — whether a collector lets NB turn their card photos into stock
 * photos (`userProfiles.stockPhotoConsent`): asked until answered, then
 * remembered. Absent means never answered.
 *
 * - `get`, `set`: the signed-in collector's own answer (the settings switch and
 *   the Add Cards question).
 * - `askForRun`: whether an Add Cards run should put the question now.
 * - `setForOwner`: the operator's armed setter for one owner, for the rollout.
 * - `forgetSharer`: for account deletion (below).
 *
 * Turning it off stops new offers and deletes what of theirs has not been
 * published: photos waiting for review, unfinished renders and rejected
 * waiting ones. Live stock photos stay.
 *
 * A first yes from a run also offers the cards it has already saved
 * (`stockPhotoOffers.offerScanSides`). A yes after a no does not.
 *
 * This module imports nothing that imports `copyPhotos` or `intakeRuns`, which
 * both read it (`sharesPhotos`).
 *
 * ## Operator command
 *
 *   # Dry run: what the owner has now (writes nothing)
 *   npx convex run stockPhotoConsent:setForOwner '{"ownerId":"<id>","allowed":true}'
 *   # Arm, set, disarm
 *   npx convex env set ALLOW_STOCK_PHOTO_CONSENT 1
 *   npx convex run stockPhotoConsent:setForOwner '{"ownerId":"<id>","allowed":true,"arm":true}'
 *   npx convex env remove ALLOW_STOCK_PHOTO_CONSENT
 *   #    production: the same with --prod
 */

import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { getCurrentUserId, requireSignedIn } from "./auth";
import {
  CARD_ROWS_CAP,
  deleteCatalogPhotoRows,
  liveCatalogPhotosOf,
  type CatalogPhotoRow,
} from "./lib/catalogPhotoRows";
import { CLERK_USER_ID, DELETED_UPLOADER } from "./lib/publishedChecklistSections";
import { SHARED_PHOTO_SOURCES } from "./schema";

export const stockPhotoConsentStateValidator = v.union(v.literal("unasked"), v.literal("yes"), v.literal("no"));
export type StockPhotoConsentState = Infer<typeof stockPhotoConsentStateValidator>;

/** Unpublished rows deleted per transaction when sharing is turned off. */
export const DROP_SHARES_PER_BATCH = 100;

/** `setForOwner` writes only while the deployment has this set to `1` (or `true`). */
export const CONSENT_ENV_FLAG = "ALLOW_STOCK_PHOTO_CONSENT";

/** Rows one `forgetSharer` run handles. */
export const FORGET_SHARER_PER_RUN = 100;

/** The row states that have not been published: unfinished, waiting, and rejected-while-waiting. */
const UNPUBLISHED = ["pending", "submitted", "failed"] as const;

async function profileOf(ctx: Pick<QueryCtx, "db">, userId: string) {
  return await ctx.db
    .query("userProfiles")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .first();
}

export async function consentStateOf(ctx: Pick<QueryCtx, "db">, userId: string): Promise<StockPhotoConsentState> {
  const consent = (await profileOf(ctx, userId))?.stockPhotoConsent;
  if (!consent) return "unasked";
  return consent.allowed ? "yes" : "no";
}

/** Whether this collector's photos may be offered as stock photos. */
export async function sharesPhotos(ctx: Pick<QueryCtx, "db">, userId: string): Promise<boolean> {
  return (await consentStateOf(ctx, userId)) === "yes";
}

/**
 * Delete one batch of a collector's unpublished shared photos made before
 * `before`, so a render started after they turned sharing back on is left
 * alone. True when more may be left.
 */
async function dropUnpublishedBatch(ctx: MutationCtx, ownerId: string, before: number): Promise<boolean> {
  const rows: CatalogPhotoRow[] = [];
  for (const source of SHARED_PHOTO_SOURCES) {
    for (const status of UNPUBLISHED) {
      const room = DROP_SHARES_PER_BATCH - rows.length;
      if (room === 0) break;
      rows.push(
        ...(await ctx.db
          .query("catalogCardPhotos")
          .withIndex("by_added_by_source_and_status", (q) =>
            q.eq("addedBy", ownerId).eq("source", source).eq("status", status).lt("_creationTime", before),
          )
          .take(room)),
      );
    }
  }
  await deleteCatalogPhotoRows(ctx, rows);
  return rows.length === DROP_SHARES_PER_BATCH;
}

async function dropUnpublished(ctx: MutationCtx, ownerId: string, before: number): Promise<void> {
  if (await dropUnpublishedBatch(ctx, ownerId, before)) {
    await ctx.scheduler.runAfter(0, internal.stockPhotoConsent.continueDropShares, { ownerId, before });
  }
}

export const continueDropShares = internalMutation({
  args: { ownerId: v.string(), before: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await dropUnpublished(ctx, args.ownerId, args.before);
    return null;
  },
});

/**
 * Record the answer (creating the profile row when there is none); "no" drops
 * what is unpublished. `at` is when the answer last changed: offers made before
 * it are dead (`catalogPhotos.ownerSharesPhotos`), so the same answer again
 * leaves it.
 */
async function writeConsent(ctx: MutationCtx, userId: string, allowed: boolean): Promise<void> {
  const now = Date.now();
  const stockPhotoConsent = { allowed, at: now };
  const profile = await profileOf(ctx, userId);
  if (!profile) await ctx.db.insert("userProfiles", { userId, stockPhotoConsent });
  else if (profile.stockPhotoConsent?.allowed !== allowed) await ctx.db.patch(profile._id, { stockPhotoConsent });
  // `+ 1`: a row made earlier in this same millisecond goes too.
  if (!allowed) await dropUnpublished(ctx, userId, now + 1);
}

/** The signed-in collector's answer. `null` only when signed out. */
export const get = query({
  args: {},
  returns: v.union(stockPhotoConsentStateValidator, v.null()),
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);
    return userId ? await consentStateOf(ctx, userId) : null;
  },
});

/**
 * Whether this run should ask now: the collector has never answered, and the
 * run has saved a card that could be offered: not graded, not private, and
 * missing a live stock photo on a side.
 */
export const askForRun = query({
  args: { runId: v.id("intakeRuns") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return false;
    if ((await consentStateOf(ctx, userId)) !== "unasked") return false;
    const run = await ctx.db.get(args.runId);
    if (!run || run.userId !== userId) return false;
    const seen = new Set<Id<"cardChecklist">>();
    // Read a row at a time: the first card found answers it.
    for await (const row of ctx.db.query("intakeMatches").withIndex("by_run", (q) => q.eq("runId", run._id))) {
      // Both lines of a split save (NEO-974), on the card each is on now.
      for (const copyId of [row.savedCopyId, row.savedRestCopyId]) {
        const copy = copyId ? await ctx.db.get(copyId) : null;
        if (!copy || copy.ownerId !== userId || copy.grading !== undefined) continue;
        // A private card's id isn't a catalog card's.
        const cardId = ctx.db.normalizeId("cardChecklist", copy.cardId);
        if (!cardId || seen.has(cardId)) continue;
        seen.add(cardId);
        // One live photo per side at most.
        if ((await ctx.db.get(cardId)) && (await liveCatalogPhotosOf(ctx, cardId)).length < 2) return true;
      }
    }
    return false;
  },
});

/**
 * Save the signed-in collector's answer (closing the question without one
 * saves nothing). With `runId`, a first answer of "yes" also offers
 * the run's already saved cards, in the background; a side whose scan lands later offers
 * itself (`intakeRuns.recordIntakePhotoSide`).
 */
export const set = mutation({
  args: { allowed: v.boolean(), runId: v.optional(v.id("intakeRuns")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await requireSignedIn(ctx);
    const run = args.runId ? await ctx.db.get(args.runId) : null;
    if (args.runId && (!run || run.userId !== userId)) throw new Error("Intake run not found");
    const before = await consentStateOf(ctx, userId);
    await writeConsent(ctx, userId, args.allowed);
    if (!args.allowed || before !== "unasked" || !run) return null;

    // Read in this transaction: the sides that have landed by now are exactly
    // the ones no offer was made for.
    const rows = await ctx.db
      .query("intakeMatches")
      .withIndex("by_run", (q) => q.eq("runId", run._id))
      .collect();
    const items = rows.flatMap((row) =>
      row.savedCopyId
        ? (["front", "back"] as const)
            .filter((side) => row.photoSidesAttached?.includes(side) || row.savedRestPhotoSides?.includes(side))
            .map((side) => ({ matchId: row._id, side }))
        : [],
    );
    if (items.length > 0) {
      await ctx.scheduler.runAfter(0, internal.stockPhotoOffers.offerScanSides, { items, offeredAt: Date.now() });
    }
    return null;
  },
});

/**
 * Operator only: set one owner's answer. Writes nothing without `arm`, and is
 * refused for an id with no profile (a mistyped one) or, armed, without
 * `ALLOW_STOCK_PHOTO_CONSENT`.
 */
export const setForOwner = internalMutation({
  args: { ownerId: v.string(), allowed: v.boolean(), arm: v.optional(v.boolean()) },
  returns: v.object({
    armed: v.boolean(),
    before: stockPhotoConsentStateValidator,
    after: stockPhotoConsentStateValidator,
  }),
  handler: async (ctx, args) => {
    const armed = args.arm === true;
    const flag = process.env[CONSENT_ENV_FLAG];
    if (armed && flag !== "1" && flag !== "true") {
      throw new ConvexError(`Refused: set ${CONSENT_ENV_FLAG}=1 on the deployment first.`);
    }
    if (!(await profileOf(ctx, args.ownerId))) throw new ConvexError("Refused: no profile has that id.");
    const before = await consentStateOf(ctx, args.ownerId);
    if (armed) await writeConsent(ctx, args.ownerId, args.allowed);
    const after = await consentStateOf(ctx, args.ownerId);
    return { armed, before, after };
  },
});

// ───────────────────────────────────────────────────────────────────────────
// Account deletion
// ───────────────────────────────────────────────────────────────────────────

/**
 * Forget who shared: of the stock photos made from `userId`'s photos (shared
 * ones, their photo suggestions and their card requests), the ones never
 * published are deleted with their files. A live one (and one replaced within
 * the hour) stays, because it belongs to the card, but no longer says whose it
 * was:
 *   - shared: `addedBy` becomes `DELETED_UPLOADER`, and the copy, its photo and
 *     `sharedBy` go. An admin's edit of one loses the same and keeps the admin.
 *   - suggested: `addedBy` becomes `DELETED_UPLOADER`, and `requestId` goes.
 *   - from a card request: `requestId` goes (`addedBy` is the admin's).
 * Refused while their sharing is on, which could publish more. How to run it,
 * and the ids it takes: `publishedChecklists.forgetUploader`.
 *
 * Per run, `FORGET_SHARER_PER_RUN` rows of `by_shared_by`, as many suggestion
 * rows and as many of their card requests. A handled row leaves its index, so a
 * full page means more may remain; card requests are walked with `cursor`
 * (null: walked to the end), which the job passes to itself.
 */
export const forgetSharer = internalMutation({
  args: { userId: v.string(), cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.object({ deleted: v.number(), anonymised: v.number(), more: v.boolean() }),
  handler: async (ctx, args) => {
    if (args.userId.length === 0 || args.userId === DELETED_UPLOADER) {
      return { deleted: 0, anonymised: 0, more: false };
    }
    if (!CLERK_USER_ID.test(args.userId)) {
      throw new ConvexError(
        `Not a user id: ${JSON.stringify(args.userId)}. Pass the account's Clerk id exactly, starting "user_".`,
      );
    }
    if (await sharesPhotos(ctx, args.userId)) {
      throw new ConvexError("Refused: this account's photo sharing is still on. Turn it off first.");
    }
    const counts = { deleted: 0, anonymised: 0 };

    const shared = await ctx.db
      .query("catalogCardPhotos")
      .withIndex("by_shared_by", (q) => q.eq("sharedBy", args.userId))
      .take(FORGET_SHARER_PER_RUN);
    await forgetRows(ctx, shared, counts, (row) => ({
      ...(row.addedBy === args.userId ? { addedBy: DELETED_UPLOADER } : {}),
      sharedBy: undefined,
      copyId: undefined,
      copyPhotoId: undefined,
    }));

    const suggested = await ctx.db
      .query("catalogCardPhotos")
      .withIndex("by_added_by_source_and_status", (q) => q.eq("addedBy", args.userId).eq("source", "suggestion"))
      .take(FORGET_SHARER_PER_RUN);
    await forgetRows(ctx, suggested, counts, () => ({ addedBy: DELETED_UPLOADER, requestId: undefined }));

    let cursor = args.cursor ?? null;
    let requestsDone = args.cursor === null;
    if (!requestsDone) {
      const page = await ctx.db
        .query("requests")
        .withIndex("by_owner_kind_state_activity", (q) => q.eq("ownerId", args.userId).eq("kind", "card"))
        .paginate({ cursor, numItems: FORGET_SHARER_PER_RUN });
      for (const request of page.page) {
        const rows = await ctx.db
          .query("catalogCardPhotos")
          .withIndex("by_request", (q) => q.eq("requestId", request._id))
          .take(CARD_ROWS_CAP);
        await forgetRows(ctx, rows, counts, () => ({ requestId: undefined }));
      }
      requestsDone = page.isDone;
      cursor = page.isDone ? null : page.continueCursor;
    }

    const more =
      shared.length === FORGET_SHARER_PER_RUN || suggested.length === FORGET_SHARER_PER_RUN || !requestsDone;
    if (more) {
      await ctx.scheduler.runAfter(0, internal.stockPhotoConsent.forgetSharer, { userId: args.userId, cursor });
    }
    return { ...counts, more };
  },
});

/** Delete the rows never published; take `forget`'s fields off the live and just-replaced ones. */
async function forgetRows(
  ctx: MutationCtx,
  rows: readonly CatalogPhotoRow[],
  counts: { deleted: number; anonymised: number },
  forget: (row: CatalogPhotoRow) => Partial<CatalogPhotoRow>,
): Promise<void> {
  const published = (row: CatalogPhotoRow) => row.status === "live" || row.status === "replaced";
  const unpublished = rows.filter((row) => !published(row));
  await deleteCatalogPhotoRows(ctx, unpublished);
  for (const row of rows.filter(published)) await ctx.db.patch(row._id, forget(row));
  counts.deleted += unpublished.length;
  counts.anonymised += rows.length - unpublished.length;
}
