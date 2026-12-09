---
name: parallel-build-rerun-on-one-seed-reds-at-first-tick
description: base-parallels-build-from-section passes only on its first run per seed; a second run reds at "parallel 1 of N was not on screen" because the rebuild deletes the first parallel's old cards; how to time Convex queries before/after a backend change
metadata:
  type: project
---

**Second run on one seed reds at the first tick (NEO-756, 2026-12-09).** The sole
writer `base-parallels-build-from-section` rebuilds the first parallel (Aqua Lava
Refractors). On a fresh seed that parallel is empty and `deleteParallelCardsPage`
writes 0 docs (~50 ms). After a run it holds the copies, so the rebuild deletes
two pages of 303 writes each (~2.6 s per page). Add the BSC fetch and the first
`followParallelBuild` tick goes past 7 s: "parallel 1 of 47 was not on screen: 7.2 s
passed, BuySportsCards held it 0.0 s". It reproduces every time. CI runs the spec once per seed, so it never
sees this. To time it, use `--fresh` or `seed` before each run, and never read this
red as the list query being slow.

**Before/after query timing for a convex/ change.** Start
`npx convex logs --success --jsonl > file` in the background (`exec perl -e 'alarm N'`
so `pkill -P $pid` reaches the node child), run the spec, then compare uncached
Completion events only. Skip `cachedResult` rows (they show 0 ms) and compare rows with
the same `usageStats.databaseReadDocuments`. Re-seed between the two runs so both start
from the same data. `executionTime` is in seconds.

Related: [[patterns_window_vs_rest_exec_medians]], [[patterns_e2e_run_tool_in_practice]].
