---
name: reference_convex_test_concurrent_actions_skip_the_vi_mock
description: Two concurrent ctx.runAction calls to one vi.mock'ed convex module in convex-test can answer the second from the REAL module; build budget/clock tests with one batch in flight
metadata:
  type: reference
---

In a convex-test run, a pool that fires two `ctx.runAction` calls at once (the Base check's two workers per side) answered one of them from the real `api.baseMatchProbe.probeBscSets`, not the `vi.mock` stub: the digest showed a batch settled `no_sign_in` and a NEO-188 `/health` network-guard trip. Pre-importing the module did not help.

**How to apply:** to test a time budget through such a pool, keep one batch in flight. A faked clock (spy `Date.now` plus an offset the stub advances) that moves during a SINGLE first-page call makes the second stage's pool find the deadline passed, so its ids are unreached with no concurrency. Restore the spy (`mockRestore`) in the test.

Related: [[reference_vi_mock_a_constant_needs_a_getter]].
