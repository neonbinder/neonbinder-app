---
name: once-mock-passes-by-accident-after-retry
description: Adding a retry keeps a single mockRejectedValueOnce test green for the wrong reason; reject every attempt and assert the calls
metadata:
  type: feedback
---

When a caller gains a retry, a test that did `mockRejectedValueOnce(err)` and
asserted the fallback message still passes: the second call returns the mock's
default `undefined`, which throws inside the caller and lands on the same
fallback.

**Why:** the test then says nothing about the retry, or about giving up.

**How to apply:** queue one rejection per attempt (`...Once` repeated, not
`mockRejectedValue`, which `vi.clearAllMocks` does not reset) and assert the
whole `mock.calls` list. To force a real server-side failure that a smaller page
survives, use convex-test's mutable `transactionLimits`
([[reference_convex_test_limits_object_is_mutable_seed_then_cap]]).
