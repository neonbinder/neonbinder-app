---
name: dedupe-a-scheduled-pump-by-its-id
description: Dedupe a self-rescheduling pump with a stored _scheduled_functions id (system doc gives state + scheduledTime), not a stored time; armIdleCheck is the house precedent
metadata:
  type: project
---

For "schedule the pump unless one is already pending" on a row, store
`pumpId: v.optional(v.id("_scheduled_functions"))`, not `pumpAt: number`.

`ctx.db.system.get(id)` returns `state.kind` and `scheduledTime`, so the helper can:
pending and due no later than wanted → keep; pending but later (a 10 s held re-check
when a kick wants it now) → `scheduler.cancel` and schedule earlier; anything else
(success, failed, canceled, gone, inProgress) → schedule a new one. A bare time field
cannot cancel the later run (no id), so a kick either waits or makes a duplicate, and a
pump that threw leaves a stale time. Precedent: `marketplaceFetchCache.armIdleCheck`
with `setUpRuns.purgeCheckId`.

An action driver that holds a lease for minutes still needs a generation number
(`leaseUntil` + `gen`, gen in the scheduled args) so a driver whose lease lapsed but
is still running loses its renew CAS. Related: [[workpool-cancel-does-not-stop-running-work]].
