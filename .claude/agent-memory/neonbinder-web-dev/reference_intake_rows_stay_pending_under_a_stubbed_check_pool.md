---
name: intake-rows-stay-pending-under-a-stubbed-check-pool
description: In intake convex-tests the check pool is stubbed, so single-checklist rows stay checkState "pending" and bulkGroup is never set; assert it positive first
metadata:
  type: reference
---

`intakeRuns.test.ts` stubs `intakeCheckPool.enqueueAction`, so every row a sync
makes on a single checklist sits at `checkState: "pending"` (the serial read
never answers). `intakeShownCheckState` then keeps it out of every bulk save.

**Why:** an assertion that `bulkGroup` is undefined passes for the wrong reason.

**How to apply:** patch the rows to `checkState: "done"`, assert the group is
set, then make the change under test and assert it goes.
