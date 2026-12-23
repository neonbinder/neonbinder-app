---
name: neo940-executor-work-test-patterns
description: Testing an internalAction that renews a lease on a fake-timer heartbeat in convex-test (context loss, scheduled-work pollution, rate-limiter registration, _handler spies)
metadata:
  type: reference
---

- A fake-timer callback fired from the test body loses convex-test's context ("No active convexTest context"),
  so a heartbeat's `ctx.runMutation` silently becomes a swallowed rejection. Move the clock from INSIDE the
  action: stub the leaf build (vi.mock of the module, keep the rest via importOriginal, plus a top-level
  `await import`) with a script that calls `vi.advanceTimersByTimeAsync(...)`; collect observations in a
  plain object and assert after the action returns.
- The pump's scheduled `work` is a pending fake-timer job: advancing the clock runs it. Cancel pending
  `_scheduled_functions` after the pump, call `work` yourself.
- Opening a Clerk session takes a rate-limiter token: `rateLimiterTest.register(t, "rateLimiter")`, else every
  lap is a "stranded" `session_limiter`.
- Observe internal mutations an action calls (renew, settle) by `vi.spyOn(fn, "_handler")` wrapping the real
  handler; `mockImplementationOnce` on the spy makes one call throw.
- A source-text parity test (leaf-build.parity) does not go red for a throw planted at the top of a function;
  plant a call rename/reorder to prove it bites.
