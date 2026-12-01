import { useEffect, useState } from "react";

/**
 * NEO-472 — whether a scroller's content is taller than it, kept current as
 * it resizes and as its content changes. A keyboard user can only scroll a
 * scroller they can reach, and one with nothing to scroll is a stop that does
 * nothing, so `tabIndex` follows this (the NEO-444 rule in `useOverflows`).
 * Unlike `useOverflows` the content here changes while the dialog is open
 * (a filter, a move, a box growing from one line), and the scrollers mount
 * after the loading skeleton, so it takes a callback ref and watches each
 * direct child as well as the scroller. Which element scrolls depends on the
 * breakpoint, and this needs no breakpoint: a pane that does not scroll (the
 * stacked phone layout) never overflows itself, nor does the body from `md`
 * up.
 *
 * NEO-708 — moved here from ParallelGroupingModal so the Base picker's
 * SportLots pane, which holds no control while the side is paused or empty,
 * can follow the same rule.
 */
export function useOverflowing(): [(el: HTMLElement | null) => void, boolean] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    // A ResizeObserver reports each element once as observation starts, so
    // this measures on mount with no synchronous setState here.
    const sizes = new ResizeObserver(measure);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(el);
      for (const child of Array.from(el.children)) sizes.observe(child);
    };
    watch();
    const kids =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(watch);
    kids?.observe(el, { childList: true });
    return () => {
      sizes.disconnect();
      kids?.disconnect();
    };
  }, [el]);
  return [setEl, el !== null && overflows];
}
