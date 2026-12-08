---
name: budgeted-list-per-card-helper
description: A per-card check helper that later gains an indexed read silently escapes a budgeted list query's lookup budget; audit by counting index ranges per budget unit
metadata:
  type: project
---

Pattern (NEO-751, `getParallelsForBuild`): a budgeted admin list query caps
cards read and "lookups" across the whole list, but a shared helper
(`hasScans`) gained an indexed read in a later ticket (NEO-381) and was called
on every sampled card outside the budget, so the query passed Convex's
4096 index-ranges-per-transaction limit and threw.

**Why:** budgets are counted in "units", not in ranges. One unit in the
cross-listing loop is 2-3 ranges (cross-listing, collected, countCollectors on
break); `db.get` and `db.query` both count.

**How to apply:** on any diff touching a budgeted list/subscription, re-derive
the worst case: fixed reads + per-row reads x max rows + sum over budget units
of ranges-per-unit. Check that every helper called per card is either free (a
field on the row) or charged to the budget, and that a helper the build path
shares did not pick up a read. The list's `blocked` is advisory; confirm the
build/mutation path still checks every card unbudgeted before accepting
"left unset past the budget".
