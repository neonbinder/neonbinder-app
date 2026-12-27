/**
 * NEO-381 — a catalog card's stock photos (`catalogCardPhotos`): one front
 * and one back per card, shown wherever a collector has no photo of their own
 * copy. Card data, NB's own (invariant 9: the photo is data, not an answer).
 *
 * ## Where the bytes live
 *
 * Cloudflare R2, under the catalog key (`lib/catalogPhotoRows.ts`
 * `catalogPhotoObjectKey`), like a copy photo (`copyPhotos.ts`) but smaller:
 * `image` is at most `CATALOG_PHOTO_LONG_EDGE` (1000 px) on its long edge and
 * at least `CATALOG_PHOTO_MIN_LONG_EDGE` (500 px), `thumb` 360 px. No
 * original is kept. Every write path holds the size:
 *   - an admin's upload: the browser resizes; `finishUpload` reads the stored
 *     header (`lib/imageDimensions.ts`) and refuses outside the range;
 *   - a collector's suggestion and a "Request a card" photo: preprocess
 *     re-renders it (`/render-edit` bytes form, identity edit,
 *     `size=catalog`) into the catalog key (`photoEdits.renderCatalogPhoto`),
 *     and the render's header is checked the same way;
 *   - an admin's turn or crop: the same render, from the side's live photo.
 *
 * ## Rows
 *
 * `pending` (files not landed) → `live` (an admin's upload, edit or "Request
 * a card" photo) or `submitted` (a collector's suggestion, waiting on the
 * crew's review in a `photo` request) → `live` on approval. The side's old
 * live row becomes `replaced` and waits an hour (Undo) before the sweep. A
 * render that fails leaves a `failed` row, swept too. A decline, a withdraw
 * or a card delete removes the rows and their files at once.
 *
 * ## Shared photos (NEO-976)
 *
 * A collector who agreed to share their card photos has them copied here
 * (`offerSharedPhoto`, one render on `stockPhotoPool`). The copy goes live at
 * once (`goesLive`) or waits (`submitted`, no request), and either way carries
 * `needsReview` until an admin approves it. A shared photo only ever fills an
 * EMPTY side: the first live photo wins. A rejection, or an admin taking a
 * live one down (`remove`), marks the collector's photo
 * (`collectionCopyPhotos.stockRejected`) so it is not offered again; their
 * Undos clear the mark. Approving a waiting one asks first whether it may
 * still be used (`standingSharedPhoto`).
 *
 * ## Matching
 *
 * Every write that changes a card's live front, or whether it has been
 * reviewed, calls `syncStockReference` in the same transaction.
 *
 * ## Reading
 *
 * `<site>/catalog-photo/<token>/<image|thumb>` redirects to a signed R2 GET
 * (`serveCatalogPhoto`). The token is the bearer, as for copy photos: live
 * tokens go to anyone who sees the card (`copyPhotos.cardPhotos`, the public
 * pages, `forCards`); a `submitted` token is handed only to its submitter and
 * to admins, and the redirect serves those two statuses only.
 *
 * Admin functions use `requireAdmin`; the collector's use `requireSignedIn`
 * and are owner-scoped. `addedBy` and `sharedBy` never leave the server.
 */

