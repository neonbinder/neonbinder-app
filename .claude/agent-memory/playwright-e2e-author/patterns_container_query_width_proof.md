---
name: patterns_container_query_width_proof
description: Prove a Tailwind @container hide by measuring the container's boundingBox, then narrowing the desktop viewport; the intake board's lane widths
metadata:
  type: pattern
---

A control hidden by a container query (`hidden @[9rem]:contents`) is proved by
width, not by a viewport breakpoint:

- Measure the container (the `@container` element, e.g. the tile `article`) with
  `(await loc.boundingBox())?.width`, annotate it, and hard-assert the side of the
  threshold the default viewport is on, then assert visibility.
- Threshold = rem width + the container's border and padding (the query reads the
  content box): `p-2` + `border-2` adds 20px, so 9rem is a 164px tile.
- On desktop only, `page.setViewportSize`, `expect.poll(width).toBeLessThan(...)`
  (the relayout, 7 s), assert hidden + the siblings visible, restore and poll back.
- Measure several widths in ONE probe run (annotations in the run's json) before
  picking the narrow width: layouts are not monotonic (an app sidebar collapses
  near 1024, so 900px gave a WIDER tile than 1024px).
- Add cards board (NEO-760): Needs you is the 1.5fr lane of a 5-lane grid at md+;
  its tile is ~218px at 1024, 192px at 768 (the narrowest side-by-side width),
  and viewport - 66px below md (346px on Pixel 7). So nothing real gets a tile
  under 164px; the spec narrows to 220px to prove the query itself.

Related: [[patterns_add_cards_run_start_caps]]
