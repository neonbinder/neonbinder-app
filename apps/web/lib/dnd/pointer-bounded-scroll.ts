import type { Coordinates } from "@dnd-kit/utilities";
import { getEventCoordinates } from "@dnd-kit/utilities";

/**
 * NEO-685 — keep a side-by-side pane from auto-scrolling while the pointer is
 * over the other one.
 *
 * dnd-kit's auto-scroll tests only the pointer's y against a scroll
 * container's rect, so the bottom band of the right pane also scrolled the
 * left pane (both are the same height). A pane may scroll only while the
 * pointer is horizontally inside it. The page itself (the phone's only
 * scroller) is always allowed; so is a drag with no pointer (the keyboard).
 */
export function canPaneAutoScroll(
  rect: { left: number; right: number },
  pointerX: number | null,
  isDocumentScroller: boolean,
): boolean {
  if (isDocumentScroller || pointerX === null) return true;
  return pointerX >= rect.left && pointerX <= rect.right;
}

/** True for the element dnd-kit reports when the page is what scrolls. */
export function isDocumentScroller(element: Element): boolean {
  return (
    element === document.scrollingElement ||
    element === document.documentElement ||
    element === document.body
  );
}

/**
 * The pointer's x for a drag move: where the drag started plus how far it has
 * moved. A keyboard drag started from a KeyboardEvent, which has no
 * coordinates, so it answers null.
 */
export function dragPointerX(
  activatorEvent: Event | null,
  delta: Coordinates,
): number | null {
  if (!activatorEvent) return null;
  const start = getEventCoordinates(activatorEvent);
  return start ? start.x + delta.x : null;
}
