---
name: card-request-stock-photo-fixture
description: NEO-381 card request "Also use as the stock photo" spec shape; photoFile is too small for a stock render; where the stock photo is provable
metadata:
  type: project
---

Any spec whose photo becomes a catalog stock photo needs a photo of at least
500 px on its long side: the render (`renderCatalogPhoto`, `size=catalog`)
fails closed "too small" under that. `support/collection.ts` `photoFile()` is a
50x70 JPEG, fine for copy/request photos, useless here. Use
`placeholderScans("placeholder-fixtures")` (1000x1400, path for setInputFiles).

A card request's photos sit on the PRIVATE card, not on the copy line. After
"Add and approve" with the box ticked, the moved copy has no photo of its own,
so flagging it Up for trade puts a "Stock photo of ..., full size (opens a new
tab)" tile on `/u/<username>/up-for-trade` once the render lands (EDIT_LANDS).
`servedPhotoSize` on that link's href proves the 1000 px stock size.

The consent line is appended to the crew's note in one message body (the
body is the listitem's last text), so assert the listitem with
`toHaveText(/<note>\s+<consent>$/)`.

**Why:** the spec is preview-only (needs the PR's preprocess); getting the
fixture wrong would only show up on the preview.
**How to apply:** any stock-photo spec (suggest, card request, admin add);
see [[card-photo-viewer-specs]].
