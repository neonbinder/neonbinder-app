import { useId, useState } from "react";
import { Checkbox } from "@/components/primitives/Checkbox";
import type { Container } from "../data/types";
import { CHOICE } from "./BoxListedToggle";

/**
 * NEO-765 — a box's "Sort by set" setting, in the open box's settings dialog (NEO-804:
 * it used to sit on the page) in My Boxes and Inventory. On: the box shows its cards in set order, with a divider card
 * for each set and variant, flowing Row 1 to Row 5. Off: the rows the
 * collector filed them in. Display only: no card's row changes either way.
 *
 * Drawn as `BoxListedToggle`'s row (its `CHOICE` class): a native checkbox so
 * Space flips it, the whole row the hit area, "Sort by set" its name and
 * nothing under it. It saves as it is flipped (`onChange` is the page's
 * `run`, which says "{box} is sorted by set." or "{box} is back to your rows." with
 * an Undo). While the write is out the box shows the new state and ignores
 * presses (`aria-disabled`, never native `disabled`, so focus stays put); a
 * refusal puts it back, and the page says why.
 */
export default function BoxSortToggle({
  box,
  onChange,
  className = "",
}: {
  box: Container;
  /** Spacing and width from where it is drawn (the box's settings dialog). */
  className?: string;
  /** Saves the setting; resolves once it landed or was refused. */
  onChange: (on: boolean) => Promise<unknown>;
}) {
  const titleId = useId();
  const sorted = box.sortBySet === true;
  // The state being saved, shown at once; cleared when the write settles.
  const [saving, setSaving] = useState<boolean | null>(null);
  const shown = saving ?? sorted;

  const flip = () => {
    if (saving !== null) return;
    const next = !shown;
    setSaving(next);
    onChange(next).then(
      () => setSaving(null),
      () => setSaving(null),
    );
  };

  return (
    <label className={`${CHOICE} max-sm:min-h-11 ${className}`}>
      <Checkbox
        className="mt-0.5"
        checked={shown}
        aria-disabled={saving !== null || undefined}
        aria-busy={saving !== null || undefined}
        aria-labelledby={titleId}
        // A press while saving must not even flicker the box.
        onClick={(e) => {
          if (saving !== null) e.preventDefault();
        }}
        onChange={flip}
      />
      <span id={titleId} className="font-medium">
        Sort by set
      </span>
    </label>
  );
}
