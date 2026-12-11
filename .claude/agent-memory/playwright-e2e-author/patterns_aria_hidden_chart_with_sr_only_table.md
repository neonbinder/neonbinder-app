---
name: patterns-aria-hidden-chart-with-sr-only-table
description: Asserting an aria-hidden bar chart plus its sr-only data table (NEO-787 usage bars) - table by role, chart by text, layout by labels, and why sr-only cells break box checks
metadata:
  type: project
---

A picture hidden from the accessibility tree (`aria-hidden`) with an sr-only `<table>` as its text alternative (NEO-787 dashboard daily usage bars):

- **Table:** `getByRole("table", { name: <caption> })`; `columnheader` and `rowheader` lists with `toHaveText([...])`, and the body as ONE `getByRole("cell")` `toHaveText` array row by row (row headers are not cells). Row accessible names are unreliable; don't key rows by name.
- **Chart:** `getByText` still reaches aria-hidden text (only getByRole filters it). Anchor each chart by a label it shows once per chart and nothing else matches exactly (the first weekday "Wed"; the table's row headers "Wed Dec 2" don't match with `exact: true`). Labels shared with tiles and table headers ("Users") match three times: assert the count.
- **sr-only cells break box checks:** cells of a clipped 1px sr-only table lay out at full width, so their `boundingBox()` lands past the viewport though nothing is painted or scrollable. A "stays inside the sheet" loop must take the visible numbers only: pin `getByText(/^\d+$/)` with one `toHaveText([tile total, ...bar labels, ...table cells])` (DOM order), then slice the bar labels.
- **No perceivable sheet box / page scrollWidth:** use the named region's edges and each label's right edge <= `page.viewportSize().width`; never `evaluate`.
- Plants that went red as planted: swap two table values (cell toHaveText), drop the container-query grid class (desktop side-by-side), restore a `max-w-*` on the section (width vs a sibling full-width region).

Related: [[patterns-sr-only-counts-as-visible-and-caret-proof]], [[patterns-container-query-width-proof]].
