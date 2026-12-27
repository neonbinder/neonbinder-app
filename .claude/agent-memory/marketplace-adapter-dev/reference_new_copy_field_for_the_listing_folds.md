---
name: new-copy-field-for-the-listing-folds
description: A new collectionCopies field the listing folds read has several hand-built copy shapes; an optional field missed in one compiles and fails silently
metadata:
  type: reference
---

A field the listing folds read off a copy line is optional, so tsc stays green
when one builder drops it. The shapes to carry it through:

- `lib/listingCopyRow.listingCopyOf` (drain reads and the take-down check)
- `listingDrain.copyOutValidator`, and `bscCopyOf` (BSC rebuilds its own shape)
- the `LenderCopy` rows built by hand in `copyPhotos` (the queueing check and
  the photo hand-off)
- `lendingCondition` and the `Pick<CopyRow, ...>` types feeding it (`changeOf`,
  `queueIfHomeLists`)

**How to apply:** test it through each drain, not only the pure fold, then
delete it from one builder and check that a test goes red.
