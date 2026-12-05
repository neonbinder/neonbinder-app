---
name: patterns-stock-photo-specs-neo381
description: NEO-381 stock photo specs - box/review/thread handles, why the public Up for Trade tile is the stock-photo proof, size=catalog makes the suggest spec preview-only
metadata:
  type: project
---

Catalog stock photos (NEO-381) spec patterns:

- The in-app `CardFace` draws a photo and the drawn card under ONE accessible name (`role="img"`, inner `<img alt="">`), so "the stock photo is on the collector's face" is not perceivable in-app. The perceivable face is the public `/u/<username>/up-for-trade` tile: link `Photo of <label>, full size (opens a new tab)` (own) vs `Stock photo of ...` plus text "Stock photo". Needs a public username (`/profile/public`) and the copy's "Up for trade" switch (Edit form has it).
- `servedPhotoSize` (support/photo-viewer.ts) accepts `/catalog-photo/<32hex>/(thumb|image)` as well as `/copy-photo/`; use it on the stock tile, viewer picture or the review's "Suggested front (opens in a new tab)" link href.
- Stock box: region `Stock photos of #<n> <cardName>` (heading carries the sr-only " of ..."); Add is aria-disabled while the box loads, so wait on `{ name: "Add front", disabled: false }`.
- Fixture: `placeholderScans("placeholder-fixtures")` gives 1000x1400 scans (>= 500 px floor). Browser resizes stock to 1000 long edge.
- A collector suggestion renders through preprocess `size=catalog`; with a 1400 px copy photo, a preprocess without `size` gives 1400 px, the side "Didn't come out", Approve never goes live. So the suggest/approve spec is PR-preview only; an admin turn of a stored 1000 px stock photo is not (never enlarged).
- Approve's wait reuses `EDIT_LANDS` (same `callRenderEditBytes` fast-instance render). Approve's description is "" when the render finished before the review loaded: assert `/^(Ready to approve\.)?$/`.
- A queue row's accessible name runs on into its date with no space: never put an end guard after the label in the row regex.

**Why:** found while authoring the NEO-381 specs, 2026-12-05.
**How to apply:** any spec proving a stock photo reached a collector, or a render-gated Approve.
