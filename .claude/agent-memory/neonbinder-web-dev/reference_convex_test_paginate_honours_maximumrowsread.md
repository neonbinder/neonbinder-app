---
name: reference_convex_test_paginate_honours_maximumrowsread
description: convex-test's paginate honours maximumRowsRead and endCursor, so a "client endCursor cannot widen the page" cap is unit-testable via pageStatus SplitRequired
metadata:
  type: reference
---

convex-test's `db.paginate` implements `maximumRowsRead` and `endCursor`. To pin a
`.paginate({ ...opts, numItems, maximumRowsRead: CAP })` hardening: seed more than
2x CAP raw rows with `t.run`, read two pages to get a cursor past CAP, then query with
`paginationOpts: { numItems: 5, cursor: null, endCursor: thatCursor }` and assert
`pageStatus === "SplitRequired"`. Without the cap it answers `SplitRecommended`, so the
test goes red when the cap is removed. The test harness also splits search text only on
whitespace, so it cannot prove parity with the real full-text tokenizer: pin tokenizer
parity with pure unit tests on the helper instead.
