---
name: import-cycle-check-with-esbuild-metafile
description: Prove a convex module import cycle is gone without a deployment — esbuild metafile DFS from the entry back to itself; `npm run build` and tsc never see a convex cycle
metadata:
  type: reference
---

A Convex-module import cycle (A -> B -> ... -> A) passes `tsc -p convex`, vite
build and vitest; only Convex's own bundle load (`convex dev --once`) can trip
on a TDZ const. With no per-worktree deployment (no `.env.local`), prove the
cycle is gone with a scratch script: `esbuild.build({ entryPoints: [entry],
bundle: true, write: false, metafile: true, platform: "neutral",
packages: "external" })`, then DFS `metafile.inputs[f].imports` (skip
`external`) looking for a path back to the entry. Do not pass wildcard
externals (esbuild rejects two `*`). Write the script to a file in apps/web and
delete it after; never `cat > file` with no heredoc (it blocks on stdin).

Fix shape that worked: move the pure splitter and the constant it needs
(`MAX_CARD_PLAYERS`) into `convex/lib/`, re-export from the old module so no
caller changes.

Related: [[reference-vercel-build-runs-convex-typecheck]].
