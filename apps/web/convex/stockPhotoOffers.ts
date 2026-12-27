/**
 * NEO-976 — when a collector's card photo is offered as the card's stock photo.
 * The offer itself (one render, and the checks at render and commit) is
 * `catalogPhotos.offerSharedPhoto`.
 *
 * - A saved scan, once it has landed on the copy
 *   (`intakeRuns.recordIntakePhotoSide`), or when the collector says yes to a
 *   run that saved it already (`stockPhotoConsent.set`): `offerScanSides`.
 *   Live at once for a Matched pair (`scanGoesLive`); otherwise it waits.
 * - A photo added to a copy by hand (`copyPhotos.commitUpload`): `offerPhotos`.
 *   It always waits.
 * - A copy moved to another version (`copyVersion.changeVersion`):
 *   `moveStockPhotosForVersionChange`. It always waits.
 *
 * Offers are scheduled, never made in the save's or the upload's own
 * transaction, so nothing a collector does waits on one or fails because of one.
 *
 * Each carries `offeredAt`, when it was first made, through a day's delay and
 * the pool's queue: one made before sharing was turned off stays dead once it
 * is turned on again (`catalogPhotos.ownerSharesPhotos`).
 *
 * A queued offer follows its photo through a turn or crop, and that edit's Undo
 * (`catalogPhotos.currentCopyPhoto`), and a hand photo's follows its copy to
 * another card (`catalogPhotos.beginSharedRender`).
 *
 * Skipped before anything is queued: no consent (or one given after the offer),
 * a photo rejected before, a graded copy, a private card, a side that has a live stock photo and a photo
 * already waiting.
 *
 * Past `MAX_STOCK_PHOTO_OFFERS_PER_DAY` the rest is put off to the next UTC day
 * (`nextOfferDay`), when the skips are asked again and that day's allowance
 * applies, so a long run goes up over several days.
 */

import { DAY, HOUR, RateLimiter } from "@convex-dev/rate-limiter";
import { v, type Infer } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import {
  alreadyOffered,
  currentCopyPhoto,
  editedFrom,
  offerSharedPhoto,
  ownerSharesPhotos,
  sharedPhotoSourceValidator,
  type SharedPhotoSource,
} from "./catalogPhotos";
import { CARD_ROWS_CAP, deleteCatalogPhotoRows, liveCatalogPhotosOf } from "./lib/catalogPhotoRows";
import { photoSideValidator } from "./schema";
import { sharesPhotos } from "./stockPhotoConsent";
import { isScanPhoto } from "./stockPhotoEvidence";
import { syncStockReference } from "./stockReferences";

/** Sides one collector may have offered in a UTC day. */
export const MAX_STOCK_PHOTO_OFFERS_PER_DAY = 2000;
/** Saved sides one `offerScanSides` transaction looks at. */
export const SCAN_SIDES_PER_BATCH = 50;
/** A copy's replaced photo rows cleared of a rejection (they live an hour). */
const REPLACED_PHOTOS_CAP = 20;

const limiter = new RateLimiter(components.rateLimiter);
const OFFER_LIMIT = "stockPhotoOffersOwner";

type CopyPhoto = Doc<"collectionCopyPhotos">;

/**
 * Whether a saved pair's scans go live at once: NB's own Matched answer (a
 * wide run's `versionBand`, else the single checklist's `band`). Never a
 * Likely Base, a Check this, or a card the collector picked or corrected.
 */
export function scanGoesLive(row: Pick<Doc<"intakeMatches">, "byUser" | "versionBand" | "band">): boolean {
  if (row.byUser) return false;
  return (row.versionBand ?? row.band) === "matched";
}

/**
 * When offers past today's allowance are made: the next UTC day, where its
 * window opens, at a moment of its first hour so a pile of them is spread out.
 */
export function nextOfferDay(now: number): number {
  return (Math.floor(now / DAY) + 1) * DAY + Math.floor(Math.random() * HOUR);
}

