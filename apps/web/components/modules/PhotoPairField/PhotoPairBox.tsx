/**
 * NEO-377, NEO-431, NEO-381 — the one photo box: a card's front and back side
 * by side, each with Add (or Replace) and Remove, and Swap front and back. A
 * photo's tile opens the card photo viewer (NEO-481) on that side.
 *
 * The box shows and takes input; it has no opinion on what a photo is of or
 * when it saves. Its hosts supply that:
 *   - a collector's copy line (`app/collection/final/CopyPhotosField.tsx`,
 *     live and held), and
 *   - an admin's catalog card, its stock photos (`./CatalogPhotosField.tsx`).
 *
 * Drag and drop: drop photo files on the box (the first is the front, the
 * second the back) or on one side to put it there; drag one photo onto the
 * other to swap them. Swap front and back does the same from the keyboard.
 */

import { useCallback, useId, useRef, useState, type DragEvent, type ReactNode } from "react";
import { PhotoIcon } from "@heroicons/react/24/outline";
import { CardPhoto } from "@/components/modules/CardPhotoViewer/EditedPhoto";
import type { ViewerSide } from "@/components/modules/CardPhotoViewer/types";
import type { PendingPhotoEdit } from "@/lib/photo-edit/geometry";
import { QUIET_BUTTON } from "@/app/collection/prototypes/p1/ui";

export type PhotoPairSide = ViewerSide;

/** One side's photo: the full image and its thumbnail, with any edit still rendering (or failed) on it. */
export interface PhotoPairPhoto {
  imageUrl: string;
  thumbUrl: string;
  /** NEO-988 — the saved photo's row id, where the host reads it. */
  photoId?: string;
  pending?: PendingPhotoEdit;
}

/** A front and a back. A side with none is absent. */
export interface PhotoPair {
  front?: PhotoPairPhoto;
  back?: PhotoPairPhoto;
}

export interface PickedPhoto {
  side: PhotoPairSide;
  file: File;
}

export const PHOTO_SIDES: readonly PhotoPairSide[] = ["front", "back"];
export const SIDE_WORD: Record<PhotoPairSide, string> = { front: "Front", back: "Back" };
const DIMMED = "aria-disabled:cursor-not-allowed aria-disabled:opacity-60";
const TILE_IMAGE = "aspect-[5/7] w-full rounded-sm border border-rule object-contain text-xs text-ink-3";
/** The drag payload of one photo tile, so a drop can tell a swap from a file. */
const SIDE_DRAG = "application/x-neonbinder-photo-side";
export const NOT_A_PHOTO = "Only photos can be added here.";
/** What a drop lets through. An empty type is a file the browser can't name: a later step decides. */
const looksLikePhoto = (file: File) => file.type.startsWith("image/") || file.type === "";

/** Which side each dropped file goes to: one on a side goes there; otherwise front, then back. */
export function sidesForDrop(count: number, onto: PhotoPairSide | null, photos: PhotoPair | undefined): PhotoPairSide[] {
  if (count === 0) return [];
  if (count === 1) {
    if (onto) return [onto];
    return [photos?.front && !photos.back ? "back" : "front"];
  }
  return ["front", "back"];
}

/** The box's Undo for the last write, beside its status line. */
export interface PhotoPairUndo {
  /** The side whose Add / Replace takes the keyboard as the Undo button goes. */
  side: PhotoPairSide;
  onUndo: () => void;
}

/** A failed edit's line in the status line; an Auto crop's (NEO-988) says its own reason. */
function failedWords(side: PhotoPairSide, pending: PendingPhotoEdit): string {
  if (pending.auto) return `${SIDE_WORD[side]}: ${pending.error ?? "Not cropped."}`;
  return `The ${side} edit didn\u2019t save. Open the ${side} photo to try again.`;
}

/**
 * The box itself: what it shows and what can be done, with no opinion on when
 * a photo saves. `LivePhotoPairField` and the held field supply that.
 */
