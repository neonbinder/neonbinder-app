---
name: neo831-delta-applied-notes
description: Delta audits - verify each "applied" note in code; a unit test pinning the opposite behaviour is the tell; lastUpdated as a confirm CAS
metadata:
  type: feedback
---

On a delta audit, every note the coordinator lists as "applied" gets its own grep, not trust.
NEO-831: "orderNo derived on the server, not from the buyer's cart id" was reported landed; the
code still sliced the client-chosen cart id, and a unit test asserted `orderNo === cartId.slice(0,6)`.

**Why:** "derived on the server" is read two ways (computed server-side vs. from server-owned
entropy). The second is the security property: a client-chosen id must not author a code the
seller matches against (a buyer can mint a collision with another buyer's displayed code).

**How to apply:** for each applied note, grep the exact expression and its tests; a test pinning
the old formula means the note did not land. Bind a seller's confirm to what they saw by handing
back the row's `lastUpdated` (owner-only in the returns validator), checked after the owner/
status gates so it is not an oracle. See [[coded-convex-error-oracle]], [[public-function-auth-registry]].
