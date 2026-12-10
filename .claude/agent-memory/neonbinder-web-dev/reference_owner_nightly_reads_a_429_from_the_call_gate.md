---
name: reference_owner_nightly_reads_a_429_from_the_call_gate
description: A nightly that calls the Set Builder sync (ensureSelectorOptionsAs) cannot see a BSC 429 in the answer; read bscCallGate.state, and test via a swappable io object
metadata:
  type: reference
---

`ensureSelectorOptionsFor` folds every failure (429, gate refusal, no token, 5xx) into `reason: "error"` plus a generic status row, so a chained job cannot tell them apart from the result. BSC's 429, five failures in a row and the gate's own refusal all leave the breaker open: after an "error", read `internal.bscCallGate.state({key: bscCallDomainFor(ownerId).gateKey})` (`blockedUntil !== null` = stop the night), then the owner token (`internal.credentials.getSiteTokenForUser`, null = no token). Check the gate before each task too.

For tests, `ctx.runAction(internal...)` cannot be mocked in convex-test; export a small mutable object (`bscGateClock` pattern, `bscNewSetCheckIo`) holding the outside calls, replace its members in the test, restore in afterEach, and let the fake write the rows the real action would (via the outer `t.run`). To test a ~4 minute step budget, fake only `Date` (`vi.useFakeTimers({toFake:["Date"]})`, start from the REAL now so a UTC-year check still sees this year) and have the fake advance the clock.

A new module needs one line in the tracked `convex/_generated/api.d.ts` (import + `typeof` entry) or `internal.<module>` fails typecheck.
