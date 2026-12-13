---
name: wheel-a-card-under-a-fixed-overlay-without-evaluate
description: Scroll an element to a measured y (e.g. under a fixed tray) and back with no evaluate; pick the element by boundingBox in a bounded loop; poll the span, restore by a heading's y (NEO-805)
metadata:
  type: feedback
---

Replace `evaluateAll(getBoundingClientRect)` / `window.scrollBy` / `scrollTo` with:

1. **Pick by box:** `count()` then a bounded `for` over `nth(i).boundingBox()` until one spans the target x. Horizontal position is scroll-invariant, so read it before scrolling.
2. **Remember the start:** read a stable on-page heading's `boundingBox().y` before any `focus()` (focus can scroll too).
3. **Scroll:** `page.mouse.move(x, overlayTop / 2)` (over the page, not the overlay), then `page.mouse.wheel(0, el.y + el.h/2 - targetY)`. Works on both the desktop and the mobile (Pixel 7, isMobile) projects in Chromium.
4. **Settle:** the wheel doesn't wait for the scroll. Use `expect.poll(() => el spans targetY).toBe(true)`. That is sound when the element closes on the line from one side, because once it spans the line it stays across it.
5. **Restore:** wheel by `heading.y - startY`, then poll `|heading.y - startY| <= 1`.

**Why:** the rule allows only perceivable handles, with no evaluate (hard rule 2; evaluate is licensed only for theme-no-flash). The NEO-805 tray-overlap step was rewritten this way.

**How to apply:** for any "card under the fixed overlay; the overlay's click must not be intercepted" proof. A plain `click()` with no force is the assertion. Plant: drop `isolation: isolate` from the box, with `--expect "intercepts pointer events"`. Related: [[settle-an-animated-scroll-before-two-box-reads]].
