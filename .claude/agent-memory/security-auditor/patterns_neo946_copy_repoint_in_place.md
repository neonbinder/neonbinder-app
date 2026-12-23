---
name: neo946-copy-repoint-in-place
description: Auditing a mutation that re-points a collectionCopies line onto another card in place. What applyCopyChanges covers, and the photo and stamp state it does not
metadata:
  type: project
---

Re-pointing a copy (`cardId`/`variantId`/`setId` patched, same `_id`) as two
`CountChange`s (old card before→null, new card null→after) through one
`applyCopyChanges` keeps the tally, container counts, box sections, set builds,
smart binders and listing queue in step.

**Why:** three things sit outside `applyCopyChanges` and are easy to miss.
1. Listing photos: it queues cards WITHOUT `refreshPhotos`. The copy's photos
   change card, so an existing seller photo on either card stays (the drain only
   replaces a stock image unless the row is flagged, `copyPhotos.queueIfHomeLists`).
   An ordinary move never changes the card, so it has no such gap.
2. Dashboard stamps: a fold must carry the newer `addedAt`/`listedAt`
   (`newerAdded`/`newerListed`); schema comments say every merge does.
3. A line's own `minPriceCents` travels, and overrides the common price the box
   gate just asked for.

**How to apply:** for any new writer that changes a copy's `cardId`, check these
three, plus: ownership before any other refusal, target set compared through
ancestry (not the row's stored `setId`), and that step-list undos re-check
`row.cardId`. Common-price set/clear races are safe (both sides read the range
the other writes). A blank-query list must `take(hits + 1)`, not the scan ceiling.
