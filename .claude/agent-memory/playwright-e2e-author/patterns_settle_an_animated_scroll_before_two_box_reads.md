---
name: settle-an-animated-scroll-before-two-box-reads
description: Home/End scroll with Chromium's animation; a gap made of two boundingBox reads taken mid-scroll is skewed (NEO-757). Settle by stable boxes, never page.evaluate
metadata:
  type: feedback
---

A measured gap built from two `boundingBox()` reads (card top minus link bottom) is
scroll-invariant only when both reads see the same scroll position. After
`keyboard.press("Home"|"End")` Chromium animates the scroll, so a hard read right after
the press can come out a few px negative (NEO-757: -5 px, screenshot mid-scroll). An
`expect.poll` on the gap can also pass mid-scroll by coincidence.

**Why:** the red looked like "timing"; the mechanism is read skew across a moving page.
`page.evaluate(() => window.scrollY)` would be the obvious probe, but hard rule 8 licenses
`evaluate` only for `support/theme-no-flash.ts` (one older spec still uses it; not a
precedent to copy).

**How to apply:** wrap each Home/End in a spec-local `pressAndSettle(key)`: press, then
`expect.poll` (intervals `[100]`) a joined string of the measured boxes' tops, counting
equal reads in a row (NaN resets), `.toBeGreaterThanOrEqual(2)`. Three equal reads 100 ms
apart also covers a scroll that has not started yet. Then read the gap with the old
thresholds untouched. Related: [[prove-a-list-overflows-its-scroller]].
