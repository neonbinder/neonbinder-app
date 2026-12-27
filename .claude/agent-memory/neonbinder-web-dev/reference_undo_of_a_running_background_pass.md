---
name: undo-of-a-running-background-pass
description: Undo pressed while a self-scheduling bulk pass is still running — stamp unreached rows out of its reach and stop it by re-reading the first row it took
metadata:
  type: reference
---

A bulk mutation that pages itself with `scheduler.runAfter` and takes rows with `since <= at` is not undone by an Undo that only restores rows stamped `at`: the next batch keeps going.

- The Undo walks the same index and also stamps rows the pass has not reached to `at + 1`. Every interleaving of the two chains is then safe, because each row is seen by the Undo before or after the pass, never neither.
- To stop the chain, pass the first row it took as `anchor`; a batch whose anchor no longer carries `at` returns without rescheduling. A deleted anchor must not count as undone.
- Restore with `Math.max(now, at + 1)`: a same-millisecond Undo otherwise leaves the row eligible again.

**Why:** NEO-976 "Reject all" on a checklist. No extra table and no `_scheduled_functions` cancel needed.

**How to apply:** test both orders by calling the queued continuation's args by hand, and mutate the fix out once to see the tests fail.
