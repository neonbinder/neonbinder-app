---
name: sold-copy-photos-read-off-photo-rows
description: A sold copy's row is deleted but its photo rows stay; any screen drawing a sold card's photo must read photo rows by copyId, never the copy or cardPhotos
metadata:
  type: reference
---

A sale that takes a line's last copy deletes the `collectionCopies` row and keeps its
`collectionCopyPhotos` (listingSales). `copyPhotos.cardPhotos` walks copies still owned,
so it finds nothing for a sold card. Read `ownerPhotoUrlsByCopyId(ctx, ownerId, copyId)`
from the sale item's `from[].copyId` (owner-checked; used by `pickList.soldPhotos`,
`dashboard.sales`). Pick as `cardPhotos` does: first copy with a front, else first with a back.

Keep the pure line helper (`saleLinesOf`) pure and align by index in the handler; don't send copy ids to the client.
`CardFace`'s `photo` prop overrides its own lookup; absent it falls back to owned photo, stock, drawn card.
`convex/testing.seedMyTestSale` writes no `from`; `seedMyTestPickOrder` runs the real apply, so it writes `from` and deletes a last copy.
