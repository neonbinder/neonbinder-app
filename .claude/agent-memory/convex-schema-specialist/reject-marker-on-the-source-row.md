---
name: reject-marker-on-the-source-row
description: "Never offer this image again" goes as an optional literal on the row the copy was made FROM, not as a kept tombstone of the rejected copy; what the marker must be carried through
metadata:
  type: reference
---

When a derived copy (a stock photo made from a collector's photo, NEO-976) is
rejected and must not be offered again, mark the SOURCE row
(`collectionCopyPhotos.stockRejected`), with a precise pointer to it on the copy
(`copyPhotoId`), rather than keeping the rejected copy as a tombstone.

**Why:** a tombstone needs an exemption in the hourly sweep, the card delete and
every status reader, and it is found by a copy id that an Undo changes. The
marker is read exactly where the offer is made, and dies with the image, so no
table of decisions exists (product invariant 9).

**How to apply:** list the paths that mint a NEW source row for the same image
(an edit, a second line of a split save) and carry the marker through each, as
`scan` is; a path missed there re-offers silently. Clear it on the reject's Undo.
Related: [[pointer-field-reverified-on-read]]