import { v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { action, httpAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { requireAdmin, requireSignedIn } from "./auth";
import { COLLECTION_ERRORS, cleanText, refuse } from "./collection";
import { COPY_PHOTO_THUMB_EDGE, MAX_COPY_PHOTO_BYTES, MAX_COPY_THUMB_BYTES } from "./copyPhotos";
import { settleTicket, takeRenderTicket } from "./photoEditRows";
import { closeRequest, createRequest, postMessage } from "./requests";
import { deleteRequestWithMessages } from "./syncReports";
import {
  CatalogReader,
  catalogCardWithPathValidator,
  setLabel,
  setRefValidator,
  variantRefValidator,
} from "./lib/catalogView";
import {
  CATALOG_PHOTO_HOLD_MS,
  CATALOG_PHOTO_LONG_EDGE,
  CATALOG_PHOTO_MIN_LONG_EDGE,
  CARD_ROWS_CAP,
  type CatalogPhotoRow,
  type CatalogPhotoSide,
  catalogPhotoObjectKey,
  catalogPhotoUrlsOf,
  deleteCatalogPhotoRows,
  dropCardCatalogPhotos,
  liveCatalogPhotosOf,
} from "./lib/catalogPhotoRows";
import { imageDimensions, longEdgeOf } from "./lib/imageDimensions";
import { MAX_REVIEW_PHOTOS_PER_CALL, waitingFirst } from "./lib/photoReview";
import { UNREAD_BADGE_CAP } from "../lib/requests/limits";
import { MAX_COPY_PHOTO_EDITS_PER_HOUR, PHOTO_EDIT_RENDER_STALE_MS } from "./lib/photoEdit";
import { getObjectBytes, headObject, r2Config, signedGetUrl, signedPutUrl, type R2HostStyle } from "./lib/r2";
import {
  SHARED_PHOTO_SOURCES,
  catalogPhotoStatusValidator,
  photoEditCropValidator,
  photoSideValidator,
} from "./schema";
import { stockPhotoEvidence } from "./stockPhotoEvidence";
import { stockPhotoPool } from "./stockPhotoPool";
import { syncStockReference } from "./stockReferences";

type Row = CatalogPhotoRow;
type Side = CatalogPhotoSide;
type PhotoRequest = Extract<Doc<"requests">, { kind: "photo" }>;
type ContentType = Row["contentType"];

/** Stock photos (one side each) one admin may upload in an hour. */
export const MAX_CATALOG_UPLOADS_PER_HOUR = 200;
/** Suggested sides one collector may send in an hour. */
export const MAX_CATALOG_SUGGESTIONS_PER_HOUR = 20;
/** "Request a card" photos one admin may turn into stock photos in an hour. */
export const MAX_CATALOG_CARD_REQUEST_PHOTOS_PER_HOUR = 200;
/** Open photo requests one collector may hold. */
export const MAX_OPEN_PHOTO_SUGGESTIONS = 200;
/** Cards one `forCards` call may ask about. */
export const MAX_CATALOG_FOR_CARDS = 100;
/** Rows one sweep run looks at, per status. */
const SWEEP_BATCH = 100;
/** A decision note's length. */
const MAX_DECISION_NOTE = 500;
export { MAX_REVIEW_PHOTOS_PER_CALL };
/** NEO-976 — rows one transaction of a whole-checklist pass walks. */
export const REVIEW_CHECKLIST_BATCH = 50;
/** NEO-976 — checklists one page of the review list holds. */
export const REVIEW_CHECKLISTS_PAGE = 20;
/** NEO-976 — rows counted for one checklist; past it the counts say "or more". */
export const REVIEW_COUNT_CAP = 1000;
/** NEO-976 — rows one page of the review list reads before it stops early. */
const REVIEW_READ_BUDGET = 3000;
/**
 * How long a signed upload URL works: two minutes, shorter than a copy
 * photo's, since the browser has both files made before it asks (security
 * audit, NEO-381). Narrows the window to swap a file in after `finishUpload`'s reads.
 */
const UPLOAD_URL_TTL_SECONDS = 2 * 60;
/** How long a signed read URL works (the redirect makes a fresh one each load). */
const READ_URL_TTL_SECONDS = 60 * 60;
/** A token: 32 lowercase hex characters (`newToken`). */
const TOKEN_RE = /^[0-9a-f]{32}$/;
/** Rows of one request (a suggestion is one or two sides). */
const REQUEST_ROWS_CAP = 10;

/** What the crew and collectors read when a stock photo call is refused. Flagged for copy sign-off. */
export const CATALOG_PHOTO_COPY = {
  notSetUp: "Card photos aren't set up on this server yet.",
  cardGone: "That card isn't in the catalog anymore.",
  uploadExpired: "That photo upload ran out of time. Add it again.",
  notUploaded: "That photo didn't finish uploading. Try adding it again.",
  tooBig: "That photo is too big. Add it again.",
  unreadable: "We couldn't read that photo. Add a JPG or WebP.",
  tooLarge: `That photo is bigger than a stock photo takes (${CATALOG_PHOTO_LONG_EDGE} pixels on its long side). Add it again.`,
  tooSmall: `That photo is too small for a stock photo. It needs at least ${CATALOG_PHOTO_MIN_LONG_EDGE} pixels on its long side.`,
  uploadCap: "That's a lot of stock photos for one hour. Try again a little later.",
  editCap: "That's a lot of photo edits for one hour. Try again a little later.",
  noLivePhoto: "There's no stock photo on that side to edit.",
  changedSinceOpened: "This photo changed since you opened it. Open it again to edit the new one.",
  stillRendering: "Your last change to this photo is still being made. Give it a moment.",
  editExpired: "That edit ran out of time. Open the photo and try again.",
  changedWhileRendering: "This photo changed while it was being touched up. Open it again to edit the new one.",
  cantUndo: "That can't be undone any more.",
  sideTaken: "That side has a new photo now, so this one can't come back.",
  notYourCopy: "That copy isn't in your collection.",
  privateCard: "Only cards in the catalog take a stock photo.",
  noCopyPhoto: "Add a photo of your copy first, then suggest it.",
  alreadySuggested: "You've already suggested a photo for this card. It's with our crew.",
  tooManyOpen: `You have ${MAX_OPEN_PHOTO_SUGGESTIONS} photo suggestions open. Withdraw some first.`,
  /** Refusals from the shared render ticket, worded for sending photos (an edit's say "photo edits"). */
  ticketCap: {
    tooManyRenders: "You've sent a lot of photos this hour. Try again in a bit.",
    tooManyInFlight: "Hang tight, a few of your photos are still being made. Try again once they land.",
  },
  suggestCap: "That's a lot of photo suggestions for one hour. Try again a little later.",
  notYourRequest: "That request isn't one of yours.",
  requestGone: "That request isn't there anymore.",
  alreadyAdded: "That photo is the card's stock photo now.",
  notWaiting: "That request isn't waiting anymore.",
  stillMaking: "That photo is still being made. Give it a moment.",
  nothingToApprove: "There's no photo left to approve. Decline it instead.",
  nothingToWithdraw: "That photo is the card's stock photo now, so there's nothing to withdraw.",
  cardRequestCap: "That's a lot of stock photos for one hour. Approve without them, or try again a little later.",
  tooManyPicked: `Pick at most ${MAX_REVIEW_PHOTOS_PER_CALL} photos at once.`,
} as const;

/**
 * NEO-381 — what the collector reads on their card request's thread once the
 * stock photo render settles (every side it queued has landed or failed).
 * `sides` is how many sides it made, or (failed) how many it tried.
 * Flagged for copy sign-off.
 */
export function stockPhotoMadeLine(sides: number): string {
  return sides === 1 ? "Your photo is now this card's stock photo." : "Your photos are now this card's stock photo.";
}
export function stockPhotoFailedLine(sides: number): string {
  return `${sides === 1 ? "Your photo didn't" : "Your photos didn't"} come out as a stock photo, so the card keeps its current picture for now.`;
}

const contentTypeValidator = v.union(v.literal("image/jpeg"), v.literal("image/webp"));

/** One side's live stock photo, as an admin's screen reads it. */
export const catalogPhotoOutValidator = v.object({
  photoId: v.id("catalogCardPhotos"),
  imageUrl: v.string(),
  thumbUrl: v.string(),
  width: v.optional(v.number()),
  height: v.optional(v.number()),
});
type CatalogPhotoOut = Infer<typeof catalogPhotoOutValidator>;

/**
 * An admin's turn or crop of one side, rendering ("Touching it up…") or
 * failed (`error`, for Try again). The side's live photo stays the one shown
 * until the new file lands. Newest per side. The copy-photo shape
 * (`copyPhotos.copyPhotoEditStateValidator`) with a catalog row id.
 */
export const catalogPhotoEditStateValidator = v.object({
  photoId: v.id("catalogCardPhotos"),
  side: photoSideValidator,
  status: v.union(v.literal("rendering"), v.literal("failed")),
  error: v.optional(v.string()),
  turns: v.union(v.literal(0), v.literal(1), v.literal(2), v.literal(3)),
  crop: v.union(v.null(), photoEditCropValidator),
  requestedAt: v.number(),
});

/** A card's stock photos, for the set builder panel and Tidy Up. A side with none is absent. */
export const catalogCardPhotosValidator = v.object({
  cardId: v.id("cardChecklist"),
  front: v.optional(catalogPhotoOutValidator),
  back: v.optional(catalogPhotoOutValidator),
  /** Edits in flight or failed, newest per side. Absent when none. */
  edits: v.optional(v.array(catalogPhotoEditStateValidator)),
});

/** A photo request's status in the words the card-request screens use. */
const photoRequestStatusValidator = v.union(
  v.literal("waiting"),
  v.literal("added"),
  v.literal("declined"),
  v.literal("closed"),
);

/** One suggested side, as the crew's review or its collector reads it. */
const suggestedSideValidator = v.object({
  photoId: v.id("catalogCardPhotos"),
  side: photoSideValidator,
  status: catalogPhotoStatusValidator,
  /** Present once the files exist and the row is still served (`submitted` or `live`). */
  imageUrl: v.optional(v.string()),
  thumbUrl: v.optional(v.string()),
  width: v.optional(v.number()),
  height: v.optional(v.number()),
});

// ───────────────────────────────────────────────────────────────────────────
// Shared pieces
// ───────────────────────────────────────────────────────────────────────────

/** 128 random bits as hex. */
function newToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function photoOut(row: Row): CatalogPhotoOut {
  return {
    photoId: row._id,
    ...catalogPhotoUrlsOf(row),
    ...(row.width !== undefined ? { width: row.width } : {}),
    ...(row.height !== undefined ? { height: row.height } : {}),
  };
}

/** The files' bytes are within the copy-photo caps. */
function bytesInRange(imageBytes: number, thumbBytes: number): boolean {
  return [
    [imageBytes, MAX_COPY_PHOTO_BYTES],
    [thumbBytes, MAX_COPY_THUMB_BYTES],
  ].every(([bytes, max]) => Number.isInteger(bytes) && bytes >= 1 && bytes <= max);
}

/**
 * The size refusal for an image's measured pixels, or null when it is a
 * stock photo's size: at most 1000 px and at least 500 px on its long edge.
 */
export function catalogSizeProblem(size: { width: number; height: number }): string | null {
  const edge = longEdgeOf(size);
  if (edge > CATALOG_PHOTO_LONG_EDGE) return CATALOG_PHOTO_COPY.tooLarge;
  if (edge < CATALOG_PHOTO_MIN_LONG_EDGE) return CATALOG_PHOTO_COPY.tooSmall;
  return null;
}

/** Rows one source added for one user in the last hour, up to `cap`. */
async function recentOf(
  ctx: Pick<QueryCtx, "db">,
  addedBy: string,
  source: Row["source"],
  cap: number,
  now: number,
): Promise<number> {
  const rows = await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_added_by_source", (q) =>
      q.eq("addedBy", addedBy).eq("source", source).gt("_creationTime", now - CATALOG_PHOTO_HOLD_MS),
    )
    .take(cap);
  return rows.length;
}

/**
 * Put `row` live on its side, retiring the side's live photo to `replaced`
 * (its hour is Undo's window, `undoReplace`). `patch` carries the row's own
 * new fields (files, size; NEO-976: an approval's cleared review fields).
 */
async function goLive(ctx: MutationCtx, row: Row, now: number, patch: Partial<Row> = {}): Promise<void> {
  const old = (await liveCatalogPhotosOf(ctx, row.cardId)).filter((r) => r.side === row.side && r._id !== row._id);
  for (const r of old) await ctx.db.patch(r._id, { status: "replaced", since: now });
  await ctx.db.patch(row._id, {
    ...patch,
    status: "live",
    since: now,
    replacesPhotoId: old[0]?._id,
  });
  await syncStockReference(ctx, row.cardId);
}

/** The card a stock photo hangs off, or a refusal. */
async function requireCard(ctx: Pick<QueryCtx, "db">, cardId: Id<"cardChecklist">): Promise<Doc<"cardChecklist">> {
  const card = await ctx.db.get(cardId);
  if (!card) refuse(COLLECTION_ERRORS.notFound, CATALOG_PHOTO_COPY.cardGone);
  return card;
}

/** "2024 Topps Chrome Refractors #12 Shohei Ohtani": what a photo request is about. */
async function cardLabelOf(ctx: Pick<QueryCtx, "db">, card: Doc<"cardChecklist">): Promise<string> {
  const shown = await new CatalogReader(ctx).cardWithPath(card);
  const checklist = shown.variant && shown.variant.kind !== "base" ? shown.variant.name : "";
  const who = shown.players.map((p) => p.name).join(", ") || shown.cardName;
  return [shown.set ? setLabel(shown.set) : "", checklist, `#${shown.cardNumber}`, who].filter(Boolean).join(" ");
}

/** Where a photo request stands: as `collectionRequests` words a card request's. */
function statusOf(request: Pick<PhotoRequest, "state" | "resolution">): Infer<typeof photoRequestStatusValidator> {
  if (request.resolution === "added") return "added";
  if (request.state === "open") return "waiting";
  return request.resolution === "declined" ? "declined" : "closed";
}

/** The crew's decision: closes the request with `resolution` and posts the note (as `collectionRequests.decide`). */
async function decide(
  ctx: MutationCtx,
  request: PhotoRequest,
  adminId: string,
  resolution: "added" | "declined",
  note: string | undefined,
): Promise<void> {
  const by = { side: "crew" as const, authorId: adminId };
  const body = note !== undefined ? { body: note } : {};
  if (request.state === "open") await closeRequest(ctx, { id: request._id, by, resolution, ...body });
  else await postMessage(ctx, { id: request._id, by, event: "closed", resolution, ...body });
}

async function photoRequestOf(ctx: Pick<QueryCtx, "db">, requestId: Id<"requests">): Promise<PhotoRequest | null> {
  const row = await ctx.db.get(requestId);
  return row && row.kind === "photo" ? row : null;
}

async function rowsOfRequest(ctx: Pick<QueryCtx, "db">, requestId: Id<"requests">): Promise<Row[]> {
  return await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_request", (q) => q.eq("requestId", requestId))
    .take(REQUEST_ROWS_CAP);
}

/**
 * NEO-381 — a "Request a card" photo's render settled (`commitRender`,
 * `failRender`). Once no side of that approval is still being made, the
 * collector's thread gets one note saying how it came out, posted as the
 * admin who approved it, and the decided request stays closed. A request
 * that is gone (or not a card request) gets nothing.
 */
async function tellCardRequestOutcome(ctx: MutationCtx, row: Row): Promise<void> {
  if (row.source !== "cardRequest" || row.requestId === undefined) return;
  const rows = (await rowsOfRequest(ctx, row.requestId)).filter((r) => r.source === "cardRequest");
  if (rows.some((r) => r.status === "pending")) return;
  const request = await ctx.db.get(row.requestId);
  if (!request || request.kind !== "card") return;
  const made = rows.filter((r) => r.status === "live" || r.status === "replaced").length;
  await postMessage(ctx, {
    id: request._id,
    by: { side: "crew", authorId: row.addedBy },
    body: made > 0 ? stockPhotoMadeLine(made) : stockPhotoFailedLine(rows.length),
    keepClosed: true,
  });
}

function suggestedOut(row: Row): Infer<typeof suggestedSideValidator> {
  const served = row.status === "submitted" || row.status === "live";
  return {
    photoId: row._id,
    side: row.side,
    status: row.status,
    ...(served ? catalogPhotoUrlsOf(row) : {}),
    ...(row.width !== undefined ? { width: row.width } : {}),
    ...(row.height !== undefined ? { height: row.height } : {}),
  };
}

const bySide = (a: { side: Side }, b: { side: Side }) => (a.side === b.side ? 0 : a.side === "front" ? -1 : 1);

/** The caller's open photo requests (bounded by `MAX_OPEN_PHOTO_SUGGESTIONS`). */
async function openSuggestionsOf(ctx: Pick<QueryCtx, "db">, ownerId: string): Promise<PhotoRequest[]> {
  const rows = await ctx.db
    .query("requests")
    .withIndex("by_owner_kind_state_activity", (q) => q.eq("ownerId", ownerId).eq("kind", "photo").eq("state", "open"))
    .take(MAX_OPEN_PHOTO_SUGGESTIONS + 1);
  return rows.filter((r): r is PhotoRequest => r.kind === "photo");
}

// ───────────────────────────────────────────────────────────────────────────
// Admin upload (set builder card panel, Tidy Up)
// ───────────────────────────────────────────────────────────────────────────

/** Step 1, the database half: check, cap and write the pending row. */
export const reserveUpload = internalMutation({
  args: {
    adminId: v.string(),
    cardId: v.id("cardChecklist"),
    side: photoSideValidator,
    contentType: contentTypeValidator,
    imageBytes: v.number(),
    thumbBytes: v.number(),
  },
  returns: v.object({ photoId: v.id("catalogCardPhotos"), token: v.string() }),
  handler: async (ctx, args) => {
    await requireCard(ctx, args.cardId);
    if (!bytesInRange(args.imageBytes, args.thumbBytes)) refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.tooBig);
    const now = Date.now();
    if ((await recentOf(ctx, args.adminId, "upload", MAX_CATALOG_UPLOADS_PER_HOUR, now)) >= MAX_CATALOG_UPLOADS_PER_HOUR) {
      refuse(COLLECTION_ERRORS.limit, CATALOG_PHOTO_COPY.uploadCap);
    }
    const token = newToken();
    const photoId = await ctx.db.insert("catalogCardPhotos", {
      cardId: args.cardId,
      side: args.side,
      token,
      contentType: args.contentType,
      imageBytes: args.imageBytes,
      thumbBytes: args.thumbBytes,
      status: "pending",
      since: now,
      source: "upload",
      addedBy: args.adminId,
    });
    return { photoId, token };
  },
});

/**
 * Admin: start putting a stock photo on one side of a catalog card. The
 * browser has already made both files (`image` at most 1000 px on its long
 * edge, `thumb` 360 px). Returns two PUT URLs signed for exactly
 * `imageBytes` / `thumbBytes` of `contentType` (and virtual-host retry URLs
 * when the bucket has them, as `copyPhotos.startUpload`); then call
 * `finishUpload`.
 */
