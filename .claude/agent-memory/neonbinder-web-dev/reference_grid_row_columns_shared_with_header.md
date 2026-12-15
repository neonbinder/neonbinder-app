---
name: grid-row-columns-shared-with-header
description: A list header that must line up with per-row grids needs fixed-width right/left columns and one shared class constant; auto columns never align across separate grids
metadata:
  type: reference
---

Each row of a list is its own CSS grid, so an `auto` column sizes per row and a header can never match it. Give the columns a heading sits over a fixed width (rem, per breakpoint), put the template and the cell widths in exported constants in the row module, and build the header from the same constants. Do not put two `items-*`, `justify-*` or `w-*` classes on one element (no tailwind-merge in these primitives, order in the CSS decides): keep the shared constant free of the property the header or row overrides.

Related: [[reference_caption_under_an_image_never_widens_it]].
