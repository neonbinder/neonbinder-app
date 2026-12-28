/**
 * NEO-377 — photos of a collector's own copies: one front and one back per
 * copy line (`collectionCopyPhotos`), for the collector's screens, public
 * share pages and, later, marketplace listings.
 *
 * ## Where the bytes live
 *
 * Cloudflare R2 (`lib/r2.ts`). The NEO-377 cost analysis (on the ticket)
 * found storage cheap everywhere and egress the real cost, and R2's egress is
 * free; Jason picked it from the start (2026-10-28). Convex keeps only the
 * row. Every read and write of a photo goes through this module.
 *
 * ## Sizes
 *
 * The browser makes both files from the original and uploads them straight
 * to R2; the original is never kept. `image` has a long edge of
 * `COPY_PHOTO_LONG_EDGE` (1600px, eBay's recommended listing size), `thumb`
 * of `COPY_PHOTO_THUMB_EDGE`. Both JPEG or WebP.
 *
 * ## An upload, start to finish
 *
 * 1. `startUpload` (action): `reserveUpload` checks the copy is the caller's,
 *    the hourly cap and the sizes, and writes a `pending` row with a fresh
 *    random `token`; the action signs two PUT URLs whose type and length are
 *    signed, so R2 takes exactly those bytes.
 * 2. The browser PUTs both files.
 * 3. `finishUpload` (action): HEADs both objects (there, the signed size),
 *    then `commitUpload` makes the row `live`, retires the side's old photo
 *    (its objects deleted) and marks the copy `hasPhotos`.
 *
 * NEO-427: a scanned pair's photos arrive the same way but server side
 * (`intakePhotos.attachIntakePhotos`): `reserveUpload` with `source: "intake"`,
 * Convex PUTs both files itself, then `commitUpload`. Those rows are outside
 * the hourly cap, which counts hand uploads only; a job's entry cap bounds them.
 *
 * A line with photos never folds (`isOneOfAKind`), so photos are never merged
 * into another line. The one way more copies join a line with photos is a
 * quick count's raise (NEO-431, `collectionInventory.ts`), and they share its
 * photos. Removing the copy, or counting it away, DETACHES its photos
 * (`detachPhotos`) so the Undo can put them back (`reattachPhotos`, from
 * `restoreCopy` and `undoBoxQuantity`). Such an Undo runs once: a photo already
 * live again refuses the replay, where a swept one lets the line come back bare.
 * `sweepCopyPhotos` (hourly) deletes pending, detached and replaced rows over
 * an hour old, with their objects.
 *
 * NEO-973: when a photographed copy sells or is removed and a boxed copy of the
 * card in the same condition is left with no photo to show, the photos go on to
 * it (`passPhotosOn`, from `collection.applyCopyChanges`, in the same
 * transaction). The new rows are `source: "passedOn"` and SHARE the old rows'
 * tokens, so two rows name one stored file: a file is deleted only with the
 * last row of its token (`deletePhotoRows`), and a token lookup never assumes
 * one row (`rowsOfToken`). The Undo of a removal takes them back
 * (`takeBackPassedOn`).
 *
 * ## Reading
 *
 * A photo's URL is `<site>/copy-photo/<token>/<image|thumb>`, stable for
 * Convex's query cache; `serveCopyPhoto` (HTTP) redirects it to a signed R2
 * GET good for `READ_URL_TTL_SECONDS`. The token is the bearer: it is random,
 * handed only to the owner and to public pages for copies they already show,
 * and the redirect serves live photos only.
 *
 * Every function is signed-in and reads or writes only the caller's rows.
 */

