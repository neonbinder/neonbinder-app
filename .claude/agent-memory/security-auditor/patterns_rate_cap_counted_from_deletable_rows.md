---
name: rate-cap-counted-from-deletable-rows
description: An hourly cap that counts a user's own rows (by_added_by + _creationTime) resets when a public withdraw/close path deletes those rows; check every delete door
metadata:
  type: project
---

A per-user hourly cap implemented as "count my rows created in the last hour"
(e.g. `recentOf` over an `addedBy`/`source` index) is only a cap if nothing
the same user can call deletes those rows inside the hour. NEO-381's photo
suggestions: `submit` counted suggestion rows, but `withdraw` and a collector's
thread close deleted them at once, so submit -> withdraw looped without limit,
each submit scheduling background renders (preprocess + R2 writes).

**Why:** the expensive work (scheduled renders) is kicked off at insert time,
so the cap must survive the row's deletion.

**How to apply:** for any new cap, grep every public path that deletes the
counted rows (withdraw, close, decline-by-self, reset). Fix by charging a
ledger that outlives the row (the NEO-481 `photoEditTickets` render ticket is
the house one: rate window + in-flight limit, swept separately), or by
retiring rows to a terminal status the sweep removes after the window.
Related: [[neo481-photo-edit-renders]], [[neo299-shared-pool-warmups]].
