---
name: reference-convex-logs-jsonl-carries-usage-stats
description: Measure a run's function calls and database bandwidth from the CLI with `convex logs --success --jsonl`; each Completion carries usageStats
metadata:
  type: reference
---

`npx convex logs --deployment <d> --history 20000 --success --jsonl > f` streams (and keeps
streaming: stop the task) one `Completion` event per execution with `usageStats`
(`databaseReadBytes`, `databaseWriteBytes`, `databaseReadDocuments`, `databaseWriteIndexRows`, ...),
`identifier`, `executionTime` and an epoch-seconds `timestamp`. Start it right after a run begins
(history only holds a few thousand lines), then sum by identifier inside the run's window. The
dashboard usage page is not reachable from the CLI; this is the stand-in. It excludes imports and
anything outside executions, so say so when extrapolating. Run reads (apply mutations) dominate;
a rerun that writes nothing still reads ~70% of the first run's bytes.
