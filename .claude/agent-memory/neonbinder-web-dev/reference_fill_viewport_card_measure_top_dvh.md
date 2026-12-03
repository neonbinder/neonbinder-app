---
name: reference_fill_viewport_card_measure_top_dvh
description: A page-scrolling card whose sticky footer must sit at the screen bottom on short content — measure its document top, set min-height calc(100dvh - top)
metadata:
  type: reference
---

The app scrolls the document (header, Admin tabs, a 24px page pad and a 208px scroll-headroom spacer under `main`), so a card cannot use `h-full` or a flex chain to reach the viewport bottom. `src/hooks/useFillViewport.ts` measures `rect.top + scrollY` and writes `min-height: calc(100dvh - topPx)` straight to the element; the `sticky bottom-0` footer inside then pins to the viewport bottom at scroll 0 for any content length. Re-measure on window resize and a ResizeObserver on `document.body` (a wrapping line above the card changes the body height; the card's own min-height change re-fires it once and settles).

Inside the card the middle row needs `flex-1` (card is `flex-col`) and the body `flex-1`. On md+ the body is a stretched row item, so `h-full` children resolve; below md a min-height card is not definite, so a step's `min-h-[30rem]` floor still matters there. A headless check with playwright-core from node_modules works when the claude-in-chrome tools are not available.

**How to apply:** any new "footer in the same place on every step" ask; do not hard-code a header offset (the demo page and the app shell differ).
