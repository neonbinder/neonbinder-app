---
name: reference_page_sticky_needs_no_scroller_and_a_tall_parent
description: A bottom-sticky bar that follows the page needs the nearest overflow ancestor to be visible and a parent as tall as the area it follows; park it at the END of that area, not in a header row
metadata:
  type: reference
---
`sticky bottom-*` is clamped to its parent's box and to the nearest ancestor with any `overflow` other than visible. Two traps when a "keep Keep/Clear in reach" bar must follow a page scroll:
- A body with `overflow-y-auto` is the sticky scrollport even when it never scrolls (auto height), so the bar never sticks to the screen. Switch the overflow off at the widths where the page scrolls (`overflow-visible md:overflow-y-auto lg:overflow-hidden`).
- A bar in a short header row is confined to that row. A bottom-sticky bar belongs at the end of the pane it follows; it then pins to the bottom while its natural spot is below the fold.
A wizard's own footer is itself `sticky bottom-0`, so offset the bar with a CSS var that has a fallback (`bottom-[var(--wizard-footer-h,4.5rem)]`), and keep it under the footer's z-index.
Playwright `click()` scrolls the window to the target: compare column tops with `scrollY` logged before reading a "layout shift".
Live region repeats: flip a trailing no-break space only when the new text equals the previous one (not by counter parity), so non-consecutive repeats are not double-flipped.
