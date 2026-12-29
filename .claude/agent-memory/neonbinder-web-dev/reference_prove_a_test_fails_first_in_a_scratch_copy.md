---
name: prove-a-test-fails-first-in-a-scratch-copy
description: To show new tests fail without the fix in a worktree a sibling is using, rsync apps/web to scratch, symlink node_modules, overlay HEAD sources
metadata:
  type: reference
---

To prove a new test fails without its fix while another agent (E2E author, dev server, `convex dev` watcher) is using the worktree, do not revert sources in place. `rsync` `apps/web` (exclude `node_modules`, `dist`, `playwright`, `.env.local`) to `<scratchpad>/before/apps/web`, symlink `node_modules` (the app's and the repo root's), overwrite the changed source files with `git show HEAD:<path>`, and run `npx vitest --run <test files>` there.

**Why:** a temporary in-place revert gets pushed by the sibling's watcher and can turn their run red.

**How to apply:** also mutate the copy to check a guard test (the naive version of the fix) goes red.
