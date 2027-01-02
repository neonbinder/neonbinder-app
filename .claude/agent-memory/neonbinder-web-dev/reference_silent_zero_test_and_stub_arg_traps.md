---
name: silent-zero-test-and-stub-arg-traps
description: describe.each<T>("name", fn) with the table array left out registers zero tests and passes; an adapter stub lacking waitKey/cacheSetId makes a Set Up run read as "BSC didn't answer"
metadata:
  type: reference
---

Three ways a new convex test lies while it is being written.

- `describe.each<T>("title %s", fn)` with the `(["a","b"])` table forgotten
  type-checks as far as vitest cares, registers no tests and fails nothing.
  Count the tests in the summary when a new block "passes first time".
- A `vi.mock` adapter stub whose `args` validator omits `cacheSetId` /
  `waitKey` works for a plain build and fails only under a Set Up run
  (`linkExisting: true`), as a blocked result naming a marketplace that
  "didn't answer". Declare both as optional on every stubbed fetch action.
- No `unstubEnvs` is configured, so a `vi.stubEnv` (e.g.
  `NEONBINDER_PAUSED_PLATFORMS`) stays set for every later test in the file
  and they still pass. Add `afterEach(() => vi.unstubAllEnvs())`.

**How to apply:** read the returned `blockedReason` before suspecting the
rule under test. Related: [[adapter-mocked-fixtures-hide-gate-divergence]].
