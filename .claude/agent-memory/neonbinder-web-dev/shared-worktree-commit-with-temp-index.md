---
name: shared-worktree-commit-with-temp-index
description: Committing only your own hunks when another builder has staged or edited files in the same worktree
metadata:
  type: feedback
---

When parallel builders share a worktree and another one has staged deletions or edited a file you also touched, never `git commit <paths>` (it takes the whole working-tree file and the shared index).

**Why:** the coordinator's rule is explicit paths, no add -A, no stash; a plain commit would sweep the other builder's half-finished hunks into your commit.

**How to apply:** build a private index (`GIT_INDEX_FILE=<scratchpad>/tmp-index git read-tree HEAD`), `git add` your whole files into it, `git apply --cached` a filtered patch for a shared file (drop the other builder's hunks with a small python split on `@@`), `git write-tree`, `git commit-tree -p HEAD`, `git update-ref HEAD`, then `git reset -q HEAD -- <your paths>` so the real index matches the new HEAD.