export const startUpload = action({
  args: {
    cardId: v.id("cardChecklist"),
    side: photoSideValidator,
    contentType: contentTypeValidator,
    imageBytes: v.number(),
    thumbBytes: v.number(),
  },
  returns: v.object({
    photoId: v.id("catalogCardPhotos"),
    imageUploadUrl: v.string(),
    thumbUploadUrl: v.string(),
    imageRetryUploadUrl: v.optional(v.string()),
    thumbRetryUploadUrl: v.optional(v.string()),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{
    photoId: Id<"catalogCardPhotos">;
    imageUploadUrl: string;
    thumbUploadUrl: string;
    imageRetryUploadUrl?: string;
    thumbRetryUploadUrl?: string;
  }> => {
    const adminId = await requireAdmin(ctx);
    const config = r2Config();
    if (!config) refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.notSetUp);
    const { photoId, token }: { photoId: Id<"catalogCardPhotos">; token: string } = await ctx.runMutation(
      internal.catalogPhotos.reserveUpload,
      { adminId, ...args },
    );
    const put = (size: "image" | "thumb", bytes: number, hostStyle: R2HostStyle) =>
      signedPutUrl(
        config,
        catalogPhotoObjectKey(token, size, args.contentType),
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

type PendingUpload = { token: string; contentType: ContentType; imageBytes: number; thumbBytes: number };

/** The admin's own pending upload, for `finishUpload`. */
export const pendingUpload = internalQuery({
  args: { adminId: v.string(), photoId: v.id("catalogCardPhotos") },
  returns: v.union(
    v.null(),
    v.object({ token: v.string(), contentType: contentTypeValidator, imageBytes: v.number(), thumbBytes: v.number() }),
  ),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.photoId);
    if (!row || row.status !== "pending" || row.source !== "upload" || row.addedBy !== args.adminId) return null;
    return { token: row.token, contentType: row.contentType, imageBytes: row.imageBytes, thumbBytes: row.thumbBytes };
  },
});

/** Step 3, the database half: the pending upload goes live on its side, retiring the old one. */
export const commitUpload = internalMutation({
  args: { adminId: v.string(), photoId: v.id("catalogCardPhotos"), width: v.number(), height: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.photoId);
    if (!row || row.status !== "pending" || row.source !== "upload" || row.addedBy !== args.adminId) {
      refuse(COLLECTION_ERRORS.notFound, CATALOG_PHOTO_COPY.uploadExpired);
    }
    if (!(await ctx.db.get(row.cardId))) {
      await deleteCatalogPhotoRows(ctx, [row]);
      return null;
    }
    await goLive(ctx, row, Date.now(), { width: args.width, height: args.height });
    return null;
  },
});

/**
 * Admin: finish a stock photo upload once both files are in. Checks R2 holds
 * each at its signed size and type, then reads the image's header: it must be
 * the type it was signed as and 500 to 1000 px on its long edge; and the
 * thumb's: the same type, at most 360 px on its long edge. Then the
 * photo goes live on its side (the old one waits an hour for Undo).
 */
export const finishUpload = action({
  args: { photoId: v.id("catalogCardPhotos") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const adminId = await requireAdmin(ctx);
    const config = r2Config();
    if (!config) refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.notSetUp);
    const pending: PendingUpload | null = await ctx.runQuery(internal.catalogPhotos.pendingUpload, {
      adminId,
      photoId: args.photoId,
    });
    if (!pending) refuse(COLLECTION_ERRORS.notFound, CATALOG_PHOTO_COPY.uploadExpired);
    const files = [
      ["image", pending.imageBytes],
      ["thumb", pending.thumbBytes],
    ] as const;
    const heads = await Promise.all(
      files.map(([size]) => headObject(config, catalogPhotoObjectKey(pending.token, size, pending.contentType))),
    );
    files.forEach(([, bytes], i) => {
      const head = heads[i];
      if (!head || head.bytes !== bytes || head.contentType !== pending.contentType) {
        refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.notUploaded);
      }
    });
    const read = await getObjectBytes(config, catalogPhotoObjectKey(pending.token, "image", pending.contentType), {
      maxBytes: MAX_COPY_PHOTO_BYTES,
    });
    if (read.kind !== "ok") refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.notUploaded);
    const size = imageDimensions(read.bytes);
    const expected = pending.contentType === "image/webp" ? "webp" : "jpeg";
    if (!size || size.format !== expected) refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.unreadable);
    const problem = catalogSizeProblem(size);
    if (problem) refuse(COLLECTION_ERRORS.invalid, problem);
    // The thumb's header too: the same type, and no more than a thumb's 360 px on its long edge.
    const thumbRead = await getObjectBytes(config, catalogPhotoObjectKey(pending.token, "thumb", pending.contentType), {
      maxBytes: MAX_COPY_THUMB_BYTES,
    });
    if (thumbRead.kind !== "ok") refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.notUploaded);
    const thumbSize = imageDimensions(thumbRead.bytes);
    if (!thumbSize || thumbSize.format !== expected) refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.unreadable);
    if (longEdgeOf(thumbSize) > COPY_PHOTO_THUMB_EDGE) refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.tooLarge);
    await ctx.runMutation(internal.catalogPhotos.commitUpload, {
      adminId,
      photoId: args.photoId,
      width: size.width,
      height: size.height,
    });
    return null;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// Admin: remove, undo, swap, read
// ───────────────────────────────────────────────────────────────────────────

/**
 * Admin: take the stock photo off one side. It stops showing at once and is
 * kept an hour for `undoRemove` (the sweep then deletes it and its files).
 * A shared photo's source is marked as a rejection marks it, so the same scan
 * is not offered again. Returns the removed row's id for the Undo, or null when
 * the side had none.
 */
export const remove = mutation({
  args: { cardId: v.id("cardChecklist"), side: photoSideValidator },
  returns: v.union(v.null(), v.object({ photoId: v.id("catalogCardPhotos") })),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const live = (await liveCatalogPhotosOf(ctx, args.cardId)).find((row) => row.side === args.side);
    if (!live) return null;
    for (const id of await rejectedSourcesOf(ctx, live)) await ctx.db.patch(id, { stockRejected: true });
    await ctx.db.patch(live._id, { status: "replaced", since: Date.now(), replacesPhotoId: undefined });
    await syncStockReference(ctx, args.cardId);
    return { photoId: live._id };
  },
});

/** Admin: put a removed stock photo back, inside its hour, when its side is still empty. */
export const undoRemove = mutation({
  args: { photoId: v.id("catalogCardPhotos") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const row = await ctx.db.get(args.photoId);
    if (!row || row.status !== "replaced") refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.cantUndo);
    // Undo's hour is checked here, not left to the sweep (which runs hourly, so up to two hours late).
    if (Date.now() - row.since > CATALOG_PHOTO_HOLD_MS) refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.cantUndo);
    await requireCard(ctx, row.cardId);
    if ((await liveCatalogPhotosOf(ctx, row.cardId)).some((r) => r.side === row.side)) {
      refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.sideTaken);
    }
    for (const id of await rejectedSourcesOf(ctx, row)) await ctx.db.patch(id, { stockRejected: undefined });
    await ctx.db.patch(row._id, { status: "live", since: Date.now() });
    await syncStockReference(ctx, row.cardId);
    return null;
  },
});

/**
 * Admin: undo a replacement inside the replaced row's hour: the live row
 * (an edit, an upload, an approved suggestion or a "Request a card" photo that
 * replaced another) goes back to `replaced` and the row it replaced
 * (`replacesPhotoId`) comes back live on the side it sits on now. The pointer
 * is cleared with it, so an undo runs once. Refused once anything else changed
 * that side, or the replaced row is gone.
 */
export const undoReplace = mutation({
  args: { photoId: v.id("catalogCardPhotos") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const row = await ctx.db.get(args.photoId);
    if (!row || row.status !== "live" || !row.replacesPhotoId) refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.cantUndo);
    const previous = await ctx.db.get(row.replacesPhotoId);
    const now = Date.now();
    // Undo's hour is checked here, not left to the sweep (which runs hourly, so up to two hours late).
    if (
      !previous ||
      previous.status !== "replaced" ||
      previous.cardId !== row.cardId ||
      now - previous.since > CATALOG_PHOTO_HOLD_MS
    ) {
      refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.cantUndo);
    }
    await ctx.db.patch(row._id, { status: "replaced", since: now, replacesPhotoId: undefined });
    await ctx.db.patch(previous._id, { status: "live", side: row.side, since: now });
    await syncStockReference(ctx, row.cardId);
    return null;
  },
});

/** Admin: trade a card's front and back stock photos (one side alone moves to the other). */
export const swap = mutation({
  args: { cardId: v.id("cardChecklist") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    for (const row of await liveCatalogPhotosOf(ctx, args.cardId)) {
      await ctx.db.patch(row._id, { side: row.side === "front" ? "back" : "front" });
    }
    await syncStockReference(ctx, args.cardId);
    return null;
  },
});

/** Pending edit rows of one card, oldest first (bounded: a few per side at most). */
async function pendingEditRowsOf(ctx: Pick<QueryCtx, "db">, cardId: Id<"cardChecklist">): Promise<Row[]> {
  const rows = await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_card_and_status", (q) => q.eq("cardId", cardId).eq("status", "pending"))
    .take(20);
  return rows.filter((row) => row.source === "edit" && row.pendingEdit !== undefined);
}

async function editStatesOf(
  ctx: Pick<QueryCtx, "db">,
  cardId: Id<"cardChecklist">,
): Promise<Array<Infer<typeof catalogPhotoEditStateValidator>>> {
  const newest = new Map<Side, Row>();
  for (const row of await pendingEditRowsOf(ctx, cardId)) newest.set(row.side, row);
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
    };
  });
}

/**
 * Admin: the stock photos of some catalog cards, with any edit in flight or
 * failed. A card with neither is left out.
 */
export const forCards = query({
  args: { cardIds: v.array(v.id("cardChecklist")) },
  returns: v.array(catalogCardPhotosValidator),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    if (args.cardIds.length > MAX_CATALOG_FOR_CARDS) {
      refuse(COLLECTION_ERRORS.limit, `Ask for at most ${MAX_CATALOG_FOR_CARDS} cards at once.`);
    }
    const out: Array<Infer<typeof catalogCardPhotosValidator>> = [];
    for (const cardId of new Set(args.cardIds)) {
      const live = await liveCatalogPhotosOf(ctx, cardId);
      const edits = await editStatesOf(ctx, cardId);
      if (live.length === 0 && edits.length === 0) continue;
      const entry: Infer<typeof catalogCardPhotosValidator> = { cardId };
      for (const row of live) entry[row.side] = photoOut(row);
      if (edits.length > 0) entry.edits = edits;
      out.push(entry);
    }
    return out;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// Admin edits (turn + crop). `photoEdits.ts` and `photoEditRows.ts` drive
// these, as they do a copy photo's (NEO-481); the rows are written here.
// An edit is a NEW row (`source: "edit"`, new token) rendered from the side's
// live photo in the background; its commit retires that row to `replaced`.
// ───────────────────────────────────────────────────────────────────────────

/** What opening a card's stock photo in the viewer needs, or null when the side has none. */
export async function catalogEditSourceFacts(
  ctx: Pick<QueryCtx, "db">,
  cardId: Id<"cardChecklist">,
  side: Side,
): Promise<{ token: string; contentType: ContentType; pendingEdit?: NonNullable<Row["pendingEdit"]> } | null> {
  const live = (await liveCatalogPhotosOf(ctx, cardId)).find((row) => row.side === side);
  if (!live) return null;
  const newest = (await pendingEditRowsOf(ctx, cardId)).filter((row) => row.side === side).at(-1);
  return {
    token: live.token,
    contentType: live.contentType,
    ...(newest?.pendingEdit ? { pendingEdit: newest.pendingEdit } : {}),
  };
}

/**
 * Reserve an edit of one side's live stock photo: the token check, one edit
 * at a time per side, the admin's hourly edit cap, then the pending row.
 */
export async function reserveCatalogEditPhoto(
  ctx: MutationCtx,
  args: {
    adminId: string;
    cardId: Id<"cardChecklist">;
    side: Side;
    expectToken: string;
    pendingEdit: NonNullable<Row["pendingEdit"]>;
  },
): Promise<{ photoId: Id<"catalogCardPhotos">; token: string; live: Row }> {
  await requireCard(ctx, args.cardId);
  const live = (await liveCatalogPhotosOf(ctx, args.cardId)).find((row) => row.side === args.side);
  if (!live) refuse(COLLECTION_ERRORS.notFound, CATALOG_PHOTO_COPY.noLivePhoto);
  if (live.token !== args.expectToken) refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.changedSinceOpened);
  const now = Date.now();
  for (const row of await pendingEditRowsOf(ctx, args.cardId)) {
    if (
      row.side === args.side &&
      row.pendingEdit?.status === "rendering" &&
      now - row.pendingEdit.requestedAt < PHOTO_EDIT_RENDER_STALE_MS
    ) {
      refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.stillRendering);
    }
  }
  if ((await recentOf(ctx, args.adminId, "edit", MAX_COPY_PHOTO_EDITS_PER_HOUR, now)) >= MAX_COPY_PHOTO_EDITS_PER_HOUR) {
    refuse(COLLECTION_ERRORS.limit, CATALOG_PHOTO_COPY.editCap);
  }
  const token = newToken();
  const photoId = await ctx.db.insert("catalogCardPhotos", {
    cardId: args.cardId,
    side: args.side,
    token,
    // Placeholders until the render reports its files (`commitEditedCatalogPhoto`).
    contentType: "image/jpeg",
    imageBytes: 0,
    thumbBytes: 0,
    status: "pending",
    since: now,
    source: "edit",
    addedBy: args.adminId,
    pendingEdit: args.pendingEdit,
  });
  return { photoId, token, live };
}

