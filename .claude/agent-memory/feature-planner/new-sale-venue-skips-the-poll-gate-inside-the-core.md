---
name: new-sale-venue-skips-the-poll-gate-inside-the-core
description: A new sale venue (in-person, NEO-831) applying through applySaleLinesCore must skip the poll gate inside the core; the skipPollGate pin test allows only listingSales.ts and testing.ts to name the option
metadata:
  type: project
---

`convex/listingSales.skipPollGate.pin.test.ts` fails if any convex file other than
`listingSales.ts` or `testing.ts` names `skipPollGate`. A plan that has a new
module (e.g. `inPersonSales.ts` confirm) call `applySaleLinesCore(..., { skipPollGate: true })`
breaks that pin.

**Why:** the option exists to bypass the "is this owner polling sales" gate, and
NEO-500 pinned its callers so nothing applies sales the gate holds back.

**How to apply:** when a venue has no listing state (in person, anything not a
ListingPlatform), plan the gate skip as a platform check inside the core and narrow
`pollingOn` to `ListingPlatform`; the new module calls the core with no option.
Also: `marketplaceSales.platform` readers include strict `returns` validators
typecheck can't see; plan a convex-test that calls each with the new row present.
