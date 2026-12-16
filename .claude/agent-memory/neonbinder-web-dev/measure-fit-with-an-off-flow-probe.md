---
name: measure-fit-with-an-off-flow-probe
description: Pattern for "show only the items that fit beside a sibling's height": an inert off-flow probe of every candidate, ResizeObserver plus useLayoutEffect, a pure fit function; draw only what fits so the rest is not in the a11y tree
metadata:
  type: reference
---

To draw only the widgets that fit in a neighbour's height without a flash, a loop or hidden-but-focusable content:

- Render a PROBE of every candidate in the same column, out of flow (`absolute inset-x-0 top-0 h-0 overflow-hidden invisible`, `aria-hidden`, `inert` on the list). Read each child's cumulative bottom edge from it, so gaps need no constants. Pure `statsFit(available, bottoms)` takes the longest prefix (floor/ceil whole pixels).
- Measure in `useLayoutEffect` (before first paint) and re-measure from one `ResizeObserver` on the neighbour, the actions above, the column and the probe. Measure only things the drawn widgets cannot change (a grid cell with `items-start`, so the column never feeds back), so it cannot loop.
- Render ONLY the fitting widgets for real. A probe duplicates text, which breaks Playwright strict `getByText`: paint the probe's words from `data-text` with `after:content-[attr(data-text)]` so no text node exists.
- Below the breakpoint (`useMediaQuery`) skip measuring and draw all of them.
- Decide whether a column exists from the candidates, never from the fit: the fit depends on the lead's width, which depends on the column.
- happy-dom matches `min-width: 1024px` and has no layout: tests stub `matchMedia`, `ResizeObserver` and `getBoundingClientRect`.