/**
 * The edit's files are in R2: it goes live in place of the row carrying
 * `expectToken`, on whichever side that row sits now (a swap meanwhile lands
 * right). If no live row carries that token any more, nothing is written and
 * the reason comes back for the edit row. Every check runs before a write.
 *
 * NEO-976: the edit keeps whose copy and photo a shared photo was made from, and
 * what they said about its version (its border numbers aside: they were
 * measured on the uncut picture). It carries no `needsReview` (an admin made
 * it), while the row it replaced keeps its own, so an Undo brings that one back
 * as unreviewed as it was.
 */
export async function commitEditedCatalogPhoto(
  ctx: MutationCtx,
  args: {
    photoId: Id<"catalogCardPhotos">;
    expectToken: string;
    contentType: ContentType;
    imageBytes: number;
    thumbBytes: number;
    width: number;
    height: number;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const photo = await ctx.db.get(args.photoId);
  if (!photo || photo.status !== "pending" || photo.source !== "edit") {
    return { ok: false, error: CATALOG_PHOTO_COPY.editExpired };
  }
  if (!bytesInRange(args.imageBytes, args.thumbBytes)) return { ok: false, error: CATALOG_PHOTO_COPY.tooBig };
  const problem = catalogSizeProblem(args);
  if (problem) return { ok: false, error: problem };
  const live = await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_token", (q) => q.eq("token", args.expectToken))
    .unique();
  if (!(await ctx.db.get(photo.cardId)) || !live || live.status !== "live" || live.cardId !== photo.cardId) {
    return { ok: false, error: CATALOG_PHOTO_COPY.changedWhileRendering };
  }
  const now = Date.now();
  await ctx.db.patch(live._id, { status: "replaced", since: now });
  await ctx.db.patch(photo._id, {
    status: "live",
    side: live.side,
    since: now,
    replacesPhotoId: live._id,
    contentType: args.contentType,
    imageBytes: args.imageBytes,
    thumbBytes: args.thumbBytes,
    width: args.width,
    height: args.height,
    pendingEdit: undefined,
    ...(live.copyId ? { copyId: live.copyId } : {}),
    ...(live.copyPhotoId ? { copyPhotoId: live.copyPhotoId } : {}),
    ...(live.sharedBy ? { sharedBy: live.sharedBy } : {}),
    ...(live.fromScan ? { fromScan: live.fromScan } : {}),
    ...(live.evidence !== undefined ? { evidence: live.evidence } : {}),
  });
  await syncStockReference(ctx, photo.cardId);
  return { ok: true };
}

/** The edit's render failed: the row keeps the edit and says why, for Try again. The live photo is untouched. */
export async function failEditedCatalogPhoto(
  ctx: MutationCtx,
  photoId: Id<"catalogCardPhotos">,
  error: string,
): Promise<void> {
  const photo = await ctx.db.get(photoId);
  if (!photo || photo.status !== "pending" || photo.source !== "edit" || !photo.pendingEdit) return;
  await ctx.db.patch(photo._id, { pendingEdit: { ...photo.pendingEdit, status: "failed", error } });
}

/** Clear a failed edit's message on one side. The row stays, unshown, until the sweep (so the cap still counts it). */
export async function dismissFailedCatalogEdits(
  ctx: MutationCtx,
  cardId: Id<"cardChecklist">,
  side: Side,
): Promise<void> {
  for (const row of await pendingEditRowsOf(ctx, cardId)) {
    if (row.side === side && row.pendingEdit?.status === "failed") await ctx.db.patch(row._id, { pendingEdit: undefined });
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Renders: a suggestion's, a "Request a card" photo's or a shared photo's
// catalog copy (`photoEdits.renderCatalogPhoto` / `renderSharedPhoto` call
// these)
// ───────────────────────────────────────────────────────────────────────────

// ───────────────────────────────────────────────────────────────────────────
// NEO-976: a photo its owner shared
// ───────────────────────────────────────────────────────────────────────────

export type SharedPhotoSource = (typeof SHARED_PHOTO_SOURCES)[number];
export const sharedPhotoSourceValidator = v.union(
  v.literal("scan"),
  v.literal("handPhoto"),
  v.literal("ownerLoad"),
);

function isSharedSource(source: Row["source"]): source is SharedPhotoSource {
  return (SHARED_PHOTO_SOURCES as readonly string[]).includes(source);
}

/** Why a shared copy photo may not become a card's stock photo. */
export type SharedPhotoRefusal =
  | "photoGone"
  | "rejected"
  | "cardGone"
  | "copyMoved"
  | "graded"
  | "copyGone"
  | "noConsent"
  | "sideTaken";

/**
 * Whether this owner said yes to sharing (`stockPhotoConsent`). With
 * `offeredAt`, also that the yes is no newer than the offer: one made before
 * sharing was turned off stays dead once it is turned on again.
 */
export async function ownerSharesPhotos(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
  offeredAt?: number,
): Promise<boolean> {
  const profile = await ctx.db
    .query("userProfiles")
    .withIndex("by_user", (q) => q.eq("userId", ownerId))
    .first();
  const consent = profile?.stockPhotoConsent;
  return consent?.allowed === true && (offeredAt === undefined || consent.at <= offeredAt);
}

/** Landed edits one offer is followed through, at most. */
const MAX_FOLLOWED_EDITS = 20;

/**
 * The photo an offer of `photoId` is for now: itself while live, else the
 * copy's live photo that is that one turned or cropped (each edit points at the
 * row it replaced, `replacesPhotoId`), or, for an edit since undone, the photo
 * the Undo restored (or a later edit of that). Null when it is gone, or another
 * upload took its place. An edit still rendering has replaced nothing yet.
 */
export async function currentCopyPhoto(
  ctx: Pick<QueryCtx, "db">,
  photoId: Id<"collectionCopyPhotos">,
): Promise<Doc<"collectionCopyPhotos"> | null> {
  const offered = await ctx.db.get(photoId);
  if (!offered) return null;
  if (offered.status === "live") return offered;
  if (offered.status !== "replaced") return null;
  // An edit since undone stands for the photo its Undo restored.
  let meant = offered;
  for (let step = 0; meant.undoneToPhotoId && step < MAX_FOLLOWED_EDITS; step++) {
    const restored = await ctx.db.get(meant.undoneToPhotoId);
    if (!restored) break;
    if (restored.status === "live") return restored;
    meant = restored;
  }
  const live = await ctx.db
    .query("collectionCopyPhotos")
    .withIndex("by_copy_and_status", (q) => q.eq("copyId", offered.copyId).eq("status", "live"))
    .take(2);
  // Both sides: a front/back swap before the edit moved the picture.
  for (const photo of live) {
    if ((await editedFrom(ctx, photo)).includes(meant._id)) return photo;
  }
  return null;
}

/** The rows this photo was edited from, newest first. A swept one ends the chain. */
export async function editedFrom(
  ctx: Pick<QueryCtx, "db">,
  photo: Pick<Doc<"collectionCopyPhotos">, "replacesPhotoId">,
): Promise<Array<Id<"collectionCopyPhotos">>> {
  const ids: Array<Id<"collectionCopyPhotos">> = [];
  let before = photo.replacesPhotoId;
  while (before && ids.length < MAX_FOLLOWED_EDITS) {
    ids.push(before);
    before = (await ctx.db.get(before))?.replacesPhotoId;
  }
  return ids;
}

/** Whether a stock photo made from this copy photo is waiting, or being made. */
export async function alreadyOffered(
  ctx: Pick<QueryCtx, "db">,
  photo: Pick<Doc<"collectionCopyPhotos">, "_id" | "copyId">,
): Promise<boolean> {
  const made = await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_copy", (q) => q.eq("copyId", photo.copyId))
    .take(CARD_ROWS_CAP);
  return made.some((row) => row.copyPhotoId === photo._id && (row.status === "pending" || row.status === "submitted"));
}

type SharedPhotoOffer =
  | { refused: Exclude<SharedPhotoRefusal, "copyMoved"> }
  /** `movedTo`: the card the copy is on now. */
  | { refused: "copyMoved"; movedTo: string }
  | { refused: null; photo: Doc<"collectionCopyPhotos">; card: Doc<"cardChecklist"> };

/**
 * The collector's photo and the card a shared photo is for, while the photo may
 * still be used for it; else why not. One turned or cropped since stands for it
 * (`currentCopyPhoto`), so the returned `photo` may be a newer row than
 * `copyPhotoId`. Refused when:
 *   - the copy photo is gone, replaced by another upload, or rejected;
 *   - the card is gone, or the copy is on another card or graded;
 *   - the copy is gone, unless `soldToo`;
 *   - the owner's consent is not yes, or was given after `offeredAt`.
 */
async function standingSharedPhoto(
  ctx: Pick<QueryCtx, "db">,
  args: {
    copyPhotoId: Id<"collectionCopyPhotos"> | undefined;
    cardId: Id<"cardChecklist">;
    soldToo: boolean;
    offeredAt?: number;
  },
): Promise<SharedPhotoOffer> {
  const photo = args.copyPhotoId ? await currentCopyPhoto(ctx, args.copyPhotoId) : null;
  if (!photo) return { refused: "photoGone" };
  if (photo.stockRejected) return { refused: "rejected" };
  const card = await ctx.db.get(args.cardId);
  if (!card) return { refused: "cardGone" };
  const copy = await ctx.db.get(photo.copyId);
  if (copy) {
    if (copy.cardId !== card._id) return { refused: "copyMoved", movedTo: copy.cardId };
    if (copy.grading !== undefined) return { refused: "graded" };
  } else if (!args.soldToo) {
    return { refused: "copyGone" };
  }
  if (!(await ownerSharesPhotos(ctx, photo.ownerId, args.offeredAt))) return { refused: "noConsent" };
  return { refused: null, photo, card };
}

/**
 * Whether a shared render may go ahead: `standingSharedPhoto` (`ownerLoad` also
 * takes sold copies' photos), and its side has no live stock photo (the first
 * one wins). Asked when the render starts and again when it commits.
 */
export async function offerableSharedPhoto(
  ctx: Pick<QueryCtx, "db">,
  args: {
    copyPhotoId: Id<"collectionCopyPhotos"> | undefined;
    cardId: Id<"cardChecklist">;
    source: SharedPhotoSource;
    offeredAt?: number;
  },
): Promise<SharedPhotoOffer> {
  const offer = await standingSharedPhoto(ctx, { ...args, soldToo: args.source === "ownerLoad" });
  if (offer.refused !== null) return offer;
  const live = await liveCatalogPhotosOf(ctx, offer.card._id);
  return live.some((r) => r.side === offer.photo.side) ? { refused: "sideTaken" } : offer;
}

/**
 * Queue one shared copy photo to become the card's stock photo, on the
 * `stockPhotoPool` lane (`photoEdits.renderSharedPhoto`). `goesLive`: live at
 * once (still to be reviewed), else waiting for an admin. Nothing is written
 * until the render starts, and whether the photo may be used is checked there
 * and again at commit. Render tickets and hourly caps do not apply. Whether to
 * offer at all, and any daily cap, is the caller's. `offeredAt` is when it was
 * first offered, which a later yes does not revive (`ownerSharesPhotos`).
 */
export async function offerSharedPhoto(
  ctx: MutationCtx,
  args: {
    copyPhotoId: Id<"collectionCopyPhotos">;
    cardId: Id<"cardChecklist">;
    source: SharedPhotoSource;
    goesLive: boolean;
    offeredAt: number;
  },
): Promise<void> {
  await stockPhotoPool.enqueueAction(ctx, internal.photoEdits.renderSharedPhoto, {
    copyPhotoId: args.copyPhotoId,
    cardId: args.cardId,
    source: args.source,
    goesLive: args.goesLive,
    offeredAt: args.offeredAt,
  });
}

/**
 * A shared render is starting: write its `pending` row (made now rather than
 * at the offer, so a long queue is never swept) and say what to render. Null:
 * the photo may not be used, so nothing is rendered.
 */
export const beginSharedRender = internalMutation({
  args: {
    copyPhotoId: v.id("collectionCopyPhotos"),
    cardId: v.id("cardChecklist"),
    source: sharedPhotoSourceValidator,
    offeredAt: v.number(),
  },
  returns: v.union(
    v.null(),
    v.object({
      photoId: v.id("catalogCardPhotos"),
      token: v.string(),
      from: v.object({ token: v.string(), contentType: contentTypeValidator }),
    }),
  ),
  handler: async (ctx, args) => {
    let offer = await offerableSharedPhoto(ctx, args);
    // Change version moved the copy while its hand photo was queued: the offer
    // goes with it, and still waits. (Its scans are offered again by the move.)
    if (offer.refused === "copyMoved" && args.source === "handPhoto") {
      const movedTo = ctx.db.normalizeId("cardChecklist", offer.movedTo);
      if (movedTo) offer = await offerableSharedPhoto(ctx, { ...args, cardId: movedTo });
    }
    if (offer.refused !== null) return null;
    const { photo, card } = offer;
    // Two offers can end up naming one photo (an edit, a move): one row.
    if (await alreadyOffered(ctx, photo)) return null;
    const token = newToken();
    const photoId = await ctx.db.insert("catalogCardPhotos", {
      cardId: card._id,
      side: photo.side,
      token,
      // Placeholders until the render reports its files (`commitRender`); the render always writes JPEG.
      contentType: "image/jpeg",
      imageBytes: 0,
      thumbBytes: 0,
      status: "pending",
      since: Date.now(),
      source: args.source,
      addedBy: photo.ownerId,
      copyId: photo.copyId,
      copyPhotoId: photo._id,
      sharedBy: photo.ownerId,
      needsReview: true,
      checklistId: card.selectorOptionId,
    });
    return { photoId, token, from: { token: photo.token, contentType: photo.contentType } };
  },
});

/** A shared render's files are in R2: live or waiting, or dropped with its files. */
async function commitSharedRender(
  ctx: MutationCtx,
  row: Row,
  source: SharedPhotoSource,
  files: Pick<Row, "contentType" | "imageBytes" | "thumbBytes" | "width" | "height">,
  goesLive: boolean,
  offeredAt: number | undefined,
): Promise<boolean> {
  const offer = await offerableSharedPhoto(ctx, {
    copyPhotoId: row.copyPhotoId,
    cardId: row.cardId,
    source,
    offeredAt,
  });
  if (offer.refused !== null) {
    await deleteCatalogPhotoRows(ctx, [{ ...row, ...files }]);
    return false;
  }
  // Turned or cropped while this rendered: these files show the old picture,
  // so they go and the new one takes its place in the queue.
  if (offer.photo._id !== row.copyPhotoId) {
    await deleteCatalogPhotoRows(ctx, [{ ...row, ...files }]);
    await offerSharedPhoto(ctx, {
      copyPhotoId: offer.photo._id,
      cardId: row.cardId,
      source,
      goesLive,
      offeredAt: offeredAt ?? row._creationTime,
    });
    return false;
  }
  const now = Date.now();
  // Filed as the copy stands now: a front/back swap during the render moved the photo.
  const patch = {
    ...files,
    side: offer.photo.side,
    copyId: offer.photo.copyId,
    checklistId: offer.card.selectorOptionId,
    ...(await stockPhotoEvidence(ctx, offer.photo, offer.card._id)),
  };
  if (goesLive) await goLive(ctx, { ...row, side: offer.photo.side }, now, patch);
  else await ctx.db.patch(row._id, { ...patch, status: "submitted", since: now });
  return true;
}

/**
 * The render's files are in R2. A suggestion becomes `submitted` (the crew's
 * to review); a "Request a card" photo goes live on its side, and its upload
 * is deleted; NEO-976: a shared photo goes live or waits (`goesLive`), or is
 * dropped (`offerableSharedPhoto`). Returns false when nothing kept the files
 * (withdrawn, declined, swept or dropped meanwhile): the caller deletes the
 * files it just wrote.
 */
export const commitRender = internalMutation({
  args: {
    photoId: v.id("catalogCardPhotos"),
    contentType: contentTypeValidator,
    imageBytes: v.number(),
    thumbBytes: v.number(),
    width: v.number(),
    height: v.number(),
    /** The render ticket (`photoEditTickets`) this settles. */
    ticketId: v.optional(v.id("photoEditTickets")),
    /** NEO-976, a shared photo: live at once. Absent: it waits for an admin. */
    goesLive: v.optional(v.boolean()),
    /** NEO-976, a shared photo: when it was offered (`ownerSharesPhotos`). */
    offeredAt: v.optional(v.number()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    await settleTicket(ctx, args.ticketId);
    const row = await ctx.db.get(args.photoId);
    if (!row || row.status !== "pending") return false;
    const files = {
      contentType: args.contentType,
      imageBytes: args.imageBytes,
      thumbBytes: args.thumbBytes,
      width: args.width,
      height: args.height,
    };
    if (isSharedSource(row.source)) {
      return await commitSharedRender(ctx, row, row.source, files, args.goesLive === true, args.offeredAt);
    }
    if (row.source !== "suggestion" && row.source !== "cardRequest") return false;
    if (!(await ctx.db.get(row.cardId))) {
      await deleteCatalogPhotoRows(ctx, [{ ...row, ...files }]);
      return true;
    }
    const now = Date.now();
    if (row.source === "suggestion") {
      await ctx.db.patch(row._id, { ...files, status: "submitted", since: now });
      return true;
    }
    if (row.fromStorageId && (await ctx.db.system.get(row.fromStorageId))) await ctx.storage.delete(row.fromStorageId);
    await goLive(ctx, row, now, { ...files, fromStorageId: undefined });
    await tellCardRequestOutcome(ctx, row);
    return true;
  },
});

/**
 * The render failed: the row is `failed` (swept within the hour), and a
 * "Request a card" upload goes now (and its thread hears how it came out).
 */
export const failRender = internalMutation({
  args: { photoId: v.id("catalogCardPhotos"), ticketId: v.optional(v.id("photoEditTickets")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await settleTicket(ctx, args.ticketId);
    const row = await ctx.db.get(args.photoId);
    if (!row || row.status !== "pending") return null;
    if (row.source !== "suggestion" && row.source !== "cardRequest" && !isSharedSource(row.source)) return null;
    if (row.fromStorageId && (await ctx.db.system.get(row.fromStorageId))) await ctx.storage.delete(row.fromStorageId);
    await ctx.db.patch(row._id, { status: "failed", since: Date.now(), fromStorageId: undefined });
    await tellCardRequestOutcome(ctx, row);
    return null;
  },
});

/**
 * NEO-381 — an admin approving a "Request a card" chose "Also use as the
 * stock photo": each of the private card's photos becomes a pending row on
 * the NB card, rendered to the catalog size in the background, then live on
 * its side. The caller must NOT delete these uploads: the render reads them,
 * and its commit, its failure or the sweep deletes them. Returns the sides
 * queued. Nothing about the choice is stored (invariant 9). Each row names
 * the card request (`requestId`) so the render can tell its thread how it
 * came out (`tellCardRequestOutcome`).
 */
export async function queueCardRequestPhotos(
  ctx: MutationCtx,
  args: {
    adminId: string;
    /** The card request being approved, whose thread hears the outcome. */
    requestId: Id<"requests">;
    cardId: Id<"cardChecklist">;
    photos: ReadonlyArray<{ side: Side; storageId: Id<"_storage"> }>;
  },
): Promise<number> {
  if (args.photos.length === 0) return 0;
  await requireCard(ctx, args.cardId);
  const now = Date.now();
  const recent = await recentOf(
    ctx,
    args.adminId,
    "cardRequest",
    MAX_CATALOG_CARD_REQUEST_PHOTOS_PER_HOUR,
    now,
  );
  if (recent + args.photos.length > MAX_CATALOG_CARD_REQUEST_PHOTOS_PER_HOUR) {
    refuse(COLLECTION_ERRORS.limit, CATALOG_PHOTO_COPY.cardRequestCap);
  }
  let queued = 0;
  for (const photo of args.photos) {
    const meta = await ctx.db.system.get(photo.storageId);
    if (!meta) continue;
    // The admin's render ticket: the same per-person rate and in-flight limits as an edit's.
    const ticketId = await takeRenderTicket(ctx, args.adminId, now, CATALOG_PHOTO_COPY.ticketCap);
    const token = newToken();
    const photoId = await ctx.db.insert("catalogCardPhotos", {
      cardId: args.cardId,
      side: photo.side,
      token,
      // Placeholders until the render reports its files (`commitRender`); the render always writes JPEG.
      contentType: "image/jpeg",
      imageBytes: 0,
      thumbBytes: 0,
      status: "pending",
      since: now,
      source: "cardRequest",
      addedBy: args.adminId,
      requestId: args.requestId,
      fromStorageId: photo.storageId,
    });
    await ctx.scheduler.runAfter(0, internal.photoEdits.renderCatalogPhoto, {
      photoId,
      token,
      purpose: "add",
      from: { kind: "storage", storageId: photo.storageId, contentType: meta.contentType ?? "" },
      ticketId,
    });
    queued += 1;
  }
  return queued;
}

// ───────────────────────────────────────────────────────────────────────────
// Collector: suggest, withdraw, read
// ───────────────────────────────────────────────────────────────────────────

/**
 * Suggest the photos of one of the caller's copies as the card's stock photo
 * (both live sides, or `sides`). A catalog card only, never a private one;
 * one open photo request per collector and card; an hourly cap on sides.
 * Opens a `photo` request (the optional `note` is its first message) and
 * copies each side into its own catalog key in the background, downscaled, so
 * removing the copy or its photo later never removes the suggestion. Allowed
 * when the card already has a stock photo: approval replaces that side.
 */
export const submit = mutation({
  args: {
    copyId: v.id("collectionCopies"),
    sides: v.optional(v.array(photoSideValidator)),
    note: v.optional(v.string()),
  },
  returns: v.object({ requestId: v.id("requests") }),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const copy = await ctx.db.get(args.copyId);
    if (!copy || copy.ownerId !== ownerId) refuse(COLLECTION_ERRORS.notFound, CATALOG_PHOTO_COPY.notYourCopy);
    const cardId = ctx.db.normalizeId("cardChecklist", copy.cardId);
    if (!cardId) refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.privateCard);
    const card = await requireCard(ctx, cardId);
    const wanted = new Set<Side>(args.sides ?? ["front", "back"]);
    const photos = (
      await ctx.db
        .query("collectionCopyPhotos")
        .withIndex("by_copy_and_status", (q) => q.eq("copyId", copy._id).eq("status", "live"))
        .take(2)
    )
      .filter((p) => p.ownerId === ownerId && wanted.has(p.side))
      .sort(bySide);
    if (photos.length === 0) refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.noCopyPhoto);
    const open = await openSuggestionsOf(ctx, ownerId);
    if (open.some((r) => r.subject.cardId === cardId)) refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.alreadySuggested);
    if (open.length >= MAX_OPEN_PHOTO_SUGGESTIONS) refuse(COLLECTION_ERRORS.limit, CATALOG_PHOTO_COPY.tooManyOpen);
    const now = Date.now();
    const recent = await recentOf(ctx, ownerId, "suggestion", MAX_CATALOG_SUGGESTIONS_PER_HOUR, now);
    if (recent + photos.length > MAX_CATALOG_SUGGESTIONS_PER_HOUR) {
      refuse(COLLECTION_ERRORS.limit, CATALOG_PHOTO_COPY.suggestCap);
    }
    // One render ticket per side (security audit): a withdraw or a close deletes
    // the rows `recentOf` counts, never the tickets, so the cap survives both.
    const tickets: Array<Id<"photoEditTickets">> = [];
    for (let i = 0; i < photos.length; i++) tickets.push(await takeRenderTicket(ctx, ownerId, now, CATALOG_PHOTO_COPY.ticketCap));
    const requestId = await createRequest(ctx, {
      kind: "photo",
      ownerId,
      label: await cardLabelOf(ctx, card),
      subject: { cardId },
      detail: { sides: photos.map((p) => p.side) },
      ...(args.note !== undefined ? { note: args.note } : {}),
    });
    for (const [i, photo] of photos.entries()) {
      const token = newToken();
      const photoId = await ctx.db.insert("catalogCardPhotos", {
        cardId,
        side: photo.side,
        token,
        // Placeholders until the render reports its files (`commitRender`); the render always writes JPEG.
        contentType: "image/jpeg",
        imageBytes: 0,
        thumbBytes: 0,
        status: "pending",
        since: now,
        source: "suggestion",
        addedBy: ownerId,
        requestId,
      });
      await ctx.scheduler.runAfter(0, internal.photoEdits.renderCatalogPhoto, {
        photoId,
        token,
        purpose: "add",
        from: { kind: "copy", token: photo.token, contentType: photo.contentType },
        ticketId: tickets[i],
      });
    }
    return { requestId };
  },
});

/**
 * Withdraw one of the caller's photo suggestions: its files and rows, then
 * the request and its thread. Refused once approved (the photo is the card's
 * now).
 */
export const withdraw = mutation({
  args: { requestId: v.id("requests") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const request = await photoRequestOf(ctx, args.requestId);
    if (!request || request.ownerId !== ownerId) refuse(COLLECTION_ERRORS.notFound, CATALOG_PHOTO_COPY.notYourRequest);
    if (statusOf(request) === "added") refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.nothingToWithdraw);
    await deleteCatalogPhotoRows(
      ctx,
      (await rowsOfRequest(ctx, request._id)).filter((row) => row.status !== "live"),
    );
    await deleteRequestWithMessages(ctx, request._id);
    return null;
  },
});

