---
name: say-a-line-once-per-page-by-css
description: A caveat or footnote that must show once per page, from components that cannot see each other, needs only a data attribute and three CSS rules; no context or registry
metadata:
  type: reference
---

Mark every instance with a data attribute and let CSS pick the one that shows.

- One kind of instance yields to another:
  `body:has([data-x="main"]) [data-x="footnote"] { visibility: hidden }`.
  `visibility`, not `display`, when what is under it must not move.
- First in document order only:
  `:is(:has([data-x]), [data-x]) ~ * [data-x], :is(:has([data-x]), [data-x]) ~ [data-x] { display: none }`.
  Add `:not([role="dialog"] *)` so a portal (last in `<body>`) keeps its own.

The built CSS keeps both forms. happy-dom applies none of it: unit tests
assert the attribute, and the rules are checked in a real browser
(`isVisible()` per instance). A Playwright `getByText(...)` still matches the
hidden ones, so a spec expecting one element must filter by visibility.
