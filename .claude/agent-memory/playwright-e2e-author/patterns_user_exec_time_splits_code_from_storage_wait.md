---
name: user-exec-time-splits-code-from-storage-wait
description: In convex-logs, compare a slow query's userExecutionTime, readDocs and readBytes with the same query in a green main merge-group run; equal user time and reads but a much larger executionTime means storage wait (environment), not our code. A heavy live subscription that re-runs then stalls every new subscription on the screen.
metadata:
  type: feedback
---

**Rule:** before blaming a branch for a slow Convex query in a CI red, download the
same shard's `convex-logs-desktop-<n>` from a recent green main merge-group run
(`gh run download <id> -n convex-logs-desktop-<n>-a1`) and compare the same query
at the same `readDocs`. Equal `userExecutionTime` (JS work), equal
`readDocs`/`readBytes`, but `executionTime` several times larger = the extra time
is storage wait. Confirm deployment-wide with the latencyProbe:ping total over
the run and the p90/p99 of (exec - user)/readDocs across all queries.

**Why:** NEO-752 eject (the Base parallels section spec): `getParallelsForBuild`
on the same 257 reads and 304 KB took 7.6 s against about 1.0 s on main, with user
time 0.12 s on both. It makes about 740 sequential index calls, mostly empty
(the photo, cross-listing and collected checks for each card). Empty lookups do
not count in `readDocs`, so a query with many round trips per document grows
most when per-call latency rises. The second red was the same query re-running
(4.9 s, then 8.5 s) while a sibling row was picked. The new row's
`getSelectorOptionById`/`getAncestorChain` results waited in the same transition,
so `SetAttributesPanel` returned null, with no "Attributes for X" heading and
the checklist on "Loading checklist...".

**How to apply:** a spec whose screen subscribes to a query that makes many
round trips goes red when the deployment is about 1.5x slower, even when nothing
changed in it. Report that query as the product finding (CLAUDE.md, "a
subscribed query stays small"). Never raise the 7 s budget. Branch-only functions
summed over the whole run (a set difference of identifiers) show whether the
branch added the load.
