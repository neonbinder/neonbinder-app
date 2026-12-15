/**
 * NEO-842: how a pink tile tells the walk where focus should land.
 *
 * `data-tidy-focus="first"` marks the tile's one filled button: the walk lands
 * focus there. `data-tidy-focus="last"` marks a region (the Player tile's "Edit
 * names" pencil) that focus skips unless nothing else in the tile can take it.
 * A tile with neither mark keeps the first focusable control.
 */
export const TIDY_FOCUS_ATTR = "data-tidy-focus";

/** What the walk can hand focus to (also what Tab is trapped among). */
export const TIDY_FOCUSABLE =
  'button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), a[href], select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/** NEO-842: where focus lands in the pink tile. */
export function firstFocusTarget(tile: HTMLElement): HTMLElement | null {
  const marked = tile.querySelector<HTMLElement>(`[${TIDY_FOCUS_ATTR}="first"]`);
  if (marked) return marked;
  const all = Array.from(tile.querySelectorAll<HTMLElement>(TIDY_FOCUSABLE));
  return all.find((el) => !el.closest(`[${TIDY_FOCUS_ATTR}="last"]`)) ?? all[0] ?? null;
}
