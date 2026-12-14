---
name: fake-control-needs-a-hop-chain
description: A Playwright helper for a new fake-bsc control is the last link of a four-file chain; the fake route alone is not reachable from a spec
metadata:
  type: reference
---

A spec cannot call the fake's `/__fake/...` routes. Each `myslabsFake`/`bscFake` helper opens `/testing/<x>-fake?op=` (hop page in `src/main.tsx`), which calls an `api.testing.*` action in `convex/testing.ts`, which calls an internal action in `convex/fakeBsc.ts` that posts to the fake. A new fake control therefore needs all four apps/web pieces plus `convex/publicFunctionAuth.test.ts`; writing only the support helper leaves it calling a hop op that does not exist. Check the assignment's file list against this chain before promising a helper.

Also: services/fake-bsc has its own `.nvmrc` (22) while apps/web is 24.x; `npm ci` in the worktree for fake-bsc (main has no node_modules there), apps/web can symlink main's after `cmp` on the lockfile.
