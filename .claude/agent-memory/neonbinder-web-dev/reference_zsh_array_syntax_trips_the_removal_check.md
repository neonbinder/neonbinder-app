---
name: zsh-array-syntax-trips-the-removal-check
description: A gate command using zsh-only array expansion is denied by the dangerous-removal safety check even though it deletes nothing; pipe to xargs
metadata:
  type: reference
---

Collecting changed files with the zsh form `FILES=(${(f)"$(git diff --name-only)"})`
gets the whole Bash call denied: the built-in check cannot parse it the way the
shell will, so it cannot rule out a removal.

**Why:** the whole call is refused, so the gates chained after it never run.

**How to apply:** `git diff --name-only --relative | xargs npx eslint` (and the
same for `npx vitest related --run`).
