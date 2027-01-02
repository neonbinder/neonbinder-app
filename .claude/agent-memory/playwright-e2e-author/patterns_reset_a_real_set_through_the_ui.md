---
name: reset-a-real-set-through-the-ui
description: Re-running a fresh-only real-set wizard spec with no re-seed by deleting the set through the product (a BSC fault stops the empty column re-syncing)
metadata:
  type: reference
---

**Fresh again without a re-seed (own deployment, a set only your spec writes).** A scratch spec, never
committed, deletes bottom up: each list's cards, the list row, the variant types, then the SET row
(deleting it sweeps the Set Up run, so the door reads "Set up this set" again). Then "Sync Sets"
brings the row back. Traps:
- An emptied Variant Types column syncs itself again at once, so the set never becomes deletable:
  set `bscFault.answersUnavailable(BSC_PATH.filters)` first, clear it after.
- Loop on the `Cards (N)` heading, not `isVisible()` on the next Delete button (it misses the last card).
- An emptied Inserts type opens Reconcile Inserts by itself: Cancel it. The row's delete is in the open
  attributes panel (`openAttributesPanel`), confirm "Yes, delete".

**BSC's AU mark makes a built card pink** ("autograph format not set"): answer it on the wizard's
Attributes row before Build, or the ledger row ends on Tidy Up.

**A list stored from ONE marketplace keeps no label**, so its cards' `BSC source: ` title reads the slug;
lists saved through Reconcile read the name. Assert `/^BSC source: ./` and the count.

Related: [[patterns_real_wizard_set_from_recorded_insert_lists]], [[patterns_plant_a_client_break_with_page_route]]
