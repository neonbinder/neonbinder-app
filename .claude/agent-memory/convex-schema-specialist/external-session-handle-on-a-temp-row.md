---
name: external-session-handle-on-a-temp-row
description: Storing an external auth session id (e.g. a minted Clerk session) on a transient Convex row — pair it with its owner, CAS writes, every delete path orphans it, sweep index on a nested optional
metadata:
  type: project
---

When a server executor keeps an external session handle on a temporary row
(NEO-940: one Clerk session per `setUpRuns` row, revoked by exact owner-checked id):

- **Store id and owner as ONE object** (`v.optional(v.object({ sessionId, userId }))`),
  not two flat optionals and not the id alone. The row's "current actor" field is
  overwritten by the next admin before the old session is revoked, so an owner-checked
  revoke needs the session's own owner kept beside it; an object makes "id without
  owner" unrepresentable.
- **Writes are compare-and-set.** Store-if-absent (two racing workers: the loser revokes
  its own); clear-if-equal (a sweep that revoked must not clear a session a worker just
  stored or replaced).
- **An "no ids in args" grep guard must be scoped to SCHEDULED functions.** The
  store/clear mutations called by `runMutation` from the action necessarily take the
  session id; only `_scheduled_functions` persists args.
- **Every mutation that deletes the row orphans the session** (idle purge, the
  row-deletion sweep, armed resets). A mutation cannot call the provider, and putting
  the id in a scheduled job's args breaks the rule above. Options: accept the orphan
  until the provider's own expiry (security call), or have deleting paths leave a
  session-holding row and let the action-side sweep revoke, clear, then delete it.
- **Sweep index:** small table, so index the nested optional
  (`["executorSession.sessionId"]`, nested-path precedent: `externalIds.mlbamId`) and
  range `q.gt(path, "")` — absent fields sort first. Pin it in convex-test with rows
  with and without the field.
- **"Idle" must count every user of the session**, not only build jobs (a fetch driver
  lease on the same row shares it), or the sweep churns sessions mid-work.

Related: [[workpool-cancel-does-not-stop-running-work]], [[absent-cannot-mean-legacy-and-cleared]].
