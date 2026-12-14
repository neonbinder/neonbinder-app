import { useLayoutEffect, useState, type RefObject } from "react";

/**
 * NEO-805 — how wide a box row's cards column is, in whole pixels, for the
 * stacking maths in `boxStack.ts`. Every row in a box is as wide as Row 1, so
 * one measure serves all five. Read off Row 1's grid (its second track), so it
 * does not depend on what the row holds, and kept current by one
 * ResizeObserver, batched to a frame.
 *
 * 0 means "not measured" (no layout: a test DOM, a hidden tab, no
 * ResizeObserver): the rows are drawn as they always were. Its own module so
 * a test can mock it.
 *
 * `watch` changes when the rows are swapped for new elements (another box, a
 * sort flip), so the measure is taken again.
 */
export function useRowWidth(rootRef: RefObject<HTMLElement | null>, watch: string): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const row = rootRef.current?.querySelector<HTMLElement>(".nb-box-row");
    if (!row) return;
    const read = () => {
      const tracks = getComputedStyle(row).gridTemplateColumns.split(/\s+/);
      const cards = parseFloat(tracks[1] ?? "");
      setWidth(Number.isFinite(cards) ? Math.max(0, Math.floor(cards)) : 0);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const watcher = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(read);
    });
    watcher.observe(row);
    return () => {
      cancelAnimationFrame(frame);
      watcher.disconnect();
    };
  }, [rootRef, watch]);
  return width;
}
