---
name: single-flight-claim-needs-a-token-not-a-flag
description: A get-or-create claim stored on a row must hand the creator a token (the claim's own expiry value) that store/release compare; "a claim exists" lets a detach+re-claim (ABA) land a stale store in another worker's claim
metadata:
  type: reference
---

A single-flight row claim (`creatingUntil` on `executorActorSessions`) is ABA-prone if `store`/`release` only check that SOME claim exists: A claims, the row is detached, B re-claims, A's late store lands in B's claim. Fix (NEO-940): `claim` returns the claim's own `creatingUntil` as a numeric token; `store` and `release` require `row.creatingUntil === token`, else `detached` / no-op.

- A successful store clears the claim, so a loser's store after a rival's store also answers `detached` (not `present`); the caller's reaction (revoke own, restart from the top) is the same.
- Tokens are ms-resolution: a test that detaches and re-claims must move `Date.now` on (spy with a skew) or the two tokens can collide.
- A bound list that must never drop silently: gate the CREATE path on it (claim answers an uncounted wait when full) and log a stage on any eviction that still happens; do not just `slice`.
- Test a budget check by skewing `Date.now` from inside the faked `fetch` handler, once (a flag), so the NEXT run is quick.