import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { action, httpAction, internalAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { getCurrentUserId, requireSignedIn } from "./auth";
import { COLLECTION_ERRORS, MAX_LINES_PER_CARD, refuse } from "./collection";
import { takeDownArg } from "./lib/takeDownArg";
import { refuseTakeDown, watchListings } from "./listingTakeDown";
import { enqueueListingCards, listsAnywhere, listsOnMarketplaces } from "./listingOutbox";
import { deleteObject, headObject, r2Config, signedGetUrl, signedPutUrl, type R2HostStyle } from "./lib/r2";
import { copyPhotoScanValidator, photoEditCropValidator } from "./schema";
import { MAX_COPY_PHOTO_EDITS_PER_HOUR, renderStaleMs } from "./lib/photoEdit";
import { CARD_ROWS_CAP, liveCatalogPhotoUrls } from "./lib/catalogPhotoRows";
import { sharesPhotos } from "./stockPhotoConsent";
import { lenderReachesListing, pickPhotoHeir, type LenderCopy } from "./lib/listingPhotoLender";
import { isDistinctCopy } from "./lib/distinctCopies";
import { compareCopiesOldestFirst, type AgedCopy } from "./lib/listingCopyOrder";
import { hasListingCondition } from "./lib/listingReadiness";

type PhotoRow = Doc<"collectionCopyPhotos">;
type CopyRow = Doc<"collectionCopies">;

/** The listing-sized photo's long edge, in pixels (eBay recommends 1600). */
export const COPY_PHOTO_LONG_EDGE = 1600;
/** The thumbnail's long edge, in pixels. */
export const COPY_PHOTO_THUMB_EDGE = 360;
/** The listing-sized photo's largest size. */
export const MAX_COPY_PHOTO_BYTES = 3 * 1024 * 1024;
/** The thumbnail's largest size. */
export const MAX_COPY_THUMB_BYTES = 256 * 1024;
/** What the browser writes. Never SVG, never untyped. */
export const COPY_PHOTO_TYPES = ["image/jpeg", "image/webp"] as const;
/** Photo uploads (one side each) one collector may start in an hour. */
export const MAX_COPY_PHOTO_UPLOADS_PER_HOUR = 200;
/** How long an upload may stay unfinished, and a removed copy's photos wait for its Undo. */
export const PHOTO_HOLD_MS = 60 * 60 * 1000;
/** How long a signed upload URL works. */
const UPLOAD_URL_TTL_SECONDS = 5 * 60;
/** How long a signed read URL works (the redirect makes a fresh one each load). */
const READ_URL_TTL_SECONDS = 60 * 60;
/** Copies one `photosOf` call may ask about. */
export const MAX_PHOTOS_OF = 100;
/**
 * Rows read for one token, newest first. One per copy line that ever held the
 * picture (NEO-973 `passPhotosOn`), so a handful in practice.
 */
const ROWS_PER_TOKEN = 200;
/** Rows one sweep run looks at. */
const SWEEP_BATCH = 100;
/** A token: 32 lowercase hex characters (`newToken`). */
const TOKEN_RE = /^[0-9a-f]{32}$/;

const NOT_SET_UP = "Card photos aren't set up on this server yet.";

const sideValidator = v.union(v.literal("front"), v.literal("back"));
type Side = typeof sideValidator.type;
const contentTypeValidator = v.union(v.literal("image/jpeg"), v.literal("image/webp"));
const sizeValidator = v.union(v.literal("image"), v.literal("thumb"));
type Size = typeof sizeValidator.type;

export const photoUrlsValidator = v.object({ imageUrl: v.string(), thumbUrl: v.string() });
type PhotoUrls = typeof photoUrlsValidator.type;

/**
 * NEO-481 — a hand edit of one side, accepted and rendering in the background
 * ("Touching it up…"), or one whose render failed (`error`, for Try again).
 * The side's live photo stays the one shown until the new file lands. Only
 * the newest per side; `photoId` is the row `undoCopyPhotoEdit` takes once it
 * has landed.
 */
export const copyPhotoEditStateValidator = v.object({
  photoId: v.id("collectionCopyPhotos"),
  side: sideValidator,
  status: v.union(v.literal("rendering"), v.literal("failed")),
  error: v.optional(v.string()),
  turns: v.union(v.literal(0), v.literal(1), v.literal(2), v.literal(3)),
  crop: v.union(v.null(), photoEditCropValidator),
  requestedAt: v.number(),
  /** NEO-988 — an Auto crop: a failed one has no Try again, only dismiss. */
  auto: v.optional(v.boolean()),
});

/** A line's photos' URLs, with any edits (`photosOf`'s shape without the row ids). A side with no photo is absent. */
export const copyPhotosValidator = v.object({
  copyId: v.id("collectionCopies"),
  front: v.optional(photoUrlsValidator),
  back: v.optional(photoUrlsValidator),
  /** NEO-481 — edits in flight or failed, newest per side. Absent when none. */
  edits: v.optional(v.array(copyPhotoEditStateValidator)),
});

/** NEO-988 — one side as its owner reads it: the URLs, and the live row's id (an edit that landed is that row). */
const ownerPhotoValidator = v.object({ ...photoUrlsValidator.fields, photoId: v.id("collectionCopyPhotos") });
type OwnerPhoto = typeof ownerPhotoValidator.type;

/** `photosOf`'s line. Owner only: the public and lender reads stay URLs alone. */
const ownerLinePhotosValidator = v.object({
  ...copyPhotosValidator.fields,
  front: v.optional(ownerPhotoValidator),
  back: v.optional(ownerPhotoValidator),
});

/** The words for a render whose photo was removed or replaced under it. */
export const PHOTO_CHANGED_MID_RENDER =
  "This photo changed while it was being touched up. Open it again to edit the new one.";

// ───────────────────────────────────────────────────────────────────────────
// Keys, URLs and the shared pieces (also used by collection.ts,
// collectionRequests.ts, publicCollection.ts and the resets)
// ───────────────────────────────────────────────────────────────────────────

/** The R2 key of one size of a photo. Nothing in it is caller-supplied. */
export function copyPhotoObjectKey(token: string, size: Size, contentType: PhotoRow["contentType"]): string {
  return `copy-photos/${token}/${size}.${contentType === "image/webp" ? "webp" : "jpg"}`;
}

/** The photo token a `copyPhotoObjectKey` was made from, or null for another key. */
export function copyPhotoTokenOf(key: string): string | null {
  return /^copy-photos\/([^/]+)\/(?:image|thumb)\.(?:jpg|webp)$/.exec(key)?.[1] ?? null;
}

/** 128 random bits as hex. */
function newToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The page-facing URL of one size of a photo (`serveCopyPhoto` redirects it). */
export function copyPhotoReadUrl(token: string, size: Size): string {
  return readUrl(token, size);
}

function readUrl(token: string, size: Size): string {
  const site = (process.env.CONVEX_SITE_URL ?? "").replace(/\/+$/, "");
  return `${site}/copy-photo/${token}/${size}`;
}

function urlsOf(row: PhotoRow): PhotoUrls {
  return { imageUrl: readUrl(row.token, "image"), thumbUrl: readUrl(row.token, "thumb") };
}

/** The live photo rows of one line. */
async function livePhotosOf(ctx: Pick<QueryCtx, "db">, copyId: Id<"collectionCopies">): Promise<PhotoRow[]> {
  return await ctx.db
    .query("collectionCopyPhotos")
    .withIndex("by_copy_and_status", (q) => q.eq("copyId", copyId).eq("status", "live"))
    .take(2);
}

/** Whether a live photo of this line still carries `token`. */
export async function holdsLivePhoto(
  ctx: Pick<QueryCtx, "db">,
  copyId: Id<"collectionCopies">,
  token: string,
): Promise<boolean> {
  return (await livePhotosOf(ctx, copyId)).some((row) => row.token === token);
}

/** The rows that name one stored picture (NEO-973: more than one can). */
async function rowsOfToken(ctx: Pick<QueryCtx, "db">, token: string): Promise<PhotoRow[]> {
  return await ctx.db
    .query("collectionCopyPhotos")
    .withIndex("by_token", (q) => q.eq("token", token))
    .order("desc")
    .take(ROWS_PER_TOKEN);
}

/** A line's photo URLs, both sides (the owner's read and the public one). */
export async function photoUrlsOf(
  ctx: Pick<QueryCtx, "db">,
  row: Pick<CopyRow, "_id" | "hasPhotos">,
): Promise<{ front?: PhotoUrls; back?: PhotoUrls }> {
  if (!row.hasPhotos) return {};
  const out: { front?: PhotoUrls; back?: PhotoUrls } = {};
  for (const photo of await livePhotosOf(ctx, row._id)) out[photo.side] = urlsOf(photo);
  return out;
}

/**
 * NEO-500 — the live photos of a copy line by its id, the owner's only. It
 * reads the photo rows, never the copy: a sale that took a line's last copy
 * deletes the line and keeps its photos (`listingSales`), so the Pick List
 * reaches a sold copy's photos only this way. A photo of another owner's
 * line is left out, so a guessed id shows nothing.
 */
export async function ownerPhotoUrlsByCopyId(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
  copyId: Id<"collectionCopies">,
): Promise<{ front?: PhotoUrls; back?: PhotoUrls }> {
  const out: { front?: PhotoUrls; back?: PhotoUrls } = {};
  for (const photo of await livePhotosOf(ctx, copyId)) {
    if (photo.ownerId === ownerId) out[photo.side] = urlsOf(photo);
  }
  return out;
}

/** A card's own print run; a private card has none. */
async function printRunOfCard(ctx: Pick<QueryCtx, "db">, cardId: CopyRow["cardId"]): Promise<number | undefined> {
  const id = ctx.db.normalizeId("cardChecklist", cardId);
  return id === null ? undefined : (await ctx.db.get(id))?.printRun;
}

/**
 * NEO-973: the condition a copy lends photos under: a raw copy's listing
 * condition. A graded copy, a serial-numbered one (`lib/listingPhotoLender`),
 * or one with no condition, lends to nothing and passes nothing on. A 1/1 with
 * no serial number is as distinct, which only its card says: it reaches no one
 * (`cardsALenderReaches`) and finds no taker (`passPhotosOn`), as every raw
 * copy of its card is distinct too.
 */
export function lendingCondition(
  copy: Pick<CopyRow, "condition" | "grading" | "serialNumber">,
): CopyRow["condition"] {
  return copy.grading === undefined && !copy.serialNumber && hasListingCondition(copy.condition)
    ? copy.condition
    : undefined;
}

/** A copy that may lend photos: its card and its `lendingCondition`. */
export type PhotoLender = { cardId: CopyRow["cardId"]; condition: NonNullable<CopyRow["condition"]> };

/**
 * NEO-973: the cards among `lenders` where a copy outside the listed boxes
 * reaches a listing: the owner lists somewhere, and the card has boxed copies
 * of that condition with no photo of their own (`lenderReachesListing`).
 * Reads only the owner's lines and homes. A private card never lists.
 */
export async function cardsALenderReaches(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
  lenders: readonly PhotoLender[],
): Promise<Array<CopyRow["cardId"]>> {
  const catalog = lenders.filter((l) => ctx.db.normalizeId("cardChecklist", l.cardId) !== null);
  if (catalog.length === 0 || !(await listsAnywhere(ctx, ownerId))) return [];
  const homeListed = new Map<Id<"collectionContainers">, boolean>();
  const homeLists = async (homeId: Id<"collectionContainers">): Promise<boolean> => {
    let listed = homeListed.get(homeId);
    if (listed === undefined) {
      const home = await ctx.db.get(homeId);
      listed = home !== null && home.ownerId === ownerId && listsOnMarketplaces(home);
      homeListed.set(homeId, listed);
    }
    return listed;
  };
  const boxedByCard = new Map<CopyRow["cardId"], LenderCopy[]>();
  const reached = new Set<CopyRow["cardId"]>();
  for (const lender of catalog) {
    if (reached.has(lender.cardId)) continue;
    let boxed = boxedByCard.get(lender.cardId);
    if (!boxed) {
      const rows = await ctx.db
        .query("collectionCopies")
        .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", lender.cardId))
        .take(MAX_LINES_PER_CARD + 1);
      boxed = [];
      const printRun = await printRunOfCard(ctx, lender.cardId);
      for (const row of rows) {
        if (!(await homeLists(row.homeId))) continue;
        boxed.push({
          homeIsBox: true,
          distinct: isDistinctCopy({ graded: row.grading !== undefined, serialNumber: row.serialNumber, printRun }),
          graded: row.grading !== undefined,
          quantity: row.quantity,
          condition: row.condition,
          hasPhotos: row.hasPhotos === true,
          ...(row.serialNumber !== undefined ? { serialNumber: row.serialNumber } : {}),
        });
      }
      boxedByCard.set(lender.cardId, boxed);
    }
    if (lenderReachesListing(lender, boxed)) reached.add(lender.cardId);
  }
  return [...reached];
}

/**
 * NEO-432: a photo change queues the card when the copy's home lists on
 * marketplaces, the test `listingDrain.variantCopiesPage` uses. NEO-973: a
 * copy anywhere else can still supply a listing's photos, so its change queues
 * too, but only when it reaches a boxed copy with no photo of its own
 * (`cardsALenderReaches`). Any other binder or in-person box photo can't reach
 * a listing and must not show as queued on the Sync status tab.
 *
 * Only a listed copy's own change asks for a photo refresh: a lender's photo
 * never replaces a seller photo already on BSC.
 */
export async function queueIfHomeLists(
  ctx: MutationCtx,
  ownerId: string,
  copy: Pick<CopyRow, "cardId" | "homeId" | "condition" | "grading" | "serialNumber">,
): Promise<void> {
  const home = await ctx.db.get(copy.homeId);
  if (!home || home.ownerId !== ownerId) return;
  const lists = listsOnMarketplaces(home);
  if (!lists) {
    const condition = lendingCondition(copy);
    if (condition === undefined) return;
    if ((await cardsALenderReaches(ctx, ownerId, [{ cardId: copy.cardId, condition }])).length === 0) return;
  }
  // NEO-481: every caller here changed a photo, so a listed copy's row is
  // flagged for a photo refresh: BSC re-uploads even over a seller photo it
  // already has.
  await enqueueListingCards(ctx, { ownerId, cardIds: [copy.cardId], ...(lists ? { refreshPhotos: true } : {}) });
}

/**
 * Delete photo rows now, and their objects in the background. NEO-973: a
 * picture another row still names (a sold copy's, passed on) keeps its files.
 */
async function deletePhotoRows(ctx: MutationCtx, rows: readonly PhotoRow[]): Promise<void> {
  if (rows.length === 0) return;
  const tokens = new Map<string, PhotoRow["contentType"]>();
  for (const row of rows) {
    tokens.set(row.token, row.contentType);
    await ctx.db.delete(row._id);
  }
  const keys: string[] = [];
  for (const [token, contentType] of tokens) {
    const kept = await ctx.db
      .query("collectionCopyPhotos")
      .withIndex("by_token", (q) => q.eq("token", token))
      .first();
    if (kept) continue;
    keys.push(copyPhotoObjectKey(token, "image", contentType));
    keys.push(copyPhotoObjectKey(token, "thumb", contentType));
  }
  if (keys.length > 0) await ctx.scheduler.runAfter(0, internal.copyPhotos.deleteObjects, { keys });
}

/**
 * A copy line is going away for good (a withdraw): delete its photos.
 * Cheap for a line with none.
 */
export async function dropPhotos(ctx: MutationCtx, row: Pick<CopyRow, "_id" | "hasPhotos">): Promise<void> {
  if (!row.hasPhotos) return;
  await deletePhotoRows(ctx, await livePhotosOf(ctx, row._id));
}

/**
 * A copy line is being removed by its owner: keep its photos for an hour so
 * the Undo can put them back. Returns their ids for the removed payload.
 */
export async function detachPhotos(
  ctx: MutationCtx,
  row: Pick<CopyRow, "_id" | "hasPhotos">,
): Promise<Array<Id<"collectionCopyPhotos">> | undefined> {
  if (!row.hasPhotos) return undefined;
  const photos = await livePhotosOf(ctx, row._id);
  if (photos.length === 0) return undefined;
  const now = Date.now();
  for (const photo of photos) await ctx.db.patch(photo._id, { status: "detached", since: now });
  return photos.map((photo) => photo._id);
}

const PHOTOS_ALREADY_BACK = "Those photos are already back on a line, so there's nothing to undo.";

/**
 * The Undo of a remove: put the caller's detached photos onto the restored
 * line. One already swept, not the caller's, pending or replaced is skipped.
 * One of the caller's that is already live means this Undo already ran (a
 * double click, a retried request) or was forged: that is refused, and the
 * throw takes the line just put back with it, so a replay writes nothing.
 * NEO-973: a photo that went on to another line when this one left comes back
 * off it (`takeBackPassedOn`). Returns whether any went back.
 */
export async function reattachPhotos(
  ctx: MutationCtx,
  ownerId: string,
  photoIds: ReadonlyArray<Id<"collectionCopyPhotos">>,
  copyId: Id<"collectionCopies">,
): Promise<boolean> {
  const seen = new Set<Side>();
  /** The removed line's ids, as the reattached photos named it. */
  const from = new Set<Id<"collectionCopies">>();
  const tokens: string[] = [];
  const now = Date.now();
  for (const id of photoIds.slice(0, 2)) {
    const photo = await ctx.db.get(id);
    if (!photo || photo.ownerId !== ownerId) continue;
    if (photo.status === "live") refuse(COLLECTION_ERRORS.invalid, PHOTOS_ALREADY_BACK);
    if (photo.status !== "detached" || seen.has(photo.side)) continue;
    seen.add(photo.side);
    from.add(photo.copyId);
    tokens.push(photo.token);
    await ctx.db.patch(photo._id, { copyId, status: "live", since: now });
  }
  if (seen.size > 0) {
    await ctx.db.patch(copyId, { hasPhotos: true });
    // NEO-976: stock photos made from the removed line are of this one now.
    for (const oldId of from) {
      const stock = await ctx.db
        .query("catalogCardPhotos")
        .withIndex("by_copy", (q) => q.eq("copyId", oldId))
        .take(CARD_ROWS_CAP);
      for (const row of stock) await ctx.db.patch(row._id, { copyId });
    }
    await takeBackPassedOn(ctx, ownerId, tokens, copyId);
  }
  return seen.size > 0;
}

// ───────────────────────────────────────────────────────────────────────────
// NEO-973: passing a departed copy's photos on
// ───────────────────────────────────────────────────────────────────────────

/** A photographed line a write may have taken away, as it last stood. */
export type DepartedPhotoCopy = AgedCopy & {
  copyId: Id<"collectionCopies">;
  homeId: Id<"collectionContainers">;
  cardId: CopyRow["cardId"];
  /** Its `lendingCondition`: a graded or serial-numbered line, or one with none, passes nothing on. */
  condition: NonNullable<CopyRow["condition"]>;
};

/**
 * A photographed line sold or was removed: give its photos to the boxed copy of
 * the card that now has none to show (`lib/listingPhotoLender.pickPhotoHeir`),
 * in this same transaction, so a sync never sees the gap. The departed line's
 * own rows stay as they are (the Pick List reads a sold copy's by its id; the
 * Undo of a remove reattaches them), and the new rows share their files.
 *
 * Call AFTER every line of the write is deleted or lowered: a line still there
 * is not departed, and none that is going takes photos. Where several lines of
 * one card and condition went at once, the one whose photos the listing showed
 * gives them (a listed box's first, else the oldest). Returns the cards whose
 * copy took photos, for the caller to queue; no photo refresh, since the
 * picture is the same.
 */
export async function passPhotosOn(
  ctx: MutationCtx,
  ownerId: string,
  departed: readonly DepartedPhotoCopy[],
): Promise<Array<CopyRow["cardId"]>> {
  const groups = new Map<string, DepartedPhotoCopy[]>();
  for (const line of departed) {
    if (await ctx.db.get(line.copyId)) continue;
    const key = `${line.cardId}|${line.condition}`;
    const group = groups.get(key);
    if (group) group.push(line);
    else groups.set(key, [line]);
  }
  if (groups.size === 0) return [];
  const listed = new Map<Id<"collectionContainers">, boolean>();
  const homeLists = async (homeId: Id<"collectionContainers">): Promise<boolean> => {
    let lists = listed.get(homeId);
    if (lists === undefined) {
      const home = await ctx.db.get(homeId);
      lists = home !== null && home.ownerId === ownerId && listsOnMarketplaces(home);
      listed.set(homeId, lists);
    }
    return lists;
  };
  const took: Array<CopyRow["cardId"]> = [];
  for (const group of groups.values()) {
    const { cardId, condition } = group[0];
    const lines = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
      .take(MAX_LINES_PER_CARD + 1);
    const printRun = await printRunOfCard(ctx, cardId);
    const left = [];
    for (const row of lines) {
      left.push({
        distinct: isDistinctCopy({ graded: row.grading !== undefined, serialNumber: row.serialNumber, printRun }),
        copyId: row._id,
        homeId: row.homeId,
        ...(row.acquiredOn !== undefined ? { acquiredOn: row.acquiredOn } : {}),
        creationTime: row._creationTime,
        homeIsBox: await homeLists(row.homeId),
        graded: row.grading !== undefined,
        quantity: row.quantity,
        condition: row.condition,
        hasPhotos: row.hasPhotos === true,
        ...(row.serialNumber !== undefined ? { serialNumber: row.serialNumber } : {}),
      });
    }
    const heir = pickPhotoHeir(left, condition);
    if (heir === null) continue;
    const donors: Array<{ line: DepartedPhotoCopy; boxed: boolean }> = [];
    for (const line of group) donors.push({ line, boxed: await homeLists(line.homeId) });
    donors.sort((a, b) => Number(b.boxed) - Number(a.boxed) || compareCopiesOldestFirst(a.line, b.line));
    for (const { line } of donors) {
      // A sold line's rows stay live; a removed line's were just detached.
      const photos: PhotoRow[] = [];
      for (const status of ["live", "detached"] as const) {
        const rows = await ctx.db
          .query("collectionCopyPhotos")
          .withIndex("by_copy_and_status", (q) => q.eq("copyId", line.copyId).eq("status", status))
          .take(2);
        photos.push(...rows.filter((row) => row.ownerId === ownerId));
      }
      if (photos.length === 0) continue;
      const now = Date.now();
      for (const photo of photos) {
        // No `scan`: it is not this copy's own scan, so it is never offered as one (NEO-976).
        await ctx.db.insert("collectionCopyPhotos", {
          ownerId,
          copyId: heir,
          side: photo.side,
          token: photo.token,
          contentType: photo.contentType,
          imageBytes: photo.imageBytes,
          thumbBytes: photo.thumbBytes,
          status: "live",
          since: now,
          source: "passedOn",
          // An admin's "no" as a stock photo goes with the picture.
          ...(photo.stockRejected ? { stockRejected: true as const } : {}),
        });
      }
      await ctx.db.patch(heir, { hasPhotos: true });
      took.push(cardId);
      break;
    }
  }
  return took;
}

/**
 * NEO-973: the cards of the lines that hold a picture passed on from these
 * removed photos: the ones the Undo (`takeBackPassedOn`) would take it from.
 */
export async function passedOnCardIds(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
  photoIds: ReadonlyArray<Id<"collectionCopyPhotos">>,
): Promise<Array<CopyRow["cardId"]>> {
  const cardIds = new Set<CopyRow["cardId"]>();
  for (const id of photoIds) {
    const photo = await ctx.db.get(id);
    if (!photo || photo.ownerId !== ownerId) continue;
    for (const row of await rowsOfToken(ctx, photo.token)) {
      if (row.source !== "passedOn" || row.status !== "live" || row.ownerId !== ownerId) continue;
      const holder = await ctx.db.get(row.copyId);
      if (holder && holder.ownerId === ownerId) cardIds.add(holder.cardId);
    }
  }
  return [...cardIds];
}

/**
 * The Undo of a remove, the other half: the pictures that are back on their own
 * line come off the lines they were passed on to. Only untouched ones: a row
 * the collector has replaced, edited or removed is no longer a live `passedOn`
 * row, one with an edit still rendering stays, and any photo they added
 * themselves is left alone. A sold line keeps its own (the Pick List shows it).
 */
async function takeBackPassedOn(
  ctx: MutationCtx,
  ownerId: string,
  tokens: readonly string[],
  restoredTo: Id<"collectionCopies">,
): Promise<void> {
  const taken = new Map<Id<"collectionCopies">, PhotoRow[]>();
  for (const token of tokens) {
    for (const row of await rowsOfToken(ctx, token)) {
      if (row.source !== "passedOn" || row.status !== "live") continue;
      if (row.ownerId !== ownerId || row.copyId === restoredTo) continue;
      const rows = taken.get(row.copyId);
      if (rows) rows.push(row);
      else taken.set(row.copyId, [row]);
    }
  }
  const cardIds: Array<CopyRow["cardId"]> = [];
  for (const [copyId, rows] of taken) {
    const holder = await ctx.db.get(copyId);
    if (!holder) continue;
    const rendering = new Set(
      (await pendingEditRowsOf(ctx, copyId))
        .filter((row) => isRendering(row, Date.now()))
        .map((row) => row.side),
    );
    const back = rows.filter((row) => !rendering.has(row.side));
    if (back.length === 0) continue;
    await deletePhotoRows(ctx, back);
    if ((await livePhotosOf(ctx, copyId)).length === 0) await ctx.db.patch(copyId, { hasPhotos: undefined });
    cardIds.push(holder.cardId);
  }
  await enqueueListingCards(ctx, { ownerId, cardIds });
}

/** Every one of an owner's photos, any status (the per-account test reset). */
export async function dropOwnerPhotos(ctx: MutationCtx, ownerId: string): Promise<number> {
  const rows = await ctx.db
    .query("collectionCopyPhotos")
    .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
    .collect();
  await deletePhotoRows(ctx, rows);
  return rows.length;
}

/** One batch of every collector's photos, any status (the global reset). */
export async function drainPhotos(ctx: MutationCtx, batch: number): Promise<number> {
  const rows = await ctx.db.query("collectionCopyPhotos").take(batch);
  await deletePhotoRows(ctx, rows);
  return rows.length;
}

// ───────────────────────────────────────────────────────────────────────────
// Upload
// ───────────────────────────────────────────────────────────────────────────

/** Step 1, the database half: check, cap and write the pending row. */
export const reserveUpload = internalMutation({
  args: {
    ownerId: v.string(),
    copyId: v.id("collectionCopies"),
    side: sideValidator,
    contentType: contentTypeValidator,
    imageBytes: v.number(),
    thumbBytes: v.number(),
    /** NEO-427: a scanned pair's photo, outside the hourly cap. Internal callers only (`startUpload` never passes it). */
    source: v.optional(v.literal("intake")),
    /** NEO-481: the scan an intake photo was made from (server-only; `attachIntakePhotos`). */
    scan: v.optional(copyPhotoScanValidator),
  },
  returns: v.object({ photoId: v.id("collectionCopyPhotos"), token: v.string() }),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.copyId);
    if (!row || row.ownerId !== args.ownerId) {
      refuse(COLLECTION_ERRORS.notFound, "That copy isn't in your collection.");
    }
    for (const [bytes, max] of [
      [args.imageBytes, MAX_COPY_PHOTO_BYTES],
      [args.thumbBytes, MAX_COPY_THUMB_BYTES],
    ] as const) {
      if (!Number.isInteger(bytes) || bytes < 1 || bytes > max) {
        refuse(COLLECTION_ERRORS.invalid, "That photo is too big. Add it again.");
      }
    }
    const now = Date.now();
    if (args.source === undefined) {
      const recent = await ctx.db
        .query("collectionCopyPhotos")
        .withIndex("by_owner_and_source", (q) =>
          q.eq("ownerId", args.ownerId).eq("source", undefined).gt("_creationTime", now - PHOTO_HOLD_MS),
        )
        .take(MAX_COPY_PHOTO_UPLOADS_PER_HOUR);
      if (recent.length >= MAX_COPY_PHOTO_UPLOADS_PER_HOUR) {
        refuse(COLLECTION_ERRORS.limit, "That's a lot of photos for one hour. Try again a little later.");
      }
    }
    const token = newToken();
    const photoId = await ctx.db.insert("collectionCopyPhotos", {
      ownerId: args.ownerId,
      copyId: args.copyId,
      side: args.side,
      token,
      contentType: args.contentType,
      imageBytes: args.imageBytes,
      thumbBytes: args.thumbBytes,
      status: "pending",
      since: now,
      ...(args.source ? { source: args.source } : {}),
      ...(args.scan ? { scan: args.scan } : {}),
    });
    return { photoId, token };
  },
});

