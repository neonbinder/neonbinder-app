/**
 * NEO-377, NEO-431 — the one photo box: the front and the back side by side,
 * each with Add (or Replace) and Remove. A photo opens the card photo viewer
 * (NEO-481): a saved one can be turned and cropped there, a held one is only
 * on this page, so it opens view-only. Three places show it: a line's Edit form, the drawer's Add form and Request
 * a card. It looks and behaves the same in all three; what differs is when a
 * photo saves.
 *
 * - `CopyPhotosField` (live): there is a copy to save against, so a photo saves
 *   as soon as it is picked. The form's Save and Cancel are for the rest of the
 *   line. The file is resized in the browser (`resizeCopyPhoto`); only the
 *   listing-sized copy and a thumbnail are saved.
 * - `HeldPhotosField` (held): nothing to save against yet, so the picked files
 *   wait in the parent's state, shown from object URLs, and nothing uploads
 *   until the parent's form is submitted.
 *
 * The box itself (drag and drop, the tiles, Add / Replace / Remove / Swap)
 * is the shared `PhotoPairBox` (NEO-381), which an admin's stock photos use
 * too; this file is the collector's two ways of saving into it.
 *
 * NEO-381 — the live box also offers Suggest for the catalog: a catalog card's
 * copy with a photo can send it to the crew as the card's stock photo.
 *
 * NEO-988 — and Auto crop: the server finds the card's edges on every side
 * with a photo, in the background.
 */

import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { COPY_PHOTO_ACCEPT } from "@/lib/collection/copy-photo-resize";
import CardPhotoViewer from "@/components/modules/CardPhotoViewer/CardPhotoViewer";
import { CardPhoto } from "@/components/modules/CardPhotoViewer/EditedPhoto";
import { copyPreviewKey } from "@/components/modules/CardPhotoViewer/convexEdits";
import { heldPhotoSource, viewOnlySource } from "@/components/modules/CardPhotoViewer/sources";
import type { PhotoSource } from "@/components/modules/CardPhotoViewer/types";
import { usePhotoViewer } from "@/components/modules/CardPhotoViewer/usePhotoViewer";
import PhotoPairBox, { NOT_A_PHOTO, PHOTO_SIDES, SIDE_WORD, sidesForDrop } from "@/components/modules/PhotoPairField/PhotoPairBox";
import LivePhotoPairField, {
  PhotoPairPartlyUndone,
  type PhotoPairRevise,
  type PhotoPairRun,
  type PhotoPairTell,
  type PhotoPairUndoable,
} from "@/components/modules/PhotoPairField/LivePhotoPairField";
import { QUIET_BUTTON } from "../prototypes/p1/ui";
import { useCopyPhotos, type AutoCropEdit, type CopyPhotosExtension } from "./data/store";
import type { CardId, Copy, CopyPhotos, PhotoSide, PhotoSuggestion } from "./data/types";

export { PHOTO_SIDES, sidesForDrop };
const DIMMED = "aria-disabled:cursor-not-allowed aria-disabled:opacity-60";
const HOLDABLE_TYPES = new Set(COPY_PHOTO_ACCEPT.split(","));
/** What the box holds by default: the types a photo can be saved from, or a type the browser can't name. */
const notHoldable = (file: File) => (file.type === "" || HOLDABLE_TYPES.has(file.type) ? null : NOT_A_PHOTO);

const THUMB = "aspect-[5/7] h-12 w-auto shrink-0 rounded-sm border border-rule object-contain";

/**
 * A line's front thumbnail beside its words, when it has one. With the line's
 * `copy` it is a button that opens the card photo viewer (NEO-481) on that
 * side; `card` names the card in the viewer's heading.
 */