/**
 * The caller's open photo suggestion for one card, or null (the Suggest
 * button shows only without one). A bad or private card id reads as none.
 */
export const mySuggestion = query({
  args: { cardId: v.string() },
  returns: v.union(v.null(), v.object({ requestId: v.id("requests") })),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const cardId = ctx.db.normalizeId("cardChecklist", args.cardId);
    if (!cardId) return null;
    const found = (await openSuggestionsOf(ctx, ownerId)).find((r) => r.subject.cardId === cardId);
    return found ? { requestId: found._id } : null;
  },
});

/**
 * One of the caller's photo requests, for its thread: the card and each
 * suggested side (URLs once rendered). Null for a foreign, malformed or gone
 * id, or another kind.
 */
export const suggestion = query({
  args: { requestId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      requestId: v.id("requests"),
      status: photoRequestStatusValidator,
      cardId: v.id("cardChecklist"),
      card: v.union(catalogCardWithPathValidator, v.null()),
      sides: v.array(suggestedSideValidator),
    }),
  ),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const id = ctx.db.normalizeId("requests", args.requestId);
    const request = id ? await photoRequestOf(ctx, id) : null;
    if (!request || request.ownerId !== ownerId) return null;
    const card = await ctx.db.get(request.subject.cardId);
    return {
      requestId: request._id,
      status: statusOf(request),
      cardId: request.subject.cardId,
      card: card ? await new CatalogReader(ctx).cardWithPath(card) : null,
      sides: (await rowsOfRequest(ctx, request._id)).sort(bySide).map(suggestedOut),
    };
  },
});

