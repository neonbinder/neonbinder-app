---
name: reference_pile_texture_on_the_list_and_load_flash
description: Sub-pixel card piles draw one repeating-gradient texture on the row's ul (not per tile); a face-to-edge "flash" in a paged box is the pages landing, fixed by planning with the unread lines
metadata:
  type: reference
---

- A per-tile seam cannot resolve under ~2px a card (mud). Draw the pile as one `repeating-linear-gradient` on the
  row `ul` (`background-origin/clip: content-box`, `background-size: 100% <face height>`, bottom-anchored when tiles
  bottom-align), let the edge tiles paint nothing, and let opaque tiles (front card, focused/found) stand over it.
  Give the per-card seam (inset box-shadow on the edge span) for steps of 2px and up. Turn the texture off while a
  section wraps the row (it would cross other lines). `background-attachment: fixed` per tile is not an option
  (iOS ignores it, and it repaints on scroll).
- A "faces then edges" flash in a box that pages its lines in is NOT a measure-after-paint problem when
  `useRowWidth` already measures in a layout effect: log `requestAnimationFrame` frames (tiles, edges, stacked
  classes) and it shows the row growing past the face threshold as pages land. Fix: plan each row once more as if
  every unread line (stored count less lines in hand) landed in it, and use that only for the face-or-edge choice.
- Boxes whose cards hydrate in chunks have a frame where a row's list is longer than its drawn tiles (`item()` returns
  null until the card is in), so a 3-tile row can read as stacked for a moment. Pre-existing, not a flash to chase.