export function LineThumb({
  photos,
  line,
  copy,
  card,
}: {
  photos: CopyPhotos | undefined;
  line: string;
  copy?: Copy;
  card?: string;
}) {
  const ext = useCopyPhotos();
  const viewer = usePhotoViewer();
  const stateId = useId();
  const side: PhotoSide = photos?.front ? "front" : "back";
  const shown = photos?.[side];
  if (!shown) return null;
  const picture = (
    <CardPhoto
      src={shown.thumbUrl}
      alt={`${SIDE_WORD[side]} of ${line}`}
      className={THUMB}
      pending={shown.pending}
      previewKey={copy ? copyPreviewKey(copy.id, side) : undefined}
      chip={false}
      chipId={copy ? stateId : undefined}
      loading="lazy"
    />
  );
  if (!copy) return picture;
  return (
    <>
      <button
        type="button"
        className="shrink-0 rounded-sm focus-outline max-sm:min-h-11"
        aria-label={`Open photos of ${line}`}
        aria-describedby={shown.pending ? stateId : undefined}
        data-copy-photo-open={copy.id}
        onClick={(e) => viewer.open(side, e.currentTarget)}
      >
        {picture}
      </button>
      {viewer.side && (
        <LinePhotoViewer copy={copy} label={card ?? line} photos={photos} ext={ext} side={viewer.side} onClose={viewer.close} />
      )}
    </>
  );
}

/** A line's photos when the store has no viewer source: look, no edits. */
function useViewOnlyLine(_copy: Copy, label: string, photos: CopyPhotos | undefined): PhotoSource {
  return viewOnlySource(label, { front: photos?.front?.imageUrl, back: photos?.back?.imageUrl }, "These photos can't be turned or cropped here.");
}

/** The viewer on one line's photos, mounted only while open (its source is a hook). */
function LinePhotoViewer({
  copy,
  label,
  photos,
  ext,
  side,
  onClose,
}: {
  copy: Copy;
  label: string;
  photos: CopyPhotos | undefined;
  ext: CopyPhotosExtension | undefined;
  side: PhotoSide;
  onClose: () => void;
}) {
  // A store either has a viewer source or it does not, for its whole life: the hook order never changes.
  const usePhotoSourceOf = ext?.usePhotoSource ?? useViewOnlyLine;
  const source = usePhotoSourceOf(copy, label, photos);
  return <CardPhotoViewer source={source} initialSide={side} onClose={onClose} />;
}

/** Live: an existing copy's photos, each saved as soon as it is picked. */
export default function CopyPhotosField({
  copy,
  line,
  card,
  photos,
  ext,
  initialError,
}: {
  copy: Copy;
  /** The line's name ("Raw, Mint ×3"), for the photos' names. */
  line: string;
  /** The card's name, for the photo viewer's heading; the line's name when absent. */
  card?: string;
  photos: CopyPhotos | undefined;
  ext: CopyPhotosExtension;
  /** Shown when the field opens: a photo that failed on the way in with the copy. */
  initialError?: string;
}) {
  const viewer = usePhotoViewer();
  // NEO-381 — Suggest for the catalog: only a catalog card's copy (a private
  // card's copy has no variant) with a photo, and only while the collector has
  // no suggestion open for the card. A store either suggests or it does not,
  // for its whole life: the hook order never changes.
  const hasPhoto = !!(photos?.front || photos?.back);
  const canSuggest = !!ext.suggestPhotos && copy.variantId !== undefined && hasPhoto;
  const useSuggestionOf = ext.useSuggestion ?? noSuggestion;
  const suggestion = useSuggestionOf(canSuggest ? copy.cardId : null);
  const canAutoCrop = !!ext.autoCropPhotos && !!ext.undoPhotoEdit && hasPhoto;

  return (
    <>
    <LivePhotoPairField
      boxId={copy.id}
      line={line}
      photos={photos}
      accept={COPY_PHOTO_ACCEPT}
      help="Saved as soon as you add them. Open one to turn or crop it."
      initialError={initialError}
      onOpen={viewer.open}
      previewKeyOf={(side) => copyPreviewKey(copy.id, side)}
      target={{
        async put(side, file) {
          await ext.addPhoto(copy, side, file);
        },
        remove: (side) => ext.removePhoto(copy, side),
        swap: () => ext.swapPhotos(copy),
      }}
      extra={
        canAutoCrop || (canSuggest && suggestion !== undefined)
          ? ({ busy, run, tell, revise }) => (
              <>
                {canAutoCrop && (
                  <AutoCrop
                    photos={photos}
                    busy={busy}
                    run={run}
                    tell={tell}
                    revise={revise}
                    crop={() => ext.autoCropPhotos!(copy)}
                    undo={(photoId) => ext.undoPhotoEdit!(copy, photoId)}
                  />
                )}
                {canSuggest && ext.suggestPhotos && suggestion !== undefined && (
                  <SuggestForCatalog
                    suggestion={suggestion}
                    sides={(photos?.front ? 1 : 0) + (photos?.back ? 1 : 0)}
                    busy={busy}
                    run={run}
                    suggest={() => ext.suggestPhotos!(copy)}
                  />
                )}
              </>
            )
          : undefined
      }
    />
    {viewer.side && (
      <LinePhotoViewer copy={copy} label={card ?? line} photos={photos} ext={ext} side={viewer.side} onClose={viewer.close} />
    )}
    </>
  );
}