/** Offer one copy photo if it may be: the skips above, then the day's allowance. */
async function offerCopyPhoto(
  ctx: MutationCtx,
  photoId: Id<"collectionCopyPhotos">,
  source: SharedPhotoSource,
  goesLive: boolean,
  offeredAt: number,
): Promise<"offered" | "skipped" | "capped"> {
  // Turned or cropped since it was named: the edit is the photo now.
  const photo = await currentCopyPhoto(ctx, photoId);
  if (!photo || photo.stockRejected) return "skipped";
  const copy = await ctx.db.get(photo.copyId);
  if (!copy || copy.ownerId !== photo.ownerId || copy.grading !== undefined) return "skipped";
  // A private card has no catalog card to carry a stock photo.
  const cardId = ctx.db.normalizeId("cardChecklist", copy.cardId);
  if (!cardId || !(await ctx.db.get(cardId))) return "skipped";
  if (!(await ownerSharesPhotos(ctx, photo.ownerId, offeredAt))) return "skipped";
  if ((await liveCatalogPhotosOf(ctx, cardId)).some((row) => row.side === photo.side)) return "skipped";
  // Already waiting (or being made): offering it again would make a second row.
  if (await alreadyOffered(ctx, photo)) return "skipped";
  const { ok } = await limiter.limit(ctx, OFFER_LIMIT, {
    key: photo.ownerId,
    config: { kind: "fixed window", period: DAY, start: 0, rate: MAX_STOCK_PHOTO_OFFERS_PER_DAY },
  });
  if (!ok) return "capped";
  await offerSharedPhoto(ctx, { copyPhotoId: photo._id, cardId, source, goesLive, offeredAt });
  return "offered";
}

function logPutOff(count: number): void {
  console.log(JSON.stringify({ event: "stockPhotoOffersPutOff", count }));
}

const photoOfferValidator = v.object({
  photoId: v.id("collectionCopyPhotos"),
  source: sharedPhotoSourceValidator,
  goesLive: v.boolean(),
  /**
   * Set on one put off: where the photo was, should it be edited meanwhile, and
   * the rows it was edited from, should that edit be undone.
   */
  was: v.optional(
    v.object({
      copyId: v.id("collectionCopies"),
      side: photoSideValidator,
      editedFrom: v.array(v.id("collectionCopyPhotos")),
    }),
  ),
});
type PhotoOffer = Infer<typeof photoOfferValidator>;

/**
 * The photo an offer is for. The row of one turned, cropped or undone is swept
 * within the hour, so an offer that waited a day finds the edit where the photo
 * was, or the photo an Undo restored. (Another upload in its place made an
 * offer of its own.)
 */
async function offeredPhotoId(ctx: MutationCtx, { photoId, was }: PhotoOffer): Promise<Id<"collectionCopyPhotos">> {
  if (!was || (await ctx.db.get(photoId))) return photoId;
  const live = await ctx.db
    .query("collectionCopyPhotos")
    .withIndex("by_copy_and_status", (q) => q.eq("copyId", was.copyId).eq("status", "live"))
    .take(2);
  const found =
    live.find((p) => was.editedFrom.includes(p._id)) ?? live.find((p) => p.side === was.side && p.source === "edit");
  return found?._id ?? photoId;
}

/** Offer photos by id. Those past the day's allowance are put off together. */
export const offerPhotos = internalMutation({
  args: { photos: v.array(photoOfferValidator), offeredAt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const putOff: PhotoOffer[] = [];
    for (const offer of args.photos) {
      const photoId = await offeredPhotoId(ctx, offer);
      if ((await offerCopyPhoto(ctx, photoId, offer.source, offer.goesLive, args.offeredAt)) !== "capped") continue;
      const photo = await currentCopyPhoto(ctx, photoId);
      putOff.push({
        photoId: photo?._id ?? photoId,
        source: offer.source,
        goesLive: offer.goesLive,
        ...(photo ? { was: { copyId: photo.copyId, side: photo.side, editedFrom: await editedFrom(ctx, photo) } } : {}),
      });
    }
    if (putOff.length > 0) {
      logPutOff(putOff.length);
      await ctx.scheduler.runAt(nextOfferDay(Date.now()), internal.stockPhotoOffers.offerPhotos, {
        photos: putOff,
        offeredAt: args.offeredAt,
      });
    }
    return null;
  },
});

/**
 * Offer saved pairs' scans, one per pair and side: a split save (NEO-974) has
 * the scan on two copies, and the first that still has it is the one offered.
 * `SCAN_SIDES_PER_BATCH` a transaction. They are all one collector's, so the
 * first past the day's allowance puts itself and the rest off to the next day.
 */
