import { useLayoutEffect } from "react";

/**
 * NEO-724 — makes `el` at least as tall as the room from its own top edge to the bottom of the
 * screen (`min-height: calc(100dvh - top)`), so a card that holds a sticky footer ends at the bottom
 * of the screen whether its content is short or long. A taller card grows past it as usual.
 *
 * The top is measured, not guessed: the app's header, the Catalog or Admin sub-tabs, a line above the card and the
 * page's own padding all differ by page and by width, and a line above the card can wrap. It is the
 * offset from the top of the document, so scrolling never changes it; it is measured again when the
 * window or the page's height changes (anything above the card growing or shrinking moves the page's
 * height). The unit is `dvh`, so a phone's collapsing address bar is the browser's to follow.
 *
 * What sits below the card (the page's bottom padding, a spacer, a footer) is measured too and taken
 * off, so a card whose content fits makes a page that fits: the document is exactly one screen tall
 * and does not scroll. It is read with the card a full screen tall, which makes the document taller
 * than the screen, so a short page's own height never hides how much room is below the card.
 *
 * Written straight to the element's style, not through state: the value follows layout and nothing
 * else on screen depends on it.
 */
export function useFillViewport(el: HTMLElement | null) {
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => {
      const top = Math.max(0, Math.floor(el.getBoundingClientRect().top + window.scrollY));
      // The probe: a full-screen card, so the document is taller than the screen and its height less
      // the card's bottom edge is what sits after the card, whatever the content's own height.
      el.style.minHeight = "100dvh";
      const bottom = el.getBoundingClientRect().bottom + window.scrollY;
      const after = Math.ceil(document.documentElement.scrollHeight - bottom);
      const below = Number.isFinite(after) ? Math.max(0, after) : 0;
      el.style.minHeight = `calc(100dvh - ${top}px${below > 0 ? ` - ${below}px` : ""})`;
    };
    measure();
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resized?.observe(document.body);
    window.addEventListener("resize", measure);
    return () => {
      resized?.disconnect();
      window.removeEventListener("resize", measure);
      el.style.minHeight = "";
    };
  }, [el]);
}
