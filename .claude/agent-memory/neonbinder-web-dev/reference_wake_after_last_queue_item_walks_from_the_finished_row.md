---
name: wake-after-last-queue-item-walks-from-the-finished-row
description: "Is anything still waiting?" after each FIFO queue item needs no index or hint field: walk by_parent from the finished row's _creationTime, alternating with a walk from the first row
metadata:
  type: reference
---

To act once when the last of N queued rows of one parent is done, without a new index: range the
parent index on `_creationTime` after the finished row (FIFO makes the next row the waiting one),
and take turns with a walk from the parent's first row (retries and push-backs wait behind). Both
via `query[Symbol.asyncIterator]()`, `return()` what is left open; convex-test supports two open
streams and `ctx.meta.getTransactionMetrics()` pins the documents read.

**Why:** a newest-first walk reads every settled row on every completion when old rows wait behind.

**How to apply:** also schedule such a follow-up as its own mutation; inline in a workpool
`onComplete`, a throw rolls the completion back.