// ───────────────────────────────────────────────────────────────────────────
// Admin: review, approve, decline
// ───────────────────────────────────────────────────────────────────────────

/**
 * Admin: one photo request in full, for the crew's review: the card, each
 * suggested side and the card's current stock photos. The collector's note
 * and the decision note are on the thread (`requests.crewThread`). Null for a
 * bad or gone id, or another kind.
 */
export const review = query({
  args: { requestId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      requestId: v.id("requests"),
      status: photoRequestStatusValidator,
      label: v.string(),
      ownerId: v.string(),
      requestedAt: v.number(),
      decidedAt: v.optional(v.number()),
      cardId: v.id("cardChecklist"),
      card: v.union(catalogCardWithPathValidator, v.null()),
      sides: v.array(suggestedSideValidator),
      current: v.object({ front: v.optional(catalogPhotoOutValidator), back: v.optional(catalogPhotoOutValidator) }),
    }),
  ),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const id = ctx.db.normalizeId("requests", args.requestId);
    const request = id ? await photoRequestOf(ctx, id) : null;
    if (!request) return null;
    const cardId = request.subject.cardId;
    const card = await ctx.db.get(cardId);
    const current: { front?: CatalogPhotoOut; back?: CatalogPhotoOut } = {};
    for (const row of await liveCatalogPhotosOf(ctx, cardId)) {
      // The suggestion's own row is shown under `sides` once approved.
      if (row.requestId !== request._id) current[row.side] = photoOut(row);
    }
    const status = statusOf(request);
    return {
      requestId: request._id,
      status,
      label: request.label,
      ownerId: request.ownerId,
      requestedAt: request.openedAt,
      ...(status !== "waiting" && request.closedAt !== undefined ? { decidedAt: request.closedAt } : {}),
      cardId,
      card: card ? await new CatalogReader(ctx).cardWithPath(card) : null,
      sides: (await rowsOfRequest(ctx, request._id)).sort(bySide).map(suggestedOut),
      current,
    };
  },
});

/**
 * Admin: approve a photo suggestion. Each rendered side goes live on the
 * card, the side's previous stock photo kept an hour as `replaced`; a side
 * whose render failed is dropped. Closes the request as `added` with the
 * optional note. Refused while a side is still rendering, or when nothing is
 * left to approve.
 */
export const approve = mutation({
  args: { requestId: v.id("requests"), note: v.optional(v.string()) },
  returns: v.object({ sides: v.number() }),
  handler: async (ctx, args) => {
    const adminId = await requireAdmin(ctx);
    const request = await photoRequestOf(ctx, args.requestId);
    if (!request) refuse(COLLECTION_ERRORS.notFound, CATALOG_PHOTO_COPY.requestGone);
    if (statusOf(request) === "added") refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.alreadyAdded);
    const note = cleanText(args.note, MAX_DECISION_NOTE, "note");
    const rows = await rowsOfRequest(ctx, request._id);
    if (rows.some((row) => row.status === "pending")) refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.stillMaking);
    const ready = rows.filter((row) => row.status === "submitted").sort(bySide);
    if (ready.length === 0) refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.nothingToApprove);
    await requireCard(ctx, request.subject.cardId);
    const now = Date.now();
    for (const row of ready) await goLive(ctx, row, now);
    await deleteCatalogPhotoRows(
      ctx,
      rows.filter((row) => row.status === "failed"),
    );
    await decide(ctx, request, adminId, "added", note);
    return { sides: ready.length };
  },
});

/**
 * Admin: decline a waiting photo suggestion, with an optional note the
 * collector reads. Its files and rows are deleted now; the collector can
 * suggest again. A reply on a declined one does not reopen it
 * (`requests.postMessage`).
 */
