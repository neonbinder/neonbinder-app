---
name: audit-without-checkout
description: Never git checkout in the worktree being audited; read revisions with git show <sha>:path
metadata:
  type: feedback
---

Read a reviewed revision with `git show <sha>:<path>` or `git diff a..b`, never `git checkout <sha>` in the worktree.

**Why:** worktrees are shared with live builder sessions that carry uncommitted edits; a checkout detaches their HEAD (and can move their files) mid-task.

**How to apply:** if HEAD already equals the reviewed sha, read files directly; otherwise use `git show`.
