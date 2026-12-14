---
name: featurevaluecontrol-default-placeholder-is-a-dash
description: SetAttributesPanel's FeatureValueControl text rows fall back to a "—" placeholder when none is passed; a row that must be truly blank passes placeholder=""
metadata:
  type: reference
---

`FeatureValueControl` (components/SetSelector) renders `placeholder={placeholder ?? "—"}` for text rows. Omitting the prop does NOT give a blank field; pass `placeholder=""` (the `??` keeps an empty string). Needed for "blank until typed by hand" rows such as Display Name (NEO-816).

Also: a label that is both a display string and a sort/grouping key (variantLabel, walkOrder.variantName, binders sectionOf, pick RowFacts.variantName) must be split when a display override is introduced: keep the full-name function for sort/group (`variantSortLabel`, `variantSortName`, `sectionKeyOf`) and add an optional display field (`RowFacts.variantShown`) read through one helper. See [[sibling-keyed-on-the-same-row-id-is-a-key-collision]] for the same family of key-vs-label mixups.
