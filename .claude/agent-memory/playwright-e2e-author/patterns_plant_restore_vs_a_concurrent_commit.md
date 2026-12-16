---
name: plant-restore-vs-a-concurrent-commit
description: in a shared worktree a coordinator commit made mid-plant can capture the planted text; the restore then reverts that committed line in the working tree
metadata:
  type: feedback
---

`e2e-run plant` restores only the planted region, after the run. If the
coordinator commits while a plant is applied (or applies the same fix), HEAD
holds the planted text and the restore silently puts the OLD text back in the
working tree.

**Why:** NEO-831, a product fix planted to validate past a red landed in an
audit commit with identical text; the restore left a one-line revert vs HEAD.
**How to apply:** after every plant in a worktree other builders commit to, run
`git diff HEAD -- <planted files>`; a diff that is exactly the planted line
reversed means re-apply HEAD's line (only that line) and say so in the report.
