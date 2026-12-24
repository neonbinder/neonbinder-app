---
name: neo941-server-parity-test-patterns
description: Dialog-vs-server parity tests — convex-test runs under happy-dom from a .test.tsx; replay recipe; grid/modal extraction tricks
metadata:
  type: reference
---

- convex-test works in a `components` (happy-dom) test: `import.meta.glob("../../convex/**/*.*s")` from a component dir resolves. Do NOT `vi.mock` `_generated/api` there; mock only `convex/react` and key on `getFunctionName(ref)`.
- `t.run` must return plain data: a `Map` return throws "not a supported Convex type"; return entries and rebuild the Map outside.
- Reconcile replay: dialog keys are `set-<seq>`, so replaying `reconcileSources` from `seedReconciliation(...).state` yields the same keys; assert `server.state !== seed.state` so an untouched replay cannot pass vacuously.
- Group dialog: a row filed under another has no `Parallels of "X"` box; use `queryByRole` and skip.
- Attributes grid: rows are found by `Edit attributes for` buttons; click "Show all parallels" first; cells by aria-label (`Print run for X`, `Self Titled Parallels for X`, radiogroup `Autograph format for X`).
- Whole-set row label is "the whole set", not its stored name.
