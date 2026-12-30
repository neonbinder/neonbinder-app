---
name: tooltip-and-dashed-edge-on-a-named-button
description: A title on an aria-labelled button is read after its name; put it on an aria-hidden overlay child. A dashed button edge is a ::after border, not the box-shadow or outline.
metadata:
  type: reference
---

Two NeonButton traps (NEO-1098).

- **Tooltip without a second reading.** `title` on a button that has its own
  `aria-label` becomes its accessible description. Put it on an
  `<span aria-hidden="true" title="..." className="absolute inset-0" />` inside the
  button (needs `relative` on the button). Name and `textContent` are unchanged.
- **Dashed edge.** The edge is an inset box-shadow, which cannot dash, and
  `outline` is taken by `focus-outline`. `dashed` draws a `::after` border; the
  disabled inline style must then set `boxShadow: "none"`, and the hover rule for
  `::after` must exclude disabled buttons (an inline style cannot reach it).
