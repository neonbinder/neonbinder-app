---
name: pattern_read_free_text_for_a_team_in_a_scheduled_job_not_the_insert
description: Reading a set name for a team costs ~20-70 indexed reads (every contiguous word run), so creation sites schedule one fill job instead of reading in the insert transaction
metadata:
  type: reference
---

A name read by "every contiguous run of words" (n(n+1)/2 runs, each 2 indexed reads plus a `get` per alias hit) is far too dear for a store transaction that mints hundreds of rows: it breaks the write-budget page guards. House pattern (NEO-859 follow-up):

- The creation helper (`bornSetTeamAndLeague`) reads nothing; it returns `readName: boolean` (true when the parent hands down no team).
- Each creation site collects the new ids and calls `scheduleSetNameFill(ctx, ids)` ONCE per transaction (one `runAfter(0)`); the job (`fillNewSetsTeamFromName`) runs the same per-set function the first Set Up uses, under its own 800-op budget, and reschedules the unreached tail.
- `storeSelectorOptionsInTx` takes an `newSetIds` collector param so `storeSetBuckets` (many buckets, one transaction) schedules once, through a `finish()` wrapper on its several returns.
- Memoise reads per transaction in a `WeakMap` keyed on `ctx.db` (as `scopeMemo`): year and brand runs are free after the first set.
- A caller that moves cards into the new set in the same transaction (`setParallelConversion`) must NOT schedule: the job skips sets with `subtreeCardCount > 0`.
- Tests: assert after `t.finishAllScheduledFunctions(vi.runAllTimers)` (fake timers); an older test that asserts "no scheduled functions after creating a set" goes stale and needs the fill job's name.