/**
 * Start putting a photo on one side of a copy line. Returns two upload URLs
 * (PUT, exactly `imageBytes` / `thumbBytes` of `contentType`); then call
 * `finishUpload`.
 *
 * NEO-466: also two retry URLs for the same objects, signed on the bucket's
 * virtual-hosted host, so a browser retrying a stalled PUT opens a fresh
 * connection instead of reusing a pooled socket that swallowed the first try.
 * Optional: absent when the bucket has no virtual-hosted address (and an older
 * client ignores them; Convex deploys before the SPA).
 */
export const startUpload = action({
  args: {
    copyId: v.id("collectionCopies"),
    side: sideValidator,
    contentType: contentTypeValidator,
    imageBytes: v.number(),
    thumbBytes: v.number(),
  },
  returns: v.object({
    photoId: v.id("collectionCopyPhotos"),
    imageUploadUrl: v.string(),
    thumbUploadUrl: v.string(),
    imageRetryUploadUrl: v.optional(v.string()),
    thumbRetryUploadUrl: v.optional(v.string()),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{
    photoId: Id<"collectionCopyPhotos">;
    imageUploadUrl: string;
    thumbUploadUrl: string;
    imageRetryUploadUrl?: string;
    thumbRetryUploadUrl?: string;
  }> => {
    const ownerId = await requireSignedIn(ctx);
    const config = r2Config();
    if (!config) refuse(COLLECTION_ERRORS.invalid, NOT_SET_UP);
    const { photoId, token }: { photoId: Id<"collectionCopyPhotos">; token: string } = await ctx.runMutation(
      internal.copyPhotos.reserveUpload,
      { ownerId, ...args },
    );
    const put = (size: Size, bytes: number, hostStyle: R2HostStyle) =>
      signedPutUrl(
        config,
        copyPhotoObjectKey(token, size, args.contentType),
        args.contentType,
        bytes,
        UPLOAD_URL_TTL_SECONDS,
        hostStyle,
      );
    const [imageUploadUrl, thumbUploadUrl] = await Promise.all([
      put("image", args.imageBytes, "path"),
      put("thumb", args.thumbBytes, "path"),
    ]);
    if (!config.virtualBase) return { photoId, imageUploadUrl, thumbUploadUrl };
    const [imageRetryUploadUrl, thumbRetryUploadUrl] = await Promise.all([
      put("image", args.imageBytes, "virtual"),
      put("thumb", args.thumbBytes, "virtual"),
    ]);
    return { photoId, imageUploadUrl, thumbUploadUrl, imageRetryUploadUrl, thumbRetryUploadUrl };
  },
});

type PendingUpload = {
  token: string;
  contentType: PhotoRow["contentType"];
  imageBytes: number;
  thumbBytes: number;
};

/** The caller's pending upload, for `finishUpload`. */
export const pendingUpload = internalQuery({
  args: { ownerId: v.string(), photoId: v.id("collectionCopyPhotos") },
  returns: v.union(
    v.null(),
    v.object({ token: v.string(), contentType: contentTypeValidator, imageBytes: v.number(), thumbBytes: v.number() }),
  ),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.photoId);
    if (!row || row.ownerId !== args.ownerId || row.status !== "pending") return null;
    // NEO-481: an edit row is finished by its render (`commitEditedPhoto`), never by a client.
    if (row.source === "edit") return null;
    return { token: row.token, contentType: row.contentType, imageBytes: row.imageBytes, thumbBytes: row.thumbBytes };
  },
});

