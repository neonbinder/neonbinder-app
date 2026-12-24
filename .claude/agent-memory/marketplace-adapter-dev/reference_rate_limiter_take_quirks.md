---
name: rate-limiter-take-quirks
description: "@convex-dev/rate-limiter: limit() is all-or-nothing, throws when count exceeds about two shards, and a changed rate does not refill a window already started"
metadata:
  type: reference
---

Read from the installed component (`src/component/internal.ts`):

- `limit(..., {count: n})` takes all n or none. A partial grant means asking
  again for less (`intakeCheckLimits.ts` halves).
- It THROWS (not `ok: false`) when `count` > capacity, or with `shards >= 3`
  when `count` > capacity / (shards / 2). Cap the take, and derive `shards`
  from the limit so a small env limit (tests, a 0-adjacent setting) stays exact.
- The stored value is what is LEFT. Raising an inline `rate` mid-window does
  not refill it, so a test cannot "raise the limit and count the remainder";
  use `limiter.check` with the original config instead.
- convex-test needs `rateLimiterTest.register(t, "rateLimiter")`.
