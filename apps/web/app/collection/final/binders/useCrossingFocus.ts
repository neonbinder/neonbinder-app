import { useCallback, useEffect, useRef, type FocusEvent, type RefObject } from "react";
import { focusInView } from "./focusInView";

/**
 * NEO-815 (D2) — a box crossing `BIG_BOX_LINES` while it is open swaps its desk for the big one, and the desk that
 * held the keyboard is gone. The keyboard goes to the toggle of the row that held it, else to the box heading.
 * The big desk does not do this (it was not there), so the page parks focus itself.
 *
 * Put `focusProps` on a wrapper around the desk (`display: contents`). It remembers where focus last was inside it:
 * a row (by its group label, "Row 2, …") or somewhere else in the desk. When `big` turns on and the keyboard is on
 * `<body>` (the old desk left with it) or still inside the wrapper, focus goes to that row's toggle as soon as the big
 * desk draws it, or to the heading once the counts are built and it has none. A keyboard that was elsewhere on the
 * page (the hunt tray's search) is left alone.
 */
export function useCrossingFocus({
  big,
  built,
  rootRef,
  headingRef,
}: {
  big: boolean;
  /** The big desk has its counts, so a toggle that is not there now will not come. */
  built: boolean;
  rootRef: RefObject<HTMLElement | null>;
  headingRef: RefObject<HTMLElement | null>;
}) {
  /** Where the keyboard last was in the desk: a row's number (0 to 4), "other", or nowhere. */
  const held = useRef<number | "other" | null>(null);
  const pending = useRef<number | "other" | null>(null);
  const was = useRef(big);

  const onFocus = useCallback((e: FocusEvent<HTMLElement>) => {
    const group = (e.target as HTMLElement).closest<HTMLElement>('[role="group"][aria-label^="Row "]');
    const n = group ? Number.parseInt((group.getAttribute("aria-label") ?? "").slice(4), 10) : Number.NaN;
    held.current = Number.isFinite(n) ? n - 1 : "other";
  }, []);
  const onBlur = useCallback((e: FocusEvent<HTMLElement>) => {
    // Focus moving to another part of the page forgets it; a control leaving with its desk (no next target) does not.
    const next = e.relatedTarget as Node | null;
    if (next && !e.currentTarget.contains(next)) held.current = null;
  }, []);

  useEffect(() => {
    if (big && !was.current && held.current !== null) {
      const at = document.activeElement;
      if (!at || at === document.body || rootRef.current?.contains(at)) pending.current = held.current;
    }
    was.current = big;
    if (!big) held.current = null;
  }, [big, rootRef]);

  // Tried after every render until the toggle is drawn (or the counts say it never will be).
  useEffect(() => {
    const want = pending.current;
    if (want === null) return;
    const root = rootRef.current;
    const toggle =
      typeof want === "number"
        ? root?.querySelector<HTMLElement>(`[role="group"][aria-label^="Row ${want + 1},"] button[aria-expanded]`)
        : null;
    if (toggle) {
      focusInView(toggle);
      pending.current = null;
    } else if (built) {
      focusInView(headingRef.current);
      pending.current = null;
    }
  });

  return { onFocus, onBlur };
}
