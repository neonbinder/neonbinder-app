---
name: neo694-ttl-lookup-rows
description: Short-lived per-leaf result rows (TTL reap + forget-on-close) read by a client that caches row ids: absent row reads as "pending" forever
metadata:
  type: project
---

NEO-694 restored a backend queue for Tidy Up name lookups: `tidyLookups` rows
keyed (leaf, kind, nameKey, sport), no owner field, deleted by a TTL reap chain
(2 h after last enqueue/retry, not after a read) and by `forgetLeaf` when a walk
closes. Every public fn was requireAdmin-first and pinned in both registries.

Pattern to check on any "short-lived result row" lane:
- Does the reader distinguish "no row" from "queued"? If both read `pending`
  and the client caches the row id plus a once-per-sitting "ran" set, a row
  deleted underneath (TTL during a long sitting, or another tab/admin's
  forget-on-close for the same key space) leaves the tile pending for good.
- Does the TTL refresh on READ, or only on enqueue? Only-on-enqueue + a
  multi-hour sitting = reaped answers mid-session.
- Rows with no owner + a delete-by-scope public fn = one session can delete
  another's working set (availability, not exposure, when rows hold only
  public third-party answers).
- A public "run it now" action beside a concurrency-limited pool bypasses the
  pool's cap; the server bound is only the client's once-per-row habit.
  Compare [[neo299-shared-pool-warmups]].
- One reap chain is scheduled per enqueue that inserts; chains end only when
  the scope is empty, so count chains per scope, not per row.
- A row written with a terminal status from caller-asserted facts (NEO-694's
  "held" rows: `ready`, nothing found, because the caller sent a preselect)
  is read by every caller of that key, whose facts may differ. If the row
  carries no marker of WHY it is terminal, the reader cannot re-evaluate it
  and the client's "nothing to add" guard hides the escape. Ask for a marker
  field plus re-evaluation on read/enqueue, not just tighter validators.
- A per-item helper that runs a whole read path (candidates, careers,
  ancestry) inside a loop makes the item cap a read-budget question: multiply
  the helper's worst case by the cap and compare to the per-transaction
  index-range/doc limits before accepting the cap.
