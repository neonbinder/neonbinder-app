---
name: reference-intake-specs-share-an-hourly-run-budget
description: Add Cards specs that drop photos spend a per-account hourly job-start budget; count recent placeholderJobs before rerunning them
metadata:
  type: reference
---

Every Add Cards spec that drops photos starts a `placeholderJobs` row, and one
account may start only `DEFAULT_MAX_JOB_STARTS_PER_WINDOW` (in
`convex/placeholderPipeline.ts`) per rolling hour. A few local reruns of the
intake specs use it up, and the next run fails in the app, not in the spec.

**How to apply:** before a local pass, count that account's `placeholderJobs`
created in the last hour (`npx convex data placeholderJobs --order desc
--format jsonLines` against your own deployment) and run the specs that drop
nothing (set-panel drill) first while the window frees up.
