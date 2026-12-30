---
name: shrink-to-fit-flex-row-wraps-a-percent-basis-child
description: A wrapping row nested as a content-sized flex item wraps although there is room, when a child's flex-basis is min(Xrem,100%)
metadata:
  type: reference
---

A component whose root is a flex column holding a `flex-wrap` row, with one child
on `flex-[1_1_min(Xrem,100%)]`, wraps that child onto its own line when the root
sits in a `flex flex-wrap` parent: the root is sized to its content, the percent
inside `min()` is indefinite during that sizing, and the width comes out short.

**Why:** unit tests can't see it; on Add Cards the price buttons sat under the
price box in a column with plenty of room (NEO-1098), found only by screenshot.

**How to apply:** give the component the whole width (a block wrapper, not a flex
row) and keep the reserved basis no larger than the content it holds.
