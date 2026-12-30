---
name: debounced-scheduled-run-due-time-mark
description: Debounce scheduled work with a "due at" field on the row; a deferred run must not read its own mark as another pending one; how to step the chain in convex-test
metadata:
  type: project
---

Coalescing many requests into one scheduled run: store the run's due time on
the row (mutation: `now < dueAt` = already covered, else patch and `runAt` it).
Every writer of the field schedules a run at exactly that value, so "pending"
always has a run behind it.

**Why:** a run that was put off (lease held) re-marks the row with its new due
time. If it then asks "is another pending?" with its own clock, any skew makes
it see its own mark and drop the work it promised.

**How to apply:** pass the due time to the run and compare with
`max(Date.now(), dueAt)`. A query answering "pending?" takes `now` as an arg
(cached results). In convex-test, step the chain with `vi.useFakeTimers()`,
`vi.advanceTimersByTimeAsync(ms)` then `t.finishInProgressScheduledFunctions()`,
and assert on `_scheduled_functions` rows. See `runEbayNudge` in
`convex/listingSales.ts`.
