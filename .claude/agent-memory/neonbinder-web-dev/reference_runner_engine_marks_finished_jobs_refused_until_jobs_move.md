---
name: runner-engine-marks-finished-jobs-refused
description: A picker that re-reads a subscription snapshot after finishing a job re-claims the stale "queued" row forever (OOM in a test with a static fake); mark the finished job refused until the jobs query moves
metadata:
  type: reference
---

`createRunnerEngine` (components/SetUp/useSetUpRunner.ts) keeps `refused`: jobs not to claim until `onJobs` delivers a new snapshot. A finished job is added to it, because the report resolves before the subscription shows it, and the old snapshot still says queued. Without it the pump claims the same job in a tight microtask loop (a vitest worker died OOM; nothing to see in the output but a V8 heap dump).

A source's hold clearing resets `refused` (held jobs were parked there). Test with a static fake jobs list: it only passes if the engine does not depend on the snapshot moving.
