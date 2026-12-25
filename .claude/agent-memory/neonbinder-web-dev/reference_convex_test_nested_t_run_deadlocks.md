---
name: convex-test-nested-t-run-deadlocks
description: A helper that calls t.run (or a mutation) from inside another t.run hangs forever in convex-test; it reads as a load timeout, not an error
metadata:
  type: reference
---

`t.run(async (ctx) => ctx.db.get(await helper()))`, where `helper` itself calls
`t.run`, deadlocks: convex-test runs one transaction at a time. The symptom is
`Test timed out` plus `Hook timed out`, then unrelated errors in the tests
after it (e.g. "not found in this run") from the state left behind, which
looks like a loaded machine.

**How to apply:** resolve ids before opening `t.run`. To tell a hang from load,
run that one test with `--testTimeout=20000` and print a line after each step.
