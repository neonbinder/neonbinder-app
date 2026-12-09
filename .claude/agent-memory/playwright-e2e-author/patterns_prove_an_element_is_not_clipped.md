---
name: patterns-prove-an-element-is-not-clipped
description: To prove a tile is seen whole (not clipped), scroll its container into view, never the tile, then toBeInViewport({ ratio: 0.99 }); scrolling the tile itself hides an overflow:hidden clip, and a too-wide plant passes on e2e-mobile.
metadata:
  type: feedback
---

To prove a tile (a divider, a card) is seen whole, scroll its ROW (or other
container) into view with `scrollIntoViewIfNeeded`, then
`expect(tile).toBeInViewport({ ratio: 0.99 })`.

- **Never `tile.scrollIntoViewIfNeeded()` first.** Scrolling to an element also
  scrolls an `overflow: hidden` ancestor sideways to it (programmatic scroll
  works on hidden overflow), so the clip the check is meant to catch vanishes.
  NEO-765: a planted `flex-wrap: nowrap; overflow: hidden` on the sorted box's
  rows STAYED GREEN that way; scrolling the row group instead went RED as
  planted ("Received viewport ratio 0").
- **0.99, not 1:** a scroll lands on whole pixels and the tile's edge on a
  fraction; a tile flush to the viewport edge measured 0.998. Say so at the site.
- **A "too wide" plant proves nothing on e2e-mobile:** an element wider than the
  phone (min-width 480px) widens the emulated layout viewport, so
  `toBeInViewport` still passes. Plant a real clip (nowrap + overflow hidden).
- `toBeInViewport` ignores overlays (a fixed bottom tray), so it proves "inside
  the viewport, not clipped", not "uncovered".

**Why:** the brief asked for "fully visible (in viewport, not clipped)" and the
first version could not fail on a clip.

**How to apply:** any viewport/clip assertion; always plant the clip itself.
See [[patterns-prove-a-list-overflows-its-scroller]].
