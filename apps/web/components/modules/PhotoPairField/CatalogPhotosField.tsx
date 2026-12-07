/**
 * NEO-381 (NEO-646) — a catalog card's stock photos, for an admin: the same
 * photo box a collector has on a copy line (`PhotoPairBox`), saving as soon as
 * a photo is picked. Add, Replace, Remove, Swap front and back, and a photo's
 * tile opens the full-screen viewer with turn and crop. Remove and Replace can
 * be undone from the box (the server keeps the old photo an hour).
 *
 * A stock photo is smaller than a copy photo: the browser resizes it to
 * `CATALOG_PHOTO_LONG_EDGE` before it goes up, and `finishUpload` refuses one
 * outside 500-1000 px on its long side.
 *
 * Mounted in the set builder's card panel and Tidy Up's "More about this
 * card" (`CardDetailFields`, section `images`). Admin-only: every call here is
 * `requireAdmin` on the server.
 */

import { useMemo, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import CardPhotoViewer from "@/components/modules/CardPhotoViewer/CardPhotoViewer";
import { inWords, toEditStart, type RawEditSource } from "@/components/modules/CardPhotoViewer/convexEdits";
import { catalogPhotoSource, catalogPreviewKey } from "@/components/modules/CardPhotoViewer/sources";
import { usePhotoViewer } from "@/components/modules/CardPhotoViewer/usePhotoViewer";
import { CATALOG_PHOTO_LONG_EDGE, resizeCopyPhoto } from "@/lib/collection/copy-photo-resize";
import { uploadWithRetry } from "@/lib/collection/upload-with-retry";
import { asPendingPhotoEdit } from "@/lib/photo-edit/geometry";
import LivePhotoPairField, { type PhotoPairTarget } from "./LivePhotoPairField";
import type { PhotoPair, PhotoPairPhoto, PhotoPairSide } from "./PhotoPairBox";

type CardId = Id<"cardChecklist">;
type StockEntry = FunctionReturnType<typeof api.catalogPhotos.forCards>[number];

/** What a stock photo may be picked from: the server stores JPEG (or WebP), and the browser makes the JPEG. */
export const STOCK_PHOTO_ACCEPT = "image/jpeg,image/png,image/webp,image/heic,image/heif";

function stockSideOf(entry: StockEntry, side: PhotoPairSide): PhotoPairPhoto | undefined {
  const photo = entry[side];
  if (!photo) return undefined;
  const pending = asPendingPhotoEdit(entry.edits?.find((e) => e.side === side));
  return { imageUrl: photo.imageUrl, thumbUrl: photo.thumbUrl, ...(pending ? { pending } : {}) };
}

/** A `forCards` entry as the box's pair (a side with none is absent). */
export function stockPairOf(entry: StockEntry | undefined): PhotoPair {
  if (!entry) return {};
  const front = stockSideOf(entry, "front");
  const back = stockSideOf(entry, "back");
  return { ...(front ? { front } : {}), ...(back ? { back } : {}) };
}

/**
 * A catalog card's stock photos: `undefined` while loading, else the pair
 * (empty when it has none). The same arguments as the box's own read, so
 * Convex serves the drawn card and the box from one subscription.
 */
export function useStockPhotos(cardId: CardId): PhotoPair | undefined {
  const rows = useQuery(api.catalogPhotos.forCards, { cardIds: [cardId] });
  return useMemo(() => (rows === undefined ? undefined : stockPairOf(rows.find((r) => r.cardId === cardId))), [rows, cardId]);
}

/**
 * Where a catalog card's stock photos are written: a put resizes to
 * `CATALOG_PHOTO_LONG_EDGE` and goes up through `catalogPhotos.startUpload` /
 * `finishUpload` (a replace answers with its undo); remove and swap go
 * through their mutations. The box uses all three; Tidy Up's card face uses
 * the put (NEO-381), so both upload one way.
 *
 * `photos` is the pair as it stands (`useStockPhotos`): a put on a side that
 * has a photo is a replace.
 */
export function useCatalogPhotoTarget(cardId: CardId, photos: PhotoPair | undefined): PhotoPairTarget {
  const startUpload = useAction(api.catalogPhotos.startUpload);
  const finishUpload = useAction(api.catalogPhotos.finishUpload);
  const remove = useMutation(api.catalogPhotos.remove);
  const undoRemove = useMutation(api.catalogPhotos.undoRemove);
  const undoReplace = useMutation(api.catalogPhotos.undoReplace);
  const swap = useMutation(api.catalogPhotos.swap);

  // Built every render, so a write sees the pair as it stands when it starts.
  return {
    async put(side, file) {
      // A put on a side that has a photo is a replace, and can be undone.
      const replacing = !!photos?.[side];
      const resized = await resizeCopyPhoto(file, CATALOG_PHOTO_LONG_EDGE);
      const started = await startUpload({
        cardId,
        side,
        contentType: resized.contentType,
        imageBytes: resized.image.size,
        thumbBytes: resized.thumb.size,
      });
      // Both files side by side; the first to give up stops the other, and its error is the one shown.
      const shared = new AbortController();
      const gaveUp: { failed: boolean; error?: unknown } = { failed: false };
      const send = (url: string, retryUrl: string | undefined, body: Blob, kind: "image" | "thumb") =>
        uploadWithRetry({
          url,
          ...(retryUrl ? { retryUrl } : {}),
          method: "PUT",
          headers: { "content-type": resized.contentType },
          body,
          file: kind,
          failureMessage: "That photo didn't upload. Check your connection and try again.",
          signal: shared.signal,
        }).catch((error: unknown) => {
          if (!gaveUp.failed) {
            gaveUp.failed = true;
            gaveUp.error = error;
            shared.abort();
          }
          throw error;
        });
      await Promise.allSettled([
        send(started.imageUploadUrl, started.imageRetryUploadUrl, resized.image, "image"),
        send(started.thumbUploadUrl, started.thumbRetryUploadUrl, resized.thumb, "thumb"),
      ]);
      if (gaveUp.failed) throw gaveUp.error;
      await finishUpload({ photoId: started.photoId });
      if (!replacing) return;
      return async () => {
        await undoReplace({ photoId: started.photoId });
      };
    },
    async remove(side) {
      const removed = await remove({ cardId, side });
      if (!removed) return;
      return async () => {
        await undoRemove({ photoId: removed.photoId });
      };
    },
    async swap() {
      await swap({ cardId });
    },
  };
}

export default function CatalogPhotosField({
  cardId,
  label,
  legacy,
  legacyAlt,
  className = "",
}: {
  cardId: CardId;
  /** What the photos are of ("#38b Mike Trout"), for their names and the viewer's heading. */
  label: string;
  /**
   * The card's old `imageUrls`, which nothing writes any more: shown read-only
   * while the card has no stock photo, never edited here.
   */
  legacy?: { front?: string; back?: string };
  /** What the old `imageUrls` are of, for their alt text ("{legacyAlt} front"): the card's name, as before NEO-381. */
  legacyAlt?: string;
  className?: string;
}) {
  const photos = useStockPhotos(cardId);
  const target = useCatalogPhotoTarget(cardId, photos);
  const viewer = usePhotoViewer();

  const hasStock = !!(photos?.front || photos?.back);
  const legacyFront = legacy?.front;
  const legacyBack = legacy?.back;
  const showLegacy = photos !== undefined && !hasStock && !!(legacyFront || legacyBack);

  return (
    <div className={className}>
      {showLegacy && (
        <div className="mb-2 flex gap-3">
          {legacyFront && (
            <img
              src={legacyFront}
              alt={`${legacyAlt ?? label} front`}
              className="h-40 w-auto rounded border border-rule-strong bg-raised-deep object-contain"
            />
          )}
          {legacyBack && (
            <img
              src={legacyBack}
              alt={`${legacyAlt ?? label} back`}
              className="h-40 w-auto rounded border border-rule-strong bg-raised-deep object-contain"
            />
          )}
        </div>
      )}
      <LivePhotoPairField
        boxId={`catalog:${cardId}`}
        line={label}
        photos={photos}
        target={target}
        accept={STOCK_PHOTO_ACCEPT}
        heading="Stock photos"
        className=""
        loading={photos === undefined}
        // Beside the old imageUrls, an empty tile says it is the stock photo that is missing.
        emptyText={showLegacy ? (side) => `No stock ${side} photo yet` : undefined}
        onOpen={viewer.open}
        previewKeyOf={(side) => catalogPreviewKey(cardId, side)}
      />
      {viewer.side && (
        // A modal's keys are its own: never the walk's Enter or the drawer's arrows behind it.
        <div onKeyDown={(e) => e.stopPropagation()}>
          <CatalogPhotoViewer cardId={cardId} label={label} photos={photos} side={viewer.side} onClose={viewer.close} />
        </div>
      )}
    </div>
  );
}

/**
 * The viewer on a card's stock photos, mounted only while open: full screen,
 * and turn and crop from the stored photo. Undo puts back the photo from
 * before this viewer's last save on that side.
 */
function CatalogPhotoViewer({
  cardId,
  label,
  photos,
  side,
  onClose,
}: {
  cardId: CardId;
  label: string;
  photos: PhotoPair | undefined;
  side: PhotoPairSide;
  onClose: () => void;
}) {
  const loadSource = useAction(api.photoEdits.photoEditSource);
  const saveEdit = useAction(api.photoEdits.saveCatalogPhotoEdit);
  const dismiss = useAction(api.photoEdits.dismissPhotoEditFailure);
  const undoReplace = useMutation(api.catalogPhotos.undoReplace);
  // This viewer's last save per side, for its Undo. A holder kept for the viewer's life, read only in its calls.
  const [lastEdit] = useState(() => new Map<PhotoPairSide, Id<"catalogCardPhotos">>());
  const source = useMemo(
    () =>
      catalogPhotoSource(label, cardId, photos, {
        async load(s) {
          const raw = (await inWords(
            loadSource({ ref: { kind: "catalog", cardId, side: s } }),
            "Couldn't open this photo for editing.",
          )) as RawEditSource;
          return toEditStart(raw, raw.expectToken);
        },
        async save(s, edit, start) {
          if (typeof start.guard !== "string") throw new Error("This photo changed. Close it and open it again.");
          const { photoId } = await inWords(
            saveEdit({ cardId, side: s, edit, expectToken: start.guard }),
            "That edit didn't save. Try again.",
          );
          lastEdit.set(s, photoId);
        },
        async undo(s) {
          const photoId = lastEdit.get(s);
          if (!photoId) throw new Error("There's no edit to undo here.");
          await inWords(undoReplace({ photoId }), "Couldn't put the old photo back.");
          lastEdit.delete(s);
        },
        async dismiss(s) {
          await inWords(dismiss({ ref: { kind: "catalog", cardId, side: s } }), "Couldn't clear that note.");
        },
      }),
    [label, cardId, photos, loadSource, saveEdit, dismiss, undoReplace, lastEdit],
  );
  return <CardPhotoViewer source={source} initialSide={side} onClose={onClose} />;
}
