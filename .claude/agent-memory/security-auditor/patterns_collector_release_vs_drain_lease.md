---
name: collector-release-vs-drain-lease
description: A public "release this held intent" mutation that ends a drain's in-flight link must check the owner's drain lease, or a mid-run unknown-outcome failure leaves the link ended and the next run double-posts
metadata:
  type: project
---

NEO-774 `releaseMyslabsPosting`: owner-scoped (index prefix = caller), uniform refusal (no oracle), narrow args, static error strings — all held. The gap: it ends every `posting`-without-slab link for the card with no check of `marketplaceListingStates.drainLeaseToken`. A run holding the lease may have just written `posting` for another copy (listing key) and be mid-POST; on a 5xx/timeout the drain writes nothing, the link stays `ended`, and the next run POSTs a second listing. The drain's end-of-run record patch also re-writes the hold the release just cleared.

**Why:** drain link writes are lease-guarded; a public writer to the same rows that skips the lease is the one unguarded door.
**How to apply:** for any collector/operator mutation that patches drain-owned link rows or sync records, ask "what if a run holds the lease right now?"; fix = refuse while a lease is held. Also check the new public fn got its publicFunctionAuth registry entry ([[patterns_public_surface_prs_skip_the_guards_file_pins]]).
