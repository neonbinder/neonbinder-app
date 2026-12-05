---
name: patterns-stock-photo-specs-neo381
description: NEO-381 stock photo specs - box/review/thread handles, face description "Stock photo"/"Photo"/"Drawn card", servedPhotoSize kind, size=catalog makes the suggest spec preview-only
metadata:
  type: project
---

Catalog stock photos (NEO-381) spec patterns:

- Every in-app `CardFace` (`role="img"`) keeps the card's name and has an accessible DESCRIPTION: "Stock photo" (catalog), "Photo" (own) or "Drawn card". Prove it with `getByRole("img", { name, exact: true, description: "Stock photo" })` (Playwright 1.63 `description` option; `exact` covers it, so "Photo" does not match "Stock photo"). Tidy Up face name: `Card #<n>, <cardName>` for a no-player hand-added card. Demo: 1993 Finest #1-#3 wear stock photos; an own photo on any copy flips the face to "Photo". The public Up for Trade tile (`Stock photo of ...` link + text "Stock photo") is the logged-in-visitor proof.
- `servedPhotoSize(page, shown, attr, kind)`: `kind` is `"copy" | "catalog"` and pins `/copy-photo/` vs `/catalog-photo/`; always pass it.
- Box Undo is described by the status it takes back (`toHaveAccessibleDescription("Back photo replaced.")`); replace via `setInputFiles` on "Back photo file"; Swap has no Undo; the URL token is per photo, so a swap trades tile `src`s. Tidy Up: tile "More about this card" > button "Card fields" (`expanded: false|true`) mounts the same region.
- Stock box: region `Stock photos of #<n> <cardName>` (heading carries the sr-only " of ..."); Add is aria-disabled while the box loads, so wait on `{ name: "Add front", disabled: false }`.
- Fixture: `placeholderScans("placeholder-fixtures")` gives 1000x1400 scans (>= 500 px floor). Browser resizes stock to 1000 long edge.
- A collector suggestion renders through preprocess `size=catalog`; with a 1400 px copy photo, a preprocess without `size` gives 1400 px, the side "Didn't come out", Approve never goes live. So the suggest/approve spec is PR-preview only; an admin turn of a stored 1000 px stock photo is not (never enlarged).
- Approve's wait reuses `EDIT_LANDS` (same `callRenderEditBytes` fast-instance render). Approve's description is "" when the render finished before the review loaded: assert `/^(Ready to approve\.)?$/`.
- A queue row's accessible name runs on into its date with no space: never put an end guard after the label in the row regex.

**Why:** found while authoring the NEO-381 specs, 2026-12-05.
**How to apply:** any spec proving a stock photo reached a collector, or a render-gated Approve.