/** Step 3, the database half: the pending row goes live on its copy. */
export const commitUpload = internalMutation({
  args: { ownerId: v.string(), photoId: v.id("collectionCopyPhotos") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const photo = await ctx.db.get(args.photoId);
    if (!photo || photo.ownerId !== args.ownerId || photo.status !== "pending" || photo.source === "edit") {
      refuse(COLLECTION_ERRORS.notFound, "That photo upload ran out of time. Add it again.");
    }
    const copy = await ctx.db.get(photo.copyId);
    if (!copy || copy.ownerId !== args.ownerId) {
      await deletePhotoRows(ctx, [photo]);
      return null;
    }
    // The side's old photo stops being served now, but its row (and files)
    // wait an hour for the sweep: deleting it at once would let a loop of
    // replacements slip under the hourly cap, and a still-valid upload URL
    // could write files no row owns.
    const now = Date.now();
    const old = (await livePhotosOf(ctx, copy._id)).filter((row) => row.side === photo.side);
    // NEO-427: a scanner photo never replaces a live one. The collector's stands.
    // NEO-973: one passed on from a departed copy is not this line's own, so
    // the line's scan does take its place.
    if (photo.source === "intake" && old.some((row) => row.source !== "passedOn")) {
      await deletePhotoRows(ctx, [photo]);
      return null;
    }
    for (const row of old) await ctx.db.patch(row._id, { status: "replaced", since: now });
    await ctx.db.patch(photo._id, { status: "live", since: now });
    await dropAutoCrops(ctx, copy._id, photo.side);
    if (!copy.hasPhotos) await ctx.db.patch(copy._id, { hasPhotos: true });
    // NEO-415: a card-level listing shows the copy's photos, so a photo
    // change queues the card on every listing platform, but only when the
    // photo can reach a listing (NEO-432 and NEO-973, `queueIfHomeLists`).
    // Intake's "Done adding photos" lands here too.
    await queueIfHomeLists(ctx, args.ownerId, copy);
    // NEO-976: a photo added by hand is offered as a stock photo, to wait for an
    // admin. Scheduled, so the upload never fails because of the offer. A scan
    // is offered once its pair records the side (`recordIntakePhotoSide`).
    if (photo.source === undefined && (await sharesPhotos(ctx, args.ownerId))) {
      await ctx.scheduler.runAfter(0, internal.stockPhotoOffers.offerPhotos, {
        photos: [{ photoId: photo._id, source: "handPhoto", goesLive: false }],
        offeredAt: Date.now(),
      });
    }
    return null;
  },
});

