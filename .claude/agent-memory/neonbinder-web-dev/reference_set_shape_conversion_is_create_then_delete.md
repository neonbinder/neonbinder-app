---
name: reference-set-shape-conversion-is-create-then-delete
description: "Make insert of…" / "Make parallel of…" never re-parent a row — they create a fresh row, moveCards, then delete the source; anything keyed on the old row id is swept, not carried
metadata:
  type: reference
---

`setInsertConversion.convertToInsert` (and its parallel sibling, both on `setShapeMove.ts`) build the landing row with `insertChildRow` / `joinRow`, move cards with `moveCards` (a `slotMap` per side remaps each card's `src`; BSC is already supported there), then end the source through `deleteEmptySelectorOptionRow`. There is no in-place `parentId` patch in this path.

Consequences when extending it to carry a new kind of link (NEO-729 carried BSC ids):
- carry slot id, label AND facet per slot; put the primary first so it allocates the lowest slot, then set `primaryPlatformId` explicitly;
- apply a slot-state helper (`withBscAxisFrom`) to the allocation BEFORE the insert/patch so it is one write;
- the delete sweeps rows keyed on the source id (`publishedChecklistLinks`, sync-status rows, set-up state). Those are not carried; say so in the report.

Keep new response fields optional and emit them only for the new case, or every existing `toEqual` on the shape breaks.
