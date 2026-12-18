---
name: convex-api-d-ts-is-tracked-add-new-modules-by-hand
description: apps/web/convex/_generated/api.d.ts is git-tracked and codegen is not run in a builder worktree; a new convex module needs its import and fullApi line added by hand or components typing api.<module> fail
metadata:
  type: reference
---

`convex/_generated/api.d.ts` is tracked. A new `convex/<module>.ts` is invisible to `api.<module>` until both the `import type * as` line and the `fullApi` entry are added (alphabetical). `npm run typecheck` (convex tsconfig) stays green either way, and vitest resolves `api` through proxies, so only a root `tsc` grep for your own .tsx would show it. Add the two lines whenever you add a module.

A query that must read a leaf's cards exactly as `getCardChecklist` does should call the exported loader (`loadLeafChecklistCards` in selectorOptions.ts), not fork it.
