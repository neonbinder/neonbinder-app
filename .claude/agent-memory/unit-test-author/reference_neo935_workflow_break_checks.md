---
name: neo935-workflow-break-checks
description: Break-checking workflow YAML pins and CI scripts - plant in a scratch copy of .github, and the string-replace trap that hides a plant
metadata:
  type: reference
---

CI script and workflow-pin tests resolve the repo root from their own path, so
`cp -R .github apps/web/playwright/support` into the scratchpad and plant the
breaks there; the worktree is never touched.

`String.replace(from, to)` expands `$'`, `$&` and `$1` in `to`. Workflow regexes
such as `'^name$'` contain `$'`, which mangles the planted break into a red for
the wrong reason. Pass `() => to`.

A pin like `assert.match(step, /needs\./)` accepts any job; assert the whole
line or the whole `if:` expression.