/**
 * Finish a photo upload once both files are in: checks R2 has each at its
 * signed size and type, then puts the photo on its side of the copy
 * (replacing the side's old one).
 */
export const finishUpload = action({
  args: { photoId: v.id("collectionCopyPhotos") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const ownerId = await requireSignedIn(ctx);
    const config = r2Config();
    if (!config) refuse(COLLECTION_ERRORS.invalid, NOT_SET_UP);
    const pending: PendingUpload | null = await ctx.runQuery(internal.copyPhotos.pendingUpload, {
      ownerId,
      photoId: args.photoId,
    });
    if (!pending) refuse(COLLECTION_ERRORS.notFound, "That photo upload ran out of time. Add it again.");
    // Both HEADs at once (NEO-466): they are independent, and this wait sits
    // inside the collector's "Saving..." budget.
    const files = [
      ["image", pending.imageBytes],
      ["thumb", pending.thumbBytes],
    ] as const;
    const heads = await Promise.all(
      files.map(([size]) => headObject(config, copyPhotoObjectKey(pending.token, size, pending.contentType))),
    );
    files.forEach(([, bytes], i) => {
      const head = heads[i];
      if (!head || head.bytes !== bytes || head.contentType !== pending.contentType) {
        refuse(COLLECTION_ERRORS.invalid, "That photo didn't finish uploading. Try adding it again.");
      }
    });
    await ctx.runMutation(internal.copyPhotos.commitUpload, { ownerId, photoId: args.photoId });
    return null;
  },
});