/** One side's Auto crop this box started and is following. */
type CropWatch = AutoCropEdit & {
  /** The side's saved photo at the press: still live, with nothing said of the edit, the photos haven't caught up. */
  idAtPress: string | undefined;
  /** Its pending edit has shown in `photos`, so its going without landing means it was let go. */
  seen: boolean;
  state: "waiting" | "cropped" | "failed" | "gone";
  /** A landing or failure not said yet; "after": another write was busy, whose closing words are kept. */
  unsaid?: "now" | "after";
};

/** Where a followed crop stands, going by the photos as they are now. `side` moves with the photo (a swap). */
function follow(watch: CropWatch, photos: CopyPhotos, settling: "now" | "after"): CropWatch {
  if (watch.state === "failed" || watch.state === "gone") return watch;
  // Landed: the edit's row is the live photo, on whichever side it is now.
  const liveSide = PHOTO_SIDES.find((side) => photos[side]?.photoId === watch.photoId);
  if (liveSide) {
    if (watch.state === "waiting") return { ...watch, side: liveSide, state: "cropped", unsaid: settling };
    return watch.side === liveSide ? watch : { ...watch, side: liveSide };
  }
  // It landed and has since been replaced or removed.
  if (watch.state === "cropped") return { ...watch, state: "gone", unsaid: undefined };
  const pendingSide = PHOTO_SIDES.find((side) => photos[side]?.pending?.photoId === watch.photoId);
  if (pendingSide) {
    if (photos[pendingSide]!.pending!.status === "failed") {
      return { ...watch, side: pendingSide, seen: true, state: "failed", unsaid: settling };
    }
    return watch.seen && watch.side === pendingSide ? watch : { ...watch, side: pendingSide, seen: true };
  }
  // Neither: gone, unless the press answered before the photos did.
  const notShownYet =
    !watch.seen &&
    (watch.idAtPress === undefined
      ? !photos[watch.side]
      : PHOTO_SIDES.some((side) => photos[side]?.photoId === watch.idAtPress));
  return notShownYet ? watch : { ...watch, state: "gone" };
}

const sidesSaid = (crops: readonly CropWatch[]) =>
  crops.length > 1 ? "front and back photos" : `${crops[0].side} photo`;

/**
 * NEO-988 — the quiet Auto crop button: one press crops every side that has a
 * photo. The press only starts it; the box stays usable, the tiles show
 * "Touching it up…", and the status line says when each side lands, with Undo.
 * A side that fails says why in the status line (from its `pending`). While
 * any side is rendering the button holds.
 */
