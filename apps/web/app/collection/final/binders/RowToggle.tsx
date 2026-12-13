import type { CSSProperties, Ref } from "react";

/**
 * NEO-805 — the left column of a box row that stacks (its divider with the
 * neon tab and the count), made a button: it spreads the row out, and presses
 * back to stack it again. A row that fits keeps its quiet, hidden column,
 * unless it is spread out (a resize can make it fit while it is): the button
 * stays then, so the keyboard is not lost. Its name is the row and its count;
 * `aria-expanded` says whether it is spread out; the tab's chevron (decorative)
 * shows it, so a touch user sees the button toggles.
 */
export default function RowToggle({
  name,
  count,
  tab,
  open,
  controls,
  onToggle,
  buttonRef,
}: {
  /** "Row 2". */
  name: string;
  /** Cards in the row. */
  count: number;
  /** The row's neon tab colour. */
  tab: string;
  /** The row is spread out. */
  open: boolean;
  /** The list this button spreads. */
  controls: string;
  onToggle: () => void;
  buttonRef: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      aria-label={`${name}, ${count} ${count === 1 ? "card" : "cards"}`}
      onClick={onToggle}
      className="nb-box-divider nb-box-divider--toggle"
      style={{ "--tab": tab } as CSSProperties}
    >
      <span className="nb-box-tab">
        {name}
        <span aria-hidden="true" className="nb-box-chev" />
      </span>
      {count}
    </button>
  );
}
