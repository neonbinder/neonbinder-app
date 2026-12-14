---
name: patterns-neo819-trusted-marketplace-list
description: Crash-recovery lookup flipped from "a miss proves nothing" to "trust the list unless empty while NB holds live links": edges the probe cannot see
metadata:
  type: project
---

NEO-819 turned the MySlabs lost-create lookup from fail-closed (any for-sale miss holds the
card) to trusted (a miss is `absent` and NB posts), except page 1 empty while an internal
probe says the owner has a live link with a slab id.

What to check on any "trust the upstream list unless <signal>" change:
- **The probe counts only OTHER evidence.** The row being recovered is `posting` (no slab id), so
  an owner whose only slab is the lost create has no live link: an empty (unreliable) list is then
  believed and a second listing is POSTed. Accepted by the ruling; make sure it is a stated edge.
- **Every caller of the lookup changes, not just the post path.** The take-down path (posting link,
  count gone to 0) now writes `ended` on `absent`; in the same edge that orphans a real live listing
  for a copy NB no longer has (oversell), with no hold to tell the collector.
- **Paged scans are not snapshots.** Once a miss is believed, a listing leaving page 1 mid-scan can
  shift the SKU past the reader (only matters past one page).
- Probe shape that held: internalQuery, ownerId from the drain's own args, `by_owner_status`
  take(N), returns a bare boolean; every `live` writer sets slabId, so the filter is not lossy.
- The test control beside it (vacation toggle) held the house shape: TESTING_RESET_SECRET first,
  auth, fake-mode, server-derived namespace, internal `isOwnNamespace`, both registries pinned.

Related: [[patterns-testing-endpoint-gate]], [[patterns-public-function-auth-registry]].
