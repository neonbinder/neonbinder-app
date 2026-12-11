---
name: use-node-action-and-t-helper-typing-in-convex-test
description: convex-test runs a "use node" internal action fine with stubGlobal fetch + stubEnv; helper params typed ReturnType<typeof convexTest> lose the schema
metadata:
  type: reference
---

A `"use node"` internal action is testable with `convexTest(schema, modules)` and `t.action(internal.x.y, args)`: stub the global `fetch` (`vi.stubGlobal`) and the key (`vi.stubEnv`), fake only `Date` (`toFake: ["Date"]`) so a month-keyed counter is deterministic. `ctx.storage.store` works inside it; read the file back with `t.run((ctx) => ctx.storage.get(id))`.

Typing a test helper's `t` parameter as `ReturnType<typeof convexTest>` drops the schema: `ctx.db.query("table").withIndex("by_x", ...)` errors TS2345 under a scratch tsconfig (test files are not typechecked by the gate). `ReturnType<typeof convexTest<typeof schema>>` fails too (GenericSchema constraint). What works: `const makeT = () => convexTest(schema, modules); type T = ReturnType<typeof makeT>;`.

A new module's `_generated/api.d.ts` lines can be hand-added to typecheck, but `npx convex dev --once` regenerates the file with every module present in the worktree (other builders' too), so expect the diff to be bigger than yours.
