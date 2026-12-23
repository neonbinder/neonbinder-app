---
name: live-count-over-a-growing-range
description: A live "N so far" over rows a job is inserting - count in windows by _creationTime and move the subscription past each full window; a start mark leaves out rows that were there before
metadata:
  type: reference
---

A subscribed count over a table range re-runs on every page the job saves, so
reading the whole range costs rows x pages. NEO-933's shape: the query takes
`after` (a `_creationTime`), `.take(50)`s the index range past it and returns
`{ count, next }`; the client adds a full window up and subscribes from
`next`. At 10 rows a page that is ~3 reads per row whatever the total.

- `after` starts at the newest existing row's `_creationTime`, read just before
  the job starts: a delete-then-insert job never counts what it replaces.
- Move the window with a render-phase `setState` guarded on `next !== null`;
  the lint rule `react-hooks/set-state-in-effect` refuses the effect.
- Pin the cap with convex-test `transactionLimits: { documentsRead }`; the seed's
  own `t.run` transactions are under the same cap, so seed in small pages.
- A value that appears and disappears beside a heading: keep its box mounted
  with a min width AND `min-h`, `items-start` (an empty baseline-aligned box
  added 5px), and clip a leading separator with a negative margin plus
  `overflow-x-clip` so it goes when the box wraps.

Related: [[convex-test-transaction-limits-pin-the-read-set]], [[static-markup-visual-check]].