export const offerScanSides = internalMutation({
  args: {
    items: v.array(v.object({ matchId: v.id("intakeMatches"), side: photoSideValidator })),
    index: v.optional(v.number()),
    offeredAt: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const start = args.index ?? 0;
    const end = Math.min(start + SCAN_SIDES_PER_BATCH, args.items.length);
    for (let index = start; index < end; index++) {
      const { matchId, side } = args.items[index];
      const row = await ctx.db.get(matchId);
      if (!row) continue;
      const lines = [
        { copyId: row.savedCopyId, landed: row.photoSidesAttached },
        { copyId: row.savedRestCopyId, landed: row.savedRestPhotoSides },
      ];
      for (const { copyId, landed } of lines) {
        if (!copyId || !landed?.includes(side)) continue;
        const copy = await ctx.db.get(copyId);
        if (!copy) continue;
        const live = await ctx.db
          .query("collectionCopyPhotos")
          .withIndex("by_copy_and_status", (q) => q.eq("copyId", copyId).eq("status", "live"))
          .take(2);
        // A hand photo on the side now is not the scan.
        const photo = live.find((p) => p.side === side && isScanPhoto(p));
        if (!photo) continue;
        // Moved to another card since the save: the collector corrected it.
        const goesLive = scanGoesLive(row) && copy.cardId === row.cardId;
        if ((await offerCopyPhoto(ctx, photo._id, "scan", goesLive, args.offeredAt)) === "capped") {
          const items = args.items.slice(index);
          logPutOff(items.length);
          await ctx.scheduler.runAt(nextOfferDay(Date.now()), internal.stockPhotoOffers.offerScanSides, {
            items,
            offeredAt: args.offeredAt,
          });
          return null;
        }
        break;
      }
    }
    if (end < args.items.length) {
      await ctx.scheduler.runAfter(0, internal.stockPhotoOffers.offerScanSides, {
        items: args.items,
        index: end,
        offeredAt: args.offeredAt,
      });
    }
    return null;
  },
});

/**
 * A copy was moved to another version (`copyVersion.changeVersion`, after the
 * move). Every stock photo made from it comes off the card it was on, and that
 * card's reference follows. A rejection of its photos is lifted: a wrong
 * version is the main reason to reject one. Then, with consent, its scans and
 * the sides that had been made into stock photos are offered for the new card,
 * to wait for an admin. A hand photo whose offer is still queued has no row
 * yet, so it isn't among them: its own offer follows the copy there.
 */
export async function moveStockPhotosForVersionChange(
  ctx: MutationCtx,
  args: { ownerId: string; copyId: Id<"collectionCopies"> },
): Promise<void> {
  // `by_copy` finds an admin's edit of one too, and an undone removal's (`reattachPhotos`).
  const made = await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_copy", (q) => q.eq("copyId", args.copyId))
    .take(CARD_ROWS_CAP);
  const sharedSides = new Set<CopyPhoto["side"]>();
  for (const row of made) {
    // The copy photo's side: an admin's swap moves only the stock row's.
    const source = row.copyPhotoId ? await ctx.db.get(row.copyPhotoId) : null;
    sharedSides.add(source?.side ?? row.side);
  }

  const photosIn = async (status: CopyPhoto["status"], cap: number) =>
    await ctx.db
      .query("collectionCopyPhotos")
      .withIndex("by_copy_and_status", (q) => q.eq("copyId", args.copyId).eq("status", status))
      .take(cap);
  const live = await photosIn("live", 2);
  const offers = (await sharesPhotos(ctx, args.ownerId))
    ? live
        .filter((p) => isScanPhoto(p) || p.stockRejected || sharedSides.has(p.side))
        .map((p) => ({
          photoId: p._id,
          source: isScanPhoto(p) ? ("scan" as const) : ("handPhoto" as const),
          goesLive: false,
        }))
    : [];
  // A replaced photo can come back by Undo, so its rejection goes too.
  for (const photo of [...live, ...(await photosIn("replaced", REPLACED_PHOTOS_CAP))]) {
    if (photo.stockRejected) await ctx.db.patch(photo._id, { stockRejected: undefined });
  }

  await deleteCatalogPhotoRows(ctx, made);
  for (const cardId of new Set(made.map((row) => row.cardId))) await syncStockReference(ctx, cardId);

  if (offers.length > 0) {
    await ctx.scheduler.runAfter(0, internal.stockPhotoOffers.offerPhotos, { photos: offers, offeredAt: Date.now() });
  }
}
