---
name: copy-removals-funnel-through-apply-copy-changes
description: A rule that follows a collector's copy cannot hook photo detach alone; sales and private-to-catalog filing bypass copyPhotos, only applyCopyChanges sees every removal
metadata:
  type: reference
---

A sale that takes a copy line (`listingSales`) deletes the row and KEEPS its
photo rows: it never calls `detachPhotos`. Filing a private card onto a catalog
card (`moveOntoCatalogCard`) re-points the line without touching its photos.
Both pass through `collection.applyCopyChanges`.

**How to apply:** anything derived from "this copy, this card, this photo"
(NEO-939 reference scans) hooks `applyCopyChanges` (via `changeOf`, which now
carries `photographedCopyId` for a line with photos) as well as `copyPhotos.ts`.
`moveCards` / `repointMovedCardCopies` do NOT pass through it; hook them too.
