---
name: neo801-destructive-recovery-on-catchall
description: A destructive marketplace call (DELETE offer) triggered by a catch-all error id needs a fresh upstream read, not stored link state
metadata:
  type: project
---

Pattern (NEO-801, eBay stuck-draft recovery): an update refused with a documented
catch-all error id (25604) triggers DELETE offer + recreate. The guard reads only
NB's stored link (status draft, no listingId). Stored state lags eBay after a run
dies between publish and its link flush, so "draft" in NB can be PUBLISHED on eBay,
and the fake marks delete-of-published as UNVERIFIED.

**Why:** a delete keyed on stored state can end a live listing NB doesn't know about,
and the republish records no retiredListingId (plan.listingId was null): lost link.

**How to apply:** any destructive marketplace call gated on an error id plus stored
row state: ask for a fresh upstream read (getOfferBySku: same id, not published, no
listing) right before it, and a lease re-check (drainHeld) adjacent to the call.
Also: a lease-lost run can patch existing link rows (recordEbayLinks writes ids
regardless of lease), so a new null-clear lets a lease-lost run clear, not just add.