export const decline = mutation({
  args: { requestId: v.id("requests"), note: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const adminId = await requireAdmin(ctx);
    const request = await photoRequestOf(ctx, args.requestId);
    if (!request) refuse(COLLECTION_ERRORS.notFound, CATALOG_PHOTO_COPY.requestGone);
    if (statusOf(request) !== "waiting") refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.notWaiting);
    const note = cleanText(args.note, MAX_DECISION_NOTE, "note");
    await deleteCatalogPhotoRows(
      ctx,
      (await rowsOfRequest(ctx, request._id)).filter((row) => row.status !== "live"),
    );
    await decide(ctx, request, adminId, "declined", note);
    return null;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// NEO-976: admins review the shared photos
//
// The list is every shared photo still carrying `needsReview`, in two states:
// `live` (already shown and matched against) and `waiting` (shown to nobody).
// A row keeps `needsReview` when it leaves `live`, so the index also holds
// replaced, rejected and unfinished rows: `reviewStateOf` leaves them out.
//
// A rejected photo is kept for Undo's hour, as a removed one is, then swept:
// a live one as `replaced`, a waiting one as `failed` with its size (which a
// render that failed never has), so `undoRemove` can't bring it up live.
// Nothing about the collector is ever returned.
// ───────────────────────────────────────────────────────────────────────────

type ReviewState = "live" | "waiting";
const reviewStateValidator = v.union(v.literal("live"), v.literal("waiting"));

function reviewStateOf(row: Row): ReviewState | null {
  if (!row.needsReview) return null;
  if (row.status === "live") return "live";
  return row.status === "submitted" && row.requestId === undefined ? "waiting" : null;
}

/**
 * NEO-976 — how many photos the review list shows (live but not reviewed, plus
 * waiting), to `UNREAD_BADGE_CAP`: the count on the admin tab, the Collector
 * Requests sub-tab and the Shared photos chip. Those subscribe to it, so it
 * reads at most cap + 1 rows, shared by the two statuses the list keeps.
 */
export const reviewCount = query({
  args: {},
  returns: v.object({ count: v.number(), more: v.boolean() }),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    let read = 0;
    let count = 0;
    for (const status of ["live", "submitted"] as const) {
      if (read > UNREAD_BADGE_CAP) break;
      const rows = await ctx.db
        .query("catalogCardPhotos")
        .withIndex("by_needs_review_and_status", (q) => q.eq("needsReview", true).eq("status", status))
        .take(UNREAD_BADGE_CAP + 1 - read);
      read += rows.length;
      count += rows.filter((row) => reviewStateOf(row) !== null).length;
    }
    return { count: Math.min(count, UNREAD_BADGE_CAP), more: count > UNREAD_BADGE_CAP };
  },
});

const reviewChecklistValidator = v.object({
  checklistId: v.id("selectorOptions"),
  set: v.union(setRefValidator, v.null()),
  variant: v.union(variantRefValidator, v.null()),
  liveCount: v.number(),
  waitingCount: v.number(),
  more: v.boolean(),
});

/** One checklist's counts to review; `read` is the rows it took. */
async function reviewCountsOf(ctx: Pick<QueryCtx, "db">, checklistId: Id<"selectorOptions">) {
  const rows = await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_needs_review_and_checklist", (q) => q.eq("needsReview", true).eq("checklistId", checklistId))
    .take(REVIEW_COUNT_CAP + 1);
  const states = rows.slice(0, REVIEW_COUNT_CAP).map(reviewStateOf);
  return {
    liveCount: states.filter((s) => s === "live").length,
    waitingCount: states.filter((s) => s === "waiting").length,
    more: rows.length > REVIEW_COUNT_CAP,
    read: rows.length,
  };
}

/**
 * The checklists with photos to review, a page at a time: each one's set and
 * variant, how many are live but not reviewed and how many are waiting.
 * `more` says a checklist has more rows than were counted. Pages go by
 * checklist id (pass `next` back as `after`); within a page, those with
 * waiting photos come first (`waitingFirst`, which a screen holding several
 * pages applies to all of them).
 *
 * Counting reads every row it counts (up to a few thousand a page), so a
 * screen reads this once on demand (`useConvex().query`) and again after it
 * acts, never as a subscription: it would re-run on each approve.
 */
export const reviewChecklists = query({
  args: { after: v.optional(v.id("selectorOptions")) },
  returns: v.object({
    checklists: v.array(reviewChecklistValidator),
    next: v.union(v.id("selectorOptions"), v.null()),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const reader = new CatalogReader(ctx);
    const checklists = [];
    let last = args.after;
    let read = 0;
    let next: Id<"selectorOptions"> | null = null;
    for (;;) {
      if (checklists.length >= REVIEW_CHECKLISTS_PAGE || read >= REVIEW_READ_BUDGET) {
        next = last ?? null;
        break;
      }
      const after = last;
      // One seek per checklist: the first row past the one before it.
      const first = await ctx.db
        .query("catalogCardPhotos")
        .withIndex("by_needs_review_and_checklist", (q) =>
          after === undefined ? q.eq("needsReview", true) : q.eq("needsReview", true).gt("checklistId", after),
        )
        .first();
      const checklistId = first?.checklistId;
      if (!checklistId) break;
      const counts = await reviewCountsOf(ctx, checklistId);
      const { liveCount, waitingCount, more } = counts;
      read += counts.read;
      last = checklistId;
      if (liveCount === 0 && waitingCount === 0 && !more) continue;
      checklists.push({
        checklistId,
        set: await reader.setRef(checklistId),
        variant: await reader.variantRef(checklistId),
        liveCount,
        waitingCount,
        more,
      });
    }
    return { checklists: waitingFirst(checklists), next };
  },
});

/**
 * One checklist's line of the review list, by id: for a direct link to one the
 * list has not paged to, or one with nothing left (counts of 0). Null for an id
 * that is not a catalog row's. Read on demand, as `reviewChecklists` is.
 */
export const reviewChecklist = query({
  args: { checklistId: v.string() },
  returns: v.union(reviewChecklistValidator, v.null()),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const checklistId = ctx.db.normalizeId("selectorOptions", args.checklistId);
    if (!checklistId || !(await ctx.db.get(checklistId))) return null;
    const reader = new CatalogReader(ctx);
    const { liveCount, waitingCount, more } = await reviewCountsOf(ctx, checklistId);
    return {
      checklistId,
      set: await reader.setRef(checklistId),
      variant: await reader.variantRef(checklistId),
      liveCount,
      waitingCount,
      more,
    };
  },
});

const reviewPhotoValidator = v.object({
  photoId: v.id("catalogCardPhotos"),
  cardId: v.id("cardChecklist"),
  /** The same for the front and back of one copy: show them together. */
  pairKey: v.string(),
  side: photoSideValidator,
  state: reviewStateValidator,
  /** A waiting photo whose card already has a live photo on this side. */
  sideTaken: v.boolean(),
  /** A waiting photo its collector added by hand. */
  byHand: v.boolean(),
  card: catalogCardWithPathValidator,
  imageUrl: v.string(),
  thumbUrl: v.string(),
  width: v.optional(v.number()),
  height: v.optional(v.number()),
});

/**
 * What a card's two sides share when they are of one copy: the first stock
 * photo made from that copy, never the copy's own id.
 */
async function pairKeyOf(ctx: Pick<QueryCtx, "db">, row: Row): Promise<string> {
  const first = row.copyId
    ? await ctx.db
        .query("catalogCardPhotos")
        .withIndex("by_copy", (q) => q.eq("copyId", row.copyId))
        .first()
    : null;
  return `${row.cardId}:${(first ?? row)._id}`;
}

/**
 * One checklist's photos to review, oldest first. A page can hold fewer than
 * asked for (rows with nothing to review are left out), and a card's two
 * sides may land on two pages: group by `pairKey`.
 */
export const reviewPhotos = query({
  args: { checklistId: v.id("selectorOptions"), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(reviewPhotoValidator),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const result = await ctx.db
      .query("catalogCardPhotos")
      .withIndex("by_needs_review_and_checklist", (q) =>
        q.eq("needsReview", true).eq("checklistId", args.checklistId),
      )
      .paginate({
        ...args.paginationOpts,
        numItems: Math.min(args.paginationOpts.numItems, MAX_REVIEW_PHOTOS_PER_CALL),
      });
    const reader = new CatalogReader(ctx);
    const page: Array<Infer<typeof reviewPhotoValidator>> = [];
    // Each card's live sides, read once: at most two rows a card.
    const liveSides = new Map<Id<"cardChecklist">, Set<Side>>();
    const sidesOf = async (cardId: Id<"cardChecklist">) => {
      let sides = liveSides.get(cardId);
      if (!sides) {
        sides = new Set((await liveCatalogPhotosOf(ctx, cardId)).map((r) => r.side));
        liveSides.set(cardId, sides);
      }
      return sides;
    };
    for (const row of result.page) {
      const state = reviewStateOf(row);
      if (!state) continue;
      const card = await ctx.db.get(row.cardId);
      if (!card) continue;
      page.push({
        photoId: row._id,
        cardId: row.cardId,
        pairKey: await pairKeyOf(ctx, row),
        side: row.side,
        state,
        sideTaken: state === "waiting" && (await sidesOf(row.cardId)).has(row.side),
        byHand: state === "waiting" && row.source === "handPhoto",
        card: await reader.cardWithPath(card),
        ...catalogPhotoUrlsOf(row),
        ...(row.width !== undefined ? { width: row.width } : {}),
        ...(row.height !== undefined ? { height: row.height } : {}),
      });
    }
    return { ...result, page };
  },
});

/** The other line of a split save (NEO-974), which took the same scans. */
async function splitPartnersOf(
  ctx: Pick<QueryCtx, "db">,
  copyId: Id<"collectionCopies">,
): Promise<Array<Id<"collectionCopies">>> {
  const pair =
    (await ctx.db
      .query("intakeMatches")
      .withIndex("by_saved_copy", (q) => q.eq("savedCopyId", copyId))
      .first()) ??
    (await ctx.db
      .query("intakeMatches")
      .withIndex("by_saved_rest_copy", (q) => q.eq("savedRestCopyId", copyId))
      .first());
  if (!pair?.savedCopyId || !pair.savedRestCopyId) return [];
  return [pair.savedCopyId, pair.savedRestCopyId].filter((id) => id !== copyId);
}

/** Rows one picture's token is read for, when a rejection marks them. */
const SAME_PICTURE_CAP = 200;

/**
 * The collector's photos a rejection or removal of this stock photo marks (and
 * its Undo clears): the one it was made from, the copy's current photo on that side,
 * a split save's other line's, and the same picture on any other of the
 * collector's copies (NEO-973 `passPhotosOn` shares its token).
 */
async function rejectedSourcesOf(ctx: Pick<QueryCtx, "db">, row: Row): Promise<Array<Id<"collectionCopyPhotos">>> {
  const ids = new Set<Id<"collectionCopyPhotos">>();
  const source = row.copyPhotoId ? await ctx.db.get(row.copyPhotoId) : null;
  if (source) ids.add(source._id);
  const copyId = source?.copyId ?? row.copyId;
  if (copyId) {
    // The source photo's side, not the stock row's: an admin's swap moves only the latter.
    const side = source?.side ?? row.side;
    for (const id of [copyId, ...(await splitPartnersOf(ctx, copyId))]) {
      const live = await ctx.db
        .query("collectionCopyPhotos")
        .withIndex("by_copy_and_status", (q) => q.eq("copyId", id).eq("status", "live"))
        .take(2);
      for (const photo of live) if (photo.side === side) ids.add(photo._id);
    }
  }
  for (const id of [...ids]) {
    const photo = await ctx.db.get(id);
    if (!photo) continue;
    // One row per copy that ever held the picture: a handful.
    const same = await ctx.db
      .query("collectionCopyPhotos")
      .withIndex("by_token", (q) => q.eq("token", photo.token))
      .take(SAME_PICTURE_CAP);
    for (const other of same) if (other.ownerId === photo.ownerId) ids.add(other._id);
  }
  return [...ids];
}

/**
 * Approve one photo: a live one is marked reviewed; a waiting one goes live, or
 * is dropped if its side has a photo by now or it may not be used any more
 * (`standingSharedPhoto`; its copy may have sold). One made before sharing was
 * turned off stays dead once it is turned on again (`offeredAt`).
 */
async function approveShared(ctx: MutationCtx, row: Row, now: number): Promise<"approved" | "dropped" | "skipped"> {
  const state = reviewStateOf(row);
  if (!state || !(await ctx.db.get(row.cardId))) return "skipped";
  const reviewed = { needsReview: undefined, checklistId: undefined };
  if (state === "live") {
    await ctx.db.patch(row._id, reviewed);
    await syncStockReference(ctx, row.cardId);
    return "approved";
  }
  const offer = await standingSharedPhoto(ctx, {
    copyPhotoId: row.copyPhotoId,
    cardId: row.cardId,
    soldToo: true,
    offeredAt: row._creationTime,
  });
  // The side the collector's photo is on now: they may have swapped front and back since.
  const side = offer.refused === null ? offer.photo.side : row.side;
  if (offer.refused !== null || (await liveCatalogPhotosOf(ctx, row.cardId)).some((r) => r.side === side)) {
    await deleteCatalogPhotoRows(ctx, [row]);
    return "dropped";
  }
  if (side !== row.side) await ctx.db.patch(row._id, { side });
  await goLive(ctx, { ...row, side }, now, reviewed);
  return "approved";
}

/** Reject one photo (`at` stamps it, for Undo's hour). False when it isn't waiting for review. */
async function rejectShared(ctx: MutationCtx, row: Row, at: number): Promise<boolean> {
  const state = reviewStateOf(row);
  if (!state) return false;
  for (const id of await rejectedSourcesOf(ctx, row)) await ctx.db.patch(id, { stockRejected: true });
  if (state === "live") {
    await ctx.db.patch(row._id, { status: "replaced", since: at, replacesPhotoId: undefined });
    await syncStockReference(ctx, row.cardId);
  } else {
    await ctx.db.patch(row._id, { status: "failed", since: at });
  }
  return true;
}

/**
 * Put one rejected photo back where it was, inside its hour, as `undoRemove`
 * does: a live one only while its side is still empty.
 */
async function restoreRejected(ctx: MutationCtx, row: Row, now: number): Promise<"restored" | "sideTaken" | "expired"> {
  const wasLive = row.status === "replaced";
  const wasWaiting = row.status === "failed" && row.width !== undefined;
  if (!row.needsReview || (!wasLive && !wasWaiting) || now - row.since > CATALOG_PHOTO_HOLD_MS) return "expired";
  if (!(await ctx.db.get(row.cardId))) return "expired";
  if (wasLive && (await liveCatalogPhotosOf(ctx, row.cardId)).some((r) => r.side === row.side)) return "sideTaken";
  for (const id of await rejectedSourcesOf(ctx, row)) await ctx.db.patch(id, { stockRejected: undefined });
  await ctx.db.patch(row._id, { status: wasLive ? "live" : "submitted", since: now });
  if (wasLive) await syncStockReference(ctx, row.cardId);
  return "restored";
}

/** The named rows that still exist, once each; more than the call's limit is refused. */
async function pickedRows(ctx: Pick<QueryCtx, "db">, photoIds: ReadonlyArray<Id<"catalogCardPhotos">>): Promise<Row[]> {
  if (photoIds.length > MAX_REVIEW_PHOTOS_PER_CALL) refuse(COLLECTION_ERRORS.limit, CATALOG_PHOTO_COPY.tooManyPicked);
  const rows: Row[] = [];
  for (const id of new Set(photoIds)) {
    const row = await ctx.db.get(id);
    if (row) rows.push(row);
  }
  return rows;
}

/**
 * Admin: approve photos, one or up to 50. `dropped` counts waiting photos
 * whose side filled since, or that may not be used any more (sharing turned
 * off, rejected, graded, moved to another card, or taken off the copy);
 * `skipped`, ids with nothing left to review.
 */
export const approvePhotos = mutation({
  args: { photoIds: v.array(v.id("catalogCardPhotos")) },
  returns: v.object({ approved: v.number(), dropped: v.number(), skipped: v.number() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const out = { approved: 0, dropped: 0, skipped: 0 };
    const rows = await pickedRows(ctx, args.photoIds);
    out.skipped = new Set(args.photoIds).size - rows.length;
    const now = Date.now();
    for (const row of rows) out[await approveShared(ctx, row, now)] += 1;
    return out;
  },
});

/**
 * Admin: reject photos, one or up to 50. A live one comes down at once; a
 * waiting one never goes up; neither is offered again. `rejected` is what
 * `undoRejectPhotos` takes.
 */
export const rejectPhotos = mutation({
  args: { photoIds: v.array(v.id("catalogCardPhotos")) },
  returns: v.object({ rejected: v.array(v.id("catalogCardPhotos")), skipped: v.number() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const rows = await pickedRows(ctx, args.photoIds);
    const at = Date.now();
    const rejected: Array<Id<"catalogCardPhotos">> = [];
    for (const row of rows) if (await rejectShared(ctx, row, at)) rejected.push(row._id);
    return { rejected, skipped: new Set(args.photoIds).size - rejected.length };
  },
});

const restoredValidator = { restored: v.number(), sideTaken: v.number(), expired: v.number() };

/** Admin: Undo a rejection, inside its hour. */
export const undoRejectPhotos = mutation({
  args: { photoIds: v.array(v.id("catalogCardPhotos")) },
  returns: v.object(restoredValidator),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const out = { restored: 0, sideTaken: 0, expired: 0 };
    const rows = await pickedRows(ctx, args.photoIds);
    out.expired = new Set(args.photoIds).size - rows.length;
    const now = Date.now();
    for (const row of rows) out[await restoreRejected(ctx, row, now)] += 1;
    return out;
  },
});

const checklistActionValidator = v.union(v.literal("approve"), v.literal("reject"), v.literal("undoReject"));
type ChecklistAction = Infer<typeof checklistActionValidator>;

/**
 * One batch of a whole-checklist pass, then itself again while the checklist
 * has rows left. `at` is when the admin asked: approve and reject take only
 * the photos that were there to see (`since` no later than it) and a
 * rejection stamps it, so `undoReject` puts back exactly that pass's rows.
 *
 * An Undo may run while the rejection is still going. `undoReject` walks the
 * whole checklist: a row the rejection took is put back, and one it has not
 * reached is stamped just past `at`, out of its reach. The rejection also stops
 * itself: `anchor` is the first row it took, and once that row no longer
 * carries `at` it has been undone.
 */
async function checklistPass(
  ctx: MutationCtx,
  args: {
    checklistId: Id<"selectorOptions">;
    action: ChecklistAction;
    at: number;
    cursor: string | null;
    anchor?: Id<"catalogCardPhotos">;
  },
): Promise<{ counts: Record<"approved" | "dropped" | "rejected" | "restored" | "sideTaken", number>; more: boolean }> {
  const counts = { approved: 0, dropped: 0, rejected: 0, restored: 0, sideTaken: 0 };
  let anchor = args.anchor;
  if (args.action === "reject" && anchor) {
    const first = await ctx.db.get(anchor);
    // A row that is gone (its card deleted) says nothing either way.
    if (first && first.since !== args.at) return { counts, more: false };
  }
  const result = await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_needs_review_and_checklist", (q) => q.eq("needsReview", true).eq("checklistId", args.checklistId))
    .paginate({ cursor: args.cursor, numItems: REVIEW_CHECKLIST_BATCH });
  const now = Date.now();
  for (const row of result.page) {
    if (args.action === "undoReject") {
      if (row.since <= args.at && reviewStateOf(row)) {
        await ctx.db.patch(row._id, { since: args.at + 1 });
      } else if (row.since === args.at) {
        // Past `at` even inside the same millisecond, so the rejection never retakes it.
        const out = await restoreRejected(ctx, row, Math.max(now, args.at + 1));
        if (out !== "expired") counts[out] += 1;
      }
    } else if (row.since <= args.at) {
      if (args.action === "approve") {
        const out = await approveShared(ctx, row, now);
        if (out !== "skipped") counts[out] += 1;
      } else if (await rejectShared(ctx, row, args.at)) {
        counts.rejected += 1;
        anchor ??= row._id;
      }
    }
  }
  if (!result.isDone) {
    await ctx.scheduler.runAfter(0, internal.catalogPhotos.continueChecklistReview, {
      ...args,
      cursor: result.continueCursor,
      ...(anchor ? { anchor } : {}),
    });
  }
  return { counts, more: !result.isDone };
}

/** The rest of a whole-checklist approve, reject or Undo (`checklistPass`). */
export const continueChecklistReview = internalMutation({
  args: {
    checklistId: v.id("selectorOptions"),
    action: checklistActionValidator,
    at: v.number(),
    cursor: v.union(v.string(), v.null()),
    anchor: v.optional(v.id("catalogCardPhotos")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await checklistPass(ctx, args);
    return null;
  },
});

/**
 * Admin: approve every photo of one checklist. The counts are this first
 * batch's; `more` says the rest is being done in the background.
 */
export const approveChecklist = mutation({
  args: { checklistId: v.id("selectorOptions") },
  returns: v.object({ approved: v.number(), dropped: v.number(), more: v.boolean() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const { counts, more } = await checklistPass(ctx, {
      checklistId: args.checklistId,
      action: "approve",
      at: Date.now(),
      cursor: null,
    });
    return { approved: counts.approved, dropped: counts.dropped, more };
  },
});

/**
 * Admin: reject every photo of one checklist. `rejectedAt` is what
 * `undoRejectChecklist` takes; the count is the first batch's.
 */
export const rejectChecklist = mutation({
  args: { checklistId: v.id("selectorOptions") },
  returns: v.object({ rejected: v.number(), more: v.boolean(), rejectedAt: v.number() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const at = Date.now();
    const { counts, more } = await checklistPass(ctx, {
      checklistId: args.checklistId,
      action: "reject",
      at,
      cursor: null,
    });
    return { rejected: counts.rejected, more, rejectedAt: at };
  },
});

/** Admin: Undo a `rejectChecklist`, inside its hour. The counts are the first batch's. */
export const undoRejectChecklist = mutation({
  args: { checklistId: v.id("selectorOptions"), rejectedAt: v.number() },
  returns: v.object({ restored: v.number(), sideTaken: v.number(), more: v.boolean() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const age = Date.now() - args.rejectedAt;
    if (age < 0 || age > CATALOG_PHOTO_HOLD_MS) {
      refuse(COLLECTION_ERRORS.invalid, CATALOG_PHOTO_COPY.cantUndo);
    }
    const { counts, more } = await checklistPass(ctx, {
      checklistId: args.checklistId,
      action: "undoReject",
      at: args.rejectedAt,
      cursor: null,
    });
    return { restored: counts.restored, sideTaken: counts.sideTaken, more };
  },
});

// ───────────────────────────────────────────────────────────────────────────
// Serving
// ───────────────────────────────────────────────────────────────────────────

/** A served photo by its token (live, or a suggestion waiting on review), for the redirect. */
export const servedByToken = internalQuery({
  args: { token: v.string() },
  returns: v.union(v.null(), v.object({ contentType: contentTypeValidator })),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("catalogCardPhotos")
      .withIndex("by_token", (q) => q.eq("token", args.token))
      .unique();
    return row && (row.status === "live" || row.status === "submitted") ? { contentType: row.contentType } : null;
  },
});

/**
 * `GET /catalog-photo/<token>/<image|thumb>`: a 302 to a signed R2 URL for a
 * live stock photo or a submitted suggestion; 404 for anything else. The
 * shape is checked before any read. A submitted token is only ever handed to
 * its submitter and admins (`suggestion`, `review`).
 */
export const serveCatalogPhoto = httpAction(async (ctx, request) => {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const [, token, size] = parts;
  const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  if (parts.length !== 3 || !TOKEN_RE.test(token ?? "") || (size !== "image" && size !== "thumb")) {
    return notFound();
  }
  const config = r2Config();
  if (!config) return notFound();
  const photo: { contentType: ContentType } | null = await ctx.runQuery(internal.catalogPhotos.servedByToken, { token });
  if (!photo) return notFound();
  const location = await signedGetUrl(config, catalogPhotoObjectKey(token, size, photo.contentType), READ_URL_TTL_SECONDS);
  return new Response(null, {
    status: 302,
    headers: { location, "cache-control": `private, max-age=${READ_URL_TTL_SECONDS - 300}` },
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Cleanup
// ───────────────────────────────────────────────────────────────────────────

/**
 * A deleted card's stock photo rows past what its delete dropped
 * (`cardRowDelete.removeCardRow`, `dropCardCatalogPhotos`): one page, with
 * their files, then itself again while rows are left.
 */
export const sweepPhotosOfDeletedCard = internalMutation({
  args: { cardId: v.id("cardChecklist") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const dropped = await dropCardCatalogPhotos(ctx, args.cardId);
    await syncStockReference(ctx, args.cardId);
    if (dropped.hasMore) {
      await ctx.scheduler.runAfter(0, internal.catalogPhotos.sweepPhotosOfDeletedCard, { cardId: args.cardId });
    }
    return null;
  },
});

/**
 * Hourly (scheduled by `copyPhotos.sweepCopyPhotos`): delete pending rows
 * never finished, replaced rows past Undo's hour, and failed renders, with
 * their files (and a "Request a card" upload a pending row still held). As a
 * backstop it also deletes `submitted` rows whose request is gone or no
 * longer open, or whose card is gone (closing a photo request and deleting a
 * card delete them; this catches any path that did not). NEO-976: a shared
 * photo waiting for review has no request and is kept while its card is there.
 * `after` is the `since` cursor of that walk, set only by the sweep's own
 * continuation.
 */
export const sweepCatalogPhotos = internalMutation({
  args: { after: v.optional(v.number()) },
  returns: v.object({ pending: v.number(), replaced: v.number(), failed: v.number(), orphaned: v.number() }),
  handler: async (ctx, args) => {
    const cutoff = Date.now() - CATALOG_PHOTO_HOLD_MS;
    const stale = async (status: "pending" | "replaced" | "failed") =>
      await ctx.db
        .query("catalogCardPhotos")
        .withIndex("by_status_and_since", (q) => q.eq("status", status).lt("since", cutoff))
        .take(SWEEP_BATCH);
    const pending = args.after === undefined ? await stale("pending") : [];
    const replaced = args.after === undefined ? await stale("replaced") : [];
    const failed = args.after === undefined ? await stale("failed") : [];
    const submitted = await ctx.db
      .query("catalogCardPhotos")
      .withIndex("by_status_and_since", (q) =>
        args.after === undefined ? q.eq("status", "submitted") : q.eq("status", "submitted").gt("since", args.after),
      )
      .take(SWEEP_BATCH);
    const orphaned: Row[] = [];
    const openRequests = new Map<Id<"requests">, boolean>();
    const cardsThere = new Map<Id<"cardChecklist">, boolean>();
    for (const row of submitted) {
      // A row whose card is gone (security audit): nothing can approve it.
      let cardThere = cardsThere.get(row.cardId);
      if (cardThere === undefined) {
        cardThere = (await ctx.db.get(row.cardId)) !== null;
        cardsThere.set(row.cardId, cardThere);
      }
      // NEO-976: a shared photo waiting for review never had a request.
      if (cardThere && row.requestId === undefined && row.needsReview) continue;
      if (!cardThere || row.requestId === undefined) {
        orphaned.push(row);
        continue;
      }
      let open = openRequests.get(row.requestId);
      if (open === undefined) {
        const request = await ctx.db.get(row.requestId);
        open = request !== null && request.state === "open";
        openRequests.set(row.requestId, open);
      }
      if (!open) orphaned.push(row);
    }
    await deleteCatalogPhotoRows(ctx, [...pending, ...replaced, ...failed, ...orphaned]);
    if ([pending, replaced, failed].some((rows) => rows.length === SWEEP_BATCH)) {
      await ctx.scheduler.runAfter(0, internal.catalogPhotos.sweepCatalogPhotos, {});
    }
    if (submitted.length === SWEEP_BATCH) {
      await ctx.scheduler.runAfter(0, internal.catalogPhotos.sweepCatalogPhotos, {
        after: submitted[submitted.length - 1].since,
      });
    }
    return { pending: pending.length, replaced: replaced.length, failed: failed.length, orphaned: orphaned.length };
  },
});
