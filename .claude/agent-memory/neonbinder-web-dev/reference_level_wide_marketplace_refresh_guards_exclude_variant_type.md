---
name: level-wide-marketplace-refresh-guards-exclude-variant-type
description: A "row owns its own BSC variant axis" guard on the store's stale-primary unlink and primary refresh must exclude variantType rows, whose variant tag is how their own sync writes them
metadata:
  type: reference
---

A guard keyed on "the row has a BSC slot tagged `variant`" is true for EVERY
variantType row (`syncWrittenBscFacet("variantType")` tags what that level's sync
writes). Skipping the level-wide BSC unlink/refresh on that test alone silently
stops variant-type re-syncs from healing a stale or re-slugged id. Put the level in
the helper (`ownsBscVariantAxis({ level, ... })` is false for `variantType`) and pin
the exclusion with a variantType-level store test.

Also: a refused refresh that names the row ITSELF through the LinkBlock notice only
shows a holder if the notice's row map includes the siblings (the store's subtree
map holds rows elsewhere, not siblings), so widen the map for that call.

Idempotent slot copies: `allocateSlots` dedupes by id, so applying a pure slot patch
twice deep-equals the stored row and the write-if-changed guard writes nothing.
