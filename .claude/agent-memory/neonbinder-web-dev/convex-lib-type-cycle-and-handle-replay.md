---
name: convex-lib-type-cycle-and-handle-replay
description: Two patterns from porting a dialog's state machine behind public Convex actions — the api type cycle, and replaying opaque-handle actions through the dialog's own reducer
metadata:
  type: reference
---

- A `convex/lib/` file imported by a Convex module that is in `api` must not `import type { api }`: the
  inferred types cycle (TS7022/7023 and implicit-any cascades). Write the arg type by hand from a validator
  (`Infer<typeof v>`), put `returns` validators in consts, and annotate handlers `Promise<Infer<typeof r>>`
  with an annotated `const x: Shape = await ctx.runQuery(...)`.
- To let a client with no screen drive a dialog: fold its actions through the dialog's own wrapper reducer
  (the one the screen dispatches through, so row order and indexes match), refuse the whole list at the
  first unknown/ambiguous handle or at an action whose result is the same state reference (the reducer's
  no-op convention), and resolve handles against the CURRENT state at each step. Prove it by running the
  same session in the mounted dialog (its `onConfirm` payload) and in the replay and comparing them.
- A "clean" matched row needs `pairedBy` (a pair without it is never clean) and, with a checklist source, a
  checklist link too; fixtures that want an unasked pair use two marketplace sources.
- The executor's loopback client is built inside `withActorSession` by `makeExecutorClient`: a test mocks
  that module export with a holder-set factory (vi.hoisted) returning a fake client that calls the same
  public functions through convex-test, and records the commit by mocking `commitConfirmedCards`.