function AutoCrop({
  photos,
  busy,
  run,
  tell,
  revise,
  crop,
  undo,
}: {
  photos: CopyPhotos | undefined;
  busy: boolean;
  run: PhotoPairRun;
  tell: PhotoPairTell;
  revise: PhotoPairRevise;
  crop: () => Promise<AutoCropEdit[]>;
  undo: (photoId: string) => Promise<void>;
}) {
  const reasonId = useId();
  const [watched, setWatched] = useState<CropWatch[]>([]);
  /** The box is busy with this button's own press, not another write. */
  const pressing = useRef(false);
  /** The Undo the box was last given, so it can be taken back when its photos move on. */
  const offered = useRef<PhotoPairUndoable | null>(null);
  const inFlight = PHOTO_SIDES.filter((side) => photos?.[side]?.pending?.status === "rendering");
  const rendering = inFlight.length > 0;
  const cropping = inFlight.some((side) => photos?.[side]?.pending?.auto);
  const held = busy || rendering || watched.some((w) => w.state === "waiting");

  useEffect(() => {
    /** Undo for these landed crops; one that stops part way offers the rest again. */
    const undoOf = (crops: readonly CropWatch[]): PhotoPairUndoable | null => {
      if (crops.length === 0) return null;
      return {
        side: crops[0].side,
        both: crops.length > 1,
        undo: async () => {
          for (const [i, w] of crops.entries()) {
            try {
              await undo(w.photoId);
            } catch (e) {
              if (i === 0) throw e;
              offered.current = undoOf(crops.slice(i));
              const said = `${SIDE_WORD[crops[0].side]} photo is back. The ${w.side} photo is still cropped.`;
              throw new PhotoPairPartlyUndone(said, offered.current, e);
            }
            setWatched((all) => all.filter((x) => x.photoId !== w.photoId));
          }
        },
      };
    };
    const settling = busy && !pressing.current ? "after" : "now";
    if (!busy) pressing.current = false;
    if (!photos || watched.length === 0) return;
    const next = watched.map((w) => follow(w, photos, settling));
    const cropped = next.filter((w) => w.state === "cropped");
    // Recorded as they settle; said once no write of the box's own would cover them.
    const say = !busy && next.some((w) => w.unsaid);
    if (!say) {
      if (next.every((w, i) => w === watched[i])) return;
      setWatched(next);
      // A crop whose photo moved on takes its Undo with it.
      const moved = watched.some(
        (w, i) => w.state === "cropped" && (next[i].state !== "cropped" || next[i].side !== w.side),
      );
      if (moved && offered.current) {
        const fresh = undoOf(cropped);
        revise(offered.current, fresh);
        offered.current = fresh;
      }
      return;
    }
    setWatched(next.map((w) => (w.unsaid ? { ...w, unsaid: undefined } : w)));
    const waiting = next.filter((w) => w.state === "waiting");
    const words = [
      cropped.length > 0 ? `${sidesSaid(cropped).replace(/^./, (c) => c.toUpperCase())} cropped.` : "",
      waiting.length > 0 ? `${cropped.length > 0 ? "Still cropping" : "Cropping"} the ${sidesSaid(waiting)}…` : "",
    ]
      .filter(Boolean)
      .join(" ");
    offered.current = undoOf(cropped);
    tell(words, offered.current, next.some((w) => w.unsaid === "after"));
  }, [watched, photos, busy, undo, tell, revise]);

  return (
    <>
      <button
        type="button"
        className={`${QUIET_BUTTON} ${DIMMED} max-sm:min-h-11`}
        aria-disabled={held || undefined}
        aria-describedby={rendering ? reasonId : undefined}
        onClick={() => {
          if (held) return;
          const sides = PHOTO_SIDES.filter((side) => photos?.[side]);
          const doing = `Cropping the ${sides.length > 1 ? "photos" : "photo"}…`;
          const ids = { front: photos?.front?.photoId, back: photos?.back?.photoId };
          pressing.current = true;
          offered.current = null;
          run(doing, doing, async () => {
            const edits = await crop();
            setWatched(edits.map((e) => ({ ...e, idAtPress: ids[e.side], seen: false, state: "waiting" })));
          });
        }}
      >
        Auto crop
      </button>
      {rendering && (
        <span id={reasonId} className="sr-only">
          {cropping ? "Still cropping." : "Still touching it up."}
        </span>
      )}
    </>
  );
}

/** A store with no suggestions: never anything to show. */
const noSuggestion = (_cardId: CardId | null): PhotoSuggestion | null | undefined => undefined;

/**
 * NEO-381 — the quiet Suggest button in a catalog card's copy box, or, once
 * the collector has a suggestion open for the card, a link to that request's
 * thread (plain words where there is no request to open: the demo). The send
 * says itself in the box's status line, "it" for one side, "them" for two.
 */
function SuggestForCatalog({
  suggestion,
  sides,
  busy,
  run,
  suggest,
}: {
  suggestion: PhotoSuggestion | null;
  /** The photos on the copy, which Suggest sends: 1 or 2. */
  sides: number;
  busy: boolean;
  run: PhotoPairRun;
  suggest: () => Promise<void>;
}) {
  // The button goes when the suggestion lands; if it had the keyboard, the note takes it (never the page).
  const hadFocus = useRef(false);
  const takeFocus = (el: HTMLElement | null) => {
    if (el && hadFocus.current) {
      hadFocus.current = false;
      el.focus();
    }
  };
  if (suggestion?.requestId) {
    return (
      <Link
        ref={takeFocus}
        to={`/requests?${new URLSearchParams({ request: suggestion.requestId })}`}
        className="inline-flex items-center rounded-sm px-2 py-1 text-xs text-neon-blue-text underline underline-offset-2 focus-outline max-sm:min-h-11"
      >
        Suggested for the catalog, see your request
      </Link>
    );
  }
  if (suggestion) {
    return (
      <span tabIndex={-1} className="rounded-sm px-2 py-1 text-xs text-ink-3 focus-outline" ref={takeFocus}>
        Suggested for the catalog
      </span>
    );
  }
  return (
    <button
      ref={(el) => {
        if (!el) return;
        return () => {
          hadFocus.current = document.activeElement === el;
        };
      }}
      type="button"
      className={`${QUIET_BUTTON} ${DIMMED} max-sm:min-h-11`}
      aria-disabled={busy || undefined}
      onClick={() => {
        if (busy) return;
        run(
          `Sending your ${sides === 1 ? "photo" : "photos"} to our crew…`,
          `Sent! Our crew will give ${sides === 1 ? "it" : "them"} a look.`,
          suggest,
        );
      }}
    >
      Suggest for the catalog
    </button>
  );
}

