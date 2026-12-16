---
name: a-new-pink-attention-kind-reaches-every-fix-level-reader
description: Adding a "fix" (pink) item to deriveCardAttention also holds parallel builds, refuses tidyCards.saveCard and moves BuildDialogs/walk counts; plan each reader explicitly
metadata:
  type: project
---

A new pink kind in `convex/features/cardAttention.ts` `allTidyItems` is not just a tile: every reader of
`deriveCardAttention(...).level === "fix"` picks it up — `parallelBuildHold` (parallelChecklistBuild, setUp,
CardChecklist auto-start), `tidyCards.saveCard` ("Fix the pink items first"), `BuildDialogs` counts, walk order,
card-search `attention`. A blue kind moves walk membership and pill counts (E2E count specs).

**Why:** NEO-831 sticker caption planning found a sticker-only pink would have held parallel builds whose copies
never carry the field.

**How to apply:** when planning any new attention item, list each fix-level reader and say whether the item should
count there; a field the parallel copy regenerates (not copies) is a candidate for exclusion from the hold — that is
a rule question for Jason, not a builder call. Also add the field to `getCardChecklist`'s strict returns.
