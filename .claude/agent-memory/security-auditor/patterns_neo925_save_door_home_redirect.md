---
name: patterns-neo925-save-door-home-redirect
description: Audit recipe for an optional "file it somewhere else" id on an existing save door, and for cross-container suggestion reads keyed on the caller
metadata:
  type: project
---

When a save door (e.g. intake `saveIntakeMatch`) gains an optional target-home id:

- The target must be compared to the identity the door already trusts (the owned run's `userId`), not to a client arg; check kind AND every `system` shelf value (Want List, Up for Trade are binder-kind rows); `addOne`'s own `resolveHome` is the second wall, but do not rely on it alone.
- Strip every value meaningful only in the original home (box price: `details` overrides AND the tile/run price), or a price lands on a non-sale copy.
- A name echoed back later by a list read (`savedHomeName`) is safe only because the id was owner-checked at write time; a read that resolves a stored id with a bare `db.get` is fine only on that condition.

Cross-container suggestion reads (`smartBindersFor` shape): enumerate containers from the caller's own owner index; a client "except" id is a filter only and needs no ownership check. Cost is cards x containers point reads (declines), so check the cap multiplies to under Convex's per-transaction read-call limit; self-inflicted only, so a note.

Internal action split into pick-query + per-pair insert-mutation: the mutation re-checks existence/state but not binder ownership; acceptable when every caller derives pairs from the owner's own index, flag as hardening note. Related: [[patterns_convex_auth_boundary]].