/** Take the photo off one side of a copy line, and delete its files. */
export const remove = mutation({
  args: {
    copyId: v.id("collectionCopies"),
    side: sideValidator,
    takeDown: takeDownArg,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const row = await ctx.db.get(args.copyId);
    if (!row || row.ownerId !== ownerId) {
      refuse(COLLECTION_ERRORS.notFound, "That copy isn't in your collection.");
    }
    const photos = await livePhotosOf(ctx, row._id);
    const gone = photos.filter((photo) => photo.side === args.side);
    const watch = gone.length > 0 ? await watchListings(ctx, ownerId, [row.cardId], args.takeDown) : null;
    await deletePhotoRows(ctx, gone);
    if (gone.length > 0) await dropAutoCrops(ctx, row._id, args.side);
    if (photos.length === gone.length && row.hasPhotos) {
      await ctx.db.patch(row._id, { hasPhotos: undefined });
    }
    if (gone.length > 0) {
      await queueIfHomeLists(ctx, ownerId, row);
    }
    await refuseTakeDown(watch);
    return null;
  },
});

/** Trade a line's front and back photos (one side alone moves to the other). */
export const swap = mutation({
  args: { copyId: v.id("collectionCopies") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const row = await ctx.db.get(args.copyId);
    if (!row || row.ownerId !== ownerId) {
      refuse(COLLECTION_ERRORS.notFound, "That copy isn't in your collection.");
    }
    const photos = await livePhotosOf(ctx, row._id);
    for (const photo of photos) {
      await ctx.db.patch(photo._id, { side: photo.side === "front" ? "back" : "front" });
    }
    // NEO-988: an Auto crop's chip and note travel with the photo they are about.
    for (const edit of await pendingAutoCropsOf(ctx, row._id)) {
      await ctx.db.patch(edit._id, { side: edit.side === "front" ? "back" : "front" });
    }
    if (photos.length > 0) {
      await queueIfHomeLists(ctx, ownerId, row);
    }
    return null;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// NEO-481: hand edits (turn + crop). `photoEdits.ts` drives these; the rows
// live here so every photo write stays in this module.
//
// An edit is a NEW row (`source: "edit"`) with a new token, reserved when the
// collector saves (`reserveEditPhoto`, carrying `pendingEdit`), filled in the
// background by the render, and made live by `commitEditedPhoto`, which
// retires the row it was made from to `replaced`: the hour the sweep gives a
// replaced row is Undo's window (`undoEditedPhoto`). `scan` is carried onto
// every edit's row (an Auto crop marks it `storedOnly`, NEO-988), and (NEO-976)
// a landed edit takes `stockRejected` from the photo it replaces.
// ───────────────────────────────────────────────────────────────────────────

/** Pending edit rows of one line, oldest first; the newest 20 pending rows are read. */
async function pendingEditRowsOf(ctx: Pick<QueryCtx, "db">, copyId: Id<"collectionCopies">): Promise<PhotoRow[]> {
  const rows = await ctx.db
    .query("collectionCopyPhotos")
    .withIndex("by_copy_and_status", (q) => q.eq("copyId", copyId).eq("status", "pending"))
    // Newest first, so failed rows waiting for the sweep never hide a newer one.
    .order("desc")
    .take(20);
  return rows.reverse().filter((row) => row.source === "edit" && row.pendingEdit !== undefined);
}

/** NEO-988 — this line's Auto crops not yet landed, rendering and failed. */
async function pendingAutoCropsOf(
  ctx: Pick<QueryCtx, "db">,
  copyId: Id<"collectionCopies">,
): Promise<PhotoRow[]> {
  return (await pendingEditRowsOf(ctx, copyId)).filter((row) => row.pendingEdit?.auto);
}

/**
 * NEO-988 — a side's photo was replaced or removed: its Auto crop's note goes,
 * and one still rendering is let go (`photoEditRows.autoCropWanted` finds it
 * so, pays for nothing more and settles its ticket), so neither holds the new
 * photo.
 */
async function dropAutoCrops(
  ctx: MutationCtx,
  copyId: Id<"collectionCopies">,
  side: Side,
): Promise<void> {
  for (const row of await pendingAutoCropsOf(ctx, copyId)) {
    if (row.side === side) await ctx.db.patch(row._id, { pendingEdit: undefined });
  }
}

/** An edit whose render is still on its way (not failed, not stale). */
function isRendering(row: PhotoRow, now: number): boolean {
  return (
    row.pendingEdit?.status === "rendering" && now - row.pendingEdit.requestedAt < renderStaleMs(row.pendingEdit)
  );
}

/** The newest edit in flight or failed per side, for the owner's read. */
async function editStatesOf(
  ctx: Pick<QueryCtx, "db">,
  copyId: Id<"collectionCopies">,
): Promise<Array<typeof copyPhotoEditStateValidator.type>> {
  const newest = new Map<Side, PhotoRow>();
  for (const row of await pendingEditRowsOf(ctx, copyId)) newest.set(row.side, row);
  return [...newest.values()].map((row) => {
    const edit = row.pendingEdit!;
    return {
      photoId: row._id,
      side: row.side,
      status: edit.status,
      ...(edit.error !== undefined ? { error: edit.error } : {}),
      turns: edit.turns,
      crop: edit.crop,
      requestedAt: edit.requestedAt,
      ...(edit.auto ? { auto: true } : {}),
    };
  });
}

/** NEO-988 — the caller's live photos of a line, front first: at least one, or a refusal. */
export async function requireLivePhotos(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
  copyId: Id<"collectionCopies">,
): Promise<PhotoRow[]> {
  const copy = await ctx.db.get(copyId);
  if (!copy || copy.ownerId !== ownerId) refuse(COLLECTION_ERRORS.notFound, "That copy isn't in your collection.");
  const photos = await livePhotosOf(ctx, copyId);
  if (photos.length === 0) refuse(COLLECTION_ERRORS.notFound, "There's no photo on this copy to crop.");
  return [...photos].sort((a, b) => Number(a.side === "back") - Number(b.side === "back"));
}

/** The caller's live photo on one side of a line, or a refusal in the collector's words. */
export async function requireLivePhoto(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
  copyId: Id<"collectionCopies">,
  side: Side,
): Promise<{ copy: CopyRow; photo: PhotoRow }> {
  const copy = await ctx.db.get(copyId);
  if (!copy || copy.ownerId !== ownerId) refuse(COLLECTION_ERRORS.notFound, "That copy isn't in your collection.");
  const photo = (await livePhotosOf(ctx, copyId)).find((row) => row.side === side);
  if (!photo) refuse(COLLECTION_ERRORS.notFound, "There's no photo on that side to edit.");
  return { copy, photo };
}

/**
 * Reserve an edit of one side's live photo: the token check, one edit at a
 * time per side, the hourly edit cap, then the pending row. The live row
 * must still carry `expectToken`, so an edit of a photo replaced meanwhile is
 * refused before any render. An edit still rendering (and not stale) holds
 * the side; a failed one does not, and stays (unshown once superseded) until
 * the sweep, so the cap still counts it.
 */
export async function reserveEditPhoto(
  ctx: MutationCtx,
  args: {
    ownerId: string;
    copyId: Id<"collectionCopies">;
    side: Side;
    expectToken: string;
    pendingEdit: NonNullable<PhotoRow["pendingEdit"]>;
  },
): Promise<{ photoId: Id<"collectionCopyPhotos">; token: string; live: PhotoRow }> {
  const { photo: live } = await requireLivePhoto(ctx, args.ownerId, args.copyId, args.side);
  if (live.token !== args.expectToken) {
    refuse(COLLECTION_ERRORS.invalid, "This photo changed since you opened it. Open it again to edit the new one.");
  }
  const now = Date.now();
  for (const row of await pendingEditRowsOf(ctx, args.copyId)) {
    if (row.side !== args.side) continue;
    if (isRendering(row, now)) {
      refuse(COLLECTION_ERRORS.invalid, "Your last change to this photo is still being made. Give it a moment.");
    }
    // NEO-988: a newer edit supersedes a failed Auto crop, so its note can't
    // come back once this one lands (Auto crop again is the retry).
    if (row.pendingEdit?.auto && row.pendingEdit.status === "failed") {
      await ctx.db.patch(row._id, { pendingEdit: undefined });
    }
  }
  const recent = await ctx.db
    .query("collectionCopyPhotos")
    .withIndex("by_owner_and_source", (q) =>
      q.eq("ownerId", args.ownerId).eq("source", "edit").gt("_creationTime", now - PHOTO_HOLD_MS),
    )
    .take(MAX_COPY_PHOTO_EDITS_PER_HOUR);
  if (recent.length >= MAX_COPY_PHOTO_EDITS_PER_HOUR) {
    refuse(COLLECTION_ERRORS.limit, "That's a lot of photo edits for one hour. Try again a little later.");
  }
  const token = newToken();
  const photoId = await ctx.db.insert("collectionCopyPhotos", {
    ownerId: args.ownerId,
    copyId: args.copyId,
    side: args.side,
    token,
    // Placeholders until the render reports its files (`commitEditedPhoto`).
    contentType: "image/jpeg",
    imageBytes: 0,
    thumbBytes: 0,
    status: "pending",
    since: now,
    source: "edit",
    // NEO-988: an Auto crop is made from the stored photo, so it and the hand
    // edits after it start from that, never from the scan's original.
    ...(live.scan ? { scan: args.pendingEdit.auto ? { ...live.scan, storedOnly: true as const } : live.scan } : {}),
    pendingEdit: args.pendingEdit,
  });
  return { photoId, token, live };
}

/**
 * The render's files are in R2: the edit row goes live in place of the row
 * whose token is `expectToken`, on whichever side that row sits NOW (a swap
 * during the render lands on the right side). If no live row carries that
 * token any more (the photo was removed or replaced meanwhile), nothing is
 * written and the reason comes back: the caller records it on the edit row,
 * which the sweep removes with its files. This is the edit's way past the "a
 * scanner photo never replaces a live one" guard, which stays keyed on
 * `source === "intake"`. Every check runs before the first write. On success,
 * returns the row the edit replaced (Undo's target).
 */
export async function commitEditedPhoto(
  ctx: MutationCtx,
  args: {
    ownerId: string;
    photoId: Id<"collectionCopyPhotos">;
    expectToken: string;
    contentType: PhotoRow["contentType"];
    imageBytes: number;
    thumbBytes: number;
  },
): Promise<{ ok: true; previousPhotoId: Id<"collectionCopyPhotos"> } | { ok: false; error: string }> {
  const photo = await ctx.db.get(args.photoId);
  if (!photo || photo.ownerId !== args.ownerId || photo.status !== "pending" || photo.source !== "edit") {
    return { ok: false, error: "That edit ran out of time. Open the photo and try again." };
  }
  for (const [bytes, max] of [
    [args.imageBytes, MAX_COPY_PHOTO_BYTES],
    [args.thumbBytes, MAX_COPY_THUMB_BYTES],
  ] as const) {
    if (!Number.isInteger(bytes) || bytes < 1 || bytes > max) {
      return { ok: false, error: "That edit came out too big to keep. Try a smaller crop." };
    }
  }
  const copy = await ctx.db.get(photo.copyId);
  // NEO-973: the token may name other lines' rows too; this line's is the one edited.
  const live = (await rowsOfToken(ctx, args.expectToken)).find(
    (row) => row.copyId === photo.copyId && row.status === "live",
  );
  if (!copy || copy.ownerId !== args.ownerId || !live) {
    return { ok: false, error: PHOTO_CHANGED_MID_RENDER };
  }
  const now = Date.now();
  await ctx.db.patch(live._id, { status: "replaced", since: now });
  await ctx.db.patch(photo._id, {
    status: "live",
    side: live.side,
    since: now,
    // Undo's target, cleared by the Undo so an edit is undone once (`undoEditedPhoto`).
    replacesPhotoId: live._id,
    contentType: args.contentType,
    imageBytes: args.imageBytes,
    thumbBytes: args.thumbBytes,
    pendingEdit: undefined,
    // NEO-976: rejected, or a rejection undone, as of now.
    stockRejected: live.stockRejected,
  });
  await repointStockPhotos(ctx, copy._id, live._id, photo._id);
  if (!copy.hasPhotos) await ctx.db.patch(copy._id, { hasPhotos: true });
  // Listings follow the new file, and only now that it exists.
  await queueIfHomeLists(ctx, args.ownerId, copy);
  return { ok: true, previousPhotoId: live._id };
}

/**
 * NEO-976 — stock photos made from `from` name `to` instead: the row an edit
 * replaced is swept within the hour, and one still waiting for an admin would
 * look as if its photo were gone. One still rendering is left: its commit sees
 * the change and starts again from the new picture.
 */
async function repointStockPhotos(
  ctx: MutationCtx,
  copyId: Id<"collectionCopies">,
  from: Id<"collectionCopyPhotos">,
  to: Id<"collectionCopyPhotos">,
): Promise<void> {
  const made = await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_copy", (q) => q.eq("copyId", copyId))
    .take(CARD_ROWS_CAP);
  for (const row of made) {
    if (row.copyPhotoId === from && row.status !== "pending") await ctx.db.patch(row._id, { copyPhotoId: to });
  }
}

/**
 * The Undo of an edit, inside the hour its replaced row lives: the edit row
 * goes back to `replaced` and the row it replaced (`replacesPhotoId`) comes
 * back live, on the side the edit sits now. The edit row's pointer is cleared
 * with it, so an undone edit can't be undone again (no toggling forever). It
 * keeps `undoneToPhotoId` instead, which only a queued stock photo offer
 * follows (`catalogPhotos.currentCopyPhoto`).
 * Refused once anything else changed that side, or the replaced row is gone.
 */
export async function undoEditedPhoto(
  ctx: MutationCtx,
  args: { ownerId: string; copyId: Id<"collectionCopies">; photoId: Id<"collectionCopyPhotos"> },
): Promise<null> {
  const nothing = () =>
    refuse(COLLECTION_ERRORS.invalid, "That edit can't be undone any more. Edit the photo again instead.");
  const copy = await ctx.db.get(args.copyId);
  if (!copy || copy.ownerId !== args.ownerId) refuse(COLLECTION_ERRORS.notFound, "That copy isn't in your collection.");
  const edited = await ctx.db.get(args.photoId);
  if (!edited || edited.ownerId !== args.ownerId || edited.copyId !== copy._id) return nothing();
  if (edited.status !== "live" || edited.source !== "edit" || !edited.replacesPhotoId) return nothing();
  const previous = await ctx.db.get(edited.replacesPhotoId);
  if (!previous || previous.status !== "replaced" || previous.copyId !== copy._id || previous.ownerId !== args.ownerId) {
    return nothing();
  }
  const now = Date.now();
  await ctx.db.patch(edited._id, {
    status: "replaced",
    since: now,
    replacesPhotoId: undefined,
    undoneToPhotoId: previous._id,
  });
  await ctx.db.patch(previous._id, {
    status: "live",
    side: edited.side,
    since: now,
    // NEO-976: rejected, or a rejection undone, since the edit.
    stockRejected: edited.stockRejected,
  });
  await repointStockPhotos(ctx, copy._id, edited._id, previous._id);
  await queueIfHomeLists(ctx, args.ownerId, copy);
  return null;
}

/** The render failed: the row keeps the edit and says why, for Try again. The live photo is untouched. */
export async function failEditedPhoto(
  ctx: MutationCtx,
  photoId: Id<"collectionCopyPhotos">,
  error: string,
): Promise<void> {
  const photo = await ctx.db.get(photoId);
  if (!photo || photo.status !== "pending" || photo.source !== "edit" || !photo.pendingEdit) return;
  await ctx.db.patch(photo._id, { pendingEdit: { ...photo.pendingEdit, status: "failed", error } });
}

/**
 * The collector dismissed a failed edit's message. The row stays, unshown, so
 * the hourly cap still counts it; the sweep removes it.
 */
export async function dismissFailedEdits(
  ctx: MutationCtx,
  ownerId: string,
  copyId: Id<"collectionCopies">,
  side: Side,
): Promise<void> {
  const copy = await ctx.db.get(copyId);
  if (!copy || copy.ownerId !== ownerId) return;
  for (const row of await pendingEditRowsOf(ctx, copyId)) {
    if (row.side === side && row.pendingEdit?.status === "failed") await ctx.db.patch(row._id, { pendingEdit: undefined });
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Reading
// ───────────────────────────────────────────────────────────────────────────

/**
 * The photos of some of the caller's copy lines. A line that is not the
 * caller's, or has none, is left out.
 */
export const photosOf = query({
  args: { copyIds: v.array(v.id("collectionCopies")) },
  returns: v.array(ownerLinePhotosValidator),
  handler: async (ctx, args) => {
    const ownerId = await getCurrentUserId(ctx);
    if (!ownerId) return [];
    if (args.copyIds.length > MAX_PHOTOS_OF) {
      refuse(COLLECTION_ERRORS.limit, `Ask for at most ${MAX_PHOTOS_OF} lines at once.`);
    }
    const out: Array<typeof ownerLinePhotosValidator.type> = [];
    for (const copyId of new Set(args.copyIds)) {
      const row = await ctx.db.get(copyId);
      if (!row || row.ownerId !== ownerId || !row.hasPhotos) continue;
      const edits = await editStatesOf(ctx, copyId);
      const sides: { front?: OwnerPhoto; back?: OwnerPhoto } = {};
      for (const photo of await livePhotosOf(ctx, copyId)) sides[photo.side] = { ...urlsOf(photo), photoId: photo._id };
      out.push({ copyId, ...sides, ...(edits.length > 0 ? { edits } : {}) });
    }
    return out;
  },
});

/** Cards `cardPhotos` may ask about at once. */
export const MAX_CARD_PHOTOS = 60;
/**
 * Lines of one card `cardPhotos` looks through. With `MAX_CARD_PHOTOS` this
 * bounds one call at 60 × 20 line reads plus two photo rows per line, well
 * inside Convex's per-function read limits.
 */
const LINES_PER_CARD = 20;

/**
 * Where a card's photo came from (NEO-381): `own`, a photo of one of the
 * caller's copies; `catalog`, the card's stock photo.
 */
export const cardPhotoSourceValidator = v.union(v.literal("own"), v.literal("catalog"));

/**
 * The photo that stands for each of some cards: the caller's own first (the
 * first line, oldest, with a front, else the first with a back), else
 * (NEO-381) the catalog card's live stock photo. A card with neither is left
 * out. Signed out, stock photos only. `source` says which it is.
 */
export const cardPhotos = query({
  args: { cardIds: v.array(v.string()) },
  returns: v.array(
    v.object({
      cardId: v.string(),
      front: v.optional(photoUrlsValidator),
      back: v.optional(photoUrlsValidator),
      source: cardPhotoSourceValidator,
    }),
  ),
  handler: async (ctx, args) => {
    const ownerId = await getCurrentUserId(ctx);
    if (args.cardIds.length > MAX_CARD_PHOTOS) {
      refuse(COLLECTION_ERRORS.limit, `Ask for at most ${MAX_CARD_PHOTOS} cards at once.`);
    }
    const out: Array<{ cardId: string; front?: PhotoUrls; back?: PhotoUrls; source: "own" | "catalog" }> = [];
    for (const cardId of new Set(args.cardIds)) {
      // A catalog card or the caller's own (private) card (NEO-361).
      const catalogId = ctx.db.normalizeId("cardChecklist", cardId);
      const id = catalogId ?? ctx.db.normalizeId("privateCards", cardId);
      if (!id) continue;
      let pick: { front?: PhotoUrls; back?: PhotoUrls } | null = null;
      if (ownerId) {
        const lines = await ctx.db
          .query("collectionCopies")
          .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", id))
          .take(LINES_PER_CARD);
        for (const line of lines) {
          if (!line.hasPhotos) continue;
          const urls = await photoUrlsOf(ctx, line);
          if (urls.front) {
            pick = urls;
            break;
          }
          if (!pick && urls.back) pick = urls;
        }
      }
      if (pick) {
        out.push({ cardId, ...pick, source: "own" });
        continue;
      }
      // NEO-381 — no photo of their own: the catalog card's stock photo.
      if (!catalogId) continue;
      const stock = await liveCatalogPhotoUrls(ctx, catalogId);
      if (stock.front || stock.back) out.push({ cardId, ...stock, source: "catalog" });
    }
    return out;
  },
});

/** A live photo by its token, for the redirect. */
export const liveByToken = internalQuery({
  args: { token: v.string() },
  returns: v.union(v.null(), v.object({ contentType: contentTypeValidator })),
  handler: async (ctx, args) => {
    // NEO-973: served while any row of the token is live (they share the files).
    const row = (await rowsOfToken(ctx, args.token)).find((r) => r.status === "live");
    return row ? { contentType: row.contentType } : null;
  },
});

/**
 * `GET /copy-photo/<token>/<image|thumb>`: a 302 to a signed R2 URL for a
 * live photo; 404 for anything else. The shape is checked before any read.
 */
export const serveCopyPhoto = httpAction(async (ctx, request) => {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const [, token, size] = parts;
  const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  if (parts.length !== 3 || !TOKEN_RE.test(token ?? "") || (size !== "image" && size !== "thumb")) {
    return notFound();
  }
  const config = r2Config();
  if (!config) return notFound();
  const photo: { contentType: PhotoRow["contentType"] } | null = await ctx.runQuery(
    internal.copyPhotos.liveByToken,
    { token },
  );
  if (!photo) return notFound();
  const location = await signedGetUrl(config, copyPhotoObjectKey(token, size, photo.contentType), READ_URL_TTL_SECONDS);
  // The browser may reuse the redirect for a while, never past the signature.
  return new Response(null, {
    status: 302,
    headers: { location, "cache-control": `private, max-age=${READ_URL_TTL_SECONDS - 300}` },
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Cleanup
// ───────────────────────────────────────────────────────────────────────────

/** Delete R2 objects (scheduled by every row delete above). */
export const deleteObjects = internalAction({
  args: { keys: v.array(v.string()) },
  returns: v.null(),
  handler: async (_ctx, args) => {
    const config = r2Config();
    if (!config) return null;
    for (const key of args.keys) await deleteObject(config, key);
    return null;
  },
});

/**
 * Hourly: delete pending uploads never finished and removed copies' photos
 * never undone, once over `PHOTO_HOLD_MS` old, with their objects. Then
 * (NEO-381) schedules the stock photo sweep (`catalogPhotos.sweepCatalogPhotos`).
 */
export const sweepCopyPhotos = internalMutation({
  args: {},
  returns: v.object({ pending: v.number(), detached: v.number(), replaced: v.number() }),
  handler: async (ctx) => {
    const cutoff = Date.now() - PHOTO_HOLD_MS;
    const stale = async (status: "pending" | "detached" | "replaced") =>
      await ctx.db
        .query("collectionCopyPhotos")
        .withIndex("by_status_and_since", (q) => q.eq("status", status).lt("since", cutoff))
        .take(SWEEP_BATCH);
    const pending = await stale("pending");
    const detached = await stale("detached");
    const replaced = await stale("replaced");
    await deletePhotoRows(ctx, [...pending, ...detached, ...replaced]);
    if ([pending, detached, replaced].some((rows) => rows.length === SWEEP_BATCH)) {
      await ctx.scheduler.runAfter(0, internal.copyPhotos.sweepCopyPhotos, {});
    } else {
      // NEO-381 — the catalog's stock photos ride this hourly run, once its
      // own pages are done: pending, replaced and failed rows over an hour
      // old, with their files (it pages itself).
      await ctx.scheduler.runAfter(0, internal.catalogPhotos.sweepCatalogPhotos, {});
    }
    return { pending: pending.length, detached: detached.length, replaced: replaced.length };
  },
});
