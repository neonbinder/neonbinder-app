import { useId } from "react";
import NeonButton from "@/components/modules/NeonButton";
import Overlay from "../../prototypes/p1/Overlay";

/** "3 cards matched in X aren't saved yet." / "1 card matched in X isn't saved yet." */
export function setChangeBody(count: number, fromTitle: string): string {
  return count === 1
    ? `1 card matched in ${fromTitle} isn't saved yet.`
    : `${count} cards matched in ${fromTitle} aren't saved yet.`;
}

/**
 * NEO-795: the run's set changed while some scans are matched but not saved.
 * Keep their matches (the new set applies to new scans only), or match them
 * again in the new set. Nothing is re-matched until one is pressed; Cancel,
 * Escape and the scrim leave the set as it was. Cancel holds focus on open, so
 * a stray Enter backs out.
 */
export default function SetChangeDialog({
  count,
  fromTitle,
  toTitle,
  onKeep,
  onAgain,
  onCancel,
}: {
  /** Matched, unsaved scans on the run. */
  count: number;
  /** The set they are matched in now. */
  fromTitle: string;
  /** The set just picked. */
  toTitle: string;
  onKeep: () => void;
  onAgain: () => void;
  onCancel: () => void;
}) {
  const headingId = useId();
  return (
    <Overlay labelledBy={headingId} onClose={onCancel} variant="modal">
      <div className="space-y-4">
        <div className="space-y-1">
          <h2 id={headingId} tabIndex={-1} className="m-0 text-lg font-bold text-ink focus:outline-none">
            Switch to {toTitle}?
          </h2>
          <p className="m-0 text-sm text-ink-2">{setChangeBody(count, fromTitle)}</p>
        </div>
        <div className="flex flex-wrap justify-end gap-3">
          <NeonButton type="button" variant="negative" outline data-autofocus onClick={onCancel}>
            Cancel
          </NeonButton>
          <NeonButton type="button" variant="secondary" onClick={onAgain}>
            Match them again
          </NeonButton>
          <NeonButton type="button" variant="primary" onClick={onKeep}>
            Keep my matches
          </NeonButton>
        </div>
      </div>
    </Overlay>
  );
}
