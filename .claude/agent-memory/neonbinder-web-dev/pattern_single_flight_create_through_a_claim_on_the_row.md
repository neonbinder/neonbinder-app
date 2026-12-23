---
name: pattern_single_flight_create_through_a_claim_on_the_row
description: Making N concurrent actions create ONE external resource (a Clerk session per actor) - the claim lives on the same table row, get-or-create is one mutation, waiters poll in-action, the loser of a race revokes its own
metadata:
  type: reference
---

An action that creates something expensive or rate-limited outside Convex (a Clerk session, a sign-in) cannot rely on "store-if-absent after creating": N actions that all read "absent" first all create N, and the loser-revokes-its-own cleanup only hides the cost. To get exactly one create:

- One row per owner (`by_user`), and the CLAIM is a field on that row (`creatingUntil`, about a minute), written by the same mutation that answers "have / create / wait". The mutation is serializable, so only one caller is told `create`; a row with no resource id yet is the in-flight marker (`sessionId` optional).
- Waiters poll inside the action (a short sleep, a bounded total), then hand back a typed WAIT; a creator that died is taken over when its claim runs out.
- `store` is store-if-absent against what the caller replaces (`replacing: id | null`), so rotation (replace after max age) and first create are one path; a store that loses revokes its own extra resource.
- Give the claim back (`release`) on every exit that did not create: bucket said wait, Clerk 429, create failed.
- Tests: Promise.all of N `withActorSession` over N runs of one actor and assert the fake Clerk saw ONE sign-in; inject `sleep` as a REAL short timeout captured before `vi.useFakeTimers` (a fake sleep spins the poll budget away before the creator finishes).
- A 429 is a typed wait (`retryAfterMs` set, 0 when Clerk gave none), not a failure: the caller reschedules at max(Retry-After, jittered back-off) and counts nothing inside a budget; keep the wait state in numbers (a `clerkWait` field on the job row, `waitSince`/`waits` in the driver's scheduler args), never an id.
