---
name: resumable-chain-place-is-stored-not-carried
description: A scheduled action chain resumes exactly when each step reads its place from storage (blob phase, a counter patched in the write's own transaction) instead of from its arguments
metadata:
  type: reference
---

`collegeBasketballHistoryRun.step` takes only the run. What to do next is read from the staged
blob (the seasons in it, or the finished plan) and from `peopleDone` on the run's row, which the
write mutation patches in the same transaction as its players.

**Why:** the older histories carry position and totals in the step's arguments, so a crash loses
them, a resume needs the operator to pass a cursor, and counts after a resume are wrong.

**How to apply:** for a long armed run, let `start` with the same arguments take over the stopped
run's blob (match run id, range, dry run), compare the caller's offset with the stored one in the
mutation, and check the lease there too, so a late chunk writes nothing. Test a crash by vi.mocking
the writes module and moving the lease after the nth mutation.
