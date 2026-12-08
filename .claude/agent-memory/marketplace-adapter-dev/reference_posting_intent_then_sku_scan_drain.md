---
name: reference-posting-intent-then-sku-scan-drain
description: Crash-safe create for a platform whose POST has no idempotency key; write a `posting` link first, scan the seller's list by SKU before any re-POST
metadata:
  type: reference
---

When a marketplace create call has no idempotency key but accepts our own id (`external_id`), the drain writes a `posting` link row BEFORE the POST, and a run that finds `posting` still on the row looks the SKU up on the seller's own list before posting again.

- A refusal (4xx) undoes the intent (link `ended`); busy, slow or unreadable (outcome unknown) keeps `posting` and keeps the queued row, so the next run adopts instead of duplicating.
- The scan must be all-or-fail: a page that fails or a cap on pages is a failure, never "absent". A found slab is adopted (link live) and then brought to NB's values by one full PUT.
- A `posting` link whose card has nothing left to list still scans, and takes the slab down if it exists.
- Recording a link that carries a slab id is allowed without the drain lease (a made slab stays linked); creating one from nothing needs the lease.
- A 429 handler is a lease-checked mutation that writes the owner's `throttledUntil` and schedules the drain for then; `claimDrain` refuses a future stamp. Test it with `vi.useFakeTimers({ toFake: ["Date"] })`.

See [[reference-store-loops-fall-through-to-insert]] for the related store trap.
