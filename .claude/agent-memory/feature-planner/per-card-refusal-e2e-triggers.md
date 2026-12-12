---
name: per-card-refusal-e2e-triggers
description: How an E2E makes a marketplace refuse ONE card on main's fake (eBay ebayError, MySlabs forbidden on PUT) and why MySlabs' probed refusals can't be reached through NB's own body
metadata:
  type: project
---

A per-card `rejected` problem on the fakes, without new fake code:
- eBay: an `ebayError` fault (status + errorIds) on the bulk item/offer write or publish; the fake answers per entry with its `KNOWN` text.
- MySlabs: a `forbidden` fault on `PUT myslabs/api/v2/slabs/:slabId`. `updateSlab` has no `asSeller`, so the 403 is that card's refusal; a 403 on POST is `notSeller` and stops the whole drain. The Convex testing seam (`testing.ts` fault validator + `fakeBsc.setFaults`) only took BSC kinds + ebay kinds as of NEO-762, so adding a kind there is app code, one PR.

Every MySlabs refusal probed 2026-12-08 (required fields, invalid choices, grade > 10, minimum_offer) is pre-empted by NB's body builder or an NB hold, so none is reachable through real data; a 403 on a pending slab is also unreachable once the sales poll marks the link `pending`.

An `ebayError` fault works on ANY route main's fake already models (e.g. `PUT .../offer/:offerId` 400/[25604], NEO-801), so a refusal on an existing call needs no fake deploy; only a NEW op (DELETE offer) forces the fake-first PR. Prefer a fault over a stateful fake model for a marketplace state seen only in prod logs: the fake enforces only what a capture proves.

**Why:** NEO-762 needed a refusal on screen, desktop + mobile, and the obvious routes (bad data, pending slab) never send the PUT.
**How to apply:** for any refusal-display E2E, plan the fault route first; check the seam accepts the kind before assuming one PR. Related: [[fake-service-code-deploys-only-from-main]], [[listing-specs-race-the-sales-poll]].
