---
name: one-intitle-flag-covers-title-left-out-and-preview
description: A chip hidden from the listing title is one `inTitle: false` entry in ATTRIBUTE_TOKENS; titleAttributesOf feeds the title tail, leftOutOfTitle and useTitlePreview, while the description and eBay read the unfiltered list
metadata:
  type: reference
---

`convex/lib/cardAttributes.ts` `ATTRIBUTE_TOKENS` carries `long` and `inTitle?`. `generateListing.titleAttributesOf(inputs)` = `otherAttributesOf` filtered by `attributeInTitle`. Three readers use it: the title tail (`fullTitleState`), `leftOutOfTitle`'s code loop, and `titleSourceChips` in `useTitlePreview.ts` ("Title built from"). The cut loop needs no change: its step-1 chips derive from the tail.

The description (`generateListingDescription`) and eBay Features (`ebayFeatureWords`) keep reading the unfiltered `otherAttributes`, so a hidden chip still gets a line from `long` and an eBay word. A new description line shape must also be added to `DESCRIPTION_FACT_LINES` or `readsAsGeneratedDescription` stops recognising the generated text; build that regex from the table, not a hand list.

The attributes panel (`CardDetailFields`) builds `EDITABLE_ATTRIBUTES` from the same table minus FY (kept read-only). Existing relative order survives because new entries go after the old ones in the table.

**How to apply:** hiding or showing another chip is a table edit, never a new condition in the generator. `tsc -p .` at the root is the only check that types the components files (the gate is convex-only).
