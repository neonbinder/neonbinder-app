---
name: stale-vite-points-at-another-deployment
description: e2e-run reuses any Vite whose cwd is the worktree without checking its Convex URL; a Vite started before a re-seed serves the old deployment and the spec sees foreign data
metadata:
  type: feedback
---

When a local run shows data the target deployment cannot hold (rows that `npx convex data` on the target does not have), check which Convex URL the running Vite serves before theorising: `curl -s http://localhost:<port>/components/modules/ConvexClientProvider.tsx | grep -o 'https://[a-z0-9-]*\.convex\.cloud'` and compare with `.env.local`. Vite inlines env at its start; `ensureVite` in `playwright/tools/e2e-run.mjs` reuses a listener only by cwd, not by URL.

**Why:** a setup run went red on "No manufacturers available" because a day-old Vite still pointed at a different deployment after the worktree's deployment was re-seeded; the branch's code was not involved.

**How to apply:** a red that contradicts a fresh seed: first compare the served URL against `.env.local`, then the Vite start time (`ps -o lstart -p <pid>`) against `.env.local`'s mtime. The fix is restarting Vite, never a spec or product change. See [[never-diagnose-timing-first]].
