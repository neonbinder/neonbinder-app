---
name: patterns-script-seed-setup-red-and-convex-log-capture
description: A worktree seeded only by the workspace script can red e2e-run's setup at the Years SportLots pause notice; --fresh reseeds. How to capture Convex log history without a hung `convex logs`.
metadata:
  type: feedback
---

**A script-seeded deployment can red `setup` at Years.** `status` reads "seed: not
seeded by e2e-run"; setup then fails on `Dismiss Years notice` expecting "SportLots is
on pause: ..." but the notice reads "SportLots skipped: no SportLots ids on this path."
(Baseball lacks its SportLots id). `run --fresh` reseeds through the tool (reset +
reference import + paused flag, ~10 min) and gets past it.

**A setup red after `--fresh` blocks every spec** until another `--fresh`: a plain
`run` re-runs setup on the half-built seed and reds at "No manufacturers available".
Report it with the measurement; do not loop.

**Capture Convex log history and exit:** `npx convex logs` never exits and `perl alarm`
on `npx` leaves the node child running. Exec node directly so the alarm kills it:
`(unset CONVEX_DEPLOYMENT; perl -e 'alarm 40; exec @ARGV' node node_modules/.bin/convex logs --history 4000 --jsonl > <scratchpad>/logs.jsonl)`,
then list Actions/Mutations with their `executionTime` in the red's window
(python -I over the jsonl). That tells a slow server step (e.g. a 7 s
`resolveChecklistEntities` before the commit) from a stuck client.

**Why:** NEO-794 lost three setup attempts to these. **How to apply:** before the
first run on a worktree the workspace script seeded, and whenever a red needs
server-side timings. Related: [[patterns-e2e-run-tool-in-practice]], [[patterns_action_stall_between_child_calls]].
