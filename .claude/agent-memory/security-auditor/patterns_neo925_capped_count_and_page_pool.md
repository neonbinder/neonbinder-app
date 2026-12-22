---
name: patterns-neo925-capped-count-and-page-pool
description: Counting past a list cap on a shared (public + owner) returns validator, and a bounded concurrent pool of internal page-write mutations
metadata:
  type: project
---

Two shapes from NEO-925 that held; reuse the checks.

1. **Count past a cap on a shared returns validator.** When an owner query and
   a public (shared-link) query share one `returns` validator, a new field lands
   on BOTH. Check: (a) the count is taken over the rows the query already read
   (no new table, no other user's rows); (b) the public path's gate
   (`publicLayout(...).emptySlots`) runs before the shared helper; (c) any
   per-row lookup added past the old `break` is cached per key (e.g.
   `parallelReader` caches per variant), so turning `break` into `continue`
   adds reads bounded by distinct keys, not rows. A total omitted when the
   underlying read was itself cut (`take(MAX)` saturated, state incomplete) is
   correct, not a leak gap.

2. **Concurrent page writes in an internal action.** Running insert-if-absent
   page mutations N at a time is safe when the page inputs are de-duplicated
   upstream (grep the planner's `seen` set) and the writer keeps its
   generation guard. Convex OCC still serialises a same-key race, so a missed
   dedupe would cost retries, not duplicate rows. Check that the pool stops
   starting pages after the first failure and rethrows after `allSettled`, so
   the finish/sweep step never runs over a partial write.
   Total mutation count is unchanged; only the burst rate per run rises.

Related: [[patterns-public-function-auth-registry]], [[patterns-generation-counter-reset-aba]].
