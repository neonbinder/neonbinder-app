---
name: patterns_width_fit_is_not_tobeinviewport_ratio_1
description: "Fits the phone's width" is a boundingBox x/x+width check against viewportSize, never toBeInViewport({ ratio: 1 }), which also demands the full height
metadata:
  type: pattern
---

`toBeInViewport({ ratio: 1 })` after `scrollIntoViewIfNeeded()` asserts the WHOLE box
(both axes) is on screen. A tall item scrolled into view can sit a sub-pixel past
the fold and read 0.999, red on CI mobile, green locally (NEO-800 packing list).

When the claim is horizontal fit ("no sleeve cut off or pushed sideways"):

- Read `page.viewportSize().width` (Locator has `.page()`), then for each item
  `boundingBox()` and collect any with `x < 0` or `x + width > viewportWidth`.
- Do NOT scroll first: a scroll could bring an item pushed off the right edge
  back into view. boundingBox works for off-screen items.
- Wrap the collection in `expect.poll(fn, { message }).toEqual([])` (default 7 s)
  so layout settle is web-first; return strings naming the offending line.
- Plant-proof: a temporary `style={{ minWidth: 600 }}` on the item in the product
  component turns it red on mobile (412 px) with the poll's message.

Related: [[patterns_container_query_width_proof]], [[patterns_header_at_top_needs_a_gap_not_in_viewport]]
