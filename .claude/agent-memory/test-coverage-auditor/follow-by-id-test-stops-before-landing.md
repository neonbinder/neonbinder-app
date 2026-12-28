---
name: follow-by-id-test-stops-before-landing
description: A "followed by id, not by slot" test that asserts only the in-flight state never proves the landing; trace the move through completion
metadata:
  type: feedback
---

A test titled "X moved mid-job is followed by its id" often asserts only that the
in-progress words remain. Trace the same move through completion: the landing
check frequently reads the original slot, so the job ends silently with no Undo.

**Why:** the in-flight branch looks up by id, the done branch (id gone from the
pending list) falls back to the slot.

**How to apply:** ask for the test to resolve the job after the move and assert
the final words and Undo. Same for a late-result guard: check the test reaches
the inner guard, not an earlier one (see [[inner-guard-covered-only-through-outer-guard]]).
