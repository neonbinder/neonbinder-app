---
name: two-world-oracle-through-the-action
description: "Prove a read-side change equal by running the same seeded scenario through the real convex-test action twice (two stored shapes) and diffing; batch processes or it OOMs"
metadata:
  type: reference
---

To prove "stored shape X behaves like stored shape Y", build a temporary test
from a neighbouring action test's harness (seed helpers and adapter mocks),
generate scenarios from a seeded PRNG, run each through the real action in two
`convexTest` instances, and compare the result object plus the rows (normalise
only the field the change is allowed to differ in). Run it twice per scenario
to cover the re-run.

**How to apply:**
- Check the oracle can fail: disable the new code and expect many differences.
- One process dies of heap exhaustion at a few thousand `convexTest`
  instances. Loop processes of about 1000 scenarios, range from an env var,
  results by `appendFileSync` (see [[reference_vitest_console_hidden_in_passing_tests]]).
- When differences remain, add a generator switch that removes the suspected
  input shape and confirm the count goes to zero before blaming it.
- A generated "operator edit" must write a value the code under test can never
  mint (`12q`, not `12d`), or it is a no-op in one world and reads as a
  difference.
- To say whether a leftover difference is yours, run the same seeds with the
  previous function swapped in and compare the two sets of differing seeds.
