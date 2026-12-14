---
name: patterns-neo819-trusted-marketplace-list
description: "Trust the upstream list unless empty while NB holds evidence": the probe must count the row being recovered, and every caller of the lookup changes
metadata:
  type: project
---

NEO-819 turned the MySlabs lost-create lookup from fail-closed (any for-sale miss holds the
card) to trusted (a miss is `absent` and NB posts), except page 1 empty while an internal
probe says the owner has a slab that is, or may be, live.

What to check on any "trust the upstream list unless <signal>" change:
- **The probe must count the row being recovered.** First cut counted only `live` links with a
  slab id; the recovered row is `posting` (no slab id), so an owner whose only slab was the lost
  create got an empty list believed and a second POST. Fixed by counting `posting` links too, which
  makes every recovery caller fail closed on an empty page 1 (the signal is always true there).
- **Every caller of the lookup changes, not just the post path.** The take-down path (posting
  link, count gone to 0) writes `ended` on `absent`; check the empty-list edge there too.
- **Order of evidence:** a positive answer (sold list hit) is read before holding on an unreliable
  negative, so a crash-window sale is handed to the sale path instead of held.
- **Paged scans are not snapshots.** Once a non-empty miss is believed, a listing leaving page 1
  mid-scan can shift the SKU past the reader (only matters past one page). Still open.
- **A search hint stays outside the trust decision.** Exact external-id match on a hit; the
  hint's empty answer never feeds the "empty page 1" check.
- Probe shape that held: internalQuery, ownerId from the drain's own args, `by_owner_status`
  take(N)/first(), returns a bare boolean; tests pin other owners' rows never count.
- The test control beside it (vacation toggle) held the house shape: TESTING_RESET_SECRET first,
  auth, fake-mode, server-derived namespace, internal `isOwnNamespace`, both registries pinned.

Related: [[patterns-testing-endpoint-gate]], [[patterns-public-function-auth-registry]].
