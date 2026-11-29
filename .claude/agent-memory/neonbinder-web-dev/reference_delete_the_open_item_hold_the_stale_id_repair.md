---
name: delete-the-open-item-hold-the-stale-id-repair
description: Deleting the item a URL param points at races the "stale id -> first item" repair; hold the repair with state and guard the late continuation with a mounted ref
metadata:
  type: reference
---

When a screen deletes the record its own URL param names (Tidy Up walk's Delete card), the live rows drop the record BEFORE the mutation's continuation runs, so a "param is not one of my rows, replace with the first" repair fires first and the walk navigates twice (or to the wrong item).

**How to apply:**
- Hold the repair with STATE (`deleting`), set synchronously at the click, cleared in the same `startTransition` as the replace that moves on. A ref would not re-run the repair effect.
- Read the walk's order/sitting through a latest-ref in the continuation (the closure is from before the delete).
- A late answer after the user closed the screen must not write a param onto the page they left: guard with a `mounted` ref set in an effect.
- Move on with a REPLACE that keeps `state.tidyFrom` and `tidyDepth` (`replaceCard`), so footer Back and browser Back both reach the item before the deleted one and Close still leaves by the same number of steps.
- Prove the hold with a test that records location keys across the delete (one navigation expected); removing the hold turns it red.
- `fireEvent.click` does not focus the button: `.focus()` first when the test asserts focus returns to it.
