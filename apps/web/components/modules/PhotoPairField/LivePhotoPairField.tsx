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
import { isTakeDownDeclined } from "@/lib/marketplace/take-down";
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

/**
 * What a put says in a status line while it runs, and once it is done. A
 * replace that can be taken back (`undoable`) says "replaced". Shared with Tidy
 * Up's card face (NEO-381), which saves a stock photo the same way.
 */
export function putWords(sides: readonly PhotoPairSide[]): { doing: string; done: (undoable: boolean) => string } {
  return {
    doing: `Saving the ${sides.join(" and ")} photo${sides.length > 1 ? "s" : ""}…`,
    done: (undoable) =>
      sides.length > 1 ? "Front and back photos saved." : `${SIDE_WORD[sides[0]]} photo ${undoable ? "replaced" : "saved"}.`,
  };
}

/** Runs one write in the box: says `doing`, then `done`, or the error. */
export type PhotoPairRun = (doing: string, done: string, work: () => Promise<void>) => void;

/** A write that can be taken back, as the box's Undo holds it. */
export interface PhotoPairUndoable {
  /** The side whose Add / Replace takes the keyboard as the Undo button goes. */
  side: PhotoPairSide;
  /** Puts back both sides' photos (an Auto crop's Undo, NEO-988): the words say both. */
  both?: boolean;
  undo: PhotoPairUndoFn;
}

/**
 * Says what a background job did, once it lands (NEO-988: Auto crop), with its
 * Undo. `keep`: another write ran meanwhile, so its closing words stay and
 * these follow them.
 */
export type PhotoPairTell = (status: string, undo: PhotoPairUndoable | null, keep?: boolean) => void;

/** Puts `next` in place of `given`, only while the box still offers `given`: a write since has taken it. */
export type PhotoPairRevise = (given: PhotoPairUndoable, next: PhotoPairUndoable | null) => void;

/** An Undo that put back only part: what came back, the Undo for the rest, and why it stopped. */
export class PhotoPairPartlyUndone extends Error {
  constructor(
    readonly said: string,
    readonly rest: PhotoPairUndoable | null,
    readonly why: unknown,
  ) {
    super(said);
  }
}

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
  extra?: (box: { busy: boolean; run: PhotoPairRun; tell: PhotoPairTell; revise: PhotoPairRevise }) => ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [undo, setUndo] = useState<PhotoPairUndoable | null>(null);
  /** A declined write put old words back: a job's words take their place, never follow them. */
  const [putBack, setPutBack] = useState(false);
  const tell: PhotoPairTell = (words, undoable, keep) => {
    setStatus((said) => (keep && !putBack ? [said, words].filter(Boolean).join(" ") : words));
    setUndo(undoable);
  };
  const revise: PhotoPairRevise = (given, next) => setUndo((offered) => (offered === given ? next : offered));

  /** `done` may be read after the work, when what happened decides the words. */
  const run = async (doing: string, done: string | (() => string), work: () => Promise<void>, after?: () => void) => {
    const before = { status, undo };
    setBusy(true);
    setError(null);
    setPutBack(false);
    // A new write takes the last one's Undo with it.
    setUndo(null);
    setStatus(doing);
    try {
      await work();
      setStatus(typeof done === "function" ? done() : done);
    } catch (e) {
      // NEO-973 — a no at the take-down warning. Old words put back into a live
      // region are announced again, so only a status with an Undo to describe
      // comes back, and no old error.
      if (isTakeDownDeclined(e)) {
        setStatus(before.undo ? before.status : "");
        setUndo(before.undo);
        setPutBack(true);
        setBusy(false);
        return;
      }
      if (e instanceof PhotoPairPartlyUndone) {
        setStatus(e.said);
        setUndo(e.rest);
        setError(writeErrorMessage(e.why));
      } else {
        setStatus("");
        setError(writeErrorMessage(e));
      }
    }
    setBusy(false);
    after?.();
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
      extra={extra?.({ busy, run: (doing, done, work) => void run(doing, done, work), tell, revise })}
      undo={
        undo
          ? {
              side: undo.side,
              onUndo: () =>
                void run(
                  `Putting the ${undo.both ? "front and back photos" : `${undo.side} photo`} back…`,
                  undo.both ? "Front and back photos are back." : `${SIDE_WORD[undo.side]} photo is back.`,
                  undo.undo,
                ),
            }
          : null
      }
      onPut={(picked) => {
        const undos: PhotoPairUndoFn[] = [];
        const words = putWords(picked.map((p) => p.side));
        void run(words.doing, () => words.done(undos.length > 0), async () => {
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
