/**
 * NEO-815 — park the keyboard on `el` without the browser's own jump, then bring it into view the small desk's way
 * (`BoxDesk.tsx`): the nearest edge, clear of the hunt tray (the element's `scroll-margin-bottom`).
 */
export function focusInView(el: HTMLElement | null | undefined): void {
  if (!el) return;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest" });
}
