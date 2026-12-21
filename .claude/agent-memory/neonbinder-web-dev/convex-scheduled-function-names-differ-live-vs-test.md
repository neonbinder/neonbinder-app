---
name: convex-scheduled-function-names-differ-live-vs-test
description: _scheduled_functions rows name a function "module.js:export" on a deployment and "module:export" under convex-test; match on a normalised name
metadata:
  type: reference
---

A mutation that reads `ctx.db.system.query("_scheduled_functions")` (to count what it scheduled, or to run
a scheduled page inline) sees `name` as `tidyCards.js:retitleLeafPage` on a live deployment but
`tidyCards:retitleLeafPage` under convex-test. A test-only `endsWith("tidyCards:x")` match passes in
the unit test and silently matches nothing live. Strip `.js` before the colon, then match. The system table
takes `.order("desc").take(n)` live; `args` is an array holding the one args object.

To tell the rows a transaction added from older ones, compare `_id`s against a set taken before
(newest 100), not `_creationTime`.