/** A file's address for this page, for as long as it is picked. */
function useObjectUrl(file: File | undefined): string | undefined {
  const [url, setUrl] = useState<string | undefined>(undefined);
  // In an effect, not a memo: StrictMode's second run would revoke a memo's URL and keep it.
  useEffect(() => {
    if (!file) return;
    const made = URL.createObjectURL(file);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the URL is an outside resource, made and revoked with this effect
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return file ? url : undefined;
}

/** The files `HeldPhotosField` holds for its parent: what the form uploads when it is submitted. */
export type HeldPhotos = Partial<Record<PhotoSide, File>>;

/** Held: photos with nothing to save against yet. The parent keeps the files and uploads them on submit. */
export function HeldPhotosField({
  files,
  onChange,
  line,
  accept,
  help,
  saving,
  check = notHoldable,
  onProblem,
  className,
}: {
  files: HeldPhotos;
  onChange: (files: HeldPhotos) => void;
  /** What the photos are of ("your new copy"), for their names. */
  line: string;
  accept: string;
  /** The help line's first sentence: when these photos go up. */
  help: string;
  /** Said while the form uploads them; the box takes no changes meanwhile. */
  saving?: string;
  /** Why a file can't be held, or null when it can. */
  check?: (file: File) => string | null;
  /** Where refusals go when the form has its own alert (null clears it); else the box says them. */
  onProblem?: (problem: string | null) => void;
  className?: string;
}) {
  const boxId = useId();
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const viewer = usePhotoViewer();
  const say = onProblem ?? setError;
  const frontUrl = useObjectUrl(files.front);
  const backUrl = useObjectUrl(files.back);
  const photos: CopyPhotos = {
    ...(files.front && frontUrl ? { front: { imageUrl: frontUrl, thumbUrl: frontUrl } } : {}),
    ...(files.back && backUrl ? { back: { imageUrl: backUrl, thumbUrl: backUrl } } : {}),
  };

  return (
    <>
    <PhotoPairBox
      boxId={boxId}
      line={line}
      photos={photos}
      accept={accept}
      help={help}
      busy={saving !== undefined}
      status={saving ?? status}
      error={error}
      ownAlert={!onProblem}
      onOpen={viewer.open}
      className={className}
      onPut={(picked) => {
        const good = picked.filter((p) => check(p.file) === null);
        const refused = picked.find((p) => check(p.file) !== null);
        say(refused ? check(refused.file) : null);
        if (good.length === 0) {
          setStatus("");
          return;
        }
        const next = { ...files };
        for (const p of good) next[p.side] = p.file;
        onChange(next);
        setStatus(good.length > 1 ? "Front and back photos picked." : `${SIDE_WORD[good[0].side]} photo picked.`);
      }}
      onRemove={(side, done) => {
        const next = { ...files };
        delete next[side];
        onChange(next);
        say(null);
        setStatus(`${SIDE_WORD[side]} photo removed.`);
        done();
      }}
      onSwap={() => {
        onChange({ ...(files.back ? { front: files.back } : {}), ...(files.front ? { back: files.front } : {}) });
        say(null);
        setStatus("Front and back swapped.");
      }}
      onRefuse={say}
    />
    {viewer.side && (
      <CardPhotoViewer
        source={heldPhotoSource(line, { front: photos.front?.imageUrl, back: photos.back?.imageUrl })}
        initialSide={viewer.side}
        onClose={viewer.close}
      />
    )}
    </>
  );
}
