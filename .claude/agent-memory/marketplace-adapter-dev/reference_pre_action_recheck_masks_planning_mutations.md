---
name: pre-action-recheck-masks-planning-mutations
description: A drain that re-reads right before a destructive call can hide a broken planner from "never happens" tests; break planner AND re-check together; hook the gap by wrapping runQuery on drainHeld
metadata:
  type: reference
---

The listing drains plan first, then re-read the card right before each
withdraw (NEO-973). Two consequences for tests:

- A mutation that makes the PLANNER withdraw too much can stay green, because
  the re-check cancels it. To prove a "never withdrawn" test can fail, break
  both in the same mutation run.
- To change data between the plan and the call, no `vi.mock` is needed: drive
  `drainOwnerImpl` with a stub ctx whose `runQuery` runs a one-shot hook when
  `getFunctionName(ref)` is `listingDrain.drainHeld` (asked just before each
  write), and assert the hook ran. Same on all three platforms. See
  [[convex-test-hook-between-action-steps]].
