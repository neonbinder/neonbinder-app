/**
 * NEO-381 — the shared pieces of a catalog card's stock photos
 * (`catalogCardPhotos`): keys, URLs, the live read and the row delete.
 *
 * Kept apart from `convex/catalogPhotos.ts` (the functions) so the modules
 * that only read or delete these rows (`copyPhotos.cardPhotos`,
 * `publicCollection`, `cardRowDelete`, the guards and the resets) import
 * nothing that imports them back. Every write of a row's lifecycle still
 * lives in `catalogPhotos.ts`.
 */

import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";

export type CatalogPhotoRow = Doc<"catalogCardPhotos">;
export type CatalogPhotoSide = CatalogPhotoRow["side"];
export type CatalogPhotoSize = "image" | "thumb";

/** A stock photo's long edge, at most (Jason, 2026-12-05: 1000 px). Never enlarged to it. */
export const CATALOG_PHOTO_LONG_EDGE = 1000;
/** A stock photo's long edge, at least (eBay's minimum); a smaller one is refused. */
export const CATALOG_PHOTO_MIN_LONG_EDGE = 500;
/** How long a pending, replaced or failed row waits before the sweep (Undo's window). */
export const CATALOG_PHOTO_HOLD_MS = 60 * 60 * 1000;

/** The R2 key of one size of a stock photo. Nothing in it is caller-supplied. */
export function catalogPhotoObjectKey(
  token: string,
  size: CatalogPhotoSize,
  contentType: CatalogPhotoRow["contentType"],
): string {
  return `catalog-photos/${token}/${size}.${contentType === "image/webp" ? "webp" : "jpg"}`;
}

/** The page-facing URL of one size (`catalogPhotos.serveCatalogPhoto` redirects it). */
export function catalogPhotoReadUrl(token: string, size: CatalogPhotoSize): string {
  const site = (process.env.CONVEX_SITE_URL ?? "").replace(/\/+$/, "");
  return `${site}/catalog-photo/${token}/${size}`;
}

export function catalogPhotoUrlsOf(row: Pick<CatalogPhotoRow, "token">): { imageUrl: string; thumbUrl: string } {
  return { imageUrl: catalogPhotoReadUrl(row.token, "image"), thumbUrl: catalogPhotoReadUrl(row.token, "thumb") };
}

/** A card's live stock photo rows (one per side at most). */
export async function liveCatalogPhotosOf(
  ctx: Pick<QueryCtx, "db">,
  cardId: Id<"cardChecklist">,
): Promise<CatalogPhotoRow[]> {
  return await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_card_and_status", (q) => q.eq("cardId", cardId).eq("status", "live"))
    .take(2);
}

/** Whether a card has a live stock photo on either side (the build and wipe guards). */
export async function hasLiveCatalogPhoto(ctx: Pick<QueryCtx, "db">, cardId: Id<"cardChecklist">): Promise<boolean> {
  const row = await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_card_and_status", (q) => q.eq("cardId", cardId).eq("status", "live"))
    .first();
  return row !== null;
}

/** A card's live stock photo URLs, both sides (the display fallback). */
export async function liveCatalogPhotoUrls(
  ctx: Pick<QueryCtx, "db">,
  cardId: Id<"cardChecklist">,
): Promise<{ front?: { imageUrl: string; thumbUrl: string }; back?: { imageUrl: string; thumbUrl: string } }> {
  const out: { front?: { imageUrl: string; thumbUrl: string }; back?: { imageUrl: string; thumbUrl: string } } = {};
  for (const row of await liveCatalogPhotosOf(ctx, cardId)) out[row.side] = catalogPhotoUrlsOf(row);
  return out;
}

/**
 * Delete stock photo rows now, their R2 objects in the background, and any
 * "Request a card" upload a pending row still holds (`fromStorageId`).
 */
export async function deleteCatalogPhotoRows(ctx: MutationCtx, rows: readonly CatalogPhotoRow[]): Promise<void> {
  if (rows.length === 0) return;
  const keys: string[] = [];
  for (const row of rows) {
    keys.push(catalogPhotoObjectKey(row.token, "image", row.contentType));
    keys.push(catalogPhotoObjectKey(row.token, "thumb", row.contentType));
    if (row.fromStorageId && (await ctx.db.system.get(row.fromStorageId))) await ctx.storage.delete(row.fromStorageId);
    await ctx.db.delete(row._id);
  }
  await ctx.scheduler.runAfter(0, internal.copyPhotos.deleteObjects, { keys });
}

/** Rows one card delete drops in its own transaction; a continuation takes the rest. */
export const CARD_ROWS_CAP = 200;

/**
 * A catalog card is being deleted (`cardRowDelete.removeCardRow`): its stock
 * photo rows go, any status, with their files, up to `CARD_ROWS_CAP` here.
 * `hasMore` says rows are left: the caller schedules
 * `catalogPhotos.sweepPhotosOfDeletedCard`, which pages through the rest.
 */
export async function dropCardCatalogPhotos(
  ctx: MutationCtx,
  cardId: Id<"cardChecklist">,
): Promise<{ ids: Array<Id<"catalogCardPhotos">>; hasMore: boolean }> {
  const rows = await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_card_and_status", (q) => q.eq("cardId", cardId))
    .take(CARD_ROWS_CAP + 1);
  const hasMore = rows.length > CARD_ROWS_CAP;
  if (hasMore) rows.length = CARD_ROWS_CAP;
  await deleteCatalogPhotoRows(ctx, rows);
  return { ids: rows.map((row) => row._id), hasMore };
}

/** One batch of every stock photo row, any status (the global reset). */
export async function drainCatalogPhotos(ctx: MutationCtx, batch: number): Promise<number> {
  const rows = await ctx.db.query("catalogCardPhotos").take(batch);
  await deleteCatalogPhotoRows(ctx, rows);
  return rows.length;
}

/**
 * A collector's suggestions not taken into the catalog (pending, submitted,
 * failed or replaced), with their files: the per-account test reset. A
 * suggestion an admin approved is card data now and stays.
 */
export async function dropUserSuggestions(ctx: MutationCtx, userId: string): Promise<number> {
  const rows = await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_added_by_source", (q) => q.eq("addedBy", userId).eq("source", "suggestion"))
    .collect();
  const gone = rows.filter((row) => row.status !== "live");
  await deleteCatalogPhotoRows(ctx, gone);
  return gone.length;
}

/** Pending rows one look reads for the uploads they still hold (pending rows live an hour at most). */
const PENDING_SOURCE_SCAN = 500;

/**
 * The "Request a card" uploads a pending stock photo still renders from, so
 * the request-photo sweep (`collectionRequests.sweepPhotoUploads`) keeps them.
 */
export async function pendingCatalogSourceIds(ctx: Pick<QueryCtx, "db">): Promise<Set<Id<"_storage">>> {
  const rows = await ctx.db
    .query("catalogCardPhotos")
    .withIndex("by_status_and_since", (q) => q.eq("status", "pending"))
    .take(PENDING_SOURCE_SCAN);
  const out = new Set<Id<"_storage">>();
  for (const row of rows) if (row.fromStorageId) out.add(row.fromStorageId);
  return out;
}
