---
name: unconfirmed-lookup-turns-every-unanswered-post-into-a-hold
description: When a lookup can only say found/unconfirmed (never absent), every `posting` link left by an unanswered POST (429, 503, timeout) becomes a hold; drain tests that "post again after a failure" change meaning
metadata:
  type: reference
---

NEO-774 made the for-sale slab lookup positive-only (`found | unconfirmed`; only the sold list may say `absent`). The drain writes `posting` before every POST and leaves it on any failure, so a plain 503 or a 429 (which never created anything) now looks identical to a lost create: the next run holds the card `mayBeListed` instead of posting again.

**Why:** the lookup cannot tell "never created" from "created, not listed"; the only disambiguator would be the failure kind (429 = definitely not created), which is an extra rule the brief did not quote.
**How to apply:** old tests "posting link + no slab -> posts again" and the 429 "drain after the window posts one slab" must change to hold assertions; report the 429/pre-flight-refusal case as a Behaviour change to decide, not build. Fake: give the fake a `forSaleListEmpty` switch to mirror the real list.
