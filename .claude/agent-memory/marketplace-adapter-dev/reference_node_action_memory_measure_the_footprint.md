---
name: node-action-memory-measure-the-footprint
description: How to measure a Convex Node action's peak memory on a Mac, and what kept a big staged load under 512 MB
metadata:
  type: reference
---

Bundle the step with esbuild, run it alone in a fresh process on the Node major in
`convex.json`, and read "peak memory footprint" from `/usr/bin/time -l`. RSS on macOS keeps
freed pages, so a chained run in one process reads far too high. Also find the heap floor by
lowering `--max-old-space-size` until it fails: a step that only fits because it was given
the whole limit has no margin, and a warm process carries leavings into the next step.

What worked (NEO-835): keep a staged file as one JSON value per line and copy old lines as
bytes instead of re-parsing them; resolve in parts split so nothing the rule could compare is
in two parts; hold finished output as Blobs. `Blob.stream()` did not lower the peak.

Prove an unchanged rule by replaying real files through the old and the new bundle and
comparing people and report. Same input state for both, or the diff means nothing.
