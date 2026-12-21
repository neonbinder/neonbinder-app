---
name: chip-hooks-fold-into-the-writers-patch
description: House shape for an auto chip rule on saved cards - pure rule, add-only helper, fold into each writer's own patch before its description step; traps found building it
metadata:
  type: reference
---

A rule that puts a chip on a card by itself has three parts: a pure leaf (`convex/features/autoCardChips.ts`), an add-only reader/merger (`convex/cardAutoChips.ts`: `autoChipsForPatch(ctx, before, patch, cache)` returns the merged `attributes` or undefined), and one line in each saved-card writer that folds the result into ITS patch before its own description/title step, so both read the new chips.

- Skip when the patch itself carries `attributes` (the operator's edit wins); gate the stored-row read with a read-free pre-check (`patchNamesAutoChipFacts`).
- `withAddedChips` must de-dupe inside the new list too: a rule chip and a name-end code can name the same token (STAD).
- A test of a "description follows" write needs a stored description that equals the builder's for the BEFORE state; hand-patching one field of a born card makes it "operator-written" and it silently stays. Build the born card WITH the chip, then strip chip and its sentence.
- Parallel-build tests: a pending player name makes the source pink and blocks the build; switch the hold off (`hold.off`) when the copy rule is what is under test.
- A card born with a team and no player is already TC by shape, so a "named after its team" test needs a pending player to be a real birth test.
