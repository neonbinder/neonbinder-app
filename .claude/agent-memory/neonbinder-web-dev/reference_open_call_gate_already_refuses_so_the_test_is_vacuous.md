---
name: open-call-gate-already-refuses-so-the-test-is-vacuous
description: A test for a "stop calling BSC when the shared gate is not clear" pre-check passes without the check if it seeds an OPEN gate (acquire refuses anyway); seed half-open or a failure run, and keep the in-flight success from resetting it
metadata:
  type: reference
---

A pre-check on `bscCallGate.quietState` adds nothing over `acquire` while the
gate is open: the call is refused either way, so call counts match and the test
passes with the check deleted. It only differs for a half-open gate (the call
would take the probe) or a counted failure run below the opening limit.

Changing the gate row from inside a fake fetch: the call in flight records its
success afterwards, which closes a half-open gate or zeroes the failure count.
Set `openUntil` later than that grant (`Date.now() + 1`), then move the clock
past it, or the gate is still "open" on a fast machine and the mutation check
passes by timing.

**How to apply:** delete the check and watch the test fail, more than once.
Seen on NEO-1098 (`convex/priceGuide.test.ts`).
