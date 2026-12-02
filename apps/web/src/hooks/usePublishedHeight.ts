import { useLayoutEffect } from "react";

/** The wizard's sticky footer, published by the set-up shell. */
export const WIZARD_FOOTER_HEIGHT_VAR = "--wizard-footer-h";

/** Reconcile's sticky picks bar, published while it sticks to the screen's bottom (below md). */
export const PICKS_BAR_HEIGHT_VAR = "--nb-picks-bar-h";

/**
 * Publishes `el`'s height in px as the CSS custom property `name` on `<html>`
 * for as long as `el` is mounted, and removes it when `el` goes (or `enabled`
 * turns false). The same idea as `--nb-header-h` (useStickyHeaderHeight):
 * whatever sticks beside a sticky bar reads the bar's real height from CSS, so
 * a bar that grows (a note that wraps on a phone) never leaves a hard-coded
 * number behind.
 *
 * Re-measures when the element resizes and when the window does.
 */
export function usePublishedHeight(el: HTMLElement | null, name: string, enabled = true) {
  useLayoutEffect(() => {
    if (!el || !enabled) return;
    const root = document.documentElement;
    let last: string | null = null;
    const measure = () => {
      const px = `${Math.ceil(el.getBoundingClientRect().height)}px`;
      if (px === last) return;
      last = px;
      root.style.setProperty(name, px);
    };
    measure();
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resized?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      resized?.disconnect();
      window.removeEventListener("resize", measure);
      root.style.removeProperty(name);
    };
  }, [el, name, enabled]);
}
