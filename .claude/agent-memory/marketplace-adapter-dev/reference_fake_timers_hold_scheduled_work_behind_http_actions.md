---
name: fake-timers-hold-scheduled-work-behind-http-actions
description: convex-test httpAction and rate-limiter tests run fine under full vi.useFakeTimers; scheduled functions are recorded and never fire
metadata:
  type: reference
---

For an `httpAction` that ends in `ctx.scheduler.*`, `vi.useFakeTimers()` in
`beforeEach` (then `vi.setSystemTime`) lets `t.fetch`, `t.action` and the
`@convex-dev/rate-limiter` component run normally (register it with
`rateLimiterTest.register(t, "rateLimiter")`), while `runAfter` / `runAt`
work only shows up as `_scheduled_functions` rows. No drain or cancel step, no
teardown leak, and a token bucket does not refill mid-test. `Promise.all` of
many `t.fetch` calls works for burst tests.

Gotcha: to count "what would have run", filter the rows by `name`; to run one,
call the action directly with the row's `args[0]`.
