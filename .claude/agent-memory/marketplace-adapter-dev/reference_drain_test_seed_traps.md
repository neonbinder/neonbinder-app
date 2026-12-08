---
name: reference-drain-test-seed-traps
description: Traps when seeding a listing-drain convex-test: season lives on card.features, ok variant status is "idle", the error field is lastError, copy hasPhotos only true/absent
metadata:
  type: reference
---

Writing a drain test against `ebayCardFacts`-style readers:

- The year/season comes from `cardChecklist.features.season`, not the year selector row; a seed without it holds every card `missingAspect: Year` and the run looks like it did nothing.
- A finished variant's `marketplaceListingSyncs.status` is `"idle"` (never "ok"); the NB failure sentence is `lastError`.
- `collectionCopies.hasPhotos` is `true` or absent: patch `undefined` to clear it, `false` fails the validator.
- A shared common price lives in `variantCommonPrices` (no public mutation to lean on): insert it directly when a test must prove a slab never takes it.
- The fake seller must not answer its own search by `external_id` unless that is confirmed; it forces the full-list scan path.
