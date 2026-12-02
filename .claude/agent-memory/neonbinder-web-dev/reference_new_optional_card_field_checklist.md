---
name: new-optional-card-field-checklist
description: Where a new optional cardChecklist field has to be added so no set screen throws on strict return validators
metadata:
  type: reference
---

A new optional field on `cardChecklist` is not done at schema.ts. `grep -rn "cardError: v.optional" convex` lists every strict `returns`/args validator that carries a card's fields (getCardChecklist, previewCardValidator, commitChunkCardValidator, candidate input and returns, previewListingTitle inputs, parallelCopyTitles, listingDrainEbay). Miss one and every row that has the field throws "Object contains extra field". Also: `NewCardRow` + the row literal in cardRowCreate.ts, `FetchedParallelCard` (convex/lib/parallelCardLink.ts) for a field a parallel copy reads from its own marketplace row, and `DESCRIPTION_FACT_FIELDS` (cardDescriptionRefresh.ts) if the description reads it.

**Why:** the whole-app convex typecheck and the related unit tests stay green when a validator is missed (NEO-714 risk 1).
**How to apply:** grep first, edit each hit, then run `npm run typecheck`. The re-sync update branch fills only an empty field (beside `platformData`), never `NB_CONTENT_FIELDS`.
