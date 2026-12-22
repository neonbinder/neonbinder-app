---
name: red-job-in-a-called-workflow-reds-the-caller
description: A reusable workflow with any failed job is `failure` to its caller even if the deciding job passed; export that job's result and check it (NEO-935)
metadata:
  type: reference
---

A caller reads `needs.<call>.result` as `failure` when ANY job in the called
workflow failed, even one the called workflow's own gate deliberately accepted
(a red shard later rescued). `continue-on-error` on the job would hide the red
from the gate too, so instead export `jobs.<gate>.result` plus a flag as
`workflow_call` outputs and have the caller accept `failure` only with both.

**Why:** required checks and merge verdicts read the caller's view.

**How to apply:** also check anything else that reads the whole run or a check
rollup (`statusCheckRollup`, `gh pr checks --fail-fast`, `?status=success` run
queries). actionlint 1.7.12 reports `jobs.<id>.result` in workflow_call outputs
as an undefined property; that is its own gap, GitHub supports it.
