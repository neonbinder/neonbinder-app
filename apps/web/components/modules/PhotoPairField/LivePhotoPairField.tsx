/**
 * NEO-381 — the photo box over something that is already saved: a photo
 * saves as soon as it is picked, against a `PhotoPairTarget` (a collector's
 * copy line, an admin's catalog card). The box says what it is doing in its
 * status line and why a write failed in its alert, exactly as the copy line's
 * box always has (NEO-377, NEO-431).
 *
 * A write that can be taken back (a stock photo's Remove or Replace) answers
 * with its undo; the box then offers Undo until its next write.
 */

import { useState, type ReactNode } from "react";
import { writeErrorMessage } from "@/app/collection/final/data/store";
import PhotoPairBox, { SIDE_WORD, type PhotoPair, type PhotoPairSide } from "./PhotoPairBox";

/** Puts back what a write changed. Rejects with the words to show. */
export type PhotoPairUndoFn = () => Promise<void>;

/**
 * Where the box's writes go. Each rejects with the words to show when it
 * fails; `put` and `remove` may answer with their undo.
 */
export interface PhotoPairTarget {
  /** This file on this side, replacing the photo there. `file` is the original. */
  put(side: PhotoPairSide, file: File): Promise<PhotoPairUndoFn | void>;
  /** Take the photo off this side. */
  remove(side: PhotoPairSide): Promise<PhotoPairUndoFn | void>;
  /** Trade the front and back photos. */
  swap(): Promise<void>;
}

/** Runs one write in the box: says `doing`, then `done`, or the error. */
export type PhotoPairRun = (doing: string, done: string, work: () => Promise<void>) => void;

export default function LivePhotoPairField({
  boxId,
  line,
  photos,
  target,
  accept,
  heading,
  help,
  initialError,
  loading,
  emptyText,
  onOpen,
  previewKeyOf,
  className,
  extra,
}: {
  boxId: string;
  /** What the photos are of, for their names. */
  line: string;
  photos: PhotoPair | undefined;
  target: PhotoPairTarget;
  accept: string;
  heading?: string;
  help?: string;
  /** Shown when the field opens: a photo that failed on the way in. */
  initialError?: string;
  /** The photos are still loading: the box is busy and Add waits (`PhotoPairBox`). */
  loading?: boolean;
  /** An empty side's words for a screen reader (`PhotoPairBox`). */
  emptyText?: (side: PhotoPairSide) => string;
  onOpen: (side: PhotoPairSide, from: HTMLElement) => void;
  previewKeyOf?: (side: PhotoPairSide) => string;
  className?: string;
  /** The host's own buttons after Swap, sharing the box's busy state, status line and alert. */
  extra?: (box: { busy: boolean; run: PhotoPairRun }) => ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [undo, setUndo] = useState<{ side: PhotoPairSide; undo: PhotoPairUndoFn } | null>(null);

  /** `done` may be read after the work, when what happened decides the words. */
  const run = async (doing: string, done: string | (() => string), work: () => Promise<void>, after?: () => void) => {
    setBusy(true);
    setError(null);
    // A new write takes the last one's Undo with it.
    setUndo(null);
    setStatus(doing);
    try {
      await work();
      setStatus(typeof done === "function" ? done() : done);
    } catch (e) {
      setStatus("");
      setError(writeErrorMessage(e));
    } finally {
      setBusy(false);
      after?.();
    }
  };

  return (
    <PhotoPairBox
      boxId={boxId}
      line={line}
      photos={photos}
      accept={accept}
      heading={heading}
      help={help}
      busy={busy}
      status={status}
      error={error}
      loading={loading}
      emptyText={emptyText}
      onOpen={onOpen}
      previewKeyOf={previewKeyOf}
      className={className}
      extra={extra?.({ busy, run: (doing, done, work) => void run(doing, done, work) })}
      undo={
        undo
          ? {
              side: undo.side,
              onUndo: () => void run(`Putting the ${undo.side} photo back…`, `${SIDE_WORD[undo.side]} photo is back.`, undo.undo),
            }
          : null
      }
      onPut={(picked) => {
        const words = picked.map((p) => p.side).join(" and ");
        const undos: PhotoPairUndoFn[] = [];
        const saved = () =>
          picked.length > 1
            ? "Front and back photos saved."
            : // A replace that can be taken back says so.
              `${SIDE_WORD[picked[0].side]} photo ${undos.length > 0 ? "replaced" : "saved"}.`;
        void run(`Saving the ${words} photo${picked.length > 1 ? "s" : ""}…`, saved, async () => {
          for (const p of picked) {
            const back = await target.put(p.side, p.file);
            if (back) undos.push(back);
          }
          if (undos.length === 0) return;
          setUndo({
            side: picked[0].side,
            undo: async () => {
              for (const back of undos) await back();
            },
          });
        });
      }}
      onRemove={(side, done) => {
        void run(
          `Removing the ${side} photo…`,
          `${SIDE_WORD[side]} photo removed.`,
          async () => {
            const back = await target.remove(side);
            if (back) setUndo({ side, undo: back });
          },
          done,
        );
      }}
      onSwap={() => {
        void run("Swapping the photos…", "Front and back swapped.", () => target.swap());
      }}
      onRefuse={setError}
    />
  );
}
