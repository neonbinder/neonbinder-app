---
name: moving-a-component-rule-into-convex-lib-needs-its-helper-chain
description: A rule moved from a .tsx into convex/lib must reach only files convex tsc can resolve; `@/` imports and type imports of a .tsx pull the component graph into the convex typecheck
metadata:
  type: reference
---

`convex/tsconfig.json` has no `paths`, includes `./**/*`, and follows imports out of `convex/`. So a new `convex/lib/*.ts` that imports a helper under `components/` is fine only if that helper (and everything it reaches) uses relative imports and never imports a `.tsx`. A single `@/lib/...` or `import type { X } from "./SomeModal"` in the chain turns `npm run typecheck` red with errors in unrelated components. Also `convex push` bundles every file under `convex/`, so the same import breaks the push silently.

**How to apply:** when a brief says "verbatim move" of a pure reducer, first grep its imports transitively for `@/` and for type imports of the modal; retarget those lines (a type import to the new `convex/lib/.../types.ts`) in the helper files, then run `npm run typecheck`. Plain `.ts` under `convex/lib` is not linted, so prune unused imports with `tsc -p convex/tsconfig.json --noEmit --noUnusedLocals | grep <dir>`.

A modal's reducer state is private to the component: prove a server-side seed equals "what the mounted modal reaches" through the one thing the modal hands out (the Confirm payload), in a `.test.tsx` under `components/`.
