---
name: css-hidden-duplicate-line-moves-specs-and-not-unit-tests
description: A line said once per page by CSS (:has) moves when a second sayer is added; happy-dom sees both, specs scoping it to the old container go stale
metadata:
  type: reference
---

The "not every marketplace" price caveat is shown once per page by
`price-caveat.css`: any suggestion caveat on the page hides the run lane's
footnote.

**Why it bites:** adding a surface that carries a suggestion (e.g. to a demo
screen) moves the visible caveat into it. Unit tests (happy-dom) still find both
elements, so they pass or ask for two; a spec that expects the visible caveat in
the lane goes stale with no unit signal.

**How to apply:** when a change puts a suggested price on a screen that did not
have one, grep the specs for `visibleCaveat(` on that route and list them. See
[[pattern_say_a_line_once_per_page_by_css]].