export default function PhotoPairBox({
  boxId,
  line,
  photos,
  accept,
  heading = "Photos",
  help,
  busy,
  status,
  error,
  ownAlert = true,
  loading = false,
  emptyText,
  onOpen,
  previewKeyOf,
  className = "mt-4",
  extra,
  undo,
  onPut,
  onRemove,
  onSwap,
  onRefuse,
}: {
  /** This box, in a drag's payload: a photo dragged from any other box does nothing here. */
  boxId: string;
  /** What the photos are of ("Raw, Mint ×3"), for their names. */
  line: string;
  photos: PhotoPair | undefined;
  /** The file picker's types. Each caller keeps its own. */
  accept: string;
  /** The box's heading; " of <line>" follows it for a screen reader. */
  heading?: string;
  /** The help line's first sentence: when these photos save. Absent: no help line at all. */
  help?: string;
  busy: boolean;
  status: string;
  error: string | null;
  /** False when the form has its own alert and `onRefuse` goes there: nothing would ever be said in this one. */
  ownAlert?: boolean;
  /** The photos are still loading: the box says it is busy, and Add waits until they are in. */
  loading?: boolean;
  /** An empty side's words for a screen reader. Absent: "No {side} photo yet". */
  emptyText?: (side: PhotoPairSide) => string;
  /** A photo's tile opens the card photo viewer on that side (NEO-481); `from` gets focus back. */
  onOpen: (side: PhotoPairSide, from: HTMLElement) => void;
  /** A side's key in the viewer's preview memory, so a tile shows an edit still rendering. */
  previewKeyOf?: (side: PhotoPairSide) => string;
  className?: string;
  /** More of the host's own buttons, after Swap front and back (NEO-381: Suggest). */
  extra?: ReactNode;
  /** The last write's Undo (NEO-381: a stock photo's Remove or Replace), shown after the status line. */
  undo?: PhotoPairUndo | null;
  onPut: (picked: readonly PickedPhoto[]) => void;
  /** `done` parks the keyboard: Remove unmounts itself. */
  onRemove: (side: PhotoPairSide, done: () => void) => void;
  onSwap: () => void;
  /** Says why a file or a move was turned away. */
  onRefuse: (message: string) => void;
}) {
  const headingId = useId();
  const helpId = useId();
  /** A tile's pending-edit words, its button's description (the aria-label hides them). */
  const tileStateId = useId();
  /** The status line, Undo's description: what the write it takes back was. */
  const statusId = useId();
  const [over, setOver] = useState<PhotoPairSide | "box" | null>(null);
  const inputs = useRef<Record<PhotoPairSide, HTMLInputElement | null>>({ front: null, back: null });
  const addRefs = useRef<Record<PhotoPairSide, HTMLButtonElement | null>>({ front: null, back: null });
  const hasAny = !!(photos?.front || photos?.back);
  /**
   * An Undo taken back while it holds the keyboard (NEO-988: its crop's photo
   * moved on) leaves it on its side's Add / Replace, never the page. Stable, so
   * only the button's removal runs this.
   */
  const undoButton = useCallback((el: HTMLButtonElement | null) => {
    if (!el) return;
    return () => {
      if (document.activeElement === el) addRefs.current[el.dataset.undoSide as PhotoPairSide]?.focus();
    };
  }, []);

  /** These files on these sides. */
  const put = (files: readonly File[], sides: readonly PhotoPairSide[]) => {
    const picked = sides.slice(0, files.length).map((side, i) => ({ side, file: files[i] }));
    if (picked.length === 0) return;
    if (busy) {
      // Never drop a photo silently.
      onRefuse("Still saving the last photo. Add this one again in a moment.");
      return;
    }
    onPut(picked);
  };

  const swap = () => {
    if (busy || !hasAny) return;
    onSwap();
  };

  const dragOver = (e: DragEvent, target: PhotoPairSide | "box") => {
    const types = Array.from(e.dataTransfer.types);
    const isSwap = types.includes(SIDE_DRAG);
    if (!isSwap && !types.includes("Files")) return;
    // A photo dropped back on its own box (not a side) does nothing.
    if (isSwap && target === "box") return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = isSwap ? "move" : "copy";
    setOver(target);
  };

  const drop = (e: DragEvent, target: PhotoPairSide | "box") => {
    e.preventDefault();
    e.stopPropagation();
    setOver(null);
    const dragged = e.dataTransfer.getData(SIDE_DRAG);
    if (dragged) {
      // Only a photo of THIS box swaps; one dragged from another line does nothing.
      const [fromBox, from] = dragged.split("|");
      if (fromBox === boxId && target !== "box" && from !== target) {
        if (busy) onRefuse("Still saving the last photo. Swap them again in a moment.");
        else swap();
      }
      return;
    }
    const dropped = Array.from(e.dataTransfer.files);
    const files = dropped.filter(looksLikePhoto);
    if (files.length === 0) {
      if (dropped.length > 0) onRefuse(NOT_A_PHOTO);
      return;
    }
    // Never drop a file silently: say what was left out, then save the rest.
    const skipped =
      files.length < dropped.length
        ? "Only photos can be added here; the other files were left out."
        : files.length > 2
          ? "Two photos at most, the front and the back; the others were left out."
          : null;
    put(files, sidesForDrop(files.length, target === "box" ? null : target, photos));
    if (skipped && !busy) onRefuse(skipped);
  };

  /** A photo's tile, dragged onto the other side to swap them. */
  const dragTile = (side: PhotoPairSide) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => {
      // Not the photo's own address: its URL never leaves the page in a drag.
      e.dataTransfer.clearData();
      e.dataTransfer.setData(SIDE_DRAG, `${boxId}|${side}`);
      e.dataTransfer.effectAllowed = "move";
    },
    onDragEnd: () => setOver(null),
  });

  return (
    <section
      aria-labelledby={headingId}
      aria-describedby={help ? helpId : undefined}
      aria-busy={loading || undefined}
      onDragOver={(e) => dragOver(e, "box")}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
      }}
      onDrop={(e) => drop(e, "box")}
      className={`${className} rounded-md p-3 ${
        over !== null ? "border-2 border-solid border-selection bg-pick-blue/20" : "border border-dashed border-control"
      }`}
      data-copy-photos-field={boxId}
    >
      <h3 id={headingId} className="text-sm font-semibold text-ink">
        {heading}
        <span className="sr-only"> of {line}</span>
      </h3>
      {help && (
        <p id={helpId} className="mt-0.5 text-xs text-ink-3">
          {help}
          {/* Dragging is a pointer's: on a touch screen, Add and Swap do it. */}
          <span className="[@media(pointer:coarse)]:hidden">
            {" "}
            Drop two photos here for the front and back, or drag one onto the other to swap.
          </span>
        </p>
      )}
      <div className="mt-2 grid max-w-xs grid-cols-2 gap-3">
        {PHOTO_SIDES.map((side) => {
          const shown = photos?.[side];
          const word = SIDE_WORD[side];
          return (
            <div
              key={side}
              className="min-w-0"
              onDragOver={(e) => dragOver(e, side)}
              onDrop={(e) => drop(e, side)}
              data-copy-photo-side={side}
            >
              <p className="text-xs text-ink-3">{word}</p>
              {shown ? (
                <button
                  type="button"
                  {...dragTile(side)}
                  className={`mt-1 block w-full cursor-grab rounded-sm focus-outline ${
                    over === side ? "ring-4 ring-selection" : ""
                  }`}
                  aria-label={`Open ${side} of ${line}`}
                  aria-describedby={shown.pending ? `${tileStateId}-${side}` : undefined}
                  data-copy-photo-open={side}
                  onClick={(e) => onOpen(side, e.currentTarget)}
                >
                  <CardPhoto
                    src={shown.thumbUrl}
                    // The button names it. This is for a picture the browser can't draw (a HEIC off Safari).
                    alt={`${word} of ${line}`}
                    className={TILE_IMAGE}
                    pending={shown.pending}
                    previewKey={previewKeyOf?.(side)}
                    chipId={`${tileStateId}-${side}`}
                  />
                </button>
              ) : loading ? (
                // Still loading: a quiet tile, and no "No … photo yet" until we know (the box is aria-busy).
                <div aria-hidden="true" className="mt-1 aspect-[5/7] w-full rounded-sm bg-rule motion-safe:animate-pulse" />
              ) : (
                <div
                  className={`mt-1 flex aspect-[5/7] w-full items-center justify-center rounded-sm border border-dashed text-ink-3 ${
                    over === side ? "border-2 border-solid border-selection bg-pick-blue/30" : "border-rule-strong"
                  }`}
                >
                  <PhotoIcon aria-hidden className="h-8 w-8" />
                  <span className="sr-only">{emptyText ? emptyText(side) : `No ${side} photo yet`}</span>
                </div>
              )}
              <input
                ref={(el) => {
                  inputs.current[side] = el;
                }}
                type="file"
                accept={accept}
                className="sr-only"
                // The Add / Replace button opens it; it stays out of the Tab order.
                tabIndex={-1}
                aria-label={`${word} photo file`}
                data-copy-photo-input={side}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) put([file], [side]);
                  e.target.value = "";
                }}
              />
              <div className="mt-1 flex flex-wrap gap-1">
                <button
                  ref={(el) => {
                    addRefs.current[side] = el;
                  }}
                  type="button"
                  className={`${QUIET_BUTTON} ${DIMMED} max-sm:min-h-11`}
                  aria-disabled={busy || loading || undefined}
                  data-copy-photo-add={side}
                  onClick={() => {
                    if (!busy && !loading) inputs.current[side]?.click();
                  }}
                >
                  {shown ? `Replace ${side}` : `Add ${side}`}
                </button>
                {shown && (
                  <button
                    type="button"
                    className={`${QUIET_BUTTON} ${DIMMED} hover:text-neon-pink-text max-sm:min-h-11`}
                    aria-disabled={busy || undefined}
                    onClick={() => {
                      if (busy) return;
                      onRemove(side, () => addRefs.current[side]?.focus());
                    }}
                  >
                    Remove {side}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {(hasAny || extra) && (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {hasAny && (
            <button
              type="button"
              className={`${QUIET_BUTTON} ${DIMMED} max-sm:min-h-11`}
              aria-disabled={busy || undefined}
              onClick={swap}
            >
              Swap front and back
            </button>
          )}
          {extra}
        </div>
      )}
      <p id={statusId} className="mt-2 text-xs text-ink-3" role="status">
        {status}
        {PHOTO_SIDES.map((side) => {
          const pending = photos?.[side]?.pending;
          return pending?.status === "failed" ? (
            <span key={side} className="block text-notice-warn-ink">
              {failedWords(side, pending)}
            </span>
          ) : null;
        })}
      </p>
      {/* Outside the status line, so the line says only what happened; the Undo is the way back. */}
      {undo && (
        <button
          ref={undoButton}
          data-undo-side={undo.side}
          type="button"
          className={`${QUIET_BUTTON} ${DIMMED} mt-1 max-sm:min-h-11`}
          aria-disabled={busy || undefined}
          aria-describedby={statusId}
          onClick={() => {
            if (busy) return;
            // The button goes with the write it undoes: the side's Add / Replace takes the keyboard first.
            addRefs.current[undo.side]?.focus();
            undo.onUndo();
          }}
        >
          Undo
        </button>
      )}
      {/* Mounted from the start, so a screen reader announces what lands in it. */}
      {ownAlert && (
        <p className="mt-1 min-h-4 text-xs text-neon-pink-text" role="alert">
          {error ?? ""}
        </p>
      )}
    </section>
  );
}
