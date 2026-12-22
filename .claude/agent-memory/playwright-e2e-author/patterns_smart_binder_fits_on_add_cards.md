---
name: patterns_smart_binder_fits_on_add_cards
description: NEO-925 Add cards "Fits: <binder>" specs - one pipeline run with the Bowe re-scan proves held, filed and re-ask; smart binder on a per-attempt set; pocket names
metadata:
  type: pattern
---

- A smart binder on a hand-made per-attempt set: New binder > Smart > Line 1 "Set" > type the set name in "Sets"; the option is `<year> <set>` exact (no brand). Find cards opens by itself and reads "Nothing else you have fits. ..." on an empty collection: press Done, then "Back to the shelf".
- One real-scan run covers the whole Fits contract: drop McFadden, Bowe and `07/08-bowe-again`. The re-scan tile (filter `hasText: "This card is already in this run"`) holds its Fits buttons (aria-disabled, description = Save's reason); prove the refusal by `focus()` + Enter and the page notice (`getByRole("status")` filter). Filing the first Bowe drops that card's cached answer, so the re-scan is asked again and loses the binder that now holds it (extra copies off). No second run needed.
- Saved lane tiles are `listitem`s in region "Saved, N"; a filed one carries "Saved to <binder>", a home save none.
- A pocket in an opened binder (region `<binder>, open`) is named `<year> <set> <checklist> #<n>` for a card with no player link; no player name.
- `pickIntakeSet` refuses `under` together with a target `checklist`: keep one CollectorSet with the checklist for `drillToCollectorChecklist`, pass `{ ...target, checklist: undefined }` with `under` to the pick.
- Cost: the six-photo run settles in about 50 s end to end per project on a warm deployment.

Plants that proved it: drop the save's `fits.forget(cardId)` (red at the re-scan's A count 0); drop `homeId` from the Fits save (red at "Saved to A").

Related: [[patterns_add_cards_run_start_caps]], [[patterns_aria_disabled_refusal_by_keyboard]]
